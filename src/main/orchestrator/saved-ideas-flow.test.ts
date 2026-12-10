import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { FlowEvent } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import { loadFeatureSummary } from "../history.ts";
import * as t from "../db/schema.ts";
import { commitAll, git } from "../workspace/git.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

it("parks and edits ideas without agents, then promotes a saved idea in its assigned project", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-saved-flow-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        const repo = path.join(root, "repo");
        await git(root, ["init", "-b", "main", repo]);
        await writeFile(path.join(repo, "README.md"), "# Test repo\n");
        await commitAll(repo, "Initial commit");
        db.insert(t.projects).values({ id: "target", name: "Target", path: repo, baseBranch: "main" }).run();
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const events: FlowEvent[] = [];
        const calls: { prompt: string }[] = [];
        let signalDesigning!: () => void;
        const designing = new Promise<void>((resolve) => { signalDesigning = resolve; });
        let finishDesign!: () => void;
        const designGate = new Promise<void>((resolve) => { finishDesign = resolve; });
        const orch = new Orchestrator({
            db,
            runtime: { run: async (call: { prompt: string }) => {
                calls.push(call);
                signalDesigning();
                await designGate;
                return { data: { prototypes: [{ name: "Quiet", pitch: "Simple", html: "<p>Quiet</p>" }] } };
            } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: (event) => events.push(event),
            pickProject: async () => { throw new Error("The saved idea already specifies a project."); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();

        await orch.act({ type: "savedIdeas.save", prompt: "Build a settings panel" });
        expect(orch.view().modal).toMatchObject({ kind: "idea", saved: true, prompt: "", savedCount: 1 });
        expect(calls).toEqual([]);
        expect(events).toEqual([]);
        expect(db.select().from(t.features).all()).toEqual([]);
        expect(db.select().from(t.routingObservations).all()).toEqual([]);

        await orch.act({ type: "savedIdeas.open", draft: "Keep this other thought" });
        const list = orch.view().modal;
        if (list?.kind !== "savedIdeas") throw new Error("The backlog didn't open.");
        const id = list.ideas[0]!.id;
        await orch.act({ type: "savedIdeas.edit", id, title: "Settings", prompt: "Improve settings", notes: "Group controls by purpose", projectId: "target", flowId: "feature-ui" });
        await orch.act({ type: "savedIdeas.archive", id });
        expect(orch.view().modal).toMatchObject({ kind: "savedIdeas", ideas: [{ id, status: "archived" }] });
        await orch.act({ type: "savedIdeas.restore", id });
        await orch.act({ type: "savedIdeas.close" });
        expect(orch.view().modal).toMatchObject({ kind: "idea", prompt: "Keep this other thought" });

        await orch.act({ type: "savedIdeas.open", draft: "" });
        const localOnly = path.join(repo, "uncommitted.txt");
        await writeFile(localOnly, "This file will not exist in a worktree.");
        await orch.act({ type: "savedIdeas.start", id });
        expect(orch.view().modal).toMatchObject({ kind: "savedIdeas", error: expect.stringContaining("working-tree changes") });
        expect(db.select().from(t.features).all()).toEqual([]);
        expect(calls).toEqual([]);
        await rm(localOnly);

        const running = orch.act({ type: "savedIdeas.start", id });
        await Promise.race([designing, running]);
        try {
            const before = orch.view();
            expect(before.moving).toBe(true);
            expect(before.featureId).toBeTruthy();
            await orch.act({ type: "savedIdeas.capture", prompt: "Try keyboard shortcuts next" });
            expect(orch.view()).toMatchObject({
                featureId: before.featureId, moving: true, status: before.status, modal: before.modal,
            });
            expect(db.select().from(t.savedIdeas).all()).toContainEqual(expect.objectContaining({
                status: "saved", prompt: "Try keyboard shortcuts next", projectId: "target",
            }));
        } finally {
            finishDesign();
            await running;
        }
        const feature = db.select().from(t.features).get();
        expect(feature).toMatchObject({ projectId: "target", idea: "Improve settings\n\nNotes:\nGroup controls by purpose" });
        expect(db.select().from(t.savedIdeas).all()).toContainEqual(expect.objectContaining({ id, status: "promoted", promotedFeatureId: feature?.id }));
        expect(orch.view().modal?.kind).toBe("design");
        expect(calls.some(({ prompt }) => prompt.includes("Group controls by purpose"))).toBe(true);
        await orch.act({ type: "savedIdeas.start", id });
        expect(db.select().from(t.features).all()).toHaveLength(1);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("runs a saved idea as a read-only Plan, restores its review, and retains the finished summary", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-plan-flow-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        const repo = path.join(root, "repo");
        await git(root, ["init", "-b", "main", repo]);
        await writeFile(path.join(repo, "README.md"), "# Test repo\n");
        await commitAll(repo, "Initial commit");
        await writeFile(path.join(repo, "uncommitted.txt"), "Keep this file outside the plan workspace.");
        db.insert(t.projects).values({ id: "target", name: "Target", path: repo, baseBranch: "main" }).run();
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();

        const calls: { role: string; prompt: string; cwd: string }[] = [];
        const markdown = "# Settings plan\n\n1. Define keyboard navigation.";
        const question = "Which interaction should the plan cover?";
        let showQuestion!: (id: string) => void;
        const questionShown = new Promise<string>((resolve) => { showQuestion = resolve; });
        const create = () => {
            let orch: Orchestrator;
            orch = new Orchestrator({
                db,
                runtime: { run: async (call: typeof calls[number]) => {
                    calls.push(call);
                    return { data: calls.length === 1 ? { questions: [question] } : { markdown } };
                } } as unknown as OrchestratorDeps["runtime"],
                broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
                emitState: (view) => { if (view.specGap) showQuestion(view.specGap.id); }, emitFlow: () => {},
                pickProject: async () => { throw new Error("The saved idea already specifies a project."); },
                scratchRoot: path.join(root, "scratch"), log: () => {},
            });
            return orch;
        };
        const orch = create();
        await orch.init();
        await orch.act({ type: "savedIdeas.save", prompt: "Plan settings changes" });
        await orch.act({ type: "savedIdeas.open", draft: "" });
        const list = orch.view().modal;
        if (list?.kind !== "savedIdeas") throw new Error("The backlog didn't open.");
        const id = list.ideas[0]!.id;
        await orch.act({ type: "savedIdeas.edit", id, title: "Settings plan", prompt: "Plan settings changes", notes: "Keep existing shortcuts", projectId: "target", flowId: "plan-flesh-out" });
        const running = orch.act({ type: "savedIdeas.start", id });
        const questionId = await Promise.race([questionShown, running.then(() => { throw new Error("Plan ended before clarification."); })]);
        await orch.act({ type: "specGap", id: questionId, answer: "Keyboard navigation" });
        await running;
        expect(orch.view().modal).toEqual({ kind: "planReview", markdown });
        expect(calls.map(({ role }) => role)).toEqual(["plan", "plan"]);
        expect(calls[1]?.prompt).toContain("Keep existing shortcuts");
        expect(calls[1]?.prompt).toContain("Keyboard navigation");
        expect(calls.every(({ cwd }) => cwd.startsWith(path.join(root, "scratch")))).toBe(true);
        expect(await git(repo, ["status", "--porcelain"])).toBe("?? uncommitted.txt");

        const restarted = create();
        await restarted.init();
        expect(restarted.view().modal).toEqual({ kind: "planReview", markdown });
        expect(calls).toHaveLength(2);
        await restarted.act({ type: "plan.finish" });
        expect(restarted.view().modal?.kind).toBe("idea");
        const feature = db.select().from(t.features).get();
        expect(feature).toMatchObject({ status: "ready", branch: null });
        expect(loadFeatureSummary(db, feature?.id)).toMatchObject({ status: "ready", planMarkdown: markdown });
        expect(db.select().from(t.workflowVersions).all()).toEqual([]);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("revises and approves a custom flow, then runs a saved idea through feedback without a repository", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-custom-flow-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const calls: { role: string; prompt: string; textOnly: boolean }[] = [];
        const original = {
            name: "Website body copy",
            description: "Draft and revise website copy.",
            stages: [
                { id: "draft", kind: "agent", title: "First draft", inputs: [{ kind: "request" }], role: "Writer", instructions: "Draft copy.", output: "Draft Markdown" },
                { id: "feedback", kind: "user", title: "Feedback", inputs: [{ kind: "stage", stageId: "draft" }], question: "What should change?" },
                { id: "polish", kind: "agent", title: "Final polish", inputs: [{ kind: "stage", stageId: "draft" }, { kind: "stage", stageId: "feedback" }], role: "Editor", instructions: "Revise the draft.", output: "Final Markdown" },
            ],
        };
        const create = () => new Orchestrator({
            db,
            runtime: { run: async (call: typeof calls[number]) => {
                calls.push(call);
                if (call.role === "flow-architect") return { data: call.prompt.includes("Use a warmer tone") ? { ...original, description: "Write warm website copy." } : original };
                return { data: { markdown: call.role.endsWith(":draft") ? "First pass" : "Polished website copy" } };
            } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: () => {},
            pickProject: async () => { throw new Error("A text-only custom flow should not need a repository."); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        const orch = create();
        await orch.init();
        const draft = await orch.proposeCustomFlow({ kind: "create", description: "Create a website body copy flow" });
        const revised = await orch.proposeCustomFlow({ kind: "revise", draft, feedback: "Use a warmer tone" });
        expect(revised.description).toBe("Write warm website copy.");
        const approved = orch.approveCustomFlow(revised);
        await orch.act({ type: "savedIdeas.save", prompt: "Write copy for a bookstore" });
        await orch.act({ type: "savedIdeas.open", draft: "" });
        const list = orch.view().modal;
        if (list?.kind !== "savedIdeas") throw new Error("The backlog didn't open.");
        expect(list.flows).toContainEqual({ id: approved.flowId, label: revised.name, description: revised.description });
        const id = list.ideas[0]!.id;
        await orch.act({ type: "savedIdeas.edit", id, title: "Bookstore", prompt: "Write copy for a bookstore", notes: "", projectId: null, flowId: approved.flowId });
        await orch.act({ type: "savedIdeas.start", id });
        expect(orch.view().modal).toMatchObject({
            kind: "customFlow", state: { kind: "waiting" }, question: { inputs: [{ label: "First draft", text: "First pass" }] },
        });
        orch.dispose();

        const restarted = create();
        await restarted.init();
        const modal = restarted.view().modal;
        if (modal?.kind !== "customFlow" || !modal.question) throw new Error("The feedback checkpoint didn't resume.");
        await restarted.act({ type: "customFlow.answer", promptId: "stale", answer: "Ignore" });
        await restarted.act({ type: "customFlow.answer", promptId: modal.question.promptId, answer: "Mention used books" });
        expect(restarted.view().modal).toMatchObject({ kind: "customFlow", state: { kind: "completed" }, markdown: "Polished website copy" });
        expect(calls.map(({ role }) => role)).toEqual(["flow-architect", "flow-architect", "custom-flow:draft", "custom-flow:polish"]);
        expect(calls.at(-1)?.prompt).toContain("Mention used books");
        expect(calls.every(({ textOnly }) => textOnly)).toBe(true);
        await restarted.act({ type: "customFlow.finish" });
        const feature = db.select().from(t.features).get();
        expect(feature).toMatchObject({ status: "ready", branch: null });
        expect(loadFeatureSummary(db, feature?.id)).toMatchObject({ customMarkdown: "Polished website copy" });
        restarted.dispose();
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

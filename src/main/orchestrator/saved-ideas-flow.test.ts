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
            await orch.act({ type: "selectFlow", flowId: "plan-flesh-out" });
            expect(orch.view()).toMatchObject({ featureId: before.featureId, moving: true, selectedFlowId: "plan-flesh-out" });
            await orch.act({ type: "savedIdeas.capture", prompt: "Try keyboard shortcuts next" });
            expect(orch.view()).toMatchObject({
                featureId: before.featureId, moving: true, status: before.status, modal: before.modal,
            });
            expect(db.select().from(t.savedIdeas).all()).toContainEqual(expect.objectContaining({
                status: "saved", prompt: "Try keyboard shortcuts next", projectId: "target", flowId: "plan-flesh-out",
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

it("runs a saved idea through Plan the way every flow runs, restores its result, and keeps it in history", async () => {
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
        const question = "Answer the clarifying questions above, or reply “none” if there were none.";
        let showQuestion!: (id: string) => void;
        const questionShown = new Promise<string>((resolve) => { showQuestion = resolve; });
        const create = () => {
            let orch: Orchestrator;
            orch = new Orchestrator({
                db,
                runtime: { run: async (call: typeof calls[number]) => {
                    calls.push(call);
                    return { data: { markdown: calls.length === 1 ? "1. Which interaction should the plan cover?" : markdown }, threadId: `thread-${calls.length}`, sessionId: null, usage: { inputTokens: 100, outputTokens: 20 } };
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
        await until(() => orch.view().modal?.kind === "result");
        expect(orch.view().modal).toEqual({ kind: "result", title: "Plan", markdown });
        expect(orch.view()).toMatchObject({ flowId: "plan-flesh-out", flowGraph: {
            title: "Plan", completedIds: ["custom-flow:clarify", "custom-flow:answers", "custom-flow:draft"],
        } });
        expect(orch.view().flowGraph?.currentId).toBeUndefined();
        expect(calls.map(({ role }) => role)).toEqual(["custom-flow:clarify", "custom-flow:draft"]);
        // Both model stages count toward Usage, as every flow's do.
        expect(db.select().from(t.stageRuns).all().map(({ stage, role, inputTokens }) => ({ stage, role, inputTokens }))).toEqual([
            { stage: "custom-flow", role: "custom-flow:clarify", inputTokens: 100 },
            { stage: "custom-flow", role: "custom-flow:draft", inputTokens: 100 },
        ]);
        expect(calls[1]?.prompt).toContain("Keep existing shortcuts");
        expect(calls[1]?.prompt).toContain("Keyboard navigation");
        expect(calls.every(({ cwd }) => cwd.startsWith(path.join(root, "scratch")))).toBe(true);
        expect(await git(repo, ["status", "--porcelain"])).toBe("?? uncommitted.txt");

        const restarted = create();
        await restarted.init();
        await until(() => restarted.view().modal?.kind === "result");
        expect(restarted.view().modal).toEqual({ kind: "result", title: "Plan", markdown });
        expect(calls).toHaveLength(2);
        await restarted.act({ type: "flow.finish" });
        expect(restarted.view().modal?.kind).toBe("idea");
        const feature = db.select().from(t.features).get();
        expect(feature).toMatchObject({ projectId: "target", status: "ready", branch: null });
        expect(loadFeatureSummary(db, feature?.id)).toMatchObject({ status: "ready", resultMarkdown: markdown });
        expect(db.select().from(t.workflowVersions).all()).toEqual([]);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

/** Waits for the app to get somewhere: a run that asks you keeps going in the background, as UI Build's stages do. */
async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !check(); i++) await new Promise((resolve) => setImmediate(resolve));
    if (!check()) throw new Error("Timed out waiting.");
}

it("revises and approves a custom flow, then runs a saved idea through feedback in the current project", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-custom-flow-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        // Not a repository: a flow without code stages never needs one, but it runs (and is kept) in a project like any flow.
        db.insert(t.projects).values({ id: "shop", name: "Shop", path: root, baseBranch: "main" }).run();
        db.insert(t.settings).values({ key: "currentProject", value: "shop" }).run();
        const calls: { role: string; prompt: string; textOnly: boolean; modelKey: string }[] = [];
        const events: FlowEvent[] = [];
        let onClarification!: (id: string) => void;
        const clarificationShown = new Promise<string>((resolve) => { onClarification = resolve; });
        const clarification = "What kind of cycling do your customers do?";
        const feedbackCard = { html: "<h2>Choose a direction</h2>", choices: ["Mention used books", "Lead with events"] };
        const clarificationCard = { choices: ["Commuting", "Touring"] };
        const original = {
            name: "Website body copy",
            description: "Draft and revise website copy.",
            stages: [
                { id: "draft", kind: "agent", title: "First draft", inputs: [{ kind: "request" }], role: "Writer", instructions: "Draft copy.", output: "Draft Markdown" },
                { id: "feedback", kind: "user", title: "Feedback", inputs: [{ kind: "stage", stageId: "draft" }], question: "What should change?", card: feedbackCard },
                { id: "polish", kind: "agent", title: "Final polish", inputs: [{ kind: "stage", stageId: "draft" }, { kind: "stage", stageId: "feedback" }], role: "Editor", instructions: "Revise the draft.", output: "Final Markdown" },
            ],
        };
        const create = () => new Orchestrator({
            db,
            runtime: { run: async (call: typeof calls[number]) => {
                calls.push(call);
                if (call.role === "flow-architect") return { data: call.prompt.includes("Use a warmer tone") ? { ...original, description: "Write warm website copy." } : original };
                if (call.prompt.includes("bicycle shop") && !call.prompt.includes("Commuting")) return { data: { question: clarification, card: clarificationCard } };
                return { data: { markdown: call.role.endsWith(":draft") ? "First pass" : "Polished website copy" } };
            } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: (view) => { if (view.specGap?.question === clarification) onClarification(view.specGap.id); },
            emitFlow: (event) => events.push(event),
            pickProject: async () => { throw new Error("The current project is used."); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        const orch = create();
        await orch.init();
        const draft = await orch.proposeFlow({ kind: "create", description: "Create a website body copy flow" });
        const revised = await orch.proposeFlow({ kind: "revise", draft, feedback: "Use a warmer tone" });
        expect(revised.description).toBe("Write warm website copy.");
        const approved = orch.approveFlow(revised);
        await orch.act({ type: "setStageModels", flowId: approved.flowId, stageId: "draft", models: ["Sonnet"] });
        await orch.act({ type: "setStageModels", flowId: approved.flowId, stageId: "polish", models: ["Opus"] });
        await orch.act({ type: "savedIdeas.save", prompt: "Write copy for a bookstore" });
        await orch.act({ type: "savedIdeas.open", draft: "" });
        const list = orch.view().modal;
        if (list?.kind !== "savedIdeas") throw new Error("The backlog didn't open.");
        expect(list.flows).toContainEqual(expect.objectContaining({ id: approved.flowId, label: revised.name, description: revised.description }));
        const id = list.ideas[0]!.id;
        await orch.act({ type: "savedIdeas.edit", id, title: "Bookstore", prompt: "Write copy for a bookstore", notes: "", projectId: null, flowId: approved.flowId });
        void orch.act({ type: "savedIdeas.start", id });
        await until(() => orch.view().specGap?.source === "Feedback");
        expect(orch.view()).toMatchObject({
            modal: null, specGap: { source: "Feedback", context: [{ label: "First draft", text: "First pass" }], card: feedbackCard },
        });
        expect(events).toContainEqual({ kind: "light", pairs: [{ from: "idea", to: "custom-flow:draft" }] });
        expect(events).toContainEqual({ kind: "light", pairs: [{ from: "custom-flow:draft", to: "custom-flow:feedback" }] });
        // The stage's column lights the model that did it.
        expect(orch.view().flowGraph?.stageModels).toEqual({ "custom-flow:draft": "Sonnet" });
        await orch.act({ type: "selectFlow", flowId: "plan-flesh-out" });
        expect(orch.view()).toMatchObject({
            selectedFlowId: "plan-flesh-out", flowId: approved.flowId, flowGraph: { currentState: "waiting" },
        });
        await orch.act({ type: "setStageModels", flowId: approved.flowId, stageId: "polish", models: ["Sonnet"] });
        orch.dispose();

        const restarted = create();
        await restarted.init();
        expect(restarted.view().selectedFlowId).toBe("plan-flesh-out");
        await until(() => restarted.view().specGap?.source === "Feedback");
        const prompt = restarted.view().specGap;
        if (!prompt) throw new Error("The feedback checkpoint didn't resume.");
        expect(prompt.card).toEqual(feedbackCard);
        await restarted.act({ type: "specGap", id: "stale", answer: "Ignore" });
        await restarted.act({ type: "specGap", id: prompt.id, answer: "Mention used books" });
        await until(() => restarted.view().modal?.kind === "result");
        expect(events).toContainEqual({ kind: "light", pairs: [{ from: "custom-flow:feedback", to: "custom-flow:polish" }] });
        expect(restarted.view().modal).toMatchObject({ kind: "result", markdown: "Polished website copy" });
        expect(calls.map(({ role }) => role)).toEqual(["flow-architect", "flow-architect", "custom-flow:draft", "custom-flow:polish"]);
        expect(calls.at(-1)?.prompt).toContain("Mention used books");
        expect(calls.filter(({ role }) => role.startsWith("custom-flow:")).map(({ modelKey }) => modelKey)).toEqual(["Sonnet", "Opus"]);
        expect(restarted.view().flows.find(({ id }) => id === approved.flowId)?.stageModelPools).toEqual({
            draft: ["Sonnet"], polish: ["Sonnet"],
        });
        expect(calls.every(({ textOnly }) => textOnly)).toBe(true);
        await restarted.act({ type: "flow.finish" });
        const feature = db.select().from(t.features).get();
        expect(feature).toMatchObject({ projectId: "shop", status: "ready", branch: null });
        expect(loadFeatureSummary(db, feature?.id)).toMatchObject({ resultMarkdown: "Polished website copy" });

        await restarted.act({ type: "selectFlow", flowId: approved.flowId });
        expect(restarted.view().flowGraph).toMatchObject({
            title: "Website body copy", completedIds: [],
            stages: [
                { id: "custom-flow:draft", title: "First draft", kind: "agent" },
                { id: "custom-flow:feedback", title: "Feedback", kind: "user" },
                { id: "custom-flow:polish", title: "Final polish", kind: "agent" },
            ],
        });
        const running = restarted.act({ type: "start", prompt: "Draft bicycle shop copy directly from Intent" });
        const clarificationId = await Promise.race([clarificationShown, running.then(() => { throw new Error("The draft did not ask its question."); })]);
        expect(restarted.view()).toMatchObject({
            flowGraph: { currentId: "custom-flow:draft", currentState: "waiting" },
            specGap: { id: clarificationId, question: clarification, card: clarificationCard },
        });
        await restarted.act({ type: "specGap", id: clarificationId, answer: "Commuting" });
        await until(() => restarted.view().specGap?.source === "Feedback");
        expect(restarted.view()).toMatchObject({
            flowId: approved.flowId, modal: null, specGap: { source: "Feedback" },
        });
        expect(restarted.view().flowGraph).toMatchObject({
            completedIds: ["custom-flow:draft"], currentId: "custom-flow:feedback", currentState: "waiting",
        });
        expect(calls.at(-1)?.prompt).toContain("Draft bicycle shop copy directly from Intent");
        expect(calls.at(-1)?.prompt).toContain("Commuting");
        expect(db.select().from(t.savedIdeas).all()).toHaveLength(1);
        restarted.dispose();
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

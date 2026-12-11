import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { FlowEvent } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { commitAll, git } from "../workspace/git.ts";
import type { RoutingObservation } from "./learning.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";
import { workflowAdvisorySteps } from "./workflow-execution.ts";
import { applyWorkflowPatch, defaultWorkflowGraph, type WorkflowPatch } from "../workflow/index.ts";
import { createTasteStore } from "../taste/store.ts";

it("routes feedback across stages and runs another revision in the same feature", async () => {
    const repo = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-loop-back-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    const calls: Array<{ role: string; prompt: string; system: string; modelKey: string }> = [];
    const flows: FlowEvent[] = [];
    const observations: RoutingObservation[] = [];
    let failSpec = true;
    let askBeforeSpec = false;
    const trialPatch: WorkflowPatch = { kind: "add-step", step: {
        id: "accessibility", label: "Accessibility review", stage: "spec", placement: "after",
        handler: "advisory-review", advisory: true, readOnly: true,
        config: { focus: "Accessibility", rubric: "Check keyboard access." },
    } };

    const runtime = {
        async run({ role, prompt, system, cwd, modelKey, textOnly }: { role: string; prompt: string; system: string; cwd: string; modelKey: string; textOnly?: boolean }) {
            calls.push({ role, prompt, system, modelKey });
            if (role.startsWith("workflow-advisory:")) return { text: "The implementation is consistent." };
            if (role === "taste-review") return { data: { summary: "The names fit the codebase.", findings: [] } };
            if (role === "review-choices") return { data: { chips: ["Tighten spacing"], reflections: ["Prefer compact interfaces"], followUpIdea: "Add keyboard navigation." } };
            if (role === "distill-taste") {
                const evidence = db.select().from(t.decisions).all().find(({ id, kind }) => kind === "pick-prototype" && prompt.includes(id));
                return { data: { notes: evidence ? [
                    { scope: { kind: "project", projectId: "project" }, text: "Prefer compact interfaces.", evidenceIds: [evidence.id] },
                ] : [] } };
            }
            if (role === "workflow-suggestion") {
                expect(textOnly).toBe(true);
                const evidence = db.select().from(t.decisions).all().find(({ id, kind }) => kind === "send-back" && prompt.includes(id));
                return { data: { candidate: evidence ? {
                    title: "Review keyboard access", summary: "Check keyboard navigation.", kind: "workflow",
                    evidenceIds: [evidence.id], payload: { kind: "workflow", rationale: "Follow up on interaction feedback.", patch: trialPatch },
                } : null } };
            }
            let data: unknown;
            if (role.startsWith("design:")) {
                data = { prototypes: [{ name: "Compact", pitch: "Short", html: "<p>Compact</p>" }] };
            } else if (role === "behavior") {
                if (askBeforeSpec) {
                    return { data: prompt.includes("Use the existing shortcut")
                        ? { spec: "Use the existing shortcut." }
                        : { question: "Which shortcut should the feature use?" } };
                }
                data = { spec: "A feature spec.", decision: { question: "Choose a rule", options: [{ label: "First", summary: "First rule", html: "" }] } };
            } else if (role === "split") {
                data = { tasks: [{ title: "Main task", description: "Build it", files: ["feature.txt"], testFiles: ["feature.test.txt"] }], testCommand: "npm test" };
            } else if (role.startsWith("build:")) {
                if (askBeforeSpec && !prompt.includes("Keep the default styling")) {
                    return { text: "ASK_DEVELOPER: Which styling should I use?" };
                }
                await writeFile(path.join(cwd, "feature.txt"), "implementation\n");
            } else if (role.startsWith("test:")) {
                await writeFile(path.join(cwd, "feature.test.txt"), "tests\n");
            } else if (askBeforeSpec && role.startsWith("verify:") && !prompt.includes("Check only the locked behavior")) {
                return { data: { question: "What belongs in the verification scope?", verdict: "fail", findings: [], summary: "Awaiting a decision." } };
            } else if (failSpec) {
                data = { verdict: "fail", findings: [{ fault: "spec", note: "Specify the empty state." }], summary: "Ambiguous spec." };
            } else {
                data = { verdict: "pass", findings: [], summary: "Verified." };
            }
            return { data, sessionId: role, threadId: role, usage: { inputTokens: 1, outputTokens: 1 } };
        },
    } as unknown as OrchestratorDeps["runtime"];

    const deps: OrchestratorDeps = {
        db, runtime,
        modelRouter: {
            rank: (context, candidates) => context.stage === "build" ? [...candidates].reverse() : [...candidates],
            record: (batch) => { observations.push(...batch); },
        },
        workflowAdvisorySteps,
        enableEvolution: true,
        tasteStore: createTasteStore(db),
        broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
        emitState: () => {}, emitFlow: (event) => flows.push(event), pickProject: async () => repo,
        scratchRoot: path.join(repo, ".git", "scratch"), log: () => {},
    };
    try {
        await git(repo, ["init", "-b", "main"]);
        await writeFile(path.join(repo, "README.md"), "# Sample\n");
        await commitAll(repo, "Initial commit");
        db.insert(t.projects).values({ id: "project", name: "Fixture", path: repo, baseBranch: "main" }).run();
        db.insert(t.workflowVersions).values([
            { id: "original", createdBy: "suggestion", graph: applyWorkflowPatch(defaultWorkflowGraph(), {
                kind: "add-step", step: {
                    id: "consistency", label: "Consistency review", stage: "verify", placement: "after",
                    handler: "advisory-review", advisory: true, readOnly: true,
                    config: { focus: "Naming", rubric: "Check naming consistency." },
                },
            }) },
            { id: "next", createdBy: "suggestion", graph: defaultWorkflowGraph() },
        ]).run();
        db.insert(t.settings).values([
            { key: "currentProject", value: "project" },
            { key: "onboarding.completedAt", value: 1 },
            { key: "activeWorkflow:project", value: "original" },
        ]).run();
        const arbiter = new Orchestrator(deps);
        await arbiter.act({ type: "setStageModels", flowId: "feature-ui", stageId: "build:build", models: ["Sonnet", "Hydrogen"] });
        await arbiter.act({ type: "setStageModels", flowId: "feature-ui", stageId: "build:test", models: ["Sonnet"] });

        await arbiter.act({ type: "setProviderEnabled", provider: "claude-code", enabled: false });
        await arbiter.act({ type: "start", prompt: "Add a feature" });
        expect(calls.map(({ role }) => role)).toEqual(["design:Hydrogen"]);
        expect(arbiter.view().disabledProviders).toEqual(["claude-code"]);
        await arbiter.act({ type: "setProviderEnabled", provider: "claude-code", enabled: true });
        async function pickPrototype() {
            const modal = arbiter.view().modal;
            if (modal?.kind !== "design") throw new Error(JSON.stringify(modal));
            await arbiter.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
        }
        async function sendBack(app: Orchestrator, target: "design" | "spec" | "parallel" | "verify", text: string) {
            await app.act({ type: "sendBack", target, chips: [], text });
        }

        await pickPrototype();
        await sendBack(arbiter, "design", "Use a compact layout");
        expect(arbiter.view().modal?.kind).toBe("design");
        expect(calls.at(-1)?.prompt).toContain("Use a compact layout");
        await pickPrototype();
        await arbiter.act({ type: "lockBehavior", optionId: "opt0" });
        expect(arbiter.view().modal?.kind).toBe("verifyFailed");

        const pinnedVersion = db.select().from(t.features).get()?.workflowVersionId;
        expect(pinnedVersion).toBeTruthy();
        expect(db.select().from(t.workflowVersions).all().find(({ id }) => id === pinnedVersion)?.parentId).toBe("original");
        db.insert(t.settings).values({ key: "activeWorkflow:project", value: "next" })
            .onConflictDoUpdate({ target: t.settings.key, set: { value: "next" } }).run();
        await arbiter.act({ type: "setStageModels", flowId: "feature-ui", stageId: "build:test", models: ["Hydrogen"] });
        const reopened = new Orchestrator(deps);
        await reopened.init();
        expect(reopened.view().workerModels).toEqual({ build: ["Sonnet", "Hydrogen"], test: ["Hydrogen"] });
        expect(reopened.view().modal?.kind).toBe("verifyFailed");
        failSpec = false;
        await sendBack(reopened, "spec", "Show an empty-state label");
        expect(reopened.view().modal?.kind).toBe("spec");
        expect(calls.at(-1)?.prompt).toContain("Specify the empty state.");
        expect(calls.at(-1)?.prompt).toContain("Show an empty-state label");
        await reopened.act({ type: "lockBehavior", optionId: "opt0" });
        expect(reopened.view().modal?.kind).toBe("review");

        await sendBack(reopened, "parallel", "Cover the empty-state label");
        expect(reopened.view().modal?.kind).toBe("review");
        expect(calls.filter(({ role }) => role.startsWith("test:")).at(-1)?.prompt).toContain("Cover the empty-state label");

        const builds = calls.filter(({ role }) => role.startsWith("build:")).length;
        await reopened.act({ type: "setProviderEnabled", provider: "claude-code", enabled: false });
        await sendBack(reopened, "verify", "Recheck the empty-state label");
        expect(reopened.view().modal).toMatchObject({ kind: "error", message: expect.stringContaining("Claude Code is disabled") });
        expect(calls.at(-1)?.role).not.toBe("verify:feature");
        await reopened.act({ type: "setProviderEnabled", provider: "claude-code", enabled: true });
        await reopened.act({ type: "retry" });
        expect(reopened.view().modal?.kind).toBe("review");
        expect(calls.filter(({ role }) => role === "verify:feature").at(-1)).toMatchObject({ role: "verify:feature", prompt: expect.stringContaining("Recheck the empty-state label") });
        expect(calls.filter(({ role }) => role.startsWith("build:"))).toHaveLength(builds);
        expect(new Set(calls.filter(({ role }) => role.startsWith("build:")).map(({ modelKey }) => modelKey))).toEqual(new Set(["Hydrogen"]));
        expect(new Set(calls.filter(({ role }) => role.startsWith("test:")).map(({ modelKey }) => modelKey))).toEqual(new Set(["Sonnet"]));
        expect(db.select().from(t.features).get()?.workflowVersionId).toBe(pinnedVersion);
        expect(reopened.view().modal).toMatchObject({
            kind: "review",
            chips: ["Tighten spacing"],
            advisories: [
                { stepId: "taste-review", title: "Taste review", summary: "The names fit the codebase." },
                { stepId: "consistency", title: "Consistency review", summary: "The implementation is consistent." },
            ],
        });
        expect(calls.at(-1)?.role).toBe("review-choices");
        // Only explicit choices move routing: a one-model arena pick, passing verify and merging credit no model.
        expect(observations.filter(({ stage }) => stage === "design" || stage === "build" || stage === "test")).toEqual([]);
        const behavior = calls.find(({ role }) => role === "behavior");
        expect(behavior?.prompt).toContain("Chosen design direction");
        expect(behavior?.prompt).not.toContain(repo);
        expect(behavior?.system).toContain("Split will inspect the committed code");
        expect(calls.find(({ role }) => role.startsWith("build:"))?.system).toContain("Do not run tests");
        expect(calls.find(({ role }) => role.startsWith("test:"))?.system).toContain("Do not search for the implementation");
        expect(calls.find(({ role }) => role.startsWith("verify:"))?.system).toContain("Run the supplied verification command once");
        expect(db.select().from(t.features).all()).toHaveLength(1);
        expect(db.select().from(t.tasks).all()).toHaveLength(3);
        expect(flows).toContainEqual(expect.objectContaining({ kind: "sendBack", rewindTo: "spec" }));

        await reopened.act({ type: "pass" });
        expect(reopened.view()).toMatchObject({
            stage: "idea", featureId: null,
            modal: { kind: "idea", prompt: "", followUpIdea: "Add keyboard navigation.", completedReview: true },
        });
        await reopened.act({ type: "openCompletedReview" });
        const review = reopened.view().modal;
        if (review?.kind !== "review" || !review.evolution) throw new Error(JSON.stringify(review));
        expect(review.evolution.title).toBe("Review keyboard access");
        expect(deps.tasteStore?.list({ projectId: "project", workTypes: [] })).toContain("Prefer compact interfaces.");

        const afterRestart = new Orchestrator(deps);
        await afterRestart.init();
        expect(afterRestart.view().modal).toMatchObject({ kind: "idea", prompt: "", completedReview: true });
        await afterRestart.act({ type: "openCompletedReview" });
        expect(afterRestart.view().modal).toMatchObject({ kind: "review", evolution: { fingerprint: review.evolution.fingerprint } });
        await afterRestart.act({ type: "resolveEvolution", choice: "try-once", fingerprint: review.evolution.fingerprint });
        await afterRestart.act({ type: "reset" });
        expect(afterRestart.view().workflowSteps).toEqual([{
            id: "workflow:accessibility", label: "Accessibility review", stage: "spec",
            placement: "after", status: "planned", oneTime: true,
        }]);
        expect(db.select().from(t.settings).all().some(({ key }) => key === "nextWorkflow:project")).toBe(true);
        await afterRestart.act({ type: "start", prompt: "Add a follow-up feature" });
        const design = afterRestart.view().modal;
        if (design?.kind !== "design") throw new Error(JSON.stringify(design));
        askBeforeSpec = true;
        const followUp = afterRestart.act({ type: "pickPrototype", id: design.prototypes[0]!.id });
        await vi.waitFor(() => expect(afterRestart.view().specGap).toMatchObject({
            question: "Which shortcut should the feature use?", source: expect.stringContaining("behavior"),
        }));
        await afterRestart.act({ type: "specGap", id: afterRestart.view().specGap!.id, answer: "Use the existing shortcut" });
        await vi.waitFor(() => expect(afterRestart.view().specGap).toMatchObject({
            question: "Which styling should I use?", source: expect.stringContaining("code"),
        }));
        // You take a while to answer; the build's recorded time shouldn't include it.
        await new Promise((resolve) => setTimeout(resolve, 150));
        await afterRestart.act({ type: "specGap", id: afterRestart.view().specGap!.id, answer: "Keep the default styling" });
        await vi.waitFor(() => expect(afterRestart.view().specGap).toMatchObject({
            question: "What belongs in the verification scope?", source: expect.stringContaining("verify"),
        }));
        await afterRestart.act({ type: "specGap", id: afterRestart.view().specGap!.id, answer: "Check only the locked behavior" });
        await followUp;
        expect(calls.some(({ role, prompt }) => role.startsWith("test:") && prompt.includes("Keep the default styling"))).toBe(false);
        expect(calls.some(({ role, prompt }) => role === "behavior" && prompt.includes("Use the existing shortcut"))).toBe(true);
        expect(afterRestart.view().modal).toMatchObject({
            kind: "review",
            advisories: expect.arrayContaining([{ stepId: "accessibility", title: "Accessibility review", summary: "The implementation is consistent." }]),
        });
        expect(db.select().from(t.settings).all().some(({ key }) => key === "nextWorkflow:project")).toBe(false);
        expect(afterRestart.view().workflowSteps).toContainEqual(expect.objectContaining({ id: "workflow:accessibility", status: "done" }));
        const advisoryIndex = calls.findIndex(({ role }) => role === "workflow-advisory:accessibility");
        expect(advisoryIndex).toBeGreaterThanOrEqual(0);
        expect(advisoryIndex).toBeLessThan(calls.findLastIndex(({ role }) => role === "split"));
        expect(calls[advisoryIndex]?.prompt).toContain("Use the existing shortcut");
        expect(db.select().from(t.stageRuns).all()).toEqual(expect.arrayContaining([
            expect.objectContaining({ stage: "build", promptVariantId: expect.stringMatching(/^build:v1:/) }),
            expect.objectContaining({ stage: "test", promptVariantId: expect.stringMatching(/^test:v1:/) }),
        ]));
        const build = db.select().from(t.stageRuns).all().find(({ role }) => role === "build:t1")!;
        const wall = build.finishedAt!.getTime() - build.startedAt.getTime();
        expect(wall).toBeGreaterThanOrEqual(150);
        expect(build.activeMs).toBeGreaterThanOrEqual(0);
        expect(build.activeMs).toBeLessThanOrEqual(wall - 140);
    } finally {
        db.$client.close();
        await rm(repo, { recursive: true, force: true });
    }
});

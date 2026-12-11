import { DEFAULT_FLOWS } from "../custom-flows/index.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { FlowDraft } from "#shared/custom-flows.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

const original: FlowDraft = {
    name: "Website copy",
    description: "Draft and polish website copy.",
    stages: [
        { id: "draft", kind: "agent", title: "First draft", inputs: [{ kind: "request" }], role: "Writer", instructions: "Draft copy.", output: "Draft Markdown" },
        { id: "polish", kind: "agent", title: "Polish", inputs: [{ kind: "stage", stageId: "draft" }], role: "Editor", instructions: "Polish it.", output: "Final Markdown" },
    ],
};
const factCheck = { id: "check", kind: "agent" as const, title: "Fact check", inputs: [{ kind: "stage" as const, stageId: "draft" }], role: "Fact checker", instructions: "Check every claim.", output: "Checked Markdown" };

it("edits a flow with the Architect, saves it as the next version, and redraws the selected flow", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-flow-editor-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const calls: { role: string; system: string; prompt: string }[] = [];
        const orch = new Orchestrator({
            db,
            runtime: { run: async (call: typeof calls[number]) => {
                calls.push(call);
                const revised = { ...original, stages: [original.stages[0], factCheck, original.stages[1]] };
                return { data: { reply: "Added a fact check after the draft.", draft: revised } };
            } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: () => {},
            pickProject: async () => { throw new Error("Editing a flow needs no repository."); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();
        const flow = orch.approveFlow(original);
        await orch.act({ type: "setStageModels", flowId: flow.flowId, stageId: "draft", models: ["Sonnet", "Opus"] });
        await orch.act({ type: "selectFlow", flowId: flow.flowId });

        // The selected flow is drawn as columns of each stage's candidate models.
        expect(orch.view().flowGraph?.stages).toEqual([
            { id: "custom-flow:draft", title: "First draft", kind: "agent", models: ["Sonnet", "Opus"], detail: "Writer: Draft copy." },
            expect.objectContaining({ id: "custom-flow:polish", title: "Polish", kind: "agent", models: expect.any(Array) }),
        ]);

        const source = orch.flowEditSource(flow.flowId);
        expect(source).toEqual({ flowId: flow.flowId, draft: original });

        const reply = await orch.converseFlow({
            draft: source.draft, message: "Add a fact check after the draft", focus: ["draft"],
            conversation: [{ role: "you", text: "Hi" }, { role: "architect", text: "Hello" }],
        });
        expect(reply.reply).toBe("Added a fact check after the draft.");
        expect(reply.draft.stages.map(({ id }) => id)).toEqual(["draft", "check", "polish"]);
        const sent = JSON.parse(calls.at(-1)!.prompt);
        expect(sent).toMatchObject({ message: "Add a fact check after the draft", focus: ["draft"], conversation: [{ role: "you", text: "Hi" }, { role: "architect", text: "Hello" }] });
        expect(calls.at(-1)).toMatchObject({ role: "flow-architect", system: expect.stringContaining("Change only what the message asks for") });

        const version = orch.saveFlowVersion(reply.draft, flow.flowId);
        expect(version).toMatchObject({ flowId: flow.flowId, draft: reply.draft });
        expect(version.versionId).not.toBe(flow.versionId);
        expect(orch.view().flowGraph?.stages.map(({ title }) => title)).toEqual(["First draft", "Fact check", "Polish"]);
        // Saving versions the flow; it does not add one next to it (the shipped default flows aside).
        const shipped = new Set(DEFAULT_FLOWS.map(({ flowId }) => flowId));
        expect(orch.view().flows.filter(({ id }) => id.startsWith("custom:") && !shipped.has(id))).toHaveLength(1);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("opens Plan as a copy and UI Build as itself, its code stages built in and stages addable around them", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-flow-editor-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const orch = new Orchestrator({
            db, runtime: { run: async () => { throw new Error("No agent runs here."); } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: () => {},
            pickProject: async () => { throw new Error("unused"); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();

        // Plan is a flow like any other: editing it versions it.
        const plan = orch.flowEditSource("plan-flesh-out");
        expect(plan.flowId).toBe("plan-flesh-out");
        expect(plan.draft?.stages.map(({ kind }) => kind)).toEqual(["agent", "user", "agent"]);
        const ui = orch.flowEditSource("feature-ui");
        expect(ui.flowId).toBe("feature-ui");
        expect(ui.draft?.stages.map(({ id, kind }) => `${kind}:${id}`)).toEqual(["builtin:design", "builtin:spec", "builtin:build", "builtin:verify", "builtin:review"]);

        // An added stage is saved as UI Build's next version and drawn among its columns; UI Build stays UI Build.
        const stages = ui.draft!.stages;
        const risks = { kind: "agent" as const, id: "risks", title: "Risk review", role: "Reviewer", instructions: "List the risks in the spec.", output: "Risks", inputs: [{ kind: "stage" as const, stageId: "spec" }] };
        orch.saveFlowVersion({ ...ui.draft, stages: [...stages.slice(0, 2), risks, ...stages.slice(2)] }, "feature-ui");
        expect(orch.flowEditSource("feature-ui").draft?.stages.map(({ id }) => id)).toEqual(["design", "spec", "risks", "build", "verify", "review"]);
        expect(orch.view().flowGraph?.stages.map(({ title }) => title)).toEqual(["Design", "Behavior", "Risk review", "Build & Test", "Verify", "Review"]);
        expect(orch.view().flows.filter(({ id }) => id === "feature-ui")).toHaveLength(1);
        // Its code stages are kept whole, and nothing goes between Build & Test and Verify.
        expect(() => orch.saveFlowVersion({ ...ui.draft, stages: stages.slice(1) }, "feature-ui")).toThrow(/built-in stages/);
        expect(() => orch.saveFlowVersion({ ...ui.draft, stages: [...stages.slice(0, 3), risks, ...stages.slice(3)] }, "feature-ui")).toThrow(/one loop/);

        // Any flow can take on the code pipeline: a copy of Plan that builds what it plans.
        const copy = orch.saveFlowVersion({ ...plan.draft!, name: "Plan and build", stages: [...plan.draft!.stages, ...stages] }, null);
        expect(copy.flowId).toMatch(/^custom:/);
        expect(orch.view()).toMatchObject({ selectedFlowId: copy.flowId, flowGraph: { title: "Plan and build" } });
        expect(orch.view().flowGraph?.stages.map(({ id }) => id)).toEqual(["custom-flow:clarify", "custom-flow:answers", "custom-flow:draft", "design", "spec", "parallel", "verify", "review"]);
        // Saving Plan versions Plan.
        orch.saveFlowVersion({ ...plan.draft!, name: "Plan, sharper" }, "plan-flesh-out");
        expect(orch.view().flows.find(({ id }) => id === "plan-flesh-out")).toMatchObject({ label: "Plan, sharper" });
        expect(() => orch.saveFlowVersion(plan.draft, "custom:missing")).toThrow("no longer exists");
        expect(() => orch.saveFlowVersion({ ...plan.draft!, stages: [] }, null)).toThrow("at least one stage");
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("offers the Architect's suggestion from a finished run, until it is saved or dismissed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-flow-editor-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const orch = new Orchestrator({
            db, runtime: { run: async () => { throw new Error("No agent runs here."); } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: () => {},
            pickProject: async () => { throw new Error("unused"); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();
        const flow = orch.saveFlowVersion(original, null);
        const revised = { ...original, stages: [...original.stages, factCheck] };
        // As suggestFlowRevision stores it.
        db.insert(t.settings).values({ key: `flowSuggestion:${flow.flowId}`, value: { versionId: flow.versionId, reason: "You fixed facts by hand twice.", draft: revised } }).run();
        (orch as unknown as { refreshFlows(): void }).refreshFlows();

        expect(orch.view().flows.find(({ id }) => id === flow.flowId)?.suggested).toBe(true);
        expect(orch.flowEditSource(flow.flowId).suggestion).toMatchObject({ reason: "You fixed facts by hand twice.", draft: { stages: [{ id: "draft" }, { id: "polish" }, { id: "check" }] } });

        await orch.act({ type: "customFlow.dismissSuggestion", flowId: flow.flowId });
        expect(orch.flowEditSource(flow.flowId).suggestion).toBeUndefined();
        expect(orch.view().flows.find(({ id }) => id === flow.flowId)?.suggested).toBeUndefined();

        // A suggestion made for an older version no longer applies.
        db.insert(t.settings).values({ key: `flowSuggestion:${flow.flowId}`, value: { versionId: flow.versionId, reason: "Old.", draft: revised } })
            .onConflictDoUpdate({ target: t.settings.key, set: { value: { versionId: flow.versionId, reason: "Old.", draft: revised } } }).run();
        orch.saveFlowVersion(revised, flow.flowId);
        expect(orch.flowEditSource(flow.flowId).suggestion).toBeUndefined();
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

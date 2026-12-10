import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { CustomFlowDraft } from "#shared/custom-flows.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

const original: CustomFlowDraft = {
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
        const flow = orch.approveCustomFlow(original);
        await orch.act({ type: "setCustomStageModels", flowId: flow.flowId, stageId: "draft", models: ["Sonnet", "Opus"] });
        await orch.act({ type: "selectFlow", flowId: flow.flowId });

        // The selected flow is drawn as columns of each stage's candidate models.
        expect(orch.view().flowGraph?.stages).toEqual([
            { id: "custom-flow:draft", title: "First draft", kind: "agent", models: ["Sonnet", "Opus"], detail: "Writer: Draft copy." },
            expect.objectContaining({ id: "custom-flow:polish", title: "Polish", kind: "agent", models: expect.any(Array) }),
        ]);

        const source = orch.customFlowEditSource(flow.flowId);
        expect(source).toEqual({ flowId: flow.flowId, draft: original });

        const reply = await orch.converseCustomFlow({
            draft: source.draft, message: "Add a fact check after the draft", focus: ["draft"],
            conversation: [{ role: "you", text: "Hi" }, { role: "architect", text: "Hello" }],
        });
        expect(reply.reply).toBe("Added a fact check after the draft.");
        expect(reply.draft.stages.map(({ id }) => id)).toEqual(["draft", "check", "polish"]);
        const sent = JSON.parse(calls.at(-1)!.prompt);
        expect(sent).toMatchObject({ message: "Add a fact check after the draft", focus: ["draft"], conversation: [{ role: "you", text: "Hi" }, { role: "architect", text: "Hello" }] });
        expect(calls.at(-1)).toMatchObject({ role: "flow-architect", system: expect.stringContaining("Change only what the message asks for") });

        const version = orch.saveCustomFlow(reply.draft, flow.flowId);
        expect(version).toMatchObject({ flowId: flow.flowId, draft: reply.draft });
        expect(version.versionId).not.toBe(flow.versionId);
        expect(orch.view().flowGraph?.stages.map(({ title }) => title)).toEqual(["First draft", "Fact check", "Polish"]);
        expect(orch.view().flows.filter(({ id }) => id.startsWith("custom:"))).toHaveLength(1);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("opens built-in flows as copies: Plan as stages, UI Build as a text-only seed", async () => {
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

        const plan = orch.customFlowEditSource("plan-flesh-out");
        expect(plan.flowId).toBeNull();
        expect(plan.draft?.stages.map(({ kind }) => kind)).toEqual(["agent", "user", "agent"]);
        const ui = orch.customFlowEditSource("feature-ui");
        expect(ui).toMatchObject({ flowId: null, draft: null, note: expect.stringContaining("text-only") });
        expect(ui.seed?.stages.at(-1)?.kind).toBe("agent");

        // Saving a built-in creates a new flow, selects it, and leaves the built-in alone.
        const copy = orch.saveCustomFlow(plan.draft, null);
        expect(copy.flowId).toMatch(/^custom:/);
        expect(orch.view()).toMatchObject({ selectedFlowId: copy.flowId, flowGraph: { title: "Plan (edited)" } });
        expect(orch.view().flows.find(({ id }) => id === "plan-flesh-out")).toMatchObject({ label: "Plan" });
        expect(() => orch.saveCustomFlow(plan.draft, "plan-flesh-out")).toThrow("Only custom flows");
        expect(() => orch.saveCustomFlow({ ...plan.draft!, stages: [] }, null)).toThrow("at least one stage");
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

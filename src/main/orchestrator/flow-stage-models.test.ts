import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { FlowDraft } from "#shared/custom-flows.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import type { ModelRouter, RoutingObservation } from "./learning.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

const ideas: FlowDraft = {
    name: "Ideas",
    description: "Two models pitch; you pick.",
    stages: [
        { id: "pitch", kind: "arena", title: "Pitch", inputs: [{ kind: "request" }], role: "Inventor", instructions: "Pitch it.", output: "A pitch", contestants: 2, pick: "user", question: "Which pitch?" },
        { id: "write", kind: "agent", title: "Write up", inputs: [{ kind: "stage", stageId: "pitch" }], role: "Writer", instructions: "Write it up.", output: "Markdown" },
    ],
};

async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !check(); i++) await new Promise((resolve) => setImmediate(resolve));
    if (!check()) throw new Error("Timed out waiting.");
}

it("runs every flow's stages on any provider, by the routing rules UI Build's stages follow", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-flow-models-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        // Every flow runs in a project, like UI Build; a flow without code stages never touches its repository.
        db.insert(t.projects).values({ id: "notes", name: "Notes", path: root, baseBranch: "main" }).run();
        db.insert(t.settings).values({ key: "currentProject", value: "notes" }).run();
        const calls: { role: string; modelKey: string; textOnly?: boolean }[] = [];
        const recorded: RoutingObservation[] = [];
        const ranked: string[] = [];
        const modelRouter: ModelRouter = {
            // Routing prefers GPT for the flow's arena, so it leads.
            rank: (context, candidates) => {
                ranked.push(context.stage);
                return [...candidates].sort((a) => (a === "GPT-6.2 Sol" ? -1 : 1));
            },
            weights: (_, candidates) => Object.fromEntries(candidates.map((key) => [key, 0.5])),
            record: (observations) => { recorded.push(...observations); },
        };
        const orch = new Orchestrator({
            db, modelRouter,
            runtime: { run: async (call: typeof calls[number]) => {
                calls.push(call);
                return { data: { markdown: `${call.modelKey} wrote ${call.role}` }, threadId: "", usage: { inputTokens: 0, outputTokens: 0 } };
            } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: () => {},
            pickProject: async () => { throw new Error("A text flow needs no repository."); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();
        const flow = orch.approveFlow(ideas);

        // Any model may be in a flow stage's pool, not only Claude Code's.
        expect(orch.view().flows.find(({ id }) => id === flow.flowId)?.stageModelPools?.pitch).toEqual(["Opus", "Hydrogen", "Sonnet", "Muse Wonder", "Muse Spark", "GPT-6.2 Sol"]);
        await orch.act({ type: "setStageModels", flowId: flow.flowId, stageId: "pitch", models: ["Hydrogen", "GPT-6.2 Sol"] });
        await orch.act({ type: "setStageModels", flowId: flow.flowId, stageId: "write", models: ["Hydrogen"] });
        expect(orch.view().flows.find(({ id }) => id === flow.flowId)?.stageModelPools).toEqual({ pitch: ["Hydrogen", "GPT-6.2 Sol"], write: ["Hydrogen"] });

        await orch.act({ type: "selectFlow", flowId: flow.flowId });
        void orch.act({ type: "start", prompt: "A better onboarding" });
        await until(() => orch.view().specGap?.source === "Pitch");
        // Ranked like Design: the learned favourite leads, each contestant on a different model, text only.
        expect(ranked).toContain(`flow:${flow.flowId}:pitch`);
        expect(calls.map(({ role, modelKey, textOnly }) => [role, modelKey, textOnly])).toEqual([
            ["custom-flow:pitch#0", "GPT-6.2 Sol", true],
            ["custom-flow:pitch#1", "Hydrogen", true],
        ]);
        // The canvas gets this stage's learned weights, as it does for UI Build's stages.
        expect(orch.view().routeWeights?.["custom-flow:pitch"]).toEqual({ Hydrogen: 0.5, "GPT-6.2 Sol": 0.5 });

        await orch.act({ type: "specGap", id: orch.view().specGap!.id, answer: "Option 2" });
        await until(() => orch.view().modal?.kind === "result");
        expect(calls.at(-1)).toMatchObject({ role: "custom-flow:write", modelKey: "Hydrogen", textOnly: true });
        // Your pick teaches routing for that stage: the picked model wins, the other loses.
        expect(recorded.map(({ stage, modelKey, outcome }) => [stage, modelKey, outcome])).toEqual([
            [`flow:${flow.flowId}:pitch`, "Hydrogen", "win"],
            [`flow:${flow.flowId}:pitch`, "GPT-6.2 Sol", "loss"],
        ]);

        // UI Build's own pools are set through the same action, keyed by stage (and lane).
        const main = () => orch.view().flows.find(({ id }) => id === "feature-ui")?.stageModelPools;
        expect(Object.keys(main() ?? {})).toEqual(["design", "spec", "build:build", "build:test", "verify"]);
        await orch.act({ type: "setStageModels", flowId: "feature-ui", stageId: "design", models: ["GPT-6.2 Sol", "Hydrogen"] });
        await orch.act({ type: "setStageModels", flowId: "feature-ui", stageId: "build:test", models: ["Sonnet"] });
        // Verify never downgrades: a pool without an Opus-class model is refused.
        await orch.act({ type: "setStageModels", flowId: "feature-ui", stageId: "verify", models: ["Sonnet"] });
        expect(main()).toMatchObject({ design: ["GPT-6.2 Sol", "Hydrogen"], "build:test": ["Sonnet"], verify: ["Opus"] });
        expect(orch.view().stageConfigs.design).toEqual(["GPT-6.2 Sol", "Hydrogen"]);
        expect(orch.view().workerModels.test).toEqual(["Sonnet"]);

        // A custom split stage has one pool per lane, saved independently and used when that lane runs.
        const splitFlow = orch.approveFlow({
            name: "Split",
            description: "Two lanes, each with its own model pool.",
            stages: [
                {
                    id: "work", kind: "split", title: "Work", inputs: [{ kind: "request" }], output: "Markdown",
                    lanes: [
                        { id: "a", title: "Lane A", role: "A", instructions: "Do A.", output: "A" },
                        { id: "b", title: "Lane B", role: "B", instructions: "Do B.", output: "B" },
                    ],
                },
                { id: "summary", kind: "agent", title: "Summary", inputs: [{ kind: "stage", stageId: "work" }], role: "Editor", instructions: "Combine.", output: "Markdown" },
            ],
        });
        await orch.act({ type: "setStageModels", flowId: splitFlow.flowId, stageId: "work:a", models: ["Sonnet"] });
        await orch.act({ type: "setStageModels", flowId: splitFlow.flowId, stageId: "work:b", models: ["GPT-6.2 Sol"] });
        expect(orch.view().flows.find(({ id }) => id === splitFlow.flowId)?.stageModelPools).toEqual({
            "work:a": ["Sonnet"],
            "work:b": ["GPT-6.2 Sol"],
            summary: ["Opus", "Hydrogen", "Sonnet", "Muse Wonder", "Muse Spark", "GPT-6.2 Sol"],
        });
        await orch.act({ type: "flow.finish" });
        calls.length = 0;
        await orch.act({ type: "selectFlow", flowId: splitFlow.flowId });
        void orch.act({ type: "start", prompt: "Run both lanes" });
        await until(() => orch.view().modal?.kind === "result");
        // Lanes run in parallel, so in either order.
        expect(calls.filter(({ role }) => role.startsWith("custom-flow:work")).map(({ role, modelKey }) => [role, modelKey]).sort()).toEqual([
            ["custom-flow:work#0", "Sonnet"],
            ["custom-flow:work#1", "GPT-6.2 Sol"],
        ]);
        orch.dispose();
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

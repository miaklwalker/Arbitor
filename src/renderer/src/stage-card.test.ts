import { expect, it } from "vitest";
import type { ViewState } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, MODELS } from "#shared/models.ts";
import { stageCard } from "./stage-card.ts";

const models = MODELS.map(({ key, provider }) => ({ key, provider }));
const base = {
    models, stageConfigs: DEFAULT_STAGE_CONFIGS, workerModels: { build: ["Opus"], test: ["Opus"] }, workflowSteps: [],
    selectedFlowId: "custom:notes", flows: [
        { id: "feature-ui", label: "UI Build", description: "", stageModelPools: { audience: ["Opus"] } },
        { id: "custom:notes", label: "Notes", description: "", stageModelPools: { ideas: ["Opus", "Hydrogen"], pick: [] } },
    ],
} as unknown as ViewState;

it("describes a UI Build stage and a flow stage the same way, so one card draws both", () => {
    const design = stageCard(base, "design")!;
    const view = { ...base, flowGraph: { key: "r", title: "Notes", completedIds: [], stages: [
        { id: "custom-flow:ideas", title: "Ideas", kind: "arena", models: ["Opus", "Hydrogen"], contestants: 2, detail: "Two models compete." },
        { id: "custom-flow:pick", title: "Pick", kind: "user" },
    ] } } as ViewState;
    const arena = stageCard(view, "custom-flow:ideas")!;
    expect(Object.keys(design).sort()).toEqual(Object.keys(arena).sort());
    expect(design).toMatchObject({ title: "Design", pools: [{ models: DEFAULT_STAGE_CONFIGS.design }], settings: [{ label: "Max models per arena" }] });
    expect(arena).toMatchObject({ title: "Ideas", badge: "2 models, one per contestant", description: "Two models compete.", pools: [{ models: ["Opus", "Hydrogen"] }] });
    expect(arena.pools[0]!.set(["Opus"])).toEqual({ type: "setCustomStageModels", flowId: "custom:notes", stageId: "ideas", models: ["Opus"] });
    expect(stageCard(view, "custom-flow:pick")).toMatchObject({ badge: "You answer", pools: [] });
    // Build & Test has two pools; every pool saves through its own action.
    expect(stageCard(base, "parallel")!.pools.map(({ label, set }) => [label, set(["Opus"]).type])).toEqual([["Build models", "setWorkerModels"], ["Test models", "setWorkerModels"]]);
});

it("gives a stage added to UI Build a card on UI Build's canvas, saving to UI Build", () => {
    const view = { ...base, mainFlowGraph: { key: "f", title: "UI Build", completedIds: [], stages: [{ id: "custom-flow:audience", title: "Audience", kind: "agent", models: ["Opus"] }] } } as ViewState;
    expect(stageCard(view, "custom-flow:audience")!.pools[0]!.set(["Opus"])).toMatchObject({ flowId: "feature-ui", stageId: "audience" });
    expect(stageCard(view, "custom-flow:missing")).toBeNull();
});

import { expect, it } from "vitest";
import type { ViewState } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, MODELS } from "#shared/models.ts";
import { stageCard } from "./stage-card.ts";

const models = MODELS.map(({ key, provider }) => ({ key, provider }));
const base = {
    models, stageConfigs: DEFAULT_STAGE_CONFIGS, workerModels: { build: ["Opus"], test: ["Opus"] }, workflowSteps: [], designModelLimit: null,
    selectedFlowId: "feature-ui", flows: [
        {
            id: "feature-ui", label: "UI Build", description: "", stageModelPools: {
                design: DEFAULT_STAGE_CONFIGS.design, spec: ["Hydrogen"], "build:build": ["Sonnet"], "build:test": ["Hydrogen", "GPT-6.2 Sol"], verify: ["Opus"], audience: ["Opus"],
            },
        },
        { id: "custom:notes", label: "Notes", description: "", stageModelPools: { ideas: ["Opus", "Hydrogen"] } },
    ],
} as unknown as ViewState;

it("describes a UI Build stage and a flow stage by the same rules, so one card draws both", () => {
    const design = stageCard(base, "design")!;
    const view = { ...base, selectedFlowId: "custom:notes", flowGraph: { key: "custom:notes", title: "Notes", completedIds: [], stages: [
        { id: "custom-flow:ideas", title: "Ideas", kind: "arena", models: ["Opus", "Hydrogen"], contestants: 2, detail: "Two models compete." },
        { id: "custom-flow:pick", title: "Pick", kind: "user" },
    ] } } as ViewState;
    const arena = stageCard(view, "custom-flow:ideas")!;
    expect(Object.keys(design).sort()).toEqual(Object.keys(arena).sort());
    // Both are arenas: a pool of any model, a contestants setting, the same routing note.
    expect(design).toMatchObject({ title: "Design", badge: "3 models, one per contestant", pools: [{ models: DEFAULT_STAGE_CONFIGS.design }], settings: [{ label: "Contestants", value: "all" }] });
    expect(arena).toMatchObject({ title: "Ideas", badge: "2 models, one per contestant", description: "Two models compete.", pools: [{ models: ["Opus", "Hydrogen"] }], settings: [{ label: "Contestants", value: "2" }] });
    expect(design.notes).toEqual(arena.notes);
    expect(arena.pools[0]!.choices).toEqual(models);
    expect(design.pools[0]!.choices).toEqual(models);
    expect(design.pools[0]!.set(["Opus"])).toEqual({ type: "setStageModels", flowId: "feature-ui", stageId: "design", models: ["Opus"] });
    expect(arena.pools[0]!.set(["Opus"])).toEqual({ type: "setStageModels", flowId: "custom:notes", stageId: "ideas", models: ["Opus"] });
    expect(design.settings[0]!.set("2")).toEqual({ type: "setArenaSize", flowId: "feature-ui", stageId: "design", size: 2 });
    expect(arena.settings[0]!.set("3")).toEqual({ type: "setArenaSize", flowId: "custom:notes", stageId: "ideas", size: 3 });
    expect(stageCard(view, "custom-flow:pick")).toMatchObject({ badge: "You answer", pools: [] });
    expect(stageCard(base, "review")).toMatchObject({ badge: "You answer", pools: [] });
});

it("gives Build & Test one pool per lane, saved through the same action as every pool", () => {
    const card = stageCard(base, "parallel")!;
    expect(card.pools.map(({ label, models, set }) => [label, models, set(["Opus"])])).toEqual([
        ["Build models", ["Sonnet"], { type: "setStageModels", flowId: "feature-ui", stageId: "build:build", models: ["Opus"] }],
        ["Test models", ["Hydrogen", "GPT-6.2 Sol"], { type: "setStageModels", flowId: "feature-ui", stageId: "build:test", models: ["Opus"] }],
    ]);
});

it("gives a stage added to UI Build a card on UI Build's canvas, saving to UI Build", () => {
    const view = { ...base, flowGraph: { key: "feature-ui", title: "UI Build", completedIds: [], stages: [{ id: "custom-flow:audience", title: "Audience", kind: "agent", models: ["Opus"] }] } } as ViewState;
    expect(stageCard(view, "custom-flow:audience")).toMatchObject({ badge: "Pinned to Opus" });
    expect(stageCard(view, "custom-flow:audience")!.pools[0]!.set(["Opus"])).toMatchObject({ flowId: "feature-ui", stageId: "audience" });
    expect(stageCard(view, "custom-flow:missing")).toBeNull();
});

it("gives a custom split stage one pool per lane, like Build & Test", () => {
    const view = {
        ...base,
        flows: [{
            id: "custom:notes", label: "Notes", description: "", stages: [],
            stageModelPools: { "work:first": ["Sonnet"], "work:second": ["Hydrogen", "GPT-6.2 Sol"] },
        }],
        flowId: "custom:notes",
        flowGraph: {
            key: "r", title: "Notes", completedIds: [],
            stages: [{
                id: "custom-flow:work", title: "Work", kind: "split",
                lanes: [{ id: "first", title: "First" }, { id: "second", title: "Second" }],
            }],
        },
    } as ViewState;
    const card = stageCard(view, "custom-flow:work")!;
    expect(card.pools.map(({ label, models, set }) => [label, models, set(["Opus"])])).toEqual([
        ["First models", ["Sonnet"], { type: "setStageModels", flowId: "custom:notes", stageId: "work:first", models: ["Opus"] }],
        ["Second models", ["Hydrogen", "GPT-6.2 Sol"], { type: "setStageModels", flowId: "custom:notes", stageId: "work:second", models: ["Opus"] }],
    ]);
});

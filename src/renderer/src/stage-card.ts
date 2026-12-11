import type { Action, StageKey, ViewState } from "#shared/contract.ts";
import { customFlowModels } from "#shared/models.ts";
import { MAIN_FLOW_ID } from "#shared/main-flow.ts";
import { STAGE_DESCRIPTIONS } from "./stage-details.tsx";
import { MAIN_FLOW_STAGES } from "./main-flow-canvas.ts";

type ModelChoice = ViewState["models"][number];

/** One set of models a stage chooses from, and the action that saves a new set. */
export interface StageCardPool {
    label?: string;
    models: string[];
    choices: ModelChoice[];
    set: (models: string[]) => Action;
}

/** A choice of one value, like how many models an arena may use. */
export interface StageCardSetting {
    label: string;
    value: string;
    options: Array<{ value: string; label: string }>;
    set: (value: string) => Action;
}

/**
 * What the card a canvas stage header opens says, for any stage of any flow:
 * UI Build's own stages and every flow's stages are described the same way
 * and drawn by the same component.
 */
export interface StageCardModel {
    title: string;
    badge?: string;
    description: string;
    notes: string[];
    settings: StageCardSetting[];
    pools: StageCardPool[];
}

/** The badge a stage's card shows for its model pool, or who does the stage. */
function poolBadge(models: readonly string[], spread?: "contestant" | "lane"): string {
    if (models.length === 1) return `Pinned to ${models[0]}`;
    return spread ? `${models.length} models, one per ${spread}` : `${models.length} candidate models`;
}

const NEXT_RUN = "Changes apply to the next run.";

/** The card for the stage behind canvas column `stageId`, or null when the canvas has no such stage. */
export function stageCard(view: ViewState, stageId: string): StageCardModel | null {
    if (stageId.startsWith("custom-flow:")) return flowStageCard(view, stageId);
    const stage = MAIN_FLOW_STAGES.find(({ key }) => key === stageId);
    return stage ? mainStageCard(view, stage.key, stage.title) : null;
}

function mainStageCard(view: ViewState, stage: StageKey, title: string): StageCardModel {
    const notes = view.workflowSteps.filter((step) => step.stage === stage)
        .map((step) => `${step.label} · ${step.placement === "before" ? "before" : "after"} this stage${step.oneTime ? " · next run only" : ""}`);
    const pools: StageCardPool[] = [];
    const settings: StageCardSetting[] = [];
    if (stage === "design" || stage === "spec" || stage === "verify") {
        pools.push({ models: view.stageConfigs[stage], choices: view.models, set: (models) => ({ type: "setStageModels", stage, models }) });
    }
    if (stage === "parallel") {
        for (const track of ["build", "test"] as const) {
            pools.push({
                label: track === "build" ? "Build models" : "Test models",
                models: view.workerModels[track], choices: view.models,
                set: (models) => ({ type: "setWorkerModels", track, models }),
            });
        }
    }
    if (stage === "design") {
        settings.push({
            label: "Max models per arena",
            value: view.designModelLimit === null || view.designModelLimit === undefined ? "all" : String(view.designModelLimit),
            options: [{ value: "all", label: "All candidates" }, ...view.models.map((_, index) => ({ value: String(index + 1), label: String(index + 1) }))],
            set: (value) => ({ type: "setDesignModelLimit", limit: value === "all" ? null : Number(value) }),
        });
        notes.push("Arbiter uses routing weights to pick from the enabled candidates for the next run.");
    }
    if (pools.length) notes.push(NEXT_RUN);
    return {
        title, description: STAGE_DESCRIPTIONS[stage], notes, settings, pools,
        ...(pools.length === 1 ? { badge: poolBadge(pools[0]!.models) } : {}),
    };
}

function flowStageCard(view: ViewState, stageId: string): StageCardModel | null {
    const graph = view.flowGraph ?? view.mainFlowGraph;
    const stage = graph?.stages.find(({ id }) => id === stageId);
    // Stages added to UI Build belong to it, whichever flow is selected for the next idea.
    const flowId = view.flowGraph ? view.flowId ?? view.selectedFlowId : MAIN_FLOW_ID;
    const flow = view.flows.find(({ id }) => id === flowId);
    if (!stage || !flow || !flowId) return null;
    const rawId = stageId.slice("custom-flow:".length);
    if (stage.kind === "user") {
        return { title: stage.title, badge: "You answer", description: stage.detail ?? "This stage stops to ask you a question.", notes: [], settings: [], pools: [] };
    }
    const models = flow.stageModelPools?.[rawId] ?? [];
    const eligible = new Set(customFlowModels().map(({ key }) => key));
    const spread = stage.kind === "arena" ? "contestant" as const : stage.kind === "split" ? "lane" as const : undefined;
    return {
        title: stage.title, badge: poolBadge(models, spread),
        description: stage.detail ?? "A model does this stage.",
        notes: [`Tool-free stages use Claude Code. ${NEXT_RUN}`],
        settings: [],
        pools: [{ models, choices: view.models.filter(({ key }) => eligible.has(key)), set: (next) => ({ type: "setCustomStageModels", flowId, stageId: rawId, models: next }) }],
    };
}

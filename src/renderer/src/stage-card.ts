import type { Action, StageKey, ViewState } from "#shared/contract.ts";
import { FLOW_LIMITS } from "#shared/custom-flow-validate.ts";
import type { FlowCanvasStage } from "#shared/flows.ts";
import { BUILTIN_STAGES, MAIN_FLOW_ID } from "#shared/main-flow.ts";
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

/** A choice of one value, like how many contestants an arena runs. */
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

/**
 * One stage of one flow, as every card is built from it. UI Build's built-in
 * stages are stages like any other: Design is an arena, Build & Test a split
 * with a pool per lane, Verify a check, Review a stage you answer.
 */
interface CardStage {
    flowId: string;
    id: string;
    title: string;
    kind: FlowCanvasStage["kind"] | "input";
    description: string;
    pools: ReadonlyArray<{ key: string; label?: string }>;
    /** An arena's contestants; null when it runs its whole pool. */
    contestants?: number | null;
    /** The smallest arena it may be, and whether it may run its whole pool. */
    arena?: { min: number; whole: boolean };
}

const NEXT_RUN = "Changes apply to the next run.";
const ROUTING = "Arbiter ranks this pool by what routing has learned for each run, and skips disabled or spent models.";

/** The built-in stage each canvas column of UI Build stands for. */
const BUILTIN_OF_COLUMN: Partial<Record<StageKey, string>> = { design: "design", spec: "spec", parallel: "build", verify: "verify", review: "review" };

/** The stage behind canvas column `columnId`, of whichever flow the canvas shows. */
function cardStage(view: ViewState, columnId: string): CardStage | null {
    if (columnId.startsWith("custom-flow:")) {
        const graph = view.flowGraph ?? view.mainFlowGraph;
        const stage = graph?.stages.find(({ id }) => id === columnId);
        // Stages added to UI Build belong to it, whichever flow is selected for the next idea.
        const flowId = view.flowGraph ? view.flowId ?? view.selectedFlowId : MAIN_FLOW_ID;
        if (!stage || !flowId) return null;
        const id = columnId.slice("custom-flow:".length);
        const pools = stage.kind === "user" ? []
            : stage.kind === "split" && stage.lanes?.length
                ? stage.lanes.map((lane) => ({ key: `${id}:${lane.id}`, label: `${lane.title} models` }))
                : [{ key: id }];
        return {
            flowId, id, title: stage.title, kind: stage.kind,
            description: stage.detail ?? (stage.kind === "user" ? "This stage stops to ask you a question." : "A model does this stage."),
            pools,
            ...(stage.kind === "arena" ? { contestants: stage.contestants ?? 2, arena: { min: 2, whole: false } } : {}),
        };
    }
    const column = MAIN_FLOW_STAGES.find(({ key }) => key === columnId);
    if (!column) return null;
    const builtin = BUILTIN_STAGES.find(({ id }) => id === BUILTIN_OF_COLUMN[column.key]);
    if (!builtin) return { flowId: MAIN_FLOW_ID, id: column.key, title: column.title, kind: "input", description: STAGE_DESCRIPTIONS[column.key], pools: [] };
    return {
        flowId: MAIN_FLOW_ID, id: builtin.id, title: column.title, kind: builtin.kind,
        description: STAGE_DESCRIPTIONS[column.key], pools: builtin.pools,
        ...(builtin.kind === "arena" ? { contestants: view.designModelLimit ?? null, arena: { min: 1, whole: true } } : {}),
    };
}

/** The badge a stage's card shows: who does it, or its one pool. */
function badge(stage: CardStage, pools: StageCardPool[]): string | undefined {
    if (stage.kind === "user") return "You answer";
    if (pools.length !== 1) return undefined;
    const { models } = pools[0]!;
    if (models.length === 1) return `Pinned to ${models[0]}`;
    const spread = stage.kind === "arena" ? "contestant" : stage.kind === "split" ? "lane" : undefined;
    return spread ? `${models.length} models, one per ${spread}` : `${models.length} candidate models`;
}

/** The card for the stage behind canvas column `columnId`, or null when the canvas has no such stage. */
export function stageCard(view: ViewState, columnId: string): StageCardModel | null {
    const stage = cardStage(view, columnId);
    if (!stage) return null;
    const flowPools = view.flows.find(({ id }) => id === stage.flowId)?.stageModelPools ?? {};
    const pools: StageCardPool[] = stage.pools.map(({ key, label }) => ({
        ...(label ? { label } : {}),
        models: flowPools[key] ?? [],
        choices: view.models,
        set: (models) => ({ type: "setStageModels", flowId: stage.flowId, stageId: key, models }),
    }));
    const settings: StageCardSetting[] = [];
    if (stage.arena) {
        const most = stage.arena.whole ? view.models.length : FLOW_LIMITS.contestants;
        const sizes = Array.from({ length: Math.max(0, most - stage.arena.min + 1) }, (_, i) => String(stage.arena!.min + i));
        settings.push({
            label: "Contestants",
            value: stage.contestants == null ? "all" : String(stage.contestants),
            options: [...(stage.arena.whole ? [{ value: "all", label: "Whole pool" }] : []), ...sizes.map((value) => ({ value, label: value }))],
            set: (value) => ({ type: "setArenaSize", flowId: stage.flowId, stageId: stage.id, size: value === "all" ? null : Number(value) }),
        });
    }
    // Side steps are attached to columns of whichever flow the canvas shows.
    const notes = view.workflowSteps.filter((step) => step.stage === columnId)
        .map((step) => `${step.label} · ${step.placement === "before" ? "before" : "after"} this stage${step.oneTime ? " · next run only" : ""}`);
    if (pools.length) notes.push(`${ROUTING} ${NEXT_RUN}`);
    const shown = badge(stage, pools);
    return { title: stage.title, ...(shown ? { badge: shown } : {}), description: stage.description, notes, settings, pools };
}

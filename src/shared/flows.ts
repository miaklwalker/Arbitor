import type { FlowStage } from "./custom-flows.ts";
import { BUILTIN_STAGES, builtinColumn } from "./main-flow.ts";

export interface FlowCanvasStage {
    id: string;
    title: string;
    kind: "agent" | "user" | "arena" | "split" | "check" | "builtin";
    /** Candidate models of a stage a model does, drawn stacked in its column like Design's. */
    models?: readonly string[] | undefined;
    /** An arena's number of contestants. */
    contestants?: number | undefined;
    /** A split's lanes, each drawn as its own captioned band. */
    lanes?: ReadonlyArray<{ id: string; title: string; models?: readonly string[] | undefined }> | undefined;
    /** What the stage does, for its stage card: an agent's role and instructions, or your question. */
    detail?: string | undefined;
}

export interface FlowCanvasView {
    key: string;
    title: string;
    stages: readonly FlowCanvasStage[];
    completedIds: readonly string[];
    currentId?: string | undefined;
    currentState?: "running" | "waiting" | "paused" | undefined;
    /** The model that did (or is doing) each stage, by stage id. */
    stageModels?: Readonly<Record<string, string>> | undefined;
    /** The models of an arena's contestants or a split's lanes, in order, by stage id. */
    slotModels?: Readonly<Record<string, readonly string[]>> | undefined;
    /** The contestant an arena picked, by stage id. */
    chosen?: Readonly<Record<string, number>> | undefined;
}

export interface FlowOption {
    id: string;
    label: string;
    description: string;
    stages: readonly FlowCanvasStage[];
    stageModelPools?: Record<string, string[]>;
    /** The Flow Architect has a change to suggest, from how a recent run went. */
    suggested?: boolean;
}

/** Canvas node (and rail step) id of a flow's own stage. A built-in stage is drawn as its pipeline column instead (see `builtinColumn`). */
export function flowStageNodeId(stageId: string): string {
    return `custom-flow:${stageId}`;
}

/** Canvas node id of one candidate model inside a flow stage's column. */
export function flowModelNodeId(stageId: string, model: string): string {
    return `${stageId}@${model}`;
}

export function flowCanvasStages(stages: readonly FlowStage[], pools: Record<string, readonly string[]> = {}): FlowCanvasStage[] {
    return stages.map((stage) => {
        const { id, title, kind } = stage;
        const models = kind === "user" || kind === "builtin" ? undefined : pools[id];
        const detail = stage.kind === "builtin" ? BUILTIN_STAGES.find((item) => item.id === stage.id)?.about ?? ""
            : stage.kind === "user" ? stage.question
            : stage.kind === "split" ? stage.lanes.map((lane) => `${lane.title} (${lane.role}): ${lane.instructions}`).join("\n")
            : stage.kind === "arena" ? `${stage.contestants} × ${stage.role}: ${stage.instructions}\nPicked by ${stage.pick === "user" ? "you" : "a judge"}.`
            : stage.kind === "check" ? `${stage.role}: ${stage.instructions}\nSends work back to ${stages.find((item) => item.id === stage.sendBackTo)?.title ?? stage.sendBackTo}, at most ${stage.maxRounds}×.`
            : `${stage.role}: ${stage.instructions}`;
        return {
            id: (kind === "builtin" ? builtinColumn(id) : undefined) ?? flowStageNodeId(id), title, kind, detail: detail.length > 600 ? `${detail.slice(0, 599)}…` : detail,
            ...(models?.length ? { models: [...models] } : {}),
            ...(stage.kind === "arena" ? { contestants: stage.contestants } : {}),
            ...(stage.kind === "split" ? {
                lanes: stage.lanes.map((lane) => {
                    const laneModels = pools[`${id}:${lane.id}`];
                    return { id: lane.id, title: lane.title, ...(laneModels?.length ? { models: [...laneModels] } : {}) };
                }),
            } : {}),
        };
    });
}

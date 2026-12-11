/**
 * What the stage canvas draws: any flow, described as columns of nodes. The
 * canvas knows nothing about particular stages; every flow (the built-in UI
 * Build flow, Plan, and every custom or shared flow) is turned into this
 * description by a producer, and the canvas lays out, connects, lights and
 * animates it the same way.
 */
import type { WorkflowStepView } from "#shared/contract.ts";
import { type FlowCanvasStage, type FlowCanvasView, flowModelNodeId } from "#shared/flows.ts";

/** The learned routing weights behind a node: which arm (stage and model) it is. */
export interface CanvasRoute {
    stage: string;
    model: string;
}

export interface CanvasFlowNode {
    id: string;
    /** Shown under the node once it is lit, and in its capsule while it works. */
    label: string;
    /** Appended to the label, e.g. "part 2/3". */
    part?: string | undefined;
    /** Vertical position (0 to 1). Omitted: stacked evenly in its column or group. */
    y?: number;
    /** A larger resting orb: the column's only choice. */
    pinned?: boolean;
    route?: CanvasRoute;
    /** The label while its column is the current one, e.g. "3 options". */
    currentLabel?: string;
    /** Whether clicking it once lit opens its agent runs. Default: it has a label. */
    inspectable?: boolean;
    /** No label under the node (its column title already names it). */
    quiet?: boolean;
    /** A fixed caption in place of a label, for a stage you answer yourself. */
    caption?: { idle: string; waiting: string };
    /**
     * Lit exactly while the run reports it reached, rather than staying lit once
     * a light gets there: for a run that picks which of a stage's models does it.
     */
    exact?: boolean;
    /** Squeeze a long label to a column's width. */
    clampLabel?: boolean;
    /**
     * The id the node answers to for activity, selection and clicks when it is
     * one model of a stage: the stage's id. The node lights for it once lit.
     */
    target?: string;
}

/** Nodes stacked in their own band of a column, captioned (e.g. TEST over BUILD). */
export interface CanvasFlowGroup {
    label: string;
    nodes: CanvasFlowNode[];
}

export interface CanvasFlowColumn {
    id: string;
    title: string;
    /** Horizontal position (0 to 1). Omitted: columns are spread evenly. */
    x?: number;
    /** Clicking the title opens the stage's card. */
    editable: boolean;
    nodes?: CanvasFlowNode[];
    /** Bands of nodes instead of one stack. */
    groups?: CanvasFlowGroup[];
    /** When set, only these nodes carry work on to the next column (a picked winner). */
    feeds?: string[] | undefined;
    /** The nodes doing this column now; a return to it lands on the first. */
    focus?: string[];
    /** Side steps attached before or after the column. */
    steps?: readonly WorkflowStepView[];
    /** A quiet line under each lit node, e.g. "round 2/3". */
    sublabel?: string | null | undefined;
    /** Points with no node that work can loop back from, e.g. a planner. */
    anchors?: Array<{ id: string; y: number }>;
}

export interface CanvasFlow {
    /** A different key means a different run: the canvas starts over. */
    key: string;
    columns: CanvasFlowColumn[];
    /** Nodes (or columns, standing for their nodes) work has reached. */
    reached: string[];
    /** The column the run is on now. */
    current?: string | null | undefined;
}

/**
 * One stage of a definition flow as a canvas column: an arena's contestants
 * or a stage's candidate models stacked, a split's lanes as captioned bands,
 * a stage you answer as one node. Pushes the nodes work has reached onto `reached`.
 */
export function stageColumn(stage: FlowCanvasStage, flow: FlowCanvasView, reached: string[]): CanvasFlowColumn {
    const editable = stage.id.startsWith("custom-flow:");
    const pool = stage.models ?? [];
    const stageReached = reached.includes(stage.id);
    const modelNode = (id: string, model: string, pinned: boolean): CanvasFlowNode => ({
        id, label: model, pinned, route: { stage: stage.id, model }, clampLabel: true, target: stage.id, exact: true,
    });
    // Arena contestants and split lanes: one node per slot, its model the one that ran it (or will).
    const slotModel = (i: number) => flow.slotModels?.[stage.id]?.[i] || pool[i % Math.max(1, pool.length)] || "";
    if (stage.kind === "arena") {
        const ids = Array.from({ length: stage.contestants ?? 2 }, (_, i) => `${stage.id}#${i}`);
        if (stageReached) reached.push(...ids);
        const chosen = flow.chosen?.[stage.id];
        return {
            id: stage.id, title: stage.title, editable,
            nodes: ids.map((id, i) => modelNode(id, slotModel(i), false)),
            ...(chosen === undefined ? {} : { feeds: [`${stage.id}#${chosen}`] }),
        };
    }
    if (stage.kind === "split" && stage.lanes?.length) {
        const ids = stage.lanes.map((_, i) => `${stage.id}#${i}`);
        if (stageReached) reached.push(...ids);
        return {
            id: stage.id, title: stage.title, editable,
            groups: stage.lanes.map((lane, i) => ({ label: lane.title.toUpperCase(), nodes: [modelNode(ids[i]!, slotModel(i), false)] })),
        };
    }
    if (stage.kind !== "user" && pool.length) {
        const chosen = flow.stageModels?.[stage.id];
        const lead = chosen && pool.includes(chosen) ? chosen : pool[0];
        // Only the model that did the stage lights up, as in Design after the pick.
        if (stageReached && lead) reached.push(flowModelNodeId(stage.id, lead));
        return {
            id: stage.id, title: stage.title, editable,
            nodes: pool.map((model) => modelNode(flowModelNodeId(stage.id, model), model, pool.length === 1)),
        };
    }
    return {
        id: stage.id, title: stage.title, editable,
        nodes: [{
            id: stage.id, label: stage.title, y: 0.51, pinned: true, quiet: true, clampLabel: true, exact: true,
            inspectable: stage.kind !== "user",
            ...(stage.kind === "user" ? { caption: { idle: "Your input", waiting: "Waiting for you" } } : {}),
        }],
    };
}

/** The stages a flow's run has reached: done, and the one it is on. */
export function reachedStages(flow: FlowCanvasView): string[] {
    return [...flow.completedIds, ...(flow.currentId ? [flow.currentId] : [])];
}

/** A definition flow (Plan, custom, shared) as canvas columns: one column per stage. */
export function definitionCanvasFlow(flow: FlowCanvasView): CanvasFlow {
    const reached = ["idea", ...reachedStages(flow)];
    const columns: CanvasFlowColumn[] = [{
        id: "idea", title: "Idea", editable: false,
        nodes: [{ id: "idea", label: "Idea", y: 0.51, pinned: true, quiet: true, inspectable: false, exact: true }],
    }];
    for (const stage of flow.stages) columns.push(stageColumn(stage, flow, reached));
    const moving = flow.currentState === "running" || flow.currentState === "waiting";
    return { key: flow.key, columns, reached, current: moving ? flow.currentId ?? null : null };
}

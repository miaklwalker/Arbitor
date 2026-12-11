/**
 * Any flow's run as canvas columns. This is the only place that knows the
 * code pipeline's columns (the Design arena, Behavior, Build & Test's two
 * worker groups, Verify and Review); every other stage is drawn by
 * `stageColumn`, the same for every flow.
 */
import type { StageKey, TrackNode, VerifyState, WorkflowStepView } from "#shared/contract.ts";
import type { StageConfigs, WorkerTrack } from "#shared/models.ts";
import type { FlowCanvasView } from "#shared/flows.ts";
import { type CanvasFlow, type CanvasFlowColumn, type CanvasFlowGroup, type CanvasFlowNode, reachedStages, stageColumn } from "./canvas-flow.ts";
import { verifyLabel } from "./verify-view.ts";

export const MAIN_FLOW_KEY = "feature-ui";

export const MAIN_FLOW_STAGES: ReadonlyArray<{ key: StageKey; title: string; x: number }> = [
    { key: "idea", title: "Idea", x: 0.06 },
    { key: "design", title: "Design", x: 0.22 },
    { key: "spec", title: "Behavior", x: 0.4 },
    { key: "parallel", title: "Build & Test", x: 0.6 },
    { key: "verify", title: "Verify", x: 0.79 },
    { key: "review", title: "Review", x: 0.94 },
];

export interface MainFlowRun {
    stage: StageKey;
    stageConfigs: StageConfigs;
    parallelNodes: TrackNode[];
    lit: string[];
    workflowSteps?: readonly WorkflowStepView[] | undefined;
    workerCandidates?: Record<WorkerTrack, string[]> | undefined;
    designWinnerNodeId?: string | undefined;
    designModels?: string[] | undefined;
    verify?: VerifyState | undefined;
}

function stack(prefix: string, models: readonly string[], route: "design" | "spec" | null, label = (m: string) => m): CanvasFlowNode[] {
    return models.map((m) => ({
        id: `${prefix}${m.toLowerCase()}`, label: label(m), pinned: models.length === 1,
        ...(route ? { route: { stage: route, model: m } } : {}),
    }));
}

function workerGroups(parallel: readonly TrackNode[], candidates: MainFlowRun["workerCandidates"]): CanvasFlowGroup[] {
    return (["test", "build"] as const).map((track) => {
        const role = track === "test" ? "test" : "code";
        const tasks = parallel.filter(({ id }) => id.startsWith(`p_${role}_`));
        const used = new Set(tasks.map(({ model, label }) => model ?? label.split(" · ")[0]));
        const idle: TrackNode[] = (candidates?.[track] ?? [])
            .filter((model) => !used.has(model))
            .map((model) => ({ id: `candidate:${track}:${model}`, label: `${model} · ${track}` }));
        const nodes = [...tasks, ...idle].map(({ id, label, part, model }): CanvasFlowNode => {
            const key = model ?? (id.startsWith("candidate:") ? id.split(":")[2] : label.split(" · ")[0]);
            return { id, label, part, ...(key ? { route: { stage: track, model: key } } : {}) };
        });
        return { label: track.toUpperCase(), nodes };
    });
}

/**
 * A flow's run (or the flow selected for the next idea) as canvas columns.
 * `lit` overrides the run's lit nodes. `flow` is the flow with the run's
 * progress: its stages are laid out in order, built-in ones as the pipeline's
 * columns. The pipeline alone (or no flow, as in older recordings) keeps the
 * pipeline's own spacing.
 */
export function runCanvasFlow(run: MainFlowRun, lit: readonly string[] = run.lit, flow?: FlowCanvasView): CanvasFlow {
    const { stageConfigs: configs } = run;
    const steps = run.workflowSteps ?? [];
    const content: Record<StageKey, Omit<CanvasFlowColumn, "id" | "title" | "x" | "editable">> = {
        idea: { nodes: [{ id: "idea", label: "", y: 0.51, pinned: true }] },
        design: {
            nodes: stack("d_", configs.design, "design").map((node) => ({ ...node, currentLabel: "3 options" })),
            feeds: run.designWinnerNodeId ? [run.designWinnerNodeId] : undefined,
            focus: run.designModels ?? [],
        },
        spec: { nodes: stack("s_", configs.spec, "spec") },
        parallel: { groups: workerGroups(run.parallelNodes, run.workerCandidates), anchors: [{ id: "p_split", y: 0.47 }] },
        verify: { nodes: stack("v_", configs.verify, null, (m) => `${m} · verify`), sublabel: verifyLabel(run.verify) },
        review: { nodes: [{ id: "review", label: "", y: 0.5 }] },
    };
    const builtin = (key: StageKey, title: string, x?: number): CanvasFlowColumn => {
        const attached = steps.filter((step) => step.stage === key);
        return { id: key, title, ...(x === undefined ? {} : { x }), editable: true, ...content[key], ...(attached.length ? { steps: attached } : {}) };
    };
    const codeRun = !flow || flow.stages.some(({ kind }) => kind === "builtin");
    if (!flow || flow.stages.every(({ kind }) => kind === "builtin")) {
        return {
            key: flow?.key ?? MAIN_FLOW_KEY,
            current: run.stage,
            reached: ["idea", ...lit],
            columns: MAIN_FLOW_STAGES.map(({ key, title, x }) => builtin(key, title, x)),
        };
    }
    const reached = ["idea", ...lit, ...reachedStages(flow)];
    const columns: CanvasFlowColumn[] = [builtin("idea", "Idea")];
    for (const stage of flow.stages) {
        if (stage.kind === "builtin") {
            // Older recordings named a built-in stage by its flow stage id.
            const key = stage.id.replace(/^custom-flow:/, "").replace(/^build$/, "parallel");
            const known = MAIN_FLOW_STAGES.find((item) => item.key === key);
            if (known) columns.push(builtin(known.key, known.title));
        } else {
            columns.push(stageColumn(stage, flow, reached));
        }
    }
    return { key: flow.key, current: flow.currentId ?? (codeRun ? run.stage : null), reached, columns };
}

/** The columns a recorded return travels between: an old event names none. */
export function returnColumns(event: { from?: string; to?: string }): { from: string; to: string } {
    return { from: event.from ?? "review", to: event.to ?? "design" };
}

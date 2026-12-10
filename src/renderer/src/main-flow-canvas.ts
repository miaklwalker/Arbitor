/**
 * The built-in UI Build flow as canvas columns. This is the only place that
 * knows its stages: Idea, the Design arena, Behavior, Build & Test's two worker
 * groups, Verify and Review. The canvas draws it like any other flow.
 */
import type { StageKey, TrackNode, VerifyState, WorkflowStepView } from "#shared/contract.ts";
import type { StageConfigs, WorkerTrack } from "#shared/models.ts";
import type { CanvasFlow, CanvasFlowColumn, CanvasFlowGroup, CanvasFlowNode } from "./canvas-flow.ts";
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

/** The UI Build run (or the idle flow) as canvas columns. `lit` overrides the run's lit nodes. */
export function mainCanvasFlow(run: MainFlowRun, lit: readonly string[] = run.lit): CanvasFlow {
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
    return {
        key: MAIN_FLOW_KEY,
        current: run.stage,
        reached: ["idea", ...lit],
        columns: MAIN_FLOW_STAGES.map(({ key, title, x }) => {
            const attached = steps.filter((step) => step.stage === key);
            return { id: key, title, x, editable: true, ...content[key], ...(attached.length ? { steps: attached } : {}) };
        }),
    };
}

/** The columns a recorded return travels between: an old event names none. */
export function returnColumns(event: { from?: string; to?: string }): { from: string; to: string } {
    return { from: event.from ?? "review", to: event.to ?? "design" };
}

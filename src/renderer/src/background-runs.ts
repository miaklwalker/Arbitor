import type { AgentRunRef } from "#shared/contract.ts";
import { formatDuration } from "./run-duration.ts";

/** Runs that belong to a stage node on the canvas: d_/s_/p_/v_ nodes, plus Review and Idea. */
function onCanvas(nodeId: string): boolean {
    return /^(d|s|p|v)_/.test(nodeId) || nodeId === "review" || nodeId === "idea";
}

const JOB_NAMES: Record<string, string> = {
    "work-type": "Classifying work",
    "taste-review": "Taste review",
    "review-choices": "Review chips",
    "distill-taste": "Learning your taste",
    "workflow-suggestion": "Workflow suggestion",
    "prompt-gardener": "Prompt gardener",
};

export interface BackgroundJob {
    runId: string;
    nodeId: string;
    featureId?: string;
    name: string;
    model: string;
    elapsed: string;
}

/**
 * Background jobs running now, oldest first. Any feature counts: taste
 * distillation, suggestions and the gardener keep running after Pass, when the
 * view has already moved back to Idea.
 */
export function activeBackgroundJobs(runs: readonly AgentRunRef[], now: number): BackgroundJob[] {
    return runs
        .filter((run) => run.active && !onCanvas(run.nodeId))
        .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
        .map((run) => {
            const [model = "", title = ""] = run.label.split(" · ");
            const name = JOB_NAMES[run.nodeId] ?? (run.nodeId.startsWith("workflow:") ? title || "Advisory step" : run.nodeId);
            return {
                runId: run.runId, nodeId: run.nodeId, ...(run.featureId ? { featureId: run.featureId } : {}),
                name, model, elapsed: formatDuration(run.startedAt ? now - run.startedAt : 0),
            };
        });
}

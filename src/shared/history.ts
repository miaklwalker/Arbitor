import type { FlowCanvasView } from "./flows.ts";
import type { FlowEvent, MetaRoleKey, StageKey, TrackNode, WorkflowStepView } from "./contract.ts";
import type { StageConfigs, WorkerTrack } from "./models.ts";

export type HistoryWindow = 7 | 30 | 90;

export interface ModelOutcomeStats {
    projectId: string;
    stage: string;
    workType: string | null;
    modelKey: string;
    wins: number;
    losses: number;
}

export interface HandoffUsage {
    projectId: string;
    stage: string;
    modelKey: string;
    runs: number;
    inputTokens: number;
    outputTokens: number;
}

/** Tokens spent by background model jobs, apart from stage handoffs. */
export interface BackgroundUsage {
    projectId: string;
    role: MetaRoleKey;
    modelKey: string;
    /** The model came from the "auto" setting. */
    auto: boolean;
    runs: number;
    inputTokens: number;
    outputTokens: number;
}

export interface FeatureHistoryEntry {
    id: string;
    label: string;
    projectId: string;
    startedAt: number;
    status: string;
    /** Input plus output tokens; 0 when none were recorded. */
    stageTokens: number;
    backgroundTokens: number;
}

export interface FeatureRunSummary {
    request: string;
    status: string;
    stage: string;
    branch: string | null;
    summary: string;
    /** What a flow without the code pipeline produced. */
    resultMarkdown?: string;
    advisories: { title: string; summary: string }[];
}

/** One finished Taste Test: how well Arbiter knew your taste on that run. */
export interface TasteTestHistoryEntry {
    featureId: string;
    projectId: string;
    label: string;
    at: number;
    status: "running" | "grading" | "kept" | "discarded";
    overall: number | null;
    agreement: number | null;
    coverage: number | null;
    calibration: number | null;
}

export interface HistoryOverview {
    projects: { id: string; name: string }[];
    modelOutcomes: ModelOutcomeStats[];
    usage: HandoffUsage[];
    backgroundUsage: BackgroundUsage[];
    findings: { projectId: string; fault: string; count: number }[];
    summaries: FeatureHistoryEntry[];
    replays: FeatureHistoryEntry[];
    outcomesTruncated: boolean;
    /** Finished Taste Tests in the period, newest first. */
    tasteTests: TasteTestHistoryEntry[];
}

export interface ReplaySnapshot {
    flowGraph?: FlowCanvasView | undefined;
    stage: StageKey;
    iteration: number;
    stageConfigs: StageConfigs;
    designModels: string[];
    designWinnerNodeId?: string | undefined;
    parallelNodes: TrackNode[];
    workerCandidates?: Record<WorkerTrack, string[]>;
    workflowSteps?: WorkflowStepView[];
    lit: string[];
    status: string;
    runs: string[];
}

export type ReplayEvent =
    | { kind: "snapshot"; at: number; data: ReplaySnapshot }
    | { kind: "flow"; at: number; data: FlowEvent };

export interface RunReplay {
    events: ReplayEvent[];
    truncated: boolean;
}

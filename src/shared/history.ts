import type { FlowEvent, StageKey, TrackNode, WorkflowStepView } from "./contract.ts";
import type { StageConfigs } from "./models.ts";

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

export interface HistoryOverview {
    projects: { id: string; name: string }[];
    modelOutcomes: ModelOutcomeStats[];
    usage: HandoffUsage[];
    findings: { projectId: string; fault: string; count: number }[];
    replays: { id: string; label: string; projectId: string; startedAt: number; status: string }[];
    outcomesTruncated: boolean;
}

export interface ReplaySnapshot {
    stage: StageKey;
    iteration: number;
    stageConfigs: StageConfigs;
    designModels: string[];
    parallelNodes: TrackNode[];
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

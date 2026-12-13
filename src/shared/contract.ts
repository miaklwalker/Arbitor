import type { EffortConfig } from "./effort.ts";
import type { ProviderQuota } from "./quota.ts";
import type { FlowCanvasView, FlowOption } from "./flows.ts";
import type { CustomFlowAuthoring, FlowDraft, FlowVersion, FlowArchitectReply, FlowArchitectTurn, FlowEditSource, FlowQuestionCard } from "./custom-flows.ts";
import type { FeatureRunSummary, HistoryOverview, HistoryWindow, RunReplay } from "./history.ts";
import type { LovedOverview } from "./loved.ts";
import type { Provider, StageConfigs, WorkerTrack } from "./models.ts";

/** v16's six visible stages. */
export type StageKey = "idea" | "design" | "spec" | "parallel" | "verify" | "review";

export type LoopBackTarget = "design" | "spec" | "parallel" | "verify";

export const LOOP_BACK_TARGETS: Record<StageKey, readonly LoopBackTarget[]> = {
    idea: [],
    design: [],
    spec: ["design"],
    parallel: [],
    verify: ["parallel", "spec", "design"],
    review: ["design", "spec", "parallel", "verify"],
};

export const LOOP_BACK_LABELS: Record<LoopBackTarget, string> = {
    design: "Design Arena",
    spec: "Behavior",
    parallel: "Build & Test",
    verify: "Verify",
};

/**
 * Background jobs outside the stages, each with its own model: work-type tagging,
 * the taste review and review chips, taste distillation, workflow suggestions, the
 * prompt gardener, and custom advisory steps that name no model pool.
 */
export const META_ROLES = ["workType", "tasteReview", "reviewChoices", "distillTaste", "suggestion", "promptGardener", "advisory", "tasteProxy"] as const;
export type MetaRoleKey = (typeof META_ROLES)[number];
/** A model key per background job. `tasteReview` may also be "auto": the top-ranked Behavior model. */
export type MetaModelConfigs = Record<MetaRoleKey, string>;
export const AUTO_META_MODEL = "auto";
export const DEFAULT_META_MODELS: MetaModelConfigs = {
    workType: "Opus", tasteReview: AUTO_META_MODEL, reviewChoices: "Opus", distillTaste: "Opus",
    suggestion: "Opus", promptGardener: "Opus", advisory: "Opus", tasteProxy: "Opus",
};
export const META_ROLE_LABELS: Record<MetaRoleKey, string> = {
    workType: "Classify work",
    tasteReview: "Taste review",
    reviewChoices: "Review chips",
    distillTaste: "Learn taste",
    suggestion: "Workflow suggestions",
    promptGardener: "Prompt gardener",
    advisory: "Advisory steps",
    tasteProxy: "Taste Test proxy",
};

/**
 * How a run decides. `tasteTest`: the Taste Proxy makes every decision a modal
 * would ask you, from your learned preferences only; permission prompts still
 * come to you, nothing merges, and you grade its choices at the end.
 */
export type RunMode = "normal" | "tasteTest";

/** Where in a run the Taste Proxy decided. */
export type TasteTestSite = "design" | "behavior" | "interaction" | "question" | "review" | "return";

export type TasteTestVerdict = "agree" | "disagree" | "unsure";

/** One decision the Taste Proxy made, as the scorecard shows it. */
export interface TasteTestDecisionView {
    id: string;
    site: TasteTestSite;
    /** What was being decided, in a line or a short paragraph. */
    prompt: string;
    /** What was on offer. `html` is a prototype's mockup. */
    options: { id: string; label: string; detail?: string; html?: string }[];
    /** The option ids the proxy chose (several for behavior triage). */
    chosen: string[];
    /** The proxy's answer in words. */
    answer: string;
    /** The preferences it named, as they read when it decided. */
    cited: string[];
    confidence: number;
    rationale: string;
    /** Nothing it knew applied, so it took the fixed default. */
    uncovered: boolean;
    /** False for procedural picks (where findings went): shown, not graded. */
    scored: boolean;
    verdict: TasteTestVerdict | null;
    /** Your pick (an option id) or your answer, when you'd have chosen otherwise. */
    myAnswer: string | null;
    note: string | null;
}

export interface TasteTestScores {
    /** Share of graded decisions you agreed with; null until one is graded. */
    agreement: number | null;
    /** Share of scored decisions a preference covered. */
    coverage: number | null;
    /** 1 minus the mean squared gap between confidence and your verdict; null until graded. */
    calibration: number | null;
    graded: number;
    total: number;
}

/** The feature branch running so you can see the real result at Review. */
export interface PreviewView {
    status: "starting" | "running" | "failed" | "stopped" | "unconfigured";
    /** The saved or detected command (placeholders unfilled), and whether it was a guess. */
    command: string;
    url?: string;
    detected: boolean;
    /** Filled-in URL to show inside Review; absent for apps that open their own window. */
    liveUrl?: string;
    log?: string;
    error?: string;
}

/** One Design Arena option: a real, rendered HTML mockup from one model. */
export interface Prototype {
    id: string;
    tag: string;
    name: string;
    pitch: string;
    /** A self-contained HTML document, shown in a sandboxed iframe. */
    html: string;
    modelKey: string;
    loved?: boolean;
    loveNote?: string;
}

/** One Design Arena round, kept in creation order from 1. */
export interface DesignRound {
    /** 1-based, in creation order. */
    round: number;
    /** "Initial batch" | `Remixed "<name>"[ · <note>]` | `After "None of these"[ · <note>]` */
    reason: string;
    prototypes: Prototype[];
    /** Ids of prototypes (in any round) used as a "More like this" source. Only present on the round that contains the source. */
    sourceIds?: string[];
    /** True while this round is still generating (prototypes may be empty). */
    pending?: boolean;
    /** Models that failed in this round. */
    failedModels?: string[];
}

/** One interaction rule the Behavior stage asks you to pick, like v16's Escape rule. */
export interface BehaviorDecision {
    id: string;
    question: string;
    options: Array<{ id: string; label: string; summary: string; html: string }>;
}

/** A node in the Build & Test column: one track of one task. */
export interface TrackNode {
    id: string;
    label: string;
    /** The worker's model key. */
    model?: string;
    /** Which part of a sequential plan the worker is on, e.g. "part 2/3". */
    part?: string;
}

export type Fault = "test" | "code" | "spec" | "design";

export type BehaviorCheckStatus = "waiting" | "checking" | "passed" | "failed";

export interface VerifyBehaviorCheck {
    status: "passed" | "failed";
    evidence: string;
}

/** One verifier pass: over a task, or (taskId "feature") over the merged feature. */
export interface VerifyRound {
    taskId: string;
    taskTitle: string;
    /** 1-based; counts every pass, also after a clarification reset the budget. */
    round: number;
    verifier: string;
    verdict: "pass" | "fail";
    summary: string;
    findings: Array<{ fault: Fault; nodeId?: string; note: string }>;
    /** Per-behavior Build and Code results, in spec behavior order. */
    behaviors?: Array<{ build: VerifyBehaviorCheck; code: VerifyBehaviorCheck }>;
    at: number;
}

export interface VerifyTaskState {
    taskId: string;
    title: string;
    status: "queued" | "running" | "verifying" | "done" | "failed";
    /** Rounds used in the current budget, out of maxRounds; past it Arbiter asks you. */
    round: number;
    maxRounds: number;
    /** Tracks re-running on the verifier's findings right now (empty otherwise). */
    fixing: Array<"code" | "test">;
}

export interface VerifyState {
    tasks: VerifyTaskState[];
    /** Every round of the feature, oldest first. */
    rounds: VerifyRound[];
    spec?: { title: string; text: string; behaviors: string[] };
}

export interface PermissionPrompt {
    id: string;
    nodeId?: string;
    agent: string;
    title: string;
    detail?: string;
}

export interface SpecGapPrompt {
    source?: string;
    id: string;
    question: string;
    context?: { label: string; text: string }[];
    card?: FlowQuestionCard;
    error?: string;
}

export type OnboardingStep = "connect" | "scan" | "propose" | "calibrate" | "ready";

export interface AccountStatus {
    provider: Provider;
    label: "Claude Code" | "Antigravity" | "OpenAI" | "Muse Code";
    state: "detecting" | "connected" | "missing";
    /** Model keys. */
    models: string[];
    reason?: string;
}

export type ScanState =
    | { kind: "idle" }
    | { kind: "scanning"; path: string }
    | { kind: "done"; path: string; name: string; chips: string[] }
    | { kind: "error"; path: string; message: string };

export interface CalibrationQuestion {
    id: string;
    prompt: string;
    a: string;
    b: string;
}

export interface OnboardingView {
    kind: "onboarding";
    step: OnboardingStep;
    /** Always [Claude Code, Antigravity, OpenAI, Muse Code], in that order. */
    accounts: AccountStatus[];
    scan: ScanState;
    /** The draft pools. */
    stageConfigs: StageConfigs;
    /** True when no Opus-class model is available. */
    verifyBlocked: boolean;
    calibration: { index: number; total: number; question: CalibrationQuestion | null; picks: Record<string, "a" | "b">; skipped: boolean };
    /** Set when Finish couldn't commit. */
    error?: string;
}

export interface SavedIdeaView {
    id: string;
    projectId: string | null;
    flowId: string | null;
    title: string;
    prompt: string;
    notes: string;
    status: "saved" | "promoted" | "archived";
}

export interface BehaviorItem {
    id: string;
    title: string;
    description: string;
    category?: string;
    /** Short, scannable prose with optional `[[phrase text|partId]]` links to UI parts. */
    summary?: string;
    /** Scoped inline-CSS HTML miniature of the affected UI area with `data-part="<partId>"` sub-parts. */
    xray?: { scope: string; html: string };
}

export type BehaviorVerdict = "unreviewed" | "agree" | "important" | "notNeeded" | "wrong";

export interface BehaviorTarget {
    part: string;
    phrase: string;
    note?: string;
}

export interface BehaviorAnswer {
    id: string;
    verdict: BehaviorVerdict;
    note?: string;
    targets?: BehaviorTarget[];
}

/** What the centered v16 modal is showing. `null` hides it (work is in flight). */
export type ModalView =
    | OnboardingView
    | { kind: "idea"; prompt: string; project: string | null; followUpIdea?: string; completedReview?: boolean; reviewHasProposal?: boolean; savedCount?: number; saved?: boolean; saveError?: string; savedIdeas?: SavedIdeaView[]; reviewProposal?: string }
    | { kind: "savedIdeas"; ideas: SavedIdeaView[]; projects: { id: string; name: string }[]; flows: FlowOption[]; error?: string }
    /** What a flow without the code pipeline produced: its last stage's output, for you to read and finish. */
    | { kind: "result"; title: string; markdown: string }
    | {
        kind: "design";
        prototypes: Prototype[];
        modelCount: number;
        revisionFeedback: string;
        pickedProtoId?: string;
        loveError?: string;
        /** Models that failed and have no prototypes here. */
        failedModels?: string[];
        round?: number;
        rounds?: DesignRound[];
        liveRound?: number;
        designModels?: string[];
        busy?: { mode: "more" | "none"; protoName?: string; note: string };
        steerError?: string;
    }
    | { kind: "spec"; specModel: string; protoName: string; decision: BehaviorDecision }
    | { kind: "behaviorAnswers"; specModel: string; protoName: string; items: BehaviorItem[] }
    | {
          kind: "review";
          /** The first line of the request, shortened for the header. */
          title: string;
          /** Your original request, verbatim. */
          request: string;
          /** Discrete items from the locked behavior spec; empty when it lists none. */
          requirements: { tag: string; text: string }[];
          /** Active time; `total` is always present. */
          durations: { label: "design" | "build" | "total"; ms: number }[];
          specModel?: string;
          /** What Pass would merge: the real changes on the feature branch, not the Stage-2 sketch. */
          diff: ReviewDiff;
          protoName: string;
          protoHtml: string;
          designer: string;
          verifier: string;
          iteration: number;
          summary: string;
          branch: string;
          suggestions: string[];
          evolution?: { fingerprint: string; title: string; summary: string; canTryOnce: boolean; error?: string };
          advisories?: { stepId: string; title: string; summary: string }[];
          chips: string[];
          /** Pass merged the branch; the reflection panel shows next (v16). */
          passed: boolean;
          merged: string;
          reflection: "saved" | "none" | null;
          /** The feature branch running live, to compare with the concept. */
          preview?: PreviewView;
      }
    /**
     * Findings that need you to pick where work goes: a failed verification, or
     * an agent (Behavior, the split planner) asking to revisit an earlier stage.
     * `suggested` is the agent's own pick, preselected; it never goes by itself.
     */
    | {
          kind: "verifyFailed";
          title: string;
          findings: string;
          targets: LoopBackTarget[];
          suggested?: { target: LoopBackTarget; nodes: string[]; label: string };
      }
    /** A Taste Test finished: grade each choice the proxy made, rate the result, keep or discard it. */
    | {
          kind: "tasteTest";
          title: string;
          request: string;
          decisions: TasteTestDecisionView[];
          scores: TasteTestScores;
          overall: number | null;
          /** Code flows: the branch, the diff and the chosen concept. */
          branch?: string;
          diff?: ReviewDiff;
          protoName?: string;
          protoHtml?: string;
          /** Flows without the code pipeline: what the last stage produced. */
          result?: string;
          preview?: PreviewView;
      }
    | { kind: "error"; message: string; canRetry: boolean };

export interface WorkflowStepView {
    id: string;
    label: string;
    stage: StageKey;
    placement: "before" | "after";
    status: "planned" | "active" | "done";
    oneTime?: boolean;
}

export interface ViewState {
    effortConfig?: EffortConfig;
    flows: FlowOption[];
    /** Selection for the next idea. An active run keeps its pinned flow. */
    selectedFlowId: string;
    /** The flow on the canvas, every stage of it (built-in ones too), with the run's progress through it. */
    flowGraph?: FlowCanvasView;
    /** The flow the run is running. */
    flowId?: string;
    featureId: string | null;
    stage: StageKey;
    status: string;
    iteration: number;
    moving: boolean;
    modal: ModalView | null;
    stageConfigs: StageConfigs;
    workerModels: Record<WorkerTrack, string[]>;
    workerCandidates: Record<WorkerTrack, string[]>;
    models: { key: string; provider: Provider }[];
    disabledProviders: Provider[];
    designModelLimit?: number | null;
    designWinnerNodeId?: string;
    activeSpecModel?: string;
    /** Design nodes taking part in this run (v16 `state.designModels`). */
    designModels: string[];
    parallelNodes: TrackNode[];
    /**
     * What routing has learned, per stage and model: the expected win rate, 0 to 1
     * (unseen models sit at the prior, 2/3). The canvas draws resting lines by it.
     */
    /** Learned weights by canvas route (a node's `route.stage`), for every flow's pooled stages. */
    routeWeights?: Record<string, Record<string, number>>;
    workflowSteps: WorkflowStepView[];
    /** The verifier's loop per task: rounds so far, findings, and which tracks are fixing now. */
    verify: VerifyState;
    /** Node ids lit so far, so a reload repaints the canvas. */
    lit: string[];
    /** Non-parallel node ids currently re-running work sent back to them (e.g. d_hydrogen, s_hydrogen). */
    fixingNodes?: string[];
    /** Permission and spec-gap prompts sit on top of whatever the stage shows. */
    permission: PermissionPrompt | null;
    specGap: SpecGapPrompt | null;
    /** Agent runs whose streams the renderer joins through useChat. */
    agentRuns: AgentRunRef[];
    /** Set while the run on the canvas is a Taste Test. */
    tasteTest?: { deciding: string | null; decided: number };
    /** The model each background job uses. */
    metaModels: MetaModelConfigs;
}

export interface ReviewDiff {
    files: Array<{ path: string; status: string; additions: number; deletions: number }>;
    /** Unified diff against the base branch, cut at ~300 KB for the modal (the full patch is the "diff" artifact). */
    patch: string;
    truncated: boolean;
}

export interface AgentRunRef {
    runId: string;
    nodeId: string;
    featureId?: string;
    threadId: string;
    label: string;
    active: boolean;
    /** When the run started (ms since epoch). */
    startedAt?: number;
}

/** Ask the canvas to send wisps along edges (v16 `sendLight`), or loop back (return arc). */
export type FlowEvent =
    | { kind: "light"; pairs: Array<{ from: string; to: string }>; duration?: number }
    /** The whole run goes back from one column to an earlier one (recordings before this name none: Review to Design). */
    | { kind: "return"; from?: string; to?: string }
    /** Animate a return from a stage node to one or more earlier nodes. */
    | { kind: "sendBack"; from: string; to: string[]; rewindTo?: string }
    | { kind: "reset" };

/** Everything the renderer can ask the orchestrator to do. */
export type Action =
    | { type: "setEffortConfig"; config: EffortConfig }
    | { type: "start"; prompt: string; mode?: RunMode }
    | { type: "selectFlow"; flowId: string }
    /** You have read a flow's result: the run is done. */
    | { type: "flow.finish" }
    | { type: "customFlow.dismissSuggestion"; flowId: string }
    /** Save the project's preview command (and URL for web apps), then restart the preview. */
    | { type: "preview.configure"; command: string; url?: string }
    | { type: "preview.restart" }
    | { type: "preview.stop" }
    /** Choose the model for one or more background jobs (saved across restarts). */
    | { type: "setMetaModels"; configs: Partial<MetaModelConfigs> }
    | { type: "savedIdeas.save"; prompt: string }
    | { type: "savedIdeas.capture"; prompt: string }
    | { type: "savedIdeas.open"; draft: string }
    | { type: "savedIdeas.close" }
    | { type: "savedIdeas.edit"; id: string; title: string; prompt: string; notes: string; projectId: string | null; flowId: string | null }
    | { type: "savedIdeas.archive"; id: string }
    | { type: "savedIdeas.restore"; id: string }
    | { type: "savedIdeas.start"; id: string }
    | { type: "chooseProject" }
    /** `rejected`: cards you said No to (and didn't restore) before picking. */
    | { type: "pickPrototype"; id: string; rejected?: string[] }
    | { type: "iterateDesign"; mode: "more" | "none"; protoId?: string; note?: string; rejected?: string[] }
    | { type: "lovePrototype"; id: string; loved: boolean; note?: string }
    | { type: "loved.set"; featureId: string; protoId: string; loved: boolean; note?: string }
    | { type: "loved.newRun"; items: { featureId: string; protoId: string }[] }
    | { type: "lockBehavior"; optionId: string }
    | { type: "submitBehaviorAnswers"; answers: BehaviorAnswer[] }
    | { type: "pass" }
    | { type: "openCompletedReview" }
    | { type: "reflect"; choice: number | null }
    | { type: "resolveEvolution"; fingerprint: string; choice: "add" | "try-once" | "decline" }
    /** `nodes`: only these nodes of the target stage re-run (e.g. one design model). */
    | { type: "sendBack"; target?: LoopBackTarget; nodes?: string[]; chips: string[]; text: string }
    | { type: "reset" }
    /** Stop the agents now; the feature pauses where it is and Retry resumes it. */
    | { type: "stop" }
    | { type: "retry" }
    | { type: "setProviderEnabled"; provider: Provider; enabled: boolean }
    /**
     * How many contestants an arena stage of any flow runs (UI Build's Design
     * included). `null`: every model in its pool, for a stage that allows it.
     */
    | { type: "setArenaSize"; flowId: string; stageId: string; size: number | null }
    /** The model pool of one stage of any flow: `stageId` is a pool key (a stage id, or `stageId:lane`). */
    | { type: "setStageModels"; flowId: string; stageId: string; models: string[] }
    | { type: "onboarding.continue" }
    | { type: "onboarding.retryDetect" }
    | { type: "onboarding.chooseRepo" }
    | { type: "onboarding.scan" }
    | { type: "onboarding.skipScan" }
    | { type: "onboarding.toggleModel"; stage: keyof StageConfigs; model: string }
    | { type: "onboarding.pick"; questionId: string; choice: "a" | "b" }
    | { type: "onboarding.skipCalibration" }
    | { type: "onboarding.finish" }
    | { type: "onboarding.restart" }
    | { type: "tasteTest.grade"; decisionId: string; verdict: TasteTestVerdict; myAnswer?: string; note?: string }
    | { type: "tasteTest.rate"; overall: number }
    /** Ends a graded Taste Test: keep its branch for a manual merge, or discard it. */
    | { type: "tasteTest.finish"; keep: boolean }
    | { type: "permission"; id: string; allow: boolean }
    | { type: "specGap"; id: string; answer: string };

/** The bridge the preload script exposes as `window.arbiter`. */
export interface ArbiterBridge {
    getState(): Promise<ViewState>;
    readQuota(provider: Provider): Promise<ProviderQuota>;
    act(action: Action): Promise<void>;
    onState(listener: (state: ViewState) => void): () => void;
    onFlow(listener: (event: FlowEvent) => void): () => void;
    /** Replay then tail one agent run's TanStack AI stream chunks. */
    joinRun(runId: string, onChunk: (chunk: unknown) => void, onEnd: () => void): () => void;
    hydrateThread(threadId: string): Promise<{ messages: unknown[]; activeRunId: string | null }>;
    /**
     * Every run (live or past) behind a node, oldest first. Defaults to the current
     * feature; background jobs can outlive it (after Pass), so they pass their own.
     */
    listRuns(nodeId: string, featureId?: string): Promise<RunSummary[]>;
    flowPropose: CustomFlowAuthoring["propose"];
    flowApprove: CustomFlowAuthoring["approve"];
    /** The flow as the editor opens it. */
    flowEditSource(flowId: string): Promise<FlowEditSource>;
    /** One message to the Flow Architect about the draft being edited. */
    flowConverse(turn: FlowArchitectTurn): Promise<FlowArchitectReply>;
    /** Saves an edited draft: the flow's next version, or a new custom flow when `flowId` is null. */
    flowSave(draft: FlowDraft, flowId: string | null): Promise<FlowVersion>;
    historyOverview(days?: HistoryWindow): Promise<HistoryOverview>;
    featureSummary(featureId: string): Promise<FeatureRunSummary | null>;
    runReplay(featureId: string): Promise<RunReplay>;
    lovedOverview(): Promise<LovedOverview>;
}

export interface RunSummary {
    runId: string;
    threadId: string;
    nodeId: string;
    label: string;
    active: boolean;
    startedAt: number;
    endedAt: number | null;
}

export const IPC = {
    getState: "arbiter:get-state",
    readQuota: "arbiter:read-quota",
    act: "arbiter:act",
    state: "arbiter:state",
    flow: "arbiter:flow",
    join: "arbiter:join",
    leave: "arbiter:leave",
    chunk: "arbiter:chunk",
    end: "arbiter:end",
    hydrate: "arbiter:hydrate",
    listRuns: "arbiter:list-runs",
    flowPropose: "arbiter:flow-propose",
    flowApprove: "arbiter:flow-approve",
    flowEditSource: "arbiter:flow-edit-source",
    flowConverse: "arbiter:flow-converse",
    flowSave: "arbiter:flow-save",
    historyOverview: "arbiter:history-overview",
    featureSummary: "arbiter:feature-summary",
    runReplay: "arbiter:run-replay",
    lovedOverview: "arbiter:loved-overview",
} as const;

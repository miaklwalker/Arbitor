/**
 * A stage can consume the run's original request or a prior stage's output.
 * From an arena, `take: "all"` passes every candidate (the chosen one marked)
 * instead of only the chosen one.
 */
export type StageSource =
    | { kind: "request" }
    | { kind: "stage"; stageId: string; take?: "chosen" | "all" | undefined };

export interface FlowQuestionCard {
    html?: string | undefined;
    choices?: string[] | undefined;
}

interface FlowStageBase {
    id: string;
    title: string;
    inputs: StageSource[];
}

/** One lane of a split stage: its own role and brief, run in parallel with the others. */
export interface FlowLane {
    id: string;
    title: string;
    role: string;
    instructions: string;
}

export type FlowStage =
    | (FlowStageBase & {
        kind: "agent";
        role: string;
        instructions: string;
        output: string;
    })
    | (FlowStageBase & {
        kind: "user";
        question: string;
        card?: FlowQuestionCard | undefined;
    })
    /** Several models do the same task in parallel; you (or a judge model) pick the one that goes on. */
    | (FlowStageBase & {
        kind: "arena";
        role: string;
        instructions: string;
        output: string;
        /** How many candidates, each from a different model where the pool allows. */
        contestants: number;
        pick: "user" | "judge";
        /** What you are asked when you pick. */
        question: string;
        /** What the judge weighs when it picks. */
        criteria?: string | undefined;
    })
    /** Lanes with their own roles run in parallel, like Build and Test; their outputs go on together. */
    | (FlowStageBase & {
        kind: "split";
        lanes: FlowLane[];
        output: string;
    })
    /** A gate: a model checks the work and, when it fails, sends it back to an earlier stage with its feedback. */
    | (FlowStageBase & {
        kind: "check";
        role: string;
        instructions: string;
        sendBackTo: string;
        /** Send-backs allowed before the work goes on anyway, with the findings attached. */
        maxRounds: number;
    })
    /** One of the UI Build flow's code stages (see main-flow.ts); only valid in that flow. */
    | (FlowStageBase & { kind: "builtin" });

export type FlowStageKind = FlowStage["kind"];

/** The Architect proposes a draft. The app assigns identity on approval. */
export interface FlowDraft {
    name: string;
    description: string;
    stages: FlowStage[];
}

export interface FlowVersion {
    flowId: string;
    versionId: string;
    draft: FlowDraft;
}

export interface StageCandidate {
    modelKey: string;
    markdown: string;
}

export type StageOutput =
    | { kind: "agent"; markdown: string; modelKey: string }
    | { kind: "user"; answer: string }
    /** `chosen` is null until the pick; `why` is the judge's reasoning. */
    | { kind: "arena"; candidates: StageCandidate[]; chosen: number | null; why?: string | undefined }
    | { kind: "split"; lanes: Record<string, StageCandidate> }
    /** `exhausted`: failed with no send-backs left, so the work went on with the findings. */
    | { kind: "check"; passed: boolean; round: number; markdown: string; modelKey: string; exhausted?: boolean | undefined };

export type CustomFlowRunState =
    | { kind: "running"; stageId: string }
    | { kind: "waiting"; stageId: string; promptId: string }
    | { kind: "paused"; stageId: string; reason: string }
    | { kind: "completed"; finalStageId: string };

export interface CustomFlowRun {
    id: string;
    flowId: string;
    versionId: string;
    request: string;
    outputs: Record<string, StageOutput>;
    state: CustomFlowRunState;
}

export type CustomFlowAuthoringRequest =
    | { kind: "create"; description: string }
    | { kind: "revise"; draft: FlowDraft; feedback: string };

/** Renderer-facing editor contract. The editor can develop against a fake implementation. */
export interface CustomFlowAuthoring {
    propose(request: CustomFlowAuthoringRequest): Promise<FlowDraft>;
    approve(draft: FlowDraft): Promise<FlowVersion>;
}

/** One line of the editor's conversation with the Flow Architect. */
export interface FlowArchitectMessage {
    role: "you" | "architect";
    text: string;
}

/** A message to the Architect about the draft being edited. */
export interface FlowArchitectTurn {
    draft: FlowDraft;
    message: string;
    /** Earlier messages, oldest first. */
    conversation: FlowArchitectMessage[];
    /** Stage ids the message points at. */
    focus?: string[] | undefined;
}

export interface FlowArchitectReply {
    reply: string;
    draft: FlowDraft;
}

/** What the editor opens for a flow. */
export interface FlowEditSource {
    /** The flow a save versions; null when saving creates a new custom flow. */
    flowId: string | null;
    /** Null when the flow cannot be edited as stages; `seed` is then a text-only starting point. */
    draft: FlowDraft | null;
    seed?: FlowDraft | undefined;
    note?: string | undefined;
    /** A revision the Architect suggests from a recent run, opened as its proposal. */
    suggestion?: { reason: string; draft: FlowDraft } | undefined;
}

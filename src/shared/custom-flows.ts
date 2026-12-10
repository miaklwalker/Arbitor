/** A stage can consume the run's original request or a prior stage's output. */
export type CustomFlowInput =
    | { kind: "request" }
    | { kind: "stage"; stageId: string };

export interface FlowQuestionCard {
    html?: string | undefined;
    choices?: string[] | undefined;
}

interface CustomFlowStageBase {
    id: string;
    title: string;
    inputs: CustomFlowInput[];
}

export type CustomFlowStage =
    | (CustomFlowStageBase & {
        kind: "agent";
        role: string;
        instructions: string;
        output: string;
    })
    | (CustomFlowStageBase & {
        kind: "user";
        question: string;
        card?: FlowQuestionCard | undefined;
    });

/** The Architect proposes a draft. The app assigns identity on approval. */
export interface CustomFlowDraft {
    name: string;
    description: string;
    stages: CustomFlowStage[];
}

export interface CustomFlowVersion {
    flowId: string;
    versionId: string;
    draft: CustomFlowDraft;
}

export type CustomFlowOutput =
    | { kind: "agent"; markdown: string; modelKey: string }
    | { kind: "user"; answer: string };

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
    outputs: Record<string, CustomFlowOutput>;
    state: CustomFlowRunState;
}

export type CustomFlowAuthoringRequest =
    | { kind: "create"; description: string }
    | { kind: "revise"; draft: CustomFlowDraft; feedback: string };

/** Renderer-facing editor contract. The editor can develop against a fake implementation. */
export interface CustomFlowAuthoring {
    propose(request: CustomFlowAuthoringRequest): Promise<CustomFlowDraft>;
    approve(draft: CustomFlowDraft): Promise<CustomFlowVersion>;
}

/** One line of the editor's conversation with the Flow Architect. */
export interface FlowArchitectMessage {
    role: "you" | "architect";
    text: string;
}

/** A message to the Architect about the draft being edited. */
export interface FlowArchitectTurn {
    draft: CustomFlowDraft;
    message: string;
    /** Earlier messages, oldest first. */
    conversation: FlowArchitectMessage[];
    /** Stage ids the message points at. */
    focus?: string[] | undefined;
}

export interface FlowArchitectReply {
    reply: string;
    draft: CustomFlowDraft;
}

/** What the editor opens for a flow. */
export interface FlowEditSource {
    /** The flow a save versions; null when saving creates a new custom flow. */
    flowId: string | null;
    /** Null when the flow cannot be edited as stages; `seed` is then a text-only starting point. */
    draft: CustomFlowDraft | null;
    seed?: CustomFlowDraft | undefined;
    note?: string | undefined;
}

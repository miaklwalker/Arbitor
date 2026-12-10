export interface FlowCanvasStage {
    id: string;
    title: string;
    kind: "agent" | "user";
}

export interface FlowCanvasView {
    key: string;
    title: string;
    stages: readonly FlowCanvasStage[];
    completedIds: readonly string[];
    currentId?: string | undefined;
    currentState?: "running" | "waiting" | "paused" | undefined;
}

export interface FlowOption {
    id: string;
    label: string;
    description: string;
    stages?: readonly FlowCanvasStage[];
    stageModelPools?: Record<string, string[]>;
}

export const PLAN_STAGES = [
    { id: "plan:clarify", title: "Clarify", kind: "agent" },
    { id: "plan:draft", title: "Draft", kind: "agent" },
    { id: "plan:review", title: "Review", kind: "user" },
] as const satisfies readonly FlowCanvasStage[];

export const FLOWS = [
    { id: "feature-ui", label: "UI Build", description: "Design, implement, test, and review a feature." },
    { id: "plan-flesh-out", label: "Plan", description: "Turn an idea into a reviewable implementation plan.", stages: PLAN_STAGES },
] as const;

export function flowDefinition(id: string | null) {
    return FLOWS.find((flow) => flow.id === (id ?? "feature-ui"));
}

export function customFlowNodeId(stageId: string): string {
    return `custom-flow:${stageId}`;
}

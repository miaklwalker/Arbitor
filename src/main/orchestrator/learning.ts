/** UI Build's own stages, or `flow:<flowId>:<stageId>` for any other stage of any flow. */
export type LearningStage = "design" | "spec" | "build" | "test" | `flow:${string}`;

export interface RoutingContext {
    projectId: string;
    workTypes: readonly string[];
    stage: LearningStage;
}

export interface RoutingObservation extends RoutingContext {
    /** Stable across checkpoint replay. */
    id: string;
    modelKey: string;
    outcome: "win" | "loss";
    at: number;
}

export interface ModelRouter {
    rank(context: RoutingContext, candidates: readonly string[]): string[];
    /** Each candidate's learned weight: the expected win rate, 0 to 1, without sampling noise. */
    weights?(context: RoutingContext, candidates: readonly string[]): Record<string, number>;
    record(observations: readonly RoutingObservation[]): void;
}

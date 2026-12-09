export type LearningStage = "design" | "spec" | "build" | "test";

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
    record(observations: readonly RoutingObservation[]): void;
}

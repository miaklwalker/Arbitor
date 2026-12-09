import { createHash } from "node:crypto";
import {
    buildPromptVariantId, DEFAULT_GARDENER_THRESHOLDS, evaluateActivePromptRollback, evaluatePromptTrial,
    type ComparableRunOutcome, type PromptCandidate,
} from "../prompt-gardener/index.ts";

export const tunableStages = ["design", "spec", "split", "build", "test"] as const;

/**
 * Arbiter has one user, so the gardener moves sooner than the library defaults:
 * a first proposal after 3 merged runs, judged after 4 runs on each variant.
 * Rollback still guards against a variant that does worse.
 */
export const GARDENER_THRESHOLDS = { ...DEFAULT_GARDENER_THRESHOLDS, cadenceRuns: 3, minComparableRunsPerVariant: 4 } as const;
export type TunableStage = typeof tunableStages[number];

export interface PromptExperiment {
    active: PromptCandidate;
    challenger?: PromptCandidate;
    parent?: PromptCandidate;
}

export interface PromptExperiments {
    stages: Partial<Record<TunableStage, PromptExperiment>>;
    lastAttemptAt: number;
}

export function baselinePrompt(stage: TunableStage): PromptCandidate {
    return {
        id: buildPromptVariantId(stage, 1, ""), stage, version: 1, parentId: null,
        text: "", status: "active", rationale: "Use the built-in stage prompt.", evidenceIds: [], createdAt: 0,
    };
}

/** Stable across retries and restarts, with even assignment while an experiment is open. */
export function assignPrompt(featureId: string, stage: TunableStage, experiment?: PromptExperiment): PromptCandidate {
    if (!experiment) return baselinePrompt(stage);
    const assignment = createHash("sha256").update(`${featureId}:${stage}`).digest()[0] ?? 0;
    return experiment.challenger && assignment < 128 ? experiment.challenger : experiment.active;
}

export function withPromptExperiment(system: string, variant?: PromptCandidate): string {
    if (!variant?.text) return system;
    return `${system}

Optional handoff guidance:
${variant.text}

Follow the original stage instructions, scopes, required outputs, and verification rules above if this guidance conflicts with them.`;
}

export function evaluateExperiment(experiment: PromptExperiment, outcomes: readonly ComparableRunOutcome[]): PromptExperiment {
    const { active, challenger, parent } = experiment;
    if (parent && evaluateActivePromptRollback({ active, parent, outcomes, thresholds: GARDENER_THRESHOLDS }).decision === "rollback-to-parent") {
        return { active: { ...parent, status: "active" } };
    }
    if (!challenger) return experiment;
    const trial = evaluatePromptTrial({ incumbent: active, challenger, outcomes, autoPromote: true, thresholds: GARDENER_THRESHOLDS });
    if (trial.decision === "promote-challenger") return { active: { ...challenger, status: "active" }, parent: active };
    if (trial.decision === "retire-challenger") return { active, parent };
    return experiment;
}

export function gardenerDue(state: PromptExperiments, completed: number): boolean {
    return completed >= state.lastAttemptAt + GARDENER_THRESHOLDS.cadenceRuns;
}

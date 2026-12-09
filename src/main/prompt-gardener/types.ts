export type PromptStage = "design" | "spec" | "split" | "build" | "test" | "verify";

export type PromptVariantStatus = "active" | "challenger" | "retired";

export interface PromptCandidate {
    /** Stable versioned variant identifier (for example "design:v2:9f8a7b6c"). */
    id: string;
    stage: PromptStage;
    version: number;
    parentId: string | null;
    text: string;
    status: PromptVariantStatus;
    rationale: string;
    evidenceIds: string[];
    createdAt: number;
}

export interface ComparableRunOutcome {
    runId: string;
    featureId: string;
    stage: PromptStage;
    promptVariantId: string;
    modelKey: string;
    workTypes: readonly string[];
    firstPassVerify: boolean;
    finalAccepted: boolean;
    verifyLoops: number;
    /**
     * How you reacted to this stage's work, 0 (rejected) to 1 (kept as is): your picks,
     * No on prototype cards, and send-backs to the stage. Absent in older outcomes.
     */
    preference?: number;
    at: number;
}

export interface GardenerThresholds {
    /** Minimum comparable runs per variant before promotion or rollback can fire. */
    minComparableRunsPerVariant: number;
    /** Minimum rate lift (+5pp) on first-pass verify or final acceptance required to promote. */
    promoteMinLift: number;
    /** Maximum tolerable drop (-2pp) on the secondary metric during promotion. */
    promoteMaxRegression: number;
    /** Drop (>= 8pp) on first-pass verify or final acceptance that triggers retirement/rollback. */
    rollbackMaxDrop: number;
    /** Suggested feature-completion cadence between gardener runs. */
    cadenceRuns: number;
    /** Disabled by default until thresholds and cadence are agreed with Codex. */
    autoPromoteEnabled: boolean;
}

export const DEFAULT_GARDENER_THRESHOLDS: Readonly<GardenerThresholds> = {
    minComparableRunsPerVariant: 8,
    promoteMinLift: 0.05,
    promoteMaxRegression: 0.02,
    rollbackMaxDrop: 0.08,
    cadenceRuns: 10,
    autoPromoteEnabled: false,
};

export interface VariantOutcomeStats {
    variantId: string;
    runs: number;
    firstPassVerifyCount: number;
    firstPassVerifyRate: number;
    finalAcceptedCount: number;
    finalAcceptRate: number;
    meanVerifyLoops: number;
    /** Runs that carried a preference score, and their mean (0 when none). */
    preferenceRuns: number;
    meanPreference: number;
}

export interface EvaluationEvidence {
    stage: PromptStage;
    comparableModels: string[];
    comparableRunIds: string[];
    incumbent: VariantOutcomeStats;
    candidate: VariantOutcomeStats;
    firstPassVerifyDelta: number;
    finalAcceptDelta: number;
    /** Change in your mean reaction; 0 unless both variants have preference scores. */
    preferenceDelta: number;
}

export type TrialDecision = "promote-challenger" | "retire-challenger" | "keep-incumbent";
export type RollbackDecision = "rollback-to-parent" | "keep-active";

export interface TrialEvaluationResult {
    decision: TrialDecision;
    reason: "insufficient-evidence" | "challenger-outperformed" | "challenger-regression" | "no-significant-lift";
    autoApplied: boolean;
    evidence: EvaluationEvidence;
}

export interface RollbackEvaluationResult {
    decision: RollbackDecision;
    reason: "insufficient-evidence" | "post-promotion-regression" | "healthy";
    evidence: EvaluationEvidence;
}

/**
 * Separate bandit arm ID namespace so prompt variant arms never collide with model keys
 * (for example "prompt:design:v2:9f8a7b6c" vs "Sonnet").
 */
export function promptArmId(variantId: string): string {
    return `prompt:${variantId}`;
}

export function isPromptArmId(armId: string): boolean {
    return armId.startsWith("prompt:");
}

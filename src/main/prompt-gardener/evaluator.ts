import {
    DEFAULT_GARDENER_THRESHOLDS,
    type ComparableRunOutcome,
    type EvaluationEvidence,
    type GardenerThresholds,
    type PromptCandidate,
    type PromptStage,
    type RollbackEvaluationResult,
    type TrialEvaluationResult,
    type VariantOutcomeStats,
} from "./types.ts";

export interface EvaluateTrialInput {
    incumbent: PromptCandidate;
    challenger: PromptCandidate;
    outcomes: readonly ComparableRunOutcome[];
    thresholds?: Partial<GardenerThresholds>;
    autoPromote?: boolean;
}

export interface EvaluateRollbackInput {
    active: PromptCandidate;
    parent: PromptCandidate;
    outcomes: readonly ComparableRunOutcome[];
    thresholds?: Partial<GardenerThresholds>;
}

/**
 * Pure evaluator over comparable run outcomes (same stage and shared model strata).
 * Insufficient evidence always keeps the incumbent active.
 */
export function evaluatePromptTrial(input: EvaluateTrialInput): TrialEvaluationResult {
    if (input.incumbent.stage !== input.challenger.stage) {
        throw new Error(`Stage mismatch: ${input.incumbent.stage} vs ${input.challenger.stage}`);
    }

    const cfg: GardenerThresholds = { ...DEFAULT_GARDENER_THRESHOLDS, ...input.thresholds };
    const evidence = buildEvidence(
        input.incumbent.stage,
        input.incumbent.id,
        input.challenger.id,
        input.outcomes,
    );

    const enoughRuns =
        evidence.incumbent.runs >= cfg.minComparableRunsPerVariant &&
        evidence.candidate.runs >= cfg.minComparableRunsPerVariant;

    if (!enoughRuns) {
        return {
            decision: "keep-incumbent",
            reason: "insufficient-evidence",
            autoApplied: false,
            evidence,
        };
    }

    const { firstPassVerifyDelta, finalAcceptDelta, preferenceDelta } = evidence;

    if (firstPassVerifyDelta <= -cfg.rollbackMaxDrop || finalAcceptDelta <= -cfg.rollbackMaxDrop || preferenceDelta <= -cfg.rollbackMaxDrop) {
        return {
            decision: "retire-challenger",
            reason: "challenger-regression",
            autoApplied: false,
            evidence,
        };
    }

    // Your reactions count as much as verification: a variant you like more can win on that alone.
    const lifted = firstPassVerifyDelta >= cfg.promoteMinLift || finalAcceptDelta >= cfg.promoteMinLift || preferenceDelta >= cfg.promoteMinLift;
    const withinTolerance =
        firstPassVerifyDelta >= -cfg.promoteMaxRegression && finalAcceptDelta >= -cfg.promoteMaxRegression &&
        preferenceDelta >= -cfg.promoteMaxRegression;

    if (lifted && withinTolerance) {
        return {
            decision: "promote-challenger",
            reason: "challenger-outperformed",
            autoApplied: Boolean(input.autoPromote ?? cfg.autoPromoteEnabled),
            evidence,
        };
    }

    return {
        decision: "keep-incumbent",
        reason: "no-significant-lift",
        autoApplied: false,
        evidence,
    };
}

/**
 * Monitors an already-promoted active variant against its parent baseline and triggers
 * automatic rollback when comparable first-pass verify or final acceptance drops past threshold.
 */
export function evaluateActivePromptRollback(input: EvaluateRollbackInput): RollbackEvaluationResult {
    if (input.active.stage !== input.parent.stage) {
        throw new Error(`Stage mismatch: ${input.active.stage} vs ${input.parent.stage}`);
    }

    const cfg: GardenerThresholds = { ...DEFAULT_GARDENER_THRESHOLDS, ...input.thresholds };
    const evidence = buildEvidence(
        input.active.stage,
        input.parent.id,
        input.active.id,
        input.outcomes,
    );

    const enoughRuns =
        evidence.incumbent.runs >= cfg.minComparableRunsPerVariant &&
        evidence.candidate.runs >= cfg.minComparableRunsPerVariant;

    if (!enoughRuns) {
        return {
            decision: "keep-active",
            reason: "insufficient-evidence",
            evidence,
        };
    }

    if (
        evidence.firstPassVerifyDelta <= -cfg.rollbackMaxDrop ||
        evidence.finalAcceptDelta <= -cfg.rollbackMaxDrop ||
        evidence.preferenceDelta <= -cfg.rollbackMaxDrop
    ) {
        return {
            decision: "rollback-to-parent",
            reason: "post-promotion-regression",
            evidence,
        };
    }

    return {
        decision: "keep-active",
        reason: "healthy",
        evidence,
    };
}

export function selectComparableOutcomes(
    stage: PromptStage,
    baselineId: string,
    candidateId: string,
    outcomes: readonly ComparableRunOutcome[],
): { comparableModels: string[]; baseline: ComparableRunOutcome[]; candidate: ComparableRunOutcome[] } {
    const deduped = new Map<string, ComparableRunOutcome>();
    for (const outcome of outcomes) {
        if (outcome.stage !== stage) continue;
        if (outcome.promptVariantId !== baselineId && outcome.promptVariantId !== candidateId) continue;
        if (!deduped.has(outcome.runId)) {
            deduped.set(outcome.runId, outcome);
        }
    }

    const baselineModels = new Set<string>();
    const candidateModels = new Set<string>();
    for (const outcome of deduped.values()) {
        if (outcome.promptVariantId === baselineId) baselineModels.add(outcome.modelKey);
        if (outcome.promptVariantId === candidateId) candidateModels.add(outcome.modelKey);
    }

    const sharedModels = [...baselineModels].filter((m) => candidateModels.has(m)).sort();
    const sharedSet = new Set(sharedModels);

    const baseline: ComparableRunOutcome[] = [];
    const candidate: ComparableRunOutcome[] = [];
    for (const outcome of deduped.values()) {
        if (!sharedSet.has(outcome.modelKey)) continue;
        if (outcome.promptVariantId === baselineId) baseline.push(outcome);
        else if (outcome.promptVariantId === candidateId) candidate.push(outcome);
    }

    return { comparableModels: sharedModels, baseline, candidate };
}

function buildEvidence(
    stage: PromptStage,
    baselineId: string,
    candidateId: string,
    outcomes: readonly ComparableRunOutcome[],
): EvaluationEvidence {
    const { comparableModels, baseline, candidate } = selectComparableOutcomes(
        stage,
        baselineId,
        candidateId,
        outcomes,
    );
    const incumbentStats = summarizeStats(baselineId, baseline);
    const candidateStats = summarizeStats(candidateId, candidate);

    return {
        stage,
        comparableModels,
        comparableRunIds: [...baseline, ...candidate].map((r) => r.runId).sort(),
        incumbent: incumbentStats,
        candidate: candidateStats,
        firstPassVerifyDelta: candidateStats.firstPassVerifyRate - incumbentStats.firstPassVerifyRate,
        finalAcceptDelta: candidateStats.finalAcceptRate - incumbentStats.finalAcceptRate,
        preferenceDelta: incumbentStats.preferenceRuns && candidateStats.preferenceRuns
            ? candidateStats.meanPreference - incumbentStats.meanPreference
            : 0,
    };
}

function summarizeStats(variantId: string, runs: readonly ComparableRunOutcome[]): VariantOutcomeStats {
    if (runs.length === 0) {
        return {
            variantId,
            runs: 0,
            firstPassVerifyCount: 0,
            firstPassVerifyRate: 0,
            finalAcceptedCount: 0,
            finalAcceptRate: 0,
            meanVerifyLoops: 0,
            preferenceRuns: 0,
            meanPreference: 0,
        };
    }

    let firstPassVerifyCount = 0;
    let finalAcceptedCount = 0;
    let totalLoops = 0;
    let preferenceRuns = 0;
    let preferenceSum = 0;
    for (const run of runs) {
        if (run.firstPassVerify) firstPassVerifyCount++;
        if (run.finalAccepted) finalAcceptedCount++;
        totalLoops += run.verifyLoops;
        if (run.preference !== undefined && Number.isFinite(run.preference)) {
            preferenceRuns++;
            preferenceSum += Math.min(1, Math.max(0, run.preference));
        }
    }

    return {
        variantId,
        runs: runs.length,
        firstPassVerifyCount,
        firstPassVerifyRate: firstPassVerifyCount / runs.length,
        finalAcceptedCount,
        finalAcceptRate: finalAcceptedCount / runs.length,
        meanVerifyLoops: totalLoops / runs.length,
        preferenceRuns,
        meanPreference: preferenceRuns ? preferenceSum / preferenceRuns : 0,
    };
}

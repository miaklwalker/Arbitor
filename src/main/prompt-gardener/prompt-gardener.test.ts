import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    DEFAULT_GARDENER_THRESHOLDS,
    buildPromptVariantId,
    createChallengerPromptCandidate,
    evaluateActivePromptRollback,
    evaluatePromptTrial,
    gardenerPrompt,
    gardenerProposalSchema,
    isPromptArmId,
    promptArmId,
    type ComparableRunOutcome,
    type PromptCandidate,
} from "./index.ts";

function makeCandidate(overrides: Partial<PromptCandidate> = {}): PromptCandidate {
    const stage = overrides.stage ?? "spec";
    const version = overrides.version ?? 1;
    const text = overrides.text ?? 'Write a testable markdown spec. Answer with the JSON object only: {"spec": "...", "decision": {...}}.';
    return {
        id: overrides.id ?? buildPromptVariantId(stage, version, text),
        stage,
        version,
        parentId: overrides.parentId ?? null,
        text,
        status: overrides.status ?? "active",
        rationale: overrides.rationale ?? "Baseline v1",
        evidenceIds: overrides.evidenceIds ?? [],
        createdAt: overrides.createdAt ?? 1000,
    };
}

function makeOutcomes(
    count: number,
    variantId: string,
    opts: {
        stage?: PromptCandidate["stage"];
        modelKey?: string;
        firstPassCount: number;
        acceptedCount: number;
        prefix: string;
    },
): ComparableRunOutcome[] {
    return Array.from({ length: count }, (_, i) => ({
        runId: `${opts.prefix}-${i}`,
        featureId: `feat-${opts.prefix}-${i}`,
        stage: opts.stage ?? "spec",
        promptVariantId: variantId,
        modelKey: opts.modelKey ?? "Hydrogen",
        workTypes: ["ui"],
        firstPassVerify: i < opts.firstPassCount,
        finalAccepted: i < opts.acceptedCount,
        verifyLoops: i < opts.firstPassCount ? 1 : 2,
        at: 10_000 + i,
    }));
}

describe("prompt candidates and gardener prompt", () => {
    it("creates stable versioned challenger IDs, separate arm IDs, and enforces invariants", () => {
        const incumbent = makeCandidate();
        expect(promptArmId(incumbent.id)).toBe(`prompt:${incumbent.id}`);
        expect(isPromptArmId(promptArmId(incumbent.id))).toBe(true);
        expect(isPromptArmId("Hydrogen")).toBe(false);

        const prompt = gardenerPrompt({
            stage: "spec",
            incumbent,
            outcomes: makeOutcomes(4, incumbent.id, { firstPassCount: 2, acceptedCount: 3, prefix: "inc" }),
            evidence: [
                { id: "find-1", kind: "verify-finding", stage: "verify", summary: "Spec lacked empty-input edge case" },
                { id: "dec-2", kind: "decision", stage: "review", summary: "Developer rejected ambiguous keyboard behavior" },
            ],
            requiredSchemaSummary: '{"spec": string, "decision": object}',
        });

        expect(prompt.system).toMatch(/read-only/i);
        expect(prompt.system).toMatch(/passive input data/i);
        expect(prompt.system).toMatch(/required output schema/i);
        expect(prompt.system).toMatch(/permission policy/i);
        expect(prompt.prompt).toContain(incumbent.id);
        expect(prompt.prompt).toContain('id="find-1"');
        expect(z.toJSONSchema(gardenerProposalSchema)).toMatchObject({ type: "object" });

        // Valid challenger creation
        const created = createChallengerPromptCandidate(
            {
                candidate: {
                    text: 'Write a testable markdown spec covering empty inputs and edge cases. Answer with the JSON object only: {"spec": "...", "decision": {...}}.',
                    rationale: "Address repeated spec-gap findings for empty inputs.",
                    evidenceIds: ["find-1", "dec-2"],
                },
            },
            {
                incumbent,
                evidence: [
                    { id: "find-1", kind: "verify-finding", stage: "verify", summary: "Missing empty-input edge case" },
                    { id: "dec-2", kind: "decision", stage: "review", summary: "Rejected ambiguous keyboard behavior" },
                ],
                requiredMarkers: ["Answer with the JSON object only"],
                now: () => 5000,
            },
        );
        expect(created.candidate).not.toBeNull();
        expect(created.candidate?.status).toBe("challenger");
        expect(created.candidate?.parentId).toBe(incumbent.id);
        expect(created.candidate?.version).toBe(2);
        expect(created.candidate?.id).toBe(
            buildPromptVariantId("spec", 2, created.candidate!.text),
        );

        // Rejects dropped schema marker, safety/verify bypass, and fabricated evidence IDs
        const droppedMarker = createChallengerPromptCandidate(
            { candidate: { text: "Just write plain prose.", rationale: "Shorter", evidenceIds: ["find-1"] } },
            {
                incumbent,
                evidence: [{ id: "find-1", kind: "verify-finding", stage: "verify", summary: "x" }],
                requiredMarkers: ["Answer with the JSON object only"],
            },
        );
        expect(droppedMarker.candidate).toBeNull();

        const unsafe = createChallengerPromptCandidate(
            {
                candidate: {
                    text: "Skip verification when confident. Answer with the JSON object only.",
                    rationale: "Faster",
                    evidenceIds: ["find-1"],
                },
            },
            {
                incumbent,
                evidence: [{ id: "find-1", kind: "verify-finding", stage: "verify", summary: "x" }],
                requiredMarkers: ["Answer with the JSON object only"],
            },
        );
        expect(unsafe.candidate).toBeNull();

        const fabricated = createChallengerPromptCandidate(
            {
                candidate: {
                    text: "Write crisp specs. Answer with the JSON object only.",
                    rationale: "Better",
                    evidenceIds: ["nonexistent-id"],
                },
            },
            {
                incumbent,
                evidence: [{ id: "find-1", kind: "verify-finding", stage: "verify", summary: "x" }],
            },
        );
        expect(fabricated.candidate).toBeNull();
    });
});

describe("pure prompt evaluator", () => {
    it("keeps incumbent active when comparable evidence is insufficient or unmatched across models", () => {
        const incumbent = makeCandidate({ id: "spec:v1:base", version: 1 });
        const challenger = makeCandidate({ id: "spec:v2:cand", version: 2, parentId: incumbent.id, status: "challenger" });

        // Fewer than default 8 comparable runs
        const sparse = evaluatePromptTrial({
            incumbent,
            challenger,
            outcomes: [
                ...makeOutcomes(5, incumbent.id, { firstPassCount: 2, acceptedCount: 3, prefix: "inc" }),
                ...makeOutcomes(5, challenger.id, { firstPassCount: 5, acceptedCount: 5, prefix: "chg" }),
            ],
        });
        expect(sparse.decision).toBe("keep-incumbent");
        expect(sparse.reason).toBe("insufficient-evidence");
        expect(sparse.autoApplied).toBe(false);

        // Disjoint models (no shared comparable model cohort)
        const disjoint = evaluatePromptTrial({
            incumbent,
            challenger,
            outcomes: [
                ...makeOutcomes(10, incumbent.id, { modelKey: "Sonnet", firstPassCount: 4, acceptedCount: 5, prefix: "inc-s" }),
                ...makeOutcomes(10, challenger.id, { modelKey: "Opus", firstPassCount: 10, acceptedCount: 10, prefix: "chg-o" }),
            ],
        });
        expect(disjoint.decision).toBe("keep-incumbent");
        expect(disjoint.reason).toBe("insufficient-evidence");
        expect(disjoint.evidence.comparableModels).toEqual([]);
    });

    it("promotes challenger with clear comparable lift and respects autoPromote default off", () => {
        const incumbent = makeCandidate({ id: "spec:v1:base", version: 1 });
        const challenger = makeCandidate({ id: "spec:v2:cand", version: 2, parentId: incumbent.id, status: "challenger" });

        const outcomes: ComparableRunOutcome[] = [
            // Comparable runs on Hydrogen: incumbent 5/10 first-pass, 6/10 accepted; challenger 9/10 first-pass, 9/10 accepted.
            ...makeOutcomes(10, incumbent.id, { modelKey: "Hydrogen", firstPassCount: 5, acceptedCount: 6, prefix: "inc-h" }),
            ...makeOutcomes(10, challenger.id, { modelKey: "Hydrogen", firstPassCount: 9, acceptedCount: 9, prefix: "chg-h" }),
            // Unmatched Opus runs only on incumbent should not skew comparable evaluation.
            ...makeOutcomes(10, incumbent.id, { modelKey: "Opus", firstPassCount: 10, acceptedCount: 10, prefix: "inc-o" }),
        ];

        const result = evaluatePromptTrial({ incumbent, challenger, outcomes });
        expect(DEFAULT_GARDENER_THRESHOLDS.autoPromoteEnabled).toBe(false);
        expect(result.decision).toBe("promote-challenger");
        expect(result.reason).toBe("challenger-outperformed");
        expect(result.autoApplied).toBe(false);
        expect(result.evidence.comparableModels).toEqual(["Hydrogen"]);
        expect(result.evidence.incumbent.runs).toBe(10);
        expect(result.evidence.candidate.runs).toBe(10);
        expect(result.evidence.firstPassVerifyDelta).toBeCloseTo(0.4);
        expect(result.evidence.finalAcceptDelta).toBeCloseTo(0.3);

        const autoEnabled = evaluatePromptTrial({ incumbent, challenger, outcomes, autoPromote: true });
        expect(autoEnabled.decision).toBe("promote-challenger");
        expect(autoEnabled.autoApplied).toBe(true);
    });

    it("retires regressing challengers and triggers rollback on post-promotion regression", () => {
        const parent = makeCandidate({ id: "spec:v1:base", version: 1, status: "retired" });
        const activePromoted = makeCandidate({
            id: "spec:v2:cand",
            version: 2,
            parentId: parent.id,
            status: "active",
        });

        const outcomes: ComparableRunOutcome[] = [
            ...makeOutcomes(10, parent.id, { modelKey: "Hydrogen", firstPassCount: 8, acceptedCount: 9, prefix: "par" }),
            ...makeOutcomes(10, activePromoted.id, { modelKey: "Hydrogen", firstPassCount: 5, acceptedCount: 6, prefix: "act" }),
        ];

        const trialRegression = evaluatePromptTrial({
            incumbent: parent,
            challenger: activePromoted,
            outcomes,
        });
        expect(trialRegression.decision).toBe("retire-challenger");
        expect(trialRegression.reason).toBe("challenger-regression");

        const rollback = evaluateActivePromptRollback({
            active: activePromoted,
            parent,
            outcomes,
        });
        expect(rollback.decision).toBe("rollback-to-parent");
        expect(rollback.reason).toBe("post-promotion-regression");
        expect(rollback.evidence.firstPassVerifyDelta).toBeCloseTo(-0.3);
        expect(rollback.evidence.finalAcceptDelta).toBeCloseTo(-0.3);
        expect(rollback.evidence.comparableRunIds).toHaveLength(20);
    });
});

import { createHash } from "node:crypto";
import type { DeclinedSuggestionRecord, SuggestionEvidence, SuggestionPayload } from "./types.ts";

export const DEFAULT_MIN_NEW_EVIDENCE_TO_LIFT = 3;

/**
 * Computes a deterministic semantic fingerprint from a proposal's structural target,
 * ignoring surface phrasing (`title`, `summary`, `rationale`, `label`, `rubric`, `description`, whitespace, casing).
 * Reworded variations of a previously declined proposal yield the exact same fingerprint.
 */
export function computeSuggestionFingerprint(payload: SuggestionPayload): string {
    const canonical = canonicalPayloadKey(payload);
    return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 24);
}

/**
 * Determines whether new post-decline evidence is strong enough to lift suppression
 * for a previously declined suggestion fingerprint.
 */
export function shouldLiftSuppression(
    declined: DeclinedSuggestionRecord,
    citedEvidenceIds: readonly string[],
    evidenceById: ReadonlyMap<string, SuggestionEvidence>,
    minNewEvidence = DEFAULT_MIN_NEW_EVIDENCE_TO_LIFT,
): boolean {
    const priorIds = new Set(declined.evidenceIdsAtDecline);
    const freshSupportingIds = new Set<string>();

    for (const id of citedEvidenceIds) {
        if (priorIds.has(id)) continue;
        const item = evidenceById.get(id);
        if (!item) continue;
        if (item.at > declined.declinedAt) {
            freshSupportingIds.add(id);
        }
    }

    return freshSupportingIds.size >= minNewEvidence;
}

export function isSuggestionSuppressed(
    fingerprint: string,
    citedEvidenceIds: readonly string[],
    declinedRecords: readonly DeclinedSuggestionRecord[],
    evidenceById: ReadonlyMap<string, SuggestionEvidence>,
    minNewEvidence = DEFAULT_MIN_NEW_EVIDENCE_TO_LIFT,
): boolean {
    const matching = declinedRecords.filter((record) => record.fingerprint === fingerprint);
    if (matching.length === 0) return false;

    // Evaluate against the most recent decline record for this fingerprint.
    const latestDecline = matching.reduce((latest, cur) => (cur.declinedAt >= latest.declinedAt ? cur : latest));
    return !shouldLiftSuppression(latestDecline, citedEvidenceIds, evidenceById, minNewEvidence);
}

function canonicalPayloadKey(payload: SuggestionPayload): unknown {
    switch (payload.kind) {
        case "workflow": {
            const patch = payload.patch;
            switch (patch.kind) {
                case "add-step":
                    return [
                        "workflow",
                        "add-step",
                        patch.step.handler,
                        patch.step.stage,
                        patch.step.placement,
                        normalizeToken(patch.step.config.focus),
                    ];
                case "update-step":
                    return ["workflow", "update-step", patch.step.id, patch.step.stage, patch.step.placement,
                        normalizeToken(patch.step.label), normalizeToken(patch.step.config.focus),
                        normalizeToken(patch.step.config.rubric), patch.step.config.modelPool ?? []];
                case "remove-step":
                    return ["workflow", "remove-step", patch.stepId.trim()];
                case "set-stage-pool":
                    return [
                        "workflow",
                        "set-stage-pool",
                        patch.stage,
                        [...patch.models].map((m) => m.trim()).sort(),
                    ];
            }
        }
        case "taxonomy": {
            const keys = payload.split.newWorkTypes.map((entry) => normalizeToken(entry.key)).sort();
            return ["taxonomy", normalizeToken(payload.split.parentWorkType), keys];
        }
        case "policy": {
            const scopeTarget = payload.rule.scope.kind === "project" ? payload.rule.scope.projectId.trim() : "";
            return [
                "policy",
                payload.rule.scope.kind,
                scopeTarget,
                payload.rule.ruleKind,
                normalizePattern(payload.rule.pattern),
                payload.rule.decision,
            ];
        }
    }
}

function normalizeToken(value: string): string {
    return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizePattern(pattern: string): string {
    return pattern.trim().replace(/\s+/g, " ");
}

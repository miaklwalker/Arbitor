import type { StageKey } from "#shared/contract.ts";
import type { WorkflowPatch } from "../workflow/graph.ts";

export type SuggestionKind = "workflow" | "taxonomy" | "policy";

export type SuggestionEvidenceKind =
    | "decision"
    | "verify-finding"
    | "permission-approval"
    | "work-type-tag"
    | "review-feedback"
    | "stage-run";

export interface SuggestionEvidence {
    id: string;
    kind: SuggestionEvidenceKind;
    stage: StageKey | "onboarding";
    projectId: string;
    workTypes: readonly string[];
    at: number;
    data: unknown;
}

export interface TaxonomyWorkTypeEntry {
    key: string;
    label: string;
    description: string;
}

export interface TaxonomySplitProposal {
    parentWorkType: string;
    newWorkTypes: TaxonomyWorkTypeEntry[];
    rationale: string;
}

export interface PolicyRuleProposal {
    scope: { kind: "project"; projectId: string } | { kind: "global" };
    ruleKind: "command" | "path";
    pattern: string;
    /** Proposals can only suggest explicit allow rules for repeated approvals; Codex enforces user approval. */
    decision: "allow";
    rationale: string;
}

export type SuggestionPayload =
    | { kind: "workflow"; patch: WorkflowPatch; rationale: string }
    | { kind: "taxonomy"; split: TaxonomySplitProposal }
    | { kind: "policy"; rule: PolicyRuleProposal };

export interface SuggestionCandidate {
    kind: SuggestionKind;
    title: string;
    summary: string;
    fingerprint: string;
    evidenceIds: string[];
    payload: SuggestionPayload;
}

export interface DeclinedSuggestionRecord {
    fingerprint: string;
    kind: SuggestionKind;
    declinedAt: number;
    evidenceIdsAtDecline: readonly string[];
}

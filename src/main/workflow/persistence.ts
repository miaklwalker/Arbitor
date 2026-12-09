import type { StageKey } from "#shared/contract.ts";
import type { WorkflowCreator, WorkflowGraph, WorkflowPatch } from "./graph.ts";

/**
 * M4 persistence requirements for Codex's migration coordination and orchestrator wiring.
 *
 * Existing tables already sufficient for pinned graphs:
 * - `workflow_versions` (`id`, `parent_id`, `graph`, `created_by`, `created_at`)
 * - `features.workflow_version_id` (pin the selected `WorkflowVersionRecord.id` at feature start and on resume)
 *
 * Additional durable state required for M4 lifecycle (to be added in Codex's coordinated migration):
 * 1. `try_once_patches` (or `suggestions` status `"tried-once"` + atomic `consumed_feature_id` / `consumed_at`):
 *    - Survives app restart and is claimed atomically (single UPDATE/tx) by the next eligible feature
 *      matching `(scope_kind, scope_target)` without altering `workflow_versions` or already-pinned features.
 * 2. `workflow_step_runs` (or `stage_runs` + `artifacts` step kind keyed by `(feature_id, workflow_version_id, step_id)`):
 *    - Records step status, modelKey, advisory summary/findings, and checkpoint completion so resume skips completed steps.
 * 3. `suggestions` (PLAN §6):
 *    - Stores `id`, `kind` ("workflow" | "taxonomy" | "policy"), `fingerprint`, `scope_kind`, `scope_target`,
 *      `payload` JSON, `evidence_ids` JSON, `status` ("pending" | "added" | "tried-once" | "declined"),
 *      `evidence_ids_at_decline` JSON, `declined_at`, `created_at`, `decided_at`.
 * 4. `policy_rules` (or structured entries in `settings`/`projects.overrides`):
 *    - Stores user-approved narrow rules (`scope_kind`, `scope_target`, `rule_kind`, `pattern`, `decision`, `source_suggestion_id`).
 * 5. `prompt_variants` (PLAN §6):
 *    - Stores `id`, `stage`, `version`, `parent_id`, `text`, `status` ("active" | "challenger" | "retired"),
 *      `evidence_ids` JSON, `created_at`, `promoted_at`, `retired_at`.
 */

export interface PersistedWorkflowVersionRow {
    id: string;
    parentId: string | null;
    createdBy: WorkflowCreator;
    graph: WorkflowGraph;
    createdAt: number;
}

export interface PersistedTryOncePatch {
    id: string;
    suggestionId: string;
    scopeKind: "global" | "project";
    scopeTarget: string;
    patch: WorkflowPatch;
    status: "queued" | "consumed" | "expired";
    consumedFeatureId: string | null;
    createdAt: number;
    consumedAt: number | null;
}

export interface PersistedWorkflowStepOutput {
    id: string;
    featureId: string;
    workflowVersionId: string;
    stepId: string;
    stage: StageKey;
    handler: string;
    modelKey: string;
    summary: string;
    findings: string[];
    createdAt: number;
}

import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { FlowDraft, StageOutput } from "../../shared/custom-flows.ts";

/** PLAN §6. M1 writes projects → features → stage runs, artifacts, decisions and checkpoints. */

const id = () => text("id").primaryKey();
const createdAt = () =>
    integer("created_at", { mode: "timestamp_ms" })
        .notNull()
        .$defaultFn(() => new Date());
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

export const projects = sqliteTable("projects", {
    id: id(),
    path: text("path").notNull().unique(),
    name: text("name").notNull(),
    baseBranch: text("base_branch").notNull(),
    overrides: json<Record<string, unknown>>("overrides"),
    createdAt: createdAt(),
});

export const workflowVersions = sqliteTable("workflow_versions", {
    id: id(),
    parentId: text("parent_id"),
    /** The stage graph: stage keys, model pools, locked flags. */
    graph: json<unknown>("graph").notNull(),
    createdBy: text("created_by", { enum: ["default", "me", "onboarding", "suggestion"] }).notNull(),
    createdAt: createdAt(),
});

export const features = sqliteTable("features", {
    id: id(),
    projectId: text("project_id")
        .notNull()
        .references(() => projects.id),
    workflowVersionId: text("workflow_version_id").references(() => workflowVersions.id),
    idea: text("idea").notNull(),
    workTypes: json<string[]>("work_types"),
    status: text("status", { enum: ["running", "waiting", "paused", "ready", "merged", "failed", "abandoned"] }).notNull(),
    stage: text("stage").notNull(),
    iteration: integer("iteration").notNull().default(1),
    branch: text("branch"),
    /** Orchestrator checkpoint: everything needed to resume after a restart (PLAN §8). */
    checkpoint: json<unknown>("checkpoint"),
    createdAt: createdAt(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

export const stageRuns = sqliteTable("stage_runs", {
    id: id(),
    featureId: text("feature_id")
        .notNull()
        .references(() => features.id),
    stage: text("stage").notNull(),
    role: text("role").notNull(),
    modelKey: text("model_key").notNull(),
    threadId: text("thread_id").notNull(),
    /** The provider's session id, for resume (`modelOptions.sessionId`). */
    sessionId: text("session_id"),
    promptVariantId: text("prompt_variant_id"),
    status: text("status", { enum: ["running", "waiting", "done", "failed", "cancelled"] }).notNull(),
    error: text("error"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: real("cost_usd"),
    startedAt: createdAt(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    /** Time the model spent working, without time waiting on you (permissions, questions). */
    activeMs: integer("active_ms"),
});

export const tasks = sqliteTable("tasks", {
    id: id(),
    featureId: text("feature_id")
        .notNull()
        .references(() => features.id),
    title: text("title").notNull(),
    description: text("description").notNull(),
    files: json<string[]>("files").notNull(),
    testFiles: json<string[]>("test_files").notNull(),
    branch: text("branch").notNull(),
    status: text("status", { enum: ["queued", "running", "verifying", "done", "failed"] }).notNull(),
    createdAt: createdAt(),
});

export const fileReservations = sqliteTable("file_reservations", {
    id: id(),
    projectId: text("project_id").notNull(),
    taskId: text("task_id").notNull(),
    pattern: text("pattern").notNull(),
    mode: text("mode", { enum: ["write", "read-only"] }).notNull(),
    releasedAt: integer("released_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
});

export const artifacts = sqliteTable("artifacts", {
    id: id(),
    featureId: text("feature_id").notNull(),
    stageRunId: text("stage_run_id"),
    kind: text("kind", { enum: ["prototype", "behavior", "spec", "split", "verdict", "diff", "summary"] }).notNull(),
    data: json<unknown>("data").notNull(),
    createdAt: createdAt(),
});

/** Every answer I give in a modal: the raw signal routing and taste learn from (M2/M3). */
export const decisions = sqliteTable("decisions", {
    id: id(),
    featureId: text("feature_id"),
    stage: text("stage").notNull(),
    kind: text("kind").notNull(),
    data: json<unknown>("data").notNull(),
    createdAt: createdAt(),
});

export const verifyFindings = sqliteTable("verify_findings", {
    id: id(),
    featureId: text("feature_id").notNull(),
    taskId: text("task_id"),
    loop: integer("loop").notNull(),
    fault: text("fault", { enum: ["test", "code", "spec", "design"] }).notNull(),
    note: text("note").notNull(),
    createdAt: createdAt(),
});

export const settings = sqliteTable("settings", {
    key: text("key").primaryKey(),
    value: json<unknown>("value").notNull(),
    updatedAt: integer("updated_at"),
});

/** Every agent run's TanStack AI stream, so any canvas node can show its thinking and tool calls later. */
export const agentRuns = sqliteTable("agent_runs", {
    id: id(),
    threadId: text("thread_id").notNull(),
    featureId: text("feature_id").notNull(),
    nodeId: text("node_id").notNull(),
    label: text("label").notNull(),
    chunks: json<unknown[]>("chunks"),
    createdAt: createdAt(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
});

/** The network's evolution per feature, for a fast-forward replay of every run (see topology.ts). */
export const topologyEvents = sqliteTable("topology_events", {
    id: id(),
    featureId: text("feature_id").notNull(),
    kind: text("kind", { enum: ["snapshot", "flow"] }).notNull(),
    data: json<unknown>("data").notNull(),
    createdAt: createdAt(),
});

/** Thompson-sampling bandit arm state per (scope, work_type, stage, arm) (PLAN §6, §7.1). */
export const banditArms = sqliteTable(
    "bandit_arms",
    {
        scope: text("scope").notNull(),
        workType: text("work_type").notNull(),
        stage: text("stage").notNull(),
        arm: text("arm").notNull(),
        alpha: real("alpha").notNull().default(0),
        beta: real("beta").notNull().default(0),
        lastUpdated: integer("last_updated").notNull(),
    },
    (table) => [primaryKey({ columns: [table.scope, table.workType, table.stage, table.arm] })],
);

/** Recorded routing outcomes keyed by observation ID for durable idempotency across restarts. */
export const routingObservations = sqliteTable("routing_observations", {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    stage: text("stage").notNull(),
    workTypes: json<string[]>("work_types").notNull(),
    modelKey: text("model_key").notNull(),
    outcome: text("outcome", { enum: ["win", "loss"] }).notNull(),
    at: integer("at").notNull(),
    recordedAt: createdAt(),
});

/** Private distilled taste preferences, scoped globally, by project, or by work type (PLAN §6, §7.3). */
export const tasteNotes = sqliteTable(
    "taste_notes",
    {
        id: id(),
        scopeKind: text("scope_kind", { enum: ["global", "project", "work-type"] }).notNull(),
        scopeTarget: text("scope_target").notNull(),
        text: text("text").notNull(),
        normalizedText: text("normalized_text").notNull(),
        reinforcements: integer("reinforcements").notNull().default(1),
        createdAt: createdAt(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    },
    (table) => [uniqueIndex("taste_notes_scope_norm_idx").on(table.scopeKind, table.scopeTarget, table.normalizedText)],
);

/** Links each taste note to the actual evidence IDs (decisions, artifacts, findings) supporting it. */
export const tasteNoteEvidence = sqliteTable(
    "taste_note_evidence",
    {
        noteId: text("note_id")
            .notNull()
            .references(() => tasteNotes.id, { onDelete: "cascade" }),
        evidenceId: text("evidence_id").notNull(),
        batchId: text("batch_id").notNull(),
        createdAt: createdAt(),
    },
    (table) => [primaryKey({ columns: [table.noteId, table.evidenceId] })],
);

/** Recorded taste-distillation batch IDs for durable idempotency across retries and restarts. */
export const tasteBatches = sqliteTable("taste_batches", {
    id: text("id").primaryKey(),
    noteCount: integer("note_count").notNull(),
    createdAt: createdAt(),
});

export const savedIdeas = sqliteTable(
    "saved_ideas",
    {
        id: text("id").primaryKey(),
        projectId: text("project_id").references(() => projects.id),
        flowId: text("flow_id"),
        title: text("title").notNull(),
        prompt: text("prompt").notNull(),
        notes: text("notes").notNull().default(""),
        status: text("status", { enum: ["saved", "promoted", "archived"] })
            .notNull()
            .default("saved"),
        promotedFeatureId: text("promoted_feature_id").references(() => features.id),
        createdAt: integer("created_at", { mode: "timestamp_ms" })
            .notNull()
            .$defaultFn(() => new Date()),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    },
    (table) => [
        index("saved_ideas_status_updated_idx").on(table.status, table.updatedAt),
        index("saved_ideas_project_idx").on(table.projectId),
        uniqueIndex("saved_ideas_promoted_feature_uidx").on(table.promotedFeatureId),
    ],
);

/** Approved custom flows. A row is one immutable version; a flow is the set sharing `flowId`. */
export const customFlowVersions = sqliteTable(
    "custom_flow_versions",
    {
        versionId: text("version_id").primaryKey(),
        flowId: text("flow_id").notNull(),
        draft: json<FlowDraft>("draft").notNull(),
        createdAt: createdAt(),
    },
    (table) => [index("custom_flow_versions_flow_idx").on(table.flowId, table.createdAt)],
);

/** One execution of a pinned version. Outputs and state change together, in one row. */
export const customFlowRuns = sqliteTable(
    "custom_flow_runs",
    {
        id: id(),
        flowId: text("flow_id").notNull(),
        versionId: text("version_id").notNull().references(() => customFlowVersions.versionId),
        request: text("request").notNull(),
        outputs: json<Record<string, StageOutput>>("outputs").notNull(),
        /** Runs of older versions only: every flow now runs as a feature. */
        state: json<unknown>("state").notNull(),
        createdAt: createdAt(),
        updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    },
    (table) => [index("custom_flow_runs_flow_idx").on(table.flowId, table.createdAt)],
);

/** One Taste Test run: the feature it ran, and its scores once graded. */
export const tasteTests = sqliteTable(
    "taste_tests",
    {
        id: id(),
        featureId: text("feature_id").notNull().unique(),
        projectId: text("project_id").notNull(),
        status: text("status", { enum: ["running", "grading", "kept", "discarded"] }).notNull(),
        /** Your 1–5 rating of the finished result. */
        overall: integer("overall"),
        agreement: real("agreement"),
        coverage: real("coverage"),
        calibration: real("calibration"),
        createdAt: createdAt(),
        finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    },
    (table) => [index("taste_tests_project_idx").on(table.projectId, table.createdAt)],
);

/**
 * A decision the Taste Proxy made in your place, and your verdict on it. Kept
 * apart from `decisions` on purpose: nothing that learns from your choices reads
 * this table, so the proxy never teaches itself.
 */
export const tasteTestDecisions = sqliteTable(
    "taste_test_decisions",
    {
        id: id(),
        testId: text("test_id").notNull().references(() => tasteTests.id),
        /** Identifies the decision within the run, so a resume replays the answer. */
        requestKey: text("request_key").notNull(),
        site: text("site").notNull(),
        request: json<unknown>("request").notNull(),
        answer: json<unknown>("answer").notNull(),
        cited: json<string[]>("cited").notNull(),
        confidence: real("confidence").notNull(),
        uncovered: integer("uncovered", { mode: "boolean" }).notNull(),
        /** Procedural picks (where findings go) are shown but not graded. */
        scored: integer("scored", { mode: "boolean" }).notNull(),
        verdict: text("verdict", { enum: ["agree", "disagree", "unsure"] }),
        myAnswer: text("my_answer"),
        note: text("note"),
        createdAt: createdAt(),
    },
    (table) => [uniqueIndex("taste_test_decisions_key_uidx").on(table.testId, table.requestKey)],
);

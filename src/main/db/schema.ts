import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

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

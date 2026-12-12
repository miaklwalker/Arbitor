import { and, asc, count, desc, eq, exists, gte, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { MetaRoleKey } from "#shared/contract.ts";
import type { BackgroundUsage, FeatureHistoryEntry, FeatureRunSummary, HistoryOverview, ModelOutcomeStats, RunReplay } from "#shared/history.ts";
import type { Db } from "./db/client.ts";
import { createTasteTestStore } from "./taste-test/store.ts";
import * as t from "./db/schema.ts";

const outcomeLimit = 20_000;
const replayLimit = 4_000;
const strings = z.array(z.string());
const stageSchema = z.enum(["idea", "design", "spec", "parallel", "verify", "review"]);
const snapshotSchema = z.object({
    stage: stageSchema,
    // Any flow's graph, every stage kind; what the canvas draws besides is kept as recorded.
    flowGraph: z.object({
        key: z.string(), title: z.string(), completedIds: strings,
        stages: z.array(z.object({ id: z.string(), title: z.string(), kind: z.enum(["agent", "user", "arena", "split", "check", "builtin"]) }).passthrough()),
        currentId: z.string().optional(),
        currentState: z.enum(["running", "waiting", "paused"]).optional(),
    }).passthrough().optional(),
    iteration: z.number().int().positive(),
    stageConfigs: z.object({ design: strings, spec: strings, verify: strings }),
    designModels: strings,
    designWinnerNodeId: z.string().optional(),
    parallelNodes: z.array(z.object({ id: z.string(), label: z.string() })),
    workerCandidates: z.object({ test: strings, build: strings }).optional(),
    workflowSteps: z.array(z.object({
        id: z.string(), label: z.string(), stage: stageSchema,
        placement: z.enum(["before", "after"]), status: z.enum(["planned", "active", "done"]), oneTime: z.boolean().optional(),
    })).optional(),
    lit: strings,
    status: z.string(),
    runs: strings.default([]),
});
const flowSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("reset") }),
    z.object({ kind: z.literal("return") }),
    z.object({ kind: z.literal("light"), pairs: z.array(z.object({ from: z.string(), to: z.string() })), duration: z.number().optional() }),
    z.object({
        kind: z.literal("sendBack"), from: z.string(), to: strings,
        rewindTo: z.string().optional(),
    }),
]);

export function loadHistoryOverview(db: Db, days?: unknown): HistoryOverview {
    const since = days === 7 || days === 30 || days === 90 ? Date.now() - days * 86_400_000 : undefined;
    const projects = db.select({ id: t.projects.id, name: t.projects.name }).from(t.projects).orderBy(asc(t.projects.name)).all();
    const outcomes = db.select().from(t.routingObservations)
        .where(since === undefined ? undefined : gte(t.routingObservations.at, since))
        .orderBy(desc(t.routingObservations.at), asc(t.routingObservations.id)).limit(outcomeLimit + 1).all();
    const stats = new Map<string, ModelOutcomeStats>();
    for (const { projectId, stage, modelKey, workTypes, outcome } of outcomes.slice(0, outcomeLimit)) {
        for (const workType of [null, ...new Set(workTypes)]) {
            const lookup = JSON.stringify([projectId, stage, modelKey, workType]);
            const row = stats.get(lookup) ?? { projectId, stage, modelKey, workType, wins: 0, losses: 0 };
            if (outcome === "win") row.wins++;
            else row.losses++;
            stats.set(lookup, row);
        }
    }
    const tokenSums = {
        inputTokens: sql<number>`coalesce(sum(${t.stageRuns.inputTokens}), 0)`,
        outputTokens: sql<number>`coalesce(sum(${t.stageRuns.outputTokens}), 0)`,
    };
    const startedInWindow = since === undefined ? undefined : gte(t.stageRuns.startedAt, new Date(since));
    const usage = db.select({
        projectId: t.features.projectId, stage: t.stageRuns.stage, modelKey: t.stageRuns.modelKey,
        runs: count(), ...tokenSums,
    }).from(t.stageRuns).innerJoin(t.features, eq(t.stageRuns.featureId, t.features.id))
        .where(and(ne(t.stageRuns.stage, "background"), startedInWindow))
        .groupBy(t.features.projectId, t.stageRuns.stage, t.stageRuns.modelKey).all();
    const backgroundUsage: BackgroundUsage[] = db.select({
        projectId: t.features.projectId, role: t.stageRuns.role, modelKey: t.stageRuns.modelKey,
        runs: count(), ...tokenSums,
    }).from(t.stageRuns).innerJoin(t.features, eq(t.stageRuns.featureId, t.features.id))
        .where(and(eq(t.stageRuns.stage, "background"), startedInWindow))
        .groupBy(t.features.projectId, t.stageRuns.role, t.stageRuns.modelKey).all()
        .map(({ role, ...row }) => ({ ...row, role: role.replace(/:auto$/, "") as MetaRoleKey, auto: role.endsWith(":auto") }));
    const findings = db.select({ projectId: t.features.projectId, fault: t.verifyFindings.fault, count: count() })
        .from(t.verifyFindings).innerJoin(t.features, eq(t.verifyFindings.featureId, t.features.id))
        .where(since === undefined ? undefined : gte(t.verifyFindings.createdAt, new Date(since)))
        .groupBy(t.features.projectId, t.verifyFindings.fault).all();
    const featureColumns = {
        id: t.features.id, label: t.features.idea, projectId: t.features.projectId,
        startedAt: t.features.createdAt, status: t.features.status,
    };
    const summaries = db.select(featureColumns).from(t.features)
        .orderBy(desc(t.features.updatedAt), desc(t.features.createdAt), desc(t.features.id)).limit(100).all();
    const replays = db.select(featureColumns).from(t.features)
        .where(exists(db.select({ id: t.topologyEvents.id }).from(t.topologyEvents).where(eq(t.topologyEvents.featureId, t.features.id))))
        .orderBy(desc(t.features.createdAt), desc(t.features.id)).limit(100).all();
    // Whole-run totals: a card's footer covers the run, whatever the period.
    const featureTokens = new Map(db.select({
        id: t.stageRuns.featureId,
        stageTokens: sql<number>`coalesce(sum(case when ${t.stageRuns.stage} != 'background' then coalesce(${t.stageRuns.inputTokens}, 0) + coalesce(${t.stageRuns.outputTokens}, 0) end), 0)`,
        backgroundTokens: sql<number>`coalesce(sum(case when ${t.stageRuns.stage} = 'background' then coalesce(${t.stageRuns.inputTokens}, 0) + coalesce(${t.stageRuns.outputTokens}, 0) end), 0)`,
    }).from(t.stageRuns).where(inArray(t.stageRuns.featureId, [...summaries, ...replays].map(({ id }) => id)))
        .groupBy(t.stageRuns.featureId).all().map(({ id, ...tokens }) => [id, tokens]));
    const entry = ({ label, startedAt, ...feature }: (typeof summaries)[number]): FeatureHistoryEntry => ({
        ...feature, label: label.replace(/\s+/g, " ").trim().slice(0, 120), startedAt: startedAt.getTime(),
        ...(featureTokens.get(feature.id) ?? { stageTokens: 0, backgroundTokens: 0 }),
    });
    return {
        projects, modelOutcomes: [...stats.values()], usage, backgroundUsage, findings,
        summaries: summaries.map(entry), replays: replays.map(entry), outcomesTruncated: outcomes.length > outcomeLimit,
        tasteTests: createTasteTestStore(db).history(new Date(since ?? 0)),
    };
}

const advisorySchema = z.object({ title: z.string(), summary: z.string() });
const checkpointSummarySchema = z.object({
    summary: z.string().nullish().catch(undefined),
    result: z.string().optional().catch(undefined),
    /** Older runs kept a flow's result here. */
    customMarkdown: z.string().optional().catch(undefined),
    plan: z.object({ markdown: z.string().optional() }).optional().catch(undefined),
    tasteReview: advisorySchema.nullish().catch(undefined),
    workflowAdvisories: z.array(advisorySchema).optional().catch(undefined),
});
const verdictSummarySchema = z.object({ summary: z.string() });

export function loadFeatureSummary(db: Db, featureId: unknown): FeatureRunSummary | null {
    if (typeof featureId !== "string" || !featureId || featureId.length > 128) return null;
    const feature = db.select({
        request: t.features.idea, status: t.features.status, stage: t.features.stage,
        branch: t.features.branch, checkpoint: t.features.checkpoint,
    }).from(t.features).where(eq(t.features.id, featureId)).get();
    if (!feature) return null;

    const { checkpoint, ...run } = feature;
    const saved = checkpointSummarySchema.safeParse(checkpoint);
    const data = saved.success ? saved.data : undefined;
    const resultMarkdown = data?.result ?? data?.customMarkdown ?? data?.plan?.markdown;
    let summary = resultMarkdown ?? data?.summary ?? "";
    if (!summary) {
        const verdict = db.select({ data: t.artifacts.data }).from(t.artifacts)
            .where(and(eq(t.artifacts.featureId, featureId), eq(t.artifacts.kind, "verdict")))
            .orderBy(desc(t.artifacts.createdAt), sql`rowid desc`).limit(1).get();
        const fallback = verdictSummarySchema.safeParse(verdict?.data);
        if (fallback.success) summary = fallback.data.summary;
    }
    return {
        ...run, summary,
        ...(resultMarkdown ? { resultMarkdown } : {}),
        advisories: [...(data?.tasteReview ? [data.tasteReview] : []), ...(data?.workflowAdvisories ?? [])],
    };
}

export function loadRunReplay(db: Db, featureId: unknown): RunReplay {
    if (typeof featureId !== "string" || !featureId || featureId.length > 128) return { events: [], truncated: false };
    const rows = db.select().from(t.topologyEvents).where(eq(t.topologyEvents.featureId, featureId))
        .orderBy(asc(t.topologyEvents.createdAt), sql`rowid`).limit(replayLimit + 1).all();
    const events: RunReplay["events"] = [];
    for (const { kind, data, createdAt } of rows.slice(0, replayLimit)) {
        const at = createdAt.getTime();
        if (kind === "snapshot") {
            const result = snapshotSchema.safeParse(data);
            if (result.success) events.push({ kind, at, data: result.data });
        } else {
            const result = flowSchema.safeParse(data);
            if (result.success) events.push({ kind, at, data: result.data });
        }
    }
    return { events, truncated: rows.length > replayLimit };
}

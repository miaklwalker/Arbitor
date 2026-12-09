import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { StageKey } from "#shared/contract.ts";
import type { Db } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { WORK_TYPES } from "../routing/work-types.ts";
import { selectSuggestionEvidence, type DeclinedSuggestionRecord, type SuggestionCandidate, type SuggestionEvidence, type TaxonomyWorkTypeEntry } from "../suggestions/index.ts";
import { applyWorkflowPatch, loadOnboardingWorkflowGraph, type WorkflowGraph } from "../workflow/index.ts";

type Store = Pick<Db, "select" | "insert" | "delete" | "update">;
type Action = "add" | "try-once" | "decline";
interface ApprovedCommand { command: string; brokerKeys: string[] }

function approvedCommand(candidate: SuggestionCandidate, context: ReturnType<typeof suggestionContext>): ApprovedCommand | undefined {
    const payload = candidate.payload;
    if (payload.kind !== "policy" || payload.rule.ruleKind !== "command" ||
        payload.rule.scope.kind !== "project" || payload.rule.scope.projectId !== context.projectId) return;
    const command = payload.rule.pattern;
    const matches = context.evidence.filter((item) => candidate.evidenceIds.includes(item.id) && item.kind === "permission-approval")
        .flatMap(({ data }) => {
            const record = data as { key?: string; title?: string; allow?: boolean };
            return record?.allow === true && record.title === `Run: ${command}` && typeof record.key === "string" ? [record.key] : [];
        });
    return matches.length >= 2 ? { command, brokerKeys: [...new Set(matches)] } : undefined;
}

export function hasApprovedCommand(db: Store, input: { featureId: string; key: string; title: string }): boolean {
    const feature = db.select({ projectId: t.features.projectId }).from(t.features).where(eq(t.features.id, input.featureId)).get();
    if (!feature) return false;
    const rules = setting<ApprovedCommand[]>(db, `approvedCommands:${feature.projectId}`) ?? [];
    return rules.some(({ command, brokerKeys }) => input.title === `Run: ${command}` && brokerKeys.includes(input.key));
}
const stages = new Set<string>(["idea", "design", "spec", "parallel", "verify", "review", "onboarding"]);

export function setting<T>(db: Store, key: string): T | undefined {
    return db.select({ value: t.settings.value }).from(t.settings).where(eq(t.settings.key, key)).get()?.value as T | undefined;
}

function save(db: Store, key: string, value: unknown): void {
    const updatedAt = Date.now();
    db.insert(t.settings).values({ key, value, updatedAt }).onConflictDoUpdate({ target: t.settings.key, set: { value, updatedAt } }).run();
}

export function readWorkflow(db: Store, id: string | undefined): WorkflowGraph | undefined {
    if (!id) return undefined;
    const row = db.select({ graph: t.workflowVersions.graph }).from(t.workflowVersions).where(eq(t.workflowVersions.id, id)).get();
    return row ? loadOnboardingWorkflowGraph(row.graph) : undefined;
}

export function persistentWorkflowId(db: Store, projectId: string, baselineId: string): string {
    const activeId = setting<string>(db, `activeWorkflow:${projectId}`);
    if (activeId) return activeId;
    const version = db.select({ parentId: t.workflowVersions.parentId, graph: t.workflowVersions.graph })
        .from(t.workflowVersions).where(eq(t.workflowVersions.id, baselineId)).get();
    if ((version?.graph as { trialOnly?: boolean } | undefined)?.trialOnly && version?.parentId) return version.parentId;
    return baselineId;
}

export function taxonomy(db: Store, projectId: string): TaxonomyWorkTypeEntry[] {
    return setting<TaxonomyWorkTypeEntry[]>(db, `taxonomy:${projectId}`) ?? [];
}

export function suggestionContext(db: Store, projectId: string, currentGraph: WorkflowGraph) {
    const decisions = db.select({
        id: t.decisions.id, kind: t.decisions.kind, stage: t.decisions.stage, data: t.decisions.data,
        at: t.decisions.createdAt, workTypes: t.features.workTypes,
    }).from(t.decisions).innerJoin(t.features, eq(t.decisions.featureId, t.features.id))
        .where(eq(t.features.projectId, projectId)).orderBy(desc(t.decisions.createdAt)).limit(36).all();
    const findings = db.select({
        id: t.verifyFindings.id, fault: t.verifyFindings.fault, note: t.verifyFindings.note,
        at: t.verifyFindings.createdAt, workTypes: t.features.workTypes,
    }).from(t.verifyFindings).innerJoin(t.features, eq(t.verifyFindings.featureId, t.features.id))
        .where(eq(t.features.projectId, projectId)).orderBy(desc(t.verifyFindings.createdAt)).limit(24).all();
    const evidence: SuggestionEvidence[] = [
        ...decisions.flatMap(({ id, kind, stage, at, data, workTypes }): SuggestionEvidence[] => {
            if (stage === "permission") {
                return kind === "allow" ? [{ id, kind: "permission-approval", stage: "parallel", projectId, workTypes: workTypes ?? [], at: at.getTime(), data }] : [];
            }
            if (!stages.has(stage)) return [];
            return [{ id, kind: kind === "send-back" ? "review-feedback" : "decision",
                stage: stage as StageKey | "onboarding", projectId, workTypes: workTypes ?? [], at: at.getTime(), data: { kind, data } }];
        }),
        ...findings.map(({ id, fault, note, at, workTypes }): SuggestionEvidence => ({
            id, kind: "verify-finding", stage: "verify", projectId, workTypes: workTypes ?? [], at: at.getTime(), data: { fault, note },
        })),
    ];
    return {
        projectId, currentGraph,
        knownWorkTypes: [...WORK_TYPES, ...taxonomy(db, projectId).map(({ key }) => key)],
        evidence: selectSuggestionEvidence(evidence, { projectId }),
        declined: setting<DeclinedSuggestionRecord[]>(db, `declinedSuggestions:${projectId}`) ?? [],
    };
}

export function supportsProposal(candidate: SuggestionCandidate, context?: ReturnType<typeof suggestionContext>): boolean {
    const payload = candidate.payload;
    if (payload.kind === "policy") return Boolean(context && approvedCommand(candidate, context));
    if (payload.kind === "taxonomy") return true;
    return true;
}

export function describeProposal(candidate: SuggestionCandidate): string {
    const { payload } = candidate;
    let detail: string;
    if (payload.kind === "policy") detail = `Allow this exact command in this project: ${payload.rule.pattern}`;
    else if (payload.kind === "taxonomy") detail = `Split ${payload.split.parentWorkType} into: ${payload.split.newWorkTypes.map(({ label }) => label).join(", ")}`;
    else if (payload.patch.kind === "add-step" || payload.patch.kind === "update-step") {
        const { step } = payload.patch;
        detail = `${payload.patch.kind === "update-step" ? "Update" : "Add"} advisory step ${step.placement} ${step.stage}: ${step.label} — ${step.config.focus}. ${step.config.rubric}`;
    } else if (payload.patch.kind === "remove-step") detail = `Remove advisory step: ${payload.patch.stepId}`;
    else detail = `Models for ${payload.patch.stage}: ${payload.patch.models.join(", ")}`;
    return `${candidate.summary}\n${detail}`;
}

export function resolveEvolution(db: Store, projectId: string, baseId: string, candidate: SuggestionCandidate, action: Action): void {
    if (action === "decline") {
        const key = `declinedSuggestions:${projectId}`;
        const previous = setting<DeclinedSuggestionRecord[]>(db, key) ?? [];
        save(db, key, [...previous.filter((item) => item.fingerprint !== candidate.fingerprint), {
            fingerprint: candidate.fingerprint, kind: candidate.kind, declinedAt: Date.now(), evidenceIdsAtDecline: candidate.evidenceIds,
        }]);
        return;
    }

    const payload = candidate.payload;
    if (payload.kind === "policy" && action === "add") {
        const graph = readWorkflow(db, baseId);
        const command = graph ? approvedCommand(candidate, suggestionContext(db, projectId, graph)) : undefined;
        if (!command) throw new Error("The previous approvals for this exact command are unavailable.");
        const key = `approvedCommands:${projectId}`;
        const rules = setting<ApprovedCommand[]>(db, key) ?? [];
        save(db, key, [...rules.filter((rule) => rule.command !== command.command), command]);
        return;
    }
    if (!supportsProposal(candidate)) throw new Error("This suggestion is unavailable.");
    if (payload.kind === "taxonomy" && action === "add") {
        const entries = taxonomy(db, projectId);
        const known = new Set([...WORK_TYPES, ...entries.map(({ key }) => key)]);
        if (payload.split.newWorkTypes.some(({ key }) => known.has(key))) throw new Error("A suggested work type already exists.");
        save(db, `taxonomy:${projectId}`, [...entries, ...payload.split.newWorkTypes]);
        return;
    }
    if (payload.kind !== "workflow") throw new Error("This suggestion is unavailable for a one-time trial.");
    if (action === "try-once") {
        const key = `nextWorkflow:${projectId}`;
        if (setting(db, key)) throw new Error("A workflow trial is already queued for this project.");
        const activeId = persistentWorkflowId(db, projectId, baseId);
        const graph = readWorkflow(db, activeId);
        if (!graph) throw new Error("The workflow for this trial is unavailable.");
        applyWorkflowPatch(graph, payload.patch);
        save(db, key, payload.patch);
        return;
    }
    const activeKey = `activeWorkflow:${projectId}`;
    const parentId = persistentWorkflowId(db, projectId, baseId);
    const graph = readWorkflow(db, parentId);
    if (!graph) throw new Error("The workflow for this suggestion is unavailable.");
    const next = applyWorkflowPatch(graph, payload.patch);
    const queuedTrial = setting(db, `nextWorkflow:${projectId}`);
    if (queuedTrial) applyWorkflowPatch(next, queuedTrial);
    const id = randomUUID();
    db.insert(t.workflowVersions).values({ id, parentId, graph: next, createdBy: "suggestion" }).run();
    save(db, activeKey, id);
    if (payload.patch.kind === "set-stage-pool") {
        const key = `workflowPools:${projectId}`;
        save(db, key, { ...setting<Record<string, string[]>>(db, key), [payload.patch.stage]: payload.patch.models });
    }
}

export function lastPendingReview(db: Db, projectId: string) {
    return db.select({ checkpoint: t.features.checkpoint }).from(t.features)
        .where(and(eq(t.features.projectId, projectId), eq(t.features.status, "merged")))
        .orderBy(desc(t.features.updatedAt)).limit(1).get()?.checkpoint;
}

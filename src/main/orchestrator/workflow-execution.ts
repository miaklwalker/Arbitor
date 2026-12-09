import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { StageKey } from "#shared/contract.ts";
import { DEFAULT_TRACKS, type StageConfigs, type WorkerTrack } from "#shared/models.ts";
import type { Db } from "../db/client.ts";
import { settings, workflowVersions } from "../db/schema.ts";
import { applyWorkflowPatch, compileWorkflowPlan, loadOnboardingWorkflowGraph, workflowPatchSchema } from "../workflow/index.ts";

const stages = ["idea", "design", "spec", "parallel", "verify", "review"] as const;

export interface WorkflowRouting {
    stageConfigs: StageConfigs;
    workerModels: Partial<Record<WorkerTrack, string[]>>;
}

/** The graph adapter may expose validated advisory steps. Core stages are owned by the orchestrator. */
export interface AdvisoryStep {
    id: string;
    title: string;
    stage: StageKey;
    placement: "before" | "after";
    instructions: string;
    modelPool?: string[];
    phase?: "design" | "spec" | "delivery";
}

export interface AdvisoryResult {
    stepId: string;
    title: string;
    summary: string;
}

export function workflowAdvisorySteps(raw: unknown): AdvisoryStep[] {
    if (!raw) return [];
    const graph = loadOnboardingWorkflowGraph(raw);
    return compileWorkflowPlan(graph).sequence.flatMap(({ step, stage }) => step ? [{
        id: step.id, title: step.label, stage, placement: step.placement, phase: stage === "design" || stage === "spec" ? stage : "delivery",
        instructions: `${step.config.focus}\n${step.config.rubric}`, modelPool: step.config.modelPool,
    }] : []);
}

function workflowBase(db: Pick<Db, "select">, activeVersionId: unknown, routing: WorkflowRouting) {
    const parent = typeof activeVersionId === "string"
        ? db.select().from(workflowVersions).where(eq(workflowVersions.id, activeVersionId)).get()
        : db.select().from(workflowVersions).where(eq(workflowVersions.createdBy, "onboarding"))
            .orderBy(desc(workflowVersions.createdAt)).get();

    const base = parent?.graph;
    const graph = {
        stages,
        locked: ["parallel", "verify"],
        tracks: DEFAULT_TRACKS,
        ...(base && typeof base === "object" && !Array.isArray(base) ? base : {}),
        stageConfigs: routing.stageConfigs,
        workerModels: routing.workerModels,
    };
    return { parent, graph };
}

export function previewWorkflow(
    db: Pick<Db, "select">, activeVersionId: unknown, routing: WorkflowRouting, trialKey: string,
): { steps: AdvisoryStep[]; oneTimeId?: string } {
    const { graph } = workflowBase(db, activeVersionId, routing);
    const queued = db.select({ value: settings.value }).from(settings).where(eq(settings.key, trialKey)).get();
    const patch = workflowPatchSchema.safeParse(queued?.value);
    if (!patch.success) return { steps: workflowAdvisorySteps(graph) };
    const patched = applyWorkflowPatch(loadOnboardingWorkflowGraph(graph), patch.data);
    return { steps: workflowAdvisorySteps(patched), oneTimeId: patch.data.kind === "add-step" || patch.data.kind === "update-step" ? patch.data.step.id : undefined };
}

export function pinWorkflow(db: Pick<Db, "select" | "insert" | "delete">, activeVersionId: unknown, routing: WorkflowRouting, trialKey?: string): string {
    const { parent, graph } = workflowBase(db, activeVersionId, routing);
    const base = parent?.graph;
    const existing = parent && JSON.stringify(base) === JSON.stringify(graph) ? parent
        : db.select({ id: workflowVersions.id }).from(workflowVersions).where(and(
            eq(workflowVersions.createdBy, "default"),
            parent ? eq(workflowVersions.parentId, parent.id) : isNull(workflowVersions.parentId),
            eq(workflowVersions.graph, graph),
        )).get();
    const baseId = existing?.id ?? randomUUID();
    if (!existing) {
        db.insert(workflowVersions).values({
            id: baseId, parentId: parent?.id ?? null, createdBy: "default", graph,
        }).run();
    }

    if (!trialKey) return baseId;
    const trial = db.select({ value: settings.value }).from(settings).where(eq(settings.key, trialKey)).get();
    if (!trial) return baseId;
    const trialGraph = applyWorkflowPatch(loadOnboardingWorkflowGraph(graph), trial.value);
    const id = randomUUID();
    db.insert(workflowVersions).values({
        id, parentId: baseId, createdBy: "suggestion", graph: { ...trialGraph, trialOnly: true },
    }).run();
    db.delete(settings).where(eq(settings.key, trialKey)).run();
    return id;
}

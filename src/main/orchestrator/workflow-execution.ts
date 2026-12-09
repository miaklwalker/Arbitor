import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { DEFAULT_TRACKS, type StageConfigs, type WorkerTrack } from "#shared/models.ts";
import type { Db } from "../db/client.ts";
import { settings, workflowVersions } from "../db/schema.ts";
import { applyWorkflowPatch, compileWorkflowPlan, loadOnboardingWorkflowGraph } from "../workflow/index.ts";

const stages = ["idea", "design", "spec", "parallel", "verify", "review"] as const;

export interface WorkflowRouting {
    stageConfigs: StageConfigs;
    workerModels: Partial<Record<WorkerTrack, string[]>>;
}

/** The graph adapter may expose validated advisory steps. Core stages are owned by the orchestrator. */
export interface AdvisoryStep {
    id: string;
    title: string;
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
        id: step.id, title: step.label, phase: stage === "design" || stage === "spec" ? stage : "delivery",
        instructions: `${step.config.focus}\n${step.config.rubric}`, modelPool: step.config.modelPool,
    }] : []);
}

export function pinWorkflow(db: Pick<Db, "select" | "insert" | "delete">, activeVersionId: unknown, routing: WorkflowRouting, trialKey?: string): string {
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
    if (trialKey) {
        const trial = db.select({ value: settings.value }).from(settings).where(eq(settings.key, trialKey)).get();
        if (trial) {
            const id = randomUUID();
            const trialGraph = applyWorkflowPatch(loadOnboardingWorkflowGraph(graph), trial.value);
            db.insert(workflowVersions).values({ id, parentId: parent?.id ?? null, createdBy: "suggestion", graph: trialGraph }).run();
            db.delete(settings).where(eq(settings.key, trialKey)).run();
            return id;
        }
    }
    if (parent && JSON.stringify(base) === JSON.stringify(graph)) return parent.id;

    const existing = db.select({ id: workflowVersions.id }).from(workflowVersions).where(and(
        eq(workflowVersions.createdBy, "default"),
        parent ? eq(workflowVersions.parentId, parent.id) : isNull(workflowVersions.parentId),
        eq(workflowVersions.graph, graph),
    )).get();
    if (existing) return existing.id;

    const id = randomUUID();
    db.insert(workflowVersions).values({
        id, parentId: parent?.id ?? null, createdBy: "default", graph,
    }).run();
    return id;
}

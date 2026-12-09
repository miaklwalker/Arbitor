import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { StageKey } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, DEFAULT_TRACKS, MODELS, modelByKey, type StageConfigs } from "#shared/models.ts";

/**
 * Typed versioned workflow graphs and patches (PLAN §3, §6, ANTIGRAVITY-M4 §1).
 *
 * The six visible canvas columns are fixed (`idea` → `design` → `spec` → `parallel` → `verify` → `review`).
 * Optional steps attach to a column without adding new columns or weakening Build & Test,
 * clean-room isolation, or Opus correctness Verify.
 */

export const CANVAS_STAGES: readonly StageKey[] = ["idea", "design", "spec", "parallel", "verify", "review"] as const;
export const MANDATORY_LOCKED_STAGES: readonly StageKey[] = ["parallel", "verify"] as const;
export const SUPPORTED_STEP_HANDLERS = ["advisory-review"] as const;

export type SupportedStepHandler = (typeof SUPPORTED_STEP_HANDLERS)[number];
export type StepPlacement = "before" | "after";
export type WorkflowCreator = "default" | "me" | "onboarding" | "suggestion";

const ALLOWED_STEP_ATTACHMENTS: Record<StageKey, readonly StepPlacement[]> = {
    idea: [],
    design: ["after"],
    spec: ["after"],
    parallel: [],
    verify: ["after"],
    review: ["before"],
};

export interface AdvisoryReviewStepConfig {
    /** Review lens (for example "security", "accessibility", or "api-consistency"). */
    focus: string;
    /** Specific advisory checklist treated as passive data by the read-only reviewer. */
    rubric: string;
    /** Optional candidate model pool for this step. */
    modelPool?: string[];
}

export interface WorkflowStep {
    id: string;
    stage: StageKey;
    placement: StepPlacement;
    handler: SupportedStepHandler;
    label: string;
    advisory: true;
    readOnly: true;
    config: AdvisoryReviewStepConfig;
}

export type WorkflowNodeRef =
    | { kind: "stage"; stage: StageKey }
    | { kind: "step"; stepId: string; stage: StageKey };

export interface WorkflowHandoff {
    from: WorkflowNodeRef;
    to: WorkflowNodeRef;
}

export interface WorkflowTracks {
    build: string;
    test: string;
    split: string;
}

export interface WorkflowGraph {
    version: 1;
    stages: StageKey[];
    stageConfigs: StageConfigs;
    tracks: WorkflowTracks;
    locked: StageKey[];
    cleanRoom: true;
    correctnessVerify: {
        required: true;
        opusOnly: true;
    };
    stack: string[];
    steps: WorkflowStep[];
    handoffs: WorkflowHandoff[];
}

export interface WorkflowVersionRecord {
    id: string;
    parentId: string | null;
    createdBy: WorkflowCreator;
    graph: WorkflowGraph;
}

export interface ExecutionNode {
    id: string;
    kind: "stage" | "step";
    stage: StageKey;
    placement?: StepPlacement;
    step?: WorkflowStep;
}

export interface RunnableWorkflowPlan {
    stages: readonly StageKey[];
    sequence: readonly ExecutionNode[];
    handoffs: readonly WorkflowHandoff[];
    stepsByStage: Record<StageKey, { before: WorkflowStep[]; after: WorkflowStep[] }>;
}

// ── Schemas ──────────────────────────────────────────────────────────────────

const stageKeySchema = z.enum(["idea", "design", "spec", "parallel", "verify", "review"]);

export const advisoryReviewConfigSchema = z.object({
    focus: z.string().trim().min(1),
    rubric: z.string().trim().min(1),
    modelPool: z.array(z.string().trim().min(1)).min(1).optional(),
});

export const workflowStepSchema = z.object({
    id: z.string().trim().min(1),
    stage: stageKeySchema,
    placement: z.enum(["before", "after"]),
    handler: z.literal("advisory-review"),
    label: z.string().trim().min(1),
    advisory: z.literal(true),
    readOnly: z.literal(true),
    config: advisoryReviewConfigSchema,
});

export const workflowPatchSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("add-step"),
        step: workflowStepSchema,
    }),
    z.object({
        kind: z.literal("update-step"),
        step: workflowStepSchema,
    }),
    z.object({
        kind: z.literal("remove-step"),
        stepId: z.string().trim().min(1),
    }),
    z.object({
        kind: z.literal("set-stage-pool"),
        stage: z.enum(["design", "spec", "verify"]),
        models: z.array(z.string().trim().min(1)).min(1),
    }),
]);

export type WorkflowPatch = z.infer<typeof workflowPatchSchema>;

export class WorkflowValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "WorkflowValidationError";
    }
}

// ── Registry helpers ─────────────────────────────────────────────────────────

export function isSupportedStepHandler(handler: string): handler is SupportedStepHandler {
    return (SUPPORTED_STEP_HANDLERS as readonly string[]).includes(handler);
}

// ── Graph construction & loading ─────────────────────────────────────────────

export function defaultWorkflowGraph(overrides?: Partial<Pick<WorkflowGraph, "stageConfigs" | "tracks" | "stack">>): WorkflowGraph {
    const stageConfigs: StageConfigs = overrides?.stageConfigs
        ? cloneStageConfigs(overrides.stageConfigs)
        : cloneStageConfigs(DEFAULT_STAGE_CONFIGS);
    const tracks: WorkflowTracks = overrides?.tracks
        ? { ...overrides.tracks }
        : { build: DEFAULT_TRACKS.build, test: DEFAULT_TRACKS.test, split: DEFAULT_TRACKS.split };
    const stack = [...(overrides?.stack ?? [])];
    const stages = [...CANVAS_STAGES];
    const steps: WorkflowStep[] = [];
    const graph: WorkflowGraph = {
        version: 1,
        stages,
        stageConfigs,
        tracks,
        locked: [...MANDATORY_LOCKED_STAGES],
        cleanRoom: true,
        correctnessVerify: { required: true, opusOnly: true },
        stack,
        steps,
        handoffs: buildHandoffs(stages, steps),
    };
    return validateWorkflowGraph(graph);
}

/**
 * Loads and normalizes a persisted onboarding graph (including the M1/M2 onboarding JSON shape
 * from `workflow_versions.graph`) into a validated runnable `WorkflowGraph`.
 */
export function loadOnboardingWorkflowGraph(raw: unknown): WorkflowGraph {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph must be a JSON object.");
    }
    const obj = raw as Record<string, unknown>;

    const stages = parseStages(obj.stages);
    const stageConfigs = parseStageConfigs(obj.stageConfigs);
    const tracks = parseTracks(obj.tracks);
    const locked = parseLocked(obj.locked);
    const stack = parseStringList(obj.stack ?? [], "stack");

    if (obj.cleanRoom !== undefined && obj.cleanRoom !== true) {
        throw new WorkflowValidationError("cleanRoom isolation cannot be disabled.");
    }
    if (obj.correctnessVerify !== undefined) {
        const cv = obj.correctnessVerify as Record<string, unknown>;
        if (!cv || typeof cv !== "object" || cv.required !== true || cv.opusOnly !== true) {
            throw new WorkflowValidationError("correctnessVerify must remain required and opusOnly.");
        }
    }

    const steps = parseSteps(obj.steps ?? []);
    const handoffs = obj.handoffs !== undefined ? parseHandoffs(obj.handoffs) : buildHandoffs(stages, steps);

    return validateWorkflowGraph({
        version: 1,
        stages,
        stageConfigs,
        tracks,
        locked,
        cleanRoom: true,
        correctnessVerify: { required: true, opusOnly: true },
        stack,
        steps,
        handoffs,
    });
}

// ── Graph validation & compilation ───────────────────────────────────────────

export function validateWorkflowGraph(graph: WorkflowGraph): WorkflowGraph {
    if (!graph || typeof graph !== "object") {
        throw new WorkflowValidationError("Workflow graph is required.");
    }
    if (graph.version !== 1) {
        throw new WorkflowValidationError(`Unsupported workflow graph version: ${String(graph.version)}`);
    }
    if (!arraysEqual(graph.stages, CANVAS_STAGES)) {
        throw new WorkflowValidationError(
            `Workflow stages must preserve the six canvas columns in order: ${CANVAS_STAGES.join(" -> ")}.`,
        );
    }
    for (const mandatory of MANDATORY_LOCKED_STAGES) {
        if (!graph.locked.includes(mandatory)) {
            throw new WorkflowValidationError(`Mandatory stage "${mandatory}" must remain locked.`);
        }
    }
    if (graph.cleanRoom !== true) {
        throw new WorkflowValidationError("Clean-room build/test isolation cannot be disabled.");
    }
    if (!graph.correctnessVerify?.required || !graph.correctnessVerify?.opusOnly) {
        throw new WorkflowValidationError("Correctness Verify must remain required and Opus-class.");
    }

    validateStageConfigs(graph.stageConfigs);
    validateTracks(graph.tracks);
    validateSteps(graph.steps);
    validateHandoffs(graph.stages, graph.steps, graph.handoffs);

    return graph;
}

export function compileWorkflowPlan(graph: WorkflowGraph): RunnableWorkflowPlan {
    const validated = validateWorkflowGraph(graph);
    const stepsByStage: RunnableWorkflowPlan["stepsByStage"] = {
        idea: { before: [], after: [] },
        design: { before: [], after: [] },
        spec: { before: [], after: [] },
        parallel: { before: [], after: [] },
        verify: { before: [], after: [] },
        review: { before: [], after: [] },
    };

    for (const step of validated.steps) {
        stepsByStage[step.stage][step.placement].push(step);
    }

    const sequence: ExecutionNode[] = [];
    for (const stage of validated.stages) {
        for (const step of stepsByStage[stage].before) {
            sequence.push({ id: nodeKey({ kind: "step", stepId: step.id, stage }), kind: "step", stage, placement: "before", step });
        }
        sequence.push({ id: nodeKey({ kind: "stage", stage }), kind: "stage", stage });
        for (const step of stepsByStage[stage].after) {
            sequence.push({ id: nodeKey({ kind: "step", stepId: step.id, stage }), kind: "step", stage, placement: "after", step });
        }
    }

    return {
        stages: validated.stages,
        sequence,
        handoffs: validated.handoffs,
        stepsByStage,
    };
}

// ── Patch application & version derivation ───────────────────────────────────

export function applyWorkflowPatch(graph: WorkflowGraph, rawPatch: unknown): WorkflowGraph {
    const base = validateWorkflowGraph(graph);
    const parsedPatch = workflowPatchSchema.safeParse(rawPatch);
    if (!parsedPatch.success) {
        throw new WorkflowValidationError(`Invalid workflow patch: ${parsedPatch.error.issues.map((i) => i.message).join("; ")}`);
    }
    const patch = parsedPatch.data;

    let nextStages = [...base.stages];
    let nextStageConfigs = cloneStageConfigs(base.stageConfigs);
    let nextSteps = base.steps.map((s) => ({ ...s, config: { ...s.config, ...(s.config.modelPool ? { modelPool: [...s.config.modelPool] } : {}) } }));

    switch (patch.kind) {
        case "add-step": {
            const step: WorkflowStep = {
                ...patch.step,
                config: {
                    ...patch.step.config,
                    ...(patch.step.config.modelPool ? { modelPool: [...patch.step.config.modelPool] } : {}),
                },
            };
            if (nextSteps.some((existing) => existing.id === step.id)) {
                throw new WorkflowValidationError(`Step "${step.id}" already exists in workflow graph.`);
            }
            nextSteps = [...nextSteps, step];
            break;
        }
        case "update-step": {
            if (!nextSteps.some(({ id }) => id === patch.step.id)) {
                throw new WorkflowValidationError(`Cannot update unknown step "${patch.step.id}".`);
            }
            nextSteps = nextSteps.map((step) => step.id === patch.step.id ? patch.step : step);
            break;
        }
        case "remove-step": {
            const target = nextSteps.find((s) => s.id === patch.stepId);
            if (!target) {
                throw new WorkflowValidationError(`Cannot remove unknown step "${patch.stepId}".`);
            }
            nextSteps = nextSteps.filter((s) => s.id !== patch.stepId);
            break;
        }
        case "set-stage-pool": {
            nextStageConfigs = {
                ...nextStageConfigs,
                [patch.stage]: dedupe(patch.models),
            };
            break;
        }
    }

    const nextGraph: WorkflowGraph = {
        version: 1,
        stages: nextStages,
        stageConfigs: nextStageConfigs,
        tracks: { ...base.tracks },
        locked: [...base.locked],
        cleanRoom: true,
        correctnessVerify: { required: true, opusOnly: true },
        stack: [...base.stack],
        steps: nextSteps,
        handoffs: buildHandoffs(nextStages, nextSteps),
    };

    return validateWorkflowGraph(nextGraph);
}

export function deriveWorkflowVersion(
    parent: WorkflowVersionRecord,
    patch: unknown,
    options: { id?: string; createdBy?: WorkflowCreator } = {},
): WorkflowVersionRecord {
    const nextGraph = applyWorkflowPatch(parent.graph, patch);
    return {
        id: options.id ?? randomUUID(),
        parentId: parent.id,
        createdBy: options.createdBy ?? "suggestion",
        graph: nextGraph,
    };
}

export function buildHandoffs(stages: readonly StageKey[], steps: readonly WorkflowStep[]): WorkflowHandoff[] {
    const orderedNodes: WorkflowNodeRef[] = [];
    for (const stage of stages) {
        for (const step of steps.filter((s) => s.stage === stage && s.placement === "before")) {
            orderedNodes.push({ kind: "step", stepId: step.id, stage });
        }
        orderedNodes.push({ kind: "stage", stage });
        for (const step of steps.filter((s) => s.stage === stage && s.placement === "after")) {
            orderedNodes.push({ kind: "step", stepId: step.id, stage });
        }
    }

    const handoffs: WorkflowHandoff[] = [];
    for (let i = 0; i < orderedNodes.length - 1; i++) {
        handoffs.push({ from: orderedNodes[i]!, to: orderedNodes[i + 1]! });
    }
    return handoffs;
}

// ── Internal validators & parsers ────────────────────────────────────────────

function validateStageConfigs(configs: StageConfigs): void {
    const known = knownModelSet();
    for (const stage of ["design", "spec", "verify"] as const) {
        const pool = configs[stage];
        if (!Array.isArray(pool) || pool.length === 0) {
            throw new WorkflowValidationError(`Stage "${stage}" must have at least one model.`);
        }
        for (const key of pool) {
            if (!known.has(key)) {
                throw new WorkflowValidationError(`Unknown model "${key}" in stage "${stage}".`);
            }
        }
    }
    if (!configs.verify.some((key) => modelByKey(key).opusClass)) {
        throw new WorkflowValidationError("Verify pool must include at least one Opus-class model.");
    }
}

function validateTracks(tracks: WorkflowTracks): void {
    const known = knownModelSet();
    for (const role of ["build", "test", "split"] as const) {
        const modelKey = tracks[role];
        if (!modelKey || !known.has(modelKey)) {
            throw new WorkflowValidationError(`Track "${role}" specifies unknown model "${String(modelKey)}".`);
        }
    }
}

function validateSteps(steps: readonly WorkflowStep[]): void {
    const known = knownModelSet();
    const seenIds = new Set<string>();
    for (const step of steps) {
        if (!step || typeof step !== "object") {
            throw new WorkflowValidationError("Workflow step must be an object.");
        }
        if (!step.id || step.id.trim().length === 0) {
            throw new WorkflowValidationError("Workflow step id must be non-empty.");
        }
        if (seenIds.has(step.id)) {
            throw new WorkflowValidationError(`Duplicate workflow step id "${step.id}".`);
        }
        seenIds.add(step.id);

        if (!isSupportedStepHandler(step.handler)) {
            throw new WorkflowValidationError(`Unknown step handler "${String(step.handler)}".`);
        }
        if (!CANVAS_STAGES.includes(step.stage)) {
            throw new WorkflowValidationError(`Unknown stage "${String(step.stage)}" for step "${step.id}".`);
        }
        const allowedPlacements = ALLOWED_STEP_ATTACHMENTS[step.stage];
        if (!allowedPlacements.includes(step.placement)) {
            throw new WorkflowValidationError(
                `Step "${step.id}" cannot attach "${step.placement}" stage "${step.stage}" (protects clean-room isolation and correctness verification).`,
            );
        }
        if (step.advisory !== true || step.readOnly !== true) {
            throw new WorkflowValidationError(`Step "${step.id}" must be advisory and read-only.`);
        }
        if (!step.label || step.label.trim().length === 0) {
            throw new WorkflowValidationError(`Step "${step.id}" label must be non-empty.`);
        }
        if (!step.config || typeof step.config.focus !== "string" || step.config.focus.trim().length === 0) {
            throw new WorkflowValidationError(`Step "${step.id}" requires a non-empty focus.`);
        }
        if (typeof step.config.rubric !== "string" || step.config.rubric.trim().length === 0) {
            throw new WorkflowValidationError(`Step "${step.id}" requires a non-empty rubric.`);
        }
        if (step.config.modelPool !== undefined) {
            if (!Array.isArray(step.config.modelPool) || step.config.modelPool.length === 0) {
                throw new WorkflowValidationError(`Step "${step.id}" modelPool must be non-empty when set.`);
            }
            for (const modelKey of step.config.modelPool) {
                if (!known.has(modelKey)) {
                    throw new WorkflowValidationError(`Step "${step.id}" references unknown model "${modelKey}".`);
                }
            }
        }
    }
}

function validateHandoffs(
    stages: readonly StageKey[],
    steps: readonly WorkflowStep[],
    handoffs: readonly WorkflowHandoff[],
): void {
    const expected = buildHandoffs(stages, steps);
    if (!Array.isArray(handoffs) || handoffs.length !== expected.length) {
        throw new WorkflowValidationError("Workflow handoffs must form a complete linear chain without skipping or duplicating steps.");
    }
    for (let i = 0; i < expected.length; i++) {
        const got = handoffs[i];
        const want = expected[i]!;
        if (!got || nodeKey(got.from) !== nodeKey(want.from) || nodeKey(got.to) !== nodeKey(want.to)) {
            throw new WorkflowValidationError(
                `Invalid handoff at index ${i}: expected ${nodeKey(want.from)} -> ${nodeKey(want.to)}.`,
            );
        }
    }
}

function parseStages(raw: unknown): StageKey[] {
    if (!Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph stages must be an array.");
    }
    const parsed = raw.map((item) => {
        const res = stageKeySchema.safeParse(item);
        if (!res.success) throw new WorkflowValidationError(`Unknown stage "${String(item)}".`);
        return res.data;
    });
    return parsed;
}

function parseStageConfigs(raw: unknown): StageConfigs {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph stageConfigs must be an object.");
    }
    const obj = raw as Record<string, unknown>;
    return {
        design: parseStringList(obj.design, "stageConfigs.design"),
        spec: parseStringList(obj.spec, "stageConfigs.spec"),
        verify: parseStringList(obj.verify, "stageConfigs.verify"),
    };
}

function parseTracks(raw: unknown): WorkflowTracks {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph tracks must be an object.");
    }
    const obj = raw as Record<string, unknown>;
    return {
        build: asNonEmptyString(obj.build, "tracks.build"),
        test: asNonEmptyString(obj.test, "tracks.test"),
        split: asNonEmptyString(obj.split, "tracks.split"),
    };
}

function parseLocked(raw: unknown): StageKey[] {
    if (!Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph locked stages must be an array.");
    }
    return raw.map((item) => {
        const res = stageKeySchema.safeParse(item);
        if (!res.success) throw new WorkflowValidationError(`Unknown locked stage "${String(item)}".`);
        return res.data;
    });
}

function parseSteps(raw: unknown): WorkflowStep[] {
    if (!Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph steps must be an array.");
    }
    return raw.map((item, idx) => {
        if (item && typeof item === "object" && "handler" in item) {
            const h = (item as { handler: unknown }).handler;
            if (typeof h === "string" && !isSupportedStepHandler(h)) {
                throw new WorkflowValidationError(`Unknown step handler "${h}" at steps[${idx}].`);
            }
        }
        const parsed = workflowStepSchema.safeParse(item);
        if (!parsed.success) {
            throw new WorkflowValidationError(
                `Invalid workflow step at steps[${idx}]: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
            );
        }
        return parsed.data;
    });
}

function parseHandoffs(raw: unknown): WorkflowHandoff[] {
    if (!Array.isArray(raw)) {
        throw new WorkflowValidationError("Workflow graph handoffs must be an array.");
    }
    return raw.map((entry, idx) => {
        if (!entry || typeof entry !== "object") {
            throw new WorkflowValidationError(`Invalid handoff at index ${idx}.`);
        }
        const { from, to } = entry as { from?: unknown; to?: unknown };
        return {
            from: parseNodeRef(from, `handoffs[${idx}].from`),
            to: parseNodeRef(to, `handoffs[${idx}].to`),
        };
    });
}

function parseNodeRef(raw: unknown, label: string): WorkflowNodeRef {
    if (!raw || typeof raw !== "object") {
        throw new WorkflowValidationError(`Invalid node ref at ${label}.`);
    }
    const obj = raw as Record<string, unknown>;
    const stageRes = stageKeySchema.safeParse(obj.stage);
    if (!stageRes.success) {
        throw new WorkflowValidationError(`Invalid stage in ${label}.`);
    }
    if (obj.kind === "stage") return { kind: "stage", stage: stageRes.data };
    if (obj.kind === "step") {
        return { kind: "step", stage: stageRes.data, stepId: asNonEmptyString(obj.stepId, `${label}.stepId`) };
    }
    throw new WorkflowValidationError(`Invalid node kind at ${label}.`);
}

function parseStringList(raw: unknown, label: string): string[] {
    if (!Array.isArray(raw)) {
        throw new WorkflowValidationError(`${label} must be an array.`);
    }
    return raw.map((item, idx) => asNonEmptyString(item, `${label}[${idx}]`));
}

function asNonEmptyString(raw: unknown, label: string): string {
    if (typeof raw !== "string" || raw.trim().length === 0) {
        throw new WorkflowValidationError(`${label} must be a non-empty string.`);
    }
    return raw.trim();
}

function nodeKey(ref: WorkflowNodeRef): string {
    return ref.kind === "stage" ? `stage:${ref.stage}` : `step:${ref.stage}:${ref.stepId}`;
}

function cloneStageConfigs(configs: StageConfigs): StageConfigs {
    return {
        design: [...configs.design],
        spec: [...configs.spec],
        verify: [...configs.verify],
    };
}

function knownModelSet(): Set<string> {
    return new Set(MODELS.map((m) => m.key));
}

function dedupe(items: readonly string[]): string[] {
    return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

function arraysEqual<T>(a: readonly T[], b: readonly T[]): boolean {
    return a.length === b.length && a.every((item, index) => item === b[index]);
}

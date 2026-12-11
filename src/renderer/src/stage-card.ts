import type { Action, StageKey, ViewState } from "#shared/contract.ts";
import { FLOW_LIMITS } from "#shared/custom-flow-validate.ts";
import type { FlowCanvasStage } from "#shared/flows.ts";
import { BUILTIN_STAGES, MAIN_FLOW_ID } from "#shared/main-flow.ts";
import { MODELS, PROVIDER_LABELS } from "#shared/models.ts";
import { NEUTRAL_WEIGHT } from "./route-weights.ts";
import { STAGE_DESCRIPTIONS, STAGE_HANDOFFS } from "./stage-details.tsx";
import { MAIN_FLOW_STAGES } from "./main-flow-canvas.ts";

export type StageCardKind = "Arena" | "Agent" | "Split" | "Check" | "You answer";

/** One set of models a stage chooses from, ranked, and the action that saves a new set. */
export interface StageCardPool {
    label: string;
    models: string[];
    /** The pool, best win rate first. */
    rows: Array<{ model: string; provider: string; winRate: number }>;
    /** Every other model, best win rate first. */
    add: Array<{ model: string; winRate: number }>;
    set: (models: string[]) => Action;
    /** Present only when the backend refuses some pools. */
    allows?: (models: string[]) => boolean;
}

/** How many of an arena's ranked pool compete. */
export interface StageCardArena {
    count: number;
    whole: boolean;
    min: number;
    /** Present when the arena stores a fixed number up to this, and so cannot run its whole pool. */
    cap?: number;
    set: (size: number | null) => Action;
}

/**
 * What the card a canvas stage header opens says, for any stage of any flow:
 * UI Build's own stages and every flow's stages are described the same way
 * and drawn by the same component.
 */
export interface StageCardModel {
    title: string;
    kind: StageCardKind;
    description: string;
    takes: string;
    handsOn: string;
    arena?: StageCardArena;
    pools: StageCardPool[];
    footer?: string;
}

export function addModel(models: string[], model: string): string[] {
    return models.includes(model) ? models : [...models, model];
}

/** A pool never becomes empty: removing its last model leaves it as it was. */
export function removeModel(models: string[], model: string): string[] {
    const next = models.filter((key) => key !== model);
    return next.length ? next : models;
}

export function pinModel(model: string): string[] {
    return [model];
}

export function effectiveContestants(count: number | null, whole: boolean, poolSize: number, min = 1): number {
    return whole || count === null ? poolSize : Math.min(poolSize, Math.max(min, count));
}

export function stepContestants(current: number, delta: number, poolSize: number, min = 1): number {
    return effectiveContestants(current + delta, false, poolSize, min);
}

/** The count a cut line dragged to `pointerY` stands for: the rows whose midpoint is above it. */
export function cutCountFromPointer(rowMidpoints: number[], pointerY: number, min = 1): number {
    return effectiveContestants(rowMidpoints.filter((middle) => middle < pointerY).length, false, rowMidpoints.length, min);
}

/**
 * One stage of one flow, as every card is built from it. UI Build's built-in
 * stages are stages like any other: Design is an arena, Build & Test a split
 * with a pool per lane, Verify a check, Review a stage you answer.
 */
interface CardStage {
    flowId: string;
    id: string;
    title: string;
    kind: FlowCanvasStage["kind"] | "input";
    description: string;
    takes: string;
    handsOn: string;
    pools: ReadonlyArray<{ key: string; label?: string; route?: string }>;
    /** An arena's contestants; null when it runs its whole pool. */
    contestants?: number | null;
    /** The smallest arena it may be, and whether it may run its whole pool. */
    arena?: { min: number; whole: boolean };
}

const FOOTER = "Routing ranks the pool each run and skips disabled or spent models. Changes apply to the next run.";

const KINDS: Record<CardStage["kind"], StageCardKind> = {
    arena: "Arena", agent: "Agent", split: "Split", check: "Check", user: "You answer", input: "You answer", builtin: "Agent",
};

/** The canvas route whose learned weights rank each built-in pool; Verify has none. */
const BUILTIN_ROUTES: Record<string, string> = { design: "design", spec: "spec", "build:build": "build", "build:test": "test" };

/** The built-in stage each canvas column of UI Build stands for. */
const BUILTIN_OF_COLUMN: Partial<Record<StageKey, string>> = { design: "design", spec: "spec", parallel: "build", verify: "verify", review: "review" };

/** The stage behind canvas column `columnId`, of whichever flow the canvas shows. */
function cardStage(view: ViewState, columnId: string): CardStage | null {
    if (columnId.startsWith("custom-flow:")) {
        const graph = view.flowGraph ?? view.mainFlowGraph;
        const stage = graph?.stages.find(({ id }) => id === columnId);
        // Stages added to UI Build belong to it, whichever flow is selected for the next idea.
        const flowId = view.flowGraph ? view.flowId ?? view.selectedFlowId : MAIN_FLOW_ID;
        if (!stage || !flowId) return null;
        const id = columnId.slice("custom-flow:".length);
        const keys: Array<{ key: string; label?: string }> = stage.kind === "user" ? []
            : stage.kind === "split" && stage.lanes?.length
                ? stage.lanes.map((lane) => ({ key: `${id}:${lane.id}`, label: `${lane.title} models` }))
                : [{ key: id }];
        const pools = keys.map((pool) => ({ ...pool, route: `custom-flow:${pool.key}` }));
        const at = graph!.stages.indexOf(stage);
        return {
            flowId, id, title: stage.title, kind: stage.kind,
            description: stage.detail ?? (stage.kind === "user" ? "This stage stops to ask you a question." : "A model does this stage."),
            takes: graph!.stages[at - 1]?.title ?? "previous stage",
            handsOn: graph!.stages[at + 1]?.title ?? "next stage",
            pools,
            ...(stage.kind === "arena" ? { contestants: stage.contestants ?? 2, arena: { min: 2, whole: false } } : {}),
        };
    }
    const column = MAIN_FLOW_STAGES.find(({ key }) => key === columnId);
    if (!column) return null;
    const builtin = BUILTIN_STAGES.find(({ id }) => id === BUILTIN_OF_COLUMN[column.key]);
    if (!builtin) return { flowId: MAIN_FLOW_ID, id: column.key, title: column.title, kind: "input", description: STAGE_DESCRIPTIONS[column.key], ...STAGE_HANDOFFS[column.key], pools: [] };
    return {
        flowId: MAIN_FLOW_ID, id: builtin.id, title: column.title, kind: builtin.kind,
        description: STAGE_DESCRIPTIONS[column.key], ...STAGE_HANDOFFS[column.key],
        pools: builtin.pools.map((pool) => {
            const route = BUILTIN_ROUTES[pool.key];
            return route ? { ...pool, route } : pool;
        }),
        ...(builtin.kind === "arena" ? { contestants: view.designModelLimit ?? null, arena: { min: 1, whole: true } } : {}),
    };
}

const opusClass = (models: string[]) => models.some((key) => MODELS.some((model) => model.key === key && model.opusClass));

const DEFAULT_LABELS: Partial<Record<StageCardKind, string>> = { Arena: "Contestants", Check: "Verifier" };

/** The card for the stage behind canvas column `columnId`, or null when the canvas has no such stage. */
export function stageCard(view: ViewState, columnId: string): StageCardModel | null {
    const stage = cardStage(view, columnId);
    if (!stage) return null;
    const kind = KINDS[stage.kind];
    const flowPools = view.flows.find(({ id }) => id === stage.flowId)?.stageModelPools ?? {};
    const pools = stage.pools.map(({ key, label, route }): StageCardPool => {
        const models = flowPools[key] ?? [];
        const winRate = (model: string) => Math.round(((route ? view.routeWeights?.[route]?.[model] : undefined) ?? NEUTRAL_WEIGHT) * 100);
        const ranked = <T extends { winRate: number }>(items: T[]) => items.sort((a, b) => b.winRate - a.winRate);
        return {
            label: label ?? DEFAULT_LABELS[kind] ?? "Candidates",
            models,
            rows: ranked(models.map((model) => {
                const provider = view.models.find((choice) => choice.key === model)?.provider;
                return { model, provider: provider ? PROVIDER_LABELS[provider] : "", winRate: winRate(model) };
            })),
            add: ranked(view.models.filter(({ key: model }) => !models.includes(model)).map(({ key: model }) => ({ model, winRate: winRate(model) }))),
            set: (next) => ({ type: "setStageModels", flowId: stage.flowId, stageId: key, models: next }),
            // Verify never downgrades: its pool needs an Opus-class model.
            ...(stage.flowId === MAIN_FLOW_ID && key === "verify" ? { allows: opusClass } : {}),
        };
    });
    let arena: StageCardArena | undefined;
    if (stage.arena) {
        const { min, whole: mayBeWhole } = stage.arena;
        const cap = mayBeWhole ? undefined : FLOW_LIMITS.contestants;
        const most = cap ?? view.models.length;
        const stored = stage.contestants ?? null;
        const poolSize = pools[0]?.models.length ?? 0;
        arena = {
            count: effectiveContestants(stored, stored === null, Math.min(poolSize, most), min),
            whole: stored === null,
            min,
            ...(cap === undefined ? {} : { cap }),
            set: (size) => ({
                type: "setArenaSize", flowId: stage.flowId, stageId: stage.id,
                size: size === null && mayBeWhole ? null : Math.min(most, Math.max(min, size ?? most)),
            }),
        };
    }
    return {
        title: stage.title, kind, description: stage.description, takes: stage.takes, handsOn: stage.handsOn,
        ...(arena ? { arena } : {}),
        pools,
        ...(pools.length ? { footer: FOOTER } : {}),
    };
}

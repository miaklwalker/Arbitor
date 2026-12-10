import { and, eq, gte, isNotNull } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { stageRuns } from "../db/schema.ts";

/**
 * A small nudge away from models that are much slower than the others at a stage.
 * It only ever trims a model's preference score by a few percent, so a model whose
 * results you prefer keeps winning; it just has to be clearly better to be worth the wait.
 */
export const SPEED = {
    /** Only models slower than this multiple of the stage's typical time are nudged. */
    slowerThan: 1.5,
    /** The penalty grows with log(slowness): about 4% at 3x slower, 8% at 6x. */
    scale: 0.06,
    /** And never more than this. */
    maxPenalty: 0.1,
    /** Runs a model needs at a stage before its speed counts. */
    minRuns: 3,
    /** Only recent runs, so a model that got faster recovers. */
    windowMs: 30 * 24 * 60 * 60 * 1000,
} as const;

/** The fraction (0 to 0.1) to trim from a model's score, given its typical time and the stage's. */
export function speedPenalty(modelMs: number, stageMs: number): number {
    if (!(modelMs > 0) || !(stageMs > 0)) return 0;
    const ratio = modelMs / stageMs / SPEED.slowerThan;
    if (ratio <= 1) return 0;
    return Math.min(SPEED.maxPenalty, SPEED.scale * Math.log(ratio));
}

export function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Penalties for each model at a stage, from how long its recent runs actually worked
 * (time waiting on you excluded). The stage's typical time is the median of each model's
 * median, so one slow model can't drag the bar up for itself. Needs two models with data.
 */
export function stageSpeedPenalties(db: Db, stage: string, now: number): Map<string, number> {
    const rows = db
        .select({ modelKey: stageRuns.modelKey, activeMs: stageRuns.activeMs })
        .from(stageRuns)
        .where(and(eq(stageRuns.stage, stage), eq(stageRuns.status, "done"), isNotNull(stageRuns.activeMs), gte(stageRuns.finishedAt, new Date(now - SPEED.windowMs))))
        .all();
    const byModel = new Map<string, number[]>();
    for (const row of rows) {
        if (!row.activeMs || row.activeMs <= 0) continue;
        byModel.set(row.modelKey, [...(byModel.get(row.modelKey) ?? []), row.activeMs]);
    }
    const medians = new Map([...byModel].filter(([, times]) => times.length >= SPEED.minRuns).map(([model, times]) => [model, median(times)]));
    const penalties = new Map<string, number>();
    if (medians.size < 2) return penalties;
    const stageMs = median([...medians.values()]);
    for (const [model, ms] of medians) {
        const penalty = speedPenalty(ms, stageMs);
        if (penalty > 0) penalties.set(model, penalty);
    }
    return penalties;
}

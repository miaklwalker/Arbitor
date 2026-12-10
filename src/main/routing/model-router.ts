import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { banditArms, routingObservations } from "../db/schema.ts";
import type { ModelRouter, RoutingContext, RoutingObservation } from "../orchestrator/learning.ts";
import { stageSpeedPenalties } from "./speed.ts";

const GLOBAL_SCOPE = "global";
const STAGE_WORK_TYPE = "";
const DEFAULT_HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;
const EPOCH_MS_THRESHOLD = 1_000_000_000_000;

/** Optimistic prior Beta(2, 1) (mean 2/3) gives unseen models a fair trial (PLAN §7.1). */
const ALPHA_PRIOR = 2;
const BETA_PRIOR = 1;

/** Cap global carryover so project-specific evidence can override multi-project history. */
const GLOBAL_EVIDENCE_CAP = 8;
const PROJECT_EVIDENCE_WEIGHT = 2;
const MAX_GAMMA_REJECTIONS = 64;

export interface ModelRouterOptions {
    /** Random generator in [0, 1); defaults to `Math.random`. */
    random?: () => number;
    /** Deterministic PRNG seed (ignored when `random` is supplied). */
    seed?: number;
    /** Clock provider in milliseconds for decay calculations. */
    now?: () => number;
    /** Exponential decay half-life in milliseconds (default: 30 days). */
    halfLifeMs?: number;
    /** Nudge away from models much slower than the rest of a stage (default: on). */
    speedPenalty?: boolean;
}

export function createModelRouter(db: Db, options: ModelRouterOptions = {}): ModelRouter {
    const halfLifeMs = options.halfLifeMs ?? DEFAULT_HALF_LIFE_MS;
    if (!Number.isFinite(halfLifeMs) || halfLifeMs <= 0) {
        throw new Error(`Invalid halfLifeMs: ${halfLifeMs}`);
    }

    const random = options.random ?? (options.seed !== undefined ? mulberry32(options.seed) : Math.random);

    /** Each arm's Beta posterior: the prior plus capped global and weighted project evidence. */
    function posteriors(context: RoutingContext, unique: readonly string[]): Array<{ arm: string; alpha: number; beta: number }> {
        const tags = normalizeWorkTypes(context.workTypes);
        const queryWorkTypes = tags.length > 0 ? tags : [STAGE_WORK_TYPE];
        const pScope = projectScope(context.projectId);

        const rows = db
            .select()
            .from(banditArms)
            .where(
                and(
                    eq(banditArms.stage, context.stage),
                    inArray(banditArms.scope, [GLOBAL_SCOPE, pScope]),
                    inArray(banditArms.workType, queryWorkTypes),
                    inArray(banditArms.arm, unique),
                ),
            )
            .all();

        const refTime = referenceTime(rows, options.now);
        const byKey = new Map<string, { alpha: number; beta: number }>();

        for (const row of rows) {
            const factor = decayFactor(Math.max(0, refTime - row.lastUpdated), halfLifeMs);
            byKey.set(armMapKey(row.scope, row.workType, row.arm), {
                alpha: row.alpha * factor,
                beta: row.beta * factor,
            });
        }

        return unique.map((arm) => {
            let gAlpha = 0;
            let gBeta = 0;
            let pAlpha = 0;
            let pBeta = 0;

            for (const wt of queryWorkTypes) {
                const g = byKey.get(armMapKey(GLOBAL_SCOPE, wt, arm));
                if (g) {
                    gAlpha += g.alpha;
                    gBeta += g.beta;
                }
                const p = byKey.get(armMapKey(pScope, wt, arm));
                if (p) {
                    pAlpha += p.alpha;
                    pBeta += p.beta;
                }
            }

            // Average across multiple requested work types so multi-tag tasks don't inflate precision.
            gAlpha /= queryWorkTypes.length;
            gBeta /= queryWorkTypes.length;
            pAlpha /= queryWorkTypes.length;
            pBeta /= queryWorkTypes.length;

            const cappedGlobal = capEvidence(gAlpha, gBeta, GLOBAL_EVIDENCE_CAP);
            const alpha = ALPHA_PRIOR + cappedGlobal.alpha + PROJECT_EVIDENCE_WEIGHT * pAlpha;
            const beta = BETA_PRIOR + cappedGlobal.beta + PROJECT_EVIDENCE_WEIGHT * pBeta;
            return { arm, alpha, beta };
        });
    }

    /** Multiplier on each arm's score: 1, or a little less for a model much slower than the others. */
    function speedFactors(context: RoutingContext): (arm: string) => number {
        if (options.speedPenalty === false) return () => 1;
        const penalties = stageSpeedPenalties(db, context.stage, options.now?.() ?? Date.now());
        return (arm) => 1 - (penalties.get(arm) ?? 0);
    }

    return {
        rank(context: RoutingContext, candidates: readonly string[]): string[] {
            const unique = dedupe(candidates);
            if (unique.length <= 1) return unique;
            const speed = speedFactors(context);
            const scored = posteriors(context, unique).map(({ arm, alpha, beta }, index) => ({ arm, index, score: sampleBeta(alpha, beta, random) * speed(arm) }));
            scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
            return scored.map((entry) => entry.arm);
        },

        weights(context: RoutingContext, candidates: readonly string[]): Record<string, number> {
            const out: Record<string, number> = {};
            const speed = speedFactors(context);
            for (const { arm, alpha, beta } of posteriors(context, dedupe(candidates))) out[arm] = (alpha / (alpha + beta)) * speed(arm);
            return out;
        },

        record(observations: readonly RoutingObservation[]): void {
            if (observations.length === 0) return;

            db.transaction((tx) => {
                for (const obs of observations) {
                    validateObservation(obs);
                    const tags = normalizeWorkTypes(obs.workTypes);

                    const inserted = tx
                        .insert(routingObservations)
                        .values({
                            id: obs.id,
                            projectId: obs.projectId,
                            stage: obs.stage,
                            workTypes: tags,
                            modelKey: obs.modelKey,
                            outcome: obs.outcome,
                            at: obs.at,
                        })
                        .onConflictDoNothing({ target: routingObservations.id })
                        .run();

                    if (inserted.changes === 0) continue;

                    const scopes = [GLOBAL_SCOPE, projectScope(obs.projectId)];
                    const workTypeKeys = [STAGE_WORK_TYPE, ...tags];
                    const isWin = obs.outcome === "win";

                    for (const scope of scopes) {
                        for (const workType of workTypeKeys) {
                            const existing = tx
                                .select()
                                .from(banditArms)
                                .where(
                                    and(
                                        eq(banditArms.scope, scope),
                                        eq(banditArms.workType, workType),
                                        eq(banditArms.stage, obs.stage),
                                        eq(banditArms.arm, obs.modelKey),
                                    ),
                                )
                                .get();

                            if (!existing) {
                                tx.insert(banditArms)
                                    .values({
                                        scope,
                                        workType,
                                        stage: obs.stage,
                                        arm: obs.modelKey,
                                        alpha: isWin ? 1 : 0,
                                        beta: isWin ? 0 : 1,
                                        lastUpdated: obs.at,
                                    })
                                    .run();
                                continue;
                            }

                            let nextAlpha: number;
                            let nextBeta: number;
                            let nextLastUpdated: number;

                            if (obs.at >= existing.lastUpdated) {
                                const factor = decayFactor(obs.at - existing.lastUpdated, halfLifeMs);
                                nextAlpha = existing.alpha * factor + (isWin ? 1 : 0);
                                nextBeta = existing.beta * factor + (isWin ? 0 : 1);
                                nextLastUpdated = obs.at;
                            } else {
                                // Out-of-order replay: discount the older event relative to existing state.
                                const obsWeight = decayFactor(existing.lastUpdated - obs.at, halfLifeMs);
                                nextAlpha = existing.alpha + (isWin ? obsWeight : 0);
                                nextBeta = existing.beta + (isWin ? 0 : obsWeight);
                                nextLastUpdated = existing.lastUpdated;
                            }

                            tx.update(banditArms)
                                .set({
                                    alpha: nextAlpha,
                                    beta: nextBeta,
                                    lastUpdated: nextLastUpdated,
                                })
                                .where(
                                    and(
                                        eq(banditArms.scope, scope),
                                        eq(banditArms.workType, workType),
                                        eq(banditArms.stage, obs.stage),
                                        eq(banditArms.arm, obs.modelKey),
                                    ),
                                )
                                .run();
                        }
                    }
                }
            });
        },
    };
}

function validateObservation(obs: RoutingObservation): void {
    if (!obs.id) throw new Error("RoutingObservation.id must be non-empty.");
    if (!obs.projectId) throw new Error("RoutingObservation.projectId must be non-empty.");
    if (!obs.modelKey) throw new Error("RoutingObservation.modelKey must be non-empty.");
    if (obs.outcome !== "win" && obs.outcome !== "loss") {
        throw new Error(`Invalid RoutingObservation.outcome: ${String(obs.outcome)}`);
    }
    if (!Number.isFinite(obs.at)) throw new Error(`Invalid RoutingObservation.at: ${obs.at}`);
}

function projectScope(projectId: string): string {
    return `project:${projectId}`;
}

function armMapKey(scope: string, workType: string, arm: string): string {
    return `${scope}\0${workType}\0${arm}`;
}

function dedupe(items: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of items) {
        if (seen.has(item)) continue;
        seen.add(item);
        out.push(item);
    }
    return out;
}

function normalizeWorkTypes(workTypes: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of workTypes) {
        const tag = raw.trim();
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);
        out.push(tag);
    }
    return out;
}

function referenceTime(rows: readonly { lastUpdated: number }[], now?: () => number): number {
    if (now) return now();
    let maxLastUpdated = 0;
    for (const row of rows) {
        if (row.lastUpdated > maxLastUpdated) maxLastUpdated = row.lastUpdated;
    }
    // Use wall clock for real Unix-epoch timestamps, and relative max for synthetic test timestamps.
    return maxLastUpdated >= EPOCH_MS_THRESHOLD ? Math.max(Date.now(), maxLastUpdated) : maxLastUpdated;
}

function decayFactor(elapsedMs: number, halfLifeMs: number): number {
    if (elapsedMs <= 0) return 1;
    return Math.pow(2, -elapsedMs / halfLifeMs);
}

function capEvidence(alpha: number, beta: number, cap: number): { alpha: number; beta: number } {
    const total = alpha + beta;
    if (total <= cap || total <= 0) return { alpha, beta };
    const scale = cap / total;
    return { alpha: alpha * scale, beta: beta * scale };
}

function sampleBeta(alpha: number, beta: number, random: () => number): number {
    const x = sampleGamma(alpha, random);
    const y = sampleGamma(beta, random);
    const sum = x + y;
    return sum > 0 ? x / sum : alpha / (alpha + beta);
}

function sampleGamma(shape: number, random: () => number): number {
    if (shape <= 0 || !Number.isFinite(shape)) return 0;
    if (shape < 1) {
        const u = safeUnit(random);
        return sampleGamma(shape + 1, random) * Math.pow(u, 1 / shape);
    }

    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);

    for (let i = 0; i < MAX_GAMMA_REJECTIONS; i++) {
        const z = sampleNormal(random);
        const x = 1 + c * z;
        if (x <= 0) continue;
        const v = x * x * x;
        const u = safeUnit(random);
        if (u < 1 - 0.0331 * z * z * z * z) return d * v;
        if (Math.log(u) < 0.5 * z * z + d * (1 - v + Math.log(v))) return d * v;
    }

    return shape;
}

function sampleNormal(random: () => number): number {
    const u1 = safeUnit(random);
    const u2 = random();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function safeUnit(random: () => number): number {
    const u = random();
    if (!Number.isFinite(u) || u <= Number.MIN_VALUE) return Number.MIN_VALUE;
    if (u >= 1) return 1 - Number.EPSILON;
    return u;
}

function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

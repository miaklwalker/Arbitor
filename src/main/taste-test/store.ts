import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gte } from "drizzle-orm";
import type { TasteTestScores, TasteTestSite, TasteTestVerdict } from "#shared/contract.ts";
import type { TasteTestHistoryEntry } from "#shared/history.ts";
import type { Db } from "../db/client.ts";
import { features, tasteTestDecisions, tasteTests } from "../db/schema.ts";

export type TasteTestRow = typeof tasteTests.$inferSelect;
export type TasteTestDecisionRow = typeof tasteTestDecisions.$inferSelect;
export type TasteTestStatus = TasteTestRow["status"];

export interface RecordedDecision {
    site: TasteTestSite;
    request: unknown;
    answer: unknown;
    cited: string[];
    confidence: number;
    uncovered: boolean;
    scored: boolean;
}

export function createTasteTestStore(db: Db) {
    return {
        /** The test a feature runs; created once per feature. */
        start(featureId: string, projectId: string): TasteTestRow {
            const existing = this.byFeature(featureId);
            if (existing) return existing;
            const row = { id: randomUUID(), featureId, projectId, status: "running" as const, createdAt: new Date() };
            db.insert(tasteTests).values(row).run();
            return this.byFeature(featureId)!;
        },

        byFeature(featureId: string): TasteTestRow | undefined {
            return db.select().from(tasteTests).where(eq(tasteTests.featureId, featureId)).get();
        },

        /** The answer already given for this decision, so a resumed run replays it. */
        find(testId: string, requestKey: string): TasteTestDecisionRow | undefined {
            return db.select().from(tasteTestDecisions)
                .where(and(eq(tasteTestDecisions.testId, testId), eq(tasteTestDecisions.requestKey, requestKey))).get();
        },

        record(testId: string, requestKey: string, decision: RecordedDecision): TasteTestDecisionRow {
            db.insert(tasteTestDecisions).values({ id: randomUUID(), testId, requestKey, ...decision })
                .onConflictDoNothing().run();
            return this.find(testId, requestKey)!;
        },

        /** How many decisions the proxy has made so far. */
        count(testId: string): number {
            return db.select({ total: count() }).from(tasteTestDecisions).where(eq(tasteTestDecisions.testId, testId)).get()?.total ?? 0;
        },

        list(testId: string): TasteTestDecisionRow[] {
            return db.select().from(tasteTestDecisions).where(eq(tasteTestDecisions.testId, testId))
                .orderBy(asc(tasteTestDecisions.createdAt)).all();
        },

        grade(testId: string, decisionId: string, verdict: TasteTestVerdict, myAnswer: string | null, note: string | null): boolean {
            const result = db.update(tasteTestDecisions).set({ verdict, myAnswer, note })
                .where(and(eq(tasteTestDecisions.testId, testId), eq(tasteTestDecisions.id, decisionId), eq(tasteTestDecisions.scored, true))).run();
            return result.changes > 0;
        },

        rate(testId: string, overall: number): void {
            db.update(tasteTests).set({ overall }).where(eq(tasteTests.id, testId)).run();
        },

        setStatus(testId: string, status: TasteTestStatus): void {
            db.update(tasteTests).set({ status }).where(eq(tasteTests.id, testId)).run();
        },

        finish(testId: string, status: Extract<TasteTestStatus, "kept" | "discarded">, scores: TasteTestScores, at = new Date()): void {
            db.update(tasteTests).set({
                status, agreement: scores.agreement, coverage: scores.coverage, calibration: scores.calibration, finishedAt: at,
            }).where(eq(tasteTests.id, testId)).run();
        },

        /** Finished tests, newest first. */
        history(since: Date): TasteTestHistoryEntry[] {
            return db.select({ test: tasteTests, idea: features.idea }).from(tasteTests)
                .innerJoin(features, eq(tasteTests.featureId, features.id))
                .where(gte(tasteTests.createdAt, since))
                .orderBy(desc(tasteTests.createdAt)).all()
                .filter(({ test }) => test.status === "kept" || test.status === "discarded")
                .map(({ test, idea }) => ({
                    featureId: test.featureId, projectId: test.projectId,
                    label: idea.trim().split(/\r?\n/, 1)[0]!.slice(0, 80),
                    at: (test.finishedAt ?? test.createdAt).getTime(), status: test.status,
                    overall: test.overall, agreement: test.agreement, coverage: test.coverage, calibration: test.calibration,
                }));
        },
    };
}

export type TasteTestStore = ReturnType<typeof createTasteTestStore>;

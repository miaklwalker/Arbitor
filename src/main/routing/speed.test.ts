import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { createModelRouter } from "./model-router.ts";
import { SPEED, speedPenalty, stageSpeedPenalties } from "./speed.ts";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../../drizzle");
const NOW = Date.UTC(2026, 11, 9);

function seeded(times: Record<string, number[]>, extra: (db: Db) => void = () => {}): Db {
    const db = openDb(":memory:", MIGRATIONS);
    db.insert(t.projects).values({ id: "p", path: "/r", name: "r", baseBranch: "main", overrides: null }).run();
    db.insert(t.features).values({ id: "f", projectId: "p", idea: "x", status: "merged", stage: "review", checkpoint: {} }).run();
    let n = 0;
    for (const [model, list] of Object.entries(times)) {
        for (const activeMs of list) {
            db.insert(t.stageRuns).values({ id: `r${n++}`, featureId: "f", stage: "design", role: `design:${model}`, modelKey: model, threadId: "t", status: "done", activeMs, startedAt: new Date(NOW - 60_000), finishedAt: new Date(NOW - 60_000) }).run();
        }
    }
    extra(db);
    return db;
}

describe("how much a slow model is penalised", () => {
    it("leaves models up to 1.5x the stage's typical time alone", () => {
        expect(speedPenalty(100, 100)).toBe(0);
        expect(speedPenalty(150, 100)).toBe(0);
    });

    it("grows gently with slowness and never passes 10%", () => {
        const at3x = speedPenalty(300, 100);
        const at6x = speedPenalty(600, 100);
        expect(at3x).toBeCloseTo(0.042, 3);
        expect(at6x).toBeGreaterThan(at3x);
        expect(at6x).toBeCloseTo(0.083, 3);
        expect(speedPenalty(100_000, 100)).toBe(SPEED.maxPenalty);
    });
});

describe("a stage's speed penalties from recorded runs", () => {
    it("penalises only the model much slower than the others", () => {
        const db = seeded({ Fast: [60_000, 70_000, 80_000], Medium: [90_000, 100_000, 110_000], Slow: [400_000, 420_000, 380_000] });
        const penalties = stageSpeedPenalties(db, "design", NOW);
        expect([...penalties.keys()]).toEqual(["Slow"]);
        expect(penalties.get("Slow")).toBeCloseTo(speedPenalty(400_000, 100_000), 6);
    });

    it("waits for three runs per model and two models to compare", () => {
        expect(stageSpeedPenalties(seeded({ Fast: [60_000, 60_000, 60_000], Slow: [600_000, 600_000] }), "design", NOW).size).toBe(0);
        expect(stageSpeedPenalties(seeded({ Slow: [600_000, 600_000, 600_000] }), "design", NOW).size).toBe(0);
    });

    it("ignores runs from before timing was recorded, and old runs", () => {
        const db = seeded({ Fast: [60_000, 60_000, 60_000] }, (db) => {
            for (let i = 0; i < 3; i++) {
                db.insert(t.stageRuns).values({ id: `old${i}`, featureId: "f", stage: "design", role: "design:Slow", modelKey: "Slow", threadId: "t", status: "done", activeMs: 900_000, finishedAt: new Date(NOW - SPEED.windowMs - 1) }).run();
                db.insert(t.stageRuns).values({ id: `untimed${i}`, featureId: "f", stage: "design", role: "design:Slow", modelKey: "Slow", threadId: "t", status: "done", finishedAt: new Date(NOW) }).run();
            }
        });
        expect(stageSpeedPenalties(db, "design", NOW).size).toBe(0);
    });
});

describe("routing with the speed penalty", () => {
    const context = { projectId: "p", workTypes: [], stage: "design" as const };
    const times = { Fast: [60_000, 60_000, 60_000], Medium: [80_000, 80_000, 80_000], Slow: [600_000, 600_000, 600_000] };

    it("trims a slow model's weight slightly", () => {
        const weights = createModelRouter(seeded(times), { now: () => NOW }).weights!(context, ["Fast", "Slow"]);
        expect(weights.Fast).toBeCloseTo(2 / 3, 6);
        expect(weights.Slow).toBeCloseTo((2 / 3) * (1 - speedPenalty(600_000, 80_000)), 6);
        expect(weights.Slow! / weights.Fast!).toBeGreaterThanOrEqual(1 - SPEED.maxPenalty);
    });

    it("still routes to a slow model you clearly prefer", () => {
        const db = seeded(times);
        const router = createModelRouter(db, { now: () => NOW, seed: 7 });
        router.record(Array.from({ length: 6 }, (_, i) => ({ id: `w${i}`, projectId: "p", stage: "design" as const, workTypes: [], modelKey: "Slow", outcome: "win" as const, at: NOW - i })));
        const weights = router.weights!(context, ["Fast", "Slow"]);
        expect(weights.Slow).toBeGreaterThan(weights.Fast!);
        const firsts = Array.from({ length: 400 }, () => router.rank(context, ["Fast", "Slow"])[0]);
        expect(firsts.filter((k) => k === "Slow").length).toBeGreaterThan(300);
    });

    it("can be turned off", () => {
        const weights = createModelRouter(seeded(times), { now: () => NOW, speedPenalty: false }).weights!(context, ["Fast", "Slow"]);
        expect(weights.Slow).toBeCloseTo(weights.Fast!, 6);
    });
});

describe("time waiting on you", () => {
    it("is counted per run label, so a slow approval isn't blamed on the model", async () => {
        const broker = new PermissionBroker(() => {}, () => {});
        const asked = broker.request({ featureId: "f", agent: "Slow · build", key: "k", title: "Run: npm test" });
        await new Promise((r) => setTimeout(r, 30));
        broker.answer(broker.current()!.id, true);
        await asked;
        expect(broker.waitedMs("Slow · build")).toBeGreaterThanOrEqual(25);
        expect(broker.waitedMs("Fast · build")).toBe(0);
    });
});

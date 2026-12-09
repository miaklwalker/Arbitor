import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import type { RoutingObservation } from "../orchestrator/learning.ts";
import { createModelRouter } from "./model-router.ts";

const MIGRATIONS_DIR = path.resolve("drizzle");
const DAY_MS = 24 * 60 * 60 * 1000;
const tempDirs: string[] = [];

function memoryDb(): Db {
    return openDb(":memory:", MIGRATIONS_DIR);
}

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function winCounts(
    rankFn: () => string[],
    trials = 200,
): Record<string, number> {
    const counts: Record<string, number> = {};
    for (let i = 0; i < trials; i++) {
        const winner = rankFn()[0]!;
        counts[winner] = (counts[winner] ?? 0) + 1;
    }
    return counts;
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await rm(dir, { recursive: true, force: true });
    }
});

describe("createModelRouter", () => {
    it("is deterministic with a seed or injected random source", () => {
        const db = memoryDb();
        const seededA = createModelRouter(db, { seed: 42 });
        const seededB = createModelRouter(db, { seed: 42 });
        const obs: RoutingObservation[] = [
            { id: "o1", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Sonnet", outcome: "win", at: 1000 },
            { id: "o2", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "loss", at: 1001 },
        ];
        seededA.record(obs);

        const ctx = { projectId: "p1", stage: "build" as const, workTypes: ["ui"] };
        const candidates = ["Sonnet", "Hydrogen", "GPT-6.2 Sol"];
        const seqA = Array.from({ length: 20 }, () => seededA.rank(ctx, candidates));
        const seqB = Array.from({ length: 20 }, () => seededB.rank(ctx, candidates));
        expect(seqA).toEqual(seqB);

        // Injected pathological random values must still terminate and preserve candidate invariants.
        for (const constant of [0, 0.01, 0.5, 0.999999]) {
            const router = createModelRouter(db, { random: () => constant });
            const ranked = router.rank(ctx, candidates);
            expect(ranked).toHaveLength(3);
            expect(new Set(ranked)).toEqual(new Set(candidates));
        }
    });

    it("ranks only the supplied candidates, deduplicates them, and handles empty or singleton lists", () => {
        const db = memoryDb();
        const router = createModelRouter(db, { seed: 7 });
        router.record([
            { id: "win-opus", projectId: "p1", stage: "design", workTypes: ["ui"], modelKey: "Opus", outcome: "win", at: 1000 },
        ]);

        const ctx = { projectId: "p1", stage: "design" as const, workTypes: ["ui"] };
        expect(router.rank(ctx, [])).toEqual([]);
        expect(router.rank(ctx, ["Hydrogen"])).toEqual(["Hydrogen"]);

        const ranked = router.rank(ctx, ["Sonnet", "Hydrogen", "Sonnet"]);
        expect(ranked).toHaveLength(2);
        expect(new Set(ranked)).toEqual(new Set(["Sonnet", "Hydrogen"]));
        expect(ranked).not.toContain("Opus");
    });

    it("learns from positive and negative evidence and gives unseen models an optimistic prior", () => {
        const db = memoryDb();
        const router = createModelRouter(db, { seed: 123 });
        const obs: RoutingObservation[] = [];

        for (let i = 0; i < 12; i++) {
            obs.push({
                id: `sonnet-win-${i}`,
                projectId: "p1",
                stage: "build",
                workTypes: ["backend"],
                modelKey: "Sonnet",
                outcome: "win",
                at: 1000 + i,
            });
            obs.push({
                id: `hydrogen-loss-${i}`,
                projectId: "p1",
                stage: "build",
                workTypes: ["backend"],
                modelKey: "Hydrogen",
                outcome: "loss",
                at: 1000 + i,
            });
        }
        router.record(obs);

        const ctx = { projectId: "p1", stage: "build" as const, workTypes: ["backend"] };
        const counts = winCounts(() => router.rank(ctx, ["Hydrogen", "Sonnet"]));
        expect(counts["Sonnet"] ?? 0).toBeGreaterThan(185);

        // An unseen model starts with an optimistic Beta(2, 1) prior and beats a struggling arm.
        const versusNew = winCounts(() => router.rank(ctx, ["Hydrogen", "GPT-6.2 Sol"]));
        expect(versusNew["GPT-6.2 Sol"] ?? 0).toBeGreaterThan(185);
    });

    it("decays old evidence over time so newer challengers can overtake stale leaders", () => {
        const db = memoryDb();
        let nowMs = 1_700_000_000_000;
        const router = createModelRouter(db, {
            seed: 99,
            now: () => nowMs,
            halfLifeMs: 10 * DAY_MS,
        });

        const t0 = nowMs;
        const obs: RoutingObservation[] = [];
        for (let i = 0; i < 10; i++) {
            obs.push({
                id: `old-win-${i}`,
                projectId: "p1",
                stage: "build",
                workTypes: ["ui"],
                modelKey: "Sonnet",
                outcome: "win",
                at: t0 + i,
            });
            obs.push({
                id: `old-loss-${i}`,
                projectId: "p1",
                stage: "build",
                workTypes: ["ui"],
                modelKey: "Hydrogen",
                outcome: "loss",
                at: t0 + i,
            });
        }
        router.record(obs);

        const ctx = { projectId: "p1", stage: "build" as const, workTypes: ["ui"] };
        const freshCounts = winCounts(() => router.rank(ctx, ["Sonnet", "Hydrogen"]), 200);
        expect(freshCounts["Sonnet"] ?? 0).toBeGreaterThan(185);

        // Advance 200 days (20 half-lives): stale evidence decays away and both arms return near prior.
        nowMs = t0 + 200 * DAY_MS;
        const decayedCounts = winCounts(() => router.rank(ctx, ["Sonnet", "Hydrogen"]), 200);
        expect(decayedCounts["Hydrogen"] ?? 0).toBeGreaterThan(60);

        // New wins for Hydrogen at the current time should now decisively prefer Hydrogen.
        router.record([
            { id: "new-h-1", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "win", at: nowMs },
            { id: "new-h-2", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "win", at: nowMs + 1 },
            { id: "new-h-3", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "win", at: nowMs + 2 },
            { id: "new-h-4", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "win", at: nowMs + 3 },
            { id: "new-s-1", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Sonnet", outcome: "loss", at: nowMs + 4 },
            { id: "new-s-2", projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Sonnet", outcome: "loss", at: nowMs + 5 },
        ]);
        const afterNew = winCounts(() => router.rank(ctx, ["Sonnet", "Hydrogen"]), 200);
        expect(afterNew["Hydrogen"] ?? 0).toBeGreaterThan(180);
    });

    it("transfers global evidence to new projects while letting project-specific evidence override global history", () => {
        const db = memoryDb();
        const router = createModelRouter(db, { seed: 2026 });

        const globalObs: RoutingObservation[] = [];
        for (let i = 0; i < 20; i++) {
            globalObs.push({
                id: `global-s-win-${i}`,
                projectId: "proj-alpha",
                stage: "build",
                workTypes: ["backend"],
                modelKey: "Sonnet",
                outcome: "win",
                at: 10_000 + i,
            });
            globalObs.push({
                id: `global-h-loss-${i}`,
                projectId: "proj-alpha",
                stage: "build",
                workTypes: ["backend"],
                modelKey: "Hydrogen",
                outcome: "loss",
                at: 10_000 + i,
            });
        }
        router.record(globalObs);

        // Unseen project inherits global evidence.
        const betaCtx = { projectId: "proj-beta", stage: "build" as const, workTypes: ["backend"] };
        const inherited = winCounts(() => router.rank(betaCtx, ["Hydrogen", "Sonnet"]), 200);
        expect(inherited["Sonnet"] ?? 0).toBeGreaterThan(175);

        // Project-specific wins for Hydrogen and losses for Sonnet override proj-alpha's global lead.
        const betaObs: RoutingObservation[] = [];
        for (let i = 0; i < 10; i++) {
            betaObs.push({
                id: `beta-h-win-${i}`,
                projectId: "proj-beta",
                stage: "build",
                workTypes: ["backend"],
                modelKey: "Hydrogen",
                outcome: "win",
                at: 20_000 + i,
            });
            betaObs.push({
                id: `beta-s-loss-${i}`,
                projectId: "proj-beta",
                stage: "build",
                workTypes: ["backend"],
                modelKey: "Sonnet",
                outcome: "loss",
                at: 20_000 + i,
            });
        }
        router.record(betaObs);

        const overridden = winCounts(() => router.rank(betaCtx, ["Hydrogen", "Sonnet"]), 200);
        expect(overridden["Hydrogen"] ?? 0).toBeGreaterThan(165);

        // proj-alpha still prefers Sonnet.
        const alphaCounts = winCounts(
            () => router.rank({ projectId: "proj-alpha", stage: "build", workTypes: ["backend"] }, ["Hydrogen", "Sonnet"]),
            200,
        );
        expect(alphaCounts["Sonnet"] ?? 0).toBeGreaterThan(175);
    });

    it("isolates Build from Test tracks and isolates work types while applying stage-level evidence when workTypes is empty", () => {
        const db = memoryDb();
        const router = createModelRouter(db, { seed: 314 });

        const obs: RoutingObservation[] = [];
        for (let i = 0; i < 15; i++) {
            // Build + ui strongly favors Sonnet; Test + ui strongly favors Hydrogen.
            obs.push({ id: `b-ui-s-${i}`, projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Sonnet", outcome: "win", at: 1000 + i });
            obs.push({ id: `b-ui-h-${i}`, projectId: "p1", stage: "build", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "loss", at: 1000 + i });
            obs.push({ id: `t-ui-h-${i}`, projectId: "p1", stage: "test", workTypes: ["ui"], modelKey: "Hydrogen", outcome: "win", at: 1000 + i });
            obs.push({ id: `t-ui-s-${i}`, projectId: "p1", stage: "test", workTypes: ["ui"], modelKey: "Sonnet", outcome: "loss", at: 1000 + i });

            // Build + data strongly favors GPT-6.2 Sol.
            obs.push({ id: `b-data-g-${i}`, projectId: "p1", stage: "build", workTypes: ["data"], modelKey: "GPT-6.2 Sol", outcome: "win", at: 1000 + i });
            obs.push({ id: `b-data-s-${i}`, projectId: "p1", stage: "build", workTypes: ["data"], modelKey: "Sonnet", outcome: "loss", at: 1000 + i });
        }
        router.record(obs);

        const buildUi = winCounts(() => router.rank({ projectId: "p1", stage: "build", workTypes: ["ui"] }, ["Sonnet", "Hydrogen"]));
        const testUi = winCounts(() => router.rank({ projectId: "p1", stage: "test", workTypes: ["ui"] }, ["Sonnet", "Hydrogen"]));
        expect(buildUi["Sonnet"] ?? 0).toBeGreaterThan(185);
        expect(testUi["Hydrogen"] ?? 0).toBeGreaterThan(185);

        // Work-type isolation: build + data prefers GPT-6.2 Sol despite Sonnet winning build + ui.
        const buildData = winCounts(() => router.rank({ projectId: "p1", stage: "build", workTypes: ["data"] }, ["Sonnet", "GPT-6.2 Sol"]));
        expect(buildData["GPT-6.2 Sol"] ?? 0).toBeGreaterThan(185);

        // Unseen work type ("infra") stays near prior and does not inherit losses from "ui" or "data".
        const buildInfra = winCounts(() => router.rank({ projectId: "p1", stage: "build", workTypes: ["infra"] }, ["Sonnet", "Hydrogen"]), 200);
        expect(buildInfra["Sonnet"] ?? 0).toBeGreaterThan(60);
        expect(buildInfra["Hydrogen"] ?? 0).toBeGreaterThan(60);

        // Empty workTypes falls back to stage-level evidence (where design has wins for Opus).
        const designObs: RoutingObservation[] = [];
        for (let i = 0; i < 12; i++) {
            designObs.push({ id: `d-o-${i}`, projectId: "p1", stage: "design", workTypes: [], modelKey: "Opus", outcome: "win", at: 2000 + i });
            designObs.push({ id: `d-s-${i}`, projectId: "p1", stage: "design", workTypes: [], modelKey: "Sonnet", outcome: "loss", at: 2000 + i });
        }
        router.record(designObs);
        const designEmptyTags = winCounts(() => router.rank({ projectId: "p1", stage: "design", workTypes: [] }, ["Sonnet", "Opus"]));
        expect(designEmptyTags["Opus"] ?? 0).toBeGreaterThan(185);
    });

    it("records outcomes idempotently across batches and restarts, and rolls back invalid batches atomically", async () => {
        const dir = await makeTempDir("arbiter-router-persist-");
        const dbFile = path.join(dir, "arbiter.sqlite");
        const db1 = openDb(dbFile, MIGRATIONS_DIR);
        const router1 = createModelRouter(db1, { seed: 55 });

        const dupObs: RoutingObservation = {
            id: "obs-unique-1",
            projectId: "p1",
            stage: "spec",
            workTypes: ["backend"],
            modelKey: "Hydrogen",
            outcome: "win",
            at: 5000,
        };

        // Duplicate IDs within one batch and across calls only count once.
        router1.record([dupObs, dupObs]);
        router1.record([dupObs]);

        // An invalid entry in a multi-observation batch must abort the entire batch atomically.
        expect(() =>
            router1.record([
                { id: "atomic-1", projectId: "p1", stage: "spec", workTypes: ["backend"], modelKey: "Sonnet", outcome: "win", at: 5001 },
                { id: "", projectId: "p1", stage: "spec", workTypes: ["backend"], modelKey: "Sonnet", outcome: "win", at: 5002 },
            ]),
        ).toThrow();

        const rowsBeforeRestart = db1.select().from(schema.routingObservations).all();
        expect(rowsBeforeRestart).toHaveLength(1);
        expect(rowsBeforeRestart[0]?.id).toBe("obs-unique-1");

        // Reopen DB (simulating app restart) and replay the same observation ID.
        const db2 = openDb(dbFile, MIGRATIONS_DIR);
        const router2 = createModelRouter(db2, { seed: 55 });
        router2.record([dupObs]);

        const armRows = db2.select().from(schema.banditArms).all();
        for (const row of armRows) {
            expect(row.alpha).toBe(1);
            expect(row.beta).toBe(0);
        }
        expect(db2.select().from(schema.routingObservations).all()).toHaveLength(1);
    });

    it("upgrades an existing pre-M2 database cleanly and preserves existing rows", async () => {
        const dir = await makeTempDir("arbiter-router-upgrade-");
        const legacyMigrations = path.join(dir, "legacy-drizzle");
        await cp(MIGRATIONS_DIR, legacyMigrations, { recursive: true });

        // Remove 0004+ migration SQL and trim journal to idx <= 3 to simulate an existing M1 DB.
        const entries = await readdir(legacyMigrations);
        for (const name of entries) {
            if (name.startsWith("0004_")) {
                await rm(path.join(legacyMigrations, name), { force: true });
            }
        }
        const journalPath = path.join(legacyMigrations, "meta", "_journal.json");
        const sqliteMeta = await import("node:fs/promises");
        const journal = JSON.parse(await sqliteMeta.readFile(journalPath, "utf8")) as {
            entries: Array<{ idx: number }>;
        };
        journal.entries = journal.entries.filter((e) => e.idx <= 3);
        await sqliteMeta.writeFile(journalPath, JSON.stringify(journal, null, 2));

        const dbFile = path.join(dir, "existing.sqlite");
        const legacyDb = openDb(dbFile, legacyMigrations);
        legacyDb
            .insert(schema.projects)
            .values({ id: "proj-1", path: "/tmp/repo", name: "repo", baseBranch: "main" })
            .run();

        // Raw table check confirms bandit tables do not exist yet before upgrade.
        const rawBefore = new Database(dbFile);
        const tablesBefore = rawBefore
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .all() as Array<{ name: string }>;
        rawBefore.close();
        expect(tablesBefore.map((t) => t.name)).not.toContain("bandit_arms");

        // Upgrade with the full migrations folder.
        const upgradedDb = openDb(dbFile, MIGRATIONS_DIR);
        const projects = upgradedDb.select().from(schema.projects).all();
        expect(projects).toHaveLength(1);
        expect(projects[0]?.id).toBe("proj-1");

        const router = createModelRouter(upgradedDb, { seed: 11 });
        router.record([
            { id: "up-1", projectId: "proj-1", stage: "build", workTypes: ["tests"], modelKey: "Sonnet", outcome: "win", at: 9000 },
        ]);
        expect(router.rank({ projectId: "proj-1", stage: "build", workTypes: ["tests"] }, ["Sonnet", "Hydrogen"])).toHaveLength(2);
    });
});

describe("learned weights", () => {
    it("reports each model's expected win rate without sampling noise", () => {
        const router = createModelRouter(memoryDb(), { now: () => 10_000 });
        const context = { projectId: "p1", workTypes: [], stage: "design" as const };
        const obs = (id: string, modelKey: string, outcome: "win" | "loss"): RoutingObservation => ({ id, ...context, modelKey, outcome, at: 10_000 });
        router.record([obs("1", "Hydrogen", "win"), obs("2", "Hydrogen", "win"), obs("3", "Sonnet", "loss")]);
        const first = router.weights!(context, ["Hydrogen", "Sonnet", "Opus"]);
        expect(router.weights!(context, ["Hydrogen", "Sonnet", "Opus"])).toEqual(first);
        expect(first.Opus).toBeCloseTo(2 / 3);
        expect(first.Hydrogen!).toBeGreaterThan(first.Opus!);
        expect(first.Sonnet!).toBeLessThan(first.Opus!);
    });
});

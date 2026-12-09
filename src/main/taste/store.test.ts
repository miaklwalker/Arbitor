import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createTasteStore } from "./store.ts";

const MIGRATIONS_DIR = path.resolve("drizzle");
const tempDirs: string[] = [];

function memoryDb(): Db {
    return openDb(":memory:", MIGRATIONS_DIR);
}

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await rm(dir, { recursive: true, force: true });
    }
});

describe("createTasteStore", () => {
    it("filters by project and work-type scope and orders by specificity", () => {
        const db = memoryDb();
        let tick = 1000;
        const store = createTasteStore(db, { now: () => tick++ });

        store.save("batch-1", [
            { scope: { kind: "global" }, text: "Global note", evidenceIds: ["ev-g1"] },
            { scope: { kind: "work-type", workType: "ui" }, text: "UI work-type note", evidenceIds: ["ev-w1"] },
            { scope: { kind: "work-type", workType: "backend" }, text: "Backend work-type note", evidenceIds: ["ev-w2"] },
            { scope: { kind: "project", projectId: "proj-a" }, text: "Project A note", evidenceIds: ["ev-p1"] },
            { scope: { kind: "project", projectId: "proj-b" }, text: "Project B note", evidenceIds: ["ev-p2"] },
        ]);

        // Project A + UI: gets Project A, UI, and Global in specificity order.
        expect(store.list({ projectId: "proj-a", workTypes: ["ui"] })).toEqual([
            "Project A note",
            "UI work-type note",
            "Global note",
        ]);

        // Project B + backend: isolated from Project A and UI.
        expect(store.list({ projectId: "proj-b", workTypes: ["backend"] })).toEqual([
            "Project B note",
            "Backend work-type note",
            "Global note",
        ]);

        // Unseen project + empty workTypes: only global applies.
        expect(store.list({ projectId: "proj-c", workTypes: [] })).toEqual(["Global note"]);
    });

    it("bounds results while keeping higher-specificity notes and prevents identical notes from crowding out others", () => {
        const db = memoryDb();
        let tick = 2000;
        const store = createTasteStore(db, { now: () => tick++ });

        // Save 18 distinct global notes, 4 work-type notes, and 2 project notes.
        const globalNotes = Array.from({ length: 18 }, (_, i) => ({
            scope: { kind: "global" as const },
            text: `Global preference ${i + 1}`,
            evidenceIds: [`ev-g-${i + 1}`],
        }));
        store.save("batch-globals", globalNotes);

        // Repeat an identical note across multiple batches with whitespace/casing variations.
        for (let i = 0; i < 10; i++) {
            store.save(`batch-repeat-${i}`, [
                {
                    scope: { kind: "project", projectId: "proj-1" },
                    text: i % 2 === 0 ? "Keep components flat" : "  keep   components flat ",
                    evidenceIds: [`ev-rep-${i}`],
                },
            ]);
        }

        store.save("batch-specific", [
            { scope: { kind: "project", projectId: "proj-1" }, text: "Use strict early returns", evidenceIds: ["ev-p-2"] },
            { scope: { kind: "work-type", workType: "ui" }, text: "Avoid nested scroll areas", evidenceIds: ["ev-wt-1"] },
        ]);

        const listed = store.list({ projectId: "proj-1", workTypes: ["ui"] });
        // Default bound caps total notes below the 21 distinct stored notes.
        expect(listed.length).toBe(16);
        // Both project notes come first (repeated note appears once, reinforced first), then work-type, then global.
        expect(listed[0]).toBe("Keep components flat");
        expect(listed[1]).toBe("Use strict early returns");
        expect(listed[2]).toBe("Avoid nested scroll areas");
        expect(listed.filter((n) => n.toLowerCase().includes("components flat"))).toHaveLength(1);
    });

    it("deduplicates identical guidance across scopes while preserving highest specificity", () => {
        const db = memoryDb();
        const store = createTasteStore(db, { maxNotes: 3, now: () => 5000 });

        store.save("batch-dup-scope", [
            { scope: { kind: "global" }, text: "Prefer concise error messages", evidenceIds: ["ev-1"] },
            { scope: { kind: "project", projectId: "proj-1" }, text: "prefer concise error messages", evidenceIds: ["ev-2"] },
            { scope: { kind: "global" }, text: "Keep helpers co-located", evidenceIds: ["ev-3"] },
            { scope: { kind: "global" }, text: "Avoid speculative abstractions", evidenceIds: ["ev-4"] },
        ]);

        expect(store.list({ projectId: "proj-1", workTypes: [] })).toEqual([
            "prefer concise error messages",
            "Avoid speculative abstractions",
            "Keep helpers co-located",
        ]);
    });

    it("links taste notes to actual evidence rows and accumulates evidence across reinforcements", () => {
        const db = memoryDb();
        let tick = 3000;
        const store = createTasteStore(db, { now: () => tick++ });

        // Insert real decision, artifact, and verifyFinding rows in the DB.
        db.insert(schema.projects)
            .values({ id: "proj-1", path: "/tmp/proj-1", name: "proj-1", baseBranch: "main" })
            .run();
        db.insert(schema.features)
            .values({ id: "feat-1", projectId: "proj-1", idea: "Add modal", status: "ready", stage: "review" })
            .run();
        db.insert(schema.decisions)
            .values({ id: "dec-1", featureId: "feat-1", stage: "design", kind: "pick", data: { name: "Minimal" } })
            .run();
        db.insert(schema.artifacts)
            .values({ id: "art-1", featureId: "feat-1", kind: "diff", data: { patch: "..." } })
            .run();
        db.insert(schema.verifyFindings)
            .values({ id: "find-1", featureId: "feat-1", loop: 1, fault: "code", note: "Simplify state" })
            .run();

        store.save("batch-ev-1", [
            {
                scope: { kind: "project", projectId: "proj-1" },
                text: "Prefer minimal quiet surfaces",
                evidenceIds: ["dec-1", "dec-1", "art-1"],
            },
        ]);
        store.save("batch-ev-2", [
            {
                scope: { kind: "project", projectId: "proj-1" },
                text: "Prefer minimal quiet surfaces",
                evidenceIds: ["art-1", "find-1"],
            },
        ]);

        const noteRows = db.select().from(schema.tasteNotes).all();
        expect(noteRows).toHaveLength(1);
        expect(noteRows[0]?.reinforcements).toBe(2);

        const evidenceRows = db
            .select()
            .from(schema.tasteNoteEvidence)
            .where(eq(schema.tasteNoteEvidence.noteId, noteRows[0]!.id))
            .all();
        expect(evidenceRows.map((r) => r.evidenceId).sort()).toEqual(["art-1", "dec-1", "find-1"]);
    });

    it("saves batches atomically and replays idempotently across retries and restarts", async () => {
        const dir = await makeTempDir("arbiter-taste-persist-");
        const dbFile = path.join(dir, "arbiter.sqlite");
        let tick = 10_000;
        const db1 = openDb(dbFile, MIGRATIONS_DIR);
        const store1 = createTasteStore(db1, { now: () => tick++ });

        const batchNotes = [
            {
                scope: { kind: "work-type" as const, workType: "ui" },
                text: "Keep modals centered with a single primary action",
                evidenceIds: ["dec-10", "dec-11"],
            },
        ];

        // Retry with same batchId only applies once.
        store1.save("batch-idempotent", batchNotes);
        store1.save("batch-idempotent", batchNotes);

        // An invalid draft in a multi-note batch aborts the entire batch atomically.
        expect(() =>
            store1.save("batch-bad", [
                { scope: { kind: "global" }, text: "Valid note that should roll back", evidenceIds: ["dec-12"] },
                { scope: { kind: "project", projectId: "   " }, text: "Invalid project scope", evidenceIds: ["dec-13"] },
            ]),
        ).toThrow();

        // Empty batchId and empty evidenceId elements also abort atomically.
        expect(() => store1.save("   ", batchNotes)).toThrow();
        expect(() =>
            store1.save("batch-bad-ev", [
                { scope: { kind: "global" }, text: "Bad evidence id", evidenceIds: ["dec-14", ""] },
            ]),
        ).toThrow();

        expect(db1.select().from(schema.tasteNotes).all()).toHaveLength(1);
        expect(db1.select().from(schema.tasteBatches).all()).toHaveLength(1);

        // Reopen DB (simulating app restart) and replay the same batchId.
        const db2 = openDb(dbFile, MIGRATIONS_DIR);
        const store2 = createTasteStore(db2);
        store2.save("batch-idempotent", batchNotes);

        const notesAfterRestart = db2.select().from(schema.tasteNotes).all();
        expect(notesAfterRestart).toHaveLength(1);
        expect(notesAfterRestart[0]?.reinforcements).toBe(1);
        expect(db2.select().from(schema.tasteNoteEvidence).all()).toHaveLength(2);
        expect(store2.list({ projectId: "any", workTypes: ["ui"] })).toEqual([
            "Keep modals centered with a single primary action",
        ]);
    });

    it("upgrades an existing M2 database cleanly and preserves existing rows", async () => {
        const dir = await makeTempDir("arbiter-taste-upgrade-");
        const m2Migrations = path.join(dir, "m2-drizzle");
        await cp(MIGRATIONS_DIR, m2Migrations, { recursive: true });

        // Strip 0005+ migrations and trim journal to idx <= 4 to simulate an existing M2 DB.
        const entries = await readdir(m2Migrations);
        for (const name of entries) {
            if (name.startsWith("0005_")) {
                await rm(path.join(m2Migrations, name), { force: true });
            }
        }
        const journalPath = path.join(m2Migrations, "meta", "_journal.json");
        const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
            entries: Array<{ idx: number }>;
        };
        journal.entries = journal.entries.filter((e) => e.idx <= 4);
        await writeFile(journalPath, JSON.stringify(journal, null, 2));

        const dbFile = path.join(dir, "existing-m2.sqlite");
        const m2Db = openDb(dbFile, m2Migrations);
        m2Db.insert(schema.projects)
            .values({ id: "proj-legacy", path: "/tmp/legacy", name: "legacy", baseBranch: "main" })
            .run();
        m2Db.insert(schema.decisions)
            .values({ id: "dec-legacy", featureId: null, stage: "design", kind: "pick", data: { choice: "A" } })
            .run();

        const rawBefore = new Database(dbFile);
        const tablesBefore = rawBefore
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .all() as Array<{ name: string }>;
        rawBefore.close();
        expect(tablesBefore.map((t) => t.name)).not.toContain("taste_notes");

        // Upgrade with full migrations folder.
        const upgradedDb = openDb(dbFile, MIGRATIONS_DIR);
        expect(upgradedDb.select().from(schema.projects).all()).toHaveLength(1);
        expect(upgradedDb.select().from(schema.decisions).all()).toHaveLength(1);

        const store = createTasteStore(upgradedDb);
        store.save("post-upgrade-1", [
            {
                scope: { kind: "project", projectId: "proj-legacy" },
                text: "Prefer crisp typography",
                evidenceIds: ["dec-legacy"],
            },
        ]);
        expect(store.list({ projectId: "proj-legacy", workTypes: [] })).toEqual(["Prefer crisp typography"]);
    });
});

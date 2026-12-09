import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../db/client.ts";
import * as baseSchema from "../db/schema.ts";
import {
    SavedIdeaAlreadyPromotedError,
    SavedIdeaArchivedError,
    SavedIdeaNotFoundError,
    SavedIdeaValidationError,
    createSavedIdeasStore,
    savedIdeas,
} from "./index.ts";

const BASE_MIGRATIONS_DIR = path.resolve("drizzle");
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

/** Build a copy of the migration journal as it stood before Saved Ideas. */
async function makeLegacyMigrationsDir(): Promise<string> {
    const dir = await makeTempDir("arbiter-saved-ideas-mig-");
    await cp(BASE_MIGRATIONS_DIR, dir, { recursive: true });
    const journalPath = path.join(dir, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
        entries: Array<{ idx: number; tag: string }>;
    };
    journal.entries = journal.entries.filter(({ idx }) => idx <= 5);
    await writeFile(journalPath, JSON.stringify(journal, null, 2));
    return dir;
}

async function openSavedIdeasDb(dbFile = ":memory:"): Promise<{ db: Db; migrationsDir: string }> {
    return { db: openDb(dbFile, BASE_MIGRATIONS_DIR), migrationsDir: BASE_MIGRATIONS_DIR };
}

afterEach(async () => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        await rm(dir, { recursive: true, force: true });
    }
});

describe("createSavedIdeasStore", () => {
    it("creates, lists, edits, reassigns, archives, and restores ideas durably without starting work or learning", async () => {
        const dir = await makeTempDir("arbiter-saved-ideas-persist-");
        const dbFile = path.join(dir, "arbiter.sqlite");
        const { db: db1, migrationsDir } = await openSavedIdeasDb(dbFile);

        db1.insert(baseSchema.projects)
            .values([
                { id: "proj-1", path: "/tmp/p1", name: "p1", baseBranch: "main" },
                { id: "proj-2", path: "/tmp/p2", name: "p2", baseBranch: "main" },
            ])
            .run();

        let tick = 1000;
        const store1 = createSavedIdeasStore(db1, { now: () => (tick += 100) });

        // Create with optional project/flow omitted (both null) and with them supplied.
        const unassigned = store1.create({
            id: "idea-1",
            prompt: "Add keyboard shortcuts help overlay\nWith search filter",
        });
        expect(unassigned.projectId).toBeNull();
        expect(unassigned.flowId).toBeNull();
        expect(unassigned.title).toBe("Add keyboard shortcuts help overlay");
        expect(unassigned.status).toBe("saved");
        expect(unassigned.promotedFeatureId).toBeNull();

        const assigned = store1.create({
            id: "idea-2",
            projectId: "proj-1",
            flowId: "plan-flesh-out",
            title: "Audit retry states",
            prompt: "Plan how retry modals explain backoff",
            notes: "Keep copy calm",
        });
        expect(assigned.projectId).toBe("proj-1");
        expect(assigned.flowId).toBe("plan-flesh-out");
        expect(assigned.notes).toBe("Keep copy calm");

        // Edit and reassign.
        const edited = store1.edit("idea-1", { title: "Shortcut cheat sheet", notes: "Esc closes cleanly" });
        expect(edited.title).toBe("Shortcut cheat sheet");
        expect(edited.notes).toBe("Esc closes cleanly");

        const reassigned = store1.reassign("idea-1", { projectId: "proj-2", flowId: "brainstorm" });
        expect(reassigned.projectId).toBe("proj-2");
        expect(reassigned.flowId).toBe("brainstorm");

        const clearedRefs = store1.reassign("idea-1", { projectId: null, flowId: null });
        expect(clearedRefs.projectId).toBeNull();
        expect(clearedRefs.flowId).toBeNull();

        // Archive and verify filtering.
        store1.archive("idea-2");
        expect(store1.list().map((i) => i.id)).toEqual(["idea-1"]);
        expect(store1.list({ status: "archived" }).map((i) => i.id)).toEqual(["idea-2"]);
        expect(store1.list({ includeArchived: true }).map((i) => i.id)).toEqual(["idea-2", "idea-1"]);

        // Restore archived idea.
        const restored = store1.restore("idea-2");
        expect(restored.status).toBe("saved");
        expect(store1.list({ projectId: "proj-1" }).map((i) => i.id)).toEqual(["idea-2"]);
        expect(store1.list({ projectId: null }).map((i) => i.id)).toEqual(["idea-1"]);
        expect(store1.list({ flowId: "plan-flesh-out" }).map((i) => i.id)).toEqual(["idea-2"]);

        // Saving/editing/reassigning/archiving creates NO features, NO agent/stage runs, and NO learning outcomes.
        expect(db1.select().from(baseSchema.features).all()).toEqual([]);
        expect(db1.select().from(baseSchema.stageRuns).all()).toEqual([]);
        expect(db1.select().from(baseSchema.agentRuns).all()).toEqual([]);
        expect(db1.select().from(baseSchema.banditArms).all()).toEqual([]);
        expect(db1.select().from(baseSchema.routingObservations).all()).toEqual([]);
        expect(db1.select().from(baseSchema.decisions).all()).toEqual([]);

        // Reopen DB (simulating restart) and verify persistence.
        const db2 = openDb(dbFile, migrationsDir);
        const store2 = createSavedIdeasStore(db2);
        expect(store2.get("idea-1")?.title).toBe("Shortcut cheat sheet");
        expect(store2.get("idea-2")?.projectId).toBe("proj-1");
    });

    it("promotes an idea to exactly one feature transactionally and preserves saved state on failure", async () => {
        const { db } = await openSavedIdeasDb();
        db.insert(baseSchema.projects)
            .values({ id: "proj-1", path: "/tmp/p1", name: "p1", baseBranch: "main" })
            .run();

        let tick = 5000;
        const store = createSavedIdeasStore(db, { now: () => (tick += 50) });

        const ideaA = store.create({ id: "idea-a", projectId: "proj-1", flowId: "feature-ui", prompt: "Build stats drawer" });
        const ideaB = store.create({ id: "idea-b", projectId: "proj-1", prompt: "Build replay scrubber" });
        store.archive(store.create({ id: "idea-archived", prompt: "Old notion" }).id);

        // 1. Failure inside feature creation rolls back cleanly and keeps saved status.
        expect(() =>
            store.promote(ideaA.id, (idea, tx) => {
                tx.insert(baseSchema.features)
                    .values({
                        id: "feat-aborted",
                        projectId: idea.projectId!,
                        idea: idea.prompt,
                        status: "running",
                        stage: "idea",
                    })
                    .run();
                throw new Error("Simulated feature checkpoint failure");
            }),
        ).toThrow("Simulated feature checkpoint failure");

        const afterRollback = store.get(ideaA.id)!;
        expect(afterRollback.status).toBe("saved");
        expect(afterRollback.promotedFeatureId).toBeNull();
        expect(db.select().from(baseSchema.features).all()).toEqual([]);

        // 2. Successful transactional promotion links exactly one feature.
        const promoted = store.promote(ideaA.id, (idea, tx) => {
            tx.insert(baseSchema.features)
                .values({
                    id: "feat-1",
                    projectId: idea.projectId!,
                    idea: idea.prompt,
                    status: "running",
                    stage: "idea",
                })
                .run();
            return "feat-1";
        });
        expect(promoted.featureId).toBe("feat-1");
        expect(promoted.idea.status).toBe("promoted");
        expect(promoted.idea.promotedFeatureId).toBe("feat-1");
        expect(db.select().from(baseSchema.features).all()).toHaveLength(1);

        // 3. Duplicate promotion on the same saved idea fails without touching features.
        expect(() =>
            store.promote(ideaA.id, () => {
                throw new Error("Should not even run feature creator on duplicate promotion");
            }),
        ).toThrow(SavedIdeaAlreadyPromotedError);

        // 4. Linking a second saved idea to the same featureId fails on DB unique index.
        expect(() =>
            db.transaction((tx) => {
                store.linkFeature(tx, ideaB.id, "feat-1");
            }),
        ).toThrow();
        expect(store.get(ideaB.id)?.status).toBe("saved");
        expect(store.get(ideaB.id)?.promotedFeatureId).toBeNull();

        // 5. External transaction helper `linkFeature(tx, ...)` works atomically and rejects archived/missing ideas.
        const linked = db.transaction((tx) => {
            tx.insert(baseSchema.features)
                .values({
                    id: "feat-2",
                    projectId: "proj-1",
                    idea: ideaB.prompt,
                    status: "running",
                    stage: "idea",
                })
                .run();
            return store.linkFeature(tx, ideaB.id, "feat-2");
        });
        expect(linked.status).toBe("promoted");
        expect(linked.promotedFeatureId).toBe("feat-2");

        expect(() =>
            db.transaction((tx) => {
                store.linkFeature(tx, "idea-archived", "feat-2");
            }),
        ).toThrow(SavedIdeaArchivedError);
        expect(() =>
            db.transaction((tx) => {
                store.linkFeature(tx, "missing-id", "feat-2");
            }),
        ).toThrow(SavedIdeaNotFoundError);
        expect(() => store.create({ prompt: "   " })).toThrow(SavedIdeaValidationError);
        expect(db.select().from(savedIdeas).all()).toHaveLength(3);
    });

    it("upgrades an existing 0005 database to 0006_saved_ideas cleanly and preserves existing rows", async () => {
        const dir = await makeTempDir("arbiter-saved-ideas-upgrade-");
        const dbFile = path.join(dir, "existing.sqlite");

        // Open DB at current 0005 baseline and seed existing rows.
        const legacyDb = openDb(dbFile, await makeLegacyMigrationsDir());
        legacyDb
            .insert(baseSchema.projects)
            .values({ id: "proj-existing", path: "/tmp/existing", name: "existing", baseBranch: "main" })
            .run();
        legacyDb
            .insert(baseSchema.features)
            .values({
                id: "feat-existing",
                projectId: "proj-existing",
                idea: "Existing feature",
                status: "ready",
                stage: "review",
            })
            .run();

        const rawBefore = new Database(dbFile);
        const tablesBefore = rawBefore
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .all() as Array<{ name: string }>;
        rawBefore.close();
        expect(tablesBefore.map((t) => t.name)).not.toContain("saved_ideas");

        legacyDb.$client.close();
        const upgradedDb = openDb(dbFile, BASE_MIGRATIONS_DIR);

        expect(upgradedDb.select().from(baseSchema.projects).all()).toHaveLength(1);
        expect(upgradedDb.select().from(baseSchema.features).all()).toHaveLength(1);

        const store = createSavedIdeasStore(upgradedDb);
        const saved = store.create({
            projectId: "proj-existing",
            prompt: "Follow-up improvement saved after upgrade",
        });
        expect(store.list({ projectId: "proj-existing" }).map((i) => i.id)).toEqual([saved.id]);
    });
});

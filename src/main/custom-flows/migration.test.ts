import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { createCustomFlowStore } from "./index.ts";

it("upgrades an existing database without losing its data", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "arbiter-custom-flows-mig-"));
    try {
        const old = path.join(dir, "drizzle");
        await cp(path.resolve("drizzle"), old, { recursive: true });
        const journalPath = path.join(old, "meta", "_journal.json");
        const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
        journal.entries = journal.entries.filter(({ idx }) => idx <= 7);
        await writeFile(journalPath, JSON.stringify(journal));

        const file = path.join(dir, "arbiter.sqlite");
        openDb(file, old).insert(t.projects).values({ id: "p", name: "p", path: "/tmp/p", baseBranch: "main" }).run();
        const db = openDb(file, path.resolve("drizzle"));
        expect(db.select().from(t.projects).all()).toHaveLength(1);
        expect(createCustomFlowStore(db).listFlows()).toEqual([]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

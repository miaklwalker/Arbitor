import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { seedArbiterData } from "./seed.ts";

let root = "";
afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

describe("the data a preview of Arbiter opens with", () => {
    it("is a copy of yours with every open run closed, and your own data untouched", async () => {
        root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-seed-")));
        const db = openDb(path.join(root, "real.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
        db.insert(t.projects).values({ id: "p1", path: "/repo", name: "repo", baseBranch: "main", overrides: null }).run();
        for (const [id, status] of [["a", "running"], ["b", "waiting"], ["c", "paused"], ["d", "merged"]] as const) {
            db.insert(t.features).values({ id, projectId: "p1", idea: id, status, stage: "review", checkpoint: {} }).run();
        }
        db.insert(t.settings).values({ key: "quotaPause", value: { until: 1 }, updatedAt: 1 }).run();

        const copyPath = path.join(root, "preview", "arbiter.db");
        await mkdir(path.dirname(copyPath), { recursive: true });
        await seedArbiterData(db.$client, copyPath);

        const copy = new Database(copyPath, { readonly: true });
        expect(copy.prepare("select id, status from features order by id").all()).toEqual([
            { id: "a", status: "abandoned" }, { id: "b", status: "abandoned" }, { id: "c", status: "abandoned" }, { id: "d", status: "merged" },
        ]);
        expect(copy.prepare("select count(*) n from settings where key = 'quotaPause'").get()).toEqual({ n: 0 });
        copy.close();
        expect(db.select().from(t.features).all().map((f) => f.status)).toEqual(["running", "waiting", "paused", "merged"]);
    });
});

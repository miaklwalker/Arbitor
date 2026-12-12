import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { IPC, type ArbiterBridge, type Prototype } from "#shared/contract.ts";
import type { LovedOverview } from "#shared/loved.ts";
import { PermissionBroker } from "./agents/broker.ts";
import { RunHub } from "./agents/run-hub.ts";
import { type Db, openDb } from "./db/client.ts";
import * as t from "./db/schema.ts";
import { loadLovedOverview } from "./loved.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator/orchestrator.ts";
import { createTasteStore } from "./taste/store.ts";
import { commitAll, git } from "./workspace/git.ts";

let db: Db;

beforeEach(() => {
    db = openDb(":memory:", path.resolve("drizzle"));
});

afterEach(() => {
    db.$client.close();
});

function prototype(id: string, overrides: Partial<Prototype> = {}): Prototype {
    return {
        id, tag: "01", name: `Design ${id}`, pitch: `Pitch for ${id}`,
        html: `<p>${id}</p>`, modelKey: "Opus", loved: true, ...overrides,
    };
}

const oldDate = new Date("2025-01-01T12:00:00Z");
const newDate = new Date("2025-02-01T12:00:00Z");

function insertRun(id: string, checkpoint: (typeof t.features.$inferInsert)["checkpoint"], fields: Partial<typeof t.features.$inferInsert> = {}) {
    db.insert(t.features).values({
        id, projectId: "p", idea: id, status: "abandoned", stage: "design",
        createdAt: oldDate, checkpoint, ...fields,
    }).run();
}

describe("Loved overview", () => {
    beforeEach(() => {
        db.insert(t.projects).values([
            { id: "p", name: "Dashboard", path: "/dashboard", baseBranch: "main" },
            { id: "q", name: "Library", path: "/library", baseBranch: "main" },
        ]).run();
    });

    it("groups unbuilt loves by source run and includes the picked comparison", () => {
        const shipped = prototype("shipped");
        const alternative = prototype("alternative", { loveNote: "Readable hierarchy" });
        const stopped = prototype("stopped");
        insertRun("design-only", { prototypes: [stopped] }, {
            idea: "Explore the dashboard", updatedAt: new Date("2025-03-01T12:00:00Z"),
        });
        insertRun("with-build", {
            pickedProtoId: shipped.id,
            prototypes: [
                shipped, alternative, prototype("unloved", { loved: false, loveNote: "Old note" }),
                { ...prototype("legacy"), loved: "true" },
            ],
        }, {
            projectId: "q", idea: "Refine the library", createdAt: newDate, updatedAt: newDate,
            status: "merged", stage: "review",
        });
        insertRun("picked-only", { pickedProtoId: shipped.id, prototypes: [shipped] });

        expect(loadLovedOverview(db)).toEqual({
            runs: [
                {
                    featureId: "with-build", title: "Refine the library", projectId: "q", projectName: "Library",
                    startedAt: newDate.getTime(),
                    built: { protoId: shipped.id, name: shipped.name, html: shipped.html },
                    prototypes: [{
                        featureId: "with-build", protoId: alternative.id, name: alternative.name,
                        pitch: alternative.pitch, html: alternative.html, modelKey: alternative.modelKey, note: "Readable hierarchy",
                    }],
                },
                {
                    featureId: "design-only", title: "Explore the dashboard", projectId: "p", projectName: "Dashboard",
                    startedAt: oldDate.getTime(), built: null,
                    prototypes: [{
                        featureId: "design-only", protoId: stopped.id, name: stopped.name,
                        pitch: stopped.pitch, html: stopped.html, modelKey: stopped.modelKey, note: "",
                    }],
                },
            ],
        });
    });

    it("tolerates missing and malformed checkpoint data and a stale picked id", () => {
        insertRun("missing", undefined);
        insertRun("malformed", { prototypes: { unexpected: true } });
        insertRun("invalid-entry", { prototypes: [null, { loved: true }] });
        expect(loadLovedOverview(db)).toEqual({ runs: [] });

        insertRun("stale-pick", { pickedProtoId: "gone", prototypes: [prototype("kept")] });
        expect(loadLovedOverview(db).runs).toMatchObject([
            { featureId: "stale-pick", built: null, prototypes: [{ protoId: "kept" }] },
        ]);
    });

    it("defines the overview channel and bridge return type", () => {
        expect(IPC.lovedOverview).toBe("arbiter:loved-overview");
        expectTypeOf<ArbiterBridge["lovedOverview"]>().toEqualTypeOf<() => Promise<LovedOverview>>();
    });
});

describe("Loved actions", () => {
    let root: string;
    let orch: Orchestrator;
    let tasteStore: ReturnType<typeof createTasteStore>;
    let designPrompts: string[];

    beforeEach(async () => {
        root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-loved-")));
        const repo = path.join(root, "repo");
        await git(root, ["init", "-b", "main", repo]);
        await writeFile(path.join(repo, "README.md"), "# Test repo\n");
        await commitAll(repo, "Initial commit");

        db.insert(t.projects).values({ id: "p", name: "Dashboard", path: repo, baseBranch: "main" }).run();
        db.insert(t.settings).values([
            { key: "onboarding.completedAt", value: 1 },
            { key: "currentProject", value: "p" },
            { key: "stageConfigs", value: { design: ["Opus"], spec: ["Hydrogen"], verify: ["Opus"] } },
        ]).run();

        designPrompts = [];
        tasteStore = createTasteStore(db);
        const runtime = {
            run: async (call: { role: string; system: string; prompt: string }) => {
                const result = { text: "ok", threadId: "test", usage: { inputTokens: 1, outputTokens: 1 } };
                if (call.role === "work-type") return { ...result, data: { workTypes: ["ui"] } };
                if (call.role.startsWith("design:")) {
                    designPrompts.push(`${call.system}\n${call.prompt}`);
                    return {
                        ...result,
                        data: { prototypes: [{ name: `Design ${designPrompts.length}`, pitch: "Simple", html: `<p>Design ${designPrompts.length}</p>` }] },
                    };
                }
                throw new Error(`Unexpected agent role: ${call.role}`);
            },
        } as unknown as OrchestratorDeps["runtime"];
        orch = new Orchestrator({
            db, runtime, tasteStore,
            broker: new PermissionBroker(() => {}, () => {}),
            hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: () => {},
            pickProject: async () => repo,
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();
    });

    afterEach(async () => {
        if (root) await rm(root, { recursive: true, force: true });
    });

    it("edits a stored run while another is current and restores its note on undo", async () => {
        await orch.act({ type: "start", prompt: "Build a dashboard" });
        const { featureId, modal } = orch.view();
        if (!featureId || modal?.kind !== "design") throw new Error("Expected a current design run");
        const current = modal.prototypes[0]!;
        const archived = prototype(current.id, { name: "Past design", loveNote: "Original note" });
        insertRun("past", { prototypes: [archived] });

        const target = { type: "loved.set", featureId: "past", protoId: archived.id } as const;
        const note = "Keep the labels left aligned";
        await orch.act({ ...target, loved: true, note });
        const pastRun = () => loadLovedOverview(db).runs.find((run) => run.featureId === "past");
        expect(pastRun()?.prototypes).toMatchObject([{ protoId: archived.id, note }]);

        const decision = db.select().from(t.decisions).all().find((row) => row.featureId === "past" && row.kind === "love-prototype");
        expect(decision?.data).toMatchObject({ protoId: archived.id, loved: true });
        if (!decision) throw new Error("Expected an archived love decision");
        const taste = "Prefer left-aligned labels";
        tasteStore.save("past-love", [{ scope: { kind: "project", projectId: "p" }, text: taste, evidenceIds: [decision.id] }]);
        expect(tasteStore.list({ projectId: "p", workTypes: ["ui"] })).toContain(taste);

        await orch.act({ ...target, loved: false });
        expect(pastRun()).toBeUndefined();
        expect(tasteStore.list({ projectId: "p", workTypes: ["ui"] })).not.toContain(taste);
        await orch.act({ ...target, loved: true });
        expect(pastRun()?.prototypes).toMatchObject([{ protoId: archived.id, note }]);
        await orch.act({ ...target, loved: true, note: "" });
        expect(pastRun()?.prototypes).toMatchObject([{ protoId: archived.id, note: "" }]);
        expect(orch.view()).toMatchObject({ featureId, modal });

        await orch.act({ type: "loved.set", featureId, protoId: current.id, loved: true, note: "Current note" });
        expect(orch.view().modal).toMatchObject({ kind: "design", prototypes: expect.arrayContaining([expect.objectContaining({
            id: current.id, loved: true, loveNote: "Current note",
        })]) });
        expect(loadLovedOverview(db).runs.find((run) => run.featureId === featureId)?.prototypes)
            .toMatchObject([{ protoId: current.id, note: "Current note" }]);
        expect(pastRun()?.prototypes).toMatchObject([{ protoId: archived.id, note: "" }]);
    });

    it("lists archived and live loves once each and seeds a new run from an archived love", async () => {
        await orch.act({ type: "start", prompt: "Build a dashboard" });
        const { featureId, modal } = orch.view();
        if (!featureId || modal?.kind !== "design") throw new Error("Expected a current design run");
        const archived = modal.prototypes[0]!;
        const archivedNote = "Keep the compact chart labels";

        await orch.act({ type: "iterateDesign", mode: "none" });
        const iterated = orch.view().modal;
        if (iterated?.kind !== "design") throw new Error("Expected an iterated design round");
        const live = iterated.prototypes[0]!;
        expect(live.id).not.toBe(archived.id);

        await orch.act({ type: "lovePrototype", id: archived.id, loved: true, note: archivedNote });
        await orch.act({ type: "lovePrototype", id: live.id, loved: true, note: "Keep the live margins" });
        const entries = () => loadLovedOverview(db).runs.find((run) => run.featureId === featureId)?.prototypes;
        expect(entries()).toHaveLength(2);
        expect(entries()).toEqual(expect.arrayContaining([
            expect.objectContaining({ protoId: archived.id, html: archived.html, note: archivedNote }),
            expect.objectContaining({ protoId: live.id, html: live.html, note: "Keep the live margins" }),
        ]));

        await orch.act({ type: "lovePrototype", id: archived.id, loved: false });
        expect(entries()?.map((entry) => entry.protoId)).toEqual([live.id]);
        await orch.act({ type: "lovePrototype", id: archived.id, loved: true, note: archivedNote });

        await orch.act({ type: "loved.newRun", items: [{ featureId, protoId: archived.id }] });
        expect(orch.view().modal?.kind).toBe("idea");
        const callsBefore = designPrompts.length;
        await orch.act({ type: "start", prompt: "Design a new activity feed" });

        expect(designPrompts[callsBefore]).toContain(archived.name);
        expect(designPrompts[callsBefore]).toContain(archivedNote);
        expect(designPrompts[callsBefore]).not.toContain("Keep the live margins");
    });

    it("opens the intent flow and feeds selected cross-run references to the first Design prompt", async () => {
        const first = prototype("shared", { name: "Quiet timeline", pitch: "Group events by day", loveNote: "Give dates breathing room" });
        const second = prototype("shared", { name: "Wide canvas", pitch: "Reserve space for context", loveNote: "Keep actions within reach" });
        const unselected = prototype("unselected", { name: "Unselected design", loveNote: "Unselected reference note" });
        insertRun("first", { prototypes: [first, unselected] });
        insertRun("second", { prototypes: [second] });

        await orch.act({
            type: "loved.newRun",
            items: [{ featureId: "first", protoId: first.id }, { featureId: "second", protoId: second.id }],
        });
        expect(orch.view().modal?.kind).toBe("idea");
        expect(designPrompts).toEqual([]);
        await orch.act({ type: "start", prompt: "Design a new activity feed" });

        const prompt = designPrompts[0];
        expect(prompt).toBeDefined();
        for (const reference of [first, second]) {
            expect(prompt).toContain(reference.name);
            expect(prompt).toContain(reference.pitch);
            expect(prompt).toContain(reference.loveNote);
        }
        expect(prompt).not.toContain(unselected.name);
        expect(prompt).not.toContain(unselected.loveNote);
    });
});

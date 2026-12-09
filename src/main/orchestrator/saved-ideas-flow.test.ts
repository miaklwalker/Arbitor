import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { FlowEvent } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { commitAll, git } from "../workspace/git.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

it("parks and edits ideas without agents, then promotes a saved idea in its assigned project", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-saved-flow-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        const repo = path.join(root, "repo");
        await git(root, ["init", "-b", "main", repo]);
        await writeFile(path.join(repo, "README.md"), "# Test repo\n");
        await commitAll(repo, "Initial commit");
        db.insert(t.projects).values({ id: "target", name: "Target", path: repo, baseBranch: "main" }).run();
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const events: FlowEvent[] = [];
        const calls: { prompt: string }[] = [];
        let signalDesigning!: () => void;
        const designing = new Promise<void>((resolve) => { signalDesigning = resolve; });
        let finishDesign!: () => void;
        const designGate = new Promise<void>((resolve) => { finishDesign = resolve; });
        const orch = new Orchestrator({
            db,
            runtime: { run: async (call: { prompt: string }) => {
                calls.push(call);
                signalDesigning();
                await designGate;
                return { data: { prototypes: [{ name: "Quiet", pitch: "Simple", html: "<p>Quiet</p>" }] } };
            } } as unknown as OrchestratorDeps["runtime"],
            broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
            emitState: () => {}, emitFlow: (event) => events.push(event),
            pickProject: async () => { throw new Error("The saved idea already specifies a project."); },
            scratchRoot: path.join(root, "scratch"), log: () => {},
        });
        await orch.init();

        await orch.act({ type: "savedIdeas.save", prompt: "Build a settings panel" });
        expect(orch.view().modal).toMatchObject({ kind: "idea", saved: true, prompt: "", savedCount: 1 });
        expect(calls).toEqual([]);
        expect(events).toEqual([]);
        expect(db.select().from(t.features).all()).toEqual([]);
        expect(db.select().from(t.routingObservations).all()).toEqual([]);

        await orch.act({ type: "savedIdeas.open", draft: "Keep this other thought" });
        const list = orch.view().modal;
        if (list?.kind !== "savedIdeas") throw new Error("The backlog didn't open.");
        const id = list.ideas[0]!.id;
        await orch.act({ type: "savedIdeas.edit", id, title: "Settings", prompt: "Improve settings", notes: "Group controls by purpose", projectId: "target", flowId: "feature-ui" });
        await orch.act({ type: "savedIdeas.archive", id });
        expect(orch.view().modal).toMatchObject({ kind: "savedIdeas", ideas: [{ id, status: "archived" }] });
        await orch.act({ type: "savedIdeas.restore", id });
        await orch.act({ type: "savedIdeas.close" });
        expect(orch.view().modal).toMatchObject({ kind: "idea", prompt: "Keep this other thought" });

        await orch.act({ type: "savedIdeas.open", draft: "" });
        const localOnly = path.join(repo, "uncommitted.txt");
        await writeFile(localOnly, "This file will not exist in a worktree.");
        await orch.act({ type: "savedIdeas.start", id });
        expect(orch.view().modal).toMatchObject({ kind: "savedIdeas", error: expect.stringContaining("working-tree changes") });
        expect(db.select().from(t.features).all()).toEqual([]);
        expect(calls).toEqual([]);
        await rm(localOnly);

        const running = orch.act({ type: "savedIdeas.start", id });
        await Promise.race([designing, running]);
        try {
            const before = orch.view();
            expect(before.moving).toBe(true);
            expect(before.featureId).toBeTruthy();
            await orch.act({ type: "savedIdeas.capture", prompt: "Try keyboard shortcuts next" });
            expect(orch.view()).toMatchObject({
                featureId: before.featureId, moving: true, status: before.status, modal: before.modal,
            });
            expect(db.select().from(t.savedIdeas).all()).toContainEqual(expect.objectContaining({
                status: "saved", prompt: "Try keyboard shortcuts next", projectId: "target",
            }));
        } finally {
            finishDesign();
            await running;
        }
        const feature = db.select().from(t.features).get();
        expect(feature).toMatchObject({ projectId: "target", idea: "Improve settings\n\nNotes:\nGroup controls by purpose" });
        expect(db.select().from(t.savedIdeas).all()).toContainEqual(expect.objectContaining({ id, status: "promoted", promotedFeatureId: feature?.id }));
        expect(orch.view().modal?.kind).toBe("design");
        expect(calls.some(({ prompt }) => prompt.includes("Group controls by purpose"))).toBe(true);
        await orch.act({ type: "savedIdeas.start", id });
        expect(db.select().from(t.features).all()).toHaveLength(1);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

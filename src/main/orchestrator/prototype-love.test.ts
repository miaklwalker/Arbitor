import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Action, Prototype, ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { createTasteStore } from "../taste/store.ts";
import type { RoutingObservation } from "./learning.ts";
import { Orchestrator } from "./orchestrator.ts";
import type { TasteStore } from "./taste.ts";

type DesignModal = Extract<ViewState["modal"], { kind: "design" }>;

let root = "";
let repoDir = "";
let dbPath = "";
let db: Db;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function ok(data: unknown, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-love-")));
    repoDir = path.join(root, "repo");
    dbPath = path.join(root, "arbiter.db");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    gitSync(repoDir, ["init", "-b", "main"]);
    gitSync(repoDir, ["config", "user.name", "Test"]);
    gitSync(repoDir, ["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    await writeFile(path.join(repoDir, "src", "ui.tsx"), "export const ui = 1;\n");
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-m", "init"]);

    db = openDb(dbPath, path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repoDir, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings)
        .values({ key: "stageConfigs", value: { design: ["Opus", "Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now })
        .run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

interface HarnessOptions {
    tasteStore?: TasteStore;
    enableEvolution?: boolean;
    onRun?: (call: AgentCall<any>) => Promise<AgentResult<any> | undefined> | AgentResult<any> | undefined;
}

function makeDeps(options: HarnessOptions = {}) {
    const calls: AgentCall<any>[] = [];
    const observations: RoutingObservation[] = [];
    const states: ViewState[] = [];
    let designRound = 0;

    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            const custom = await options.onRun?.(call);
            if (custom) return custom;
            if (call.role === "work-type") return ok({ workTypes: ["ui"] });
            if (call.role.startsWith("design:")) {
                designRound += 1;
                const tag = `r${designRound}`;
                return ok({
                    prototypes: [1, 2].map((n) => ({
                        name: `${call.modelKey} ${n}`,
                        pitch: `${call.modelKey} pitch ${n}`,
                        html: `<section data-proto="${call.modelKey}-${n}-${tag}">${call.modelKey} ${n}</section>`,
                    })),
                });
            }
            if (call.role === "behavior") {
                return ok({
                    spec: "Build UI",
                    decision: {
                        question: "Esc",
                        options: [
                            { label: "Close", summary: "Closes", html: "<div/>" },
                            { label: "Keep", summary: "Keeps", html: "<div/>" },
                        ],
                    },
                });
            }
            if (call.role === "split") {
                return ok({
                    testCommand: "npm test",
                    tasks: [{ title: "UI", description: "UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }],
                });
            }
            if (call.role.startsWith("build:") || call.role.startsWith("test:")) {
                const file = call.role.startsWith("build:") ? "src/ui.tsx" : "src/ui.test.tsx";
                await writeFile(path.join(call.cwd, file), `// ${call.role}\n`);
                return ok(undefined, `${call.role}-session`);
            }
            if (call.role.startsWith("verify:")) return ok({ verdict: "pass", findings: [], summary: "ok" });
            if (call.role === "taste-review") return ok({ summary: "fits", findings: [] });
            if (call.role === "review-choices") return ok({ chips: ["Tighter"], reflections: ["Keep it"] });
            if (call.role === "distill-taste") return ok({ notes: [] });
            throw new Error(`no fake for ${call.role}`);
        },
    } as unknown as AgentRuntime;

    const deps = {
        db,
        runtime,
        modelRouter: {
            rank: (_context: unknown, candidates: readonly string[]) => [...candidates],
            record: (batch: readonly RoutingObservation[]) => {
                observations.push(...batch);
            },
        },
        tasteStore: options.tasteStore ?? createTasteStore(db),
        enableEvolution: options.enableEvolution,
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: (s: ViewState) => {
            states.push(s);
        },
        emitFlow: () => {},
        pickProject: async () => repoDir,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
    };

    return { orch: new Orchestrator(deps), deps, calls, observations, states };
}

function designModal(orch: Orchestrator): DesignModal {
    const modal = orch.view().modal;
    if (modal?.kind !== "design") throw new Error(`Expected design modal, got ${modal?.kind ?? "null"}`);
    return modal;
}

function checkpointPrototypes(featureId: string): Prototype[] {
    const row = db.select().from(t.features).where(eq(t.features.id, featureId)).get();
    const cp = row?.checkpoint as { prototypes?: Prototype[]; pickedProtoId?: string } | undefined;
    return cp?.prototypes ?? [];
}

function loveAction(id: string, loved: boolean, note?: string): Action {
    return note !== undefined ? { type: "lovePrototype", id, loved, note } : { type: "lovePrototype", id, loved };
}

describe("loving prototypes without selecting", () => {
    it("marks a prototype as loved at design stage without picking, advancing, or recording routing observations", async () => {
        const { orch, calls, observations, states } = makeDeps();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const before = designModal(orch);
        expect(before.pickedProtoId).toBeUndefined();
        const target = before.prototypes[0]!;
        const callsBefore = calls.length;
        const statesBefore = states.length;

        await orch.act(loveAction(target.id, true));

        const view = orch.view();
        expect(view.stage).toBe("design");
        expect(view.moving).toBe(false);
        const after = designModal(orch);
        expect(after.kind).toBe("design");
        expect(after.pickedProtoId).toBeUndefined();
        expect(after.prototypes.find((p) => p.id === target.id)?.loved).toBe(true);
        expect(after.prototypes.filter((p) => p.id !== target.id).every((p) => !p.loved)).toBe(true);
        expect(calls).toHaveLength(callsBefore);
        expect(observations).toEqual([]);
        expect(states.length).toBeGreaterThan(statesBefore);

        const loveDecisions = db.select().from(t.decisions).all().filter((d) => d.kind === "love-prototype");
        expect(loveDecisions).toHaveLength(1);
        expect(loveDecisions[0]!.data).toMatchObject({
            protoId: target.id,
            name: target.name,
            pitch: target.pitch,
            modelKey: target.modelKey,
            loved: true,
        });
    });

    it("supports loving multiple prototypes at once, optional notes, and preserves note text across unlove", async () => {
        const { orch } = makeDeps();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const modal = designModal(orch);
        const opusProto = modal.prototypes.find((p) => p.modelKey === "Opus")!;
        const hydrogenProto = modal.prototypes.find((p) => p.modelKey === "Hydrogen")!;

        await orch.act(loveAction(opusProto.id, true));
        await orch.act(loveAction(hydrogenProto.id, true, "Roomy cards with clear labels"));

        let current = designModal(orch);
        expect(current.prototypes.find((p) => p.id === opusProto.id)).toMatchObject({ loved: true });
        expect(current.prototypes.find((p) => p.id === opusProto.id)?.loveNote).toBeUndefined();
        expect(current.prototypes.find((p) => p.id === hydrogenProto.id)).toMatchObject({
            loved: true,
            loveNote: "Roomy cards with clear labels",
        });

        await orch.act(loveAction(hydrogenProto.id, true, "Updated note text"));
        expect(designModal(orch).prototypes.find((p) => p.id === hydrogenProto.id)).toMatchObject({
            loved: true,
            loveNote: "Updated note text",
        });

        await orch.act(loveAction(hydrogenProto.id, false));
        current = designModal(orch);
        expect(current.prototypes.find((p) => p.id === opusProto.id)?.loved).toBe(true);
        expect(current.prototypes.find((p) => p.id === hydrogenProto.id)).toMatchObject({
            loved: false,
            loveNote: "Updated note text",
        });

        await orch.act(loveAction(hydrogenProto.id, true));
        expect(designModal(orch).prototypes.find((p) => p.id === hydrogenProto.id)).toMatchObject({
            loved: true,
            loveNote: "Updated note text",
        });

        const decisions = db.select().from(t.decisions).all().filter((d) => d.kind === "love-prototype");
        expect(decisions.map((d) => (d.data as { loved: boolean }).loved)).toEqual([true, true, true, false, true]);
    });

    it("ignores unknown prototype ids and calls before a feature starts", async () => {
        const { orch } = makeDeps();
        await orch.init();
        await orch.act(loveAction("missing", true, "No feature yet"));
        expect(db.select().from(t.decisions).all().filter((d) => d.kind === "love-prototype")).toEqual([]);

        await orch.act({ type: "start", prompt: "Show runs" });
        await orch.act(loveAction("nonexistent-id", true, "Ignored"));
        expect(designModal(orch).prototypes.every((p) => !p.loved)).toBe(true);
        expect(db.select().from(t.decisions).all().filter((d) => d.kind === "love-prototype")).toEqual([]);
    });
});

describe("independence from selection and later stages", () => {
    it("builds only from the picked prototype while keeping loved prototypes loved across stages and in-flight work", async () => {
        let releaseBehavior: (() => void) | undefined;
        const behaviorGate = new Promise<void>((resolve) => {
            releaseBehavior = resolve;
        });

        const { orch, calls, observations } = makeDeps({
            onRun: async (call) => {
                if (call.role === "behavior") {
                    await behaviorGate;
                    return ok({
                        spec: "Build UI",
                        decision: {
                            question: "Esc",
                            options: [
                                { label: "Close", summary: "Closes", html: "<div/>" },
                                { label: "Keep", summary: "Keeps", html: "<div/>" },
                            ],
                        },
                    });
                }
                return undefined;
            },
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const featureId = orch.view().featureId!;
        const modal = designModal(orch);
        const protoA = modal.prototypes.find((p) => p.modelKey === "Opus")!;
        const protoB = modal.prototypes.find((p) => p.modelKey === "Hydrogen")!;
        const protoC = modal.prototypes.find((p) => p.id !== protoA.id && p.id !== protoB.id)!;

        await orch.act(loveAction(protoB.id, true, "Great sidebar layout"));
        const picking = orch.act({ type: "pickPrototype", id: protoA.id });

        // Love while moving (behavior agent is running)
        await new Promise((r) => setTimeout(r, 10));
        expect(orch.view().moving).toBe(true);
        await orch.act(loveAction(protoC.id, true, "In-flight love"));

        releaseBehavior?.();
        await picking;

        expect(orch.view().stage).toBe("spec");
        expect(orch.view().modal?.kind).toBe("spec");
        const behaviorPrompt = calls.find((c) => c.role === "behavior")!;
        expect(`${behaviorPrompt.system}\n${behaviorPrompt.prompt}`).toContain(protoA.html);
        expect(`${behaviorPrompt.system}\n${behaviorPrompt.prompt}`).not.toContain(protoB.html);

        // Toggle love while at spec stage without changing stage, modal, selection, or routing
        const obsCountAtSpec = observations.length;
        await orch.act(loveAction(protoA.id, true, "Also like picked card"));
        expect(orch.view().stage).toBe("spec");
        expect(orch.view().modal?.kind).toBe("spec");
        expect(observations).toHaveLength(obsCountAtSpec);

        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().stage).toBe("review");
        expect(orch.view().modal?.kind).toBe("review");

        for (const role of ["split", "build:t1"]) {
            const call = calls.find((c) => c.role === role)!;
            expect(`${call.system}\n${call.prompt}`).toContain(protoA.html);
            expect(`${call.system}\n${call.prompt}`).not.toContain(protoB.html);
        }

        // Toggle love at review stage
        await orch.act(loveAction(protoB.id, false));
        expect(orch.view().stage).toBe("review");
        expect(orch.view().modal?.kind).toBe("review");

        const saved = checkpointPrototypes(featureId);
        expect(saved.find((p) => p.id === protoA.id)).toMatchObject({ loved: true, loveNote: "Also like picked card" });
        expect(saved.find((p) => p.id === protoB.id)).toMatchObject({ loved: false, loveNote: "Great sidebar layout" });
        expect(saved.find((p) => p.id === protoC.id)).toMatchObject({ loved: true, loveNote: "In-flight love" });

        const row = db.select().from(t.features).where(eq(t.features.id, featureId)).get();
        expect((row?.checkpoint as { pickedProtoId?: string }).pickedProtoId).toBe(protoA.id);
    });

    it("surfaces pickedProtoId on the design modal when present and never alters it on lovePrototype", async () => {
        const { deps } = makeDeps();
        const proto1: Prototype = { id: "p-1", tag: "01", name: "One", pitch: "P1", html: "<div>1</div>", modelKey: "Opus" };
        const proto2: Prototype = { id: "p-2", tag: "02", name: "Two", pitch: "P2", html: "<div>2</div>", modelKey: "Hydrogen" };

        db.insert(t.features)
            .values({
                id: "feat-seeded",
                projectId: "p1",
                idea: "Seeded feature",
                status: "waiting",
                stage: "design",
                iteration: 1,
                checkpoint: {
                    id: "feat-seeded",
                    projectId: "p1",
                    repo: repoDir,
                    baseBranch: "main",
                    idea: "Seeded feature",
                    stage: "design",
                    step: "waiting",
                    iteration: 1,
                    revisionFeedback: "",
                    designModels: ["Opus", "Hydrogen"],
                    prototypes: [proto1, proto2],
                    pickedProtoId: proto1.id,
                    tasks: [],
                    lit: ["idea", "d_Opus", "d_Hydrogen"],
                },
            })
            .run();

        const orch = new Orchestrator(deps);
        await orch.init();

        expect(designModal(orch).pickedProtoId).toBe(proto1.id);
        await orch.act(loveAction(proto2.id, true, "Nice contrast"));

        const refreshed = designModal(orch);
        expect(refreshed.pickedProtoId).toBe(proto1.id);
        expect(refreshed.prototypes.find((p) => p.id === proto2.id)).toMatchObject({
            loved: true,
            loveNote: "Nice contrast",
        });
    });
});

describe("persistence across restarts and run switches", () => {
    it("persists loves and notes across constructing a new Orchestrator on the same db", async () => {
        const first = makeDeps();
        await first.orch.init();
        await first.orch.act({ type: "start", prompt: "Show runs" });

        const initial = designModal(first.orch);
        const p1 = initial.prototypes[0]!;
        const p2 = initial.prototypes[1]!;
        const p3 = initial.prototypes[2]!;

        await first.orch.act(loveAction(p1.id, true));
        await first.orch.act(loveAction(p2.id, true, "Persistent note"));
        await first.orch.act(loveAction(p3.id, true, "Unloved keeps text"));
        await first.orch.act(loveAction(p3.id, false));

        const second = makeDeps();
        await second.orch.init();

        const restored = designModal(second.orch);
        expect(restored.prototypes.find((p) => p.id === p1.id)?.loved).toBe(true);
        expect(restored.prototypes.find((p) => p.id === p2.id)).toMatchObject({ loved: true, loveNote: "Persistent note" });
        expect(restored.prototypes.find((p) => p.id === p3.id)).toMatchObject({ loved: false, loveNote: "Unloved keeps text" });
    });

    it("keeps loves isolated per run when starting another run and reopening completed reviews", async () => {
        const { orch, deps } = makeDeps({ enableEvolution: true });
        await orch.init();
        await orch.act({ type: "start", prompt: "First feature" });

        const run1Id = orch.view().featureId!;
        const run1Design = designModal(orch);
        const run1Picked = run1Design.prototypes[0]!;
        const run1Loved = run1Design.prototypes[1]!;

        await orch.act(loveAction(run1Loved.id, true, "Run 1 love"));
        await orch.act({ type: "pickPrototype", id: run1Picked.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        await orch.act({ type: "pass" });

        // Start a second run and love a different prototype
        await orch.act({ type: "start", prompt: "Second feature" });
        const run2Id = orch.view().featureId!;
        const run2Design = designModal(orch);
        await orch.act(loveAction(run2Design.prototypes[0]!.id, true, "Run 2 love"));

        expect(checkpointPrototypes(run1Id).find((p) => p.id === run1Loved.id)).toMatchObject({
            loved: true,
            loveNote: "Run 1 love",
        });
        expect(checkpointPrototypes(run2Id).find((p) => p.id === run2Design.prototypes[0]!.id)).toMatchObject({
            loved: true,
            loveNote: "Run 2 love",
        });

        // Reopen completed run 1 on a fresh orchestrator after run 2 is marked merged
        db.update(t.features).set({ status: "merged", updatedAt: new Date(Date.now() - 10_000) }).where(eq(t.features.id, run2Id)).run();
        const restarted = new Orchestrator(deps);
        await restarted.init();
        await restarted.act({ type: "openCompletedReview" });
        expect(restarted.view().modal?.kind).toBe("review");

        // Toggling love while revisiting a completed run persists without changing selection or stage
        await restarted.act(loveAction(run1Loved.id, true, "Updated from past review"));
        expect(restarted.view().modal?.kind).toBe("review");
        expect(checkpointPrototypes(run1Id).find((p) => p.id === run1Loved.id)).toMatchObject({
            loved: true,
            loveNote: "Updated from past review",
        });
        expect(db.select().from(t.features).where(eq(t.features.id, run1Id)).get()?.status).toBe("merged");
    });
});

describe("taste distillation and design rounds", () => {
    it("feeds currently loved prototypes and their notes to distillTaste, withdraws unloved ones, and informs later design rounds", async () => {
        const tastePrompts: string[] = [];
        const designSystems: string[] = [];
        const tasteStore = createTasteStore(db);

        const { orch } = makeDeps({
            tasteStore,
            onRun: async (call) => {
                if (call.role.startsWith("design:")) {
                    designSystems.push(call.system);
                    return undefined;
                }
                if (call.role === "distill-taste") {
                    tastePrompts.push(call.prompt);
                    const evidence = db
                        .select()
                        .from(t.decisions)
                        .all()
                        .find((d) => d.kind === "love-prototype" && call.prompt.includes(d.id) && call.prompt.includes("Generous whitespace"));
                    return ok({
                        notes: evidence
                            ? [
                                  {
                                      scope: { kind: "project", projectId: "p1" },
                                      text: "Prefer generous whitespace and left-aligned titles.",
                                      evidenceIds: [evidence.id],
                                  },
                              ]
                            : [],
                    });
                }
                return undefined;
            },
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Build dashboard" });

        const modal = designModal(orch);
        const picked = modal.prototypes[0]!;
        const lovedKept = modal.prototypes[1]!;
        const lovedWithdrawn = modal.prototypes[2]!;
        const reloved = modal.prototypes[3]!;

        // 1. Loved with note and kept loved
        await orch.act(loveAction(lovedKept.id, true, "Generous whitespace"));
        // 2. Loved with note then unloved -> must be withdrawn from distillTaste
        await orch.act(loveAction(lovedWithdrawn.id, true, "Neon rainbow borders"));
        await orch.act(loveAction(lovedWithdrawn.id, false));
        // 3. Loved with note, unloved, then re-loved -> note counts again
        await orch.act(loveAction(reloved.id, true, "Compact status pill"));
        await orch.act(loveAction(reloved.id, false));
        await orch.act(loveAction(reloved.id, true));

        await orch.act({ type: "pickPrototype", id: picked.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        await orch.act({ type: "pass" });

        expect(tastePrompts).toHaveLength(1);
        const prompt = tastePrompts[0]!;
        expect(prompt).toContain("love-prototype");
        expect(prompt).toContain("Generous whitespace");
        expect(prompt).toContain("Compact status pill");
        expect(prompt).not.toContain("Neon rainbow borders");

        expect(tasteStore.list({ projectId: "p1", workTypes: ["ui"] })).toContain(
            "Prefer generous whitespace and left-aligned titles.",
        );

        // Next feature's design round receives the distilled taste and generates unloved prototypes
        const countBefore = designSystems.length;
        await orch.act({ type: "start", prompt: "Build settings page" });
        expect(designSystems.length).toBeGreaterThan(countBefore);
        expect(designSystems.slice(countBefore).every((sys) => sys.includes("Prefer generous whitespace and left-aligned titles."))).toBe(true);
        expect(designModal(orch).prototypes.every((p) => !p.loved && !p.loveNote)).toBe(true);
    });

    it("keeps loves on retained prototypes across partial revisions (designTargets) and starts full new design rounds unloved", async () => {
        const { orch } = makeDeps();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const round1 = designModal(orch);
        const opusProto = round1.prototypes.find((p) => p.modelKey === "Opus")!;
        const hydrogenProto = round1.prototypes.find((p) => p.modelKey === "Hydrogen")!;

        await orch.act(loveAction(opusProto.id, true, "Opus note"));
        await orch.act(loveAction(hydrogenProto.id, true, "Keep this heart"));

        await orch.act({ type: "pickPrototype", id: opusProto.id });

        // Partial revision targeting only Opus
        const opusNode = orch.view().designModels.find((id) => id.toLowerCase().includes("opus"))!;
        await orch.act({ type: "sendBack", target: "design", nodes: [opusNode], chips: [], text: "Redo Opus only" });

        const round2 = designModal(orch);
        const retainedHydrogen = round2.prototypes.find((p) => p.id === hydrogenProto.id);
        expect(retainedHydrogen).toMatchObject({ loved: true, loveNote: "Keep this heart" });
        expect(round2.prototypes.filter((p) => p.modelKey === "Opus").every((p) => !p.loved && !p.loveNote)).toBe(true);

        // Full design revision clears/replaces all prototypes as unloved
        await orch.act({ type: "pickPrototype", id: round2.prototypes[0]!.id });
        await orch.act({ type: "sendBack", target: "design", nodes: [], chips: [], text: "Redo all designs" });

        const round3 = designModal(orch);
        expect(round3.prototypes.every((p) => !p.loved && !p.loveNote)).toBe(true);
    });
});

describe("save failure recovery", () => {
    it("reverts in-memory changes and sets loveError on the design modal when checkpointing fails", async () => {
        const { orch } = makeDeps();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const modal = designModal(orch);
        const p1 = modal.prototypes[0]!;
        const p2 = modal.prototypes[1]!;

        // Establish a saved baseline for p1
        await orch.act(loveAction(p1.id, true, "Saved baseline"));
        expect(designModal(orch).loveError).toBeUndefined();

        const raw = new Database(dbPath);
        try {
            raw.exec(`
                CREATE TRIGGER fail_features_update BEFORE UPDATE ON features
                BEGIN
                    SELECT RAISE(ABORT, 'disk full');
                END;
            `);

            // Failing to love p2 reverts p2 to unloved with no note and sets loveError
            await orch.act(loveAction(p2.id, true, "Unsaved note"));
            let afterFail = designModal(orch);
            expect(afterFail.loveError).toEqual(expect.any(String));
            expect(afterFail.loveError!.length).toBeGreaterThan(0);
            expect(afterFail.prototypes.find((p) => p.id === p2.id)?.loved).toBeFalsy();
            expect(afterFail.prototypes.find((p) => p.id === p2.id)?.loveNote).toBeUndefined();
            expect(afterFail.prototypes.find((p) => p.id === p1.id)).toMatchObject({ loved: true, loveNote: "Saved baseline" });

            // Failing to unlove p1 reverts p1 back to loved with its saved baseline note
            await orch.act(loveAction(p1.id, false));
            afterFail = designModal(orch);
            expect(afterFail.loveError).toEqual(expect.any(String));
            expect(afterFail.prototypes.find((p) => p.id === p1.id)).toMatchObject({ loved: true, loveNote: "Saved baseline" });

            raw.exec("DROP TRIGGER fail_features_update;");
        } finally {
            raw.close();
        }

        // Subsequent successful save clears loveError
        await orch.act(loveAction(p2.id, true, "Recovered note"));
        const recovered = designModal(orch);
        expect(recovered.loveError).toBeUndefined();
        expect(recovered.prototypes.find((p) => p.id === p2.id)).toMatchObject({ loved: true, loveNote: "Recovered note" });
    });
});

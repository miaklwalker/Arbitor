import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Action, Prototype, ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";
import { designIteratePrompt, singlePrototypesSchema } from "./prompts.ts";

type DesignModal = Extract<ViewState["modal"], { kind: "design" }>;

let root = "";
let repoDir = "";
let db: Db;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function ok(data: unknown, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-design-iterate-")));
    repoDir = path.join(root, "repo");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    gitSync(repoDir, ["init", "-b", "main"]);
    gitSync(repoDir, ["config", "user.name", "Test"]);
    gitSync(repoDir, ["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    await writeFile(path.join(repoDir, "src", "ui.tsx"), "export const ui = 1;\n");
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-m", "init"]);

    db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repoDir, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings)
        .values({ key: "stageConfigs", value: { design: ["Opus", "Hydrogen", "Sonnet"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now })
        .run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

interface HarnessOptions {
    designModels?: string[];
    onRun?: (call: AgentCall<any>) => Promise<AgentResult<any> | undefined> | AgentResult<any> | undefined;
}

function makeDeps(options: HarnessOptions = {}) {
    if (options.designModels) {
        db.update(t.settings)
            .set({ value: { design: options.designModels, spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: Date.now() })
            .where(eq(t.settings.key, "stageConfigs"))
            .run();
    }
    const calls: AgentCall<any>[] = [];
    const states: ViewState[] = [];
    let callSeq = 0;

    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            const custom = await options.onRun?.(call);
            if (custom) return custom;
            if (call.role === "work-type") return ok({ workTypes: ["ui"] });
            if (call.role.startsWith("design:")) {
                callSeq += 1;
                const isSingle = Boolean(
                    call.schema?.safeParse({ prototypes: [{ name: "a", pitch: "b", html: "<div/>" }] }).success,
                );
                const count = isSingle ? 1 : 3;
                return ok({
                    prototypes: Array.from({ length: count }, (_, idx) => ({
                        name: `${call.modelKey} R${callSeq}-${idx + 1}`,
                        pitch: `${call.modelKey} pitch ${callSeq}-${idx + 1}`,
                        html: `<section data-seq="${callSeq}" data-model="${call.modelKey}">${call.modelKey} ${callSeq}-${idx + 1}</section>`,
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
            throw new Error(`no fake for ${call.role}`);
        },
    } as unknown as AgentRuntime;

    const deps = {
        db,
        runtime,
        modelRouter: {
            rank: (_context: unknown, candidates: readonly string[]) => [...candidates],
            record: () => {},
        },
        tasteStore: { list: () => [], save: () => {} },
        workTypeClassifier: {
            prompt: () => ({ system: "classify", prompt: "idea" }),
            schema: z.object({ workTypes: z.array(z.string()) }),
        },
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

    return { orch: new Orchestrator(deps), deps, calls, states };
}

function designModal(orch: Orchestrator): DesignModal {
    const modal = orch.view().modal;
    if (modal?.kind !== "design") throw new Error(`Expected design modal, got ${modal?.kind ?? "null"}`);
    return modal;
}

describe("Design Arena round iteration contract and prompts", () => {
    it("exports singlePrototypesSchema expecting exactly 1 prototype and designIteratePrompt", () => {
        expect(typeof designIteratePrompt).toBe("function");

        expect(
            singlePrototypesSchema.safeParse({
                prototypes: [{ name: "Single Card", pitch: "Focused pitch", html: "<main>One</main>" }],
            }).success,
        ).toBe(true);

        expect(singlePrototypesSchema.safeParse({ prototypes: [] }).success).toBe(false);
        expect(
            singlePrototypesSchema.safeParse({
                prototypes: [
                    { name: "One", pitch: "P1", html: "<div/>" },
                    { name: "Two", pitch: "P2", html: "<div/>" },
                ],
            }).success,
        ).toBe(false);
        expect(
            singlePrototypesSchema.safeParse({
                prototypes: [
                    { name: "One", pitch: "P1", html: "<div/>" },
                    { name: "Two", pitch: "P2", html: "<div/>" },
                    { name: "Three", pitch: "P3", html: "<div/>" },
                ],
            }).success,
        ).toBe(false);
        expect(
            singlePrototypesSchema.safeParse({
                prototypes: [{ name: "Missing HTML", pitch: "P1" }],
            }).success,
        ).toBe(false);
    });

    it("populates round and designModels in showDesign() starting at round 1", async () => {
        const { orch } = makeDeps();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const modal = designModal(orch);
        expect(modal.round).toBe(1);
        expect(modal.designModels).toEqual(["Opus", "Hydrogen", "Sonnet"]);
        expect(modal.modelCount).toBe(3);
        expect(modal.prototypes).toHaveLength(9);
        expect(modal.busy).toBeUndefined();
        expect(modal.steerError).toBeUndefined();
    });
});

describe("Orchestrator iterateDesign handler", () => {
    it("remixes a staged prototype ('more') in-place: emits busy, queries every model for 1 prototype with taste/rejection signals, and replaces round cleanly", async () => {
        let releaseIteration: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => {
            releaseIteration = resolve;
        });
        let round2Started = false;

        const { orch, calls, states } = makeDeps({
            onRun: async (call) => {
                if (round2Started && call.role.startsWith("design:")) {
                    await gate;
                }
                return undefined;
            },
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const round1 = designModal(orch);
        const staged = round1.prototypes.find((p) => p.modelKey === "Opus")!;
        const lovedWithNote = round1.prototypes.find((p) => p.modelKey === "Hydrogen")!;
        const unloved = round1.prototypes.find((p) => p.modelKey === "Sonnet")!;
        const rejectedCard = round1.prototypes.find((p) => p.id !== staged.id && p.id !== lovedWithNote.id && p.id !== unloved.id)!;

        // Current-round taste signals: one active love with note, one withdrawn love
        await orch.act({ type: "lovePrototype", id: lovedWithNote.id, loved: true, note: "Keep airy card spacing" });
        await orch.act({ type: "lovePrototype", id: unloved.id, loved: true, note: "Avoid neon borders" });
        await orch.act({ type: "lovePrototype", id: unloved.id, loved: false });

        const callsBefore = calls.length;
        const statesBefore = states.length;
        round2Started = true;

        const action: Action = {
            type: "iterateDesign",
            mode: "more",
            protoId: staged.id,
            note: "Tighten header and keep left nav",
            rejected: [rejectedCard.id],
        };
        const pending = orch.act(action);

        // Wait a tick for async dispatch to reach runtime.run
        for (let i = 0; i < 50 && calls.length < callsBefore + 3; i++) {
            await new Promise((r) => setTimeout(r, 5));
        }

        // Modal stays open as "design" with busy indicator and existing round intact while in flight
        const inFlightStates = states.slice(statesBefore);
        expect(inFlightStates.every((s) => s.modal?.kind === "design")).toBe(true);
        const busyModal = designModal(orch);
        expect(busyModal.busy).toEqual({
            mode: "more",
            protoName: staged.name,
            note: "Tighten header and keep left nav",
        });
        expect(busyModal.steerError).toBeUndefined();
        expect(busyModal.round).toBe(1);
        expect(busyModal.prototypes).toHaveLength(9);

        // Every participating model in f.designModels is queried once with singlePrototypesSchema
        const iterCalls = calls.slice(callsBefore);
        expect(iterCalls).toHaveLength(3);
        expect(new Set(iterCalls.map((c) => c.modelKey))).toEqual(new Set(["Opus", "Hydrogen", "Sonnet"]));

        for (const call of iterCalls) {
            expect(call.schema?.safeParse({ prototypes: [{ name: "x", pitch: "y", html: "<div/>" }] }).success).toBe(true);
            expect(
                call.schema?.safeParse({
                    prototypes: [
                        { name: "x", pitch: "y", html: "<div/>" },
                        { name: "z", pitch: "w", html: "<div/>" },
                    ],
                }).success,
            ).toBe(false);

            const combined = `${call.system}\n${call.prompt}`;
            expect(combined).toContain(staged.name);
            expect(combined).toContain(staged.html);
            expect(combined).toContain("Tighten header and keep left nav");
            expect(combined).toContain(lovedWithNote.name);
            expect(combined).toContain("Keep airy card spacing");
            expect(combined).not.toContain("Avoid neon borders");
            expect(combined).toContain(rejectedCard.name);
        }

        releaseIteration?.();
        await pending;

        const round2 = designModal(orch);
        expect(orch.view().iteration).toBe(2);
        expect(round2.round).toBe(2);
        expect(round2.busy).toBeUndefined();
        expect(round2.steerError).toBeUndefined();
        expect(round2.designModels).toEqual(["Opus", "Hydrogen", "Sonnet"]);
        expect(round2.prototypes).toHaveLength(3);
        expect(new Set(round2.prototypes.map((p) => p.modelKey))).toEqual(new Set(["Opus", "Hydrogen", "Sonnet"]));
        expect(round2.prototypes.map((p) => p.tag)).toEqual(["01", "02", "03"]);
        expect(round2.prototypes.every((p) => !p.loved && !p.loveNote)).toBe(true);
        expect(round2.pickedProtoId).toBeUndefined();
    });

    it("discards batch ('none') with omitted note, adapts to non-3 model pools, and supports consecutive rounds", async () => {
        let releaseIter: (() => void) | undefined;
        let holdGate = false;
        const gate = new Promise<void>((resolve) => {
            releaseIter = resolve;
        });

        const { orch, calls } = makeDeps({
            designModels: ["Opus", "Hydrogen"],
            onRun: async (call) => {
                if (holdGate && call.role.startsWith("design:")) await gate;
                return undefined;
            },
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const round1 = designModal(orch);
        expect(round1.designModels).toEqual(["Opus", "Hydrogen"]);
        expect(round1.prototypes).toHaveLength(6);

        const rejected = [round1.prototypes[0]!.id, round1.prototypes[3]!.id];
        const callsBefore = calls.length;
        holdGate = true;

        const pending = orch.act({ type: "iterateDesign", mode: "none", rejected });
        for (let i = 0; i < 50 && calls.length < callsBefore + 2; i++) {
            await new Promise((r) => setTimeout(r, 5));
        }

        const busy = designModal(orch);
        expect(busy.busy).toEqual({ mode: "none", note: "" });
        expect(busy.round).toBe(1);

        const iterCalls = calls.slice(callsBefore);
        expect(iterCalls).toHaveLength(2);
        expect(new Set(iterCalls.map((c) => c.modelKey))).toEqual(new Set(["Opus", "Hydrogen"]));
        for (const call of iterCalls) {
            const combined = `${call.system}\n${call.prompt}`;
            expect(combined).toMatch(/discard|fresh|none/i);
            expect(combined).toContain(round1.prototypes[0]!.name);
            expect(combined).toContain(round1.prototypes[3]!.name);
        }

        releaseIter?.();
        await pending;
        holdGate = false;

        const round2 = designModal(orch);
        expect(round2.round).toBe(2);
        expect(orch.view().iteration).toBe(2);
        expect(round2.prototypes).toHaveLength(2);
        expect(round2.prototypes.map((p) => p.tag)).toEqual(["01", "02"]);
        expect(round2.busy).toBeUndefined();

        // Round 2 -> Round 3
        await orch.act({ type: "lovePrototype", id: round2.prototypes[0]!.id, loved: true, note: "R2 favorite" });
        const r3CallsBefore = calls.length;
        await orch.act({ type: "iterateDesign", mode: "more", protoId: round2.prototypes[1]!.id, note: "Refine R2" });

        const r3Calls = calls.slice(r3CallsBefore);
        expect(r3Calls).toHaveLength(2);
        for (const call of r3Calls) {
            expect(`${call.system}\n${call.prompt}`).toContain("R2 favorite");
            expect(`${call.system}\n${call.prompt}`).toContain("Refine R2");
        }

        const round3 = designModal(orch);
        expect(round3.round).toBe(3);
        expect(orch.view().iteration).toBe(3);
        expect(round3.prototypes).toHaveLength(2);
        expect(round3.prototypes.every((p) => !p.loved && !p.loveNote)).toBe(true);
    });

    it("preserves current round prototypes, iteration, loves, and feedback while setting steerError when all models fail, and recovers on retry", async () => {
        const seededProtos: Prototype[] = [
            { id: "p-1", tag: "01", name: "Alpha", pitch: "Pitch A", html: "<div>Alpha</div>", modelKey: "Opus", loved: true, loveNote: "Great hierarchy" },
            { id: "p-2", tag: "02", name: "Beta", pitch: "Pitch B", html: "<div>Beta</div>", modelKey: "Hydrogen" },
            { id: "p-3", tag: "03", name: "Gamma", pitch: "Pitch C", html: "<div>Gamma</div>", modelKey: "Sonnet" },
        ];

        db.insert(t.features)
            .values({
                id: "feat-fail-recover",
                projectId: "p1",
                idea: "Seeded feature",
                status: "waiting",
                stage: "design",
                iteration: 1,
                checkpoint: {
                    id: "feat-fail-recover",
                    projectId: "p1",
                    repo: repoDir,
                    baseBranch: "main",
                    idea: "Seeded feature",
                    stage: "design",
                    step: "waiting",
                    iteration: 1,
                    revisionFeedback: "Existing round feedback",
                    designModels: ["Opus", "Hydrogen", "Sonnet"],
                    prototypes: seededProtos,
                    tasks: [],
                    lit: ["idea", "d_Opus", "d_Hydrogen", "d_Sonnet"],
                },
            })
            .run();

        let shouldFailAll = true;
        const { orch, states } = makeDeps({
            onRun: async (call) => {
                if (call.role.startsWith("design:") && shouldFailAll) {
                    throw new Error(`${call.modelKey} unavailable`);
                }
                return undefined;
            },
        });

        await orch.init();
        const before = designModal(orch);
        expect(before.round).toBe(1);
        expect(before.revisionFeedback).toBe("Existing round feedback");

        const statesBefore = states.length;
        await orch.act({ type: "iterateDesign", mode: "more", protoId: "p-2", note: "Try sharper contrast" });

        // Modal must stay "design" (never replaced by error modal or closed)
        const emittedModals = states.slice(statesBefore).map((s) => s.modal?.kind);
        expect(emittedModals.every((k) => k === "design")).toBe(true);

        const afterFail = designModal(orch);
        expect(afterFail.busy).toBeUndefined();
        expect(afterFail.steerError).toEqual(expect.any(String));
        expect(afterFail.steerError!.length).toBeGreaterThan(0);
        expect(afterFail.round).toBe(1);
        expect(orch.view().iteration).toBe(1);
        expect(afterFail.revisionFeedback).toBe("Existing round feedback");
        expect(afterFail.prototypes).toEqual(seededProtos);

        // Retry succeeds: clears steerError and busy, advances round
        shouldFailAll = false;
        await orch.act({ type: "iterateDesign", mode: "more", protoId: "p-2", note: "Try sharper contrast" });

        const recovered = designModal(orch);
        expect(recovered.busy).toBeUndefined();
        expect(recovered.steerError).toBeUndefined();
        expect(recovered.round).toBe(2);
        expect(orch.view().iteration).toBe(2);
        expect(recovered.prototypes).toHaveLength(3);
        expect(recovered.prototypes.every((p) => !p.loved && !p.loveNote)).toBe(true);
    });

    it("advances with remaining models when only a subset of models fails during iterateDesign", async () => {
        let round2 = false;
        const { orch } = makeDeps({
            onRun: async (call) => {
                if (round2 && call.role === "design:Sonnet") {
                    throw new Error("Sonnet malformed output");
                }
                return undefined;
            },
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        round2 = true;

        await orch.act({ type: "iterateDesign", mode: "none", note: "Simpler layout" });

        const modal = designModal(orch);
        expect(modal.round).toBe(2);
        expect(modal.busy).toBeUndefined();
        expect(modal.steerError).toBeUndefined();
        expect(modal.prototypes).toHaveLength(2);
        expect(new Set(modal.prototypes.map((p) => p.modelKey))).toEqual(new Set(["Opus", "Hydrogen"]));
        expect(modal.failedModels).toEqual(["Sonnet"]);
    });

    it("persists iterated round across restart and allows picking a new-round prototype to advance to Behavior", async () => {
        const first = makeDeps();
        await first.orch.init();
        await first.orch.act({ type: "start", prompt: "Show runs" });

        const round1 = designModal(first.orch);
        await first.orch.act({ type: "iterateDesign", mode: "more", protoId: round1.prototypes[0]!.id, note: "Bigger charts" });

        const round2 = designModal(first.orch);
        expect(round2.round).toBe(2);
        expect(round2.prototypes).toHaveLength(3);

        // Restart Orchestrator against the same database
        const second = makeDeps();
        await second.orch.init();

        const restored = designModal(second.orch);
        expect(second.orch.view().iteration).toBe(2);
        expect(restored.round).toBe(2);
        expect(restored.prototypes).toEqual(round2.prototypes);

        const picked = restored.prototypes[1]!;
        await second.orch.act({ type: "pickPrototype", id: picked.id });
        expect(second.orch.view().stage).toBe("spec");
        expect(second.orch.view().modal?.kind).toBe("spec");
        const behaviorCall = second.calls.find((c) => c.role === "behavior")!;
        expect(`${behaviorCall.system}\n${behaviorCall.prompt}`).toContain(picked.html);
    });

    it("ignores iterateDesign before a feature starts or outside the design stage", async () => {
        const { orch, calls } = makeDeps();
        await orch.init();

        await orch.act({ type: "iterateDesign", mode: "none" });
        expect(calls).toHaveLength(0);
        expect(orch.view().modal?.kind).not.toBe("design");

        await orch.act({ type: "start", prompt: "Show runs" });
        const round1 = designModal(orch);
        await orch.act({ type: "pickPrototype", id: round1.prototypes[0]!.id });
        expect(orch.view().stage).toBe("spec");

        const callsAtSpec = calls.length;
        await orch.act({ type: "iterateDesign", mode: "more", protoId: round1.prototypes[0]!.id });
        expect(calls).toHaveLength(callsAtSpec);
        expect(orch.view().stage).toBe("spec");
        expect(orch.view().modal?.kind).toBe("spec");
    });
});

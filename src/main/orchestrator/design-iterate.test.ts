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
        expect(modal.liveRound).toBe(1);
        expect(modal.rounds).toMatchObject([{ round: 1, reason: "Initial batch", prototypes: modal.prototypes }]);
        expect(modal.prototypes).toHaveLength(9);
        expect(modal.busy).toBeUndefined();
        expect(modal.steerError).toBeUndefined();
    });
});

describe("Orchestrator iterateDesign handler", () => {
    it("remixes a staged prototype ('more') in-place: emits busy, queries every model for 1 prototype with taste/rejection signals, and preserves the earlier round", async () => {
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

        const archived = structuredClone(designModal(orch).prototypes);
        const callsBefore = calls.length;
        const statesBefore = states.length;
        round2Started = true;

        const action: Action = {
            type: "iterateDesign",
            mode: "more",
            protoId: staged.id,
            note: "  Tighten header and keep left nav  ",
            rejected: [rejectedCard.id],
        };
        const pending = orch.act(action);

        try {
            await expect.poll(() => calls.length).toBe(callsBefore + 3);

            const inFlightStates = states.slice(statesBefore);
            expect(inFlightStates.every((s) => s.modal?.kind === "design")).toBe(true);
            expect(inFlightStates.map((s) => s.modal)).toContainEqual(expect.objectContaining({
                kind: "design", liveRound: 2, prototypes: [],
                rounds: expect.arrayContaining([expect.objectContaining({ round: 2, pending: true })]),
            }));
            const busyModal = designModal(orch);
            expect(busyModal.busy).toMatchObject({ mode: "more", protoName: staged.name });
            expect(busyModal.steerError).toBeUndefined();
            expect(busyModal.liveRound).toBe(2);
            expect(busyModal.prototypes).toEqual([]);
            expect(busyModal.rounds).toMatchObject([
                { round: 1, reason: "Initial batch", prototypes: archived },
                { round: 2, reason: `Remixed "${staged.name}" · Tighten header and keep left nav`, pending: true, prototypes: [] },
            ]);

            await orch.act({ type: "pickPrototype", id: staged.id });
            expect(orch.view().stage).toBe("design");
            expect(designModal(orch).pickedProtoId).toBeUndefined();

            await orch.act({ type: "lovePrototype", id: staged.id, loved: true, note: "Loved while generating" });
            expect(designModal(orch).rounds?.[0]?.prototypes.find((p) => p.id === staged.id))
                .toMatchObject({ loved: true, loveNote: "Loved while generating" });
            expect(designModal(orch).rounds?.[1]?.pending).toBe(true);
        } finally {
            releaseIteration?.();
            await pending;
        }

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
        expect(round2.rounds?.[0]?.prototypes).toEqual(archived.map((p) =>
            p.id === staged.id ? { ...p, loved: true, loveNote: "Loved while generating" } : p,
        ));
        expect(round2.rounds?.[0]?.sourceIds).toEqual([staged.id]);
        expect(round2.rounds?.[1]?.sourceIds ?? []).toEqual([]);
        expect(round2.rounds?.[1]?.pending).toBeFalsy();
        expect(round2.rounds?.[1]?.prototypes).toEqual(round2.prototypes);
    });

    it("numbers remixes of archived candidates after Live and uses only Live for None of these", async () => {
        const { orch, calls } = makeDeps({ designModels: ["Opus", "Hydrogen"] });
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const initial = structuredClone(designModal(orch).prototypes);
        const [source, favorite] = initial;
        await orch.act({ type: "iterateDesign", mode: "none" });
        const round2 = designModal(orch);
        expect(round2.prototypes).toHaveLength(2);
        expect(round2.designModels).toEqual(["Opus", "Hydrogen"]);

        const note = "Keep the archived card's typography";
        await orch.act({ type: "lovePrototype", id: favorite!.id, loved: true, note });
        const callsBeforeRemix = calls.length;
        await orch.act({ type: "iterateDesign", mode: "more", protoId: source!.id, note: "   " });
        const remixCalls = calls.slice(callsBeforeRemix);
        expect(remixCalls.map((call) => call.modelKey).sort()).toEqual(["Hydrogen", "Opus"]);
        for (const call of remixCalls) {
            const prompt = `${call.system}\n${call.prompt}`;
            expect(prompt).toContain(source!.html);
            expect(prompt).toContain(favorite!.name);
            expect(prompt).toContain(note);
        }

        const round3 = designModal(orch);
        expect(round3.liveRound).toBe(3);
        expect(round3.rounds).toMatchObject([
            { round: 1, reason: "Initial batch", sourceIds: [source!.id] },
            { round: 2, reason: 'After "None of these"', prototypes: round2.prototypes },
            { round: 3, reason: `Remixed "${source!.name}"`, prototypes: round3.prototypes },
        ]);
        expect(round3.rounds?.[0]?.prototypes).toEqual(initial.map((p) =>
            p.id === favorite!.id ? { ...p, loved: true, loveNote: note } : p,
        ));

        await orch.act({ type: "lovePrototype", id: favorite!.id, loved: false });
        expect(designModal(orch).rounds?.[0]?.prototypes.find((p) => p.id === favorite!.id)?.loved).toBe(false);

        const callsBeforeNone = calls.length;
        await orch.act({
            type: "iterateDesign", mode: "none", note: "  Try a denser layout  ",
            rejected: [source!.id, ...round3.prototypes.map((p) => p.id)],
        });
        const noneCalls = calls.slice(callsBeforeNone);
        expect(noneCalls).toHaveLength(2);
        for (const call of noneCalls) {
            const prompt = `${call.system}\n${call.prompt}`;
            for (const live of round3.prototypes) expect(prompt).toContain(live.name);
            expect(prompt).not.toContain(source!.name);
            expect(prompt).not.toContain(note);
        }
        const round4 = designModal(orch);
        expect(round4.liveRound).toBe(4);
        expect(round4.rounds?.at(-1)).toMatchObject({ round: 4, reason: 'After "None of these" · Try a denser layout' });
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
        expect(before.liveRound).toBe(1);
        expect(before.rounds).toMatchObject([{ round: 1, reason: "Initial batch", prototypes: seededProtos }]);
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
        expect(afterFail.liveRound).toBe(1);
        expect(afterFail.rounds).toHaveLength(1);
        expect(afterFail.rounds?.[0]?.prototypes).toEqual(seededProtos);
        expect(afterFail.rounds?.[0]?.pending).toBeFalsy();
        expect(orch.view().iteration).toBe(1);
        expect(afterFail.revisionFeedback).toBe("Existing round feedback");
        expect(afterFail.prototypes).toEqual(seededProtos);

        // Retry succeeds: clears steerError and busy, advances round
        shouldFailAll = false;
        await orch.act({ type: "iterateDesign", mode: "more", protoId: "p-2", note: "Try sharper contrast" });

        const recovered = designModal(orch);
        expect(recovered.busy).toBeUndefined();
        expect(recovered.steerError).toBeUndefined();
        expect(recovered.liveRound).toBe(2);
        expect(recovered.rounds?.map((round) => round.round)).toEqual([1, 2]);
        expect(orch.view().iteration).toBe(2);
        expect(recovered.prototypes).toHaveLength(3);
        expect(recovered.prototypes.every((p) => !p.loved && !p.loveNote)).toBe(true);

        const recoveredHistory = structuredClone(recovered.rounds);
        shouldFailAll = true;
        await orch.act({ type: "iterateDesign", mode: "none" });
        const failedAgain = designModal(orch);
        expect(failedAgain.liveRound).toBe(2);
        expect(failedAgain.rounds).toEqual(recoveredHistory);
        expect(failedAgain.prototypes).toEqual(recovered.prototypes);
        expect(failedAgain.steerError).toEqual(expect.any(String));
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
        const initial = structuredClone(designModal(orch).prototypes);
        round2 = true;

        await orch.act({ type: "iterateDesign", mode: "none", note: "Simpler layout" });

        const modal = designModal(orch);
        expect(modal.round).toBe(2);
        expect(modal.busy).toBeUndefined();
        expect(modal.steerError).toBeUndefined();
        expect(modal.prototypes).toHaveLength(2);
        expect(new Set(modal.prototypes.map((p) => p.modelKey))).toEqual(new Set(["Opus", "Hydrogen"]));
        expect(modal.failedModels).toEqual(["Sonnet"]);
        expect(modal.rounds).toHaveLength(2);
        expect(modal.rounds?.[0]?.prototypes).toEqual(initial);
        expect(modal.rounds?.[1]).toMatchObject({ round: 2, failedModels: ["Sonnet"], prototypes: modal.prototypes });
        expect(modal.rounds?.[1]?.pending).toBeFalsy();
    });

    it("restores history and carries an archived pick and archived love through the rest of the run", async () => {
        const first = makeDeps();
        await first.orch.init();
        await first.orch.act({ type: "start", prompt: "Show runs" });

        const round1 = designModal(first.orch);
        await first.orch.act({ type: "iterateDesign", mode: "more", protoId: round1.prototypes[0]!.id, note: "Bigger charts" });
        await first.orch.act({ type: "iterateDesign", mode: "none" });

        const picked = round1.prototypes[0]!;
        const live = designModal(first.orch).prototypes[0]!;
        await first.orch.act({ type: "lovePrototype", id: picked.id, loved: true, note: "Archived favorite" });
        await first.orch.act({ type: "lovePrototype", id: live.id, loved: true, note: "Live favorite" });
        const beforeRestart = designModal(first.orch);
        expect(beforeRestart.rounds?.map((round) => round.round)).toEqual([1, 2, 3]);
        expect(beforeRestart.rounds?.[0]?.prototypes[0]).toMatchObject({ id: picked.id, loved: true, loveNote: "Archived favorite" });
        expect(beforeRestart.rounds?.[2]?.prototypes).toEqual(beforeRestart.prototypes);
        expect(beforeRestart.prototypes[0]).toMatchObject({ id: live.id, loved: true, loveNote: "Live favorite" });

        // Restart Orchestrator against the same database
        const second = makeDeps();
        await second.orch.init();

        const restored = designModal(second.orch);
        expect(second.orch.view().iteration).toBe(3);
        expect(restored.liveRound).toBe(3);
        expect(restored.rounds).toEqual(beforeRestart.rounds);
        expect(restored.prototypes).toEqual(beforeRestart.prototypes);

        await second.orch.act({ type: "pickPrototype", id: picked.id });
        expect(second.orch.view().stage).toBe("spec");
        expect(second.orch.view().modal?.kind).toBe("spec");
        const saved = db.select().from(t.features).where(eq(t.features.id, second.orch.view().featureId!)).get();
        expect(saved?.checkpoint).toMatchObject({ pickedProtoId: picked.id });
        const behaviorCall = second.calls.find((c) => c.role === "behavior")!;
        expect(`${behaviorCall.system}\n${behaviorCall.prompt}`).toContain(picked.html);

        await second.orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(second.orch.view().modal?.kind).toBe("review");
        for (const role of ["split", "build:", "verify:"]) {
            const stageCalls = second.calls.filter((call) => call.role.startsWith(role));
            expect(stageCalls.length).toBeGreaterThan(0);
            for (const call of stageCalls) {
                expect(`${call.system}\n${call.prompt}`).toContain(picked.html);
            }
        }

        await second.orch.act({ type: "pass" });
        const tasteCall = second.calls.find((call) => call.role === "distill-taste");
        expect(tasteCall?.prompt).toContain("Archived favorite");
        expect(tasteCall?.prompt).toContain("Live favorite");
    });

    it("keeps targeted runDesign revisions within the initial batch", async () => {
        const { orch } = makeDeps();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });

        const initial = designModal(orch);
        const picked = initial.prototypes.find((p) => p.modelKey === "Opus")!;
        const retained = initial.prototypes
            .filter((p) => p.modelKey === "Hydrogen")
            .map(({ id, name, pitch, html, modelKey }) => ({ id, name, pitch, html, modelKey }));
        await orch.act({ type: "pickPrototype", id: picked.id });
        const opusNode = orch.view().designModels.find((id) => id.toLowerCase().includes("opus"))!;
        await orch.act({ type: "sendBack", target: "design", nodes: [opusNode], chips: [], text: "Redo Opus only" });

        const revised = designModal(orch);
        expect(revised.liveRound).toBe(1);
        expect(revised.rounds).toMatchObject([{ round: 1, reason: "Initial batch", prototypes: revised.prototypes }]);
        expect(revised.prototypes.filter((p) => p.modelKey === "Hydrogen")).toMatchObject(retained);
        expect(revised.prototypes.some((p) => p.modelKey === "Opus" && p.html !== picked.html)).toBe(true);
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

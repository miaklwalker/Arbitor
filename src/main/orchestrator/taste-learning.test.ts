import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { buildPromptVariantId, type ComparableRunOutcome, type PromptCandidate } from "../prompt-gardener/index.ts";
import type { RoutingObservation } from "./learning.ts";
import { Orchestrator, preferenceFor } from "./orchestrator.ts";
import { evaluateExperiment, gardenerDue } from "./prompt-experiments.ts";

let root = "";
let repoDir = "";
let db: Db;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-taste-")));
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
    db.insert(t.settings).values({ key: "stageConfigs", value: { design: ["Opus", "Hydrogen", "Sonnet"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now }).run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

const TASTE = "Prefer roomy cards over dense tables.";

function ok(data: unknown, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

function harness() {
    const calls: AgentCall<any>[] = [];
    const observations: RoutingObservation[] = [];
    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            if (call.role.startsWith("design:")) {
                return ok({ prototypes: [1, 2, 3].map((n) => ({ name: `${call.modelKey} ${n}`, pitch: `pitch ${n}`, html: `<div>${n}</div>` })) });
            }
            if (call.role === "behavior") {
                return ok({ spec: "Build UI", decision: { question: "Esc", options: [{ label: "Close", summary: "Closes", html: "<div/>" }, { label: "Keep", summary: "Keeps", html: "<div/>" }] } });
            }
            if (call.role === "split") return ok({ testCommand: "npm test", tasks: [{ title: "UI", description: "UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }] });
            if (call.role.startsWith("build:") || call.role.startsWith("test:")) {
                const file = call.role.startsWith("build:") ? "src/ui.tsx" : "src/ui.test.tsx";
                await writeFile(path.join(call.cwd, file), `// ${call.role}\n`);
                return ok(undefined, `${call.role}-session`);
            }
            if (call.role.startsWith("verify:")) return ok({ verdict: "pass", findings: [], summary: "ok" });
            throw new Error(`no fake for ${call.role}`);
        },
    } as unknown as AgentRuntime;
    const orch = new Orchestrator({
        db, runtime,
        modelRouter: {
            rank: (_context, candidates) => [...candidates],
            record: (batch) => { observations.push(...batch); },
            // A stand-in for the learned weights: share of recorded wins, 0.5 when unseen.
            weights: (context, candidates) => Object.fromEntries(candidates.map((key) => {
                const seen = observations.filter((o) => o.stage === context.stage && o.modelKey === key);
                return [key, seen.length ? (seen.filter((o) => o.outcome === "win").length + 0.5) / (seen.length + 1) : 0.5];
            })),
        },
        tasteStore: { list: () => [TASTE], save: () => {} },
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: () => {},
        pickProject: async () => repoDir,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
    });
    return { orch, calls, observations };
}

describe("No on a prototype card", () => {
    it("counts against the rejected model on pick, credits the picked model, and leaves ignored models alone", async () => {
        const { orch, observations } = harness();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        const byModel = (key: string) => modal.prototypes.filter((p) => p.modelKey === key);
        const picked = byModel("Hydrogen")[0]!;
        // No to two Opus cards and a sibling Hydrogen card; Sonnet's cards are left alone.
        const rejected = [byModel("Opus")[0]!.id, byModel("Opus")[1]!.id, byModel("Hydrogen")[1]!.id];
        await orch.act({ type: "pickPrototype", id: picked.id, rejected });

        const design = observations.filter((o) => o.stage === "design").map(({ modelKey, outcome }) => ({ modelKey, outcome }));
        // The canvas is told what routing learned, refreshed after the choice.
        expect(orch.view().routeWeights?.design).toEqual({ Opus: 0.25, Hydrogen: 0.75, Sonnet: 0.5 });
        expect(design).toEqual([
            { modelKey: "Hydrogen", outcome: "win" },
            { modelKey: "Opus", outcome: "loss" },
        ]);
        const decision = db.select().from(t.decisions).all().find((d) => d.kind === "pick-prototype")!;
        expect((decision.data as { rejected: Array<{ id: string; modelKey: string }> }).rejected.map((r) => r.modelKey).sort())
            .toEqual(["Hydrogen", "Opus", "Opus"]);
    });

    it("records no routing win when the arena offered only one model", async () => {
        db.update(t.settings).set({ value: { design: ["Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] } }).where(eq(t.settings.key, "stageConfigs")).run();
        const { orch, observations } = harness();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: modal.prototypes[0]!.id, rejected: [modal.prototypes[1]!.id] });
        expect(observations.filter((o) => o.stage === "design")).toEqual([]);
    });
});

describe("taste notes and automatic wins", () => {
    it("gives Split, Build and Test your taste notes and credits no model for passing", async () => {
        const { orch, calls, observations } = harness();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().modal).toMatchObject({ kind: "review" });

        for (const role of ["split", "build:t1", "test:t1"]) {
            expect(calls.find((c) => c.role === role)?.system).toContain(TASTE);
        }
        expect(observations.filter((o) => (o.stage === "build" || o.stage === "test") && o.outcome === "win")).toEqual([]);
    });
});

describe("prompt gardener scores your reactions", () => {
    it("scores a stage 0 when you sent work back to it, and Design by the share of cards you didn't reject", () => {
        expect(preferenceFor("design", { sentBackTo: new Set(), pick: { shown: 9, rejected: 3 } }).preference).toBeCloseTo(2 / 3);
        expect(preferenceFor("design", { sentBackTo: new Set(["design"]), pick: { shown: 9, rejected: 0 } })).toEqual({ preference: 0 });
        expect(preferenceFor("design", { sentBackTo: new Set() })).toEqual({});
        expect(preferenceFor("spec", { sentBackTo: new Set(["spec"]) })).toEqual({ preference: 0 });
        expect(preferenceFor("build", { sentBackTo: new Set(["parallel"]) })).toEqual({ preference: 0 });
        expect(preferenceFor("test", { sentBackTo: new Set(["design"]) })).toEqual({ preference: 1 });
    });

    function variant(version: number, text: string): PromptCandidate {
        return { id: buildPromptVariantId("design", version, text), stage: "design", version, parentId: null, text, status: "active", rationale: "", evidenceIds: [], createdAt: version };
    }

    function outcomes(variantId: string, preference: number, prefix: string): ComparableRunOutcome[] {
        return Array.from({ length: 4 }, (_, i) => ({
            runId: `${prefix}-${i}`, featureId: `${prefix}-${i}`, stage: "design" as const, promptVariantId: variantId,
            modelKey: "Hydrogen", workTypes: [], firstPassVerify: true, finalAccepted: true, verifyLoops: 0, preference, at: i,
        }));
    }

    it("promotes a challenger you like more after 4 runs each, with verification unchanged", () => {
        const active = variant(1, "");
        const challenger = { ...variant(2, "Favor roomy layouts."), status: "challenger" as const };
        const next = evaluateExperiment({ active, challenger }, [...outcomes(active.id, 0.5, "a"), ...outcomes(challenger.id, 0.9, "c")]);
        expect(next.active.id).toBe(challenger.id);
        expect(next.parent?.id).toBe(active.id);
    });

    it("retires a challenger you like less", () => {
        const active = variant(1, "");
        const challenger = { ...variant(2, "Dense tables everywhere."), status: "challenger" as const };
        const next = evaluateExperiment({ active, challenger }, [...outcomes(active.id, 0.9, "a"), ...outcomes(challenger.id, 0.4, "c")]);
        expect(next.active.id).toBe(active.id);
        expect(next.challenger).toBeUndefined();
    });

    it("proposes after every 3 merged runs", () => {
        expect(gardenerDue({ stages: {}, lastAttemptAt: 0 }, 2)).toBe(false);
        expect(gardenerDue({ stages: {}, lastAttemptAt: 0 }, 3)).toBe(true);
    });
});

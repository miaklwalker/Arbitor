import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { type AgentCall, type AgentResult, type AgentRuntime, QuotaError } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { fakeClock } from "./fake-clock.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let db: Db;

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-design-partial-")));
    repoDir = path.join(root, "repo");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    const git = (args: string[]) => execFileSync("git", args, { cwd: repoDir });
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    await writeFile(path.join(repoDir, "src", "ui.tsx"), "export const ui = 1;\n");
    git(["add", "-A"]);
    git(["commit", "-m", "init"]);
    db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repoDir, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings).values({ key: "stageConfigs", value: { design: ["Hydrogen", "Opus", "Sonnet"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now }).run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

function ok(data: unknown, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

const WORKING = new Set(["Hydrogen", "Opus"]);

/** Hydrogen and Opus always design; every other model fails the way `failure` says until `healed`. */
function harness(failure: "error" | "quota", clock = fakeClock(Date.now())) {
    const calls: AgentCall<any>[] = [];
    const state = { healed: false };
    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            if (call.role === "work-type") return ok({ workTypes: ["ui"] });
            if (call.role.startsWith("design:")) {
                const key = call.role.slice("design:".length);
                if (!WORKING.has(key) && !state.healed) {
                    if (failure === "quota") throw new QuotaError(key, "You're out of usage. Resets in 10m.");
                    throw new Error(`${key} returned malformed JSON`);
                }
                return ok({ prototypes: [1, 2, 3].map((n) => ({ name: `${key} ${n}`, pitch: "p", html: "<div/>" })) });
            }
            throw new Error(`no fake for ${call.role}`);
        },
    } as unknown as AgentRuntime;
    const orch = new Orchestrator({
        db, runtime, clock,
        tasteStore: { list: () => [], save: () => {} },
        workTypeClassifier: { prompt: () => ({ system: "classify", prompt: "idea" }), schema: z.object({ workTypes: z.array(z.string()) }) },
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: () => {},
        pickProject: async () => repoDir,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
    });
    return { orch, calls, state, clock };
}

const untilDesign = async (orch: Orchestrator) => {
    for (let i = 0; i < 100 && orch.view().modal?.kind !== "design"; i++) await new Promise((r) => setTimeout(r, 20));
};

const designRuns = (calls: AgentCall<any>[], key: string) => calls.filter((c) => c.role === `design:${key}`).length;
type Design = Extract<ViewState["modal"], { kind: "design" }>;

describe("Design Arena when one model fails", () => {
    it("shows the other models' prototypes instead of failing the whole arena", async () => {
        const { orch, calls } = harness("error");
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        const modal = orch.view().modal as Design;
        expect(modal.kind).toBe("design");
        expect(new Set(modal.prototypes.map((p) => p.modelKey))).toEqual(new Set(["Hydrogen", "Opus"]));
        expect(modal.failedModels).toEqual(["Sonnet"]);
        expect(designRuns(calls, "Hydrogen")).toBe(1);
        expect(designRuns(calls, "Opus")).toBe(1);
    });

    it("after a usage pause, reruns only the model that didn't finish", async () => {
        const { orch, calls, state, clock } = harness("quota");
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        expect(orch.view().modal?.kind).toBe("error");
        state.healed = true;
        clock.advance(11 * 60_000);
        await untilDesign(orch);
        const modal = orch.view().modal as Design;
        expect(modal.kind).toBe("design");
        expect(modal.failedModels).toBeUndefined();
        expect(modal.prototypes).toHaveLength(9);
        expect(designRuns(calls, "Hydrogen")).toBe(1);
        expect(designRuns(calls, "Opus")).toBe(1);
        // Sonnet's slot had moved to its fallback before the pause; only that one model ran again.
        expect(calls.map((c) => c.role)).toEqual(["work-type", "design:Hydrogen", "design:Opus", "design:Sonnet", "design:Muse Wonder", "design:Muse Spark", "design:GPT-6.2 Sol", "design:GPT-6.2 Sol"]);
    });

    it("keeps finished prototypes across a restart while paused", async () => {
        const first = harness("quota");
        await first.orch.init();
        await first.orch.act({ type: "start", prompt: "Show runs" });
        expect(first.orch.view().modal?.kind).toBe("error");
        first.orch.dispose();
        const after = harness("quota", first.clock);
        after.state.healed = true;
        await after.orch.init();
        after.clock.advance(11 * 60_000);
        await untilDesign(after.orch);
        const modal = after.orch.view().modal as Design;
        expect(modal.prototypes).toHaveLength(9);
        expect(after.calls.map((c) => c.role)).toEqual(["design:GPT-6.2 Sol"]);
    });
});

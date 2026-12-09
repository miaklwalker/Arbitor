import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_META_MODELS, type ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let db: Db;

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-meta-")));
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
    db.insert(t.settings).values({ key: "stageConfigs", value: { design: ["Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now }).run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

function ok(data: unknown, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

function harness() {
    const calls: AgentCall<any>[] = [];
    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            if (call.role === "work-type") return ok({ workTypes: ["ui"] });
            if (call.role.startsWith("design:")) return ok({ prototypes: [1, 2, 3].map((n) => ({ name: `P${n}`, pitch: "p", html: "<div/>" })) });
            if (call.role === "behavior") {
                return ok({ spec: "UI", decision: { question: "Esc", options: [{ label: "Close", summary: "c", html: "<div/>" }, { label: "Keep", summary: "k", html: "<div/>" }] } });
            }
            if (call.role === "split") return ok({ testCommand: "npm test", tasks: [{ title: "UI", description: "UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }] });
            if (call.role.startsWith("build:") || call.role.startsWith("test:")) {
                await writeFile(path.join(call.cwd, call.role.startsWith("build:") ? "src/ui.tsx" : "src/ui.test.tsx"), `// ${call.role}\n`);
                return ok(undefined, `${call.role}-s`);
            }
            if (call.role.startsWith("verify:")) return ok({ verdict: "pass", findings: [], summary: "ok" });
            if (call.role === "taste-review") return ok({ summary: "fits", findings: [] });
            if (call.role === "review-choices") return ok({ chips: ["Tighter"], reflections: ["Keep it"] });
            throw new Error(`no fake for ${call.role}`);
        },
    } as unknown as AgentRuntime;
    const orch = new Orchestrator({
        db, runtime,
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
    return { orch, calls };
}

const modelOf = (calls: AgentCall<any>[], role: string) => calls.find((c) => c.role === role)?.modelKey;

describe("background models", () => {
    it("defaults to Opus, with the taste review on auto", async () => {
        const { orch } = harness();
        await orch.init();
        expect(orch.view().metaModels).toEqual(DEFAULT_META_MODELS);
    });

    it("saves your choices, ignores unknown models, and keeps them across a restart", async () => {
        const { orch } = harness();
        await orch.init();
        await orch.act({ type: "setMetaModels", configs: { workType: "Sonnet", distillTaste: "GPT-6.2 Sol", reviewChoices: "Nonexistent", suggestion: "auto" } });
        const expected = { ...DEFAULT_META_MODELS, workType: "Sonnet", distillTaste: "GPT-6.2 Sol" };
        expect(orch.view().metaModels).toEqual(expected);
        const { orch: restarted } = harness();
        await restarted.init();
        expect(restarted.view().metaModels).toEqual(expected);
    });

    it("runs each background job on its chosen model", async () => {
        const { orch, calls } = harness();
        await orch.init();
        await orch.act({ type: "setMetaModels", configs: { workType: "Sonnet", tasteReview: "GPT-6.2 Sol", reviewChoices: "Hydrogen" } });
        await orch.act({ type: "start", prompt: "Show runs" });
        const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().modal).toMatchObject({ kind: "review" });
        expect(modelOf(calls, "work-type")).toBe("Sonnet");
        expect(calls.find((c) => c.role === "work-type")?.label).toBe("Sonnet · classify work");
        expect(modelOf(calls, "taste-review")).toBe("GPT-6.2 Sol");
        expect(modelOf(calls, "review-choices")).toBe("Hydrogen");
    });

    it("falls back to Opus instead of skipping when the chosen model's provider is off", async () => {
        const { orch, calls } = harness();
        await orch.init();
        await orch.act({ type: "setMetaModels", configs: { workType: "GPT-6.2 Sol" } });
        await orch.act({ type: "setProviderEnabled", provider: "openai", enabled: false });
        await orch.act({ type: "start", prompt: "Show runs" });
        expect(modelOf(calls, "work-type")).toBe("Opus");
    });

    it("keeps auto for the taste review: the top-ranked Behavior model", async () => {
        const { orch, calls } = harness();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(modelOf(calls, "taste-review")).toBe("Hydrogen");
    });
});

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import type { PreviewRunner, PreviewState } from "../preview/runner.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let db: Db;

const PICKED = '<main class="picked-layout">logo flush left</main>';

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-design-")));
    repoDir = path.join(root, "repo");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    const git = (args: string[]) => execFileSync("git", args, { cwd: repoDir });
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok", dev: "vite" } }));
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

function fakePreview() {
    const starts: { cwd: string; command: string; url?: string; env: Record<string, string> }[] = [];
    let stops = 0;
    let current: PreviewState | null = null;
    const runner: PreviewRunner = {
        start(input) {
            starts.push(input);
            current = { status: "running", command: input.command, ...(input.url ? { url: input.url } : {}), log: "" };
        },
        async stop() {
            stops++;
            if (current) current = { ...current, status: "stopped" };
        },
        state: () => current,
    };
    return { runner, starts, stops: () => stops };
}

function harness(designNotes: string[] = []) {
    const calls: AgentCall<any>[] = [];
    const preview = fakePreview();
    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            if (call.role === "work-type") return ok({ workTypes: ["ui"] });
            if (call.role.startsWith("design:")) return ok({ prototypes: [PICKED, "<div>two</div>", "<div>three</div>"].map((html, n) => ({ name: `P${n + 1}`, pitch: "p", html })) });
            if (call.role === "behavior") {
                return ok({ spec: "UI", decision: { question: "Esc", options: [{ label: "Close", summary: "c", html: "<div/>" }, { label: "Keep", summary: "k", html: "<div/>" }] } });
            }
            if (call.role === "split") return ok({ testCommand: "npm test", tasks: [{ title: "UI", description: "UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }] });
            if (call.role.startsWith("build:") || call.role.startsWith("test:")) {
                await writeFile(path.join(call.cwd, call.role.startsWith("build:") ? "src/ui.tsx" : "src/ui.test.tsx"), `// ${call.role}\n`);
                return ok(undefined, `${call.role}-s`);
            }
            if (call.role.startsWith("verify:")) return ok({ verdict: "pass", findings: [], summary: "ok", designNotes });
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
        preview: preview.runner,
        log: () => {},
    });
    return { orch, calls, preview };
}

type Review = Extract<ViewState["modal"], { kind: "review" }>;

async function toReview(orch: Orchestrator): Promise<Review> {
    await orch.init();
    await orch.act({ type: "start", prompt: "Pin the logo left" });
    const design = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
    // Prototypes are shuffled for a blind arena: pick the one carrying PICKED.
    await orch.act({ type: "pickPrototype", id: design.prototypes.find((p) => p.html === PICKED)!.id });
    await orch.act({ type: "lockBehavior", optionId: "opt0" });
    // The preview is set up in the background once Review opens.
    for (let i = 0; i < 200 && (orch.view().modal as Review).preview?.status !== "running"; i++) await new Promise((r) => setTimeout(r, 10));
    return orch.view().modal as Review;
}

const promptOf = (calls: AgentCall<any>[], prefix: string) => calls.filter((c) => c.role.startsWith(prefix)).map((c) => `${c.system}\n${c.prompt}`).join("\n");

describe("the picked design reaches the stages that build and check the UI", () => {
    it("gives Split, Build and Verify the picked prototype, and keeps Test clean-room", async () => {
        const { orch, calls } = harness();
        await toReview(orch);
        expect(promptOf(calls, "split")).toContain(PICKED);
        expect(promptOf(calls, "build:")).toContain(PICKED);
        expect(promptOf(calls, "verify:")).toContain(PICKED);
        expect(promptOf(calls, "test:")).not.toContain(PICKED);
        expect(promptOf(calls, "behavior")).toContain("Record the prototype's visible layout");
    });

    it("shows Verify's design differences on the Review card without failing the run", async () => {
        const { orch } = harness(["The logo sits 32px in from the edge, not flush left."]);
        const review = await toReview(orch);
        expect(review.kind).toBe("review");
        expect(review.advisories).toContainEqual(expect.objectContaining({ stepId: "design-match", summary: "• The logo sits 32px in from the edge, not flush left." }));
    });

    it("leaves the design-match note off when the build matches", async () => {
        const { orch } = harness();
        const review = await toReview(orch);
        expect(review.advisories?.some((a) => a.stepId === "design-match")).toBe(false);
    });
});

describe("the live preview at Review", () => {
    it("runs the feature branch from its own worktree as soon as Review opens", async () => {
        const { orch, preview } = harness();
        const review = await toReview(orch);
        expect(preview.starts).toHaveLength(1);
        const start = preview.starts[0]!;
        expect(start.command).toMatch(/^npm run dev -- --port \d+$/);
        expect(start.url).toBe(`http://localhost:${start.env.PORT}`);
        expect(start.cwd).not.toBe(repoDir);
        expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: start.cwd }).toString().trim())
            .toBe(execFileSync("git", ["rev-parse", review.branch], { cwd: repoDir }).toString().trim());
        expect(review.preview).toMatchObject({ status: "running", command: "npm run dev -- --port {port}", detected: true, liveUrl: start.url });
    });

    it("saves an edited command for the project and restarts with it", async () => {
        const { orch, preview } = harness();
        await toReview(orch);
        await orch.act({ type: "preview.configure", command: "npm run storybook -- -p {port}", url: "http://127.0.0.1:{port}/" });
        expect(preview.starts).toHaveLength(2);
        expect(preview.starts[1]!.command).toMatch(/^npm run storybook -- -p \d+$/);
        const saved = db.select().from(t.projects).get()?.overrides as { preview?: unknown };
        expect(saved.preview).toEqual({ command: "npm run storybook -- -p {port}", url: "http://127.0.0.1:{port}/" });
        expect((orch.view().modal as Review).preview).toMatchObject({ detected: false });
    });

    it("stops the preview and removes its worktree on Pass", async () => {
        const { orch, preview } = harness();
        await toReview(orch);
        const dir = preview.starts[0]!.cwd;
        await orch.act({ type: "pass" });
        expect(preview.stops()).toBeGreaterThan(0);
        expect(existsSync(dir)).toBe(false);
    });
});

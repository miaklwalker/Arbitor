import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlowEvent, ViewState } from "#shared/contract.ts";
import { MAIN_FLOW_DRAFT } from "#shared/main-flow.ts";
import { DEFAULT_TRACKS } from "#shared/models.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import type { ModelRouter } from "./learning.ts";
import { taskBranches } from "./branches.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let scratchRoot = "";
let db: Db;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-sequential-")));
    repoDir = path.join(root, "repo");
    scratchRoot = path.join(root, "scratch");
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    gitSync(repoDir, ["init", "-b", "main"]);
    gitSync(repoDir, ["config", "user.name", "Test"]);
    gitSync(repoDir, ["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    await writeFile(path.join(repoDir, "src", "api.ts"), "export const api = 1;\n");
    await writeFile(path.join(repoDir, "src", "ui.tsx"), "export const ui = 'v1';\n");
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-m", "init"]);

    db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repoDir, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings).values({ key: "stageConfigs", value: { design: ["Opus"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now }).run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

const TWO_PARTS = [
    { title: "API", description: "API work", files: ["src/api.ts"], testFiles: ["src/api.test.ts"], testContract: "export const api: number" },
    { title: "UI", description: "UI work", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"], testContract: "export const ui: string" },
];

function ok<T>(data: T, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

interface Job {
    role: string;
    modelKey: string;
    prompt: string;
    cwd: string;
    resumeSessionId?: string | undefined;
    /** Build/Test jobs already running when this one started. */
    concurrent: string[];
}

/** A fake runtime that records every Build/Test job and which others were running alongside it. */
function harness(
    over: (call: AgentCall<any>, jobs: Job[]) => Promise<AgentResult<any> | undefined> = async () => undefined,
    modelRouter?: ModelRouter,
) {
    const jobs: Job[] = [];
    const running = new Set<string>();
    const flows: FlowEvent[] = [];
    let session = 0;
    const handler = async (call: AgentCall<any>): Promise<AgentResult<any>> => {
        const worker = call.role.startsWith("build:") || call.role.startsWith("test:");
        if (worker) {
            jobs.push({ role: call.role, modelKey: call.modelKey, prompt: call.prompt, cwd: call.cwd, resumeSessionId: call.resumeSessionId, concurrent: [...running] });
            running.add(call.role);
        }
        try {
            const custom = await over(call, jobs);
            if (custom) return custom;
            if (call.role.startsWith("design:")) {
                return ok({ prototypes: [1, 2, 3].map((n) => ({ name: `P${n}`, pitch: "p", html: `<div>${n}</div>` })) });
            }
            if (call.role === "behavior") {
                return ok({ spec: "Build API and UI", decision: { question: "Esc rule", options: [{ label: "Close", summary: "Closes", html: "<div/>" }, { label: "Keep", summary: "Keeps", html: "<div/>" }] } });
            }
            if (call.role === "split") return ok({ testCommand: "npm test", tasks: TWO_PARTS });
            if (worker) {
                // Let a sibling job start if the scheduler would allow one.
                await new Promise((r) => setTimeout(r, 20));
                const [track, id] = call.role.split(":") as [string, string];
                const file = track === "build"
                    ? (id.endsWith("t1") ? "src/api.ts" : "src/ui.tsx")
                    : (id.endsWith("t1") ? "src/api.test.ts" : "src/ui.test.tsx");
                const n = jobs.filter((j) => j.role === call.role).length;
                await writeFile(path.join(call.cwd, file), `// ${call.role} #${n}\n`);
                return ok(undefined, call.resumeSessionId ?? `${track}-session-${++session}`);
            }
            if (call.role.startsWith("verify:")) return ok({ verdict: "pass", findings: [], summary: `${call.role} ok` });
            throw new Error(`Unexpected role: ${call.role}`);
        } finally {
            running.delete(call.role);
        }
    };
    const orch = new Orchestrator({
        db,
        runtime: { run: handler } as unknown as AgentRuntime,
        ...(modelRouter ? { modelRouter } : {}),
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: (e) => flows.push(e),
        pickProject: async () => repoDir,
        scratchRoot,
        log: () => {},
    });
    return { orch, jobs, flows };
}

async function runToSplit(orch: Orchestrator) {
    await orch.init();
    await orch.act({ type: "start", prompt: "Add API and UI" });
    const protoId = (orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>).prototypes[0]!.id;
    await orch.act({ type: "pickPrototype", id: protoId });
    await orch.act({ type: "lockBehavior", optionId: "opt0" });
}

it("takes only the weighted design slots and hands off from the selected model", async () => {
    const started: string[] = [];
    const router: ModelRouter = {
        rank: ({ stage }, candidates) => stage === "design" ? [...candidates].reverse() : [...candidates],
        record: () => {},
    };
    const { orch, flows } = harness(async ({ role, modelKey }) => {
        if (role.startsWith("design:")) started.push(modelKey);
        return undefined;
    }, router);
    await orch.init();
    await orch.act({ type: "setStageModels", flowId: "feature-ui", stageId: "design", models: ["Opus", "Hydrogen", "Sonnet", "GPT-6.2 Sol"] });
    await orch.act({ type: "setProviderEnabled", provider: "openai", enabled: false });
    await orch.act({ type: "setArenaSize", flowId: "feature-ui", stageId: "design", size: 2 });
    await orch.act({ type: "start", prompt: "Add API and UI" });
    expect(started).toEqual(["Sonnet", "Hydrogen"]);
    const arena = orch.view().modal;
    if (arena?.kind !== "design") throw new Error("The design arena did not open.");
    const winner = arena.prototypes.find(({ modelKey }) => modelKey === "Hydrogen");
    if (!winner) throw new Error("Hydrogen did not generate a prototype.");
    await orch.act({ type: "pickPrototype", id: winner.id });
    expect(orch.view().designWinnerNodeId).toBe("d_hydrogen");
    expect(flows).toContainEqual({ kind: "light", pairs: [{ from: "d_hydrogen", to: "s_hydrogen" }] });
    await orch.act({ type: "setArenaSize", flowId: "feature-ui", stageId: "design", size: null });
    expect(orch.view().designModelLimit).toBeNull();
});

describe("Build & Test runs the plan's parts through one Build and one Test worker", () => {
    it("starts exactly one Build job and one Test job for the first pass when the planner returns two non-overlapping tasks", async () => {
        const { orch, jobs: watchedJobs } = harness();
        await runToSplit(orch);

        expect(orch.view().modal).toMatchObject({ kind: "review" });

        // The initial pass: the jobs that ran before part 1 was verified.
        const firstPass = watchedJobs.filter((j) => j.role.endsWith(":t1"));
        expect(firstPass.map((j) => j.role).sort()).toEqual(["build:t1", "test:t1"]);
        const build1 = firstPass.find((j) => j.role === "build:t1")!;
        const test1 = firstPass.find((j) => j.role === "test:t1")!;
        // Never two Build or two Test jobs at the same time.
        for (const job of watchedJobs) {
            const track = job.role.split(":")[0];
            expect(job.concurrent.filter((r) => r.startsWith(`${track}:`))).toEqual([]);
        }
        // Each worker gets the full plan for its role: both parts' scopes and contracts.
        expect(build1.prompt).toContain("part 1 of 2");
        for (const scope of ["src/api.ts", "src/ui.tsx", "export const api: number", "export const ui: string"]) expect(build1.prompt).toContain(scope);
        expect(build1.prompt).not.toContain("src/ui.test.tsx");
        for (const scope of ["src/api.test.ts", "src/ui.test.tsx", "export const api: number", "export const ui: string"]) expect(test1.prompt).toContain(scope);
        expect(test1.prompt).not.toContain("files: src/ui.tsx");

        // Part 2 keeps the model choices but starts sessions in its own worktrees.
        const build2 = watchedJobs.find((j) => j.role === "build:t2")!;
        const test2 = watchedJobs.find((j) => j.role === "test:t2")!;
        expect(watchedJobs.indexOf(build2)).toBeGreaterThan(watchedJobs.indexOf(build1));
        expect(build2.modelKey).toBe(build1.modelKey);
        expect(test2.modelKey).toBe(test1.modelKey);
        expect(build2.cwd).not.toBe(build1.cwd);
        expect(test2.cwd).not.toBe(test1.cwd);
        expect(build2.resumeSessionId).toBeUndefined();
        expect(test2.resumeSessionId).toBeUndefined();
        expect(new Set(watchedJobs.filter((j) => j.role.startsWith("build:")).map((j) => j.modelKey)).size).toBe(1);
        expect(new Set(watchedJobs.filter((j) => j.role.startsWith("test:")).map((j) => j.modelKey)).size).toBe(1);

        // The last part's verifier covered the whole suite; no merged-feature pass ran.
        const verifies = db.select().from(t.artifacts).all().filter((a) => a.kind === "verdict").map((a) => (a.data as { task: string }).task);
        expect(verifies).toEqual(["t1", "t2"]);
    });

    it("stacks part 2 on part 1's verified branch and shows a single TEST and BUILD node", async () => {
        const seen: Array<{ role: string; api: string; nodes: string[] }> = [];
        let orchRef: Orchestrator | undefined;
        const { orch } = harness(async (call) => {
            if (call.role === "build:t2" || call.role === "test:t2") {
                seen.push({
                    role: call.role,
                    api: await readFile(path.join(call.cwd, "src/api.ts"), "utf8"),
                    nodes: orchRef!.view().parallelNodes.map((n) => n.id),
                });
            }
            return undefined;
        });
        orchRef = orch;
        await runToSplit(orch);
        expect(seen).toHaveLength(2);
        for (const s of seen) {
            expect(s.api).toBe("// build:t1 #1\n");
            expect(s.nodes).toEqual(["p_test_t2", "p_code_t2"]);
        }
        expect(orch.view().parallelNodes.map((n) => n.part)).toEqual(["part 2/2", "part 2/2"]);
    });

    it("fails the split when a file is reserved for Build in one part and Test in another", async () => {
        const { orch, jobs } = harness(async (call) => {
            if (call.role !== "split") return undefined;
            return ok({
                testCommand: "npm test",
                tasks: [
                    { title: "API", description: "API", files: ["src/api.ts"], testFiles: ["src/api.test.ts"] },
                    { title: "Shared", description: "Shared", files: ["src/api.test.ts"], testFiles: ["src/shared.test.ts"] },
                ],
            });
        });
        await runToSplit(orch);
        expect(jobs).toHaveLength(0);
        const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "error" }>;
        expect(modal).toMatchObject({ kind: "error", canRetry: true });
        expect(modal.message).toContain("src/api.test.ts");
    });

    it("keeps passed parts when part 2's verifier sends work back to Behavior, and plans only the rest on top", async () => {
        let splits = 0;
        let splitPrompt = "";
        const { orch, jobs } = harness(async (call) => {
            if (call.role === "split") {
                splits += 1;
                if (splits === 1) return ok({ testCommand: "npm test", tasks: TWO_PARTS });
                splitPrompt = call.prompt;
                return ok({ testCommand: "npm test", tasks: [{ title: "UI again", description: "UI per revised spec", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }] });
            }
            if (call.role === "verify:t2") {
                return ok({ verdict: "fail", findings: [{ fault: "spec", nodeId: "s_hydrogen", note: "Empty state is undefined" }], summary: "spec gap" });
            }
            if (call.role === "build:r2-t1") {
                // The new part starts from part 1's verified code.
                expect(await readFile(path.join(call.cwd, "src/api.ts"), "utf8")).toBe("// build:t1 #1\n");
            }
            return undefined;
        });
        await runToSplit(orch);
        expect(orch.view().modal).toMatchObject({ kind: "verifyFailed", suggested: { target: "spec" } });
        await orch.act({ type: "sendBack", target: "spec", nodes: ["s_hydrogen"], chips: [], text: "" });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });

        expect(orch.view().modal).toMatchObject({ kind: "review" });
        expect(splitPrompt).toContain("Already verified parts");
        expect(splitPrompt).toContain("API: API work");
        // Part 1 never ran again; the re-plan ran once on the same workers.
        expect(jobs.filter((j) => j.role === "build:t1")).toHaveLength(1);
        expect(jobs.filter((j) => j.role === "test:t1")).toHaveLength(1);
        expect(jobs.filter((j) => j.role === "build:r2-t1")).toHaveLength(1);
        expect(jobs.find((j) => j.role === "build:r2-t1")!.modelKey).toBe(jobs.find((j) => j.role === "build:t1")!.modelKey);
        expect(orch.view().verify.tasks.map((x) => x.taskId)).toEqual(["t1", "r2-t1"]);
    });
});

const copyReview = {
    kind: "agent" as const, id: "copy", title: "Component copy", role: "Reviewer",
    instructions: "Review the wording.", output: "Findings", inputs: [{ kind: "stage" as const, stageId: "build" }],
};
const withCopy = { ...MAIN_FLOW_DRAFT, stages: [...MAIN_FLOW_DRAFT.stages.slice(0, 3), copyReview, ...MAIN_FLOW_DRAFT.stages.slice(3)] };

it("reviews assembled changes before each Verify and replaces findings after a targeted fix", async () => {
    const calls: Array<{ role: string; prompt: string }> = [];
    let reviews = 0;
    let interrupt = true;
    const { orch } = harness(async ({ role, prompt }) => {
        if (role === "custom-flow:copy" || role.startsWith("verify:")) calls.push({ role, prompt });
        if (role === "custom-flow:copy") return ok({ markdown: `Copy finding ${++reviews}` });
        if (role === "verify:t1" && interrupt) throw new Error("offline");
        if (role === "verify:t1" && reviews === 1) {
            return ok({ verdict: "fail", findings: [{ fault: "code", nodeId: "p_code_t1", note: "Improve wording" }], summary: "fix" });
        }
        return undefined;
    });
    await orch.init();
    orch.saveFlowVersion(withCopy, "feature-ui");
    await orch.act({ type: "start", prompt: "Add API and UI" });
    orch.saveFlowVersion(MAIN_FLOW_DRAFT, "feature-ui");
    const proto = (orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>).prototypes[0]!;
    await orch.act({ type: "pickPrototype", id: proto.id });
    await orch.act({ type: "lockBehavior", optionId: "opt0" });
    expect(reviews).toBe(1);
    expect(calls.at(-1)?.role).toBe("verify:t1");
    interrupt = false;
    calls.splice(1);
    await orch.act({ type: "retry" });
    expect(calls.map(c => c.role)).toEqual(["custom-flow:copy", "verify:t1", "custom-flow:copy", "verify:t1", "custom-flow:copy", "verify:t2"]);
    expect(calls[0]?.prompt).toContain("+// build:t1 #1");
    expect(calls[0]?.prompt).toContain("+// test:t1 #1");
    expect(calls[1]?.prompt).toContain("Copy finding 1");
    expect(calls[2]?.prompt).toContain("+// build:t1 #2");
    expect(calls[3]?.prompt).toContain("Copy finding 2");
    expect(calls[3]?.prompt).not.toContain("Copy finding 1");
    expect(calls[4]?.prompt).toContain("+// build:t2 #1");
    expect(orch.view().modal).toMatchObject({ kind: "review", summary: expect.stringMatching(/Copy finding 2[\s\S]*Copy finding 3/) });
});

describe("resuming a checkpoint from before sequential parts", () => {
    function seedLegacy(tasks: Array<Record<string, unknown>>, mainFlow?: typeof withCopy) {
        const baseCommit = gitSync(repoDir, ["rev-parse", "HEAD"]);
        const checkpoint = {
            mainFlow, id: "f1", projectId: "p1", repo: repoDir, baseBranch: "main", baseCommit, idea: "Add API and UI",
            iteration: 1, stage: "parallel", step: "working", designModels: ["Opus"], prototypes: [{ id: "proto1", tag: "A", modelKey: "Opus", name: "P1", pitch: "p", html: "<div/>" }], pickedProtoId: "proto1", revisionFeedback: "",
            spec: "Build API and UI", specModel: "Hydrogen", testCommand: "npm test", lit: ["idea"],
            tasks: TWO_PARTS.map((p, i) => ({
                id: `t${i + 1}`, ...p, buildModel: DEFAULT_TRACKS.build, testModel: DEFAULT_TRACKS.test,
                ...taskBranches("f1", `t${i + 1}`), status: "running", ...tasks[i],
            })),
        };
        db.insert(t.features).values({ id: "f1", projectId: "p1", idea: "Add API and UI", status: "paused", stage: "parallel", checkpoint }).run();
    }

    it("keeps parallel task inputs separate and reuses both reviews on merged verification retry", async () => {
        seedLegacy([{ buildSession: "started" }, {}], withCopy);
        const prompts: string[] = [];
        let merged = "";
        let offline = true;
        const { orch, jobs } = harness(async ({ role, prompt }) => {
            if (role === "custom-flow:copy") {
                prompts.push(prompt);
                return ok({ markdown: prompt.includes("build:t1") ? "API finding" : "UI finding" });
            }
            if (role === "verify:feature") {
                merged = prompt;
                if (offline) throw new Error("offline");
            }
            return undefined;
        });
        await orch.init();
        await orch.act({ type: "retry" });
        expect(merged).toContain("API finding");
        expect(merged).toContain("UI finding");
        offline = false;
        await orch.act({ type: "retry" });
        expect(orch.view().modal).toMatchObject({ kind: "review" });
        expect(prompts).toHaveLength(2);
        expect(jobs).toHaveLength(4);
    });

    it("runs untouched legacy tasks as sequential parts", async () => {
        seedLegacy([{}, {}]);
        const { orch, jobs } = harness();
        await orch.init();
        await orch.act({ type: "retry" });
        expect(orch.view().modal).toMatchObject({ kind: "review" });
        expect(jobs.map((j) => j.role).filter((r) => r.startsWith("build:"))).toEqual(["build:t1", "build:t2"]);
        for (const job of jobs) expect(job.concurrent.filter((r) => r.split(":")[0] === job.role.split(":")[0])).toEqual([]);
        // No merged-feature verify: the last part ran the full suite.
        const verifies = db.select().from(t.artifacts).all().filter((a) => a.kind === "verdict").map((a) => (a.data as { task: string }).task);
        expect(verifies).toEqual(["t1", "t2"]);
    });

    it("finishes the old way when a legacy task already has work, without dropping it", async () => {
        seedLegacy([{ buildSession: "old-build-session" }, {}]);
        const { orch, jobs } = harness();
        await orch.init();
        await orch.act({ type: "retry" });
        expect(orch.view().modal).toMatchObject({ kind: "review" });
        // The started build session continues rather than starting over.
        expect(jobs.find((j) => j.role === "build:t1")!.resumeSessionId).toBe("old-build-session");
        expect(jobs.filter((j) => j.role === "build:t1")).toHaveLength(1);
        expect(jobs.filter((j) => j.role === "build:t2")).toHaveLength(1);
        const verifies = db.select().from(t.artifacts).all().filter((a) => a.kind === "verdict").map((a) => (a.data as { task: string }).task);
        expect(verifies).toContain("feature");
    });
});

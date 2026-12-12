import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlowEvent, ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let scratchRoot = "";
let db: Db;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function setupFixture() {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-sendback-")));
    repoDir = path.join(root, "repo");
    scratchRoot = path.join(root, "scratch");
    await mkdir(repoDir, { recursive: true });
    gitSync(repoDir, ["init", "-b", "main"]);
    gitSync(repoDir, ["config", "user.name", "Test"]);
    gitSync(repoDir, ["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    await writeFile(path.join(repoDir, "src", "api.ts"), "export const api = 1;\n");
    await writeFile(path.join(repoDir, "src", "ui.tsx"), "export const ui = 'v1';\n");
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-m", "init"]);

    db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repoDir, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings).values({
        key: "stageConfigs", value: { design: ["Opus", "Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now,
    }).run();
}

function makeOrchestrator(handler: (call: AgentCall<any>) => Promise<AgentResult<any>>) {
    const states: ViewState[] = [];
    const flows: FlowEvent[] = [];
    const hub = new RunHub(() => {});
    const broker = new PermissionBroker(() => {}, () => {});
    const runtime = { run: handler } as unknown as AgentRuntime;
    const orch = new Orchestrator({
        db,
        runtime,
        broker,
        hub,
        emitState: (s) => states.push(s),
        emitFlow: (e) => flows.push(e),
        pickProject: async () => repoDir,
        scratchRoot,
        log: () => {},
    });
    return { orch, states, flows };
}

async function acceptSuggestedReturn(orch: Orchestrator, target: "design" | "spec", nodes: string[]) {
    expect(orch.view().modal).toMatchObject({ kind: "verifyFailed", suggested: { target, nodes } });
    await orch.act({ type: "sendBack", target, nodes, chips: [], text: "" });
}

beforeEach(setupFixture);
afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

describe("node-targeted send-back across multi-node stages", () => {
    it("returns work from the last part's full-suite verification to a single test node (p_test_t2) without re-running code or earlier parts", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        let featureVerifyCalls = 0;
        let lastPartVerifyCalls = 0;

        const { orch, flows } = makeOrchestrator(async (call) => {
            calls.push({ role: call.role, modelKey: call.modelKey, prompt: call.prompt });
            if (call.role.startsWith("design:")) {
                return {
                    data: {
                        prototypes: [
                            { name: `${call.modelKey} A`, pitch: "p1", html: "<div>A</div>" },
                            { name: `${call.modelKey} B`, pitch: "p2", html: "<div>B</div>" },
                            { name: `${call.modelKey} C`, pitch: "p3", html: "<div>C</div>" },
                        ],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "behavior") {
                return {
                    data: {
                        spec: "Build API and UI",
                        decision: {
                            question: "Esc rule",
                            options: [
                                { label: "Close", summary: "Closes", html: "<div/>" },
                                { label: "Confirm", summary: "Asks", html: "<div/>" },
                            ],
                        },
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "split") {
                return {
                    data: {
                        testCommand: "npm test",
                        tasks: [
                            { title: "API", description: "API work", files: ["src/api.ts"], testFiles: ["src/api.test.ts"] },
                            { title: "UI", description: "UI work", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] },
                        ],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "build:t1") {
                await writeFile(path.join(call.cwd, "src/api.ts"), "export const api = 2;\n");
                return { data: undefined, text: "built api", sessionId: "b1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "test:t1") {
                const v = call.prompt.includes("The verifier sent this back to you") ? "v2" : "v1";
                await writeFile(path.join(call.cwd, "src/api.test.ts"), `// ${v}\n`);
                return { data: undefined, text: "tested api", sessionId: "t1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "build:t2") {
                await writeFile(path.join(call.cwd, "src/ui.tsx"), "export const ui = 'v2';\n");
                return { data: undefined, text: "built ui", sessionId: "b2", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "test:t2") {
                const v = call.prompt.includes("Revision feedback for the tests") ? "v2" : "v1";
                await writeFile(path.join(call.cwd, "src/ui.test.tsx"), `// ${v}\n`);
                return { data: undefined, text: "tested ui", sessionId: "t2", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "verify:t1") {
                return { data: { verdict: "pass", findings: [], summary: "task ok" }, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "verify:feature") featureVerifyCalls += 1;
            if (call.role === "verify:t2") {
                lastPartVerifyCalls += 1;
                if (lastPartVerifyCalls === 1) {
                    expect(call.prompt).toContain("p_test_t2");
                    expect(call.prompt).toContain("p_code_t2");
                    expect(call.prompt).toContain("Run the full test suite");
                    return {
                        data: {
                            verdict: "fail",
                            findings: [{ fault: "test", nodeId: "p_test_t2", note: "UI tests miss edge case" }],
                            summary: "t2 tests are insufficient",
                        },
                        text: "",
                        sessionId: undefined,
                        threadId: "t",
                        usage: { inputTokens: 1, outputTokens: 1 },
                    };
                }
                return { data: { verdict: "pass", findings: [], summary: "all good" }, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            throw new Error(`Unexpected role: ${call.role}`);
        });

        await orch.init();
        await orch.act({ type: "setStageModels", flowId: "feature-ui", stageId: "design", models: ["Opus", "Hydrogen", "Sonnet"] });
        await orch.act({ type: "start", prompt: "Add API and UI" });
        expect(calls.filter(({ role }) => role.startsWith("design:")).map(({ modelKey }) => modelKey))
            .toEqual(["Opus", "Hydrogen", "Sonnet"]);
        const protoId = (orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>).prototypes[0]!.id;
        await orch.act({ type: "pickPrototype", id: protoId });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });

        expect(orch.view().modal).toMatchObject({ kind: "review" });
        expect(orch.view().stage).toBe("review");
        // The last part's verifier ran the full suite, so there is no separate merged-feature pass.
        expect(featureVerifyCalls).toBe(0);
        expect(lastPartVerifyCalls).toBe(2);

        // Only test:t2 re-ran after its verifier sent back p_test_t2; everything else ran once.
        expect(calls.filter((c) => c.role === "test:t2")).toHaveLength(2);
        expect(calls.filter((c) => c.role === "build:t2")).toHaveLength(1);
        expect(calls.filter((c) => c.role === "test:t1")).toHaveLength(1);
        expect(calls.filter((c) => c.role === "build:t1")).toHaveLength(1);
        expect(calls.filter((c) => c.role === "split")).toHaveLength(1);

        const sendBacks = flows.filter((f): f is Extract<FlowEvent, { kind: "sendBack" }> => f.kind === "sendBack");
        expect(sendBacks).toEqual([
            // Part 1 passed and looped back through Behavior to hand on part 2.
            { kind: "sendBack", from: "v_opus", to: ["s_hydrogen"] },
            { kind: "sendBack", from: "v_opus", to: ["p_test_t2"] },
        ]);
    });

    it("returns work from verify to a single Design node (d_hydrogen) while keeping sibling Design node prototypes", async () => {
        const calls: Array<{ role: string; modelKey: string }> = [];
        let verifyRound = 0;

        const { orch, states, flows } = makeOrchestrator(async (call) => {
            calls.push({ role: call.role, modelKey: call.modelKey });
            if (call.role.startsWith("design:")) {
                const suffix = call.prompt.includes("UI layout is not clean") ? "Revised" : "Initial";
                return {
                    data: {
                        prototypes: [
                            { name: `${call.modelKey} ${suffix} 1`, pitch: "p1", html: "<div>1</div>" },
                            { name: `${call.modelKey} ${suffix} 2`, pitch: "p2", html: "<div>2</div>" },
                            { name: `${call.modelKey} ${suffix} 3`, pitch: "p3", html: "<div>3</div>" },
                        ],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "behavior") {
                return {
                    data: {
                        spec: "Build UI",
                        decision: {
                            question: "Esc rule",
                            options: [
                                { label: "Close", summary: "Closes", html: "<div/>" },
                                { label: "Keep", summary: "Keeps", html: "<div/>" },
                            ],
                        },
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "split") {
                return {
                    data: {
                        testCommand: "npm test",
                        tasks: [{ title: "UI", description: "UI work", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (["build:t1", "build:r2-t1"].includes(call.role)) {
                await writeFile(path.join(call.cwd, "src/ui.tsx"), `export const ui = '${Date.now()}';\n`);
                return { data: undefined, text: "ok", sessionId: "b1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (["test:t1", "test:r2-t1"].includes(call.role)) {
                await writeFile(path.join(call.cwd, "src/ui.test.tsx"), "// ok\n");
                return { data: undefined, text: "ok", sessionId: "t1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (["verify:t1", "verify:r2-t1"].includes(call.role)) {
                verifyRound += 1;
                if (verifyRound === 1) {
                    return {
                        data: {
                            verdict: "fail",
                            findings: [{ fault: "design", nodeId: "d_hydrogen", note: "UI layout is not clean enough" }],
                            summary: "UI mockup needs rework",
                        },
                        text: "",
                        sessionId: undefined,
                        threadId: "t",
                        usage: { inputTokens: 1, outputTokens: 1 },
                    };
                }
                return { data: { verdict: "pass", findings: [], summary: "UI looks clean" }, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            throw new Error(`Unexpected role: ${call.role}`);
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Improve UI" });
        const design1 = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        expect(design1.prototypes).toHaveLength(6);
        // Pick Hydrogen's prototype (index 3)
        const carbonProto = design1.prototypes.find((p) => p.modelKey === "Hydrogen")!;
        await orch.act({ type: "pickPrototype", id: carbonProto.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });

        expect(orch.view().stage).toBe("verify");
        await acceptSuggestedReturn(orch, "design", ["d_hydrogen"]);

        // Only Hydrogen's prototypes are regenerated.
        expect(orch.view().stage).toBe("design");
        expect(orch.view().iteration).toBe(2);
        const design2 = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        expect(design2.revisionFeedback).toContain("UI layout is not clean enough");
        expect(design2.prototypes.filter((p) => p.modelKey === "Opus").map((p) => p.name).sort()).toEqual(["Opus Initial 1", "Opus Initial 2", "Opus Initial 3"]);
        // Fresh prototypes are shuffled so the arena stays blind; compare by membership.
        expect(design2.prototypes.filter((p) => p.modelKey === "Hydrogen").map((p) => p.name).sort()).toEqual(["Hydrogen Revised 1", "Hydrogen Revised 2", "Hydrogen Revised 3"]);

        // Only design:Hydrogen ran on iteration 2 (not design:Opus)
        expect(calls.filter((c) => c.role === "design:Opus")).toHaveLength(1);
        expect(calls.filter((c) => c.role === "design:Hydrogen")).toHaveLength(2);

        // Canvas received single-node sendBack and fixingNodes included d_hydrogen while revising
        expect(flows.some((f) => f.kind === "sendBack" && f.from === "v_opus" && f.to.length === 1 && f.to[0] === "d_hydrogen")).toBe(true);
        expect(states.some((s) => s.fixingNodes?.includes("d_hydrogen"))).toBe(true);
        expect(orch.view().fixingNodes).toBeUndefined();

        // Picking a revised Hydrogen prototype finishes cleanly (note re-splitting doesn't hit DB PK collision!)
        const revisedHydrogen = design2.prototypes.find((p) => p.modelKey === "Hydrogen")!;
        await orch.act({ type: "pickPrototype", id: revisedHydrogen.id });
        expect(orch.view().stage).toBe("spec");
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().stage).toBe("review");
    });

    it("lets Behavior send work back to a single Design node", async () => {
        const calls: string[] = [];
        let behaviorCalls = 0;

        const { orch, flows } = makeOrchestrator(async (call) => {
            calls.push(call.role);
            if (call.role.startsWith("design:")) {
                return {
                    data: {
                        prototypes: [
                            { name: `${call.modelKey} 1`, pitch: "p", html: "<div/>" },
                            { name: `${call.modelKey} 2`, pitch: "p", html: "<div/>" },
                            { name: `${call.modelKey} 3`, pitch: "p", html: "<div/>" },
                        ],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "behavior") {
                behaviorCalls += 1;
                if (behaviorCalls === 1) {
                    return {
                        data: {
                            sendBack: { nodeId: "d_opus", reason: "Mockup lacks error state" },
                        },
                        text: "",
                        sessionId: undefined,
                        threadId: "t",
                        usage: { inputTokens: 1, outputTokens: 1 },
                    };
                }
                return {
                    data: {
                        spec: "Spec",
                        decision: {
                            question: "Q",
                            options: [
                                { label: "A", summary: "A", html: "<div/>" },
                                { label: "B", summary: "B", html: "<div/>" },
                            ],
                        },
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            throw new Error(`Unexpected role: ${call.role}`);
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Add form" });
        const design1 = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
        const opusProto = design1.prototypes.find((p) => p.modelKey === "Opus")!;
        await orch.act({ type: "pickPrototype", id: opusProto.id });
        expect(orch.view().stage).toBe("spec");
        await acceptSuggestedReturn(orch, "design", ["d_opus"]);

        expect(orch.view().stage).toBe("design");
        expect(calls.filter((r) => r === "design:Opus")).toHaveLength(2);
        expect(calls.filter((r) => r === "design:Hydrogen")).toHaveLength(1);
        expect(flows.some((f) => f.kind === "sendBack" && f.from === "s_hydrogen" && f.to.length === 1 && f.to[0] === "d_opus")).toBe(true);
    });

    it("returns work from the last part's verification to a single UI code node (p_code_r2-t2) and allows Split to return to spec", async () => {
        const calls: string[] = [];
        let splitCalls = 0;
        let featureVerifyCalls = 0;

        const { orch, flows } = makeOrchestrator(async (call) => {
            calls.push(call.role);
            if (call.role.startsWith("design:")) {
                return {
                    data: {
                        prototypes: [
                            { name: `${call.modelKey} 1`, pitch: "p", html: "<div/>" },
                            { name: `${call.modelKey} 2`, pitch: "p", html: "<div/>" },
                            { name: `${call.modelKey} 3`, pitch: "p", html: "<div/>" },
                        ],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "behavior") {
                return {
                    data: {
                        spec: call.prompt.includes("Clarify UI empty state") ? "Spec v2 with empty state" : "Spec v1",
                        decision: {
                            question: "Esc rule",
                            options: [
                                { label: "Close", summary: "Closes", html: "<div/>" },
                                { label: "Keep", summary: "Keeps", html: "<div/>" },
                            ],
                        },
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "split") {
                splitCalls += 1;
                if (splitCalls === 1) {
                    return {
                        data: {
                            tasks: [],
                            testCommand: "npm test",
                            sendBack: { nodeId: "s_hydrogen", reason: "Clarify UI empty state" },
                        },
                        text: "",
                        sessionId: undefined,
                        threadId: "t",
                        usage: { inputTokens: 1, outputTokens: 1 },
                    };
                }
                return {
                    data: {
                        testCommand: "npm test",
                        tasks: [
                            { title: "API", description: "API", files: ["src/api.ts"], testFiles: ["src/api.test.ts"] },
                            { title: "UI", description: "UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] },
                        ],
                    },
                    text: "",
                    sessionId: undefined,
                    threadId: "t",
                    usage: { inputTokens: 1, outputTokens: 1 },
                };
            }
            if (call.role === "build:r2-t1") {
                await writeFile(path.join(call.cwd, "src/api.ts"), "export const api = 2;\n");
                return { data: undefined, text: "ok", sessionId: "b1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "test:r2-t1") {
                await writeFile(path.join(call.cwd, "src/api.test.ts"), "// ok\n");
                return { data: undefined, text: "ok", sessionId: "t1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "build:r2-t2") {
                const v = call.prompt.includes("Revision feedback for the implementation") ? "v3" : "v2";
                await writeFile(path.join(call.cwd, "src/ui.tsx"), `export const ui = '${v}';\n`);
                return { data: undefined, text: "ok", sessionId: "b2", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "test:r2-t2") {
                await writeFile(path.join(call.cwd, "src/ui.test.tsx"), "// ok\n");
                return { data: undefined, text: "ok", sessionId: "t2", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "verify:r2-t1") {
                return { data: { verdict: "pass", findings: [], summary: "ok" }, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            if (call.role === "verify:r2-t2") {
                featureVerifyCalls += 1;
                if (featureVerifyCalls === 1) {
                    return {
                        data: {
                            verdict: "fail",
                            findings: [{ fault: "code", nodeId: "p_code_r2-t2", note: "UI contrast is too low" }],
                            summary: "UI needs polish",
                        },
                        text: "",
                        sessionId: undefined,
                        threadId: "t",
                        usage: { inputTokens: 1, outputTokens: 1 },
                    };
                }
                return { data: { verdict: "pass", findings: [], summary: "UI polished" }, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
            }
            throw new Error(`Unexpected role: ${call.role}`);
        });

        await orch.init();
        await orch.act({ type: "start", prompt: "Polish UI" });
        const protoId = (orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>).prototypes[0]!.id;
        await orch.act({ type: "pickPrototype", id: protoId });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });

        expect(orch.view().stage).toBe("parallel");
        await acceptSuggestedReturn(orch, "spec", ["s_hydrogen"]);

        expect(orch.view().stage).toBe("spec");
        await orch.act({ type: "lockBehavior", optionId: "opt0" });

        // Verifier sent back only p_code_r2-t2, then re-verified and passed to Review
        expect(orch.view().stage).toBe("review");
        expect(calls.filter((r) => r === "build:r2-t2")).toHaveLength(2);
        expect(calls.filter((r) => r === "test:r2-t2")).toHaveLength(1);
        expect(calls.filter((r) => r === "build:r2-t1")).toHaveLength(1);
        expect(calls.filter((r) => r === "test:r2-t1")).toHaveLength(1);

        const sendBacks = flows.filter((f): f is Extract<FlowEvent, { kind: "sendBack" }> => f.kind === "sendBack");
        expect(sendBacks).toEqual([
            { kind: "sendBack", from: "p_split", to: ["s_hydrogen"], rewindTo: "spec" },
            { kind: "sendBack", from: "v_opus", to: ["s_hydrogen"] },
            { kind: "sendBack", from: "v_opus", to: ["p_code_r2-t2"] },
        ]);
    });
});

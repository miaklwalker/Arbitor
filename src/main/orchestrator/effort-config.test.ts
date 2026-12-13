import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { DEFAULT_EFFORT_CONFIG, type EffortConfig } from "#shared/effort.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentRuntime } from "../agents/runtime.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";

it("normalizes saved effort settings on load and persists edits immediately with the Verify floor", async () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    const makeOrchestrator = () => new Orchestrator({
        db,
        runtime: { run: async () => { throw new Error("Saving effort should not invoke an agent"); } } as unknown as AgentRuntime,
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: () => {},
        pickProject: async () => { throw new Error("Saving effort needs no project"); },
        scratchRoot: path.join(tmpdir(), "arbiter-effort-settings"),
        log: () => {},
    });
    const first = makeOrchestrator();
    let reopened: Orchestrator | undefined;

    try {
        db.insert(t.settings).values([
            { key: "onboarding.completedAt", value: 1 },
            {
                key: "effortConfig",
                value: { preset: "custom", stages: { verify: { Opus: "low" }, design: { Opus: "invalid" } } },
            },
        ]).run();
        await first.init();
        expect(first.view().effortConfig).toEqual({
            ...DEFAULT_EFFORT_CONFIG,
            stages: { ...DEFAULT_EFFORT_CONFIG.stages, verify: { Opus: "med" } },
        });

        const edited: EffortConfig = {
            preset: "custom",
            stages: {
                ...DEFAULT_EFFORT_CONFIG.stages,
                design: { Opus: "max", Hydrogen: "low", Sonnet: "high" },
                verify: { Opus: "low" },
            },
        };
        const saved = { ...edited, stages: { ...edited.stages, verify: { Opus: "med" } } };
        await first.act({ type: "setEffortConfig", config: edited });

        expect(first.view().effortConfig).toEqual(saved);
        expect(db.select().from(t.settings).all().find(({ key }) => key === "effortConfig")?.value).toEqual(saved);
        const balanced: EffortConfig = {
            preset: "balanced",
            stages: {
                design: { Opus: "med", Hydrogen: "med", Sonnet: "med" },
                spec: { Hydrogen: "high" },
                build: { split: "med", build: "med", test: "med" },
                verify: { Opus: "max" },
                review: { Opus: "med" },
            },
        };
        await first.act({ type: "setEffortConfig", config: balanced });
        expect(first.view().effortConfig).toEqual(balanced);
        reopened = makeOrchestrator();
        await reopened.init();
        expect(reopened.view().effortConfig).toEqual(balanced);
    } finally {
        reopened?.dispose();
        first.dispose();
        db.$client.close();
    }
});

it("snapshots the flow effort at start and uses that snapshot across all agent stages", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-effort-run-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    const repo = path.join(root, "repo");
    const calls: Pick<AgentCall<any>, "role" | "modelKey" | "effort">[] = [];
    const run = async ({ role, modelKey, effort, cwd }: AgentCall<any>) => {
        calls.push({ role, modelKey, ...(effort === undefined ? {} : { effort }) });
        const reply = (data: unknown) => ({
            data, text: "ok", sessionId: role, threadId: role, usage: { inputTokens: 1, outputTokens: 1 },
        });
        if (role === "work-type") return reply({ workTypes: ["ui"] });
        if (role.startsWith("design:")) return reply({
            prototypes: [1, 2, 3].map((n) => ({ name: `Option ${n}`, pitch: "Layout", html: "<div/>" })),
        });
        if (role === "behavior") return reply({
            spec: "Add a compact UI.",
            decision: { question: "Escape behavior", options: [
                { label: "Close", summary: "Closes", html: "<div/>" },
                { label: "Keep", summary: "Stays open", html: "<div/>" },
            ] },
        });
        if (role === "split") return reply({
            testCommand: "npm test",
            tasks: [{ title: "UI", description: "Add UI", files: ["ui.ts"], testFiles: ["ui.test.ts"] }],
        });
        if (role.startsWith("build:") || role.startsWith("test:")) {
            const file = role.startsWith("build:") ? "ui.ts" : "ui.test.ts";
            await writeFile(path.join(cwd, file), `// ${role}\n`);
            return reply(undefined);
        }
        if (role.startsWith("verify:")) return reply({ verdict: "pass", findings: [], summary: "Verified" });
        if (role === "taste-review") return reply({ summary: "Fits", findings: [] });
        if (role === "review-choices") return reply({ chips: ["Compact"], reflections: ["Keep it"] });
        throw new Error(`Unexpected agent role: ${role}`);
    };
    const orch = new Orchestrator({
        db,
        runtime: { run } as unknown as AgentRuntime,
        tasteStore: { list: () => [], save: () => {} },
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: () => {},
        pickProject: async () => repo,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
    });

    try {
        await mkdir(repo);
        const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
        git("init", "-b", "main");
        await writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
        git("add", "-A");
        git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "init");
        db.insert(t.projects).values({ id: "p1", path: repo, name: "repo", baseBranch: "main" }).run();
        db.insert(t.settings).values([
            { key: "onboarding.completedAt", value: 1 },
            { key: "currentProject", value: "p1" },
            { key: "stageConfigs", value: { design: ["Opus", "Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] } },
        ]).run();
        await orch.init();

        const activeConfig: EffortConfig = {
            preset: "custom",
            stages: {
                design: { Opus: "max", Hydrogen: "high", Sonnet: "low" },
                spec: { Hydrogen: "low" },
                build: { split: "med", build: "max", test: "high" },
                verify: { Opus: "med" },
                review: { Opus: "high" },
            },
        };
        await orch.act({ type: "setEffortConfig", config: activeConfig });
        await orch.act({ type: "start", prompt: "Add a compact UI" });
        const design = orch.view().modal;
        if (design?.kind !== "design") throw new Error("Expected the design arena");
        const prototype = design.prototypes.find(({ modelKey }) => modelKey === "Opus");
        if (!prototype) throw new Error("Expected an Opus prototype");
        expect(calls).toEqual(expect.arrayContaining([
            expect.objectContaining({ role: expect.stringMatching(/^design:/), modelKey: "Opus", effort: "max" }),
            expect.objectContaining({ role: expect.stringMatching(/^design:/), modelKey: "Hydrogen", effort: "high" }),
        ]));
        const checkpoint = () => db.select().from(t.features).get()?.checkpoint;
        expect(checkpoint()).toMatchObject({ effortConfig: activeConfig });

        await orch.act({ type: "setEffortConfig", config: DEFAULT_EFFORT_CONFIG });
        expect(orch.view().effortConfig).toEqual(DEFAULT_EFFORT_CONFIG);
        await orch.act({ type: "pickPrototype", id: prototype.id });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().modal).toMatchObject({ kind: "review" });
        expect(checkpoint()).toMatchObject({ effortConfig: activeConfig });
        expect(calls).toEqual(expect.arrayContaining([
            expect.objectContaining({ role: "behavior", effort: "low" }),
            expect.objectContaining({ role: "split", effort: "med" }),
            expect.objectContaining({ role: expect.stringMatching(/^build:/), effort: "max" }),
            expect.objectContaining({ role: expect.stringMatching(/^test:/), effort: "high" }),
            expect.objectContaining({ role: expect.stringMatching(/^verify:/), effort: "med" }),
            expect.objectContaining({ role: "review-choices", effort: "high" }),
        ]));
    } finally {
        orch.dispose();
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
}, 15_000);

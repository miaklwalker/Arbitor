import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { VerifyRound } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentRuntime } from "../agents/runtime.ts";
import { strictOutputSchema } from "../agents/strict-schema.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";
import { verdictSchema } from "./prompts.ts";

const verdict = { verdict: "pass", findings: [], summary: "Verification complete." };
const checks = [
    {
        build: { status: "failed", evidence: "The empty-state test fails." },
        code: { status: "passed", evidence: "The empty-state branch renders the label." },
    },
    {
        build: { status: "passed", evidence: "The shortcut test passes." },
        code: { status: "failed", evidence: "The shortcut bypasses the disabled-state guard." },
    },
] as const satisfies NonNullable<VerifyRound["behaviors"]>;

describe("verifier verdict schema", () => {
    it("preserves ordered Build and Code checks and accepts legacy verdicts", () => {
        const scored = { ...verdict, behaviors: checks };
        expect(verdictSchema.parse(scored)).toMatchObject(scored);
        expect(verdictSchema.parse(verdict)).toMatchObject(verdict);
    });

    it("round-trips scored and legacy verdicts through the strict schema adapter", () => {
        const { restore } = strictOutputSchema(verdictSchema);
        const scored = { ...verdict, behaviors: checks };
        expect(verdictSchema.parse(restore(scored))).toMatchObject(scored);
        expect(verdictSchema.parse(restore({ ...verdict, behaviors: null }))).toMatchObject(verdict);
    });

    it.each([
        { build: { status: "checking", evidence: "Still running." }, code: checks[0].code },
        { build: checks[0].build, code: { status: "waiting", evidence: "Pending." } },
        { build: checks[0].build, code: { status: "passed" } },
        { build: checks[0].build },
    ])("rejects an incomplete or non-final check pair (%j)", (pair) => {
        expect(verdictSchema.safeParse({ ...verdict, behaviors: [pair] }).success).toBe(false);
    });
});

const behaviors = ["Show a label for an empty list.", "Respect the disabled state for shortcuts."] as const;
const spec = [
    "# List controls",
    "",
    "## Context",
    "- Keyboard support is useful here.",
    "",
    "## Acceptance criteria",
    ...behaviors.map((behavior) => `- ${behavior}`),
].join("\n");
const decision = {
    question: "Keep the empty-state label?",
    options: [{ label: "Keep", summary: "Show the label", html: "<div>Empty</div>" }],
};

async function withFeature(
    behavior: { spec: string; decision?: typeof decision },
    verify: (role: string, prompt: string) => unknown,
    assert: (orch: Orchestrator) => Promise<void>,
) {
    const repo = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-verify-scorecard-")));
    try {
        execFileSync("git", ["init", "-b", "main"], { cwd: repo });
        await writeFile(path.join(repo, "package.json"), JSON.stringify({ scripts: { test: "echo ok" } }));
        execFileSync("git", ["add", "-A"], { cwd: repo });
        execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-m", "Initial commit"], { cwd: repo });

        const db = openDb(":memory:", path.resolve("drizzle"));
        db.insert(t.projects).values({ id: "project", path: repo, name: "Fixture", baseBranch: "main" }).run();
        db.insert(t.settings).values([
            { key: "currentProject", value: "project" },
            { key: "onboarding.completedAt", value: 1 },
            { key: "stageConfigs", value: { design: ["Opus"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: 1 },
        ]).run();

        const runtime = {
            async run({ role, cwd, prompt }: { role: string; cwd: string; prompt: string }) {
                let data: unknown;
                if (role.startsWith("design:")) {
                    data = { prototypes: [{ name: "List", pitch: "List controls", html: "<div>List</div>" }] };
                } else if (role === "behavior") {
                    data = behavior;
                } else if (role === "split") {
                    data = {
                        testCommand: "npm test",
                        tasks: [{ title: "List", description: "Build the list", files: ["list.ts"], testFiles: ["list.test.ts"] }],
                    };
                } else if (role.startsWith("build:")) {
                    await writeFile(path.join(cwd, "list.ts"), "export const emptyLabel = 'Empty';\n");
                } else if (role.startsWith("test:")) {
                    await writeFile(path.join(cwd, "list.test.ts"), "// Test fixture\n");
                } else if (role.startsWith("verify:")) {
                    data = verify(role, prompt);
                } else {
                    throw new Error(`Unexpected role: ${role}`);
                }
                return { data, text: "", threadId: role, usage: { inputTokens: 1, outputTokens: 1 } };
            },
        } as unknown as AgentRuntime;

        const orch = new Orchestrator({
            db, runtime,
            broker: new PermissionBroker(() => {}, () => {}),
            hub: new RunHub(() => {}),
            emitState: () => {},
            emitFlow: () => {},
            pickProject: async () => repo,
            scratchRoot: path.join(repo, ".git", "scratch"),
            log: () => {},
        });
        await orch.init();
        await orch.act({ type: "start", prompt: "Add list controls" });
        const modal = orch.view().modal;
        if (modal?.kind !== "design") throw new Error("Expected the design picker");
        await orch.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
        if (behavior.decision) await orch.act({ type: "lockBehavior", optionId: "opt0" });
        await assert(orch);
    } finally {
        await rm(repo, { recursive: true, force: true });
    }
}

describe("Verify scorecard state", () => {
    it("numbers the spec criteria and retains results from both task and feature verification", async () => {
        const taskChecks = [
            {
                build: { status: "passed", evidence: "The empty-state test passes." },
                code: checks[0].code,
            },
            {
                build: checks[1].build,
                code: { status: "passed", evidence: "The shortcut uses the disabled-state guard." },
            },
        ] satisfies NonNullable<VerifyRound["behaviors"]>;
        const calls: Array<{ role: string; prompt: string }> = [];
        await withFeature({ spec, decision }, (role, prompt) => {
            calls.push({ role, prompt });
            return role === "verify:feature"
                ? {
                    verdict: "fail",
                    findings: [{ fault: "spec", nodeId: "s_hydrogen", note: "Clarify shortcut behavior." }],
                    summary: "Needs fixes.",
                    behaviors: checks,
                }
                : { ...verdict, behaviors: taskChecks };
        }, async (orch) => {
            expect(orch.view().stage).toBe("review");
            expect(orch.view().verify?.spec).toEqual({
                title: "List controls",
                text: expect.stringContaining(spec),
                behaviors,
            });
            expect(orch.view().verify?.spec?.text).toContain(decision.question);
            expect(orch.view().verify?.rounds).toContainEqual(expect.objectContaining({
                verdict: "pass", summary: verdict.summary, behaviors: taskChecks,
            }));

            await orch.act({ type: "sendBack", target: "verify", chips: [], text: "Recheck list behavior." });

            expect(orch.view().modal?.kind).toBe("verifyFailed");
            expect(orch.view().verify?.rounds).toContainEqual(expect.objectContaining({
                verdict: "fail", summary: "Needs fixes.", behaviors: checks,
            }));
            expect(calls.map(({ role }) => role)).toEqual(["verify:t1", "verify:feature"]);
            for (const { prompt } of calls) {
                const lines = prompt.split("\n");
                const first = lines.findIndex((line) => /^\s*1[.)]\s/.test(line) && line.includes(behaviors[0]));
                const second = lines.findIndex((line) => /^\s*2[.)]\s/.test(line) && line.includes(behaviors[1]));
                expect(first).toBeGreaterThanOrEqual(0);
                expect(second).toBeGreaterThan(first);
            }
        });
    });

    it("passes a legacy verdict and exposes an empty title for a headingless spec", async () => {
        const markdown = "Provide a label when the list is empty.";
        await withFeature({ spec: markdown }, () => verdict, async (orch) => {
            expect(orch.view().stage).toBe("review");
            expect(orch.view().verify?.spec).toMatchObject({ title: "", text: markdown });
            const round = orch.view().verify?.rounds.find((entry) => entry.summary === verdict.summary);
            expect(round?.verdict).toBe("pass");
            expect(round?.behaviors).toBeUndefined();
        });
    });
});

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { loadHistoryOverview } from "../history.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let db: Db;

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-bg-usage-")));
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

/** Distinct token counts per background job, so each row can be traced to its call. */
const USAGE = {
    workType: { inputTokens: 11, outputTokens: 1 },
    tasteReview: { inputTokens: 22, outputTokens: 2 },
    reviewChoices: { inputTokens: 33, outputTokens: 3 },
    distillTaste: { inputTokens: 44, outputTokens: 4 },
    advisory: { inputTokens: 55, outputTokens: 5 },
};

function harness({ enableEvolution = false, failing = [] as string[] } = {}) {
    const runtime = {
        run: async (call: AgentCall<any>) => {
            const { role } = call;
            if (role === "work-type" || role === "taste-review" || role === "review-choices" || role === "distill-taste" || role.startsWith("workflow-advisory:")) {
                expect(call.textOnly).toBe(true);
            }
            if (failing.includes(role)) throw new Error(`${role} is down`);
            const reply = (data: unknown, usage = { inputTokens: 1000, outputTokens: 100 }) =>
                ({ data, text: "ok", sessionId: `${role}-s`, threadId: `thread-${role}`, usage });
            if (role === "work-type") return reply({ workTypes: ["ui"] }, USAGE.workType);
            if (role === "taste-review") return reply({ summary: "fits", findings: [] }, USAGE.tasteReview);
            // This job reports no thread id, so the record has to supply one.
            if (role === "review-choices") return { data: { chips: ["Tighter"], reflections: ["Keep it"] }, text: "ok", usage: USAGE.reviewChoices };
            if (role === "distill-taste") return reply({ notes: [] }, USAGE.distillTaste);
            if (role.startsWith("workflow-advisory:")) return reply(undefined, USAGE.advisory);
            if (role.startsWith("design:")) return reply({ prototypes: [1, 2, 3].map((n) => ({ name: `P${n}`, pitch: "p", html: "<div/>" })) });
            if (role === "behavior") {
                return reply({ spec: "UI", decision: { question: "Esc", options: [{ label: "Close", summary: "c", html: "<div/>" }, { label: "Keep", summary: "k", html: "<div/>" }] } });
            }
            if (role === "split") return reply({ testCommand: "npm test", tasks: [{ title: "UI", description: "UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"] }] });
            if (role.startsWith("build:") || role.startsWith("test:")) {
                await writeFile(path.join(call.cwd, role.startsWith("build:") ? "src/ui.tsx" : "src/ui.test.tsx"), `// ${role}\n`);
                return reply(undefined);
            }
            if (role.startsWith("verify:")) return reply({ verdict: "pass", findings: [], summary: "ok" });
            throw new Error(`no fake for ${role}`);
        },
    } as unknown as AgentRuntime;
    return new Orchestrator({
        db, runtime, enableEvolution,
        tasteStore: { list: () => [], save: () => {} },
        workTypeClassifier: { prompt: () => ({ system: "classify", prompt: "idea" }), schema: z.object({ workTypes: z.array(z.string()) }) },
        workflowAdvisorySteps: () => [{ id: "names", title: "Naming review", stage: "verify", placement: "after", instructions: "Check names." }],
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: () => {},
        pickProject: async () => repoDir,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
    });
}

async function runToReview(orch: Orchestrator) {
    await orch.act({ type: "start", prompt: "Show runs" });
    const modal = orch.view().modal as Extract<ViewState["modal"], { kind: "design" }>;
    await orch.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
    await orch.act({ type: "lockBehavior", optionId: "opt0" });
    expect(orch.view().modal).toMatchObject({ kind: "review" });
}

const background = () => db.select().from(t.stageRuns).all().filter(({ stage }) => stage === "background");

const recorded = (role: string, modelKey: string, usage: { inputTokens: number; outputTokens: number }) =>
    expect.objectContaining({
        featureId: db.select().from(t.features).get()!.id, stage: "background", role, modelKey, status: "done", ...usage,
        threadId: expect.stringMatching(/.+/), finishedAt: expect.any(Date),
    });

describe("background model usage", () => {
    it("records every successful background job even with evolution off", async () => {
        const orch = harness();
        await orch.init();
        await orch.act({ type: "setMetaModels", configs: { workType: "Sonnet" } });
        await runToReview(orch);
        await orch.act({ type: "pass" });

        const rows = background();
        expect(rows).toHaveLength(5);
        expect(rows).toEqual(expect.arrayContaining([
            recorded("workType", "Sonnet", USAGE.workType),
            recorded("advisory", "Opus", USAGE.advisory),
            recorded("tasteReview:auto", "Hydrogen", USAGE.tasteReview),
            recorded("reviewChoices", "Opus", USAGE.reviewChoices),
            recorded("distillTaste", "Opus", USAGE.distillTaste),
        ]));
        expect(rows.find(({ role }) => role === "workType")?.threadId).toBe("thread-work-type");

        const overview = loadHistoryOverview(db);
        // With evolution off only verify passes record stage usage; background jobs stay separate.
        expect(overview.usage.map(({ stage }) => stage)).toEqual(["verify"]);
        expect(overview.backgroundUsage).toHaveLength(5);
        expect(overview.backgroundUsage).toContainEqual({
            projectId: "p1", role: "tasteReview", modelKey: "Hydrogen", auto: true, runs: 1, ...USAGE.tasteReview,
        });
    });

    it("keeps background rows alongside stage handoffs when evolution is on", async () => {
        const orch = harness({ enableEvolution: true });
        await orch.init();
        await runToReview(orch);

        expect(background().map(({ role }) => role).sort()).toEqual(["advisory", "reviewChoices", "tasteReview:auto", "workType"]);
        expect(background()).toContainEqual(recorded("workType", "Opus", USAGE.workType));
        const stages = loadHistoryOverview(db).usage.map(({ stage }) => stage);
        expect(stages).toContain("build");
        expect(stages).not.toContain("background");
    });

    it("does not mark a taste review you assigned yourself as auto, and records the model that actually ran", async () => {
        const orch = harness();
        await orch.init();
        await orch.act({ type: "setMetaModels", configs: { tasteReview: "Sonnet", workType: "GPT-6.2 Sol" } });
        await orch.act({ type: "setProviderEnabled", provider: "openai", enabled: false });
        await runToReview(orch);

        expect(background()).toContainEqual(recorded("tasteReview", "Sonnet", USAGE.tasteReview));
        expect(background()).toContainEqual(recorded("workType", "Opus", USAGE.workType));
        expect(background().map(({ role }) => role)).not.toContain("tasteReview:auto");
    });

    it("records nothing for a background job that failed", async () => {
        const orch = harness({ failing: ["work-type", "review-choices", "workflow-advisory:names"] });
        await orch.init();
        await runToReview(orch);

        expect(background().map(({ role }) => role)).toEqual(["tasteReview:auto"]);
    });
});

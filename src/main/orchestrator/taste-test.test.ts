import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModalView, ViewState } from "#shared/contract.ts";
import type { FlowDraft } from "#shared/custom-flows.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import type { RoutingObservation } from "./learning.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let repoDir = "";
let db: Db;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-taste-test-")));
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
    db.insert(t.settings).values({ key: "stageConfigs", value: { design: ["Opus", "Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now }).run();
});

afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
});

const TASTE = "Prefer roomy cards over dense tables.";

function ok(data: unknown, sessionId?: string): AgentResult<any> {
    return { data, text: "ok", sessionId, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } } as AgentResult<any>;
}

type ProxyBody = { site: string; decision: { prototypes?: { id: string; name: string }[]; options?: { id: string }[]; choices?: string[] } };
type ProxyFake = (body: ProxyBody, call: AgentCall<any>) => unknown;

/** Picks the second card, the second rule, answers questions and passes Review, each citing the one note. */
const agreeable: ProxyFake = ({ site, decision }) => ({
    choice: site === "design" ? decision.prototypes![1]!.id : site === "interaction" ? decision.options![1]!.id
        : site === "review" ? "pass" : site === "question" ? decision.choices?.[0] ?? "Follow the system theme." : "triage",
    rejected: [], verdicts: [], chips: [], cited: ["N1"], confidence: 0.7, rationale: "Matches the note.", uncovered: false,
});

function harness(options: { proxy?: ProxyFake; behaviorQuestion?: string } = {}) {
    const calls: AgentCall<any>[] = [];
    const observations: RoutingObservation[] = [];
    const saved: string[] = [];
    const modals: ModalView[] = [];
    const specGaps: unknown[] = [];
    const proxy = options.proxy ?? agreeable;
    let asked = false;
    const runtime = {
        run: async (call: AgentCall<any>) => {
            calls.push(call);
            if (call.role.startsWith("taste-proxy-")) return ok(proxy(JSON.parse(call.prompt) as ProxyBody, call));
            if (call.role === "distill-taste") return ok({ notes: [] });
            if (call.role.startsWith("design:")) {
                return ok({ prototypes: [1, 2, 3].map((n) => ({ name: `${call.modelKey} ${n}`, pitch: `pitch ${n}`, html: `<div>${n}</div>` })) });
            }
            if (call.role === "behavior") {
                if (options.behaviorQuestion && !asked) {
                    asked = true;
                    return ok({ question: options.behaviorQuestion }, "behavior-session");
                }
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
            weights: (_context, candidates) => Object.fromEntries(candidates.map((key) => [key, 0.5])),
        },
        tasteStore: { list: () => [TASTE], save: (key) => { saved.push(key); } },
        enableEvolution: true,
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: (state: ViewState) => {
            if (state.modal) modals.push(state.modal);
            if (state.specGap) specGaps.push(state.specGap);
        },
        emitFlow: () => {},
        pickProject: async () => repoDir,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
    });
    return { orch, calls, observations, saved, modals, specGaps };
}

type Scorecard = Extract<ModalView, { kind: "tasteTest" }>;

async function scorecard(orch: Orchestrator): Promise<Scorecard> {
    await vi.waitFor(() => expect(orch.view().modal?.kind).toBe("tasteTest"), { timeout: 10_000, interval: 20 });
    return orch.view().modal as Scorecard;
}

describe("a Taste Test run", () => {
    it("runs the whole flow with the proxy deciding, shows you no decision, teaches nothing and merges nothing", async () => {
        const { orch, calls, observations, saved, modals, specGaps } = harness();
        await orch.init();
        const mainBefore = gitSync(repoDir, ["rev-parse", "main"]);
        await orch.act({ type: "start", prompt: "Show runs", mode: "tasteTest" });
        const card = await scorecard(orch);

        expect(modals.map(({ kind }) => kind).filter((kind) => ["design", "spec", "behaviorAnswers", "review", "verifyFailed"].includes(kind))).toEqual([]);
        expect(specGaps).toEqual([]);
        expect(card.decisions.map(({ site }) => site)).toEqual(["design", "interaction", "review"]);
        // The proxy decided from your notes, blind to which model made what.
        const proxyCalls = calls.filter((c) => c.role.startsWith("taste-proxy-"));
        expect(proxyCalls).toHaveLength(3);
        for (const call of proxyCalls) {
            expect(call.prompt).toContain(TASTE);
            // (The fake names its prototypes after their models; the proxy is never told which model made one.)
            expect(call.prompt).not.toContain("modelKey");
        }
        expect(card.decisions[0]).toMatchObject({ uncovered: false, cited: [TASTE], confidence: 0.7, scored: true, verdict: null });
        // Its picks went through the usual handlers.
        const design = card.decisions[0]!;
        expect(design.chosen).toEqual([design.options[1]!.id]);
        expect(card.decisions[1]!.answer).toBe("Keep");
        expect(calls.some((c) => c.role === "split" && c.prompt.includes("Keep"))).toBe(true);

        expect(db.select().from(t.decisions).all()).toEqual([]);
        expect(observations).toEqual([]);
        expect(saved).toEqual([]);
        expect(gitSync(repoDir, ["rev-parse", "main"])).toBe(mainBefore);
        expect(card.branch).toBeTruthy();
        expect(orch.view().tasteTest).toMatchObject({ decided: 3 });
    });

    it("turns your grades into evidence: verdicts for taste, the card you'd pick for routing", async () => {
        const { orch, observations, saved } = harness();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs", mode: "tasteTest" });
        const card = await scorecard(orch);
        const [design, interaction, review] = card.decisions;
        const other = design!.options.find((option) => !design!.chosen.includes(option.id) && !option.label.startsWith(design!.answer.split(" ")[0]!))!;

        await orch.act({ type: "tasteTest.grade", decisionId: design!.id, verdict: "disagree", myAnswer: other.id, note: "Too busy" });
        await orch.act({ type: "tasteTest.grade", decisionId: interaction!.id, verdict: "agree" });
        await orch.act({ type: "tasteTest.grade", decisionId: review!.id, verdict: "unsure" });
        await orch.act({ type: "tasteTest.rate", overall: 4 });
        const graded = orch.view().modal as Scorecard;
        expect(graded.scores).toMatchObject({ agreement: 0.5, coverage: 1, graded: 3, total: 3 });
        expect(graded.overall).toBe(4);
        expect(graded.decisions[0]).toMatchObject({ verdict: "disagree", myAnswer: other.id, note: "Too busy" });

        const branch = graded.branch!;
        await orch.act({ type: "tasteTest.finish", keep: false });
        expect(orch.view().modal?.kind).toBe("idea");
        expect(gitSync(repoDir, ["branch", "--list", branch])).toBe("");

        const verdicts = db.select().from(t.decisions).all();
        expect(verdicts.map(({ kind }) => kind)).toEqual(["taste-test-verdict", "taste-test-verdict", "taste-test-verdict"]);
        expect(verdicts[0]!.data).toMatchObject({ site: "design", verdict: "disagree", developerWouldChoose: other.label, note: "Too busy" });
        const otherModel = other.label.split(" ")[0];
        expect(observations.map(({ stage, modelKey, outcome }) => ({ stage, modelKey, outcome }))).toEqual([{ stage: "design", modelKey: otherModel, outcome: "win" }]);
        expect(saved.some((key) => key.endsWith(":taste-test"))).toBe(true);

        const [test] = db.select().from(t.tasteTests).all();
        expect(test).toMatchObject({ status: "discarded", overall: 4, agreement: 0.5, coverage: 1 });
        const features = db.select({ status: t.features.status }).from(t.features).all();
        expect(features).toEqual([{ status: "abandoned" }]);
    });

    it("takes the fixed default and says so when no preference applies", async () => {
        const { orch } = harness({ proxy: () => ({ choice: "", rejected: [], verdicts: [], chips: [], cited: [], confidence: 0.9, rationale: "Nothing on this.", uncovered: true }) });
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs", mode: "tasteTest" });
        const card = await scorecard(orch);
        expect(card.decisions.every(({ uncovered, confidence }) => uncovered && confidence === 0)).toBe(true);
        expect(card.decisions[0]!.chosen).toEqual([card.decisions[0]!.options[0]!.id]);
        expect(card.decisions[1]!.answer).toBe("Close");
        expect(card.scores.coverage).toBe(0);
    });

    it("answers an agent's question in your place", async () => {
        const { orch, calls, specGaps } = harness({ behaviorQuestion: "Should it follow dark mode?" });
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs", mode: "tasteTest" });
        const card = await scorecard(orch);
        expect(specGaps).toEqual([]);
        const question = card.decisions.find(({ site }) => site === "question")!;
        expect(question).toMatchObject({ prompt: expect.stringContaining("Should it follow dark mode?"), answer: "Follow the system theme." });
        const behavior = calls.filter((c) => c.role === "behavior");
        expect(behavior.at(-1)!.prompt).toContain("Follow the system theme.");
    });

    it("may send the work back from Review once, then passes", async () => {
        let reviews = 0;
        const { orch, calls } = harness({
            proxy: (body, call) => body.site === "review" && reviews++ === 0
                ? { choice: "sendBack", rejected: [], verdicts: [], chips: ["More air"], cited: ["N1"], confidence: 0.6, rationale: "Too dense.", uncovered: false }
                : agreeable(body, call),
        });
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs", mode: "tasteTest" });
        const card = await scorecard(orch);
        // The revision keeps the interaction rule locked the first time, as a Review → Design return always does.
        expect(card.decisions.map(({ site }) => site)).toEqual(["design", "interaction", "review", "design", "review"]);
        expect(card.decisions[2]!.answer).toBe("Send back: More air");
        expect(card.decisions[4]!.answer).toBe("Pass");
        expect(calls.filter((c) => c.role.startsWith("design:")).at(-1)!.prompt).toContain("More air");
    });

    it("opens the scorecard again after a restart without asking the proxy again", async () => {
        const first = harness();
        await first.orch.init();
        await first.orch.act({ type: "start", prompt: "Show runs", mode: "tasteTest" });
        await scorecard(first.orch);
        first.orch.dispose();

        const second = harness();
        await second.orch.init();
        const card = await scorecard(second.orch);
        expect(card.decisions).toHaveLength(3);
        expect(second.calls.filter((c) => c.role.startsWith("taste-proxy-"))).toEqual([]);
    });

    it("leaves a normal run as it was: your picks are your decisions", async () => {
        const { orch, calls } = harness();
        await orch.init();
        await orch.act({ type: "start", prompt: "Show runs" });
        expect(orch.view().modal?.kind).toBe("design");
        expect(orch.view().tasteTest).toBeUndefined();
        expect(calls.some((c) => c.role.startsWith("taste-proxy-"))).toBe(false);
    });

    it("decides a custom flow's questions and arena picks the same way, and shows the result on the scorecard", async () => {
        const flow: FlowDraft = {
            name: "Ideas", description: "Ask, pitch, write.",
            stages: [
                { id: "tone", kind: "user", title: "Tone", inputs: [{ kind: "request" }], question: "Which tone?", card: { choices: ["Playful", "Plain"] } },
                { id: "pitch", kind: "arena", title: "Pitch", inputs: [{ kind: "request" }, { kind: "stage", stageId: "tone" }], role: "Inventor", instructions: "Pitch it.", output: "A pitch", contestants: 2, pick: "user", question: "Which pitch?" },
                { id: "write", kind: "agent", title: "Write up", inputs: [{ kind: "stage", stageId: "pitch" }], role: "Writer", instructions: "Write it up.", output: "Markdown" },
            ],
        };
        const { orch, observations, specGaps } = harness({
            proxy: ({ decision }) => ({ choice: decision.choices?.at(-1) ?? "", rejected: [], verdicts: [], chips: [], cited: ["N1"], confidence: 0.5, rationale: "Fits.", uncovered: false }),
        });
        await orch.init();
        const saved = orch.approveFlow(flow);
        await orch.act({ type: "selectFlow", flowId: saved.flowId });
        // The fake answers flow stages with their role and model.
        const run = (orch as unknown as { d: { runtime: { run: (call: AgentCall<any>) => Promise<unknown> } } }).d.runtime;
        const original = run.run;
        run.run = async (call) => call.role.startsWith("custom-flow:") ? ok({ markdown: `${call.role} by ${call.modelKey}` }) : original(call);
        await orch.act({ type: "start", prompt: "A better onboarding", mode: "tasteTest" });
        const card = await scorecard(orch);

        expect(specGaps).toEqual([]);
        expect(card.decisions.map(({ site, answer }) => [site, answer])).toEqual([["question", "Plain"], ["question", "Option 2"]]);
        expect(card.result).toMatch(/^custom-flow:write by /);
        expect(card.branch).toBeUndefined();
        // The arena pick was the proxy's, so routing learned nothing from it.
        expect(observations).toEqual([]);
        await orch.act({ type: "tasteTest.finish", keep: true });
        expect(db.select({ status: t.tasteTests.status }).from(t.tasteTests).all()).toEqual([{ status: "kept" }]);
    });
});

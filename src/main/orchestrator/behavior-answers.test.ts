import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, BehaviorItem, BehaviorTarget, BehaviorVerdict,FlowEvent, ModalView, ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";
import { behaviorPrompt, behaviorSchema } from "./prompts.ts";

let root = "";
let repoDir = "";
let scratchRoot = "";
let db: Db;

const agreeVerdict: BehaviorVerdict = "agree";
const headerBehavior = {
    title: "Keep the wordmark left",
    description: "The ARBITER wordmark stays flush with the left edge of the header across every run stage.",
    summary: "Keep the [[wordmark|mark]] flush left.",
    xray: {
        scope: "APP HEADER STRIP",
        html: '<header style="padding:0"><span data-part="mark">ARBITER</span></header>',
    },
} satisfies Omit<BehaviorItem, "id">;

function gitSync(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function setupFixture() {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-behavior-answers-")));
    repoDir = path.join(root, "repo");
    scratchRoot = path.join(root, "scratch");
    await mkdir(repoDir, { recursive: true });
    gitSync(repoDir, ["init", "-b", "main"]);
    gitSync(repoDir, ["config", "user.name", "Test"]);
    gitSync(repoDir, ["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    await writeFile(path.join(repoDir, "src", "api.ts"), "export const api = 1;\n");
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-m", "init"]);

    db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repoDir, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings).values({
        key: "stageConfigs",
        value: { design: ["Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] },
        updatedAt: now,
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

function defaultDesignAndBuildHandler(
    calls: Array<{ role: string; modelKey: string; prompt: string }>,
    onBehavior: (call: AgentCall<any>) => Promise<AgentResult<any>>,
) {
    return async (call: AgentCall<any>): Promise<AgentResult<any>> => {
        calls.push({ role: call.role, modelKey: call.modelKey, prompt: call.prompt });
        if (call.role.startsWith("design:")) {
            return {
                data: {
                    prototypes: [
                        { name: `${call.modelKey} Compact`, pitch: "Compact layout", html: "<div>Compact</div>" },
                        { name: `${call.modelKey} Expanded`, pitch: "Expanded layout", html: "<div>Expanded</div>" },
                        { name: `${call.modelKey} Minimal`, pitch: "Minimal layout", html: "<div>Minimal</div>" },
                    ],
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            };
        }
        if (call.role === "behavior") {
            return onBehavior(call);
        }
        if (call.role === "split") {
            return {
                data: {
                    testCommand: "npm test",
                    tasks: [{ title: "Core", description: "Implement behavior", files: ["src/api.ts"], testFiles: ["src/api.test.ts"] }],
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            };
        }
        if (call.role.startsWith("build:")) {
            await writeFile(path.join(call.cwd, "src/api.ts"), `export const api = ${calls.length};\n`);
            return { data: undefined, text: "built", sessionId: "b1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
        }
        if (call.role.startsWith("test:")) {
            await writeFile(path.join(call.cwd, "src/api.test.ts"), `// test ${calls.length}\n`);
            return { data: undefined, text: "tested", sessionId: "t1", threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
        }
        if (call.role.startsWith("verify:")) {
            return { data: { verdict: "pass", findings: [], summary: "ok" }, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } };
        }
        throw new Error(`Unexpected role: ${call.role}`);
    };
}

function collectNumbers(value: unknown): number[] {
    if (typeof value === "number") return [value];
    if (Array.isArray(value)) return value.flatMap(collectNumbers);
    if (value && typeof value === "object") return Object.values(value).flatMap(collectNumbers);
    return [];
}

function extractTriageSection(specText: string): string {
    const start = specText.indexOf("## Behavior triage");
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = specText.slice(start);
    const nextHeading = rest.indexOf("\n## ", "## Behavior triage".length);
    return nextHeading >= 0 ? rest.slice(0, nextHeading) : rest;
}

/** Triage headings in order, each with the item and target lines listed under it. */
function triageSections(specText: string): Array<[string, string[]]> {
    const sections: Array<[string, string[]]> = [];
    let open = false;
    for (const line of extractTriageSection(specText).split("\n").slice(1)) {
        if (line.startsWith("### ")) {
            sections.push([line, []]);
            open = true;
        } else if (open && /^(  )?- /.test(line)) {
            sections.at(-1)![1].push(line);
        } else if (line.trim()) {
            open = false;
        }
    }
    return sections;
}

async function reachBehaviorCard(titles: string[]) {
    const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
    const { orch } = makeOrchestrator(
        defaultDesignAndBuildHandler(calls, async () => ({
            data: {
                spec: "Targeted behavior specification.",
                behaviors: titles.map((title) => ({ title, description: `${title} description` })),
            },
            text: "",
            sessionId: undefined,
            threadId: "t",
            usage: { inputTokens: 1, outputTokens: 1 },
        })),
    );
    await orch.init();
    await orch.act({ type: "start", prompt: "Point at elements" });
    const design = orch.view().modal as Extract<ModalView, { kind: "design" }>;
    await orch.act({ type: "pickPrototype", id: design.prototypes[0]!.id });
    expect(orch.view().modal?.kind).toBe("behaviorAnswers");
    return { orch, calls };
}

function behaviorDecisions() {
    return db.select().from(t.decisions).all().filter((row) => row.kind === "behavior-answers");
}

beforeEach(setupFixture);
afterEach(async () => {
    db?.$client.close();
    if (root) await rm(root, { recursive: true, force: true });
});

describe("Targeted behavior answers", () => {
    it("lists targets under their items in every section and adds unreviewed pointed items last without counting them", async () => {
        const { orch, calls } = await reachBehaviorCard([
            "Confirmed item",
            "Important item",
            "Dropped item",
            "Wrong item",
            "Pointed item",
            "Untouched item",
            "Second pointed item",
        ]);
        const mark: BehaviorTarget = { part: "mark", phrase: "wordmark" };

        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [
                { id: "b1", verdict: "agree", targets: [mark] },
                { id: "b2", verdict: "important", targets: [{ part: "run", phrase: "run button", note: "  Keep it one click  " }] },
                { id: "b3", verdict: "notNeeded", targets: [{ part: "badge", phrase: "status badge", note: "   " }] },
                {
                    id: "b4",
                    verdict: "wrong",
                    note: "Ask first",
                    targets: [
                        { part: "delete", phrase: "deletes immediately", note: "Needs a confirmation" },
                        { part: "row", phrase: "the row", note: "" },
                    ],
                },
                { id: "b5", verdict: "unreviewed", targets: [{ part: "search", phrase: "search field", note: "Too narrow" }, mark] },
                { id: "b6", verdict: "unreviewed" },
                { id: "b7", verdict: "unreviewed", targets: [{ part: "tab", phrase: "Archived tab" }] },
                { id: "b99", verdict: "unreviewed", targets: [{ part: "ghost", phrase: "no such item" }] },
            ],
        });

        expect(orch.view().stage).toBe("review");
        const prompt = calls.find((call) => call.role === "split")!.prompt;
        expect(triageSections(prompt)).toEqual([
            ["### Agree / True (confirmed as written)", ["- Confirmed item", '  - "wordmark" [mark]']],
            ["### Important (must implement)", ["- Important item", '  - "run button" [run]: Keep it one click']],
            [expect.stringMatching(/^### Not needed/), ["- Dropped item", '  - "status badge" [badge]']],
            [
                expect.stringMatching(/^### Outright wrong/),
                ["- Wrong item: Ask first", '  - "deletes immediately" [delete]: Needs a confirmation', '  - "the row" [row]'],
            ],
            [
                "### Pointed elements (unreviewed)",
                [
                    "- Pointed item",
                    '  - "search field" [search]: Too narrow',
                    '  - "wordmark" [mark]',
                    "- Second pointed item",
                    '  - "Archived tab" [tab]',
                ],
            ],
        ]);
        expect(prompt).not.toContain("Untouched item");
        expect(prompt).not.toContain("no such item");
        expect(behaviorDecisions()).toHaveLength(1);
        expect(behaviorDecisions()[0]!.data).toMatchObject({ agree: 1, important: 1, notNeeded: 1, wrong: 1 });
    });

    it("proceeds when every answer is unreviewed but one has a target", async () => {
        const { orch, calls } = await reachBehaviorCard(["Pointed item", "Untouched item"]);

        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [
                { id: "b1", verdict: "unreviewed", targets: [{ part: "mark", phrase: "wordmark" }] },
                { id: "b2", verdict: "unreviewed", targets: [] },
            ],
        });

        expect(orch.view().stage).toBe("review");
        const splitPrompt = calls.find((call) => call.role === "split")!.prompt;
        const buildPrompt = calls.find((call) => call.role.startsWith("build:"))!.prompt;
        for (const prompt of [splitPrompt, buildPrompt]) {
            expect(prompt).toContain("## Behavior triage");
            expect(prompt).toMatch(/^### Pointed elements \(unreviewed\)\n(?:[ \t]*\n)*- Pointed item\n  - "wordmark" \[mark\]$/m);
            expect(prompt).not.toContain("Untouched item");
        }
        expect(behaviorDecisions()).toHaveLength(1);
        expect(behaviorDecisions()[0]!.data).toMatchObject({ agree: 0, important: 0, notNeeded: 0, wrong: 0 });
    });

    it("waits when no matching item has a verdict or target, and omits the pointed section when it would be empty", async () => {
        const { orch, calls } = await reachBehaviorCard(["Wrong item", "Untouched item"]);

        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [
                { id: "b1", verdict: "unreviewed", targets: [] },
                { id: "b2", verdict: "unreviewed" },
                { id: "b99", verdict: "unreviewed", targets: [{ part: "ghost", phrase: "no such item" }] },
            ],
        });
        expect(orch.view().modal?.kind).toBe("behaviorAnswers");
        expect(calls.some((call) => call.role === "split")).toBe(false);
        expect(behaviorDecisions()).toHaveLength(0);

        // A target alone explains a wrong verdict; no note is required.
        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [{ id: "b1", verdict: "wrong", targets: [{ part: "delete", phrase: "deletes immediately" }] }],
        });

        expect(orch.view().stage).toBe("review");
        const prompt = calls.find((call) => call.role === "split")!.prompt;
        expect(prompt).toMatch(/^### Outright wrong[^\n]*\n(?:[ \t]*\n)*- Wrong item\n  - "deletes immediately" \[delete\]$/m);
        expect(prompt).not.toContain("### Pointed elements");
    });
});

describe("behaviorSchema and behaviorPrompt", () => {
    it("accepts optional behaviors with optional category and mentions behaviors in prompt instructions", () => {
        expect(behaviorSchema.safeParse({ spec: "Spec without behaviors" }).success).toBe(true);
        expect(behaviorSchema.safeParse({ spec: "Spec with empty behaviors", behaviors: [] }).success).toBe(true);
        expect(
            behaviorSchema.safeParse({
                spec: "Spec with behaviors",
                behaviors: [
                    { title: "Autosave", description: "Saves drafts automatically", category: "Persistence" },
                    { title: "Keyboard submit", description: "Press Cmd+Enter to submit" },
                ],
            }).success,
        ).toBe(true);
        expect(
            behaviorSchema.safeParse({
                spec: "Malformed",
                behaviors: [{ title: "Missing description" }],
            }).success,
        ).toBe(false);

        const { system, prompt } = behaviorPrompt({
            idea: "Add quick capture",
            protoName: "Compact",
            protoHtml: "<div>Compact</div>",
            feedback: "",
        });
        expect(`${system}\n${prompt}`).toMatch(/\bbehaviors\b/i);
    });

    it("preserves the full description, linked summary, and X-Ray and accepts summary-only and legacy items", () => {
        const nonVisual = {
            title: "Retain the draft",
            description: "Save draft text across restarts even if the user has not started a run.",
            summary: "Keep drafts across restarts.",
        };
        const legacy = { title: "Record completion", description: "Record when a run finishes." };
        const parsed = behaviorSchema.parse({
            spec: "Header and persistence behavior.",
            behaviors: [headerBehavior, nonVisual, legacy],
        });

        expect(parsed.behaviors).toEqual([headerBehavior, nonVisual, legacy]);
    });

    it("instructs the Behavior agent to link summary phrases to X-Ray parts", () => {
        const { system } = behaviorPrompt({
            idea: "Keep the wordmark left",
            protoName: "Header",
            protoHtml: "<header>ARBITER</header>",
            feedback: "",
        });

        expect(system).toContain("[[");
        expect(system).toMatch(/\[\[[^\]\n]+\|[^\]\n]+\]\]/);
        expect(system).toContain("data-part");
    });
});

describe("Behavior stage answers card routing", () => {
    it("shows behaviorAnswers before the interaction-rule spec modal, appends Behavior triage, records counts, and continues to Build & Test", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        const { orch } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls, async () => ({
                data: {
                    spec: "Base behavior specification.",
                    behaviors: [
                        { title: "Autosave draft", description: "Saves edits every 2s", category: "Persistence" },
                        { title: "Offline indicator", description: "Displays offline status badge", category: "Status" },
                        { title: "Export CSV", description: "Downloads a CSV file", category: "Export" },
                        { title: "Delete without confirm", description: "Deletes immediately" },
                        { title: "Focus search on slash", description: "Press / to focus search" },
                        headerBehavior,
                    ],
                    decision: {
                        question: "Esc rule",
                        options: [
                            { label: "Close", summary: "Closes immediately", html: "<div/>" },
                            { label: "Confirm", summary: "Prompts before closing", html: "<div/>" },
                        ],
                    },
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            })),
        );

        await orch.init();
        await orch.act({ type: "start", prompt: "Add quick notes" });
        const designModal = orch.view().modal as Extract<ModalView, { kind: "design" }>;
        // Prototypes are shuffled for a blind arena: pick by name.
        await orch.act({ type: "pickPrototype", id: designModal.prototypes.find((p) => p.name === "Hydrogen Compact")!.id });

        expect(orch.view().stage).toBe("spec");
        expect(orch.view().moving).toBe(false);
        expect(orch.view().status).toMatch(/behavior/i);
        expect(calls.some((c) => c.role === "split")).toBe(false);

        const answersModal = orch.view().modal;
        expect(answersModal).toMatchObject({
            kind: "behaviorAnswers",
            specModel: "Hydrogen",
            protoName: "Hydrogen Compact",
            items: [
                { id: "b1", title: "Autosave draft", description: "Saves edits every 2s", category: "Persistence" },
                { id: "b2", title: "Offline indicator", description: "Displays offline status badge", category: "Status" },
                { id: "b3", title: "Export CSV", description: "Downloads a CSV file", category: "Export" },
                { id: "b4", title: "Delete without confirm", description: "Deletes immediately" },
                { id: "b5", title: "Focus search on slash", description: "Press / to focus search" },
                { id: "b6", ...headerBehavior },
            ],
        });

        // Partial triage: b5 remains unreviewed
        const submitAction: Action = {
            type: "submitBehaviorAnswers",
            answers: [
                { id: "b1", verdict: "important" },
                { id: "b2", verdict: "important" },
                { id: "b3", verdict: "notNeeded" },
                { id: "b4", verdict: "wrong", note: "Must show confirmation dialog first" },
                { id: "b5", verdict: "unreviewed" },
                { id: "b6", verdict: agreeVerdict },
            ],
        };
        await orch.act(submitAction);

        const decisionRow = db.select().from(t.decisions).all().find((d) => d.kind === "behavior-answers");
        expect(decisionRow).toBeDefined();
        expect(decisionRow?.stage).toBe("spec");
        expect(decisionRow?.data).toMatchObject({ agree: 1 });
        const numbers = collectNumbers(decisionRow?.data);
        expect(numbers).toEqual(expect.arrayContaining([2, 1]));

        expect(orch.view().stage).toBe("spec");
        expect(orch.view().modal).toMatchObject({
            kind: "spec",
            specModel: "Hydrogen",
            protoName: "Hydrogen Compact",
            decision: { question: "Esc rule" },
        });
        expect(calls.some((c) => c.role === "split")).toBe(false);

        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().stage).toBe("review");

        const splitCall = calls.find((c) => c.role === "split");
        expect(splitCall).toBeDefined();
        const triage = extractTriageSection(splitCall!.prompt);
        const triageHeadings = triage.split("\n").filter((line) => line.startsWith("### "));
        expect(triageHeadings.slice(0, 2)).toEqual([
            "### Agree / True (confirmed as written)",
            "### Important (must implement)",
        ]);
        expect(triage).toMatch(/^### Agree \/ True \(confirmed as written\)\n(?:[ \t]*\n)*- Keep the wordmark left$/m);
        expect(triage).toContain("Autosave draft");
        expect(triage).toContain("Offline indicator");
        expect(triage).toContain("Export CSV");
        expect(triage).toContain("Delete without confirm");
        expect(triage).toContain("Must show confirmation dialog first");
        expect(splitCall!.prompt).toContain("## Locked interaction rule");

        const buildCall = calls.find((c) => c.role.startsWith("build:"));
        expect(buildCall?.prompt).toContain("## Behavior triage");
        expect(buildCall?.prompt).toContain("Autosave draft");
        expect(buildCall?.prompt).toContain("Must show confirmation dialog first");
    });

    it("proceeds straight to Build & Test after submitBehaviorAnswers when decision is absent, and allows wrong items without notes", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        const { orch, states } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls, async () => ({
                data: {
                    spec: "Spec without interaction decision.",
                    behaviors: [
                        { title: "Inline validation", description: "Validate fields on blur" },
                        { title: "Auto-clear on error", description: "Clear all inputs on failure" },
                    ],
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            })),
        );

        await orch.init();
        await orch.act({ type: "start", prompt: "Add validation" });
        const designModal = orch.view().modal as Extract<ModalView, { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: designModal.prototypes[0]!.id });

        expect(orch.view().modal).toMatchObject({
            kind: "behaviorAnswers",
            items: [
                { id: "b1", title: "Inline validation", description: "Validate fields on blur" },
                { id: "b2", title: "Auto-clear on error", description: "Clear all inputs on failure" },
            ],
        });

        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [
                { id: "b1", verdict: "important" },
                { id: "b2", verdict: "wrong" },
            ],
        });

        expect(orch.view().stage).toBe("review");
        expect(states.some((s) => s.modal?.kind === "spec")).toBe(false);

        const splitCall = calls.find((c) => c.role === "split");
        expect(splitCall).toBeDefined();
        const triage = extractTriageSection(splitCall!.prompt);
        expect(triage).toContain("Inline validation");
        expect(triage).toContain("Auto-clear on error");

        const decisionRow = db.select().from(t.decisions).all().find((d) => d.kind === "behavior-answers");
        expect(decisionRow).toBeDefined();
    });

    it("advances a partial review when Agree / True is the only verdict selected", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        const { orch } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls, async () => ({
                data: {
                    spec: "Draft behavior specification.",
                    behaviors: [
                        { title: "Keep the draft", description: "Restore unsent text after a restart." },
                        { title: "Clear after sending", description: "Clear the draft after a successful send." },
                    ],
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            })),
        );

        await orch.init();
        await orch.act({ type: "start", prompt: "Preserve drafts" });
        const designModal = orch.view().modal as Extract<ModalView, { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: designModal.prototypes[0]!.id });
        expect(orch.view().modal?.kind).toBe("behaviorAnswers");

        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [{ id: "b1", verdict: "unreviewed" }, { id: "b2", verdict: "unreviewed" }],
        });
        expect(orch.view().modal?.kind).toBe("behaviorAnswers");
        expect(calls.some((call) => call.role === "split")).toBe(false);
        expect(db.select().from(t.decisions).all().some((row) => row.kind === "behavior-answers")).toBe(false);

        await orch.act({
            type: "submitBehaviorAnswers",
            answers: [{ id: "b1", verdict: agreeVerdict }, { id: "b2", verdict: "unreviewed" }],
        });

        expect(orch.view().stage).toBe("review");
        const splitCall = calls.find((call) => call.role === "split");
        expect(splitCall).toBeDefined();
        const triage = extractTriageSection(splitCall!.prompt);
        expect(triage).toContain("### Agree / True (confirmed as written)");
        expect(triage).toContain("- Keep the draft");
        expect(triage).not.toContain("Clear after sending");
        const decision = db.select().from(t.decisions).all().find((row) => row.kind === "behavior-answers");
        expect(decision?.data).toMatchObject({ agree: 1 });
    });

    it("skips behaviorAnswers and proceeds as today when behaviors is absent or empty", async () => {
        const calls1: Array<{ role: string; modelKey: string; prompt: string }> = [];
        const { orch: orchAbsent, states: statesAbsent } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls1, async () => ({
                data: {
                    spec: "Spec with absent behaviors.",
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
            })),
        );

        await orchAbsent.init();
        await orchAbsent.act({ type: "start", prompt: "Absent behaviors" });
        const design1 = orchAbsent.view().modal as Extract<ModalView, { kind: "design" }>;
        await orchAbsent.act({ type: "pickPrototype", id: design1.prototypes[0]!.id });

        expect(orchAbsent.view().modal?.kind).toBe("spec");
        expect(statesAbsent.some((s) => s.modal?.kind === "behaviorAnswers")).toBe(false);
        await orchAbsent.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orchAbsent.view().stage).toBe("review");
        expect(calls1.find((c) => c.role === "split")?.prompt).not.toContain("## Behavior triage");

        await orchAbsent.act({ type: "reset" });

        const calls2: Array<{ role: string; modelKey: string; prompt: string }> = [];
        const { orch: orchEmpty, states: statesEmpty } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls2, async () => ({
                data: {
                    spec: "Spec with empty behaviors.",
                    behaviors: [],
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            })),
        );

        await orchEmpty.init();
        await orchEmpty.act({ type: "start", prompt: "Empty behaviors" });
        const design2 = orchEmpty.view().modal as Extract<ModalView, { kind: "design" }>;
        await orchEmpty.act({ type: "pickPrototype", id: design2.prototypes[0]!.id });

        expect(orchEmpty.view().stage).toBe("review");
        expect(statesEmpty.some((s) => s.modal?.kind === "behaviorAnswers")).toBe(false);
        expect(calls2.find((c) => c.role === "split")?.prompt).not.toContain("## Behavior triage");
    });

    it("ignores submitBehaviorAnswers unless stage is spec and behaviorAnswers is pending", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        const { orch } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls, async () => ({
                data: {
                    spec: "Base spec.",
                    behaviors: [{ title: "Item 1", description: "Desc 1" }],
                    decision: {
                        question: "Rule",
                        options: [
                            { label: "A", summary: "Rule A", html: "<div/>" },
                            { label: "B", summary: "Rule B", html: "<div/>" },
                        ],
                    },
                },
                text: "",
                sessionId: undefined,
                threadId: "t",
                usage: { inputTokens: 1, outputTokens: 1 },
            })),
        );

        await orch.init();
        // Ignored on idea stage
        await orch.act({ type: "submitBehaviorAnswers", answers: [{ id: "b1", verdict: "important" }] });
        expect(orch.view().stage).toBe("idea");

        await orch.act({ type: "start", prompt: "Test guards" });
        expect(orch.view().stage).toBe("design");
        // Ignored on design stage
        await orch.act({ type: "submitBehaviorAnswers", answers: [{ id: "b1", verdict: "important" }] });
        expect(orch.view().stage).toBe("design");
        expect(orch.view().modal?.kind).toBe("design");

        const designModal = orch.view().modal as Extract<ModalView, { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: designModal.prototypes[0]!.id });
        expect(orch.view().modal?.kind).toBe("behaviorAnswers");

        // Valid submission transitions to spec modal
        await orch.act({ type: "submitBehaviorAnswers", answers: [{ id: "b1", verdict: "important" }] });
        expect(orch.view().modal?.kind).toBe("spec");

        // Duplicate submission while on spec decision modal (card no longer pending) is ignored
        await orch.act({ type: "submitBehaviorAnswers", answers: [{ id: "b1", verdict: "wrong", note: "Should be ignored" }] });
        expect(orch.view().modal?.kind).toBe("spec");
        expect(db.select().from(t.decisions).all().filter((d) => d.kind === "behavior-answers")).toHaveLength(1);

        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().stage).toBe("review");

        const splitPrompt = calls.find((c) => c.role === "split")!.prompt;
        expect(splitPrompt).not.toContain("Should be ignored");

        // Ignored on review stage
        await orch.act({ type: "submitBehaviorAnswers", answers: [{ id: "b1", verdict: "notNeeded" }] });
        expect(orch.view().stage).toBe("review");
        expect(db.select().from(t.decisions).all().filter((d) => d.kind === "behavior-answers")).toHaveLength(1);
    });

    it("skips behaviorAnswers on iteration > 1 Review -> Design auto-carry when behaviorChoice is already locked", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        let behaviorCalls = 0;
        const { orch, states } = makeOrchestrator(
            defaultDesignAndBuildHandler(calls, async () => {
                behaviorCalls += 1;
                return {
                    data: {
                        spec: `Spec v${behaviorCalls}`,
                        behaviors: [
                            { title: `Behavior ${behaviorCalls}`, description: "Discrete behavior" },
                        ],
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
            }),
        );

        await orch.init();
        await orch.act({ type: "start", prompt: "Auto-carry test" });
        const design1 = orch.view().modal as Extract<ModalView, { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: design1.prototypes[0]!.id });
        expect(orch.view().modal?.kind).toBe("behaviorAnswers");
        await orch.act({ type: "submitBehaviorAnswers", answers: [{ id: "b1", verdict: "important" }] });
        await orch.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch.view().stage).toBe("review");

        const stateCountBeforeReturn = states.length;
        await orch.act({ type: "sendBack", target: "design", chips: [], text: "Refine spacing" });
        expect(orch.view().stage).toBe("design");
        expect(orch.view().iteration).toBe(2);

        const design2 = orch.view().modal as Extract<ModalView, { kind: "design" }>;
        await orch.act({ type: "pickPrototype", id: design2.prototypes[0]!.id });

        expect(behaviorCalls).toBe(2);
        expect(orch.view().stage).toBe("review");
        const iter2States = states.slice(stateCountBeforeReturn);
        expect(iter2States.some((s) => s.modal?.kind === "behaviorAnswers")).toBe(false);
        expect(iter2States.some((s) => s.modal?.kind === "spec")).toBe(false);
        expect(db.select().from(t.decisions).all().filter((d) => d.kind === "behavior-answers")).toHaveLength(1);
    });

    it("re-shows pending behaviorAnswers on restart and on stop/retry resume", async () => {
        const calls: Array<{ role: string; modelKey: string; prompt: string }> = [];
        let behaviorCalls = 0;
        let blockFirstBehavior = null as (() => void) | null;
        let firstBehaviorStarted: (() => void) | null = null;
        const firstBehaviorPromise = new Promise<void>((resolve) => {
            firstBehaviorStarted = resolve;
        });

        const handler = defaultDesignAndBuildHandler(calls, async () => {
            behaviorCalls += 1;
            if (behaviorCalls === 1) {
                firstBehaviorStarted?.();
                await new Promise<void>((resolve) => {
                    blockFirstBehavior = resolve;
                });
            }
            return {
                data: {
                    spec: "Resumable spec.",
                    behaviors: [
                        { title: "Persist draft", description: "Keep draft across restarts", category: "State" },
                        { title: "Show badge", description: "Show status badge" },
                    ],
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
        });

        const { orch: orch1 } = makeOrchestrator(handler);
        await orch1.init();
        await orch1.act({ type: "start", prompt: "Resume behavior answers" });
        const design = orch1.view().modal as Extract<ModalView, { kind: "design" }>;

        // Stop mid-runBehavior, then retry -> lands on behaviorAnswers
        const pickPromise = orch1.act({ type: "pickPrototype", id: design.prototypes[0]!.id });
        await firstBehaviorPromise;
        await orch1.act({ type: "stop" });
        blockFirstBehavior?.();
        await pickPromise;
        expect(orch1.view().modal).toMatchObject({ kind: "error", canRetry: true });

        await orch1.act({ type: "retry" });
        expect(behaviorCalls).toBe(2);
        expect(orch1.view().stage).toBe("spec");
        expect(orch1.view().modal).toMatchObject({
            kind: "behaviorAnswers",
            specModel: "Hydrogen",
            items: [
                { id: "b1", title: "Persist draft", description: "Keep draft across restarts", category: "State" },
                { id: "b2", title: "Show badge", description: "Show status badge" },
            ],
        });

        // Restart while waiting on behaviorAnswers -> re-shows card without re-running behavior
        orch1.dispose();
        const { orch: orch2 } = makeOrchestrator(handler);
        await orch2.init();
        await vi.waitFor(() => {
            expect(orch2.view().modal).toMatchObject({
                kind: "behaviorAnswers",
                specModel: "Hydrogen",
                items: [
                    { id: "b1", title: "Persist draft", description: "Keep draft across restarts", category: "State" },
                    { id: "b2", title: "Show badge", description: "Show status badge" },
                ],
            });
        });
        expect(behaviorCalls).toBe(2);

        // Paused + retry while answers are pending -> re-shows behaviorAnswers without re-running behavior
        const featureId = orch2.view().featureId!;
        orch2.dispose();
        db.update(t.features).set({ status: "paused", updatedAt: new Date() }).where(eq(t.features.id, featureId)).run();

        const { orch: orch3 } = makeOrchestrator(handler);
        await orch3.init();
        expect(orch3.view().modal).toMatchObject({ kind: "error", canRetry: true });
        await orch3.act({ type: "retry" });
        expect(orch3.view().modal).toMatchObject({
            kind: "behaviorAnswers",
            items: [
                { id: "b1", title: "Persist draft" },
                { id: "b2", title: "Show badge" },
            ],
        });
        expect(behaviorCalls).toBe(2);

        // Completing answers after resume finishes the pipeline cleanly
        await orch3.act({
            type: "submitBehaviorAnswers",
            answers: [
                { id: "b1", verdict: "important" },
                { id: "b2", verdict: "notNeeded" },
            ],
        });
        expect(orch3.view().modal?.kind).toBe("spec");
        await orch3.act({ type: "lockBehavior", optionId: "opt0" });
        expect(orch3.view().stage).toBe("review");
    });
});

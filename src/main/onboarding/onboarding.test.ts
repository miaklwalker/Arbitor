import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountStatus, Action, CalibrationQuestion, OnboardingStep, OnboardingView, ScanState } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, type StageConfigs } from "#shared/models.ts";
import * as onboardingModule from "./onboarding.ts";
import {
    CALIBRATION_QUESTIONS,
    defaultPools,
    detectStack,
    initialOnboarding,
    reduceOnboarding,
    toggleModel,
} from "./onboarding.ts";

type State = ReturnType<typeof initialOnboarding>;
type ReducerEvent = Parameters<typeof reduceOnboarding>[1];
type OnboardingAction = Extract<Action, { type: `onboarding.${string}` }>;

const BOTH_CONNECTED: AccountStatus[] = [
    { provider: "claude-code", label: "Claude Code", state: "connected", models: ["Opus", "Sonnet"] },
    { provider: "antigravity", label: "Antigravity", state: "connected", models: ["Hydrogen"] },
];

const CLAUDE_ONLY: AccountStatus[] = [
    { provider: "claude-code", label: "Claude Code", state: "connected", models: ["Opus", "Sonnet"] },
    { provider: "antigravity", label: "Antigravity", state: "missing", models: [], reason: "not installed" },
];

const ANTIGRAVITY_ONLY: AccountStatus[] = [
    { provider: "claude-code", label: "Claude Code", state: "missing", models: [], reason: "not logged in" },
    { provider: "antigravity", label: "Antigravity", state: "connected", models: ["Hydrogen"] },
];

const BOTH_MISSING: AccountStatus[] = [
    { provider: "claude-code", label: "Claude Code", state: "missing", models: [], reason: "not found" },
    { provider: "antigravity", label: "Antigravity", state: "missing", models: [], reason: "timed out" },
];

/** Projects `OnboardingState` to the public `OnboardingView` shape so assertions check spec fields cleanly. */
function viewOf(state: State): Omit<OnboardingView, "kind"> {
    const mod = onboardingModule as Record<string, unknown>;
    for (const fnName of ["toOnboardingView", "onboardingView", "toView", "viewOnboarding"]) {
        const fn = mod[fnName];
        if (typeof fn === "function") {
            const v = (fn as (s: State) => OnboardingView)(state);
            return v;
        }
    }
    const raw = state as unknown as Record<string, unknown>;
    const cal = raw.calibration as OnboardingView["calibration"] | undefined;
    if (cal) {
        return {
            step: raw.step as OnboardingStep,
            accounts: raw.accounts as AccountStatus[],
            scan: raw.scan as ScanState,
            stageConfigs: raw.stageConfigs as StageConfigs,
            verifyBlocked: Boolean(raw.verifyBlocked),
            calibration: cal,
        };
    }
    const index = Number(raw.calibrationIndex ?? raw.index ?? 0);
    const skipped = Boolean(raw.skipped ?? false);
    const step = raw.step as OnboardingStep;
    return {
        step,
        accounts: raw.accounts as AccountStatus[],
        scan: raw.scan as ScanState,
        stageConfigs: raw.stageConfigs as StageConfigs,
        verifyBlocked: Boolean(raw.verifyBlocked),
        calibration: {
            index,
            total: CALIBRATION_QUESTIONS.length,
            question: step === "ready" || skipped ? null : (CALIBRATION_QUESTIONS[index] ?? null),
            picks: (raw.picks as Record<string, "a" | "b">) ?? {},
            skipped,
        },
    };
}

/** Transitions a state on the `scan` step into `{ kind: "scanning", path }` via reducer event or state projection. */
function startScanning(state: State, repoPath: string): State {
    const candidates: unknown[] = [
        { type: "scanStarted", path: repoPath },
        { type: "scanning", path: repoPath },
        { type: "startScan", path: repoPath },
        { type: "repoChosen", path: repoPath },
        { type: "choseRepo", path: repoPath },
        { type: "onboarding.scan", path: repoPath },
        { type: "onboarding.chooseRepo", path: repoPath },
    ];
    for (const event of candidates) {
        const next = reduceOnboarding(state, event as Parameters<typeof reduceOnboarding>[1]);
        const v = viewOf(next);
        if (v.scan.kind === "scanning" && v.scan.path === repoPath) return next;
    }
    return { ...(state as object), scan: { kind: "scanning", path: repoPath } } as unknown as State;
}

function advanceToScan(accounts: AccountStatus[] = BOTH_CONNECTED): State {
    const s0 = initialOnboarding();
    const s1 = reduceOnboarding(s0, { type: "detected", accounts });
    return reduceOnboarding(s1, { type: "onboarding.continue" });
}

function advanceToPropose(accounts: AccountStatus[] = BOTH_CONNECTED): State {
    const onScan = advanceToScan(accounts);
    return reduceOnboarding(onScan, { type: "onboarding.skipScan" });
}

function advanceToCalibrate(accounts: AccountStatus[] = BOTH_CONNECTED): State {
    const onPropose = advanceToPropose(accounts);
    return reduceOnboarding(onPropose, { type: "onboarding.continue" });
}

function advanceToReadyAllPicked(accounts: AccountStatus[] = BOTH_CONNECTED): State {
    let s = advanceToCalibrate(accounts);
    const choices: Array<"a" | "b"> = ["a", "b", "a", "b"];
    for (let i = 0; i < CALIBRATION_QUESTIONS.length; i++) {
        const q = CALIBRATION_QUESTIONS[i];
        if (!q) throw new Error("Missing calibration question");
        s = reduceOnboarding(s, { type: "onboarding.pick", questionId: q.id, choice: choices[i] ?? "a" });
    }
    return s;
}

describe("CALIBRATION_QUESTIONS", () => {
    it("contains the exact 4 spec questions in order", () => {
        const expected: CalibrationQuestion[] = [
            {
                id: "esc-with-text",
                prompt: "Esc inside a modal with text typed",
                a: "Clears the text, second Esc closes",
                b: "Closes straight away",
            },
            {
                id: "empty-list",
                prompt: "A list with nothing in it yet",
                a: "One quiet line of text",
                b: "Illustration and a button",
            },
            {
                id: "invalid-field",
                prompt: "A form field is invalid",
                a: "Note under the field",
                b: "Toast in the corner",
            },
            {
                id: "run-list-density",
                prompt: "A list of runs",
                a: "Compact rows",
                b: "Roomy cards",
            },
        ];
        expect(CALIBRATION_QUESTIONS).toEqual(expected);
    });
});

describe("defaultPools", () => {
    it("keeps DEFAULT_STAGE_CONFIGS when all models are available", () => {
        expect(defaultPools(["Opus", "Hydrogen", "Sonnet"])).toEqual({
            configs: DEFAULT_STAGE_CONFIGS,
            verifyBlocked: false,
        });
    });

    it("refills spec to Opus when only Claude Code is connected (§10.3)", () => {
        expect(defaultPools(["Opus", "Sonnet"])).toEqual({
            configs: {
                design: ["Opus", "Sonnet"],
                spec: ["Opus"],
                verify: ["Opus"],
            },
            verifyBlocked: false,
        });
    });

    it("empties verify and sets verifyBlocked when only Antigravity is connected (§10.4)", () => {
        expect(defaultPools(["Hydrogen"])).toEqual({
            configs: {
                design: ["Hydrogen"],
                spec: ["Hydrogen"],
                verify: [],
            },
            verifyBlocked: true,
        });
    });

    it("refills empty design and spec pools to the first available model", () => {
        expect(defaultPools(["Sonnet"])).toEqual({
            configs: {
                design: ["Sonnet"],
                spec: ["Sonnet"],
                verify: [],
            },
            verifyBlocked: true,
        });
    });

    it("sets verifyBlocked when no models are available", () => {
        const res = defaultPools([]);
        expect(res.verifyBlocked).toBe(true);
        expect(res.configs.verify).toEqual([]);
    });

    it("keeps pools in MODELS order", () => {
        const res = defaultPools(["Sonnet", "Opus"]);
        expect(res.configs.design).toEqual(["Opus", "Sonnet"]);
    });
});

describe("toggleModel", () => {
    const all = ["Opus", "Hydrogen", "Sonnet"];

    it("ignores models that are not in available (§10.5)", () => {
        const start: StageConfigs = { design: ["Opus", "Sonnet"], spec: ["Opus"], verify: ["Opus"] };
        const next = toggleModel(start, "design", "Hydrogen", ["Opus", "Sonnet"]);
        expect(next).toEqual(start);
    });

    it("appends an available model not in the pool while keeping MODELS order (§10.5)", () => {
        const start: StageConfigs = { design: ["Sonnet"], spec: ["Hydrogen"], verify: ["Opus"] };
        const withHydrogen = toggleModel(start, "design", "Hydrogen", all);
        expect(withHydrogen.design).toEqual(["Hydrogen", "Sonnet"]);
        const withOpus = toggleModel(withHydrogen, "design", "Opus", all);
        expect(withOpus.design).toEqual(["Opus", "Hydrogen", "Sonnet"]);
    });

    it("removes a model when other models remain, and never produces an empty pool (§10.5)", () => {
        const start: StageConfigs = { design: ["Opus", "Sonnet"], spec: ["Hydrogen"], verify: ["Opus"] };
        const oneLeft = toggleModel(start, "design", "Opus", all);
        expect(oneLeft.design).toEqual(["Sonnet"]);
        const stillOne = toggleModel(oneLeft, "design", "Sonnet", all);
        expect(stillOne.design).toEqual(["Sonnet"]);
        expect(toggleModel(start, "spec", "Hydrogen", all).spec).toEqual(["Hydrogen"]);
    });

    it("never removes the last opusClass model from verify even when non-Opus models remain (§10.5)", () => {
        const start: StageConfigs = { design: ["Opus"], spec: ["Hydrogen"], verify: ["Opus", "Hydrogen"] };
        const triedRemovingOpus = toggleModel(start, "verify", "Opus", all);
        expect(triedRemovingOpus.verify).toEqual(["Opus", "Hydrogen"]);

        const removedHydrogen = toggleModel(start, "verify", "Hydrogen", all);
        expect(removedHydrogen.verify).toEqual(["Opus"]);

        const triedRemovingSoleOpus = toggleModel(removedHydrogen, "verify", "Opus", all);
        expect(triedRemovingSoleOpus.verify).toEqual(["Opus"]);
    });

    it("does not mutate the input configs object", () => {
        const start: StageConfigs = { design: ["Opus", "Sonnet"], spec: ["Hydrogen"], verify: ["Opus"] };
        const snapshot = structuredClone(start);
        toggleModel(start, "design", "Hydrogen", all);
        expect(start).toEqual(snapshot);
    });
});

describe("detectStack", () => {
    it("returns [] on empty files and never throws on malformed JSON (§10.7)", () => {
        expect(detectStack({})).toEqual([]);
        expect(() =>
            detectStack({
                "package.json": "{ not valid json ",
                "tsconfig.json": "<<<broken",
                ".prettierrc": "{bad",
                ".prettierrc.json": "[oops",
            }),
        ).not.toThrow();
        // tsconfig.json presence still counts or broken package.json doesn't prevent reading valid source style
        const chips = detectStack({
            "package.json": "{broken",
            ".editorconfig": "root = true\n[*]\nindent_style = tab\n",
            ".prettierrc": '{"semi": false}',
        });
        expect(chips).toContain("tabs");
        expect(chips).toContain("no semicolons");
    });

    it("detects Arbiter's own package.json and tsconfig.json with 4-space semicolon sources (§10.6)", () => {
        const pkg = readFileSync(path.resolve("package.json"), "utf8");
        const tsconfig = readFileSync(path.resolve("tsconfig.json"), "utf8");
        const sample = [
            'import { describe } from "vitest";',
            "",
            "export function add(a: number, b: number): number {",
            "    const sum = a + b;",
            "    return sum;",
            "}",
        ].join("\n");
        expect(
            detectStack({
                "package.json": pkg,
                "tsconfig.json": tsconfig,
                "src/sample.ts": sample,
            }),
        ).toEqual(["electron", "react", "tailwind v4", "drizzle · sqlite", "vitest", "typescript", "4-space"]);
    });

    it("emits deduplicated chips in fixed category order: framework, UI, styling, data, tests, language, indent, semicolons", () => {
        const files: Record<string, string> = {
            "package.json": JSON.stringify({
                dependencies: {
                    next: "15.0.0",
                    vue: "3.5.0",
                    "@prisma/client": "6.0.0",
                },
                devDependencies: {
                    prisma: "6.0.0",
                    tailwindcss: "^3.4.12",
                    jest: "29.7.0",
                    typescript: "5.7.0",
                },
            }),
            "tsconfig.json": "{}",
            ".editorconfig": "[*]\nindent_size = 2\n",
            ".prettierrc.json": '{"semi": false}',
        };
        expect(detectStack(files)).toEqual([
            "next",
            "vue",
            "tailwind v3",
            "prisma",
            "jest",
            "typescript",
            "2-space",
            "no semicolons",
        ]);
    });

    it("handles drizzle alone, svelte, and unparseable tailwind versions", () => {
        const files: Record<string, string> = {
            "package.json": JSON.stringify({
                dependencies: {
                    svelte: "5.0.0",
                    "drizzle-orm": "0.45.0",
                    tailwindcss: "latest",
                },
            }),
        };
        expect(detectStack(files)).toEqual(["svelte", "tailwind", "drizzle"]);
    });

    it("prioritises .editorconfig for indent and falls back to source samples", () => {
        const fourSpaceSrc = "function x() {\n    const a = 1;\n    return a;\n}\n";
        expect(
            detectStack({
                ".editorconfig": "[*]\nindent_style = tab\nindent_size = 4\n",
                "src/a.ts": fourSpaceSrc,
            }),
        ).toEqual(["tabs"]);

        expect(
            detectStack({
                ".editorconfig": "[*]\nindent_style = space\nindent_size = 2\n",
                "src/a.ts": fourSpaceSrc,
            }),
        ).toEqual(["2-space"]);

        expect(detectStack({ "src/a.ts": "function t() {\n\tconst a = 1;\n\treturn a;\n}\n" })).toEqual(["tabs"]);
        expect(detectStack({ "src/a.ts": "function s() {\n  const a = 1;\n  return a;\n}\n" })).toEqual(["2-space"]);
    });

    it("prioritises prettier semi config and otherwise uses the 80% statement-line heuristic", () => {
        const noSemiSrc = [
            'import x from "x"',
            "const a = 1",
            "const b = 2",
            "const c = 3",
            "const d = 4",
            "export default a + b + c + d",
        ].join("\n");
        const mostlySemiSrc = [
            'import x from "x";',
            "const a = 1;",
            "const b = 2;",
            "const c = 3;",
            "const d = 4",
        ].join("\n");

        expect(detectStack({ "src/a.ts": noSemiSrc })).toContain("no semicolons");
        expect(detectStack({ "src/a.ts": mostlySemiSrc })).not.toContain("no semicolons");

        // semi: true suppresses the chip even when source files omit semicolons
        expect(detectStack({ ".prettierrc": '{"semi": true}', "src/a.ts": noSemiSrc })).not.toContain("no semicolons");

        // prettier.config.* with semi: false forces "no semicolons" even when sources have semicolons
        expect(detectStack({ "prettier.config.mjs": "export default { semi: false };\n", "src/a.ts": mostlySemiSrc })).toContain(
            "no semicolons",
        );
    });
});

describe("initialOnboarding & reduceOnboarding", () => {
    it("starts at connect with Claude Code then Antigravity both detecting", () => {
        const s = initialOnboarding();
        const v = viewOf(s);
        expect(v.step).toBe("connect");
        expect(v.accounts).toEqual([
            { provider: "claude-code", label: "Claude Code", state: "detecting", models: [] },
            { provider: "antigravity", label: "Antigravity", state: "detecting", models: [] },
            { provider: "openai", label: "OpenAI", state: "detecting", models: [] },
            { provider: "muse", label: "Muse Code", state: "detecting", models: [] },
        ]);
        expect(v.scan).toEqual({ kind: "idle" });
        expect(v.stageConfigs).toEqual(DEFAULT_STAGE_CONFIGS);
        expect(v.verifyBlocked).toBe(false);
        expect(v.calibration).toEqual({
            index: 0,
            total: 4,
            question: CALIBRATION_QUESTIONS[0],
            picks: {},
            skipped: false,
        });
    });

    it("blocks Continue on connect while any account is detecting or both are missing, and retryDetect re-enters detecting (§10.2)", () => {
        const s0 = initialOnboarding();
        expect(reduceOnboarding(s0, { type: "onboarding.continue" })).toEqual(s0);

        const partial = reduceOnboarding(s0, {
            type: "detected",
            accounts: [
                { provider: "claude-code", label: "Claude Code", state: "connected", models: ["Opus", "Sonnet"] },
                { provider: "antigravity", label: "Antigravity", state: "detecting", models: [] },
            ],
        });
        expect(reduceOnboarding(partial, { type: "onboarding.continue" })).toEqual(partial);

        const missing = reduceOnboarding(s0, { type: "detected", accounts: BOTH_MISSING });
        expect(reduceOnboarding(missing, { type: "onboarding.continue" })).toEqual(missing);

        const retried = reduceOnboarding(missing, { type: "onboarding.retryDetect" });
        const rv = viewOf(retried);
        expect(rv.step).toBe("connect");
        expect(rv.accounts.map((a) => a.state)).toEqual(["detecting", "detecting", "detecting", "detecting"]);
        expect(rv.accounts.map((a) => a.models)).toEqual([[], [], [], []]);
    });

    it("computes pools on detected and advances from connect to scan when >= 1 account is connected (§10.3, §10.4)", () => {
        const claudeState = reduceOnboarding(initialOnboarding(), { type: "detected", accounts: CLAUDE_ONLY });
        const cv = viewOf(claudeState);
        expect(cv.stageConfigs).toEqual({ design: ["Opus", "Sonnet"], spec: ["Opus"], verify: ["Opus"] });
        expect(cv.verifyBlocked).toBe(false);
        expect(viewOf(reduceOnboarding(claudeState, { type: "onboarding.continue" })).step).toBe("scan");

        const agyState = reduceOnboarding(initialOnboarding(), { type: "detected", accounts: ANTIGRAVITY_ONLY });
        const av = viewOf(agyState);
        expect(av.stageConfigs).toEqual({ design: ["Hydrogen"], spec: ["Hydrogen"], verify: [] });
        expect(av.verifyBlocked).toBe(true);
        const agyScan = reduceOnboarding(agyState, { type: "onboarding.continue" });
        expect(viewOf(agyScan).step).toBe("scan");
        const agyPropose = reduceOnboarding(agyScan, { type: "onboarding.skipScan" });
        expect(viewOf(agyPropose).step).toBe("propose");
        // §10.4: continue on propose is ignored when verifyBlocked is true
        expect(reduceOnboarding(agyPropose, { type: "onboarding.continue" })).toEqual(agyPropose);
    });

    it("handles scan lifecycle: block Continue while scanning, keep done on Continue, clear error on Continue, rescan", () => {
        const onScan = advanceToScan();

        // Idle Continue behaves like Skip -> propose with idle scan
        const skippedViaContinue = reduceOnboarding(onScan, { type: "onboarding.continue" });
        expect(viewOf(skippedViaContinue).step).toBe("propose");
        expect(viewOf(skippedViaContinue).scan).toEqual({ kind: "idle" });

        // Scanning blocks Continue
        const scanning = startScanning(onScan, "/tmp/arbiter");
        expect(viewOf(scanning).scan).toEqual({ kind: "scanning", path: "/tmp/arbiter" });
        expect(reduceOnboarding(scanning, { type: "onboarding.continue" })).toEqual(scanning);

        // Scanned -> done; Continue preserves done
        const scanned = reduceOnboarding(scanning, {
            type: "scanned",
            path: "/tmp/arbiter",
            name: "arbiter",
            chips: ["electron", "typescript"],
        });
        expect(viewOf(scanned).scan).toEqual({
            kind: "done",
            path: "/tmp/arbiter",
            name: "arbiter",
            chips: ["electron", "typescript"],
        });
        const proposedWithRepo = reduceOnboarding(scanned, { type: "onboarding.continue" });
        expect(viewOf(proposedWithRepo).step).toBe("propose");
        expect(viewOf(proposedWithRepo).scan).toEqual({
            kind: "done",
            path: "/tmp/arbiter",
            name: "arbiter",
            chips: ["electron", "typescript"],
        });

        // Rescan on done returns to scanning for the same path
        const rescanning = reduceOnboarding(scanned, { type: "onboarding.scan" });
        expect(viewOf(rescanning).scan).toEqual({ kind: "scanning", path: "/tmp/arbiter" });

        // scanFailed -> error; Continue on error behaves like Skip
        const failed = reduceOnboarding(rescanning, {
            type: "scanFailed",
            path: "/tmp/arbiter",
            message: "Not a git repository.",
        });
        expect(viewOf(failed).scan).toEqual({
            kind: "error",
            path: "/tmp/arbiter",
            message: "Not a git repository.",
        });
        const continuedAfterError = reduceOnboarding(failed, { type: "onboarding.continue" });
        expect(viewOf(continuedAfterError).step).toBe("propose");
        expect(viewOf(continuedAfterError).scan).toEqual({ kind: "idle" });
    });

    it("skipScan while scanning moves to propose with idle scan and ignores late scanned/scanFailed events (§10.8)", () => {
        const scanning = startScanning(advanceToScan(), "/tmp/slow-repo");
        const skipped = reduceOnboarding(scanning, { type: "onboarding.skipScan" });
        expect(viewOf(skipped).step).toBe("propose");
        expect(viewOf(skipped).scan).toEqual({ kind: "idle" });

        const afterLateScan = reduceOnboarding(skipped, {
            type: "scanned",
            path: "/tmp/slow-repo",
            name: "slow-repo",
            chips: ["typescript"],
        });
        expect(afterLateScan).toEqual(skipped);

        const afterLateFail = reduceOnboarding(skipped, {
            type: "scanFailed",
            path: "/tmp/slow-repo",
            message: "Scan timed out.",
        });
        expect(afterLateFail).toEqual(skipped);
    });

    it("toggles models on propose using available models from connected accounts", () => {
        const onPropose = advanceToPropose(CLAUDE_ONLY);
        expect(viewOf(onPropose).stageConfigs.design).toEqual(["Opus", "Sonnet"]);

        // Hydrogen is unavailable under CLAUDE_ONLY -> no-op
        expect(
            reduceOnboarding(onPropose, { type: "onboarding.toggleModel", stage: "design", model: "Hydrogen" }),
        ).toEqual(onPropose);

        // Removing Opus from design leaves ["Sonnet"]
        const droppedOpus = reduceOnboarding(onPropose, { type: "onboarding.toggleModel", stage: "design", model: "Opus" });
        expect(viewOf(droppedOpus).stageConfigs.design).toEqual(["Sonnet"]);

        // Adding Opus back restores MODELS order ["Opus", "Sonnet"]
        const readdedOpus = reduceOnboarding(droppedOpus, { type: "onboarding.toggleModel", stage: "design", model: "Opus" });
        expect(viewOf(readdedOpus).stageConfigs.design).toEqual(["Opus", "Sonnet"]);
    });

    it("guards calibration picks by current questionId, moves to ready after 4 picks, and supports skipCalibration (§10.9)", () => {
        const s0 = advanceToCalibrate();

        // Wrong questionId on index 0 is ignored
        expect(
            reduceOnboarding(s0, { type: "onboarding.pick", questionId: "empty-list", choice: "a" }),
        ).toEqual(s0);

        const s1 = reduceOnboarding(s0, { type: "onboarding.pick", questionId: "esc-with-text", choice: "a" });
        expect(viewOf(s1).calibration.index).toBe(1);
        expect(viewOf(s1).calibration.question?.id).toBe("empty-list");

        // Duplicate pick for question 0 is ignored
        expect(
            reduceOnboarding(s1, { type: "onboarding.pick", questionId: "esc-with-text", choice: "b" }),
        ).toEqual(s1);

        const s2 = reduceOnboarding(s1, { type: "onboarding.pick", questionId: "empty-list", choice: "b" });
        expect(viewOf(s2).calibration.index).toBe(2);
        expect(viewOf(s2).calibration.picks).toEqual({
            "esc-with-text": "a",
            "empty-list": "b",
        });

        // skipCalibration after 2 picks keeps the 2 picks and moves to ready
        const skippedAt2 = reduceOnboarding(s2, { type: "onboarding.skipCalibration" });
        expect(viewOf(skippedAt2).step).toBe("ready");
        expect(viewOf(skippedAt2).calibration.picks).toEqual({
            "esc-with-text": "a",
            "empty-list": "b",
        });
        expect(viewOf(skippedAt2).calibration.skipped).toBe(true);

        // Completing all 4 picks moves to ready with question: null and skipped: false
        const s3 = reduceOnboarding(s2, { type: "onboarding.pick", questionId: "invalid-field", choice: "a" });
        expect(viewOf(s3).step).toBe("calibrate");
        const s4 = reduceOnboarding(s3, { type: "onboarding.pick", questionId: "run-list-density", choice: "b" });
        expect(viewOf(s4).step).toBe("ready");
        expect(viewOf(s4).calibration).toEqual({
            index: 4,
            total: 4,
            question: null,
            picks: {
                "esc-with-text": "a",
                "empty-list": "b",
                "invalid-field": "a",
                "run-list-density": "b",
            },
            skipped: false,
        });
    });

    it("restart from ready returns to initialOnboarding (§8, §10.13)", () => {
        const ready = advanceToReadyAllPicked();
        const restarted = reduceOnboarding(ready, { type: "onboarding.restart" });
        expect(restarted).toEqual(initialOnboarding());
    });

    it("leaves state deep-equal for every action not valid on the current step (§10.15)", () => {
        const connectState = initialOnboarding();
        const scanState = advanceToScan();
        const proposeState = advanceToPropose();
        const calibrateState = advanceToCalibrate();
        const readyState = advanceToReadyAllPicked();

        const invalidByStep: Array<[OnboardingStep, State, OnboardingAction[]]> = [
            [
                "connect",
                connectState,
                [
                    { type: "onboarding.chooseRepo" },
                    { type: "onboarding.scan" },
                    { type: "onboarding.skipScan" },
                    { type: "onboarding.toggleModel", stage: "design", model: "Opus" },
                    { type: "onboarding.pick", questionId: "esc-with-text", choice: "a" },
                    { type: "onboarding.skipCalibration" },
                    { type: "onboarding.finish" },
                ],
            ],
            [
                "scan",
                scanState,
                [
                    { type: "onboarding.retryDetect" },
                    { type: "onboarding.toggleModel", stage: "design", model: "Opus" },
                    { type: "onboarding.pick", questionId: "esc-with-text", choice: "a" },
                    { type: "onboarding.skipCalibration" },
                    { type: "onboarding.finish" },
                ],
            ],
            [
                "propose",
                proposeState,
                [
                    { type: "onboarding.retryDetect" },
                    { type: "onboarding.chooseRepo" },
                    { type: "onboarding.scan" },
                    { type: "onboarding.skipScan" },
                    { type: "onboarding.pick", questionId: "esc-with-text", choice: "a" },
                    { type: "onboarding.skipCalibration" },
                    { type: "onboarding.finish" },
                ],
            ],
            [
                "calibrate",
                calibrateState,
                [
                    { type: "onboarding.continue" },
                    { type: "onboarding.retryDetect" },
                    { type: "onboarding.chooseRepo" },
                    { type: "onboarding.scan" },
                    { type: "onboarding.skipScan" },
                    { type: "onboarding.toggleModel", stage: "design", model: "Opus" },
                    { type: "onboarding.finish" },
                ],
            ],
            [
                "ready",
                readyState,
                [
                    { type: "onboarding.continue" },
                    { type: "onboarding.retryDetect" },
                    { type: "onboarding.chooseRepo" },
                    { type: "onboarding.scan" },
                    { type: "onboarding.skipScan" },
                    { type: "onboarding.toggleModel", stage: "design", model: "Opus" },
                    { type: "onboarding.pick", questionId: "esc-with-text", choice: "a" },
                    { type: "onboarding.skipCalibration" },
                ],
            ],
        ];

        for (const [, state, actions] of invalidByStep) {
            for (const action of actions) {
                expect(reduceOnboarding(state, action as ReducerEvent)).toEqual(state);
            }
        }
    });
});

describe("persisted draft slice (§9, Resume option)", () => {
    function findDraftHelpers() {
        const mod = onboardingModule as Record<string, unknown>;
        const known = new Set([
            "initialOnboarding",
            "reduceOnboarding",
            "toggleModel",
            "defaultPools",
            "detectStack",
            "CALIBRATION_QUESTIONS",
            "toOnboardingView",
            "onboardingView",
            "toView",
            "viewOnboarding",
        ]);
        let serialize: ((s: State) => unknown) | undefined;
        let restore: ((draft: unknown, accounts?: AccountStatus[]) => State) | undefined;

        for (const [name, val] of Object.entries(mod)) {
            if (known.has(name) || typeof val !== "function") continue;
            if (/^(to|seriali[sz]e|extract|persisted|save|encode|get|build).*draft|^draft(From|Of)?$/i.test(name)) {
                serialize = val as (s: State) => unknown;
            } else if (/^(from|restore|hydrate|resume|apply|load|decode).*draft|^restoreOnboarding|^resumeOnboarding$/i.test(name)) {
                restore = val as (draft: unknown, accounts?: AccountStatus[]) => State;
            }
        }
        if (!restore && initialOnboarding.length >= 1) {
            restore = initialOnboarding as unknown as (draft: unknown, accounts?: AccountStatus[]) => State;
        }
        return { serialize, restore };
    }

    it("serialises scanning as idle while keeping done scans, pools and calibration picks, and restores with filtering/refill and fallback to connect", () => {
        const { serialize, restore } = findDraftHelpers();
        expect(typeof serialize).toBe("function");
        expect(typeof restore).toBe("function");
        if (!serialize || !restore) return;

        // 1. Transient scanning is saved as idle
        const scanningState = startScanning(advanceToScan(), "/tmp/in-flight");
        const scanningDraft = serialize(scanningState) as Record<string, unknown>;
        const savedScan = scanningDraft.scan as ScanState | null | undefined;
        if (savedScan) expect(savedScan).toEqual({ kind: "idle" });

        // 2. Build a mid-calibration state with a done scan, custom pools, and 2 picks
        let state = startScanning(advanceToScan(BOTH_CONNECTED), "/tmp/my-app");
        state = reduceOnboarding(state, {
            type: "scanned",
            path: "/tmp/my-app",
            name: "my-app",
            chips: ["react", "typescript"],
        });
        state = reduceOnboarding(state, { type: "onboarding.continue" }); // -> propose
        // Remove Opus & Sonnet from design so design = ["Hydrogen"], spec = ["Hydrogen"], verify = ["Opus"]
        state = reduceOnboarding(state, { type: "onboarding.toggleModel", stage: "design", model: "Opus" });
        state = reduceOnboarding(state, { type: "onboarding.toggleModel", stage: "design", model: "Sonnet" });
        state = reduceOnboarding(state, { type: "onboarding.continue" }); // -> calibrate
        state = reduceOnboarding(state, { type: "onboarding.pick", questionId: "esc-with-text", choice: "b" });
        state = reduceOnboarding(state, { type: "onboarding.pick", questionId: "empty-list", choice: "a" });

        const draft = JSON.parse(JSON.stringify(serialize(state))) as unknown;

        const hydrateWith = (accounts: AccountStatus[]): State => {
            const r = restore(draft, accounts);
            if (viewOf(r).accounts.some((a) => a.state === "detecting")) {
                return reduceOnboarding(r, { type: "detected", accounts });
            }
            return r;
        };

        // Same accounts available -> exact step, scan, pools, and picks restored
        const sameAccounts = viewOf(hydrateWith(BOTH_CONNECTED));
        expect(sameAccounts.step).toBe("calibrate");
        expect(sameAccounts.scan).toEqual({
            kind: "done",
            path: "/tmp/my-app",
            name: "my-app",
            chips: ["react", "typescript"],
        });
        expect(sameAccounts.stageConfigs).toEqual({
            design: ["Hydrogen"],
            spec: ["Hydrogen"],
            verify: ["Opus"],
        });
        expect(sameAccounts.calibration.index).toBe(2);
        expect(sameAccounts.calibration.picks).toEqual({
            "esc-with-text": "b",
            "empty-list": "a",
        });

        // Antigravity disconnected on relaunch (only Claude Code left) -> Hydrogen removed and design/spec refilled to ["Opus"]
        const claudeOnly = viewOf(hydrateWith(CLAUDE_ONLY));
        expect(claudeOnly.step).toBe("calibrate");
        expect(claudeOnly.stageConfigs).toEqual({
            design: ["Opus"],
            spec: ["Opus"],
            verify: ["Opus"],
        });
        expect(claudeOnly.verifyBlocked).toBe(false);

        // No accounts connected on relaunch -> falls back to connect
        const noAccounts = viewOf(hydrateWith(BOTH_MISSING));
        expect(noAccounts.step).toBe("connect");
    });
});

import type { AccountStatus, Action, CalibrationQuestion, OnboardingStep, OnboardingView } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, MODELS, modelByKey, type StageConfigs } from "#shared/models.ts";

/** The pure onboarding state machine (PLAN §9). No Electron, no IO: the orchestrator feeds it events. */

export type OnboardingState = OnboardingView;

export const CALIBRATION_QUESTIONS: CalibrationQuestion[] = [
    { id: "esc-with-text", prompt: "Esc inside a modal with text typed", a: "Clears the text, second Esc closes", b: "Closes straight away" },
    { id: "empty-list", prompt: "A list with nothing in it yet", a: "One quiet line of text", b: "Illustration and a button" },
    { id: "invalid-field", prompt: "A form field is invalid", a: "Note under the field", b: "Toast in the corner" },
    { id: "run-list-density", prompt: "A list of runs", a: "Compact rows", b: "Roomy cards" },
];

export type OnboardingEvent =
    | Extract<Action, { type: `onboarding.${string}` }>
    | { type: "detected"; accounts: AccountStatus[] }
    /** Internal: a scan of `path` began. */
    | { type: "scanStarted"; path: string }
    | { type: "scanned"; path: string; name: string; chips: string[] }
    | { type: "scanFailed"; path: string; message: string };

const ACCOUNT_LABELS = { "claude-code": "Claude Code", antigravity: "Antigravity", openai: "OpenAI", muse: "Muse Code" } as const;

export function detectingAccounts(): AccountStatus[] {
    return [
        { provider: "claude-code", label: ACCOUNT_LABELS["claude-code"], state: "detecting", models: [] },
        { provider: "antigravity", label: ACCOUNT_LABELS.antigravity, state: "detecting", models: [] },
        { provider: "openai", label: ACCOUNT_LABELS.openai, state: "detecting", models: [] },
        { provider: "muse", label: ACCOUNT_LABELS.muse, state: "detecting", models: [] },
    ];
}

/** Union of the models of connected accounts, in MODELS order. */
export function availableModels(accounts: AccountStatus[]): string[] {
    const keys = new Set(accounts.filter((a) => a.state === "connected").flatMap((a) => a.models));
    return MODELS.map((m) => m.key).filter((k) => keys.has(k));
}

function withQuestion(index: number, picks: Record<string, "a" | "b">, skipped: boolean): OnboardingState["calibration"] {
    return { index, total: CALIBRATION_QUESTIONS.length, question: CALIBRATION_QUESTIONS[index] ?? null, picks, skipped };
}

export function initialOnboarding(): OnboardingState {
    return {
        kind: "onboarding",
        step: "connect",
        accounts: detectingAccounts(),
        scan: { kind: "idle" },
        stageConfigs: structuredClone(DEFAULT_STAGE_CONFIGS),
        verifyBlocked: false,
        calibration: withQuestion(0, {}, false),
    };
}

const inOrder = (keys: Iterable<string>): string[] => {
    const set = new Set(keys);
    return MODELS.map((m) => m.key).filter((k) => set.has(k));
};

/** Fills pools that came out empty: design/spec with the first model, verify with the first Opus-class one. */
function refill(pools: StageConfigs, available: string[]): { configs: StageConfigs; verifyBlocked: boolean } {
    const firstOpus = available.find((k) => modelByKey(k).opusClass);
    const first = available[0];
    return {
        configs: {
            design: pools.design.length || !first ? pools.design : [first],
            spec: pools.spec.length || !first ? pools.spec : [first],
            verify: pools.verify.length || !firstOpus ? pools.verify : [firstOpus],
        },
        verifyBlocked: firstOpus === undefined,
    };
}

export function defaultPools(available: string[]): { configs: StageConfigs; verifyBlocked: boolean } {
    const keep = (keys: string[]) => keys.filter((k) => available.includes(k));
    return refill(
        { design: keep(DEFAULT_STAGE_CONFIGS.design), spec: keep(DEFAULT_STAGE_CONFIGS.spec), verify: keep(DEFAULT_STAGE_CONFIGS.verify) },
        available,
    );
}

export function toggleModel(configs: StageConfigs, stage: keyof StageConfigs, model: string, available: string[]): StageConfigs {
    if (!available.includes(model)) return configs;
    const pool = configs[stage];
    let next: string[];
    if (pool.includes(model)) {
        if (pool.length <= 1) return configs;
        next = pool.filter((k) => k !== model);
        if (stage === "verify" && !next.some((k) => modelByKey(k).opusClass)) return configs;
    } else {
        next = [...pool, model];
    }
    return { ...configs, [stage]: inOrder(next) };
}

// ── stack detection ──────────────────────────────────────────────────────────

function parseJson(text: string | undefined): Record<string, unknown> | undefined {
    if (text === undefined) return undefined;
    const attempt = (src: string) => {
        try {
            const value: unknown = JSON.parse(src);
            return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
        } catch {
            return undefined;
        }
    };
    // tsconfig and .prettierrc are often JSONC: retry without comments and trailing commas.
    const stripped = text
        .replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_m, str: string | undefined) => str ?? "")
        .replace(/,(\s*[}\]])/g, "$1");
    return attempt(text) ?? attempt(stripped);
}

const SOURCE_FILE = /\.(ts|tsx|js|jsx)$/;
const NON_SEMI_END = /[{}([,:?+\-*/&|=<>.]$/;
const NON_STATEMENT_START = /^(\/\/|\/\*|\*|if\b|for\b|while\b|else\b|switch\b|case\b|default\b|function\b|class\b|interface\b|type\b|enum\b|<|@)/;

function indentChip(editorconfig: string | undefined, sources: string[]): string | undefined {
    if (editorconfig !== undefined) {
        if (/^\s*indent_style\s*=\s*tab\b/im.test(editorconfig)) return "tabs";
        const size = /^\s*indent_size\s*=\s*(\d+)/im.exec(editorconfig);
        if (size?.[1]) return `${Number(size[1])}-space`;
    }
    let tabLines = 0;
    let spaceLines = 0;
    const deltas = new Map<number, number>();
    for (const text of sources) {
        let prev = 0;
        for (const line of text.split("\n")) {
            if (!line.trim()) continue;
            const lead = /^[ \t]*/.exec(line)?.[0] ?? "";
            if (lead.startsWith("\t")) tabLines++;
            else if (lead.length > 0) spaceLines++;
            const width = lead.startsWith("\t") ? 0 : lead.length;
            if (width > prev && !lead.startsWith("\t")) deltas.set(width - prev, (deltas.get(width - prev) ?? 0) + 1);
            prev = width;
        }
    }
    if (tabLines === 0 && spaceLines === 0) return undefined;
    if (tabLines > spaceLines) return "tabs";
    const two = deltas.get(2) ?? 0;
    const four = deltas.get(4) ?? 0;
    if (two === 0 && four === 0) return undefined;
    return two > four ? "2-space" : "4-space";
}

function semiChip(files: Record<string, string>, pkg: Record<string, unknown> | undefined, sources: string[]): string | undefined {
    let semi: boolean | undefined;
    const fromObject = (o: Record<string, unknown> | undefined) => {
        if (o && typeof o.semi === "boolean") semi = o.semi;
    };
    fromObject(pkg?.prettier && typeof pkg.prettier === "object" ? (pkg.prettier as Record<string, unknown>) : undefined);
    for (const name of Object.keys(files)) {
        const base = name.split("/").pop() ?? name;
        if (base === ".prettierrc" || base === ".prettierrc.json") {
            const text = files[name] ?? "";
            const parsed = parseJson(text);
            if (parsed) fromObject(parsed);
            else {
                const m = /\bsemi\s*:\s*(true|false)/.exec(text);
                if (m) semi = m[1] === "true";
            }
        } else if (/^prettier\.config\./.test(base)) {
            const m = /\bsemi\s*:\s*(true|false)/.exec(files[name] ?? "");
            if (m) semi = m[1] === "true";
        }
    }
    if (semi !== undefined) return semi ? undefined : "no semicolons";
    let with_ = 0;
    let without = 0;
    for (const text of sources) {
        for (const raw of text.split("\n")) {
            const line = raw.trim();
            if (!line || NON_STATEMENT_START.test(line)) continue;
            if (line.endsWith(";")) with_++;
            else if (/[\w)\]'"`]$/.test(line) && !NON_SEMI_END.test(line)) without++;
        }
    }
    const total = with_ + without;
    return total > 0 && without / total >= 0.8 ? "no semicolons" : undefined;
}

/** Chips for a repo from its (relative path → contents) samples. Never throws. */
export function detectStack(files: Record<string, string>): string[] {
    const pkg = parseJson(files["package.json"]);
    const deps: Record<string, unknown> = {};
    for (const key of ["dependencies", "devDependencies"]) {
        const group = pkg?.[key];
        if (group && typeof group === "object") Object.assign(deps, group);
    }
    const has = (name: string) => Object.hasOwn(deps, name);
    const chips: string[] = [];
    const add = (chip: string | undefined) => {
        if (chip && !chips.includes(chip)) chips.push(chip);
    };

    if (has("electron")) add("electron");
    if (has("next")) add("next");
    if (has("react")) add("react");
    if (has("vue")) add("vue");
    if (has("svelte")) add("svelte");
    if (has("tailwindcss")) {
        const major = /\d+/.exec(String(deps.tailwindcss))?.[0];
        add(major ? `tailwind v${Number(major)}` : "tailwind");
    }
    if (has("drizzle-orm")) add(has("better-sqlite3") ? "drizzle · sqlite" : "drizzle");
    if (has("prisma") || has("@prisma/client")) add("prisma");
    if (has("vitest")) add("vitest");
    if (has("jest")) add("jest");
    if ((files["tsconfig.json"] !== undefined && parseJson(files["tsconfig.json"])) || has("typescript")) add("typescript");

    const sources = Object.entries(files)
        .filter(([name]) => SOURCE_FILE.test(name) && !/(^|\/)prettier\.config\./.test(name))
        .map(([, text]) => text);
    add(indentChip(files[".editorconfig"], sources));
    add(semiChip(files, pkg, sources));
    return chips;
}

// ── reducer ──────────────────────────────────────────────────────────────────

function applyDetected(state: OnboardingState, accounts: AccountStatus[]): OnboardingState {
    const available = availableModels(accounts);
    const settled = accounts.every((a) => a.state !== "detecting");
    if (state.step === "connect") {
        const { configs, verifyBlocked } = defaultPools(available);
        return { ...state, accounts, stageConfigs: configs, verifyBlocked };
    }
    if (!settled) return { ...state, accounts };
    if (available.length === 0) return { ...state, accounts, step: "connect" };
    // A resumed draft may name models that are gone: drop them, then refill.
    const keep = (keys: string[]) => keys.filter((k) => available.includes(k));
    const { configs, verifyBlocked } = refill(
        { design: keep(state.stageConfigs.design), spec: keep(state.stageConfigs.spec), verify: keep(state.stageConfigs.verify) },
        available,
    );
    return { ...state, accounts, stageConfigs: configs, verifyBlocked };
}

/** Pure transition. A no-op returns the very same `state` object. */
export function reduceOnboarding(state: OnboardingState, event: OnboardingEvent): OnboardingState {
    switch (event.type) {
        case "onboarding.restart":
            return initialOnboarding();
        case "detected":
            return applyDetected(state, event.accounts);
        case "onboarding.retryDetect":
            return state.step === "connect" ? { ...state, accounts: detectingAccounts() } : state;
        case "onboarding.continue": {
            if (state.step === "connect") {
                const busy = state.accounts.some((a) => a.state === "detecting");
                return busy || !state.accounts.some((a) => a.state === "connected") ? state : { ...state, step: "scan" };
            }
            // A resumed draft waits for detection before moving on: it may still drop models.
            if (state.accounts.some((a) => a.state === "detecting")) return state;
            if (state.step === "scan") {
                if (state.scan.kind === "scanning") return state;
                const scan = state.scan.kind === "done" ? state.scan : { kind: "idle" as const };
                return { ...state, step: "propose", scan };
            }
            if (state.step === "propose") return state.verifyBlocked ? state : { ...state, step: "calibrate" };
            return state;
        }
        case "onboarding.scan":
            if (state.step !== "scan" || (state.scan.kind !== "done" && state.scan.kind !== "error")) return state;
            return { ...state, scan: { kind: "scanning", path: state.scan.path } };
        case "scanStarted":
            return state.step === "scan" ? { ...state, scan: { kind: "scanning", path: event.path } } : state;
        case "onboarding.skipScan":
            return state.step === "scan" ? { ...state, scan: { kind: "idle" }, step: "propose" } : state;
        case "scanned":
            if (state.step !== "scan" || state.scan.kind !== "scanning" || state.scan.path !== event.path) return state;
            return { ...state, scan: { kind: "done", path: event.path, name: event.name, chips: event.chips } };
        case "scanFailed":
            if (state.step !== "scan" || state.scan.kind !== "scanning" || state.scan.path !== event.path) return state;
            return { ...state, scan: { kind: "error", path: event.path, message: event.message } };
        case "onboarding.toggleModel": {
            if (state.step !== "propose") return state;
            const next = toggleModel(state.stageConfigs, event.stage, event.model, availableModels(state.accounts));
            return next === state.stageConfigs ? state : { ...state, stageConfigs: next };
        }
        case "onboarding.pick": {
            const { calibration } = state;
            if (state.step !== "calibrate" || calibration.question?.id !== event.questionId) return state;
            if (event.choice !== "a" && event.choice !== "b") return state;
            const index = calibration.index + 1;
            const picks = { ...calibration.picks, [event.questionId]: event.choice };
            return { ...state, step: index >= calibration.total ? "ready" : "calibrate", calibration: withQuestion(index, picks, calibration.skipped) };
        }
        case "onboarding.skipCalibration":
            return state.step === "calibrate" ? { ...state, step: "ready", calibration: { ...state.calibration, skipped: true } } : state;
        case "onboarding.chooseRepo":
        case "onboarding.finish":
            return state; // IO: the orchestrator handles these
    }
}

// ── persisted draft (§9, Resume) ─────────────────────────────────────────────

export interface OnboardingDraft {
    step: OnboardingStep;
    scan: { kind: "idle" } | { kind: "done"; path: string; name: string; chips: string[] };
    stageConfigs: StageConfigs;
    calibration: { index: number; picks: Record<string, "a" | "b">; skipped: boolean };
}

export function serializeDraft(state: OnboardingState): OnboardingDraft {
    return {
        step: state.step,
        scan: state.scan.kind === "done" ? { kind: "done", path: state.scan.path, name: state.scan.name, chips: [...state.scan.chips] } : { kind: "idle" },
        stageConfigs: structuredClone(state.stageConfigs),
        calibration: { index: state.calibration.index, picks: { ...state.calibration.picks }, skipped: state.calibration.skipped },
    };
}

const STEPS: OnboardingStep[] = ["connect", "scan", "propose", "calibrate", "ready"];

/**
 * Rebuilds state from a saved draft; accounts start as `detecting`. When detection
 * lands, `reduceOnboarding` drops unavailable models, refills pools, and falls back
 * to connect if nothing is connected. A malformed draft gives a fresh start.
 */
export function restoreOnboarding(draft: unknown): OnboardingState {
    const fresh = initialOnboarding();
    const d = draft as Partial<OnboardingDraft> | null | undefined;
    if (!d || typeof d !== "object" || !d.step || !STEPS.includes(d.step) || !d.stageConfigs || !d.calibration) return fresh;
    const pool = (v: unknown, fallback: string[]) => (Array.isArray(v) ? inOrder(v.filter((k): k is string => typeof k === "string" && MODELS.some((m) => m.key === k))) : fallback);
    const cal = d.calibration;
    const picks: Record<string, "a" | "b"> = {};
    for (const q of CALIBRATION_QUESTIONS) {
        const choice = cal.picks?.[q.id];
        if (choice === "a" || choice === "b") picks[q.id] = choice;
    }
    const index = Number.isInteger(cal.index) ? Math.min(Math.max(cal.index as number, 0), CALIBRATION_QUESTIONS.length) : 0;
    const scan = d.scan?.kind === "done" && typeof d.scan.path === "string" ? { kind: "done" as const, path: d.scan.path, name: String(d.scan.name ?? ""), chips: Array.isArray(d.scan.chips) ? d.scan.chips.map(String) : [] } : { kind: "idle" as const };
    return {
        ...fresh,
        step: d.step,
        scan,
        stageConfigs: {
            design: pool(d.stageConfigs.design, fresh.stageConfigs.design),
            spec: pool(d.stageConfigs.spec, fresh.stageConfigs.spec),
            verify: pool(d.stageConfigs.verify, fresh.stageConfigs.verify),
        },
        calibration: withQuestion(index, picks, Boolean(cal.skipped)),
    };
}

/** Restore with a known detection result: the same as restoring, then `detected`. */
export function restoreWithAccounts(draft: unknown, accounts: AccountStatus[]): OnboardingState {
    return reduceOnboarding(restoreOnboarding(draft), { type: "detected", accounts });
}

import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_META_MODELS, type Action, type ViewState } from "#shared/contract.ts";
import { DEFAULT_EFFORT_CONFIG, type EffortConfig, type EffortLevel } from "#shared/effort.ts";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import {
    applyPresetToStages,
    buildEffortStages,
    cycleStageInConfig,
    setAllLanesInConfig,
    setSingleLaneInConfig,
} from "./canvas-effort-state.ts";
import { CanvasEffortView } from "./canvas-effort.tsx";

const view: ViewState = {
    flows: [],
    selectedFlowId: "",
    featureId: null,
    stage: "idea",
    status: "",
    iteration: 0,
    moving: false,
    modal: null,
    stageConfigs: DEFAULT_STAGE_CONFIGS,
    workerModels: { build: ["Sonnet"], test: ["Hydrogen"] },
    workerCandidates: { build: ["Sonnet"], test: ["Hydrogen"] },
    models: [
        { key: "Opus", provider: "claude-code" },
        { key: "Hydrogen", provider: "antigravity" },
        { key: "Sonnet", provider: "claude-code" },
    ],
    disabledProviders: [],
    designModels: [],
    parallelNodes: [],
    workflowSteps: [],
    verify: { tasks: [], rounds: [] },
    lit: [],
    permission: null,
    specGap: null,
    agentRuns: [],
    metaModels: DEFAULT_META_MODELS,
};

const stageIds = ["design", "spec", "build", "verify", "review"] as const;

function markup(config?: EffortConfig): string {
    return renderToStaticMarkup(createElement(CanvasEffortView, {
        view: { ...view, effortConfig: config },
        act: () => {},
        close: () => {},
    }));
}

function visibleText(html: string): string {
    return html.replace(/<[^>]*>/g, " ").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
}

interface Control {
    type: string;
    props: {
        children?: unknown;
        onClick?: () => void;
        disabled?: boolean;
        "aria-pressed"?: boolean | "true" | "false";
        "aria-valuenow"?: number | string;
        "data-selected"?: boolean | string;
        style?: { width?: string };
    };
    text: string;
    descendants: Control[];
}

// Follow the renderer's existing hook harness convention for interaction tests in Vitest's Node environment.
async function exerciseCanvas(check: (canvas: {
    render: () => Control;
    click: (control: Control) => Promise<void>;
    events: Array<Action | "close">;
}) => Promise<void>, initial = DEFAULT_EFFORT_CONFIG) {
    const slots = new Map<string, unknown[]>();
    let path = "";
    let index = 0;
    let effects: Array<() => unknown> = [];
    let saved = initial;
    const events: Array<Action | "close"> = [];

    function slot<T>(initialize: () => T): [T, (value: T) => void] {
        const values = slots.get(path) ?? [];
        slots.set(path, values);
        const position = index++;
        if (!(position in values)) values[position] = initialize();
        return [values[position] as T, (value) => { values[position] = value; }];
    }

    function effect(run: () => unknown, deps?: readonly unknown[]) {
        const [previous, store] = slot<readonly unknown[] | undefined>(() => undefined);
        if (!deps || !previous || deps.length !== previous.length ||
            deps.some((value, i) => !Object.is(value, previous[i]))) {
            store(deps);
            effects.push(run);
        }
    }

    vi.resetModules();
    vi.doMock("react", async () => ({
        ...await vi.importActual<typeof import("react")>("react"),
        useState<T>(init: T | (() => T)) {
            const initialize = typeof init === "function" ? init as () => T : () => init;
            const [value, store] = slot(initialize);
            const values = slots.get(path)!;
            const position = index - 1;
            return [value, (next: T | ((prev: T) => T)) => {
                store(typeof next === "function" ? (next as (prev: T) => T)(values[position] as T) : next);
            }];
        },
        useRef: <T,>(current: T) => slot(() => ({ current }))[0],
        useMemo: <T,>(compute: () => T) => compute(),
        useCallback: <T,>(callback: T) => callback,
        useId: () => slot(() => `effort-${path}-${index}`)[0],
        useEffect: effect,
        useLayoutEffect: effect,
    }));

    try {
        const { CanvasEffortView: Canvas } = await import("./canvas-effort.tsx");
        function resolve(node: unknown, location: string): Control {
            const group = (children: Control[]): Control => ({
                type: "", props: {}, text: children.map((child) => child.text).join(" ").replace(/\s+/g, " ").trim(),
                descendants: children.flatMap((child) => [child, ...child.descendants]),
            });
            if (Array.isArray(node)) return group(node.map((child, i) => resolve(child, `${location}.${i}`)));
            if (!isValidElement<Control["props"]>(node)) {
                return { ...group([]), text: typeof node === "string" || typeof node === "number" ? String(node) : "" };
            }
            if (typeof node.type === "function") {
                path = location;
                index = 0;
                const component = node.type as (props: Control["props"]) => unknown;
                return resolve(component(node.props), `${location}.component`);
            }
            const children = resolve(node.props.children, `${location}.children`);
            return { ...children, type: typeof node.type === "string" ? node.type : "", props: node.props };
        }

        function render(): Control {
            const tree = resolve(createElement(Canvas, {
                view: { ...view, effortConfig: saved },
                act: (action: Action) => {
                    events.push(action);
                    if (action.type === "setEffortConfig") saved = action.config;
                },
                close: () => { events.push("close"); },
            }), "canvas");
            const pending = effects;
            effects = [];
            pending.forEach((run) => run());
            return tree;
        }

        await check({
            render,
            async click(control) {
                if (control.props.disabled) return;
                expect(control.props.onClick, control.text).toBeTypeOf("function");
                await control.props.onClick?.();
            },
            events,
        });
    } finally {
        vi.doUnmock("react");
        vi.resetModules();
    }
}

function button(tree: Control, text: RegExp): Control {
    const found = tree.descendants.find((control) => control.type === "button" && text.test(control.text));
    expect(found, String(text)).toBeDefined();
    return found!;
}

function section(tree: Control, text: RegExp, controls: (buttons: Control[]) => boolean): Control {
    const matching = [tree, ...tree.descendants].filter((node) =>
        text.test(node.text) && controls(node.descendants.filter((child) => child.type === "button")),
    );
    expect(matching.length, String(text)).toBeGreaterThan(0);
    return matching.at(-1)!;
}

function savedConfig(events: Array<Action | "close">): EffortConfig {
    const action = events.at(-1);
    expect(action).toMatchObject({ type: "setEffortConfig" });
    if (!action || action === "close" || action.type !== "setEffortConfig") throw new Error("Expected an effort save");
    return action.config;
}

const tier = /^(Low|Med|High|Max)$/;

function bulkControls(tree: Control, stage: RegExp): Control {
    return section(tree, stage, (buttons) => buttons.filter((control) => tier.test(control.text)).length === 4);
}

function stageColumn(tree: Control, title: RegExp): Control {
    return section(tree, title, (buttons) =>
        buttons.some((control) => title.test(control.text)) &&
        buttons.some((control) => /^(Low|Med|High|Max)( \(mixed\))?$/.test(control.text)),
    );
}

describe("Canvas Effort configuration transitions", () => {
    it.each([
        { preset: "draft", levels: ["low", "low", "low", "med", "low"] },
        { preset: "balanced", levels: ["med", "high", "med", "max", "med"] },
        { preset: "hardened", levels: ["med", "max", "high", "max", "high"] },
    ] as const)("applies $preset uniformly to all nine lanes", ({ preset, levels }) => {
        const config = applyPresetToStages(DEFAULT_EFFORT_CONFIG, preset, view);

        expect(config.preset).toBe(preset);
        expect(stageIds.map((stage) => Object.values(config.stages[stage]))).toEqual(
            stageIds.map((stage, index) =>
                Object.keys(DEFAULT_EFFORT_CONFIG.stages[stage]).map(() => levels[index]),
            ),
        );
    });

    it("updates a Build & Test role independently and cycles from the rounded mixed signal", () => {
        const draft = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view);
        const mixed = setSingleLaneInConfig(draft, "build", "test", "max");

        expect(mixed).toEqual({
            preset: "custom",
            stages: { ...draft.stages, build: { split: "low", build: "low", test: "max" } },
        });
        expect(draft.stages.build).toEqual({ split: "low", build: "low", test: "low" });

        // Low, Low, Max averages to Med, so the next click unifies the lanes at High.
        const cycled = cycleStageInConfig(mixed, "build", view);
        expect(cycled.stages).toEqual({
            ...mixed.stages,
            build: { split: "high", build: "high", test: "high" },
        });
    });

    it("clears a preset on bulk override and on signal cycling", () => {
        const balanced = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "balanced", view);

        expect(setAllLanesInConfig(balanced, "build", "max", view)).toEqual({
            preset: "custom",
            stages: { ...balanced.stages, build: { split: "max", build: "max", test: "max" } },
        });
        expect(cycleStageInConfig(balanced, "verify", view)).toEqual({
            preset: "custom",
            stages: { ...balanced.stages, verify: { Opus: "med" } },
        });
    });

    it.each([
        { stage: "design", levels: ["med", "high", "max", "low"] },
        { stage: "verify", levels: ["high", "max", "med"] },
    ] as const)("cycles $stage through its allowed levels and wraps to the floor", ({ stage, levels }) => {
        let config = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view);
        for (const level of levels) {
            config = cycleStageInConfig(config, stage, view);
            const laneLevels = Object.values(config.stages[stage]);
            expect(laneLevels).toHaveLength(stage === "design" ? 3 : 1);
            expect(new Set(laneLevels)).toEqual(new Set([level]));
        }
    });

    it("keeps Verify at or above Med through either inspector transition", () => {
        const draft = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view);

        expect(setAllLanesInConfig(draft, "verify", "low", view).stages.verify).toEqual({ Opus: "med" });
        expect(setSingleLaneInConfig(draft, "verify", "Opus", "low").stages.verify).toEqual({ Opus: "med" });
    });

    it.each([
        { stage: "spec", lane: "Hydrogen" },
        { stage: "verify", lane: "Opus" },
        { stage: "review", lane: "Opus" },
    ] as const)("keeps bulk and individual edits equivalent for single-lane $stage", ({ stage, lane }) => {
        const draft = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view);
        const bulk = setAllLanesInConfig(draft, stage, "high", view);
        const individual = setSingleLaneInConfig(draft, stage, lane, "high");

        expect(individual).toEqual(bulk);
        expect(individual.stages[stage]).toEqual({ [lane]: "high" });
        expect(visibleText(markup(individual))).not.toContain("(mixed)");
    });
});

describe("Canvas Effort workspace", () => {
    it("renders the five stages in order and opens the Build & Test inspector by default", () => {
        expect(buildEffortStages(view, DEFAULT_EFFORT_CONFIG)).toHaveLength(5);
        const text = visibleText(markup());

        expect(text).toContain("Stage Topology & Per-Node Effort");
        expect(text).toMatch(/Design\s+arena.*Spec\s+spec.*Build & Test\s+parallel.*Verify\s+gate.*Review\s+review/i);
        expect(text).toMatch(/Selected Stage\s+Build & Test\s*·\s*parallel/i);
        expect(text).toMatch(/SET ALL LANES IN BUILD & TEST/i);
        expect(text).toMatch(/MODEL LANES\s*·\s*WIN RATE & EFFORT/i);
        expect(text).toMatch(/Opus\s+Split planner.*Sonnet\s+Build track.*Hydrogen\s+Test track/);
        expect(text).toContain("Saved to Default Feature Flow");
        expect(text).toContain("Apply to next run");
    });

    it("shows a mixed aggregate and averages cost over lanes in the footer", () => {
        const draft = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view);
        const edited = setSingleLaneInConfig(draft, "build", "test", "max");

        const draftText = visibleText(markup(draft));
        expect(draftText).toContain("0.64× baseline");
        expect(draftText).toContain("0/9 lanes at High/Max");
        expect(draftText).not.toContain("(mixed)");

        const editedText = visibleText(markup(edited));
        expect(editedText).toMatch(/Med\s*\(mixed\)/);
        expect(editedText).toContain("0.86× baseline");
        expect(editedText).toContain("1/9 lanes at High/Max");
    });

    it("shows the preset controls and the pressed preset for a saved profile", () => {
        const balanced = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "balanced", view);
        const buttons = markup(balanced).match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];

        for (const preset of ["Draft Sprint", "Balanced", "Hardened Verify"]) {
            const button = buttons.find((html) => visibleText(html) === preset);
            expect(button, preset).toBeDefined();
            expect(button?.includes('aria-pressed="true"'), preset).toBe(preset === "Balanced");
        }
    });

    it("displays total duration with an hours unit once the estimate reaches sixty minutes", () => {
        function textAt(level: EffortLevel) {
            const config = stageIds.reduce(
                (current, stage) => setAllLanesInConfig(current, stage, level, view),
                DEFAULT_EFFORT_CONFIG,
            );
            return visibleText(markup(config));
        }

        expect(textAt("low")).toMatch(/~\d{1,2}m\b/);
        expect(textAt("max")).toMatch(/~\d+(?:h(?:\s+\d+m)?|m)\b/);
        expect(textAt("max")).not.toMatch(/~(?:[6-9]\d|\d{3,})m\b/);
    });
});

describe("Canvas Effort interactions", () => {
    it("auto-saves presets, signal cycles, bulk edits, and individual edits before Apply", async () => {
        await exerciseCanvas(async ({ render, click, events }) => {
            await click(button(render(), /^Draft Sprint$/));
            expect(events).toHaveLength(1);
            const draft = savedConfig(events);
            expect(draft).toEqual(applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view));
            expect(render().text).toContain("Saved to Default Feature Flow");

            await click(button(stageColumn(render(), /Build & Test/), /^Low$/));
            expect(events).toHaveLength(2);
            const cycled = savedConfig(events);
            expect(cycled).toEqual({
                preset: "custom",
                stages: { ...draft.stages, build: { split: "med", build: "med", test: "med" } },
            });
            expect(String(button(render(), /^Draft Sprint$/).props["aria-pressed"])).not.toBe("true");

            await click(button(bulkControls(render(), /SET ALL LANES IN BUILD & TEST/i), /^High$/));
            expect(events).toHaveLength(3);
            const bulk = savedConfig(events);
            expect(bulk).toEqual({
                preset: "custom",
                stages: { ...cycled.stages, build: { split: "high", build: "high", test: "high" } },
            });

            const testingLane = section(render(), /Hydrogen\s+Test track/i, (buttons) =>
                buttons.filter((control) => tier.test(control.text)).length === 4);
            await click(button(testingLane, /^Low$/));
            expect(events).toHaveLength(4);
            const mixed = savedConfig(events);
            expect(mixed).toEqual({
                preset: "custom",
                stages: { ...bulk.stages, build: { split: "high", build: "high", test: "low" } },
            });

            const edited = render();
            expect(edited.text).toContain("Saved to Default Feature Flow");
            expect(edited.text).toMatch(/Med\s*\(mixed\)/);
            const bulkSegments = bulkControls(edited, /SET ALL LANES IN BUILD & TEST/i)
                .descendants.filter((control) => control.type === "button" && tier.test(control.text));
            expect(bulkSegments.map((segment) => segment.text)).toEqual(["Low", "Med", "High", "Max"]);
            expect(bulkSegments.every((segment) => String(segment.props["aria-pressed"]) !== "true")).toBe(true);

            await click(button(edited, /^Apply to next run$/));
            expect(events.slice(4)).toEqual([{ type: "setEffortConfig", config: mixed }, "close"]);
        });
    });

    it("selects stages with title and lane clicks and disables both Verify Low controls", async () => {
        await exerciseCanvas(async ({ render, click, events }) => {
            const initial = render();
            expect(initial.text).not.toMatch(/Safety floor:/i);

            await click(button(initial, /^Verify$/));
            const verify = render();
            expect(verify.text).toMatch(/Selected Stage\s+Verify\s*·\s*gate/i);
            expect(verify.text).toContain("Safety floor: Med minimum enforced");
            const selected = verify.descendants.filter((node) =>
                [true, "true", ""].includes(node.props["data-selected"] ?? false));
            expect(selected).toHaveLength(1);
            expect(selected[0]?.text).toMatch(/Verify\s+gate/i);

            const verifyBulk = bulkControls(verify, /SET ALL LANES IN VERIFY/i);
            const verifyLane = section(verify, /Opus\s+Claude Code/i, (buttons) =>
                buttons.filter((control) => tier.test(control.text)).length === 4 &&
                !buttons.some((control) => control.text === "Verify"));
            for (const control of [verifyBulk, verifyLane]) {
                expect(button(control, /^Low$/).props.disabled).toBe(true);
                expect(button(control, /^Med$/).props.disabled).not.toBe(true);
                await click(button(control, /^Low$/));
            }
            expect(events).toEqual([]);

            const spec = stageColumn(verify, /\bSpec\b/);
            await click(button(spec, /Hydrogen\s+Antigravity/i));
            const after = render();
            expect(after.text).toMatch(/Selected Stage\s+Spec\s*·\s*spec/i);
            expect(after.text).not.toMatch(/Safety floor:/i);
            expect(button(bulkControls(after, /SET ALL LANES IN SPEC/i), /^Low$/).props.disabled).not.toBe(true);
            expect(events).toEqual([]);
        });
    });

    it("cycles the Design signal through all four progress values and selects Design", async () => {
        const draft = applyPresetToStages(DEFAULT_EFFORT_CONFIG, "draft", view);
        await exerciseCanvas(async ({ render, click }) => {
            for (const [level, percent] of [["Low", 25], ["Med", 50], ["High", 75], ["Max", 100]] as const) {
                const design = stageColumn(render(), /\bDesign\b/);
                const signal = button(design, new RegExp(`^${level}$`));
                expect([design, ...design.descendants].some(({ props }) =>
                    props.style?.width === `${percent}%` || String(props["aria-valuenow"]) === String(percent),
                ), `${level} progress`).toBe(true);
                await click(signal);
                expect(render().text).toMatch(/Selected Stage\s+Design\s*·\s*arena/i);
            }
            expect(button(stageColumn(render(), /\bDesign\b/), /^Low$/)).toBeDefined();
        }, draft);
    });
});

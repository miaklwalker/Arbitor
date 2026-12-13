import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import { StageCanvas } from "./canvas.ts";
import type { FlowCanvasView } from "#shared/flows.ts";
import type { CanvasFlow } from "./canvas-flow.ts";
import { runCanvasFlow } from "./main-flow-canvas.ts";

afterEach(() => vi.unstubAllGlobals());

function withCanvas(test: (canvas: StageCanvas, edges: () => string[]) => void): void {
    const ctx = { canvas: {}, setTransform: vi.fn() };
    const element = {
        getContext: () => ctx,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: () => ({ width: 1000, height: 540 }),
    } as unknown as HTMLCanvasElement;
    vi.stubGlobal("document", { createElement: () => element });
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const canvas = new StageCanvas(element, element, () => ({ editingStageKey: null, selectedNodeId: null, activeNodeIds: [] }), vi.fn());
    const edges = () => (canvas as unknown as { edges: { from: string; to: string }[] }).edges.map(({ from, to }) => `${from}>${to}`);
    try {
        test(canvas, edges);
    } finally {
        canvas.destroy();
    }
}

const idleMain = () => runCanvasFlow({ stage: "idea", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [], lit: ["idea"] });
/** A flow without the code pipeline, drawn by the same producer as UI Build. */
const flowOnly = (graph: FlowCanvasView) => runCanvasFlow({ stage: "idea", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [], lit: ["idea"] }, ["idea"], graph);

it("draws a stage inserted into the main flow like any other: wired between its neighbours", () => {
    const main = idleMain();
    const at = main.columns.findIndex(({ id }) => id === "review");
    const suggested: CanvasFlow = {
        ...main,
        columns: [...main.columns.slice(0, at), { id: "security", title: "Security", editable: true, nodes: [{ id: "sec@Opus", label: "Opus", target: "security" }] }, ...main.columns.slice(at)],
    };
    withCanvas((canvas, edges) => {
        canvas.setFlow(suggested);
        expect(edges()).toContain("v_opus>sec@Opus");
        expect(edges()).toContain("sec@Opus>review");
        expect(edges()).not.toContain("v_opus>review");
        const titles = (canvas as unknown as { columns: { title: string }[] }).columns.map(({ title }) => title);
        expect(titles).toEqual(["Idea", "Design", "Behavior", "Build & Test", "Verify", "Security", "Review"]);
    });
});

it("passes over a column with no nodes yet, as Verify follows Behavior before any worker exists", () => {
    const flow = runCanvasFlow({ stage: "spec", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [], lit: ["idea"], workerCandidates: { build: [], test: [] } });
    withCanvas((canvas, edges) => {
        canvas.setFlow(flow);
        expect(edges().filter((edge) => edge.endsWith(">v_opus"))).toEqual(DEFAULT_STAGE_CONFIGS.spec.map((m) => `s_${m.toLowerCase()}>v_opus`));
    });
});

it("attaches side steps to any flow's column, not only the main flow's", () => {
    const flow = flowOnly({
        key: "run", title: "Notes", completedIds: [],
        stages: [{ id: "custom-flow:a", title: "Draft", kind: "agent", models: ["Opus"] }],
    });
    const draft = flow.columns[1];
    if (!draft) throw new Error("no column");
    draft.steps = [{ id: "step-1", label: "Tone check", stage: "spec", placement: "after", status: "planned" }];
    withCanvas((canvas, edges) => {
        canvas.setFlow(flow);
        const nodes = (canvas as unknown as { nodes: { id: string; column: string }[] }).nodes;
        expect(nodes.find(({ id }) => id === "step-1")?.column).toBe("custom-flow:a");
        expect(edges()).toEqual(["idea>custom-flow:a@Opus"]);
    });
});

it("lights only the model a flow's run picked, and opens a card for every stage it has a card for", () => {
    const flow = flowOnly({
        key: "run", title: "Plan", completedIds: ["custom-flow:a"], currentId: "plan:review", currentState: "waiting",
        stageModels: { "custom-flow:a": "Sonnet" },
        stages: [
            { id: "custom-flow:a", title: "Research", kind: "agent", models: ["Opus", "Sonnet"] },
            { id: "plan:review", title: "Review", kind: "user" },
        ],
    });
    expect(flow.reached).toContain("custom-flow:a@Sonnet");
    expect(flow.reached).not.toContain("custom-flow:a@Opus");
    expect(flow.current).toBe("plan:review");
    expect(flow.columns.map(({ editable }) => editable)).toEqual([true, true, false]);
    expect(flow.columns[2]?.nodes?.[0]?.caption).toEqual({ idle: "Your input", waiting: "Waiting for you" });
});

it("lays out stages added to UI Build among its own columns, wired through, and lights them as the run reaches them", () => {
    const added = {
        key: "f1", title: "UI Build", completedIds: ["custom-flow:audience"], currentId: "custom-flow:stories", currentState: "running" as const,
        stages: [
            { id: "custom-flow:audience", title: "Audience", kind: "agent" as const, models: ["Opus"] },
            { id: "custom-flow:stories", title: "User stories", kind: "arena" as const, models: ["Opus", "Hydrogen"], contestants: 2 },
            { id: "custom-flow:design", title: "Design", kind: "builtin" as const },
            { id: "custom-flow:spec", title: "Behavior", kind: "builtin" as const },
            { id: "custom-flow:build", title: "Build & Test", kind: "builtin" as const },
            { id: "custom-flow:verify", title: "Verify", kind: "builtin" as const },
            { id: "custom-flow:review", title: "Review", kind: "builtin" as const },
        ],
    };
    const flow = runCanvasFlow({ stage: "idea", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [], lit: ["idea"] }, ["idea"], added);
    expect(flow.columns.map(({ title }) => title)).toEqual(["Idea", "Audience", "User stories", "Design", "Behavior", "Build & Test", "Verify", "Review"]);
    expect(flow.reached).toEqual(expect.arrayContaining(["custom-flow:audience@Opus", "custom-flow:stories@Opus", "custom-flow:stories@Hydrogen"]));
    expect(flow.current).toBe("custom-flow:stories");
    withCanvas((canvas, edges) => {
        canvas.setFlow(flow);
        expect(edges()).toContain("idea>custom-flow:audience@Opus");
        expect(edges()).toContain("custom-flow:stories@Hydrogen>d_" + DEFAULT_STAGE_CONFIGS.design[0]!.toLowerCase());
    });
    // With nothing added, UI Build is laid out exactly as before.
    expect(runCanvasFlow({ stage: "idea", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [], lit: ["idea"] }, ["idea"], undefined)).toEqual(idleMain());
    const pipeline = added.stages.slice(2).map((stage) => ({ ...stage, id: stage.id.replace("custom-flow:", "").replace("build", "parallel") }));
    expect(runCanvasFlow({ stage: "idea", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [], lit: ["idea"] }, ["idea"], { key: "feature-ui", title: "UI Build", completedIds: [], stages: pipeline })).toEqual(idleMain());
});

it("draws every model in an arena's pool while lighting only the competing contestants, and draws split lanes with their own pools", () => {
    const flow = flowOnly({
        key: "run", title: "Mix", completedIds: ["custom-flow:arena"], currentId: "custom-flow:split", currentState: "running",
        slotModels: { "custom-flow:arena": ["Hydrogen", "GPT-6.2 Sol"], "custom-flow:split": ["Sonnet", "Opus"] },
        chosen: { "custom-flow:arena": 1 },
        stages: [
            { id: "custom-flow:arena", title: "Arena", kind: "arena", contestants: 2, models: ["Opus", "Hydrogen", "Sonnet", "GPT-6.2 Sol"] },
            {
                id: "custom-flow:split", title: "Split", kind: "split",
                lanes: [
                    { id: "a", title: "Lane A", models: ["Sonnet", "Hydrogen"] },
                    { id: "b", title: "Lane B", models: ["Opus"] },
                ],
            },
        ],
    });
    const arenaCol = flow.columns[1]!;
    expect(arenaCol.nodes?.map(({ label }) => label)).toEqual(["Opus", "Hydrogen", "Sonnet", "GPT-6.2 Sol"]);
    expect(arenaCol.focus).toEqual(["custom-flow:arena@Hydrogen", "custom-flow:arena@GPT-6.2 Sol"]);
    expect(arenaCol.feeds).toEqual(["custom-flow:arena@GPT-6.2 Sol"]);
    expect(flow.reached).toEqual(expect.arrayContaining(["custom-flow:arena@Hydrogen", "custom-flow:arena@GPT-6.2 Sol"]));
    expect(flow.reached).not.toContain("custom-flow:arena@Opus");

    const splitCol = flow.columns[2]!;
    expect(splitCol.groups?.map(({ label, nodes }) => [label, nodes.map((n) => n.label)])).toEqual([
        ["LANE A", ["Sonnet", "Hydrogen"]],
        ["LANE B", ["Opus"]],
    ]);
    expect(flow.reached).toContain("custom-flow:split#0@Sonnet");
    expect(flow.reached).not.toContain("custom-flow:split#0@Hydrogen");
    expect(flow.reached).toContain("custom-flow:split#1@Opus");
});

it('animates the selected arena contestant into each active split lane', () => {
    const flow = flowOnly({
        key: 'copy', title: 'Copy', completedIds: ['custom-flow:arena'], currentId: 'custom-flow:split', currentState: 'running',
        slotModels: { 'custom-flow:arena': ['Opus', 'Sonnet', 'Hydrogen'], 'custom-flow:split': ['Sonnet', 'Opus'] },
        chosen: { 'custom-flow:arena': 1 },
        stages: [
            { id: 'custom-flow:arena', title: 'Arena', kind: 'arena', contestants: 3, models: ['Opus', 'Sonnet', 'Hydrogen'] },
            { id: 'custom-flow:split', title: 'Critique', kind: 'split', lanes: [{ id: 'a', title: 'A', models: ['Sonnet'] }, { id: 'b', title: 'B', models: ['Opus'] }] },
        ],
    });
    withCanvas((canvas) => {
        canvas.setFlow(flow);
        canvas.sendLight([{ from: 'custom-flow:arena', to: 'custom-flow:split' }]);
        const active = (canvas as unknown as { activeLights: Array<{ edge: { from: string; to: string } }>; pendingLights: unknown[] });
        expect(active.activeLights.map(({ edge }) => [edge.from, edge.to])).toEqual([
            ['custom-flow:arena@Sonnet', 'custom-flow:split#0@Sonnet'],
            ['custom-flow:arena@Sonnet', 'custom-flow:split#1@Opus'],
        ]);
        expect(active.pendingLights).toHaveLength(0);
    });
});

it.each([false, true])("reroutes Build & Test through a newly saved stage before Verify (reduced motion %s)", reduced => {
    const run = { stage: "idea" as const, stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes: [{ id: "p_code_one", label: "Opus" }], lit: ["idea"] };
    const flow = runCanvasFlow(run, run.lit, {
        key: "feature-ui", title: "UI Build", completedIds: [],
        stages: [
            { id: "design", title: "Design", kind: "builtin" },
            { id: "spec", title: "Behavior", kind: "builtin" },
            { id: "parallel", title: "Build & Test", kind: "builtin" },
            { id: "custom-flow:audit", title: "Audit", kind: "agent", models: ["Opus"] },
            { id: "verify", title: "Verify", kind: "builtin" },
            { id: "review", title: "Review", kind: "builtin" },
        ],
    });
    withCanvas((canvas, edges) => {
        const graph = canvas as unknown as { prefersReducedMotion: boolean; insertion: unknown; columnX(id: string, x: number): number };
        graph.prefersReducedMotion = reduced;
        canvas.setFlow(runCanvasFlow(run));
        expect(edges()).toContain("p_code_one>v_opus");
        canvas.setFlow(flow);
        const transition = graph.insertion;
        canvas.setFlow(flow);
        expect(graph.insertion).toBe(transition);
        expect(graph.columnX("parallel", 0.5)).toBe(reduced ? 0.5 : 0.6);
        expect(edges()).toContain("p_code_one>custom-flow:audit@Opus");
        expect(edges()).toContain("custom-flow:audit@Opus>v_opus");
        expect(edges()).not.toContain("p_code_one>v_opus");
    });
});

import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import type { TrackNode } from "#shared/contract.ts";
import { StageCanvas } from "./canvas.ts";
import { mainCanvasFlow } from "./main-flow-canvas.ts";

afterEach(() => vi.unstubAllGlobals());

it("keeps only the winning design route through subsequent graph rebuilds", () => {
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
    const canvas = new StageCanvas(element, element, () => ({
        editingStageKey: null, selectedNodeId: null, activeNodeIds: [],
    }), vi.fn());
    try {
        const routes = () => (canvas as unknown as { edges: { from: string; to: string }[] }).edges;
        const designRoutes = () => routes().filter(({ from }) => from.startsWith("d_")).map(({ from }) => from);
        const lit = ["idea", "d_opus", "d_hydrogen", "d_sonnet", "s_hydrogen"];
        const run = (parallelNodes: TrackNode[], designWinnerNodeId?: string) =>
            mainCanvasFlow({ stage: "spec", stageConfigs: DEFAULT_STAGE_CONFIGS, parallelNodes, lit, designWinnerNodeId });
        canvas.setFlow(run([]));
        expect(designRoutes()).toEqual(["d_opus", "d_hydrogen", "d_sonnet"]);
        canvas.setFlow(run([], "d_hydrogen"));
        canvas.setFlow(run([{ id: "p_code_t1", label: "Sonnet" }], "d_hydrogen"));
        expect(designRoutes()).toEqual(["d_hydrogen"]);
        expect(routes().filter(({ from }) => from === "idea")).toHaveLength(3);
    } finally {
        canvas.destroy();
    }
});

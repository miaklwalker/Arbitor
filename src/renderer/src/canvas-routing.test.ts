import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import { StageCanvas } from "./canvas.ts";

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
        stage: "spec", editingStageKey: null, designModels: [], selectedNodeId: null, activeNodeIds: [], verifyLabel: null,
    }), vi.fn());
    try {
        const routes = () => (canvas as unknown as { edges: { from: string; to: string }[] }).edges;
        const designRoutes = () => routes().filter(({ from }) => from.startsWith("d_")).map(({ from }) => from);
        const lit = ["idea", "d_opus", "d_hydrogen", "d_sonnet", "s_hydrogen"];
        canvas.buildGraph(DEFAULT_STAGE_CONFIGS, [], lit);
        expect(designRoutes()).toEqual(["d_opus", "d_hydrogen", "d_sonnet"]);
        canvas.buildGraph(DEFAULT_STAGE_CONFIGS, [], lit, [], undefined, undefined, "d_hydrogen");
        canvas.buildGraph(DEFAULT_STAGE_CONFIGS, [{ id: "p_code_t1", label: "Sonnet" }], lit, [], undefined, undefined, "d_hydrogen");
        expect(designRoutes()).toEqual(["d_hydrogen"]);
        expect(routes().filter(({ from }) => from === "idea")).toHaveLength(3);
    } finally {
        canvas.destroy();
    }
});

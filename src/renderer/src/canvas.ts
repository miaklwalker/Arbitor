/**
 * v16's neural stage canvas. The drawing code (wispy lines, motes, travelling
 * wisp heads, frosted nodes, stage titles) is v16's, line for line. It draws
 * any flow: what it shows comes only from a `CanvasFlow` (see canvas-flow.ts),
 * and lights are sent when real work moves.
 */
import type { WorkflowStepView } from "#shared/contract.ts";
import { nodePhase, rippleTelemetry } from "./active-nodes.ts";
import type { CanvasFlow, CanvasFlowColumn, CanvasFlowNode, CanvasRoute } from "./canvas-flow.ts";
import { NEUTRAL_WEIGHT, restingLineStyle } from "./route-weights.ts";

const ASYM_Y: Record<number, number[]> = {
    1: [0.47],
    2: [0.3, 0.68],
    3: [0.22, 0.5, 0.79],
    4: [0.19, 0.4, 0.62, 0.83],
};

/** Spread for columns with more nodes than v16 designed for (several tasks). */
function columnY(count: number, i: number): number {
    const preset = ASYM_Y[count];
    if (preset?.[i] !== undefined) return preset[i];
    return 0.16 + (0.7 * i) / Math.max(1, count - 1);
}

interface Mote { u: number; offset: number; phase: number; speed: number; r: number }
interface WispMeta { phaseA: number; phaseB: number; motes: Mote[] }
interface GraphNode {
    id: string;
    /** The column it stands in. */
    column: string;
    x: number;
    y: number;
    lit: boolean;
    current: boolean;
    revealAlpha: number;
    /** What the flow says about the node; absent for a side step. */
    spec?: CanvasFlowNode;
    /** A side step attached to its column. */
    step?: WorkflowStepView;
}
interface Edge { from: string; to: string; progress: number; meta: WispMeta }
interface Light { edge: Edge; startTime: number; duration: number; pos: { x: number; y: number } | null; wake: Array<{ x: number; y: number; vx: number; vy: number; r: number; a: number }>; onDone: (() => void) | null }
type Palette = { fg: number[]; muted: number[]; card: number[]; border: number[]; isDark: boolean; silk: number[]; orb: number[]; core: number[] };

export interface CanvasNodeTarget {
    id: string;
    label: string;
    marker: { x: number; y: number; r: number };
    capsule: { x: number; y: number; w: number; h: number } | null;
    active: boolean;
    waiting: boolean;
    elapsed: string | null;
}

export interface CanvasInputs {
    editingStageKey: string | null;
    /** The node whose agent runs the inspector is showing. */
    selectedNodeId: string | null;
    activeNodeIds: string[];
    waitingNodeIds?: string[];
    /** Formatted elapsed duration per active or waiting node ID. */
    nodeElapsed?: Record<string, string>;
    /** Learned routing weights (0 to 1) per stage and model; resting lines are drawn by them. */
    routeWeights?: Readonly<Record<string, Readonly<Record<string, number>> | undefined>>;
}


// Strictly ONE cohesive line per connection — zero splitting vine strands!
// Uses concentric soft-focus mist passes along the EXACT same gently breathing centerline,
// plus tiny delicate white dust specks hugging close to that single fuzzy line.
function createSingleWispyLineMeta(seedIdx = 0): WispMeta {
    const motes: Mote[] = [];
    for (let m = 0; m < 10; m++) {
        motes.push({
            u: 0.1 + Math.random() * 0.8,
            // Tightly hugging the single fuzzy line (±6px max) so it reads as one dusty wisp, never vines
            offset: (Math.random() - 0.5) * 11,
            phase: Math.random() * Math.PI * 2,
            speed: 0.012 + Math.random() * 0.014,
            r: 0.55 + Math.random() * 0.8,
        });
    }
    return {
        phaseA: seedIdx * 1.3 + Math.random() * Math.PI,
        phaseB: seedIdx * 0.7 + Math.random() * Math.PI,
        motes,
    };
}

function easeInOutCubic(x: number): number {
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function rgb(arr: number[], a: number): string {
    return `rgba(${arr[0]}, ${arr[1]}, ${arr[2]}, ${Math.max(0, Math.min(1, a))})`;
}

export class StageCanvas {
    private readonly ctx: CanvasRenderingContext2D;
    private cw = 1000;
    private ch = 540;
    private frameTick = 0;
    private readonly reducedMotionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    private prefersReducedMotion = this.reducedMotionQuery?.matches ?? false;
    private readonly onReducedMotion = (event: MediaQueryListEvent) => {
        this.prefersReducedMotion = event.matches;
    };
    private nodes: GraphNode[] = [];
    private insertion: { start: number; origins: Map<string, number>; added: Set<string> } | null = null;
    private slide = 1;
    private columnX(id: string, x: number) {
        const origin = this.insertion?.origins.get(id) ?? x;
        return origin + (x - origin) * this.slide;
    }

    private flowKey: string | null = null;
    /** The flow's columns as laid out, left to right. */
    private columns: Array<CanvasFlowColumn & { x: number }> = [];
    /** The column the run is on now. */
    private current: string | null = null;
    private edges: Edge[] = [];
    private activeLights: Light[] = [];
    private pendingLights: Array<{ pair: { from: string; to: string }; duration: number; onDone: (() => void) | null }> = [];
    private returnArcLight: { startTime: number; duration: number; onDone: (() => void) | null } | null = null;
    /** The columns the last whole-run return travelled between. */
    private returnRoute: { from: string; to: string } | null = null;
    private returnArcMeta = createSingleWispyLineMeta(99);
    private persistentReturnArcs = 0;
    /** Loop-backs in flight. Keep the old positions when a revision replaces the track nodes. */
    private sendBackArcs: Array<{ from: string; to: string; startTime: number; duration: number; meta: WispMeta; origin: GraphNode; destination: GraphNode }> = [];
    /** Faint traces left by finished loop-backs, like v16's Review → Design trace. */
    private sendBackTraces = new Map<string, { from: string; to: string; meta: WispMeta }>();
    /** Forward edges a rejection erased; not repainted until their next wisp runs. */
    private suppressedEdges = new Set<string>();
    private cachedPal: Palette | null = null;
    private readonly swatch: CanvasRenderingContext2D;
    private raf = 0;
    private readonly resizeObserver: ResizeObserver;
    private iteration = 1;
    private capsuleRects = new Map<string, { x: number; y: number; w: number; h: number }>();
    /** Faint captions over a column's groups of nodes (e.g. TEST over BUILD). */
    private headings: Array<{ label: string; x: number; ids: string[] }> = [];
    hoveredStageKey: string | null = null;
    hoveredNodeId: string | null = null;

    constructor(
        private readonly canvas: HTMLCanvasElement,
        host: HTMLElement,
        private readonly inputs: () => CanvasInputs,
        private readonly onStageClick: (key: string) => void,
        private readonly onNodeClick: (nodeId: string) => void = () => {},
        private readonly onTargetsChange: () => void = () => {},
    ) {
        const ctx = canvas.getContext("2d");
        const swatch = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        if (!ctx || !swatch) throw new Error("Canvas 2D is unavailable.");
        this.ctx = ctx;
        this.swatch = swatch;
        swatch.canvas.width = 1;
        swatch.canvas.height = 1;
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(host);
        canvas.addEventListener("mousemove", this.onMouseMove);
        canvas.addEventListener("click", this.onClick);
        window.addEventListener("themechange", this.onTheme);
        this.reducedMotionQuery?.addEventListener?.("change", this.onReducedMotion);
        this.resize();
        this.raf = requestAnimationFrame(this.animationLoop);
    }

    destroy(): void {
        cancelAnimationFrame(this.raf);
        this.resizeObserver.disconnect();
        this.canvas.removeEventListener("mousemove", this.onMouseMove);
        this.canvas.removeEventListener("click", this.onClick);
        window.removeEventListener("themechange", this.onTheme);
        this.reducedMotionQuery?.removeEventListener?.("change", this.onReducedMotion);
    }

    // ── graph ────────────────────────────────────────────────────────────────

    /**
     * Lay out `flow`: each column's nodes stacked (or in captioned bands), its
     * side steps beside it, and lines from every node of a column to every node
     * of the next column that has any. A new key starts the canvas over.
     */
    setFlow(flow: CanvasFlow): void {
        if (flow.key !== this.flowKey) this.reset();
        this.flowKey = flow.key;
        this.current = flow.current ?? null;
        const { reached } = flow;
        const keep = new Map(this.nodes.map((n) => [n.id, n]));
        const inFlightEdges = new Set(this.activeLights.map((l) => `${l.edge.from}>${l.edge.to}`));
        const inFlightTargets = new Set([
            ...this.activeLights.map((l) => l.edge.to),
            ...this.pendingLights.map((p) => p.pair.to),
        ]);
        const completedTargets = new Set(this.edges.filter((e) => e.progress >= 1).map((e) => e.to));

        const nodes: GraphNode[] = [];
        const place = (spec: CanvasFlowNode, column: string, x: number, y: number) => {
            const prev = keep.get(spec.id);
            const arrivingOnly = inFlightTargets.has(spec.id) && !prev?.lit && !completedTargets.has(spec.id);
            // A node stays lit once work has reached it, unless the run picks which of a stage's nodes did it.
            const isLit = arrivingOnly ? false : spec.exact ? reached.includes(spec.id) : prev?.lit ?? reached.includes(spec.id);
            const revealAlpha = arrivingOnly ? 0 : (prev?.revealAlpha ?? (isLit ? 1 : 0));
            nodes.push({ id: spec.id, column, x, y: spec.y ?? y, lit: isLit, current: prev?.current ?? false, revealAlpha, spec });
        };

        const origins = new Map(this.columns.map(c => [c.id, this.columnX(c.id, c.x)]));
        const added = new Set(flow.columns.filter(c => !origins.has(c.id)).map(c => c.id));
        if (origins.size && added.size && flow.columns.length === origins.size + added.size && !this.prefersReducedMotion) {
            this.insertion = { start: performance.now(), origins, added };
            this.slide = 0;
        } else if (flow.columns.length !== origins.size || added.size) {
            this.insertion = null;
        }
        this.columns = flow.columns.map((column, index) => ({ ...column, x: column.x ?? 0.06 + 0.88 * index / Math.max(1, flow.columns.length - 1) }));
        const headings: typeof this.headings = [];
        for (const column of this.columns) {
            const groups = column.groups ?? [];
            const band = 0.9 / Math.max(1, groups.length);
            groups.forEach((group, g) => {
                const top = 0.09 + band * g;
                group.nodes.forEach((spec, i) => place(spec, column.id, column.x, top + (band - 0.06) * columnY(group.nodes.length, i)));
                if (group.nodes.length) headings.push({ label: group.label, x: column.x, ids: group.nodes.map(({ id }) => id) });
            });
            const stacked = column.nodes ?? [];
            stacked.forEach((spec, i) => place(spec, column.id, column.x, columnY(stacked.length, i)));
        }
        this.headings = headings;

        // Side steps sit under their column, which moves up to make room.
        for (const column of this.columns) {
            const attached = column.steps ?? [];
            if (!attached.length) continue;
            for (const core of nodes) {
                if (core.column === column.id) core.y = 0.15 + core.y * 0.61;
            }
            attached.forEach((step, index) => {
                const y = attached.length === 1 ? 0.79 : 0.72 + 0.17 * index / (attached.length - 1);
                const nodeX = Math.min(column.x + (step.placement === "before" ? -0.025 : 0.025), 0.92);
                nodes.push({ id: step.id, column: column.id, x: nodeX, y, lit: step.status !== "planned", current: false, revealAlpha: 1, step });
            });
        }

        const oldEdges = new Map(this.edges.map((e) => [`${e.from}>${e.to}`, e]));
        const edges: Edge[] = [];
        const connect = (from: string, to: string) => {
            edges.push(oldEdges.get(`${from}>${to}`) ?? { from, to, progress: 0, meta: createSingleWispyLineMeta(edges.length) });
        };
        const core = (column: string) => nodes.filter((n) => n.column === column && !n.step);
        // An empty column (no workers yet) is passed over: its neighbours connect directly.
        let source: CanvasFlowColumn | undefined;
        for (const column of this.columns) {
            const targets = core(column.id);
            if (source) {
                const { feeds } = source;
                for (const from of core(source.id).filter(({ id }) => !feeds || feeds.includes(id))) {
                    for (const to of targets) connect(from.id, to.id);
                }
            }
            if (targets.length) source = column;
        }
        this.nodes = nodes;
        this.edges = edges;
        // Work no longer travels on from the nodes a column did not pick.
        for (const column of this.columns) {
            const { feeds } = column;
            if (!feeds) continue;
            const losers = new Set(core(column.id).map(({ id }) => id).filter((id) => !feeds.includes(id)));
            this.activeLights = this.activeLights.filter(({ edge }) => !losers.has(edge.from));
            this.pendingLights = this.pendingLights.filter(({ pair }) => !losers.has(pair.from));
        }

        // Flush any lights queued before their target nodes (e.g. parallelNodes) existed in the graph.
        if (this.pendingLights.length > 0) {
            const remaining: typeof this.pendingLights = [];
            for (const item of this.pendingLights) {
                if (this.findEdge(item.pair.from, item.pair.to)) {
                    this.startEdgeLight(item.pair, item.duration, item.onDone);
                    inFlightEdges.add(`${item.pair.from}>${item.pair.to}`);
                } else {
                    remaining.push(item);
                }
            }
            this.pendingLights = remaining;
        }

        // Repaint lines already travelled (after a reload), skipping edges currently animating in flight.
        for (const e of this.edges) {
            if (inFlightEdges.has(`${e.from}>${e.to}`) || inFlightTargets.has(e.to) || this.suppressedEdges.has(`${e.from}>${e.to}`)) continue;
            const to = this.find(e.to);
            const from = this.find(e.from);
            if (to?.lit && from?.lit && e.progress === 0 && reached.includes(e.to) && reached.includes(e.from)) e.progress = 1;
        }
    }

    /** v16 `sendLight`: one travelling wisp per pair; `onComplete` after the last. */
    sendLight(stagePairs: Array<{ from: string; to: string }>, onComplete: (() => void) | null = null, duration = 880): void {
        this.nodes.forEach((n) => { n.current = false; });
        // A flow light names stages; it travels between the models that did them.
        const pairs = stagePairs.flatMap(({ from, to }) => {
            const feeds = this.columns.find((column) => column.id === from)?.feeds;
            const sources = this.litColumnNodes(from).filter((node) => !feeds || feeds.includes(node.id));
            const targets = this.litColumnNodes(to);
            if (!sources.length || !targets.length) return [{ from, to }];
            return sources.flatMap((a) => targets.map((b) => ({ from: a.id, to: b.id })));
        });
        pairs.forEach((pair, idx) => {
            const onDone = idx === pairs.length - 1 ? onComplete : null;
            if (!this.findEdge(pair.from, pair.to)) {
                this.pendingLights.push({ pair, duration, onDone });
                return;
            }
            this.startEdgeLight(pair, duration, onDone);
        });
    }

    private startEdgeLight(pair: { from: string; to: string }, duration: number, onDone: (() => void) | null): void {
        const edge = this.findEdge(pair.from, pair.to);
        if (!edge) return;
        this.suppressedEdges.delete(`${pair.from}>${pair.to}`);
        if (this.prefersReducedMotion) {
            edge.progress = 1;
            onDone?.();
            return;
        }
        edge.progress = 0;
        const dst = this.find(pair.to);
        if (dst && !dst.lit) {
            dst.current = false;
            dst.revealAlpha = 0;
        }
        this.activeLights = this.activeLights.filter((l) => l.edge !== edge);
        this.activeLights.push({ edge, startTime: 0, duration, pos: null, wake: [], onDone });
    }

    /**
     * Work goes back from `from` to `to`: one arc per target node, which glows
     * while it fixes. A return to an earlier stage (`rewindTo`) first clears
     * everything after it. `from` may be a column's anchor (a planner), which
     * has no node of its own.
     */
    sendBack(from: string, to: string[], rewindTo?: string): void {
        // A column id stands for the nodes that did its work.
        const origin = this.find(from) ?? this.anchorNode(from) ?? this.litColumnNodes(from)[0];
        if (!origin) return;
        from = origin.id;
        const targets = to.flatMap((id) => this.find(id) ? [id] : this.litColumnNodes(id).map((n) => n.id));
        if (rewindTo) this.rewind(rewindTo);
        targets.forEach((id, i) => {
            const destination = this.find(id);
            if (!destination) return;
            const forward = `${id}>${from}`;
            const edge = this.findEdge(id, from);
            if (edge) edge.progress = 0;
            this.suppressedEdges.add(forward);
            this.activeLights = this.activeLights.filter((l) => !(l.edge.from === id && l.edge.to === from));
            this.sendBackArcs = this.sendBackArcs.filter((a) => !(a.from === from && a.to === id));
            this.sendBackArcs.push({
                from, to: id, origin, destination, startTime: 0, duration: 1020,
                meta: createSingleWispyLineMeta(this.sendBackTraces.size * 3 + i + 60),
            });
        });
    }

    private rewind(column: string): void {
        this.activeLights = [];
        this.pendingLights = [];
        this.clearSendBacks();
        const order = (id: string) => this.columns.findIndex((item) => item.id === id);
        const depth = order(column);
        const downstream = new Set(this.nodes.filter((node) => order(node.column) > depth));
        for (const node of downstream) {
            node.lit = false;
            node.current = false;
            node.revealAlpha = 0;
        }
        this.edges.forEach((edge) => {
            const to = this.find(edge.to);
            if (to && downstream.has(to)) edge.progress = 0;
        });
    }

    /** v16 `sendBackToDesignArena` canvas half: the run goes back from column `from` to column `to`; clear what follows it and send the return arc. */
    returnTo(from: string, to: string, onDone: () => void): void {
        this.rewind(to);
        this.iteration += 1;
        this.returnRoute = { from, to };
        this.returnArcMeta = createSingleWispyLineMeta(this.iteration + 50);
        this.returnArcLight = {
            startTime: 0,
            duration: 1020,
            onDone: () => {
                const focus = this.columns.find(({ id }) => id === to)?.focus ?? [];
                this.nodes.forEach((n) => { n.current = n.column === to && focus.includes(n.id); });
                onDone();
            },
        };
    }

    private clearSendBacks(): void {
        this.sendBackArcs = [];
        this.sendBackTraces.clear();
        this.suppressedEdges.clear();
    }

    reset(): void {
        this.insertion = null;
        this.flowKey = null;
        this.columns = [];
        this.current = null;
        this.headings = [];
        this.returnRoute = null;
        this.hoveredStageKey = null;
        this.hoveredNodeId = null;
        this.activeLights = [];
        this.pendingLights = [];
        this.clearSendBacks();
        this.returnArcLight = null;
        this.persistentReturnArcs = 0;
        this.iteration = 1;
        this.nodes = [];
        this.edges = [];
    }

    // ── v16 drawing ──────────────────────────────────────────────────────────

    private resolveRgb(cssCol: string): number[] {
        this.swatch.clearRect(0, 0, 1, 1);
        this.swatch.fillStyle = cssCol;
        this.swatch.fillRect(0, 0, 1, 1);
        const d = this.swatch.getImageData(0, 0, 1, 1).data;
        return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
    }

    private getPalette(): Palette {
        if (this.cachedPal) return this.cachedPal;
        const s = getComputedStyle(document.documentElement);
        const fg = this.resolveRgb(s.getPropertyValue("--foreground").trim() || "#f5f6fa");
        const bg = this.resolveRgb(s.getPropertyValue("--background").trim() || "#0d0e12");
        const muted = this.resolveRgb(s.getPropertyValue("--muted-foreground").trim() || "#888");
        const card = this.resolveRgb(s.getPropertyValue("--card").trim() || "#15171d");
        const border = this.resolveRgb(s.getPropertyValue("--border").trim() || "#2c2f38");
        const bgLum = (0.299 * (bg[0] ?? 0) + 0.587 * (bg[1] ?? 0) + 0.114 * (bg[2] ?? 0)) / 255;
        const isDark = bgLum < 0.5;
        this.cachedPal = {
            fg, muted, card, border, isDark,
            silk: isDark ? [236, 240, 252] : [36, 40, 52],
            orb: isDark ? [214, 224, 245] : [48, 54, 70],
            core: isDark ? [255, 255, 255] : [16, 18, 24],
        };
        return this.cachedPal;
    }

    private readonly onTheme = () => { this.cachedPal = null; };

    private resize(): void {
        const r = this.canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        this.cw = r.width || 1000;
        this.ch = r.height || 540;
        this.canvas.width = Math.round(this.cw * dpr);
        this.canvas.height = Math.round(this.ch * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.onTargetsChange();
    }

    setHoveredNode(nodeId: string | null): void {
        this.hoveredNodeId = nodeId;
        this.canvas.style.cursor = this.hoveredStageKey || nodeId ? "pointer" : "default";
    }

    private isInspectableNode(n: GraphNode): boolean {
        if (n.step) return n.lit && Boolean(n.step.label);
        return Boolean(n.lit && n.spec && (n.spec.inspectable ?? Boolean(n.spec.label)));
    }

    private isPinned(n: GraphNode): boolean {
        return n.step ? true : Boolean(n.spec?.pinned);
    }

    private nodeLabel(n: GraphNode): string | null {
        if (n.step) return n.step.oneTime ? `${n.step.label} · once` : n.step.label;
        const spec = n.spec;
        if (!spec || !n.lit || !spec.label) return null;
        if (spec.currentLabel && this.current === n.column) return spec.currentLabel;
        return spec.part ? `${spec.label} · ${spec.part}` : spec.label;
    }

    private computeCapsuleLayout(n: GraphNode, p: { x: number; y: number }, r: number, label: string, elapsed: string) {
        const ctx = this.ctx;
        const fontSize = n.step ? 11 : 11.5;
        const labelFont = `400 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const timeFont = "500 11px ui-monospace, SFMono-Regular, Menlo, monospace";

        ctx.save();
        ctx.font = labelFont;
        const rawNameW = ctx.measureText(label).width;
        const nameW = n.step || n.spec?.clampLabel ? Math.min(rawNameW, this.cw * 0.14) : rawNameW;

        ctx.font = timeFont;
        (ctx as CanvasRenderingContext2D & { fontVariantNumeric?: string }).fontVariantNumeric = "tabular-nums";
        const template = elapsed.includes("h") ? "88h 88m 88s" : elapsed.includes("m") ? "88m 88s" : "88s";
        const timeBoxW = Math.max(ctx.measureText(elapsed).width, ctx.measureText(template).width);
        ctx.restore();

        const pillH = 22;
        const padL = 9;
        const dotR = 2.6;
        const dotGap = 6;
        const padMidL = 8;
        const padMidR = 8;
        const padR = 9;
        const leftW = padL + dotR * 2 + dotGap + nameW + padMidL;
        const rightW = padMidR + timeBoxW + padR;
        const pillW = leftW + rightW;
        const pillX = Math.round(p.x - pillW / 2);
        const pillY = Math.round(p.y + r + 8);
        return {
            pillX, pillY, pillW, pillH, leftW, rightW,
            dotR, dotX: pillX + padL + dotR, dotY: pillY + pillH / 2,
            nameX: pillX + padL + dotR * 2 + dotGap, nameW,
            labelFont, timeFont,
        };
    }

    private roundRectPath(x: number, y: number, w: number, h: number, radius: number): void {
        const ctx = this.ctx;
        const r = Math.min(radius, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    /** Returns keyboard/DOM hit targets for all inspectable nodes and their capsules. */
    interactiveTargets(): CanvasNodeTarget[] {
        const { activeNodeIds, waitingNodeIds, nodeElapsed } = this.inputs();
        const targets: CanvasNodeTarget[] = [];
        for (const n of this.nodes) {
            if (!this.isInspectableNode(n)) continue;
            const p = this.ptOf(n);
            const r = n.lit ? 9.0 : this.isPinned(n) ? 6.0 : 4.8;
            const waiting = this.named(n, waitingNodeIds);
            const active = !waiting && (this.named(n, activeNodeIds) || n.step?.status === "active");
            const label = this.nodeLabel(n) ?? n.spec?.label ?? "";
            const elapsed = active || waiting ? (nodeElapsed?.[n.id] ?? (n.spec?.target ? nodeElapsed?.[n.spec.target] : undefined) ?? "0s") : null;
            let capsule: { x: number; y: number; w: number; h: number } | null = null;
            if ((active || waiting) && label) {
                const existing = this.capsuleRects.get(n.id);
                if (existing) {
                    capsule = existing;
                } else {
                    const layout = this.computeCapsuleLayout(n, p, r, label, elapsed ?? "0s");
                    capsule = { x: layout.pillX, y: layout.pillY, w: layout.pillW, h: layout.pillH };
                }
            }
            targets.push({
                id: n.spec?.target ?? n.id,
                label,
                marker: { x: p.x, y: p.y, r },
                capsule,
                active,
                waiting,
                elapsed,
            });
        }
        return targets;
    }

    private find(id: string) { return this.nodes.find((n) => n.id === id); }
    /** The nodes standing for `id`: a stage's candidate model nodes, or the node itself. */
    private columnNodes(id: string): GraphNode[] {
        const models = this.nodes.filter((n) => n.spec?.target === id);
        if (models.length) return models;
        const node = this.nodes.filter((n) => n.id === id);
        // A column id with no node of its own stands for its nodes.
        return node.length ? node : this.nodes.filter((n) => n.column === id && !n.step);
    }
    private litColumnNodes(id: string): GraphNode[] {
        const all = this.columnNodes(id);
        const lit = all.filter((n) => n.lit);
        return lit.length ? lit : all;
    }
    /** Whether `ids` names this node, or names the stage this lit model node did. */
    private named(n: GraphNode, ids: readonly string[] | undefined): boolean {
        if (!ids) return false;
        const target = n.spec?.target;
        return ids.includes(n.id) || Boolean(target && n.lit && ids.includes(target));
    }
    private findEdge(from: string, to: string) { return this.edges.find((e) => e.from === from && e.to === to); }
    private ptOf(n: GraphNode) { return { x: this.columnX(n.column, n.x) * this.cw, y: n.y * this.ch }; }
    /** A column's anchor (e.g. a planner) has no node; arcs from it start at its point in the column. */
    private anchorNode(id: string): GraphNode | undefined {
        for (const column of this.columns) {
            const anchor = column.anchors?.find((item) => item.id === id);
            if (anchor) return { id, column: column.id, x: column.x, y: anchor.y, lit: false, current: false, revealAlpha: 1 };
        }
        return undefined;
    }

    private pointForId(id: string): { x: number; y: number } | null {
        const n = this.find(id) ?? this.anchorNode(id);
        return n ? this.ptOf(n) : null;
    }

    /** The first node of a column (not a side step), or the first of `focus` when it has one. */
    private columnLead(column: string, focus: readonly string[] = []): GraphNode | undefined {
        return this.find(focus[0] ?? "") ?? this.nodes.find((n) => n.column === column && !n.step);
    }

    // Computes ONE single smooth horizontal-tangent curve with gentle slow-breathing wispy wave
    private singleWispPoint(p0: { x: number; y: number }, p3: { x: number; y: number }, u: number, meta: WispMeta) {
        const spanX = p3.x - p0.x;
        const p1x = p0.x + spanX * 0.5;
        const p2x = p3.x - spanX * 0.5;
        const inv = 1 - u;
        const x = inv * inv * inv * p0.x + 3 * inv * inv * u * p1x + 3 * inv * u * u * p2x + u * u * u * p3.x;
        const baseY = inv * inv * inv * p0.y + 3 * inv * inv * u * p0.y + 3 * inv * u * u * p3.y + u * u * u * p3.y;
        // Subtle slow fluid wave (±4.5px max, pinned strictly to 0 at both nodes so it crests smoothly through orbs)
        const envelope = Math.pow(Math.sin(Math.PI * u), 1.5);
        const gentleWave =
            Math.sin(u * Math.PI * 1.6 - this.frameTick * 0.014 + meta.phaseA) * 3.8 +
            Math.cos(u * Math.PI * 2.4 + this.frameTick * 0.01 + meta.phaseB) * 1.8;
        return { x, y: baseY + envelope * gentleWave };
    }

    private returnArcSinglePoint(pStart: { x: number; y: number }, pEnd: { x: number; y: number }, u: number, meta: WispMeta, depthY = this.ch * 0.92) {
        const cp1 = { x: pStart.x - (pStart.x - pEnd.x) * 0.25, y: depthY };
        const cp2 = { x: pEnd.x + (pStart.x - pEnd.x) * 0.25, y: depthY };
        const inv = 1 - u;
        const x = inv * inv * inv * pStart.x + 3 * inv * inv * u * cp1.x + 3 * inv * u * u * cp2.x + u * u * u * pEnd.x;
        const y = inv * inv * inv * pStart.y + 3 * inv * inv * u * cp1.y + 3 * inv * u * u * cp2.y + u * u * u * pEnd.y;
        const env = Math.sin(Math.PI * u);
        const wave = Math.sin(u * Math.PI * 2.0 - this.frameTick * 0.015 + meta.phaseA) * 4.5;
        return { x, y: y + env * wave };
    }

    // Draws ONE single fuzzy, wispy, softly glowing white line along `ptFn`
    private drawSingleFuzzyWhiteLine(ptFn: (u: number) => { x: number; y: number }, meta: WispMeta, progress: number, pal: Palette, alphaScale = 1) {
        if (progress <= 0) return;
        const ctx = this.ctx;
        const steps = 38;
        // Sample the single shared centerline once so all fuzzy concentric layers align 100% as ONE line!
        const pts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i <= steps; i++) pts.push(ptFn((i / steps) * progress));
        const traceCenterline = () => {
            ctx.beginPath();
            ctx.moveTo(pts[0]?.x ?? 0, pts[0]?.y ?? 0);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]?.x ?? 0, pts[i]?.y ?? 0);
        };
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        // Concentric soft-focus fuzzy passes on the EXACT SAME single curve (creates soft smoky edge falloff, zero vines!)
        const layers = [
            { width: 18.0, alpha: 0.032, col: pal.silk },
            { width: 11.0, alpha: 0.065, col: pal.silk },
            { width: 6.2, alpha: 0.135, col: pal.silk },
            { width: 3.2, alpha: 0.3, col: pal.silk },
            { width: 1.45, alpha: 0.72, col: pal.core },
        ];
        for (const L of layers) {
            traceCenterline();
            ctx.strokeStyle = rgb(L.col, L.alpha * alphaScale);
            ctx.lineWidth = L.width;
            ctx.stroke();
        }
        // Delicate tiny stardust motes hovering right within the single line's fuzzy halo
        for (const m of meta.motes) {
            if (m.u > progress) continue;
            const p = ptFn(m.u);
            const env = Math.sin(Math.PI * m.u);
            const mx = p.x + Math.cos(this.frameTick * m.speed + m.phase) * 2.2;
            const my = p.y + env * (m.offset + Math.sin(this.frameTick * m.speed + m.phase) * 2.6);
            const twinkle = 0.15 + 0.42 * (0.5 + 0.5 * Math.sin(this.frameTick * m.speed * 1.7 + m.phase));
            ctx.fillStyle = rgb(pal.core, twinkle * alphaScale);
            ctx.beginPath();
            ctx.arc(mx, my, m.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }

    private drawTravellingWispHead(pos: { x: number; y: number }, wake: Light["wake"], pal: Palette) {
        const ctx = this.ctx;
        ctx.save();
        if (pal.isDark) ctx.globalCompositeOperation = "lighter";
        const aura = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, 24);
        aura.addColorStop(0, rgb(pal.core, 0.65));
        aura.addColorStop(0.38, rgb(pal.silk, 0.22));
        aura.addColorStop(1, rgb(pal.silk, 0));
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, 24, 0, Math.PI * 2);
        ctx.fill();
        for (const s of wake) {
            ctx.fillStyle = rgb(pal.core, s.a);
            ctx.beginPath();
            ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.fillStyle = rgb(pal.core, 0.96);
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    private drawSplitCapsule(
        n: GraphNode,
        p: { x: number; y: number },
        r: number,
        label: string,
        elapsed: string,
        pal: Palette,
        active: boolean,
        waiting: boolean,
        selected: boolean,
        breath: number,
    ): { x: number; y: number; w: number; h: number } {
        const ctx = this.ctx;
        const layout = this.computeCapsuleLayout(n, p, r, label, elapsed);
        const { pillX, pillY, pillW, pillH, leftW, rightW, dotR, dotX, dotY, nameX, nameW, labelFont, timeFont } = layout;
        const radius = pillH / 2;
        const hovered = this.hoveredNodeId === n.id;

        ctx.save();
        this.roundRectPath(pillX, pillY, pillW, pillH, radius);
        ctx.clip();

        ctx.fillStyle = rgb(pal.card, 0.92 * n.revealAlpha);
        ctx.fillRect(pillX, pillY, pillW, pillH);

        ctx.fillStyle = rgb(pal.fg, (waiting ? 0.045 : 0.095) * n.revealAlpha);
        ctx.fillRect(pillX + leftW, pillY, rightW, pillH);

        const divX = Math.round(pillX + leftW) + 0.5;
        ctx.beginPath();
        ctx.moveTo(divX, pillY + 4);
        ctx.lineTo(divX, pillY + pillH - 4);
        ctx.strokeStyle = rgb(pal.fg, (selected ? 0.34 : waiting ? 0.14 : 0.22) * n.revealAlpha);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        ctx.save();
        this.roundRectPath(pillX, pillY, pillW, pillH, radius);
        if (selected) {
            ctx.strokeStyle = rgb(pal.fg, 0.85 * n.revealAlpha);
            ctx.lineWidth = 1.5;
        } else if (hovered) {
            ctx.strokeStyle = rgb(pal.fg, 0.48 * n.revealAlpha);
            ctx.lineWidth = 1;
        } else {
            ctx.strokeStyle = rgb(pal.border, 0.85 * n.revealAlpha);
            ctx.lineWidth = 1;
        }
        ctx.stroke();

        // Status indicator in left segment: pulsing/steady solid dot for active, steady hollow circle for waiting.
        if (waiting) {
            ctx.beginPath();
            ctx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
            ctx.strokeStyle = rgb(pal.fg, 0.72 * n.revealAlpha);
            ctx.lineWidth = 1.25;
            ctx.stroke();
        } else if (active) {
            if (!this.prefersReducedMotion) {
                ctx.beginPath();
                ctx.arc(dotX, dotY, dotR + 1.8 * breath, 0, Math.PI * 2);
                ctx.fillStyle = rgb(pal.core, (0.12 + 0.22 * breath) * n.revealAlpha);
                ctx.fill();
            }
            const dotAlpha = this.prefersReducedMotion ? 0.92 : 0.5 + 0.5 * breath;
            ctx.beginPath();
            ctx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
            ctx.fillStyle = rgb(pal.core, dotAlpha * n.revealAlpha);
            ctx.fill();
        }

        // Left segment: node name.
        ctx.font = labelFont;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = rgb(pal.fg, (waiting ? 0.75 : 0.92) * n.revealAlpha);
        ctx.fillText(label, nameX, pillY + pillH / 2 + 0.5, nameW);

        // Right segment: elapsed duration in tabular monospace figures.
        ctx.font = timeFont;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        (ctx as CanvasRenderingContext2D & { fontVariantNumeric?: string }).fontVariantNumeric = "tabular-nums";
        ctx.fillStyle = waiting ? rgb(pal.muted, 0.85 * n.revealAlpha) : rgb(pal.fg, 0.94 * n.revealAlpha);
        ctx.fillText(elapsed, pillX + leftW + rightW / 2, pillY + pillH / 2 + 0.5);
        ctx.restore();

        return { x: pillX, y: pillY, w: pillW, h: pillH };
    }

    private readonly animationLoop = (now: number) => {
        const ctx = this.ctx;
        const { editingStageKey, selectedNodeId, activeNodeIds, waitingNodeIds, nodeElapsed, routeWeights } = this.inputs();
        this.frameTick++;
        this.capsuleRects.clear();
        let targetsDirty = false;
        const pal = this.getPalette();
        ctx.clearRect(0, 0, this.cw, this.ch);

        const age = this.insertion ? Math.max(0, now - this.insertion.start) : 0;
        if (this.insertion) {
            targetsDirty = this.slide < 1 && this.nodes.some(node => this.isInspectableNode(node));
            this.slide = 1 - (1 - Math.min(1, age / 550)) ** 3;
            if (age >= 1250 || this.prefersReducedMotion) {
                this.insertion = null;
                targetsDirty = true;
            }
        }
        const bloom = Math.min(1, Math.max(0, (age - 160) / 900));

        // 1. Stage Names across top
        const columns = this.columns.map(({ id, title, x }) => ({ title, x: this.columnX(id, x), active: this.insertion?.added.has(id) || this.current === id || editingStageKey === id, hovered: this.hoveredStageKey === id }));
        for (const { title, x, active, hovered } of columns) {
            ctx.font = active ? "600 12px ui-monospace, SFMono-Regular, monospace" : "400 12px ui-monospace, SFMono-Regular, monospace";
            ctx.textAlign = "center";
            ctx.fillStyle = active || hovered ? rgb(pal.fg, 0.94) : rgb(pal.muted, 0.48);
            ctx.fillText(title, x * this.cw, 24, this.cw * 0.86 / columns.length);
        }

        // 1b. TEST over BUILD: captions above each worker group in Build & Test.
        for (const heading of this.headings) {
            const group = this.nodes.filter((n) => heading.ids.includes(n.id));
            if (!group.length) continue;
            const topY = Math.min(...group.map((n) => n.y)) * this.ch;
            ctx.font = "500 10px ui-monospace, SFMono-Regular, monospace";
            ctx.textAlign = "center";
            ctx.fillStyle = rgb(pal.muted, 0.42);
            ctx.fillText(heading.label, this.columnX(group[0]!.column, heading.x) * this.cw, Math.max(40, topY - 22));
        }

        // 2. Resting routes carry the learned weights, like a neural network: a connection
        //    into (or out of) a model routing favours is thicker. Lit and travelling lines stay as they are.
        const weightOf = (n: GraphNode) => {
            const route = n.spec?.route;
            return route ? routeWeights?.[route.stage]?.[route.model] ?? (routeWeights ? NEUTRAL_WEIGHT : undefined) : undefined;
        };
        this.edges.forEach((e) => {
            if (e.progress > 0) return;
            const a = this.find(e.from);
            const b = this.find(e.to);
            if (!a || !b) return;
            const p0 = this.ptOf(a);
            const p3 = this.ptOf(b);
            const dx = (p3.x - p0.x) * 0.5;
            const style = restingLineStyle(weightOf(b) ?? weightOf(a));
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.bezierCurveTo(p0.x + dx, p0.y, p3.x - dx, p3.y, p3.x, p3.y);
            ctx.strokeStyle = rgb(pal.silk, style.alpha);
            ctx.lineWidth = style.width;
            ctx.stroke();
        });

        // Faint trace of the last whole-run return (e.g. Review -> Design).
        const route = this.returnRoute;
        const review = route ? this.columnLead(route.from) : undefined;
        const firstDesign = route ? this.columnLead(route.to, this.columns.find(({ id }) => id === route.to)?.focus) : undefined;
        if (this.persistentReturnArcs > 0 && !this.returnArcLight && review && firstDesign) {
            const pRev = this.ptOf(review);
            const pDes = this.ptOf(firstDesign);
            this.drawSingleFuzzyWhiteLine((u) => this.returnArcSinglePoint(pRev, pDes, u, this.returnArcMeta), this.returnArcMeta, 1, pal, 0.25);
        }

        // 3. Advance Single Forward Travelling Light(s)
        for (let i = this.activeLights.length - 1; i >= 0; i--) {
            const L = this.activeLights[i];
            if (!L) continue;
            if (!L.startTime) L.startTime = now;
            const raw = Math.min(1, (now - L.startTime) / L.duration);
            const eased = easeInOutCubic(raw);
            L.edge.progress = eased;
            const a = this.find(L.edge.from);
            const b = this.find(L.edge.to);
            if (!a || !b) {
                this.activeLights.splice(i, 1);
                continue;
            }
            L.pos = this.singleWispPoint(this.ptOf(a), this.ptOf(b), eased, L.edge.meta);
            if (Math.random() < 0.6) {
                L.wake.push({ x: L.pos.x + (Math.random() - 0.5) * 9, y: L.pos.y + (Math.random() - 0.5) * 9, vx: (Math.random() - 0.5) * 0.2, vy: (Math.random() - 0.5) * 0.2, r: 0.55 + Math.random() * 0.85, a: 0.65 });
            }
            L.wake.forEach((w) => { w.x += w.vx; w.y += w.vy; w.a *= 0.92; });
            L.wake = L.wake.filter((w) => w.a > 0.04);
            if (raw >= 1) {
                L.edge.progress = 1;
                if (!b.lit) targetsDirty = true;
                b.lit = true;
                b.current = true;
                const done = L.onDone;
                this.activeLights.splice(i, 1);
                if (done) done();
            }
        }

        // 3b. Advance Return Feedback Single Wispy Line (Review -> Design Arena)
        if (this.returnArcLight && review && firstDesign) {
            const arc = this.returnArcLight;
            if (!arc.startTime) arc.startTime = now;
            const raw = Math.min(1, (now - arc.startTime) / arc.duration);
            const eased = easeInOutCubic(raw);
            const pRev = this.ptOf(review);
            const pDes = this.ptOf(firstDesign);
            this.drawSingleFuzzyWhiteLine((u) => this.returnArcSinglePoint(pRev, pDes, u, this.returnArcMeta), this.returnArcMeta, eased, pal, 0.9);
            const pos = this.returnArcSinglePoint(pRev, pDes, eased, this.returnArcMeta);
            this.drawTravellingWispHead(pos, [], pal);
            if (raw >= 1) {
                const cb = arc.onDone;
                this.returnArcLight = null;
                this.persistentReturnArcs++;
                if (cb) cb();
            }
        }

        // 3c. Loop-backs curve below their two nodes.
        const loopDepth = (a: { y: number }, b: { y: number }) => Math.min(this.ch * 0.95, Math.max(a.y, b.y) + this.ch * 0.22);
        for (const [key, trace] of this.sendBackTraces) {
            if (this.sendBackArcs.some((x) => `${x.from}>${x.to}` === key)) continue;
            const pA = this.pointForId(trace.from);
            const pB = this.pointForId(trace.to);
            if (!pA || !pB) continue;
            this.drawSingleFuzzyWhiteLine((u) => this.returnArcSinglePoint(pA, pB, u, trace.meta, loopDepth(pA, pB)), trace.meta, 1, pal, 0.25);
        }
        for (let i = this.sendBackArcs.length - 1; i >= 0; i--) {
            const arc = this.sendBackArcs[i];
            if (!arc) continue;
            const a = this.find(arc.from) ?? arc.origin;
            const b = this.find(arc.to) ?? arc.destination;
            const pA = this.ptOf(a);
            if (!arc.startTime) arc.startTime = now;
            const raw = Math.min(1, (now - arc.startTime) / arc.duration);
            const eased = easeInOutCubic(raw);
            const pB = this.ptOf(b);
            const depth = loopDepth(pA, pB);
            this.drawSingleFuzzyWhiteLine((u) => this.returnArcSinglePoint(pA, pB, u, arc.meta, depth), arc.meta, eased, pal, 0.9);
            this.drawTravellingWispHead(this.returnArcSinglePoint(pA, pB, eased, arc.meta, depth), [], pal);
            if (raw >= 1) {
                // The rejected node glows while it fixes.
                if (!b.lit) targetsDirty = true;
                b.lit = true;
                b.current = true;
                this.sendBackTraces.set(`${arc.from}>${arc.to}`, { from: arc.from, to: arc.to, meta: arc.meta });
                this.sendBackArcs.splice(i, 1);
            }
        }

        // 4. Draw Each Chosen Connection as ONE Single Fuzzy Wispy White Line!
        this.edges.forEach((e) => {
            if (e.progress <= 0) return;
            const a = this.find(e.from);
            const b = this.find(e.to);
            if (!a || !b) return;
            const p0 = this.ptOf(a);
            const p3 = this.ptOf(b);
            this.drawSingleFuzzyWhiteLine((u) => this.singleWispPoint(p0, p3, u, e.meta), e.meta, e.progress, pal, 1);
        });

        // 5. Draw Active Travelling Light Head
        this.activeLights.forEach((L) => { if (L.pos) this.drawTravellingWispHead(L.pos, L.wake, pal); });

        for (const node of this.nodes) {
            if (!node.step) continue;
            const anchors = this.nodes.filter((candidate) => candidate.column === node.column && !candidate.step);
            const anchor = anchors.find((candidate) => candidate.lit) ?? anchors.at(-1);
            if (!anchor) continue;
            const a = this.ptOf(anchor);
            const b = this.ptOf(node);
            ctx.save();
            ctx.strokeStyle = rgb(pal.fg, node.lit ? 0.32 : 0.18);
            ctx.setLineDash([2, 4]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y + 9);
            ctx.lineTo(b.x, b.y - 6);
            ctx.stroke();
            ctx.restore();
        }

        // 6. Translucent Frosted Nodes + Centered Monospace Model Labels Underneath
        this.nodes.forEach((n) => {
            const p = this.ptOf(n);
            const fresh = this.insertion?.added.has(n.column) && !n.step;
            const radius = n.lit ? 9.0 : this.isPinned(n) ? 6.0 : 4.8;
            const r = fresh ? radius * Math.min(1, bloom * 5) + 6 * Math.sin(Math.PI * Math.min(1, bloom * 2)) : radius;
            if (fresh && bloom > 0 && bloom < 1) {
                ctx.fillStyle = rgb(pal.orb, 0.8 * (1 - bloom));
                ctx.beginPath();
                ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
                ctx.fill();
                for (let i = 0; i < 12; i++) {
                    const angle = i * Math.PI / 6;
                    const distance = 8 + (28 + i % 3 * 9) * (1 - (1 - bloom) ** 2);
                    ctx.beginPath();
                    ctx.arc(p.x + Math.cos(angle) * distance, p.y + Math.sin(angle) * distance, 1.8 * (1 - bloom), 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            if (n.lit && n.revealAlpha < 1) n.revealAlpha = Math.min(1, n.revealAlpha + 0.06);
            const waiting = n.lit && this.named(n, waitingNodeIds);
            const active = n.lit && !waiting && (this.named(n, activeNodeIds) || n.step?.status === "active");
            const telemetry = active
                ? rippleTelemetry(this.frameTick * 0.016, r, nodePhase(n.id), 1, this.prefersReducedMotion)
                : null;
            if (n.lit) {
                const haloRadius = telemetry?.haloRadius ?? r * (waiting ? 2.5 : 2.3);
                const haloAlpha = telemetry ? telemetry.haloAlpha * n.revealAlpha
                    : waiting ? 0.26 * n.revealAlpha : 0.24;
                const halo = ctx.createRadialGradient(p.x, p.y, r * 0.4, p.x, p.y, haloRadius);
                halo.addColorStop(0, rgb(pal.orb, haloAlpha));
                halo.addColorStop(1, rgb(pal.orb, 0));
                ctx.fillStyle = halo;
                ctx.beginPath();
                ctx.arc(p.x, p.y, haloRadius, 0, Math.PI * 2);
                ctx.fill();
            }
            if (telemetry) {
                for (const ring of telemetry.rings) {
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, ring.radius, 0, Math.PI * 2);
                    ctx.strokeStyle = rgb(pal.silk, ring.alpha * n.revealAlpha);
                    ctx.lineWidth = ring.lineWidth;
                    ctx.stroke();
                }
            }
            if (waiting) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, r + 4, 0, Math.PI * 2);
                ctx.strokeStyle = rgb(pal.fg, 0.32 * n.revealAlpha);
                ctx.lineWidth = 1;
                ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fillStyle = n.lit ? rgb(pal.orb, 0.54) : rgb(pal.orb, this.isPinned(n) ? 0.2 : 0.12);
            ctx.fill();
            if (n.lit) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, 1.9, 0, Math.PI * 2);
                ctx.fillStyle = rgb(pal.core, telemetry ? telemetry.coreAlpha * n.revealAlpha : 0.8);
                ctx.fill();
            }
            // Inspector affordance: a hairline ring on the hovered / selected node.
            const ring = this.named(n, selectedNodeId ? [selectedNodeId] : undefined) ? 0.42 : n.id === this.hoveredNodeId ? 0.2 : 0;
            if (ring > 0) {
                ctx.beginPath();
                ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2);
                ctx.strokeStyle = rgb(pal.fg, ring);
                ctx.lineWidth = 1;
                ctx.stroke();
            }
            const label = this.nodeLabel(n);
            const caption = n.spec?.caption;
            const showCapsule = Boolean(!caption && n.lit && label && (active || waiting));
            let capsuleRect: { x: number; y: number; w: number; h: number } | null = null;
            if (showCapsule && label) {
                capsuleRect = this.drawSplitCapsule(
                    n,
                    p,
                    r,
                    label,
                    nodeElapsed?.[n.id] ?? (n.spec?.target ? nodeElapsed?.[n.spec.target] : undefined) ?? "0s",
                    pal,
                    Boolean(active),
                    Boolean(waiting),
                    n.id === selectedNodeId,
                    telemetry?.breath ?? 0.5,
                );
                this.capsuleRects.set(n.id, capsuleRect);
            } else if (caption) {
                ctx.font = "400 11px ui-monospace, SFMono-Regular, Menlo, monospace";
                ctx.textAlign = "center";
                ctx.fillStyle = rgb(pal.muted, 0.72);
                ctx.fillText(waiting ? caption.waiting : caption.idle, p.x, p.y + r + 17, this.cw * 0.86 / this.nodes.length);
            } else if (n.step && label) {
                ctx.font = "400 11px ui-monospace, SFMono-Regular, Menlo, monospace";
                ctx.textAlign = "center";
                ctx.fillStyle = rgb(pal.fg, n.lit ? 0.85 : 0.66);
                ctx.fillText(label, p.x, p.y + r + 15, this.cw * 0.16);
            } else if (!n.spec?.quiet && n.lit && label) {
                ctx.font = "400 13px ui-monospace, SFMono-Regular, Menlo, monospace";
                ctx.textAlign = "center";
                ctx.fillStyle = rgb(pal.fg, 0.78 * n.revealAlpha);
                ctx.fillText(label, p.x, p.y + r + 20);
            }
            const sublabel = n.step ? null : this.columns.find(({ id }) => id === n.column)?.sublabel;
            if (n.lit && sublabel) {
                ctx.font = "400 11px ui-monospace, SFMono-Regular, Menlo, monospace";
                ctx.textAlign = "center";
                ctx.fillStyle = rgb(pal.fg, 0.48 * n.revealAlpha);
                const sublabelY = capsuleRect ? capsuleRect.y + capsuleRect.h + 14 : p.y + r + 37;
                ctx.fillText(sublabel, p.x, sublabelY);
            }
        });

        if (targetsDirty) this.onTargetsChange();
        this.raf = requestAnimationFrame(this.animationLoop);
    };

    private hitTest(mx: number, my: number): { stage: string | null; node: string | null } {
        let stage: string | null = null;
        if (my <= 38) {
            let nearest = 44;
            const columns = this.columns.filter(({ editable }) => editable);
            for (const column of columns) {
                const distance = Math.abs(mx - this.columnX(column.id, column.x) * this.cw);
                if (distance < nearest) {
                    nearest = distance;
                    stage = column.id;
                }
            }
        }
        // Lit model nodes (not Idea / Review) and their Split Label Capsules open the run inspector.
        let node: string | null = null;
        if (!stage) {
            let best = 18 * 18;
            for (const n of this.nodes) {
                if (!this.isInspectableNode(n)) continue;
                const rect = this.capsuleRects.get(n.id);
                if (rect && mx >= rect.x - 2 && mx <= rect.x + rect.w + 2 && my >= rect.y - 2 && my <= rect.y + rect.h + 2) {
                    node = n.id;
                    break;
                }
                const p = this.ptOf(n);
                const d = (p.x - mx) ** 2 + (p.y - my) ** 2;
                if (d < best) {
                    best = d;
                    node = n.id;
                }
            }
        }
        return { stage, node };
    }

    // Canvas Stage Header Click -> Pin or Edit Stage Models
    private readonly onMouseMove = (e: MouseEvent) => {
        const rect = this.canvas.getBoundingClientRect();
        const { stage: hit, node } = this.hitTest(e.clientX - rect.left, e.clientY - rect.top);
        if (hit !== this.hoveredStageKey || node !== this.hoveredNodeId) {
            this.hoveredStageKey = hit;
            this.hoveredNodeId = node;
            this.canvas.style.cursor = hit || node ? "pointer" : "default";
        }
    };

    private readonly onClick = (e: MouseEvent) => {
        const rect = this.canvas.getBoundingClientRect();
        const { stage, node } = this.hitTest(e.clientX - rect.left, e.clientY - rect.top);
        const stageHit = stage ?? this.hoveredStageKey;
        const nodeHit = node ?? this.hoveredNodeId;
        if (stageHit) this.onStageClick(stageHit);
        else if (nodeHit) this.onNodeClick(this.find(nodeHit)?.spec?.target ?? nodeHit);
    };
}

import { CanvasEffortView } from "./canvas-effort.tsx";
import { QuotaWorkspace } from "./quota-workspace.tsx";
import { Activity, Fragment, type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { CustomFlowAuthoring } from "#shared/custom-flows.ts";
import type { HistoryWindow } from "#shared/history.ts";
import type { ArbiterBridge, Action, StageKey, ViewState } from "#shared/contract.ts";
import { PROVIDER_LABELS, type Provider } from "#shared/models.ts";
import { AgentStreams } from "./agent-streams.tsx";
import { type CanvasNodeTarget, StageCanvas } from "./canvas.ts";
import type { CanvasFlow } from "./canvas-flow.ts";
import { MAIN_FLOW_STAGES as STAGES, returnColumns, runCanvasFlow } from "./main-flow-canvas.ts";
import { builtinColumn } from "#shared/main-flow.ts";
import { HistoryPanel } from "./history-panel.tsx";
import { LovedView } from "./loved-view.tsx";
import { RunInspector } from "./inspector.tsx";
import { activeNodeIds, type NodeTimerState, reconcileNodeTimers, waitingNodeIds } from "./active-nodes.ts";
import { formatDuration, heldElapsedMs } from "./run-duration.ts";
import { BackgroundBar, BackgroundModels } from "./background-bar.tsx";
import { activeBackgroundJobs } from "./background-runs.ts";
import { isWide, ModalBody } from "./modal.tsx";
import { CreateFlowDialog } from "./custom-flows/index.ts";
import { CaptureIdea, SavedIdeasCard } from "./saved-ideas.tsx";
import { architectFailed, ask as askArchitect, canSave, changeCount, type FlowEditorState, openFlowEditor, receiveReply, saved, saveFailed, saving } from "./custom-flows/flow-editor-state.ts";
import { FlowSuggestion } from "./custom-flows/FlowSuggestion.tsx";
import { FlowEditor } from "./custom-flows/FlowEditor.tsx";
import { backdropPeeks } from "./onboarding-keys.ts";
import {
    BRAND_CLASS,
    CLUSTER_CLASS,
    HEADER_CLASS,
    LIBRARY_ZONE_CLASS,
    LOVED_ACTIVE_CLASS,
    RAIL_CLASS,
    RAIL_STEP_CLASS,
    RUN_ACTIONS_CLASS,
    RUN_TIER_CLASS,
    RUN_TIER_EDIT_CLASS,
    STOP_CLASS,
    TOOL_ACTIVE_CLASS,
    TOOL_CLASS,
    TOP_TIER_CLASS,
    ZONE_CLASS,
    ZONE_LABEL_CLASS,
} from "./header-layout.ts";
import { buildHeaderRail, type RailAction, type RailMode, type RailStep, type RailStepState } from "./header-rail.ts";

import { addModel, cutCountFromPointer, effectiveContestants, pinModel, removeModel, stageCard, type StageCardModel, type StageCardPool, stepContestants } from "./stage-card.ts";

// The dev renderer can reload while the existing Electron window keeps its old preload.
const flowAuthoring: CustomFlowAuthoring = {
    propose: (request) => withFlowBridge(() => window.arbiter.flowPropose(request)),
    approve: (draft) => withFlowBridge(() => window.arbiter.flowApprove(draft)),
};

/** The error main threw, without Electron's "Error invoking remote method …" wrapper. */
function ipcMessage(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "");
}

async function withFlowBridge<T>(call: () => Promise<T>): Promise<T> {
    const restart = "Finish or pause any active run, then quit and reopen Arbitor to enable custom flows.";
    if (typeof window.arbiter?.flowPropose !== "function" || typeof window.arbiter?.flowApprove !== "function") {
        throw new Error(restart);
    }
    try {
        return await call();
    } catch (error) {
        if (error instanceof TypeError && error.message.includes("is not a function")) throw new Error(restart);
        if (error instanceof Error && error.message.includes("No handler registered for 'arbiter:custom-flow-")) {
            throw new Error(restart);
        }
        throw error;
    }
}

/** The flow the canvas draws for this view: the run's flow, or the one selected for the next idea. */
function canvasFlow(view: ViewState, lit = view.lit): CanvasFlow {
    const { stageConfigs, activeSpecModel } = view;
    const participants = view.models.filter(({ key }) => view.designModels.includes(`d_${key.toLowerCase()}`)).map(({ key }) => key);
    const configs = {
        ...stageConfigs,
        design: [...new Set([...stageConfigs.design, ...participants])],
        spec: activeSpecModel ? [...new Set([...stageConfigs.spec, activeSpecModel])] : stageConfigs.spec,
    };
    return runCanvasFlow({ ...view, stageConfigs: configs }, lit, view.flowGraph);
}

function syncCanvas(canvas: StageCanvas, view: ViewState, lit = view.lit): void {
    canvas.setFlow(canvasFlow(view, lit));
}

interface RunClockState {
    featureId: string | null;
    runStartedAt: number | null;
    endedAt: number | null;
    currentStepId: string | null;
    stepStartedAt: number | null;
    stepDurationsMs: Record<string, number>;
}

const EMPTY_RUN_CLOCK: RunClockState = {
    featureId: null,
    runStartedAt: null,
    endedAt: null,
    currentStepId: null,
    stepStartedAt: null,
    stepDurationsMs: {},
};

const STAGE_NODE_PREFIX: Partial<Record<StageKey, string>> = {
    design: "d_",
    spec: "s_",
    parallel: "p_",
    verify: "v_",
};

function resolveRailMode(view: ViewState, editing: boolean, interrupt: boolean): RailMode {
    if (editing) return "editing";
    if (view.featureId === null) return "idle";
    if (view.modal?.kind === "error") {
        const stopped = view.status === "stopped" || /^stopped\b|^automatic resume cancelled/i.test(view.modal.message);
        return stopped ? "stopped" : "failed";
    }
    if (view.modal?.kind === "review" && view.modal.passed) return "finished";
    if (view.modal?.kind === "result") return "finished";
    if (interrupt || view.flowGraph?.currentState === "waiting") return "waiting";
    if (view.flowGraph?.currentState === "paused") return "stopped";
    if (view.moving) return "running";
    if (view.modal) return "waiting";
    return view.status === "stopped" ? "stopped" : "idle";
}

function resolveWaitingInfo(
    view: ViewState,
    steps: ReadonlyArray<{ id: string; label: string }>,
    currentId: string | null,
    waitingIds: readonly string[],
): { waitingDetail?: string; waitingCount: number } {
    const pendingPrompts = (view.permission ? 1 : 0) + (view.specGap ? 1 : 0);
    const waitingCount = Math.max(pendingPrompts, waitingIds.length);
    const currentLabel = steps.find((step) => step.id === currentId)?.label;
    if (view.permission) {
        return {
            waitingDetail: `${currentLabel ? `${currentLabel}: ` : ""}${view.permission.title}`,
            waitingCount,
        };
    }
    if (view.specGap) {
        return {
            waitingDetail: view.specGap.source
                ? `${view.specGap.source} needs an answer`
                : currentLabel
                  ? `${currentLabel} needs an answer`
                  : "Needs an answer",
            waitingCount,
        };
    }
    switch (view.modal?.kind) {
        case "design":
            return { waitingDetail: "Choose a prototype", waitingCount };
        case "spec":
        case "behaviorAnswers":
            return { waitingDetail: `${currentLabel ?? "Behavior"} needs an answer`, waitingCount };
        case "result":
            return { waitingDetail: "Ready for your review", waitingCount };
        case "review":
            return { waitingDetail: "Review final implementation", waitingCount };
        case "verifyFailed":
            return { waitingDetail: "Choose where to send findings", waitingCount };
        case "tasteTest":
            return { waitingDetail: "Grade the Taste Test", waitingCount };
        default:
            return { waitingCount };
    }
}

function reconcileRunClock(
    prev: RunClockState,
    view: ViewState,
    mode: RailMode,
    currentId: string | null,
    nowMs: number,
): RunClockState {
    if (view.featureId === null) return EMPTY_RUN_CLOCK;
    const featureRuns = view.agentRuns.filter((run) => run.featureId === undefined || run.featureId === view.featureId);
    const runStarts = featureRuns.map((run) => run.startedAt).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const earliestAgentStart = runStarts.length > 0 ? Math.min(...runStarts) : null;

    const next: RunClockState = prev.featureId === view.featureId
        ? { ...prev, stepDurationsMs: { ...prev.stepDurationsMs } }
        : {
              featureId: view.featureId,
              runStartedAt: earliestAgentStart ?? nowMs,
              endedAt: null,
              currentStepId: currentId,
              stepStartedAt: earliestAgentStart ?? nowMs,
              stepDurationsMs: {},
          };

    if (earliestAgentStart !== null && (next.runStartedAt === null || earliestAgentStart < next.runStartedAt)) {
        next.runStartedAt = earliestAgentStart;
    }
    if (currentId !== next.currentStepId) {
        if (next.currentStepId !== null && next.stepStartedAt !== null) {
            next.stepDurationsMs[next.currentStepId] = Math.max(0, nowMs - next.stepStartedAt);
        }
        next.currentStepId = currentId;
        next.stepStartedAt = currentId ? nowMs : null;
    }
    if (mode === "finished" || mode === "stopped" || mode === "failed") {
        if (next.endedAt === null) {
            next.endedAt = nowMs;
            if (mode === "finished" && next.currentStepId !== null && next.stepStartedAt !== null) {
                next.stepDurationsMs[next.currentStepId] = Math.max(0, nowMs - next.stepStartedAt);
            }
        }
    } else {
        next.endedAt = null;
    }
    return next;
}

function currentStepElapsedMs(
    timers: ReadonlyMap<string, NodeTimerState>,
    currentId: string | null,
    stepStartedAt: number | null,
    nowMs: number,
): number {
    if (!currentId) return 0;
    const prefix = STAGE_NODE_PREFIX[currentId as StageKey];
    let earliestStart: number | null = null;
    const matchingHolds: NodeTimerState["holds"] = [];
    for (const [id, entry] of timers) {
        if (id === currentId || (prefix && id.startsWith(prefix))) {
            if (earliestStart === null || entry.startedAt < earliestStart) earliestStart = entry.startedAt;
            matchingHolds.push(...entry.holds);
        }
    }
    if (earliestStart !== null) {
        return heldElapsedMs(earliestStart, nowMs, matchingHolds);
    }
    return stepStartedAt !== null ? Math.max(0, nowMs - stepStartedAt) : 0;
}

function railStepClass(state: RailStepState): string {
    switch (state) {
        case "done":
            return `${RAIL_STEP_CLASS} border-emerald-400 text-[var(--foreground)]/85`;
        case "active":
            return `${RAIL_STEP_CLASS} border-sky-300 text-[var(--foreground)]`;
        case "waiting":
            return `${RAIL_STEP_CLASS} border-amber-400 text-[var(--foreground)]`;
        case "stopped":
            return `${RAIL_STEP_CLASS} border-amber-400/75 text-amber-200`;
        case "failed":
            return `${RAIL_STEP_CLASS} border-red-400/80 text-red-200`;
        case "draft":
            return `${RAIL_STEP_CLASS} border-dashed border-sky-300/60 text-sky-200`;
        case "pending":
            return `${RAIL_STEP_CLASS} border-[var(--border)] text-[var(--muted-foreground)] opacity-60`;
    }
}

function railPillClass(step: RailStep): string {
    const base = "duration-pill text-[10px]";
    if (step.state === "active") {
        return `${base} duration-pill-active${step.pulse ? " animate-pulse" : ""}`;
    }
    if (step.state === "waiting") {
        return `${base} duration-pill-waiting`;
    }
    return base;
}

function railHeadlineClass(mode: RailMode): string {
    switch (mode) {
        case "waiting":
            return "block text-[13.5px] font-semibold text-amber-200";
        case "editing":
            return "block text-[13.5px] font-semibold text-sky-200";
        case "failed":
            return "block text-[13.5px] font-semibold text-red-200";
        case "stopped":
            return "block text-[13.5px] font-semibold text-amber-200";
        default:
            return "block text-[13.5px] font-semibold text-[var(--foreground)]";
    }
}

export type SessionBridge = Pick<ArbiterBridge, "act" | "flowEditSource" | "flowSave" | "flowConverse" | "listRuns">;

export function App({ session = null }: { session?: { view: ViewState; bridge: SessionBridge } | null }) {
    const [liveView, setView] = useState<ViewState | null>(null);
    const view = session?.view ?? liveView;
    const bridge = session?.bridge ?? window.arbiter;
    const simulating = useRef(false);
    simulating.current = Boolean(session);
    // A pipeline stage key, or a custom flow stage's column id (custom-flow:<id>).
    const [editingStageKey, setEditingStageKey] = useState<string | null>(null);
    const [peeking, setPeeking] = useState(false);
    const [quotaOpen, setQuotaOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [historyFocus, setHistoryFocus] = useState<{ view?: "usage" | "runs" | "fit"; days?: HistoryWindow | undefined; runId?: string } | null>(null);
    const [lovedOpen, setLovedOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [capturing, setCapturing] = useState(false);
    const [creatingFlow, setCreatingFlow] = useState(false);
    const [ideaNote, setIdeaNote] = useState("");
    const [expandedPanel, setExpandedPanel] = useState<string>();
    const [inspecting, setInspecting] = useState<string | null>(null);
    /** Set when inspecting a background job of a feature the view has already left (after Pass). */
    const [inspectFeature, setInspectFeature] = useState<string | null>(null);
    const [modelsOpen, setModelsOpen] = useState(false);
    const [effortOpen, setEffortOpen] = useState(false);
    const [flowEditOpen, setFlowEditOpen] = useState(false);
    /** Kept while closed so reopening resumes the draft; `key` names the flow it was seeded from. */
    type Draft = { key: string; state: FlowEditorState } | null;
    const liveDraft = useState<Draft>(null);
    const localDraft = useState<Draft>(null);
    const [, setLocalDraft] = localDraft;
    const [flowDraft, setFlowDraft] = session ? localDraft : liveDraft;
    const modalCardRef = useRef<HTMLDivElement>(null);
    const providersRef = useRef<HTMLDetailsElement>(null);
    const [now, setNow] = useState(() => Date.now());
    const [nodeTargets, setNodeTargets] = useState<CanvasNodeTarget[]>([]);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const stageCanvas = useRef<StageCanvas | null>(null);
    const timersRef = useRef<Map<string, NodeTimerState>>(new Map());
    const runClockRef = useRef<RunClockState>(EMPTY_RUN_CLOCK);
    const clockSyncViewRef = useRef<ViewState | null>(null);
    const fetchedRunsRef = useRef<Set<string>>(new Set());
    const reconciledViewRef = useRef<ViewState | null>(null);
    const prevFeatureRef = useRef<string | null>(null);
    const latest = useRef<{ view: ViewState | null; editing: string | null; inspecting: string | null; nodeElapsed: Record<string, string> }>({
        view: null,
        editing: null,
        inspecting: null,
        nodeElapsed: {},
    });

    const toggleInspect = useCallback((nodeId: string) => {
        setEditingStageKey(null);
        setInspectFeature(null);
        setInspecting((cur) => (cur === nodeId ? null : nodeId));
    }, []);

    if (view !== reconciledViewRef.current) {
        reconciledViewRef.current = view;
        if (!view) {
            timersRef.current = new Map();
            fetchedRunsRef.current.clear();
            prevFeatureRef.current = null;
        } else {
            if (view.featureId !== prevFeatureRef.current) {
                timersRef.current = new Map();
                fetchedRunsRef.current.clear();
                prevFeatureRef.current = view.featureId;
            }
            timersRef.current = reconcileNodeTimers(timersRef.current, view, Date.now());
        }
    }

    const activeIds = view ? activeNodeIds(view) : [];
    const waitingIds = view ? waitingNodeIds(view) : [];
    const backgroundJobs = view ? activeBackgroundJobs(view.agentRuns, now) : [];
    const hasLiveNodes = activeIds.length > 0 || waitingIds.length > 0 || backgroundJobs.length > 0;
    const isRunRunning = view !== null && view.featureId !== null && view.modal?.kind !== "onboarding"
        && (view.moving || Boolean(view.permission || view.specGap) || view.flowGraph?.currentState === "running");
    const clockTicking = hasLiveNodes || isRunRunning;
    const nodeElapsed: Record<string, string> = {};
    for (const [id, entry] of timersRef.current) {
        nodeElapsed[id] = formatDuration(heldElapsedMs(entry.startedAt, now, entry.holds));
    }
    latest.current = { view, editing: editingStageKey, inspecting, nodeElapsed };

    const act = useCallback((action: Action) => {
        void bridge.act(action);
    }, [bridge]);

    // State from the orchestrator. Update `latest.current.view` synchronously so
    // `onFlow` events arriving in the same IPC tick never see stale `parallelNodes`.
    useEffect(() => {
        const applyState = (next: ViewState) => {
            if (!simulating.current) latest.current.view = next;
            setView(next);
        };
        void window.arbiter.getState().then(applyState);
        return window.arbiter.onState(applyState);
    }, []);

    // v16's canvas, driven by the orchestrator's flow events. Created once the
    // first state has arrived (before that nothing is rendered, so no canvas).
    const ready = view !== null;
    useEffect(() => {
        if (!ready) return;
        const canvas = canvasRef.current;
        const host = hostRef.current;
        if (!canvas || !host) return;
        const sc = new StageCanvas(
            canvas,
            host,
            () => {
                const v = latest.current.view;
                return {
                    editingStageKey: latest.current.editing,
                    selectedNodeId: latest.current.inspecting,
                    activeNodeIds: v ? activeNodeIds(v) : [],
                    waitingNodeIds: v ? waitingNodeIds(v) : [],
                    nodeElapsed: latest.current.nodeElapsed,
                    ...(v?.routeWeights ? { routeWeights: v.routeWeights } : {}),
                };
            },
            (key) => {
                const v = latest.current.view;
                // Every flow's stage headers open the same card.
                if (!v || !stageCard(v, key)) return;
                setInspecting(null);
                setEditingStageKey((current) => current === key ? null : key);
            },
            toggleInspect,
            () => setNodeTargets(stageCanvas.current?.interactiveTargets() ?? []),
        );
        stageCanvas.current = sc;
        const offFlow = window.arbiter.onFlow((event) => {
            if (simulating.current) return;
            const v = latest.current.view;
            if (event.kind === "light") {
                if (v) syncCanvas(sc, v);
                sc.sendLight(event.pairs, null, event.duration);
            } else if (event.kind === "return") {
                const { from, to } = returnColumns(event);
                sc.returnTo(from, to, () => {});
            } else if (event.kind === "sendBack") {
                sc.sendBack(event.from, event.to, event.rewindTo);
            } else {
                sc.reset();
                if (v) syncCanvas(sc, v, ["idea"]);
            }
        });
        if (latest.current.view) {
            syncCanvas(sc, latest.current.view);
            setNodeTargets(sc.interactiveTargets());
        }
        return () => {
            offFlow();
            sc.destroy();
        };
    }, [ready, toggleInspect]);

    const nodeElapsedKey = Object.entries(nodeElapsed).map(([id, value]) => `${id}:${value}`).join(",");
    const transitionKey = `${activeIds.join(",")}|${waitingIds.join(",")}`;

    useEffect(() => {
        if (!view) return;
        if (stageCanvas.current) syncCanvas(stageCanvas.current, view);
    }, [view]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: refresh overlay targets when view or elapsed label width changes
    useEffect(() => {
        if (!view) return;
        setNodeTargets(stageCanvas.current?.interactiveTargets() ?? []);
    }, [view, nodeElapsedKey]);

    useEffect(() => {
        if (!clockTicking) return;
        setNow(Date.now());
        const interval = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [clockTicking]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: snap displayed clock on active/waiting transitions without resetting the 1s interval
    useEffect(() => {
        if (clockTicking) setNow(Date.now());
    }, [transitionKey]);

    useEffect(() => {
        if (!view?.featureId) return;
        for (const [id, entry] of timersRef.current) {
            if (entry.hasAuthoritativeStart) continue;
            const fetchKey = `${view.featureId}:${id}:${entry.runSignature}`;
            if (fetchedRunsRef.current.has(fetchKey)) continue;
            fetchedRunsRef.current.add(fetchKey);
            void bridge.listRuns(id).then((runs) => {
                if (latest.current.view?.featureId !== view.featureId) return;
                const activeStarts = runs
                    .filter((run) => run.nodeId === id && run.active)
                    .map((run) => run.startedAt)
                    .filter((value) => Number.isFinite(value));
                if (activeStarts.length === 0) return;
                const earliest = Math.min(...activeStarts);
                const current = timersRef.current.get(id);
                if (current) {
                    current.startedAt = earliest;
                    current.hasAuthoritativeStart = true;
                    setNow(Date.now());
                }
            });
        }
    }, [view, bridge]);

    useEffect(() => {
        const onClick = (event: MouseEvent) => {
            const details = providersRef.current;
            if (!details?.open) return;
            if (event.target instanceof Node && details.contains(event.target)) return;
            details.open = false;
        };
        const onKeyDown = (event: KeyboardEvent) => {
            const details = providersRef.current;
            if (!details?.open) return;
            if (event.key === "Escape") {
                event.preventDefault();
                details.open = false;
            }
        };
        document.addEventListener("click", onClick);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("click", onClick);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, []);

    useEffect(() => {
        if (!inspecting || capturing || historyOpen || lovedOpen || creatingFlow || flowEditOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                setInspecting(null);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [inspecting, capturing, historyOpen, lovedOpen, creatingFlow, flowEditOpen]);

    // Reset transient controls on replay without remounting the canvas or discarding the live editor draft.
    const [revision, setRevision] = useState(0);
    const [previousSession, setPreviousSession] = useState(session);
    if (session !== previousSession) {
        setPreviousSession(session);
        setRevision(revision + 1);
        setLocalDraft(null);
        setFlowEditOpen(false);
        setEditingStageKey(null);
        setInspecting(null);
        setExpandedPanel(undefined);
        setModelsOpen(false);
        setLovedOpen(false);
        setHistoryOpen(false);
        setQuotaOpen(false);
        setCapturing(false);
        setCreatingFlow(false);
        setEffortOpen(false);
    }

    // A new modal always shows itself (v16 showCenteredModal resets peeking).
    const keyForModal = (view: ViewState | null) => view ? `${view.modal?.kind ?? "none"}:${view.permission?.id ?? ""}:${view.specGap?.id ?? ""}:${view.stage}:${view.iteration}` : "";
    const modalKey = keyForModal(view);

    // biome-ignore lint/correctness/useExhaustiveDependencies: reset peeking whenever a different modal appears
    useEffect(() => setPeeking(false), [modalKey]);
    // Opening a canvas scenario starts with the Intent card tucked away.
    useEffect(() => setPeeking(session?.view.stage === "idea"), [session]);
    // A new feature has no runs behind the old selection.
    const featureId = view?.featureId ?? null;
    // biome-ignore lint/correctness/useExhaustiveDependencies: clear the inspector when the feature changes
    useEffect(() => setInspecting(null), [featureId]);
    // A flow stage's card closes when its stage leaves the canvas (another flow, or an edited one).
    const flowStageIds = view?.flowGraph?.stages.map(({ id }) => id).join(",") ?? "";
    useEffect(() => {
        setEditingStageKey((key) => key?.startsWith("custom-flow:") && !flowStageIds.split(",").includes(key) ? null : key);
    }, [flowStageIds]);

    const interrupt = Boolean(view?.permission || view?.specGap);
    useEffect(() => {
        if (interrupt) {
            setHistoryOpen(false);
            setLovedOpen(false);
            setCapturing(false);
            setEffortOpen(false);
        }
    }, [interrupt]);
    if (!view) return null;
    const selectedFlow = view.flows?.find(({ id }) => id === view.selectedFlowId);
    const hasModal = Boolean(view.modal || interrupt);
    const effortVisible = effortOpen && !interrupt && view.modal?.kind !== "onboarding";
    const overlayHidden = !hasModal || peeking || effortVisible;
    const canExpand = !interrupt && (view.modal?.kind === "design" || view.modal?.kind === "spec" || view.modal?.kind === "review" || view.modal?.kind === "result");
    const expanded = canExpand && expandedPanel === modalKey;

    // Onboarding has no canvas peek: its card is the only way through.
    const onboarding = view.modal?.kind === "onboarding" && !interrupt;
    const togglePeek = () => {
        if (!backdropPeeks(view, interrupt)) return;
        setPeeking((p) => !p);
    };

    // Permission and spec-gap prompts take the screen back; the draft survives underneath.
    const flowEdit = flowEditOpen && !interrupt && !onboarding ? (flowDraft?.state ?? null) : null;
    const modalCovered = (flowEditOpen && !interrupt && !onboarding) || lovedOpen || quotaOpen || effortVisible;
    const isIntent = view.modal?.kind === "idea" && !interrupt;
    // The flow on the canvas, whose editor "Edit flow" opens.
    const canvasFlowOption = view.flows?.find(({ id }) => id === (view.featureId ? (view.flowId ?? "feature-ui") : (selectedFlow?.id ?? "feature-ui")));
    const editRequest = session ? <T,>(call: () => Promise<T>) => call() : withFlowBridge;
    const openFlowEdit = () => {
        setEffortOpen(false);
        // The flow on the canvas: the loaded run's, else the selected one.
        const key = view.featureId ? (view.flowId ?? "feature-ui") : (selectedFlow?.id ?? "feature-ui");
        // An unsaved draft of the same flow is kept across closing and reopening,
        // unless it is untouched and the Architect has since suggested a change.
        const stale = flowDraft?.key === key && canvasFlowOption?.suggested && !flowDraft.state.suggested && changeCount(flowDraft.state) === 0;
        if (flowDraft?.key !== key || stale) {
            setFlowDraft(null);
            void editRequest(() => bridge.flowEditSource(key)).then(
                (source) => setFlowDraft((draft) => (draft?.key === key ? draft : { key, state: openFlowEditor(source) })),
                (error: unknown) => setFlowDraft({ key, state: { ...openFlowEditor({ flowId: null, draft: null }), error: ipcMessage(error) } }),
            );
        }
        setInspecting(null);
        setEditingStageKey(null);
        setModelsOpen(false);
        setHistoryOpen(false);
        setLovedOpen(false);
        setFlowEditOpen(true);
    };
    const suggestion = canvasFlowOption?.suggested && !interrupt && !onboarding && !modalCovered && !historyOpen && !capturing && !inspecting && !editingStageKey
        ? <FlowSuggestion bridge={bridge} key={canvasFlowOption.id + revision} flowId={canvasFlowOption.id} pinned={Boolean(view.featureId)}
            editing={flowDraft?.key === canvasFlowOption.id && Boolean(flowDraft.state.pending || changeCount(flowDraft.state))}
            review={openFlowEdit}
            resolved={(accepted) => {
                setFlowDraft(current => current?.key === canvasFlowOption.id && !changeCount(current.state) && !current.state.pending ? null : current);
                const next = latest.current.view;
                if (accepted && next && !next.featureId && next.selectedFlowId === canvasFlowOption.id && !next.permission && !next.specGap) setPeeking(true);
            }} />
        : null;
    const updateFlowEdit = (transition: (state: FlowEditorState) => FlowEditorState) => {
        setFlowDraft((draft) => (draft ? { ...draft, state: transition(draft.state) } : draft));
    };
    const askFlowArchitect = () => {
        if (!flowDraft) return;
        const sent = askArchitect(flowDraft.state);
        if (!sent) return;
        const { key } = flowDraft;
        setFlowDraft({ key, state: sent.state });
        void editRequest(() => bridge.flowConverse(sent.turn)).then(
            (reply) => setFlowDraft((draft) => (draft?.key === key ? { key, state: receiveReply(draft.state, reply) } : draft)),
            (error: unknown) => setFlowDraft((draft) => (draft?.key === key ? { key, state: architectFailed(draft.state, ipcMessage(error)) } : draft)),
        );
    };
    const saveFlowEdit = () => {
        const draft = flowDraft?.state.draft;
        if (!flowDraft || !draft || !canSave(flowDraft.state)) return;
        const { key, state } = flowDraft;
        setFlowDraft({ key, state: saving(state) });
        void editRequest(() => bridge.flowSave(draft, state.flowId)).then(
            (version) => {
                // Saved: the canvas now shows the new version, so the editor steps aside.
                setFlowDraft({ key: version.flowId, state: saved({ ...state, draft: version.draft }, version.flowId) });
                setFlowEditOpen(false);
            },
            (error: unknown) => setFlowDraft((current) => (current?.key === key ? { key, state: saveFailed(current.state, ipcMessage(error)) } : current)),
        );
    };
    // The orchestrator opens saved ideas from the intent step only.
    const savedIdeasReachable = view.modal?.kind === "savedIdeas" || (view.modal?.kind === "idea" && !view.moving);
    const openSavedIdeas = () => {
        setEffortOpen(false);
        if (view.modal?.kind === "idea") {
            // Carry over whatever is typed in the intent box, so leaving for the list keeps it.
            const draft = modalCardRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.value ?? view.modal.prompt;
            act({ type: "savedIdeas.open", draft });
        }
        setPeeking(false);
        setFlowEditOpen(false);
        setLovedOpen(false);
        setHistoryOpen(false);
    };
    const toggleLoved = () => {
        setEffortOpen(false);
        setHistoryOpen(false);
        setModelsOpen(false);
        setFlowEditOpen(false);
        setEditingStageKey(null);
        setLovedOpen((open) => !open);
    };
    const openHistory = () => {
        setEffortOpen(false);
        setLovedOpen(false);
        setModelsOpen(false);
        setHistoryFocus(null);
        setHistoryOpen(true);
    };
    const openRunFromLoved = (runId: string) => {
        setLovedOpen(false);
        setModelsOpen(false);
        setHistoryFocus({ view: "runs", days: undefined, runId });
        setHistoryOpen(true);
    };
    const toggleEffort = () => {
        if (!effortVisible) {
            setQuotaOpen(false);
            setHistoryOpen(false);
            setLovedOpen(false);
            setModelsOpen(false);
            setFlowEditOpen(false);
            setEditingStageKey(null);
            setInspecting(null);
        }
        setEffortOpen(!effortVisible);
    };
    const applyEffort = () => {
        setEffortOpen(false);
        const current = latest.current.view;
        if (current?.modal?.kind !== "idea" || current.moving || current.permission || current.specGap) return;
        const composer = modalCardRef.current?.querySelector<HTMLTextAreaElement>("textarea");
        const prompt = composer?.value ?? current.modal.prompt;
        if (prompt.trim()) act({ type: "start", prompt });
        else {
            setPeeking(false);
            requestAnimationFrame(() => composer?.focus());
        }
    };
    // Only a flow with the code pipeline works on a branch.
    const buildsCode = view.flowGraph?.stages.some(({ kind }) => kind === "builtin") ?? true;
    const branch = view.modal?.kind === "review" ? view.modal.branch
        : view.featureId && buildsCode ? `arbiter/${view.featureId}/feature${view.iteration > 1 ? `-r${view.iteration}` : ""}`
        : null;

    const runInProgress = view.featureId !== null;
    // Every flow's rail is its stages, as the canvas draws them; while editing, the stages being drafted.
    const railFlowStages = flowEdit?.draft
        ? flowEdit.draft.stages.map(({ id, title, kind }) => ({ id: (kind === "builtin" ? builtinColumn(id) : undefined) ?? id, title }))
        : view.flowGraph?.stages;
    const railSteps = railFlowStages?.length
        ? railFlowStages.map(({ id, title }) => ({ id, label: title }))
        : STAGES.map(({ key, title }) => ({ id: key, label: title }));

    const underlyingMode = resolveRailMode(view, false, interrupt);
    const railMode = resolveRailMode(view, flowEdit !== null, interrupt);
    const currentStepId = runInProgress
        ? (view.flowGraph ? (view.flowGraph.currentId ?? null) : view.stage)
        : null;
    const completedStepIds = runInProgress
        ? (view.flowGraph ? [...view.flowGraph.completedIds, ...view.lit] : view.lit)
        : [];

    if (view !== clockSyncViewRef.current) {
        clockSyncViewRef.current = view;
        runClockRef.current = reconcileRunClock(runClockRef.current, view, underlyingMode, currentStepId, Date.now());
    }

    const stepDurationsMs: Record<string, number> = { ...runClockRef.current.stepDurationsMs };
    let totalElapsedMs = runClockRef.current.runStartedAt !== null
        ? Math.max(0, (runClockRef.current.endedAt ?? now) - runClockRef.current.runStartedAt)
        : 0;
    if (view.modal?.kind === "review") {
        for (const entry of view.modal.durations) {
            if (entry.label === "design") stepDurationsMs.design = entry.ms;
            else if (entry.label === "build") stepDurationsMs.parallel = entry.ms;
            else if (entry.label === "total") totalElapsedMs = entry.ms;
        }
    }
    const currentElapsedMs = currentStepElapsedMs(timersRef.current, currentStepId, runClockRef.current.stepStartedAt, now);
    const waitingInfo = resolveWaitingInfo(view, railSteps, currentStepId, waitingIds);
    const draftedChanges = flowEdit ? changeCount(flowEdit) : 0;

    const rail = buildHeaderRail({
        mode: railMode,
        steps: railSteps,
        currentId: currentStepId,
        completedIds: completedStepIds,
        stepDurationsMs,
        currentElapsedMs,
        totalElapsedMs,
        round: view.iteration,
        // A Taste Test runs the same stages; the rail says whose choices they are.
        activity: view.tasteTest && !view.status.startsWith("taste test") ? `taste test · ${view.status}` : view.status,
        ...waitingInfo,
        draftedChanges,
        hasBranch: Boolean(branch),
        canRetry: view.modal?.kind === "error" ? view.modal.canRetry : false,
    });

    const hasOverlay = historyOpen || lovedOpen || capturing || flowEditOpen || modelsOpen || effortVisible;
    const canPeek = hasModal && backdropPeeks(view, interrupt);
    const canViewFlow = canPeek || hasOverlay;

    const answerWaiting = () => {
        setPeeking(false);
        setHistoryOpen(false);
        setLovedOpen(false);
        setCapturing(false);
        setFlowEditOpen(false);
        setModelsOpen(false);
        setInspecting(null);
        requestAnimationFrame(() => {
            modalCardRef.current?.querySelector<HTMLElement>("button, input, textarea, select")?.focus();
        });
    };

    const viewFlow = () => {
        setEffortOpen(false);
        setHistoryOpen(false);
        setLovedOpen(false);
        setCapturing(false);
        setFlowEditOpen(false);
        setModelsOpen(false);
        if (canPeek && !effortVisible) togglePeek();
    };

    const visibleActions: RailAction[] =
        hasModal && !onboarding && railMode !== "editing" && !rail.actions.includes("viewFlow")
            ? ["viewFlow", ...rail.actions]
            : rail.actions;

    const renderCard = (state: ViewState, id: number) => state.modal?.kind === "savedIdeas" && !state.permission && !state.specGap
        ? <SavedIdeasCard modal={state.modal} act={act} query={searchQuery} setQuery={setSearchQuery} />
        : <ModalBody key={id + keyForModal(state)} modal={state.modal} permission={state.permission} specGap={state.specGap}
            workflowSteps={state.workflowSteps} selectedFlow={state.flows?.find(f => f.id === state.selectedFlowId)} flows={state.flows} act={act} />;

    const renderRailAction = (action: RailAction) => {
        switch (action) {
            case "answer":
                return (
                    <button key={action} type="button" onClick={answerWaiting} className="selected-fill rounded-full px-3 py-[5px] font-semibold">
                        Answer →
                    </button>
                );
            case "viewFlow":
                return (
                    <button
                        key={action}
                        type="button"
                        disabled={!canViewFlow}
                        title={canViewFlow ? undefined : "Already viewing the flow"}
                        onClick={viewFlow}
                        className={`${TOOL_CLASS} ${peeking && hasModal ? TOOL_ACTIVE_CLASS : ""} disabled:cursor-default disabled:opacity-40`}
                    >
                        {peeking && hasModal ? "Show modal" : view.flowGraph ? "View flow" : "Peek canvas"}
                    </button>
                );
            case "reset":
                return (
                    <button key={action} type="button" onClick={() => { setLovedOpen(false); act({ type: "reset" }); }} className={TOOL_CLASS}>
                        Reset
                    </button>
                );
            case "stop":
                return (
                    <button key={action} type="button" onClick={() => act({ type: "stop" })} className={STOP_CLASS}>
                        ■ Stop
                    </button>
                );
            case "retry":
                return (
                    <button key={action} type="button" onClick={() => act({ type: "retry" })} className={TOOL_CLASS}>
                        Retry
                    </button>
                );
            case "close":
                return (
                    <button key={action} type="button" onClick={() => setFlowEditOpen(false)} className={TOOL_CLASS}>
                        ✕ Close
                    </button>
                );
            case "branch":
                return branch ? (
                    <button
                        key={action}
                        type="button"
                        title={`Copy branch name: ${branch}`}
                        onClick={() => void navigator.clipboard.writeText(branch).catch(() => {})}
                        className={`${TOOL_CLASS} max-w-60`}
                    >
                        <span className="truncate">{branch}</span>
                    </button>
                ) : null;
            case "saveFlow":
                return (
                    <button key={action} type="button" onClick={saveFlowEdit} disabled={!flowEdit || !canSave(flowEdit)}
                        title={flowEdit?.flowId === null ? "Saves a new custom flow" : undefined}
                        className="selected-fill rounded-full px-3 py-[5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40">
                        {flowEdit?.pending === "save" ? "Saving…" : flowEdit?.flowId === null ? "Save as new flow" : "Save Flow"}
                    </button>
                );
        }
    };

    return (
        <div className="grid h-dvh grid-cols-1 grid-rows-[auto_minmax(0,1fr)]">
            {/* v9 Constellation Logo & Two-Tier Live Run Rail Header */}
            <header className={HEADER_CLASS}>
                <div className={TOP_TIER_CLASS}>
                    <div className={BRAND_CLASS}>
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-[var(--foreground)]" aria-hidden="true">
                            <circle cx="2.2" cy="8" r="1.7" fill="currentColor" />
                            <circle cx="6.2" cy="4.2" r="1.4" fill="currentColor" fillOpacity="0.72" />
                            <circle cx="6.2" cy="11.8" r="1.4" fill="currentColor" fillOpacity="0.42" />
                            <circle cx="10.4" cy="3.2" r="1.4" fill="currentColor" fillOpacity="0.72" />
                            <circle cx="10.4" cy="8" r="1.4" fill="currentColor" fillOpacity="0.88" />
                            <circle cx="10.4" cy="12.8" r="1.4" fill="currentColor" fillOpacity="0.42" />
                            <circle cx="14" cy="8" r="1.7" fill="currentColor" />
                        </svg>
                        <span className="font-semibold tracking-[0.14em] uppercase">Arbitor</span>
                    </div>

                    {!onboarding ? (
                        <div className={ZONE_CLASS}>
                            <div className={ZONE_LABEL_CLASS}>Environment</div>
                            <div className={CLUSTER_CLASS}>
                                <details ref={providersRef} className="relative">
                                    <summary className={`${TOOL_CLASS} list-none [&::-webkit-details-marker]:hidden`}>
                                        Providers
                                        <span className="inline-flex gap-[3px]" aria-hidden="true">
                                            {(Object.keys(PROVIDER_LABELS) as Provider[]).map((provider) => (
                                                <span key={provider} className={`size-[5px] rounded-full ${view.disabledProviders.includes(provider) ? "bg-[#888]/35" : "bg-emerald-400"}`} />
                                            ))}
                                        </span>
                                        {view.disabledProviders.length > 0 ? <span className="sr-only">({view.disabledProviders.length} off)</span> : null}
                                    </summary>
                                    <fieldset className="modal-card absolute left-0 top-full z-40 mt-2 w-52 rounded-xl px-3 pb-3">
                                        <legend className="px-1 text-[10px] uppercase tracking-[0.08em]">Enabled this session</legend>
                                        {Object.entries(PROVIDER_LABELS).map(([key, label]) => {
                                            const provider = key as Provider;
                                            return (
                                                <label key={provider} className="mt-2 flex cursor-pointer items-center justify-between gap-2 text-xs text-[var(--foreground)]">
                                                    {label}
                                                    <input
                                                        type="checkbox"
                                                        checked={!view.disabledProviders.includes(provider)}
                                                        onChange={(event) => act({ type: "setProviderEnabled", provider, enabled: event.currentTarget.checked })}
                                                    />
                                                </label>
                                            );
                                        })}
                                    </fieldset>
                                </details>
                                {!interrupt ? <button type="button" onClick={() => setModelsOpen((open) => !open)} className={TOOL_CLASS}>Models</button> : null}
                            </div>
                        </div>
                    ) : null}

                    {!onboarding && (selectedFlow || !interrupt) ? (
                        <div className={ZONE_CLASS}>
                            <div className={ZONE_LABEL_CLASS}>Flow</div>
                            <div className={CLUSTER_CLASS}>
                                {selectedFlow ? (
                                    <select
                                        aria-label={view.featureId ? "Next flow" : "Flow"}
                                        className="quiet-box max-w-44 rounded-md px-2 py-1 text-[var(--foreground)]"
                                        value={selectedFlow.id}
                                        onChange={(event) => act({ type: "selectFlow", flowId: event.currentTarget.value })}
                                    >
                                        {view.flows.map((flow) => <option key={flow.id} value={flow.id}>{flow.label}</option>)}
                                    </select>
                                ) : null}
                                {!interrupt ? (
                                    <>
                                        <button type="button" onClick={toggleEffort} aria-pressed={effortVisible}
                                            className={`${TOOL_CLASS} ${effortVisible ? TOOL_ACTIVE_CLASS : ""}`}>Canvas Effort</button>
                                        <button type="button" onClick={openFlowEdit} className={`${TOOL_CLASS} ${flowEdit ? TOOL_ACTIVE_CLASS : ""}`}
                                            title={canvasFlowOption?.suggested ? "The Flow Architect suggests a change from your last run" : undefined}>
                                            Edit flow{canvasFlowOption?.suggested ? <span className="ml-1.5 inline-block size-1.5 rounded-full bg-emerald-300 align-middle" aria-label="suggestion waiting" /> : null}
                                        </button>
                                        <button type="button" disabled={!!session} onClick={() => { setLovedOpen(false); setCreatingFlow(true); }} className={TOOL_CLASS}>＋ Create a flow</button>
                                    </>
                                ) : null}
                            </div>
                        </div>
                    ) : null}

                    {!onboarding && !interrupt ? (
                        <div className={LIBRARY_ZONE_CLASS} inert={!!session}>
                            <div className={ZONE_LABEL_CLASS}>Library</div>
                            <div className={CLUSTER_CLASS}>
                                <button type="button" aria-pressed={quotaOpen} onClick={() => { setEffortOpen(false); setQuotaOpen(open => !open); }} className={`${TOOL_CLASS} ${quotaOpen ? TOOL_ACTIVE_CLASS : ""}`}>Usage &amp; quota</button>
                                <button type="button" onClick={() => { setLovedOpen(false); setCapturing(true); }} className={TOOL_CLASS}>Save idea</button>
                                <button
                                    type="button"
                                    disabled={!savedIdeasReachable}
                                    title={savedIdeasReachable ? undefined : "Saved ideas open from the intent step"}
                                    onClick={openSavedIdeas}
                                    className={`${TOOL_CLASS} disabled:cursor-default disabled:opacity-40`}
                                >
                                    Saved Ideas
                                </button>
                                <button type="button" aria-pressed={lovedOpen} onClick={toggleLoved} className={`${TOOL_CLASS} ${lovedOpen ? LOVED_ACTIVE_CLASS : ""}`}>♥ Loved</button>
                                <button type="button" aria-pressed={historyOpen} onClick={openHistory} className={`${TOOL_CLASS} ${historyOpen ? TOOL_ACTIVE_CLASS : ""}`}>History</button>
                            </div>
                        </div>
                    ) : null}
                </div>

                <div className={`${RUN_TIER_CLASS}${flowEdit ? ` ${RUN_TIER_EDIT_CLASS}` : ""}`}>
                    {!onboarding ? (
                        <>
                            <div className="min-w-[165px] shrink-0">
                                <strong className={railHeadlineClass(railMode)}>{rail.headline}</strong>
                                <small className="block text-[11px] text-[var(--muted-foreground)]">
                                    {rail.detail}
                                    {flowEdit?.pending ? <span role="status"> · {flowEdit.pending === "save" ? "saving" : "Architect revising"}</span> : null}
                                    {historyOpen && !interrupt ? <span> · history studio</span> : null}
                                    {lovedOpen && !interrupt ? <span> · loved</span> : null}
                                </small>
                            </div>

                            <div className={RAIL_CLASS}>
                                {rail.steps.map((step) => (
                                    <div key={step.id} data-state={step.state} className={railStepClass(step.state)}>
                                        <span className="mb-1 block whitespace-nowrap">
                                            {step.state === "done" ? `✓ ${step.label}` : step.label}
                                        </span>
                                        {step.pill ? (
                                            <span className={railPillClass(step)}>
                                                {step.pill.map((part, index) => (
                                                    <span key={`${index}:${part}`}>{part}</span>
                                                ))}
                                            </span>
                                        ) : null}
                                    </div>
                                ))}
                            </div>

                            {visibleActions.length > 0 ? (
                                <div className={RUN_ACTIONS_CLASS}>
                                    {visibleActions.map((action) => renderRailAction(action))}
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <div className="min-w-[165px] shrink-0">
                            <strong className="block text-[13.5px] font-semibold text-[var(--foreground)]">Setup</strong>
                            <small className="block text-[11px] text-[var(--muted-foreground)]">{view.status}</small>
                        </div>
                    )}
                </div>
            </header>

            {/* Full-Viewport Neural Stage Canvas */}
            <div ref={hostRef} inert={effortVisible}
                className={`relative col-start-1 row-start-2 w-full ${effortVisible ? "invisible min-h-0" : "min-h-[480px]"}`}>
                {overlayHidden && suggestion && <div className="absolute bottom-5 left-1/2 z-10 max-h-[40%] w-[min(92%,38rem)] -translate-x-1/2 overflow-auto">{suggestion}</div>}
                {/* Filling the host absolutely: an in-flow canvas sized to its own 2:1 default, so on wide
                    windows the network ran taller than the screen and sat low (or high on narrow ones). */}
                <canvas ref={canvasRef} className="absolute inset-0 w-full h-full block"
                    aria-label={view.flowGraph ? `${view.flowGraph.title} flow. Idea, ${view.flowGraph.stages.map(({ title }) => title).join(", ")}` : undefined}
                />
                <div className="pointer-events-none absolute inset-0" aria-hidden={!overlayHidden} inert={flowEdit !== null || lovedOpen}>
                    {nodeTargets.map((target) => {
                        const isSelected = inspecting === target.id;
                        const stateText = target.waiting
                            ? `waiting ${target.elapsed ?? ""}`.trim()
                            : target.active
                              ? `running ${target.elapsed ?? ""}`.trim()
                              : "completed";
                        return (
                            <Fragment key={target.id}>
                                <button
                                    type="button"
                                    tabIndex={overlayHidden ? 0 : -1}
                                    aria-pressed={isSelected}
                                    aria-label={`${target.label} node (${stateText})`}
                                    onClick={() => toggleInspect(target.id)}
                                    onMouseEnter={() => stageCanvas.current?.setHoveredNode(target.id)}
                                    onMouseLeave={() => stageCanvas.current?.setHoveredNode(null)}
                                    style={{
                                        left: target.marker.x - 16,
                                        top: target.marker.y - 16,
                                        width: 32,
                                        height: 32,
                                    }}
                                    className="pointer-events-auto absolute rounded-full bg-transparent border-0 p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--foreground)]/75"
                                />
                                {target.capsule ? (
                                    <button
                                        type="button"
                                        tabIndex={overlayHidden ? 0 : -1}
                                        aria-pressed={isSelected}
                                        aria-label={`${target.label} · ${stateText}`}
                                        onClick={() => toggleInspect(target.id)}
                                        onMouseEnter={() => stageCanvas.current?.setHoveredNode(target.id)}
                                        onMouseLeave={() => stageCanvas.current?.setHoveredNode(null)}
                                        style={{
                                            left: target.capsule.x,
                                            top: target.capsule.y,
                                            width: target.capsule.w,
                                            height: target.capsule.h,
                                        }}
                                        className="pointer-events-auto absolute rounded-full bg-transparent border-0 p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--foreground)]/75"
                                    />
                                ) : null}
                            </Fragment>
                        );
                    })}
                </div>
                {inspecting && (view.featureId || inspectFeature) ? (
                    <RunInspector
                        listRuns={bridge.listRuns}
                        nodeId={inspecting}
                        {...(inspectFeature ? { featureId: inspectFeature } : {})}
                        liveRuns={view.agentRuns}
                        verify={view.verify}
                        now={now}
                        holds={timersRef.current.get(inspecting)?.holds}
                        close={() => setInspecting(null)}
                    />
                ) : null}
                {(() => {
                    const card = editingStageKey ? stageCard(view, editingStageKey) : null;
                    return card ? <StageDetailsCard key={editingStageKey} card={card} act={(action) => bridge.act(action)} close={() => setEditingStageKey(null)} /> : null;
                })()}
                {flowEditOpen && !interrupt && !onboarding ? (
                    flowEdit ? <FlowEditor state={flowEdit} update={updateFlowEdit} ask={askFlowArchitect}
                        dismissSuggestion={() => { if (flowEdit.flowId) act({ type: "customFlow.dismissSuggestion", flowId: flowEdit.flowId }); }} />
                        : <main className="dot-field absolute inset-0 z-[25] grid place-items-center bg-[var(--background)] text-sm text-[var(--muted-foreground)]" role="status">Loading flow…</main>
                ) : null}
                {!onboarding && <QuotaWorkspace open={quotaOpen} providers={[...new Set(view.models.map(model => model.provider))]} close={() => setQuotaOpen(false)} />}
                {lovedOpen && !interrupt && !onboarding ? (
                    <LovedView
                        query={searchQuery}
                        setQuery={setSearchQuery}
                        onOpenRun={openRunFromLoved}
                        onNewRun={() => { setPeeking(false); setLovedOpen(false); }}
                        close={() => setLovedOpen(false)}
                    />
                ) : null}
            </div>

            {effortVisible && <CanvasEffortView view={view} act={(action) => bridge.act(action)} close={applyEffort} />}

            {/* Keep the backdrop below the header so its controls stay reachable. */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the header provides the keyboard-accessible View flow action */}
            <div
                aria-hidden="true"
                inert={modalCovered}
                className={`fixed inset-0 z-20 modal-scrim ${overlayHidden ? "scrim-hidden" : ""}`}
                onClick={togglePeek}
            />
            <div
                inert={modalCovered}
                className={`pointer-events-none z-20 flex items-center justify-center p-4 sm:p-6 overflow-y-auto ${isIntent ? "relative col-start-1 row-start-2 min-h-0 pb-16 sm:pb-16" : "fixed inset-0"} ${overlayHidden ? "scrim-hidden" : ""}`}
            >
                <div ref={modalCardRef} data-expanded={expanded} className={`group modal-card rounded-2xl w-full ${expanded ? "max-w-none max-h-[94dvh]" : isIntent ? "max-w-3xl max-h-full" : `${isWide(view.modal, interrupt) ? "max-w-5xl" : "max-w-xl"} max-h-[88dvh]`} p-5 sm:p-6 overflow-y-auto ${overlayHidden ? "" : "pointer-events-auto"}`}>
                    {!overlayHidden && suggestion && (isIntent || view.modal?.kind === "savedIdeas" || view.modal?.kind === "result") && <div className="mb-4">{suggestion}</div>}
                    {canExpand && <div className="mb-3 flex justify-end">
                        <button type="button" aria-pressed={expanded} className="rounded-full quiet-box px-3 py-1 text-xs font-mono" onClick={() => setExpandedPanel(expanded ? undefined : modalKey)}>
                            {expanded ? "Restore panel size" : "Expand panel"}
                        </button>
                    </div>}
                    {session && renderCard(view, revision)}
                    <Activity mode={session ? "hidden" : "visible"}>
                        {liveView && renderCard(liveView, 0)}
                    </Activity>
                </div>
            </div>
            <AgentStreams runs={view.agentRuns} />
            {!onboarding && !lovedOpen && !effortVisible ? (
                <BackgroundBar
                    jobs={backgroundJobs}
                    open={(job) => {
                        setEditingStageKey(null);
                        setInspectFeature(job.featureId && job.featureId !== view.featureId ? job.featureId : null);
                        setInspecting(job.nodeId);
                    }}
                    openModels={() => setModelsOpen((open) => !open)}
                />
            ) : null}

            {modelsOpen && !onboarding ? <BackgroundModels view={view} act={act} close={() => setModelsOpen(false)} /> : null}
            {historyOpen && !interrupt && (
                <HistoryPanel
                    close={() => setHistoryOpen(false)}
                    query={searchQuery}
                    setQuery={setSearchQuery}
                    initialView={historyFocus?.view ?? "usage"}
                    initialDays={historyFocus ? historyFocus.days : 30}
                    focusRunId={historyFocus?.runId ?? null}
                />
            )}
            {creatingFlow && <CreateFlowDialog
                suspended={interrupt}
                authoring={flowAuthoring}
                close={() => setCreatingFlow(false)}
                onApproved={() => setCreatingFlow(false)}
            />}
            {capturing && !interrupt && <CaptureIdea flowLabel={selectedFlow?.label} prompt={ideaNote} setPrompt={setIdeaNote} close={() => setCapturing(false)} />}
        </div>
    );
}

/** The card a canvas stage header opens, for any stage of any flow: drawn from its `StageCardModel`. */
function StageDetailsCard({ card, act, close }: { card: StageCardModel; act: (a: Action) => Promise<unknown>; close: () => void }) {
    const { arena } = card;
    // The count under a dragged cut line, before it is saved.
    const [draft, setDraft] = useState<number | null>(null);
    const stopDrag = useRef<(() => void) | null>(null);
    useEffect(() => () => stopDrag.current?.(), []);

    const poolSize = card.pools[0]?.models.length ?? 0;
    const most = Math.min(poolSize, arena?.cap ?? poolSize);
    const count = draft ?? arena?.count ?? 0;
    const whole = draft === null && (arena?.whole ?? false);

    const step = (delta: number) => {
        if (arena) void act(arena.set(stepContestants(count, delta, most, arena.min)));
    };
    const changePool = (pool: StageCardPool, next: string[]) => {
        void act(pool.set(next));
        // A fixed count stays where the cut line is, and never exceeds the pool.
        if (arena && !arena.whole) void act(arena.set(effectiveContestants(count, false, next.length, arena.min)));
    };
    const pin = (pool: StageCardPool, model: string) => {
        void act(pool.set(pinModel(model)));
        if (arena) void act(arena.set(arena.min));
    };
    const drag = (event: PointerEvent<HTMLElement>) => {
        if (!arena || event.button !== 0) return;
        event.preventDefault();
        const lane = event.currentTarget.closest("[data-lane]");
        if (!lane) return;
        stopDrag.current?.();
        const start = count;
        let latest = start;
        const move = (moved: globalThis.PointerEvent) => {
            const middles = Array.from(lane.querySelectorAll("[data-row]"), (row) => {
                const box = row.getBoundingClientRect();
                return box.top + box.height / 2;
            });
            const next = Math.min(most, cutCountFromPointer(middles, moved.clientY, arena.min));
            if (next === latest) return;
            latest = next;
            setDraft(next);
        };
        const stop = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", release);
            window.removeEventListener("pointercancel", cancel);
            stopDrag.current = null;
        };
        const release = () => {
            stop();
            // A press that never crossed a row changes nothing.
            if (latest === start) setDraft(null);
            else void act(arena.set(latest)).finally(() => setDraft(null));
        };
        const cancel = () => {
            stop();
            setDraft(null);
        };
        stopDrag.current = stop;
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", release);
        window.addEventListener("pointercancel", cancel);
    };

    const stepper = "quiet-box size-7 rounded-lg disabled:opacity-40";
    const rowAction = "quiet-box rounded-md w-7 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-35";
    return (
        <section className="absolute top-11 left-1/2 -translate-x-1/2 w-full max-w-lg max-h-[60vh] overflow-y-auto rounded-2xl modal-card text-xs divide-y divide-current/15 z-20" aria-label="Stage details">
            <header className="px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold">{card.title}</h2>
                        <span className="quiet-box rounded-full px-2 font-mono text-[11px] text-[var(--muted-foreground)]">{card.kind}</span>
                    </div>
                    <button type="button" onClick={close} aria-label="Close stage details" className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">✕</button>
                </div>
                <p className="whitespace-pre-wrap">{card.description}</p>
                <div className="flex flex-wrap items-center gap-1.5 text-[var(--muted-foreground)]">
                    <span>Takes</span>
                    <b className="quiet-box rounded-md px-2 py-0.5 font-medium text-[var(--foreground)]">{card.takes}</b>
                    <span>→</span>
                    <span>hands on</span>
                    <b className="quiet-box rounded-md px-2 py-0.5 font-medium text-[var(--foreground)]">{card.handsOn}</b>
                </div>
            </header>

            {arena && (
                <div className="flex items-center gap-2.5 px-4 py-3">
                    <button type="button" aria-label="Fewer contestants" className={stepper} disabled={!whole && stepContestants(count, -1, most, arena.min) === count} onClick={() => step(-1)}>−</button>
                    <output className="min-w-8 text-center font-mono text-3xl font-semibold tabular-nums">{count}</output>
                    <button type="button" aria-label="More contestants" className={stepper} disabled={!whole && stepContestants(count, 1, most, arena.min) === count} onClick={() => step(1)}>+</button>
                    <div>
                        <div className="font-semibold">contestants</div>
                        <div className="text-[var(--muted-foreground)]">top {count} of {poolSize} in the pool</div>
                    </div>
                    <button
                        type="button"
                        aria-pressed={whole}
                        disabled={arena.cap !== undefined}
                        title={arena.cap === undefined ? undefined : `This arena runs a fixed ${arena.min}–${arena.cap} contestants`}
                        className={`ml-auto quiet-box rounded-full px-3 py-1 disabled:opacity-40 ${whole ? "selected-fill font-medium" : "text-[var(--muted-foreground)]"}`}
                        onClick={() => void act(arena.set(whole ? count : null))}
                    >
                        Whole pool
                    </button>
                </div>
            )}

            {card.pools.map((pool) => (
                <section key={pool.label} data-lane className="px-4 py-3">
                    <div className="mb-1 flex justify-between gap-3">
                        <h3 className="font-semibold">{pool.label}</h3>
                        <span className="text-[var(--muted-foreground)]">routing rank · win rate</span>
                    </div>
                    {pool.rows.map(({ model, provider, winRate }, index) => {
                        const without = removeModel(pool.models, model);
                        return (
                            <Fragment key={model}>
                                <div data-row className={`grid grid-cols-[1.25rem_minmax(0,1fr)_5.5rem_2.25rem_auto] items-center gap-2 rounded-lg px-1.5 py-1.5 hover:bg-current/5 ${arena && index >= count ? "opacity-55" : ""}`}>
                                    <span className="font-mono text-[11px] text-[var(--muted-foreground)]">{index + 1}</span>
                                    <span className="truncate">
                                        <b>{model}</b>
                                        <small className="ml-1.5 text-[var(--muted-foreground)]">{provider}</small>
                                    </span>
                                    <span className="h-1 rounded-full bg-current/15" aria-hidden="true">
                                        <span className="block h-1 rounded-full bg-[var(--foreground)]" style={{ width: `${winRate}%` }} />
                                    </span>
                                    <span className="text-right font-mono text-[11px] text-[var(--muted-foreground)]">{winRate}%</span>
                                    <span className="flex gap-1">
                                        <button type="button" title="Use only this model" aria-label={`Use only ${model}`} className={rowAction} disabled={pool.allows?.(pinModel(model)) === false} onClick={() => pin(pool, model)}>◎</button>
                                        <button type="button" title="Remove from pool" aria-label={`Remove ${model}`} className={rowAction} disabled={without === pool.models || pool.allows?.(without) === false} onClick={() => changePool(pool, without)}>✕</button>
                                    </span>
                                </div>
                                {arena && index === count - 1 && (
                                    <button
                                        type="button"
                                        aria-label={`Cut line: top ${count} compete. Drag, or use the up and down arrows.`}
                                        className="flex w-full touch-none select-none cursor-ns-resize items-center gap-2 py-1 font-mono text-[11px] text-sky-500 before:h-px before:flex-1 before:bg-current after:h-px after:flex-1 after:bg-current"
                                        onPointerDown={drag}
                                        onKeyDown={(event) => {
                                            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                                            event.preventDefault();
                                            step(event.key === "ArrowUp" ? -1 : 1);
                                        }}
                                    >
                                        <span className="rounded-full border border-current/40 px-2.5">⇅ compete above · bench below</span>
                                    </button>
                                )}
                            </Fragment>
                        );
                    })}
                    {pool.add.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-dashed border-current/20 pt-2 text-[var(--muted-foreground)]">
                            <span>Add</span>
                            {pool.add.map(({ model, winRate }) => (
                                <button key={model} type="button" className="rounded-full border border-dashed border-current/40 px-2.5 py-0.5 hover:text-[var(--foreground)]" onClick={() => changePool(pool, addModel(pool.models, model))}>
                                    + {model} · {winRate}%
                                </button>
                            ))}
                        </div>
                    )}
                </section>
            ))}

            {card.pools.length === 0 && <p className="px-4 py-6 text-center text-[var(--muted-foreground)]">No models here. This stage is yours.</p>}
            {card.footer && <p className="px-4 py-2.5 text-[var(--muted-foreground)]">{card.footer}</p>}
        </section>
    );
}



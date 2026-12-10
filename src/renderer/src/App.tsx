import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { customFlowNodeId, type FlowOption } from "#shared/flows.ts";
import type { CustomFlowAuthoring } from "#shared/custom-flows.ts";
import type { HistoryWindow } from "#shared/history.ts";
import type { Action, StageKey, ViewState } from "#shared/contract.ts";
import { customFlowModels, PROVIDER_LABELS, type Provider } from "#shared/models.ts";
import { AgentStreams } from "./agent-streams.tsx";
import { type CanvasNodeTarget, STAGES, StageCanvas } from "./canvas.ts";
import { HistoryPanel } from "./history-panel.tsx";
import { LovedView } from "./loved-view.tsx";
import { RunInspector } from "./inspector.tsx";
import { activeNodeIds, type NodeTimerState, reconcileNodeTimers, waitingNodeIds } from "./active-nodes.ts";
import { formatDuration, heldElapsedMs } from "./run-duration.ts";
import { verifyLabel } from "./verify-view.ts";
import { BackgroundBar, BackgroundModels } from "./background-bar.tsx";
import { activeBackgroundJobs } from "./background-runs.ts";
import { isWide, ModalBody } from "./modal.tsx";
import { CreateFlowDialog } from "./custom-flows/index.ts";
import { CaptureIdea, SavedIdeasCard } from "./saved-ideas.tsx";
import { createFlowEditState, type FlowEditState, saveFlow, seedColumns, setMode } from "./flow-edit-state.ts";
import { FlowEditWorkspace } from "./flow-edit-workspace.tsx";
import { backdropPeeks } from "./onboarding-keys.ts";
import { BRAND_CLASS, CLUSTER_CLASS, CONTROLS_CLASS, HEADER_CLASS, LOVED_ACTIVE_CLASS, RULE_CLASS, STATUS_CLASS, STOP_CLASS, TOOL_ACTIVE_CLASS, TOOL_CLASS } from "./header-layout.ts";

import { STAGE_DESCRIPTIONS, ModelGroups } from "./stage-details.tsx";

// The dev renderer can reload while the existing Electron window keeps its old preload.
const flowAuthoring: CustomFlowAuthoring = {
    propose: (request) => withFlowBridge(() => window.arbiter.customFlowPropose(request)),
    approve: (draft) => withFlowBridge(() => window.arbiter.customFlowApprove(draft)),
};

async function withFlowBridge<T>(call: () => Promise<T>): Promise<T> {
    const restart = "Finish or pause any active run, then quit and reopen Arbiter to enable custom flows.";
    if (typeof window.arbiter?.customFlowPropose !== "function" || typeof window.arbiter?.customFlowApprove !== "function") {
        throw new Error(restart);
    }
    try {
        return await call();
    } catch (error) {
        if (error instanceof Error && error.message.includes("No handler registered for 'arbiter:custom-flow-")) {
            throw new Error(restart);
        }
        throw error;
    }
}

function syncCanvas(canvas: StageCanvas, view: ViewState, lit = view.lit): void {
    const { stageConfigs, activeSpecModel } = view;
    const participants = view.models.filter(({ key }) => view.designModels.includes(`d_${key.toLowerCase()}`)).map(({ key }) => key);
    const configs = {
        ...stageConfigs,
        design: [...new Set([...stageConfigs.design, ...participants])],
        spec: activeSpecModel ? [...new Set([...stageConfigs.spec, activeSpecModel])] : stageConfigs.spec,
    };
    canvas.buildGraph(configs, view.parallelNodes, lit, view.workflowSteps, view.workerCandidates, view.flowGraph, view.designWinnerNodeId);
}

export function App() {
    const [view, setView] = useState<ViewState | null>(null);
    const [editingStageKey, setEditingStageKey] = useState<StageKey | null>(null);
    const [peeking, setPeeking] = useState(false);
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
    const [flowModelEditor, setFlowModelEditor] = useState<{ flowId: string; stageId?: string } | null>(null);
    const [modelsOpen, setModelsOpen] = useState(false);
    const [flowEditOpen, setFlowEditOpen] = useState(false);
    /** Kept while closed so reopening resumes the draft; `key` names the flow it was seeded from. */
    const [flowDraft, setFlowDraft] = useState<{ key: string; state: FlowEditState } | null>(null);
    const modalCardRef = useRef<HTMLDivElement>(null);
    const [now, setNow] = useState(() => Date.now());
    const [nodeTargets, setNodeTargets] = useState<CanvasNodeTarget[]>([]);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const stageCanvas = useRef<StageCanvas | null>(null);
    const timersRef = useRef<Map<string, NodeTimerState>>(new Map());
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
    const nodeElapsed: Record<string, string> = {};
    for (const [id, entry] of timersRef.current) {
        nodeElapsed[id] = formatDuration(heldElapsedMs(entry.startedAt, now, entry.holds));
    }
    latest.current = { view, editing: editingStageKey, inspecting, nodeElapsed };

    const act = useCallback((action: Action) => {
        void window.arbiter.act(action);
    }, []);

    // State from the orchestrator. Update `latest.current.view` synchronously so
    // `onFlow` events arriving in the same IPC tick never see stale `parallelNodes`.
    useEffect(() => {
        const applyState = (next: ViewState) => {
            latest.current.view = next;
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
                    stage: v?.stage ?? "idea",
                    editingStageKey: latest.current.editing,
                    designModels: v?.designModels ?? [],
                    selectedNodeId: latest.current.inspecting,
                    activeNodeIds: v ? activeNodeIds(v) : [],
                    waitingNodeIds: v ? waitingNodeIds(v) : [],
                    nodeElapsed: latest.current.nodeElapsed,
                    verifyLabel: verifyLabel(v?.verify),
                    ...(v?.routeWeights ? { routeWeights: v.routeWeights } : {}),
                };
            },
            (key) => {
                const v = latest.current.view;
                if (key.startsWith("custom-flow:")) {
                    setInspecting(null);
                    const flowId = v?.flowId ?? v?.selectedFlowId;
                    if (flowId) setFlowModelEditor({ flowId, stageId: key.slice("custom-flow:".length) });
                    return;
                }
                const stage = STAGES.find((item) => item.key === key)?.key;
                if (stage) setEditingStageKey((current) => current === stage ? null : stage);
            },
            toggleInspect,
            () => setNodeTargets(stageCanvas.current?.interactiveTargets() ?? []),
        );
        stageCanvas.current = sc;
        const offFlow = window.arbiter.onFlow((event) => {
            const v = latest.current.view;
            if (event.kind === "light") {
                if (v) syncCanvas(sc, v);
                sc.sendLight(event.pairs, null, event.duration);
            } else if (event.kind === "return") {
                sc.returnToDesign(v?.designModels ?? [], () => {});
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
        if (!hasLiveNodes) return;
        setNow(Date.now());
        const interval = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [hasLiveNodes]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: snap displayed clock on active/waiting transitions without resetting the 1s interval
    useEffect(() => {
        if (hasLiveNodes) setNow(Date.now());
    }, [transitionKey]);

    useEffect(() => {
        if (!view?.featureId) return;
        for (const [id, entry] of timersRef.current) {
            if (entry.hasAuthoritativeStart) continue;
            const fetchKey = `${view.featureId}:${id}:${entry.runSignature}`;
            if (fetchedRunsRef.current.has(fetchKey)) continue;
            fetchedRunsRef.current.add(fetchKey);
            void window.arbiter.listRuns(id).then((runs) => {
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
    }, [view]);

    useEffect(() => {
        if (!inspecting || capturing || historyOpen || lovedOpen || creatingFlow || flowEditOpen || flowModelEditor) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                setInspecting(null);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [inspecting, capturing, historyOpen, lovedOpen, creatingFlow, flowEditOpen, flowModelEditor]);

    // A new modal always shows itself (v16 showCenteredModal resets peeking).
    const modalKey = view ? `${view.modal?.kind ?? "none"}:${view.permission?.id ?? ""}:${view.specGap?.id ?? ""}:${view.stage}:${view.iteration}` : "";
    // biome-ignore lint/correctness/useExhaustiveDependencies: reset peeking whenever a different modal appears
    useEffect(() => setPeeking(false), [modalKey]);
    // A new feature has no runs behind the old selection.
    const featureId = view?.featureId ?? null;
    // biome-ignore lint/correctness/useExhaustiveDependencies: clear the inspector when the feature changes
    useEffect(() => setInspecting(null), [featureId]);

    const interrupt = Boolean(view?.permission || view?.specGap);
    useEffect(() => {
        if (interrupt) {
            setHistoryOpen(false);
            setLovedOpen(false);
            setCapturing(false);
            setFlowModelEditor(null);
        }
    }, [interrupt]);
    if (!view) return null;
    const selectedFlow = view.flows?.find(({ id }) => id === view.selectedFlowId);
    const activeCustomFlow = view.flows?.find(({ id }) => id === view.flowId && id.startsWith("custom:"));
    const configurableFlow = activeCustomFlow ?? (selectedFlow?.id.startsWith("custom:") ? selectedFlow : undefined);
    const editingFlow = view.flows?.find(({ id }) => id === flowModelEditor?.flowId);
    const hasModal = Boolean(view.modal || interrupt);
    const overlayHidden = !hasModal || peeking;
    const canExpand = !interrupt && (view.modal?.kind === "design" || view.modal?.kind === "spec" || view.modal?.kind === "review" || view.modal?.kind === "planReview" || view.modal?.kind === "customFlowReview");
    const expanded = canExpand && expandedPanel === modalKey;

    // Onboarding has no canvas peek: its card is the only way through.
    const onboarding = view.modal?.kind === "onboarding" && !interrupt;
    const togglePeek = () => {
        if (!backdropPeeks(view, interrupt)) return;
        setPeeking((p) => !p);
    };

    // Permission and spec-gap prompts take the screen back; the draft survives underneath.
    const flowEdit = flowEditOpen && !interrupt && !onboarding ? (flowDraft?.state ?? null) : null;
    const openFlowEdit = () => {
        const stages = view.flowGraph?.stages ?? selectedFlow?.stages;
        const key = `${view.flowGraph?.key ?? selectedFlow?.id ?? ""}:${stages?.map(({ id }) => id).join(",") ?? ""}`;
        setFlowDraft((draft) => (draft?.key === key ? draft : { key, state: createFlowEditState(seedColumns(stages)) }));
        setInspecting(null);
        setEditingStageKey(null);
        setModelsOpen(false);
        setHistoryOpen(false);
        setLovedOpen(false);
        setFlowEditOpen(true);
    };
    const updateFlowEdit = (transition: (state: FlowEditState) => FlowEditState) => {
        setFlowDraft((draft) => (draft ? { ...draft, state: transition(draft.state) } : draft));
    };
    // The orchestrator opens saved ideas from the intent step only.
    const savedIdeasReachable = view.modal?.kind === "savedIdeas" || (view.modal?.kind === "idea" && !view.moving);
    const openSavedIdeas = () => {
        if (view.modal?.kind === "idea") {
            // Carry over whatever is typed in the intent box, so leaving for the list keeps it.
            const draft = modalCardRef.current?.querySelector<HTMLInputElement>('input[type="text"]')?.value ?? view.modal.prompt;
            act({ type: "savedIdeas.open", draft });
        }
        setPeeking(false);
        setFlowEditOpen(false);
        setLovedOpen(false);
        setHistoryOpen(false);
    };
    const toggleLoved = () => {
        setHistoryOpen(false);
        setModelsOpen(false);
        setFlowEditOpen(false);
        setEditingStageKey(null);
        setLovedOpen((open) => !open);
    };
    const openHistory = () => {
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
    const branch = view.modal?.kind === "review" ? view.modal.branch
        : view.featureId && !view.flowId ? `arbiter/${view.featureId}/feature${view.iteration > 1 ? `-r${view.iteration}` : ""}`
        : null;
    const modeClass = (mode: FlowEditState["mode"]) =>
        `${TOOL_CLASS} border ${flowEdit?.mode === mode ? "border-sky-300/45 bg-sky-300/14 text-sky-100" : "border-transparent"}`;

    return (
        <>
            {/* v9 Constellation Logo & Monospace Header */}
            <header className={HEADER_CLASS}>
                <div className={BRAND_CLASS}>
                    {flowEdit ? (
                        <span className="grid size-4 place-items-center rounded border-[1.5px] border-[var(--foreground)] text-[9px] font-bold" aria-hidden="true">A</span>
                    ) : <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-[var(--foreground)]" aria-hidden="true">
                        <circle cx="2.2" cy="8" r="1.7" fill="currentColor" />
                        <circle cx="6.2" cy="4.2" r="1.4" fill="currentColor" fillOpacity="0.72" />
                        <circle cx="6.2" cy="11.8" r="1.4" fill="currentColor" fillOpacity="0.42" />
                        <circle cx="10.4" cy="3.2" r="1.4" fill="currentColor" fillOpacity="0.72" />
                        <circle cx="10.4" cy="8" r="1.4" fill="currentColor" fillOpacity="0.88" />
                        <circle cx="10.4" cy="12.8" r="1.4" fill="currentColor" fillOpacity="0.42" />
                        <circle cx="14" cy="8" r="1.7" fill="currentColor" />
                    </svg>}
                    <span className="font-semibold tracking-[0.14em] uppercase">Arbiter</span>
                </div>
                <div className={STATUS_CLASS}>
                    <strong className="font-medium text-[var(--foreground)]">{view.status}</strong>
                    {view.iteration > 1 ? <span>· round {view.iteration}</span> : null}
                    {flowEdit ? <span role="status">· {flowEdit.mode === "diff" && flowEdit.status === "Suggest Flow Edit" ? "Compare Diff" : flowEdit.status}</span> : null}
                    {historyOpen && !interrupt ? <span>· history studio</span> : null}
                    {lovedOpen && !interrupt ? <span>· loved</span> : null}
                </div>

                <div className={CONTROLS_CLASS}>
                    {flowEdit ? (
                        <>
                            <button type="button" onClick={() => setFlowEditOpen(false)} className={TOOL_CLASS}>✕ Close</button>
                            <span className={RULE_CLASS} aria-hidden="true" />
                            <div className={CLUSTER_CLASS}>
                                <button type="button" aria-pressed={flowEdit.mode === "suggest"} onClick={() => updateFlowEdit((s) => setMode(s, "suggest"))} className={modeClass("suggest")}>Suggest Flow Edit</button>
                                <button type="button" aria-pressed={flowEdit.mode === "diff"} onClick={() => updateFlowEdit((s) => setMode(s, "diff"))} className={modeClass("diff")}>Compare Diff</button>
                            </div>
                            <span className={RULE_CLASS} aria-hidden="true" />
                            <div className={CLUSTER_CLASS}>
                                <button type="button" disabled={!branch} title={branch ? `Copy branch name: ${branch}` : "No feature branch yet"}
                                    onClick={() => { if (branch) void navigator.clipboard.writeText(branch).catch(() => {}); }}
                                    className={`${TOOL_CLASS} max-w-60 disabled:cursor-default disabled:opacity-40`}>
                                    <span className="truncate">{branch ?? "no branch"}</span>
                                </button>
                            </div>
                            <span className={RULE_CLASS} aria-hidden="true" />
                            <div className={CLUSTER_CLASS}>
                                <button type="button" disabled={!savedIdeasReachable} title={savedIdeasReachable ? undefined : "Saved ideas open from the intent step"}
                                    onClick={openSavedIdeas} className={`${TOOL_CLASS} disabled:cursor-default disabled:opacity-40`}>Saved Ideas</button>
                            </div>
                            <span className={RULE_CLASS} aria-hidden="true" />
                            <div className={CLUSTER_CLASS}>
                                {view.featureId && view.moving ? (
                                    <button type="button" onClick={() => act({ type: "stop" })} className={STOP_CLASS}>■ Stop</button>
                                ) : null}
                                <button type="button" onClick={() => updateFlowEdit(saveFlow)} className="selected-fill rounded-full px-3 py-[5px] font-semibold">Save Flow</button>
                            </div>
                        </>
                    ) : (
                    <>
                    {!onboarding ? (
                        <div className={CLUSTER_CLASS}>
                            <details className="relative">
                                <summary className={`${TOOL_CLASS} list-none [&::-webkit-details-marker]:hidden`}>
                                    Providers
                                    <span className="inline-flex gap-[3px]" aria-hidden="true">
                                        {(Object.keys(PROVIDER_LABELS) as Provider[]).map((provider) => (
                                            <span key={provider} className={`size-[5px] rounded-full ${view.disabledProviders.includes(provider) ? "bg-[#888]/35" : "bg-emerald-400"}`} />
                                        ))}
                                    </span>
                                    {view.disabledProviders.length > 0 ? <span className="sr-only">({view.disabledProviders.length} off)</span> : null}
                                </summary>
                                <fieldset className="modal-card absolute right-0 mt-2 w-52 rounded-xl px-3 pb-3">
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
                    ) : null}
                    {!onboarding && selectedFlow && (
                        <label className={`${CLUSTER_CLASS} font-mono text-[var(--muted-foreground)]`}>
                            <span>{view.featureId ? "Next flow" : "Flow"}</span>
                            <select className="quiet-box max-w-44 rounded-md px-2 py-1 text-[var(--foreground)]" value={selectedFlow.id}
                                onChange={(event) => act({ type: "selectFlow", flowId: event.currentTarget.value })}>
                                {view.flows.map((flow) => <option key={flow.id} value={flow.id}>{flow.label}</option>)}
                            </select>
                        </label>
                    )}
                    {!onboarding && !interrupt ? (
                        <>
                            <span className={RULE_CLASS} aria-hidden="true" />
                            <div className={CLUSTER_CLASS}>
                                {configurableFlow && <button type="button" onClick={() => setFlowModelEditor({ flowId: configurableFlow.id })} className={TOOL_CLASS}>Flow models</button>}
                                <button type="button" onClick={() => { setLovedOpen(false); setCreatingFlow(true); }} className={TOOL_CLASS}>Create a flow</button>
                                <button type="button" onClick={openFlowEdit} className={TOOL_CLASS}>Edit flow</button>
                                <button type="button" onClick={() => { setLovedOpen(false); setCapturing(true); }} className={TOOL_CLASS}>Save idea</button>
                                <button type="button" aria-pressed={lovedOpen} onClick={toggleLoved} className={`${TOOL_CLASS} ${lovedOpen ? LOVED_ACTIVE_CLASS : ""}`}>♥ Loved</button>
                                <button type="button" aria-pressed={historyOpen} onClick={openHistory} className={`${TOOL_CLASS} ${historyOpen ? TOOL_ACTIVE_CLASS : ""}`}>History</button>
                            </div>
                        </>
                    ) : null}
                    {(hasModal && !onboarding) || view.featureId ? (
                        <>
                            {!onboarding ? <span className={RULE_CLASS} aria-hidden="true" /> : null}
                            <div className={CLUSTER_CLASS}>
                                {hasModal && !onboarding ? (
                                    <button type="button" onClick={togglePeek} className={TOOL_CLASS}>
                                        {peeking ? "Show modal" : view.flowGraph ? "View flow" : "Peek canvas"}
                                    </button>
                                ) : null}
                                {view.featureId && view.moving ? (
                                    <button type="button" onClick={() => act({ type: "stop" })} className={STOP_CLASS}>■ Stop</button>
                                ) : null}
                                {view.featureId ? (
                                    <button type="button" onClick={() => { setLovedOpen(false); act({ type: "reset" }); }} className={TOOL_CLASS}>Reset</button>
                                ) : null}
                            </div>
                        </>
                    ) : null}
                    </>
                    )}
                </div>
            </header>

            {/* Full-Viewport Neural Stage Canvas */}
            <div ref={hostRef} className="relative flex-1 w-full min-h-[480px]">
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
                        nodeId={inspecting}
                        {...(inspectFeature ? { featureId: inspectFeature } : {})}
                        liveRuns={view.agentRuns}
                        verify={view.verify}
                        now={now}
                        holds={timersRef.current.get(inspecting)?.holds}
                        close={() => setInspecting(null)}
                    />
                ) : null}
                {editingStageKey && !view.flowGraph ? <StageEditor stage={editingStageKey} view={view} act={act} close={() => setEditingStageKey(null)} /> : null}
                {flowEdit ? <FlowEditWorkspace state={flowEdit} update={updateFlowEdit} /> : null}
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

            {/* Gently Darkened Full-Screen Centered Modal Overlay */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: v16 backdrop click peeks at the canvas */}
            <div
                inert={flowEdit !== null || lovedOpen}
                className={`fixed inset-0 z-20 modal-scrim flex items-center justify-center p-4 sm:p-6 overflow-y-auto ${overlayHidden ? "scrim-hidden" : ""}`}
                onClick={(e) => {
                    if (e.target === e.currentTarget) togglePeek();
                }}
            >
                <div ref={modalCardRef} data-expanded={expanded} className={`group modal-card rounded-2xl w-full ${expanded ? "max-w-none max-h-[94dvh]" : `${isWide(view.modal, interrupt) ? "max-w-5xl" : "max-w-xl"} max-h-[88dvh]`} p-5 sm:p-6 overflow-y-auto`}>
                    {canExpand && <div className="mb-3 flex justify-end">
                        <button type="button" aria-pressed={expanded} className="rounded-full quiet-box px-3 py-1 text-xs font-mono" onClick={() => setExpandedPanel(expanded ? undefined : modalKey)}>
                            {expanded ? "Restore panel size" : "Expand panel"}
                        </button>
                    </div>}
                    {view.modal?.kind === "savedIdeas" && !interrupt
                        ? <SavedIdeasCard modal={view.modal} act={act} query={searchQuery} setQuery={setSearchQuery} />
                        : <ModalBody key={modalKey} modal={view.modal} permission={view.permission} specGap={view.specGap} workflowSteps={view.workflowSteps} selectedFlow={selectedFlow} act={act} />}
                </div>
            </div>

            <AgentStreams runs={view.agentRuns} />
            {!onboarding && !lovedOpen ? (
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
            {flowModelEditor && editingFlow && !interrupt && <CustomFlowModels
                flow={editingFlow} initialStageId={flowModelEditor.stageId} view={view} act={act} close={() => setFlowModelEditor(null)}
            />}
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
        </>
    );
}

function StageEditor({ stage, view, act, close }: { stage: StageKey; view: ViewState; act: (a: Action) => void; close: () => void }) {
    const configurable = stage === "design" || stage === "spec" || stage === "verify";
    const models = configurable ? view.stageConfigs[stage] : [];
    const set = (next: string[]) => {
        if (configurable) act({ type: "setStageModels", stage, models: next });
    };
    return (
        <section className="absolute top-11 left-1/2 -translate-x-1/2 w-full max-w-lg max-h-[60vh] overflow-y-auto rounded-2xl modal-card px-4 py-3 text-xs space-y-3 z-20" aria-label="Stage details">
            <div className="flex items-center justify-between font-mono">
                <div className="flex flex-wrap items-center gap-x-2">
                    <h2 className="font-semibold">{STAGES.find((item) => item.key === stage)?.title}</h2>
                    {configurable && <span className="text-[var(--muted-foreground)]">{models.length === 1 ? `Pinned to ${models[0]}` : `${models.length} candidate models`}</span>}
                </div>
                <button type="button" onClick={close} aria-label="Close stage details" className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">✕</button>
            </div>
            <p className="text-[var(--muted-foreground)]">{STAGE_DESCRIPTIONS[stage]}</p>
            {view.workflowSteps.filter((step) => step.stage === stage).map((step) => (
                <p key={step.id} className="rounded-lg quiet-box px-3 py-2">
                    {step.label} · {step.placement === "before" ? "before" : "after"} this stage{step.oneTime ? " · next run only" : ""}
                </p>
            ))}
            {stage === "design" && <label className="flex items-center justify-between gap-3">
                <span>Max models per arena</span>
                <select className="quiet-box rounded-md px-2 py-1"
                    value={view.designModelLimit ?? "all"}
                    onChange={(event) => act({ type: "setDesignModelLimit", limit: event.currentTarget.value === "all" ? null : Number(event.currentTarget.value) })}
                >
                    <option value="all">All candidates</option>
                    {view.models.map(({ key }, index) => <option key={key} value={index + 1}>{index + 1}</option>)}
                </select>
            </label>}
            {stage === "design" && <p className="text-[var(--muted-foreground)]">Arbiter uses routing weights to pick from the enabled candidates for the next run.</p>}
            {configurable && <StageModelPicker choices={view.models} models={models} set={set} />}
            {stage === "parallel" && (["build", "test"] as const).map((track) => (
                <section key={track} className="space-y-2 border-t border-current/15 pt-3">
                    <h3 className="font-semibold">{track === "build" ? "Build models" : "Test models"}</h3>
                    <StageModelPicker
                        choices={view.models}
                        models={view.workerModels[track]}
                        set={(models) => act({ type: "setWorkerModels", track, models })}
                    />
                </section>
            ))}
        </section>
    );
}

function CustomFlowModels({ flow, initialStageId, view, act, close }: {
    flow: FlowOption;
    initialStageId?: string | undefined;
    view: ViewState;
    act: (action: Action) => void;
    close: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [stageId, setStageId] = useState(initialStageId ?? "");
    const stageIds = Object.keys(flow.stageModelPools ?? {});
    const selected = stageIds.includes(stageId) ? stageId : stageIds[0];
    const eligible = new Set(customFlowModels().map(({ key }) => key));
    const choices = view.models.filter(({ key }) => eligible.has(key));
    const models = selected ? flow.stageModelPools?.[selected] ?? [] : [];
    useEffect(() => { dialog.current?.showModal(); }, []);

    return <dialog ref={dialog} aria-labelledby="flow-models-title"
        className="modal-card m-auto w-[min(32rem,94vw)] rounded-xl p-5 text-sm backdrop:bg-black/50"
        onCancel={(event) => { event.preventDefault(); close(); }}>
        <div className="space-y-4">
            <header className="flex items-center justify-between gap-3">
                <h2 id="flow-models-title" className="font-medium">{flow.label} · Models</h2>
                <button type="button" onClick={close} className="quiet-box rounded-full px-3 py-1 text-xs">Done</button>
            </header>
            {selected && <label className="flex items-center justify-between gap-3">
                <span>Agent stage</span>
                <select value={selected} onChange={(event) => setStageId(event.currentTarget.value)} className="quiet-box max-w-[75%] rounded-md px-2 py-1">
                    {stageIds.map((id) => <option key={id} value={id}>{flow.stages?.find((stage) => stage.id === customFlowNodeId(id))?.title ?? id}</option>)}
                </select>
            </label>}
            <p className="text-xs text-[var(--muted-foreground)]">Tool-free stages use Claude Code. Changes apply to the next run.</p>
            {selected && <StageModelPicker choices={choices} models={models}
                set={(models) => act({ type: "setCustomStageModels", flowId: flow.id, stageId: selected, models })} />}
        </div>
    </dialog>;
}

function StageModelPicker({ choices, models, set }: {
    choices: ViewState["models"];
    models: string[];
    set: (models: string[]) => void;
}) {
    const toggle = (model: string) => {
        if (!models.includes(model)) set([...models, model]);
        else if (models.length > 1) set(models.filter((key) => key !== model));
    };
    return (
        <ModelGroups models={choices}>
            {(keys) => (
                <>
                    <div className="flex flex-wrap gap-1.5">
                        {keys.map((key) => (
                            <button key={key} type="button" aria-pressed={models.includes(key)} onClick={() => toggle(key)} className={`px-3 py-1 rounded-full quiet-box ${models.includes(key) ? "selected-fill font-medium" : "text-[var(--muted-foreground)]"}`}>
                                {key}
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--muted-foreground)]">
                        <span>Pin one</span>
                        {keys.map((key) => (
                            <button key={key} type="button" aria-label={`Pin ${key}`} onClick={() => set([key])} className="underline hover:text-[var(--foreground)]">
                                {key}
                            </button>
                        ))}
                    </div>
                </>
            )}
        </ModelGroups>
    );
}

import { useCallback, useEffect, useRef, useState } from "react";
import type { Action, StageKey, ViewState } from "#shared/contract.ts";
import { PROVIDER_LABELS, type Provider } from "#shared/models.ts";
import { AgentStreams } from "./agent-streams.tsx";
import { STAGES, StageCanvas } from "./canvas.ts";
import { HistoryPanel } from "./history-panel.tsx";
import { RunInspector } from "./inspector.tsx";
import { activeNodeIds, waitingNodeIds } from "./active-nodes.ts";
import { verifyLabel } from "./verify-view.ts";
import { isWide, ModalBody } from "./modal.tsx";
import { backdropPeeks } from "./onboarding-keys.ts";

import { STAGE_DESCRIPTIONS, ModelGroups } from "./stage-details.tsx";

export function App() {
    const [view, setView] = useState<ViewState | null>(null);
    const [editingStageKey, setEditingStageKey] = useState<StageKey | null>(null);
    const [peeking, setPeeking] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [expandedPanel, setExpandedPanel] = useState<string>();
    const [inspecting, setInspecting] = useState<string | null>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const stageCanvas = useRef<StageCanvas | null>(null);
    const latest = useRef<{ view: ViewState | null; editing: string | null; inspecting: string | null }>({ view: null, editing: null, inspecting: null });
    latest.current = { view, editing: editingStageKey, inspecting };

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
                    verifyLabel: verifyLabel(v?.verify),
                };
            },
            (key) => setEditingStageKey((cur) => (cur === key ? null : key)),
            (node) => {
                setEditingStageKey(null);
                setInspecting((cur) => (cur === node ? null : node));
            },
        );
        stageCanvas.current = sc;
        const offFlow = window.arbiter.onFlow((event) => {
            const v = latest.current.view;
            if (event.kind === "light") {
                if (v) sc.buildGraph(v.stageConfigs, v.parallelNodes, v.lit, v.workflowSteps);
                sc.sendLight(event.pairs, null, event.duration);
            } else if (event.kind === "return") {
                sc.returnToDesign(v?.designModels ?? [], () => {});
            } else if (event.kind === "sendBack") {
                sc.sendBack(event.from, event.to, event.rewindTo);
            } else {
                sc.reset();
                if (v) sc.buildGraph(v.stageConfigs, v.parallelNodes, ["idea"], v.workflowSteps);
            }
        });
        if (latest.current.view) sc.buildGraph(latest.current.view.stageConfigs, latest.current.view.parallelNodes, latest.current.view.lit, latest.current.view.workflowSteps);
        return () => {
            offFlow();
            sc.destroy();
        };
    }, [ready]);

    useEffect(() => {
        if (view) stageCanvas.current?.buildGraph(view.stageConfigs, view.parallelNodes, view.lit, view.workflowSteps);
    }, [view]);

    // A new modal always shows itself (v16 showCenteredModal resets peeking).
    const modalKey = view ? `${view.modal?.kind ?? "none"}:${view.permission?.id ?? ""}:${view.specGap?.id ?? ""}:${view.stage}:${view.iteration}` : "";
    // biome-ignore lint/correctness/useExhaustiveDependencies: reset peeking whenever a different modal appears
    useEffect(() => setPeeking(false), [modalKey]);
    // A new feature has no runs behind the old selection.
    const featureId = view?.featureId ?? null;
    // biome-ignore lint/correctness/useExhaustiveDependencies: clear the inspector when the feature changes
    useEffect(() => setInspecting(null), [featureId]);

    const interrupt = Boolean(view?.permission || view?.specGap);
    useEffect(() => { if (interrupt) setHistoryOpen(false); }, [interrupt]);
    if (!view) return null;
    const hasModal = Boolean(view.modal || interrupt);
    const overlayHidden = !hasModal || peeking;
    const canExpand = !interrupt && (view.modal?.kind === "design" || view.modal?.kind === "spec" || view.modal?.kind === "review");
    const expanded = canExpand && expandedPanel === modalKey;

    // Onboarding has no canvas peek: its card is the only way through.
    const onboarding = view.modal?.kind === "onboarding" && !interrupt;
    const togglePeek = () => {
        if (!backdropPeeks(view, interrupt)) return;
        setPeeking((p) => !p);
    };

    return (
        <>
            {/* v9 Constellation Logo & Monospace Header */}
            <header className="relative z-30 max-w-6xl w-full mx-auto px-5 sm:px-8 pt-5 pb-2 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
                <div className="flex items-center gap-3">
                    <button type="button" onClick={() => act({ type: "reset" })} className="flex items-center gap-2.5 text-left">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="text-[var(--foreground)]" aria-hidden="true">
                            <circle cx="2.2" cy="8" r="1.7" fill="currentColor" />
                            <circle cx="6.2" cy="4.2" r="1.4" fill="currentColor" fillOpacity="0.72" />
                            <circle cx="6.2" cy="11.8" r="1.4" fill="currentColor" fillOpacity="0.42" />
                            <circle cx="10.4" cy="3.2" r="1.4" fill="currentColor" fillOpacity="0.72" />
                            <circle cx="10.4" cy="8" r="1.4" fill="currentColor" fillOpacity="0.88" />
                            <circle cx="10.4" cy="12.8" r="1.4" fill="currentColor" fillOpacity="0.42" />
                            <circle cx="14" cy="8" r="1.7" fill="currentColor" />
                        </svg>
                        <span className="font-semibold tracking-[0.14em] uppercase">Arbiter</span>
                    </button>
                    <span className="text-[var(--muted-foreground)] opacity-35">/</span>
                    <span className="font-mono text-[var(--muted-foreground)]">{view.status}</span>
                </div>

                <div className="flex flex-wrap items-center gap-4 font-mono text-xs text-[var(--muted-foreground)]">
                    {!onboarding ? (
                        <details className="relative">
                            <summary className="cursor-pointer hover:text-[var(--foreground)]">
                                Providers{view.disabledProviders.length > 0 ? ` (${view.disabledProviders.length} off)` : ""}
                            </summary>
                            <fieldset className="modal-card absolute right-0 mt-2 w-48 rounded-lg px-3 pb-3">
                                <legend className="px-1">Enabled this session</legend>
                                {Object.entries(PROVIDER_LABELS).map(([key, label]) => {
                                    const provider = key as Provider;
                                    return (
                                        <label key={provider} className="mt-2 flex cursor-pointer items-center gap-2">
                                            <input
                                                type="checkbox"
                                                checked={!view.disabledProviders.includes(provider)}
                                                onChange={(event) => act({ type: "setProviderEnabled", provider, enabled: event.currentTarget.checked })}
                                            />
                                            {label}
                                        </label>
                                    );
                                })}
                            </fieldset>
                        </details>
                    ) : null}
                    {!onboarding && !interrupt && (
                        <button type="button" onClick={() => setHistoryOpen(true)} className="hover:text-[var(--foreground)] transition">Stats &amp; Replay</button>
                    )}
                    {view.iteration > 1 ? <span className="text-[var(--foreground)]">round {view.iteration}</span> : null}
                    {hasModal && !onboarding ? (
                        <button type="button" onClick={togglePeek} className="hover:text-[var(--foreground)] transition">
                            {peeking ? "show modal" : "peek canvas"}
                        </button>
                    ) : null}
                    {view.featureId && view.moving ? (
                        <button type="button" onClick={() => act({ type: "stop" })} className="hover:text-[var(--foreground)] transition">
                            ■ stop
                        </button>
                    ) : null}
                    {view.featureId ? (
                        <button type="button" onClick={() => act({ type: "reset" })} className="hover:text-[var(--foreground)] transition">
                            ↺ new idea
                        </button>
                    ) : null}
                </div>
            </header>

            {/* Full-Viewport Neural Stage Canvas */}
            <div ref={hostRef} className="relative flex-1 w-full min-h-[480px]">
                <canvas ref={canvasRef} className="w-full h-full block" />
                {inspecting && view.featureId ? <RunInspector nodeId={inspecting} liveRuns={view.agentRuns} verify={view.verify} close={() => setInspecting(null)} /> : null}
                {editingStageKey ? <StageEditor stage={editingStageKey} view={view} act={act} close={() => setEditingStageKey(null)} /> : null}
            </div>

            {/* Gently Darkened Full-Screen Centered Modal Overlay */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: v16 backdrop click peeks at the canvas */}
            <div
                className={`fixed inset-0 z-20 modal-scrim flex items-center justify-center p-4 sm:p-6 overflow-y-auto ${overlayHidden ? "scrim-hidden" : ""}`}
                onClick={(e) => {
                    if (e.target === e.currentTarget) togglePeek();
                }}
            >
                <div data-expanded={expanded} className={`group modal-card rounded-2xl w-full ${expanded ? "max-w-none max-h-[94dvh]" : `${isWide(view.modal, interrupt) ? "max-w-5xl" : "max-w-xl"} max-h-[88dvh]`} p-5 sm:p-6 overflow-y-auto`}>
                    {canExpand && <div className="mb-3 flex justify-end">
                        <button type="button" aria-pressed={expanded} className="rounded-full quiet-box px-3 py-1 text-xs font-mono" onClick={() => setExpandedPanel(expanded ? undefined : modalKey)}>
                            {expanded ? "Restore panel size" : "Expand panel"}
                        </button>
                    </div>}
                    <ModalBody key={modalKey} modal={view.modal} permission={view.permission} specGap={view.specGap} workflowSteps={view.workflowSteps} act={act} />
                </div>
            </div>

            <AgentStreams runs={view.agentRuns} />
            {historyOpen && !interrupt && <HistoryPanel close={() => setHistoryOpen(false)} />}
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

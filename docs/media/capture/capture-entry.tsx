import "./capture.css";
import { StrictMode, useEffect, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ArbiterBridge, TrackNode, ViewState } from "#shared/contract.ts";
import { MAIN_FLOW_ID } from "#shared/main-flow.ts";
import { App } from "../../../src/renderer/src/App.tsx";
import { createSession } from "../../../src/renderer/src/simulator.ts";

type Phase = "base" | "parallel" | "verify" | "review";

const PARALLEL_NODES: TrackNode[] = [
    { id: "p_test_t1", label: "Hydrogen · test", model: "Hydrogen" },
    { id: "p_test_t2", label: "GPT-6.2 Sol · test", model: "GPT-6.2 Sol" },
    { id: "p_code_t1", label: "Sonnet · code", model: "Sonnet" },
    { id: "p_code_t2", label: "Opus · code", model: "Opus" },
];

const FEATURE_ID = "reading-list";

// Stub Electron's preload bridge so App runs cleanly in plain Chromium without quota or IPC.
function installArbiterStub(session: { view: ViewState; bridge: ArbiterBridge | ReturnType<typeof createSession>["bridge"] }) {
    const emptyQuota = {
        provider: "claude-code" as const,
        available: true,
        buckets: [],
        updatedAt: Date.now(),
    };
    const stub: ArbiterBridge = {
        getState: async () => session.view,
        readQuota: async (provider) => ({ ...emptyQuota, provider }),
        act: (action) => session.bridge.act(action),
        onState: () => () => {},
        onFlow: () => () => {},
        joinRun: () => () => {},
        hydrateThread: async () => ({ messages: [], activeRunId: null }),
        listRuns: (nodeId, featureId) => session.bridge.listRuns(nodeId, featureId),
        flowPropose: async () => { throw new Error("Disabled in capture mode."); },
        flowApprove: async () => { throw new Error("Disabled in capture mode."); },
        flowEditSource: (flowId) => session.bridge.flowEditSource(flowId),
        flowConverse: (turn) => session.bridge.flowConverse(turn),
        flowSave: (draft, flowId) => session.bridge.flowSave(draft, flowId),
        historyOverview: async () => ({
            windowDays: 30,
            runs: [],
            totals: { runs: 0, passed: 0, failed: 0, stopped: 0, activeMs: 0 },
            models: [],
            fit: [],
        }),
        featureSummary: async () => null,
        runReplay: async () => { throw new Error("Disabled in capture mode."); },
        lovedOverview: async () => ({ items: [], built: [] }),
    };
    (window as Window & { arbiter: ArbiterBridge }).arbiter = stub;
}

function createScriptedSession(notify: () => void) {
    // Borrow the real Flow Architect suggestion from simulator.ts, surfacing it only after Pass.
    let pendingSuggestion: Awaited<ReturnType<ArbiterBridge["flowEditSource"]>>["suggestion"];
    const helper = createSession({ after: "parallel" }, () => {});
    void helper.bridge.flowEditSource(MAIN_FLOW_ID).then((source) => {
        pendingSuggestion = source.suggestion;
    });

    let phase: Phase = "base";
    let suggestionActive = false;
    let parallelStartedAt = Date.now();
    let verifyStartedAt = Date.now();
    let pickedWinnerId = "d_opus";
    const pickedSpecModel = "Hydrogen";
    let cachedView: ViewState;

    function buildView(): ViewState {
        const raw = base.view;
        const flows = raw.flows.map((f) =>
            f.id === MAIN_FLOW_ID && suggestionActive ? { ...f, suggested: true } : f,
        );

        if (phase === "parallel") {
            const stages = raw.flowGraph?.stages ?? [];
            const agentRuns = PARALLEL_NODES.map((node, index) => ({
                runId: `run-${node.id}`,
                nodeId: node.id,
                featureId: FEATURE_ID,
                threadId: `thread-${node.id}`,
                label: node.label,
                active: true,
                startedAt: parallelStartedAt - index * 350,
            }));
            return {
                ...raw,
                flows,
                featureId: FEATURE_ID,
                stage: "parallel",
                status: "Building & testing in parallel",
                moving: true,
                modal: null,
                designWinnerNodeId: pickedWinnerId,
                activeSpecModel: pickedSpecModel,
                parallelNodes: PARALLEL_NODES,
                agentRuns,
                lit: ["idea", pickedWinnerId, "s_hydrogen", ...PARALLEL_NODES.map((n) => n.id)],
                flowGraph: {
                    key: `${MAIN_FLOW_ID}:parallel`,
                    title: raw.flowGraph?.title ?? "UI Build",
                    stages,
                    completedIds: ["design", "spec"],
                    currentId: "parallel",
                    currentState: "running",
                },
            };
        }

        if (phase === "verify") {
            const stages = raw.flowGraph?.stages ?? [];
            return {
                ...raw,
                flows,
                featureId: FEATURE_ID,
                stage: "verify",
                status: "Verifying against behavior spec",
                moving: true,
                modal: null,
                designWinnerNodeId: pickedWinnerId,
                activeSpecModel: pickedSpecModel,
                parallelNodes: PARALLEL_NODES,
                verify: {
                    tasks: [
                        { taskId: "t1", title: "Pin toggle", status: "verifying", round: 1, maxRounds: 3, fixing: [] },
                        { taskId: "t2", title: "Keyboard & aria-pressed", status: "verifying", round: 1, maxRounds: 3, fixing: [] },
                    ],
                    rounds: [],
                },
                agentRuns: [
                    {
                        runId: "run-v_opus",
                        nodeId: "v_opus",
                        featureId: FEATURE_ID,
                        threadId: "thread-v_opus",
                        label: "Opus · verify",
                        active: true,
                        startedAt: verifyStartedAt,
                    },
                ],
                lit: ["idea", pickedWinnerId, "s_hydrogen", ...PARALLEL_NODES.map((n) => n.id), "v_opus"],
                flowGraph: {
                    key: `${MAIN_FLOW_ID}:verify`,
                    title: raw.flowGraph?.title ?? "UI Build",
                    stages,
                    completedIds: ["design", "spec", "parallel"],
                    currentId: "verify",
                    currentState: "running",
                },
            };
        }

        if (raw.stage === "review" && raw.flowGraph) {
            const modal = raw.modal?.kind === "review"
                ? { ...raw.modal, branch: raw.modal.branch.replace(/^arbiter\//i, "arbitor/") }
                : raw.modal;
            return {
                ...raw,
                modal,
                flows,
                designWinnerNodeId: pickedWinnerId,
                activeSpecModel: pickedSpecModel,
                parallelNodes: PARALLEL_NODES,
                lit: [...new Set([...raw.lit, pickedWinnerId, "s_hydrogen", ...PARALLEL_NODES.map((n) => n.id), "v_opus", "review"])],
                flowGraph: {
                    ...raw.flowGraph,
                    // Keep the same key between review and flowSave so StageCanvas runs its column-insertion animation.
                    key: `${MAIN_FLOW_ID}:review`,
                },
            };
        }

        return {
            ...raw,
            flows,
            designWinnerNodeId: raw.featureId ? pickedWinnerId : undefined,
            activeSpecModel: raw.featureId ? pickedSpecModel : undefined,
        };
    }

    function syncAndNotify() {
        cachedView = buildView();
        notify();
    }

    const base = createSession({ after: "parallel", reset: true }, syncAndNotify);
    cachedView = buildView();

    const bridge: ReturnType<typeof createSession>["bridge"] = {
        listRuns: (nodeId, featureId) => base.bridge.listRuns(nodeId, featureId),
        flowConverse: (turn) => base.bridge.flowConverse(turn),
        async flowEditSource(flowId) {
            const source = await base.bridge.flowEditSource(flowId);
            return suggestionActive && pendingSuggestion
                ? { ...source, suggestion: pendingSuggestion }
                : source;
        },
        async flowSave(draft, flowId) {
            suggestionActive = false;
            return base.bridge.flowSave(draft, flowId);
        },
        async act(action) {
            if (action.type === "pickPrototype") {
                const proto = base.view.modal?.kind === "design"
                    ? base.view.modal.prototypes.find((p) => p.id === action.id)
                    : undefined;
                if (proto) pickedWinnerId = `d_${proto.modelKey.toLowerCase()}`;
                await base.bridge.act(action);
                return;
            }
            if (action.type === "submitBehaviorAnswers") {
                phase = "parallel";
                parallelStartedAt = Date.now();
                await base.bridge.act(action);
                return;
            }
            if (action.type === "pass") {
                suggestionActive = true;
                await base.bridge.act(action);
                return;
            }
            if (action.type === "customFlow.dismissSuggestion") {
                suggestionActive = false;
                await base.bridge.act(action);
                return;
            }
            await base.bridge.act(action);
        },
    };

    const controls = {
        advanceToVerify() {
            phase = "verify";
            verifyStartedAt = Date.now();
            syncAndNotify();
        },
        advanceToReview() {
            phase = "review";
            syncAndNotify();
        },
    };

    return {
        bridge,
        controls,
        get view() {
            return cachedView;
        },
    };
}

function CursorOverlay() {
    const [pos, setPos] = useState<{ x: number; y: number; visible: boolean; down: boolean }>({
        x: -100, y: -100, visible: false, down: false,
    });
    const [ripples, setRipples] = useState<Array<{ id: number; x: number; y: number }>>([]);

    useEffect(() => {
        let nextId = 1;
        const onMove = (e: MouseEvent) => {
            setPos((prev) => ({ ...prev, x: e.clientX, y: e.clientY, visible: true }));
        };
        const onDown = (e: MouseEvent) => {
            const id = nextId++;
            setPos({ x: e.clientX, y: e.clientY, visible: true, down: true });
            setRipples((prev) => [...prev.slice(-3), { id, x: e.clientX, y: e.clientY }]);
            setTimeout(() => {
                setRipples((prev) => prev.filter((r) => r.id !== id));
            }, 520);
        };
        const onUp = () => setPos((prev) => ({ ...prev, down: false }));
        window.addEventListener("mousemove", onMove, true);
        window.addEventListener("mousedown", onDown, true);
        window.addEventListener("mouseup", onUp, true);
        return () => {
            window.removeEventListener("mousemove", onMove, true);
            window.removeEventListener("mousedown", onDown, true);
            window.removeEventListener("mouseup", onUp, true);
        };
    }, []);

    if (!pos.visible) return null;
    return (
        <div style={{ position: "fixed", inset: 0, pointerEvents: "none", zIndex: 9999 }}>
            {ripples.map((r) => (
                <div
                    key={r.id}
                    style={{
                        position: "fixed",
                        left: r.x,
                        top: r.y,
                        width: 28,
                        height: 28,
                        marginLeft: -14,
                        marginTop: -14,
                        borderRadius: "9999px",
                        border: "2px solid rgba(245, 246, 250, 0.85)",
                        animation: "capture-ripple 480ms cubic-bezier(0.16, 1, 0.3, 1) forwards",
                    }}
                />
            ))}
            <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                style={{
                    position: "fixed",
                    left: pos.x,
                    top: pos.y,
                    transform: `translate(-3px, -2px) scale(${pos.down ? 0.88 : 1})`,
                    transition: "transform 90ms ease",
                    filter: "drop-shadow(0 2px 5px rgba(0, 0, 0, 0.72))",
                }}
            >
                <path
                    d="M4.5 2.5L19.5 11.2L12.6 13.1L9.6 19.8L4.5 2.5Z"
                    fill="#f5f6fa"
                    stroke="#0d0e12"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                />
            </svg>
        </div>
    );
}

function CaptureRoot() {
    const [, refresh] = useReducer((n: number) => n + 1, 0);
    const [caption, setCaption] = useState<string | null>(null);
    const [session] = useState(() => {
        const s = createScriptedSession(refresh);
        installArbiterStub(s);
        return s;
    });

    useEffect(() => {
        (window as Window & { __capture?: unknown }).__capture = {
            setCaption,
            advanceToVerify: session.controls.advanceToVerify,
            advanceToReview: session.controls.advanceToReview,
        };
    }, [session]);

    return (
        <>
            <style>{`
                @keyframes capture-ripple {
                    0% { transform: scale(0.35); opacity: 0.9; }
                    100% { transform: scale(1.65); opacity: 0; }
                }
            `}</style>
            <App session={session} />
            {caption && (
                <div
                    style={{
                        position: "fixed",
                        bottom: 14,
                        left: 16,
                        zIndex: 9990,
                        pointerEvents: "none",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "6px 12px",
                        borderRadius: 9999,
                        backgroundColor: "rgba(13, 14, 18, 0.92)",
                        border: "1px solid rgba(245, 246, 250, 0.22)",
                        boxShadow: "0 8px 28px rgba(0, 0, 0, 0.6)",
                        backdropFilter: "blur(8px)",
                        color: "#f5f6fa",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        fontSize: 12,
                        letterSpacing: "0.01em",
                    }}
                >
                    {caption}
                </div>
            )}
            <CursorOverlay />
        </>
    );
}

const root = document.getElementById("root");
if (!root) throw new Error("No #root element.");
createRoot(root).render(
    <StrictMode>
        <CaptureRoot />
    </StrictMode>,
);

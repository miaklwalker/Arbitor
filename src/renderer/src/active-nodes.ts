import type { AgentRunRef, PermissionPrompt, SpecGapPrompt, VerifyState } from "#shared/contract.ts";
import type { FlowCanvasView } from "#shared/flows.ts";
import type { HoldInterval } from "./run-duration.ts";
import { fixingNodeIds } from "./verify-view.ts";

export interface ActiveNodesInput {
    featureId: string | null;
    moving: boolean;
    agentRuns: AgentRunRef[];
    flowGraph?: FlowCanvasView;
    verify?: VerifyState;
    fixingNodes?: string[];
    permission?: PermissionPrompt | null;
    specGap?: SpecGapPrompt | null;
}

function heldNodeIds(input: ActiveNodesInput, fixing: string[]): Set<string> {
    const held = new Set<string>();
    if (input.permission?.nodeId) held.add(input.permission.nodeId);
    if (input.specGap) for (const id of fixing) held.add(id);
    return held;
}

/**
 * The flow's own stage the run is on, in `state`. Built-in pipeline stages
 * light per model and per task, from their agent runs, so they are not named here.
 */
function flowStageIn(input: ActiveNodesInput, state: "running" | "waiting"): string[] {
    const { currentId, currentState } = input.flowGraph ?? {};
    return currentId?.startsWith("custom-flow:") && currentState === state ? [currentId] : [];
}

export function activeNodeIds(input: ActiveNodesInput): string[] {
    if (!input.moving || input.featureId === null) return [];
    const fixing = fixingNodeIds(input.verify, input.fixingNodes);
    const held = heldNodeIds(input, fixing);
    const active = new Set<string>();
    for (const run of input.agentRuns) {
        if (run.active === true && (run.featureId === undefined || run.featureId === input.featureId)) {
            active.add(run.nodeId);
        }
    }
    for (const id of fixing) active.add(id);
    for (const id of held) active.delete(id);
    for (const id of flowStageIn(input, "running")) active.add(id);
    return [...active];
}

export function waitingNodeIds(input: ActiveNodesInput): string[] {
    if (input.featureId === null) return [];
    const flowStage = flowStageIn(input, "waiting");
    if (!input.moving) return flowStage;
    // The held IDs are excluded from activeNodeIds by the same prompt rule.
    return [...new Set([...heldNodeIds(input, input.specGap ? fixingNodeIds(input.verify, input.fixingNodes) : []), ...flowStage])];
}

export function nodePhase(nodeId: string): number {
    let hash = 2166136261;
    for (let i = 0; i < nodeId.length; i++) {
        hash = Math.imul(hash ^ nodeId.charCodeAt(i), 16777619);
    }
    return ((hash >>> 0) / 2 ** 32) * (2 * Math.PI);
}

export interface RippleRing {
    radius: number;
    alpha: number;
    lineWidth: number;
}

export interface RippleTelemetryFrame {
    breath: number;
    haloRadius: number;
    haloAlpha: number;
    coreAlpha: number;
    rings: RippleRing[];
}

export function rippleTelemetry(timeSec: number, baseRadius: number, phaseOffset: number, scale = 1, reducedMotion = false): RippleTelemetryFrame {
    const haloRadius = baseRadius * 2.5;
    if (reducedMotion) {
        return { breath: 0.5, haloRadius, haloAlpha: 0.32, coreAlpha: 0.85, rings: [] };
    }

    const breath = 0.5 - 0.5 * Math.cos(timeSec * 2.5 + phaseOffset);
    const rings = [0, 1].map((i) => {
        const u = ((timeSec * 0.36 + i * 0.5 + phaseOffset * 0.1) % 1 + 1) % 1;
        const ease = 1 - Math.pow(1 - u, 2.4);
        return {
            radius: baseRadius + ease * (baseRadius * 3.1),
            alpha: (1 - u) * (1 - u) * 0.42,
            lineWidth: Math.max(0.9, 1.3 * scale * (1 - u * 0.5)),
        };
    });
    return { breath, haloRadius, haloAlpha: 0.25 + 0.14 * breath, coreAlpha: 0.65 + 0.35 * breath, rings };
}

export interface NodeTimerState {
    startedAt: number;
    holds: HoldInterval[];
    waiting: boolean;
    runSignature: string;
    hasAuthoritativeStart: boolean;
}

function earliestRunStartedAt(agentRuns: AgentRunRef[], nodeId: string, featureId: string | null): { startedAt: number | undefined; runSignature: string } {
    const matching = agentRuns.filter(
        (run) => run.nodeId === nodeId && run.active && (run.featureId === undefined || run.featureId === featureId),
    );
    const runSignature = matching.map((run) => run.runId).sort().join(",");
    const starts = matching
        .map((run) => (run as AgentRunRef & { startedAt?: unknown }).startedAt)
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return {
        startedAt: starts.length > 0 ? Math.min(...starts) : undefined,
        runSignature,
    };
}

/**
 * Reconciles per-node start times and hold intervals across active/waiting transitions.
 * When a node enters waiting, an open hold starts at `now`; when it resumes active, the open hold closes at `now`.
 */
export function reconcileNodeTimers(
    prev: ReadonlyMap<string, NodeTimerState>,
    input: ActiveNodesInput,
    now: number,
): Map<string, NodeTimerState> {
    const active = new Set(activeNodeIds(input));
    const waiting = new Set(waitingNodeIds(input));
    const tracked = new Set([...active, ...waiting]);
    const next = new Map<string, NodeTimerState>();

    for (const id of tracked) {
        const isWaiting = waiting.has(id);
        const { startedAt: refStart, runSignature } = earliestRunStartedAt(input.agentRuns, id, input.featureId);
        const existing = prev.get(id);

        if (!existing) {
            next.set(id, {
                startedAt: refStart ?? now,
                holds: isWaiting ? [{ start: now, end: null }] : [],
                waiting: isWaiting,
                runSignature,
                hasAuthoritativeStart: refStart !== undefined,
            });
            continue;
        }

        const holds = existing.holds.map((hold) => ({ ...hold }));
        if (!existing.waiting && isWaiting) {
            holds.push({ start: now, end: null });
        } else if (existing.waiting && !isWaiting) {
            for (let i = holds.length - 1; i >= 0; i--) {
                const hold = holds[i];
                if (hold && hold.end === null) {
                    hold.end = now;
                    break;
                }
            }
        }

        const runChanged = runSignature !== "" && runSignature !== existing.runSignature;
        next.set(id, {
            startedAt: refStart ?? existing.startedAt,
            holds,
            waiting: isWaiting,
            runSignature: runSignature || existing.runSignature,
            hasAuthoritativeStart: refStart !== undefined ? true : runChanged ? false : existing.hasAuthoritativeStart,
        });
    }

    return next;
}

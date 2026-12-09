import type { AgentRunRef, PermissionPrompt, SpecGapPrompt, VerifyState } from "#shared/contract.ts";
import { fixingNodeIds } from "./verify-view.ts";

export interface ActiveNodesInput {
    featureId: string | null;
    moving: boolean;
    agentRuns: AgentRunRef[];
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
    return [...active];
}

export function waitingNodeIds(input: ActiveNodesInput): string[] {
    if (!input.moving || input.featureId === null) return [];
    // The held IDs are excluded from activeNodeIds by the same prompt rule.
    return [...heldNodeIds(input, input.specGap ? fixingNodeIds(input.verify, input.fixingNodes) : [])];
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

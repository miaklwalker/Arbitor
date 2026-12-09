import { describe, expect, it } from "vitest";
import type { AgentRunRef, VerifyState, VerifyTaskState } from "#shared/contract.ts";
import { type ActiveNodesInput, activeNodeIds, nodePhase, rippleTelemetry, waitingNodeIds } from "./active-nodes.ts";

const run = (nodeId: string, over: Partial<AgentRunRef> = {}): AgentRunRef => ({
    runId: `run-${nodeId}`,
    threadId: `thread-${nodeId}`,
    label: nodeId,
    active: true,
    nodeId,
    featureId: "f1",
    ...over,
});
const task = (taskId: string, fixing: VerifyTaskState["fixing"]): VerifyTaskState => ({ taskId, title: "T", status: "running", round: 1, maxRounds: 3, fixing });
const verify = (...tasks: VerifyTaskState[]): VerifyState => ({ tasks, rounds: [] });
const input = (over: Partial<ActiveNodesInput> = {}): ActiveNodesInput => ({ featureId: "f1", moving: true, agentRuns: [], ...over });
const permission = (nodeId?: string) => ({ id: "p1", agent: "agent", title: "Allow?", nodeId });
const specGap = { id: "g1", question: "Which?" };

describe("activeNodeIds", () => {
    it("collects the nodes of active runs, including parallel ones, and drops finished runs", () => {
        const agentRuns = [run("p_code_t1"), run("p_test_t1"), run("s_opus", { active: false })];
        expect(activeNodeIds(input({ agentRuns }))).toEqual(["p_code_t1", "p_test_t1"]);
    });

    it("ignores runs of another feature but keeps runs without a feature id", () => {
        const agentRuns = [run("d_old", { featureId: "f0" }), run("d_hydrogen", { featureId: undefined }), run("d_carbon")];
        expect(activeNodeIds(input({ agentRuns }))).toEqual(["d_hydrogen", "d_carbon"]);
    });

    it("adds sent-back fixing nodes, deduplicated in first-seen order", () => {
        const result = activeNodeIds(
            input({
                agentRuns: [run("v_opus"), run("p_test_t1"), run("v_opus", { runId: "again", threadId: "other" })],
                verify: verify(task("t1", ["code", "test"])),
                fixingNodes: ["d_carbon", "v_opus"],
            }),
        );
        expect(result).toEqual(["v_opus", "p_test_t1", "p_code_t1", "d_carbon"]);
    });

    it("pulses nothing when the feature is not moving or there is no feature, even with leftover fixing state", () => {
        const base = {
            agentRuns: [run("p_code_t1"), run("d_carbon", { featureId: undefined })],
            verify: verify(task("t1", ["test"])),
            fixingNodes: ["s_opus"],
            permission: permission("p_code_t1"),
            specGap,
        };
        for (const over of [{ moving: false }, { featureId: null }]) {
            expect(activeNodeIds(input({ ...base, ...over }))).toEqual([]);
            expect(waitingNodeIds(input({ ...base, ...over }))).toEqual([]);
        }
    });
});

describe("steady hold on prompt", () => {
    const agentRuns = [run("p_code_t1"), run("p_test_t1")];

    it("holds only the node awaiting permission, then resumes it", () => {
        const held = input({ agentRuns, permission: permission("p_code_t1") });
        expect(activeNodeIds(held)).toEqual(["p_test_t1"]);
        expect(waitingNodeIds(held)).toEqual(["p_code_t1"]);

        const answered = input({ agentRuns, permission: null });
        expect(activeNodeIds(answered)).toEqual(["p_code_t1", "p_test_t1"]);
        expect(waitingNodeIds(answered)).toEqual([]);
    });

    it("holds nothing for a prompt with no node id", () => {
        const unattributed = input({ agentRuns, permission: permission() });
        expect(activeNodeIds(unattributed)).toEqual(["p_code_t1", "p_test_t1"]);
        expect(waitingNodeIds(unattributed)).toEqual([]);
    });

    it("holds the fixing nodes during a spec gap while other runs keep pulsing", () => {
        const held = input({
            agentRuns: [run("p_code_t1"), run("p_code_t2")],
            verify: verify(task("t1", ["code", "test"])),
            fixingNodes: ["d_carbon"],
            specGap,
        });
        expect(activeNodeIds(held)).toEqual(["p_code_t2"]);
        expect(waitingNodeIds(held).sort()).toEqual(["d_carbon", "p_code_t1", "p_test_t1"]);
    });

    it("does not repeat a node held by both a permission prompt and a spec gap", () => {
        const held = input({ permission: permission("d_carbon"), fixingNodes: ["d_carbon"], specGap });
        expect(activeNodeIds(held)).toEqual([]);
        expect(waitingNodeIds(held)).toEqual(["d_carbon"]);
    });
});

describe("nodePhase", () => {
    it("is deterministic, in [0, 2π), and staggers sibling nodes", () => {
        const ids = ["d_hydrogen", "s_opus", "p_code_t1", "p_test_t1", "v_opus"];
        for (const id of ids) {
            expect(nodePhase(id)).toBe(nodePhase(id));
            expect(nodePhase(id)).toBeGreaterThanOrEqual(0);
            expect(nodePhase(id)).toBeLessThan(2 * Math.PI);
        }
        expect(new Set(ids.map(nodePhase)).size).toBe(ids.length);
    });
});

describe("rippleTelemetry", () => {
    const ring = (time: number, base: number, phase: number, scale: number, i: number) => {
        const u = (((time * 0.36 + i * 0.5 + phase * 0.1) % 1) + 1) % 1;
        return {
            radius: base + (1 - Math.pow(1 - u, 2.4)) * base * 3.1,
            alpha: (1 - u) * (1 - u) * 0.42,
            lineWidth: Math.max(0.9, 1.3 * scale * (1 - u * 0.5)),
        };
    };

    it.each([
        { time: 0, phase: 0, scale: 1 },
        { time: 1.7, phase: 2.3, scale: 1 },
        { time: 2.7, phase: 0, scale: 1 }, // late ring: line width hits the floor
        { time: 0.4, phase: 5.1, scale: 2 },
        { time: -3.2, phase: 0.6, scale: 1 }, // u must wrap into [0, 1)
    ])("breathes and emits two staggered rings at t=$time phase=$phase scale=$scale", ({ time, phase, scale }) => {
        const frame = rippleTelemetry(time, 10, phase, scale);
        const breath = 0.5 - 0.5 * Math.cos(time * 2.5 + phase);
        expect(frame.breath).toBeCloseTo(breath);
        expect(frame.haloRadius).toBeCloseTo(25);
        expect(frame.haloAlpha).toBeCloseTo(0.25 + 0.14 * breath);
        expect(frame.coreAlpha).toBeCloseTo(0.65 + 0.35 * breath);
        expect(frame.rings).toHaveLength(2);
        frame.rings.forEach((actual, i) => {
            const expected = ring(time, 10, phase, scale, i);
            expect(actual.radius).toBeCloseTo(expected.radius);
            expect(actual.alpha).toBeCloseTo(expected.alpha);
            expect(actual.lineWidth).toBeCloseTo(expected.lineWidth);
        });
    });

    it("defaults to scale 1 with motion on", () => {
        expect(rippleTelemetry(1.2, 8, 0.5)).toEqual(rippleTelemetry(1.2, 8, 0.5, 1, false));
    });

    it("is a static emphasis with no rings under reduced motion", () => {
        for (const time of [0, 1.3, 9]) {
            expect(rippleTelemetry(time, 10, 2, 1, true)).toEqual({ breath: 0.5, haloRadius: 25, haloAlpha: 0.32, coreAlpha: 0.85, rings: [] });
        }
    });
});

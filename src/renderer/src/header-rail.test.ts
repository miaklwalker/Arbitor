import { describe, expect, it } from "vitest";
import {
    aggregateStepState,
    buildHeaderRail,
    type HeaderRailInput,
    type HeaderRailModel,
    type RailAction,
    type RailStep,
    type RailStepState,
} from "./header-rail.ts";

const SAMPLE_STEPS = [
    { id: "spec", label: "Spec" },
    { id: "build", label: "Build" },
    { id: "test", label: "Test" },
    { id: "verify", label: "Verify" },
] as const;

function expectNoHandlers(steps: readonly RailStep[]): void {
    for (const step of steps) {
        for (const value of Object.values(step)) {
            expect(typeof value).not.toBe("function");
        }
    }
}

describe("buildHeaderRail", () => {
    describe("idle mode", () => {
        it("renders headline, plural step count, all pending steps with no pills, and no actions", () => {
            const model: HeaderRailModel = buildHeaderRail({
                mode: "idle",
                steps: SAMPLE_STEPS,
            });

            expect(model.headline).toBe("Ready for an idea");
            expect(model.detail).toBe("4 steps ahead");
            expect(model.actions).toEqual([]);
            expect(model.steps).toEqual([
                { id: "spec", label: "Spec", state: "pending", pill: null, pulse: false },
                { id: "build", label: "Build", state: "pending", pill: null, pulse: false },
                { id: "test", label: "Test", state: "pending", pill: null, pulse: false },
                { id: "verify", label: "Verify", state: "pending", pill: null, pulse: false },
            ]);
            expectNoHandlers(model.steps);
        });

        it("uses singular '1 step ahead' for a single-step flow and '0 steps ahead' when empty", () => {
            const single = buildHeaderRail({
                mode: "idle",
                steps: [{ id: "only", label: "Only" }],
            });
            expect(single.headline).toBe("Ready for an idea");
            expect(single.detail).toBe("1 step ahead");
            expect(single.steps).toEqual([
                { id: "only", label: "Only", state: "pending", pill: null, pulse: false },
            ]);
            expect(single.actions).toEqual([]);

            const empty = buildHeaderRail({
                mode: "idle",
                steps: [],
            });
            expect(empty.headline).toBe("Ready for an idea");
            expect(empty.detail).toBe("0 steps ahead");
            expect(empty.steps).toEqual([]);
            expect(empty.actions).toEqual([]);
        });

        it("updates the rail and step count immediately when given a different flow", () => {
            const first = buildHeaderRail({
                mode: "idle",
                steps: SAMPLE_STEPS,
            });
            const second = buildHeaderRail({
                mode: "idle",
                steps: [
                    { id: "plan", label: "Plan" },
                    { id: "ship", label: "Ship" },
                ],
            });

            expect(first.detail).toBe("4 steps ahead");
            expect(second.detail).toBe("2 steps ahead");
            expect(second.steps.map((s) => s.id)).toEqual(["plan", "ship"]);
        });
    });

    describe("running mode", () => {
        it("shows activity headline, round and total duration, step states, segmented pills, and running actions", () => {
            const model = buildHeaderRail({
                mode: "running",
                steps: SAMPLE_STEPS,
                currentId: "test",
                completedIds: ["spec", "build"],
                stepDurationsMs: {
                    spec: 42_000,
                    build: 135_000,
                },
                currentElapsedMs: 3_661_000,
                totalElapsedMs: 3_852_000,
                round: 2,
                activity: "Building & testing",
            });

            expect(model.headline).toBe("Building & testing");
            expect(model.detail).toBe("round 2 · 1h 4m 12s total");
            expect(model.actions).toEqual(["viewFlow", "reset", "stop"] satisfies RailAction[]);
            expect(model.steps).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: ["42s"], pulse: false },
                { id: "build", label: "Build", state: "done", pill: ["2m", "15s"], pulse: false },
                { id: "test", label: "Test", state: "active", pill: ["1h", "1m", "1s"], pulse: true },
                { id: "verify", label: "Verify", state: "pending", pill: null, pulse: false },
            ]);
            expectNoHandlers(model.steps);
        });

        it("falls back to 'Running' when activity is omitted and omits 'round R · ' when round <= 1", () => {
            const noRound = buildHeaderRail({
                mode: "running",
                steps: SAMPLE_STEPS,
                currentId: "spec",
                currentElapsedMs: 8_000,
                totalElapsedMs: 8_000,
            });
            expect(noRound.headline).toBe("Running");
            expect(noRound.detail).toBe("8s total");

            const roundOne = buildHeaderRail({
                mode: "running",
                steps: SAMPLE_STEPS,
                currentId: "spec",
                currentElapsedMs: 65_000,
                totalElapsedMs: 65_000,
                round: 1,
                activity: "Drafting",
            });
            expect(roundOne.headline).toBe("Drafting");
            expect(roundOne.detail).toBe("1m 5s total");
        });

        it("leaves done step pill as null when duration is unknown and formats 0ms active step as ['0s']", () => {
            const model = buildHeaderRail({
                mode: "running",
                steps: SAMPLE_STEPS,
                currentId: "build",
                completedIds: ["spec"],
                stepDurationsMs: {},
                currentElapsedMs: 0,
                totalElapsedMs: 0,
                round: 1,
            });

            expect(model.steps).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: null, pulse: false },
                { id: "build", label: "Build", state: "active", pill: ["0s"], pulse: true },
                { id: "test", label: "Test", state: "pending", pill: null, pulse: false },
                { id: "verify", label: "Verify", state: "pending", pill: null, pulse: false },
            ]);
        });

        it("uses hours instead of minutes past 59m in both step pills and total detail", () => {
            const model = buildHeaderRail({
                mode: "running",
                steps: [
                    { id: "a", label: "A" },
                    { id: "b", label: "B" },
                ],
                currentId: "b",
                completedIds: ["a"],
                stepDurationsMs: { a: 3_661_000 },
                currentElapsedMs: 3_600_000,
                totalElapsedMs: 7_261_000,
                round: 1,
            });

            expect(model.detail).toBe("2h 1m 1s total");
            expect(model.detail).not.toContain("121m");
            expect(model.steps[0]?.pill).toEqual(["1h", "1m", "1s"]);
            expect(model.steps[1]?.pill).toEqual(["1h", "0m", "0s"]);
        });

        it("follows current round on loop-back so steps after currentId are pending even if in completedIds", () => {
            const model = buildHeaderRail({
                mode: "running",
                steps: SAMPLE_STEPS,
                currentId: "build",
                completedIds: ["spec", "build", "test", "verify"],
                stepDurationsMs: {
                    spec: 12_000,
                    build: 30_000,
                    test: 45_000,
                    verify: 15_000,
                },
                currentElapsedMs: 5_000,
                totalElapsedMs: 107_000,
                round: 2,
                activity: "Fixing build",
            });

            expect(model.steps).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: ["12s"], pulse: false },
                { id: "build", label: "Build", state: "active", pill: ["5s"], pulse: true },
                { id: "test", label: "Test", state: "pending", pill: null, pulse: false },
                { id: "verify", label: "Verify", state: "pending", pill: null, pulse: false },
            ]);
        });
    });

    describe("waiting mode", () => {
        it("renders 'Waiting on you', waitingDetail, held pill starting with '❚❚', no pulsing steps, and waiting actions", () => {
            const model = buildHeaderRail({
                mode: "waiting",
                steps: SAMPLE_STEPS,
                currentId: "verify",
                completedIds: ["spec", "build", "test"],
                stepDurationsMs: {
                    spec: 10_000,
                    build: 20_000,
                    test: 30_000,
                },
                currentElapsedMs: 3_661_000,
                waitingDetail: "Behavior needs an answer",
                waitingCount: 1,
            });

            expect(model.headline).toBe("Waiting on you");
            expect(model.detail).toBe("Behavior needs an answer");
            expect(model.actions).toEqual(["answer", "viewFlow", "reset", "stop"] satisfies RailAction[]);
            expect(model.steps).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: ["10s"], pulse: false },
                { id: "build", label: "Build", state: "done", pill: ["20s"], pulse: false },
                { id: "test", label: "Test", state: "done", pill: ["30s"], pulse: false },
                {
                    id: "verify",
                    label: "Verify",
                    state: "waiting",
                    pill: ["❚❚", "1h", "1m", "1s"],
                    pulse: false,
                },
            ]);
            expect(model.steps.every((step) => step.pulse === false)).toBe(true);
        });

        it("includes waiting count in detail when waitingCount > 1 and keeps loop-back steps after currentId pending", () => {
            const model = buildHeaderRail({
                mode: "waiting",
                steps: SAMPLE_STEPS,
                currentId: "build",
                completedIds: ["spec", "build", "test", "verify"],
                stepDurationsMs: { spec: 5_000, test: 9_000 },
                currentElapsedMs: 90_000,
                waitingDetail: "Behavior needs an answer",
                waitingCount: 3,
            });

            expect(model.headline).toBe("Waiting on you");
            expect(model.detail).toContain("Behavior needs an answer");
            expect(model.detail).toContain("3 waiting");
            expect(model.steps).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: ["5s"], pulse: false },
                { id: "build", label: "Build", state: "waiting", pill: ["❚❚", "1m", "30s"], pulse: false },
                { id: "test", label: "Test", state: "pending", pill: null, pulse: false },
                { id: "verify", label: "Verify", state: "pending", pill: null, pulse: false },
            ]);
            expect(model.steps.every((step) => step.pulse === false)).toBe(true);
        });
    });

    describe("editing mode", () => {
        it("renders 'Editing flow', drafted change counts with singular/plural, draft steps without pills, and conditional branch action", () => {
            const withoutBranch = buildHeaderRail({
                mode: "editing",
                steps: SAMPLE_STEPS,
                draftedChanges: 1,
                hasBranch: false,
            });

            expect(withoutBranch.headline).toBe("Editing flow");
            expect(withoutBranch.detail).toBe("1 change drafted");
            expect(withoutBranch.actions).toEqual(["close", "suggest", "diff", "saveFlow"] satisfies RailAction[]);
            expect(withoutBranch.steps).toEqual([
                { id: "spec", label: "Spec", state: "draft", pill: null, pulse: false },
                { id: "build", label: "Build", state: "draft", pill: null, pulse: false },
                { id: "test", label: "Test", state: "draft", pill: null, pulse: false },
                { id: "verify", label: "Verify", state: "draft", pill: null, pulse: false },
            ]);

            const withBranch = buildHeaderRail({
                mode: "editing",
                steps: SAMPLE_STEPS,
                draftedChanges: 3,
                hasBranch: true,
            });

            expect(withBranch.headline).toBe("Editing flow");
            expect(withBranch.detail).toBe("3 changes drafted");
            expect(withBranch.actions).toEqual([
                "close",
                "suggest",
                "diff",
                "branch",
                "saveFlow",
            ] satisfies RailAction[]);

            const zeroChanges = buildHeaderRail({
                mode: "editing",
                steps: SAMPLE_STEPS,
                draftedChanges: 0,
            });
            expect(zeroChanges.detail).toBe("0 changes drafted");
            expect(zeroChanges.actions).toEqual(["close", "suggest", "diff", "saveFlow"]);
        });
    });

    describe("finished mode", () => {
        it("renders 'Run finished', total time in hours past 59m, all steps done, and optional retry action", () => {
            const baseInput: HeaderRailInput = {
                mode: "finished",
                steps: SAMPLE_STEPS,
                stepDurationsMs: {
                    spec: 10_000,
                    build: 20_000,
                    test: 3_600_000,
                },
                totalElapsedMs: 3_661_000,
            };

            const withoutRetry = buildHeaderRail(baseInput);
            expect(withoutRetry.headline).toBe("Run finished");
            expect(withoutRetry.detail).toContain("1h 1m 1s");
            expect(withoutRetry.detail).not.toContain("61m");
            expect(withoutRetry.actions).toEqual(["viewFlow", "reset"] satisfies RailAction[]);
            expect(withoutRetry.steps).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: ["10s"], pulse: false },
                { id: "build", label: "Build", state: "done", pill: ["20s"], pulse: false },
                { id: "test", label: "Test", state: "done", pill: ["1h", "0m", "0s"], pulse: false },
                { id: "verify", label: "Verify", state: "done", pill: null, pulse: false },
            ]);

            const withRetry = buildHeaderRail({ ...baseInput, canRetry: true });
            expect(withRetry.actions).toEqual(["viewFlow", "reset", "retry"] satisfies RailAction[]);
        });
    });

    describe("stopped and failed modes", () => {
        it.each([
            ["stopped", "Run stopped", "stopped"] as const,
            ["failed", "Run failed", "failed"] as const,
        ])("handles %s mode with earlier done, ended step %s without pulse, later pending, and optional retry", (
            mode,
            expectedHeadline,
            expectedStepState: RailStepState,
        ) => {
            const base = buildHeaderRail({
                mode,
                steps: SAMPLE_STEPS,
                currentId: "verify",
                completedIds: ["spec", "build", "test"],
                stepDurationsMs: {
                    spec: 15_000,
                    build: 60_000,
                    test: 45_000,
                },
            });

            expect(base.headline).toBe(expectedHeadline);
            expect(base.detail).toContain("Verify");
            expect(base.actions).toEqual(["viewFlow", "reset"] satisfies RailAction[]);
            expect(base.steps.slice(0, 3)).toEqual([
                { id: "spec", label: "Spec", state: "done", pill: ["15s"], pulse: false },
                { id: "build", label: "Build", state: "done", pill: ["1m", "0s"], pulse: false },
                { id: "test", label: "Test", state: "done", pill: ["45s"], pulse: false },
            ]);
            expect(base.steps[3]?.id).toBe("verify");
            expect(base.steps[3]?.label).toBe("Verify");
            expect(base.steps[3]?.state).toBe(expectedStepState);
            expect(base.steps.every((step) => step.pulse === false)).toBe(true);

            const loopedBack = buildHeaderRail({
                mode,
                steps: SAMPLE_STEPS,
                currentId: "build",
                completedIds: ["spec", "build", "test", "verify"],
                stepDurationsMs: { spec: 15_000, test: 45_000 },
                canRetry: true,
            });

            expect(loopedBack.detail).toContain("Build");
            expect(loopedBack.actions).toEqual(["viewFlow", "reset", "retry"] satisfies RailAction[]);
            expect(loopedBack.steps[0]).toEqual({
                id: "spec",
                label: "Spec",
                state: "done",
                pill: ["15s"],
                pulse: false,
            });
            expect(loopedBack.steps[1]?.state).toBe(expectedStepState);
            expect(loopedBack.steps[1]?.pulse).toBe(false);
            expect(loopedBack.steps.slice(2)).toEqual([
                { id: "test", label: "Test", state: "pending", pill: null, pulse: false },
                { id: "verify", label: "Verify", state: "pending", pill: null, pulse: false },
            ]);
        });
    });

    it("does not mutate input arrays or records", () => {
        const steps = [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
        ];
        const completedIds = ["a"];
        const stepDurationsMs = { a: 5_000 };

        buildHeaderRail({
            mode: "running",
            steps,
            currentId: "b",
            completedIds,
            stepDurationsMs,
            currentElapsedMs: 2_000,
        });

        expect(steps).toEqual([
            { id: "a", label: "A" },
            { id: "b", label: "B" },
        ]);
        expect(completedIds).toEqual(["a"]);
        expect(stepDurationsMs).toEqual({ a: 5_000 });
    });
});

describe("aggregateStepState", () => {
    it("returns 'waiting' when any agent is waiting regardless of other agent states", () => {
        expect(aggregateStepState(["waiting"])).toBe("waiting");
        expect(aggregateStepState(["done", "running", "waiting", "pending"])).toBe("waiting");
        expect(aggregateStepState(["running", "waiting"])).toBe("waiting");
    });

    it("returns 'active' when no agent is waiting and at least one is running", () => {
        expect(aggregateStepState(["running"])).toBe("active");
        expect(aggregateStepState(["done", "running", "pending"])).toBe("active");
        expect(aggregateStepState(["pending", "running"])).toBe("active");
    });

    it("returns 'done' when all agents are done", () => {
        expect(aggregateStepState(["done"])).toBe("done");
        expect(aggregateStepState(["done", "done", "done"])).toBe("done");
    });

    it("returns 'pending' when no agent is waiting or running and not all are done", () => {
        expect(aggregateStepState(["pending"])).toBe("pending");
        expect(aggregateStepState(["done", "pending"])).toBe("pending");
        expect(aggregateStepState(["pending", "done", "pending"])).toBe("pending");
    });
});

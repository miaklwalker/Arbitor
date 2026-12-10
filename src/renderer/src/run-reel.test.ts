import { afterEach, describe, expect, it, vi } from "vitest";
import type { StageKey } from "#shared/contract.ts";
import type { ReplayEvent, ReplaySnapshot } from "#shared/history.ts";
import { formatDuration } from "./run-duration.ts";
import {
    buildReelFrames,
    reelProgress,
    reelStageLabels,
    reelTotalMs,
    runMeta,
    scrubIndex,
    stageSegments,
    type StageSegment,
} from "./run-reel.ts";

const BASE = 1_700_000_000_000;

function snapshotData(stage: StageKey, status = "running"): ReplaySnapshot {
    return {
        stage,
        iteration: 1,
        stageConfigs: {} as ReplaySnapshot["stageConfigs"],
        designModels: [],
        parallelNodes: [],
        lit: [],
        status,
        runs: [],
    };
}

function snap(offset: number, stage: StageKey, status?: string): ReplayEvent {
    return { kind: "snapshot", at: BASE + offset, data: snapshotData(stage, status) };
}

function flow(offset: number): ReplayEvent {
    return { kind: "flow", at: BASE + offset, data: { kind: "return" } };
}

function segmentsOf(events: ReplayEvent[]): StageSegment[] {
    return stageSegments(buildReelFrames(events));
}

/** idea 0-2000, design 2000-6000, spec 6000-10000 */
const threeStages = () => segmentsOf([snap(0, "idea"), snap(2000, "design"), snap(6000, "spec"), snap(10_000, "spec")]);

describe("buildReelFrames", () => {
    it("returns no frames for empty input or input without a snapshot", () => {
        expect(buildReelFrames([])).toEqual([]);
        expect(buildReelFrames([flow(0), flow(1000)])).toEqual([]);
    });

    it("drops events before the first snapshot", () => {
        const first = snap(500, "idea");
        const frames = buildReelFrames([flow(0), flow(100), first]);

        expect(frames.map((frame) => frame.event)).toEqual([first]);
    });

    it("carries the most recent snapshot onto each later event, in order", () => {
        const events = [snap(0, "idea"), flow(100), snap(200, "design", "waiting"), flow(300), flow(400)];
        const frames = buildReelFrames(events);

        expect(frames.map((frame) => frame.event)).toEqual(events);
        expect(frames.map((frame) => frame.snapshot.stage)).toEqual(["idea", "idea", "design", "design", "design"]);
        expect(frames.map((frame) => frame.snapshot.status)).toEqual(["running", "running", "waiting", "waiting", "waiting"]);
    });
});

describe("reelStageLabels", () => {
    it("names every stage", () => {
        expect(reelStageLabels).toEqual({
            idea: "Idea",
            design: "Design",
            spec: "Behavior",
            parallel: "Build & Test",
            verify: "Verify",
            review: "Review",
        });
    });
});

describe("stageSegments", () => {
    it("returns [] for no frames", () => {
        expect(stageSegments([])).toEqual([]);
    });

    it("merges consecutive frames of one stage, ending each segment where the next starts", () => {
        const segments = segmentsOf([snap(0, "idea"), flow(500), snap(2000, "design"), snap(3000, "design"), flow(7000)]);

        expect(segments).toEqual([
            { stage: "idea", label: "Idea", startIndex: 0, endIndex: 1, startMs: 0, endMs: 2000 },
            { stage: "design", label: "Design", startIndex: 2, endIndex: 4, startMs: 2000, endMs: 7000 },
        ]);
    });

    it("replays custom stages while the feature stays in the same built-in stage", () => {
        const stages = [
            { id: "draft", title: "First draft", kind: "agent" },
            { id: "feedback", title: "Your feedback", kind: "user" },
            { id: "polish", title: "Final polish", kind: "agent" },
        ] as const;
        const frame = (offset: number, completedIds: string[], currentId?: string): ReplayEvent => ({
            kind: "snapshot", at: BASE + offset,
            data: { ...snapshotData("idea"), flowGraph: { key: "run", title: "Website copy", stages, completedIds, currentId } },
        });
        const segments = segmentsOf([
            frame(0, [], "draft"),
            frame(2000, ["draft"], "feedback"),
            frame(4000, ["draft", "feedback"], "polish"),
            frame(6000, ["draft", "feedback", "polish"]),
        ]);
        expect(segments.map(({ label }) => label)).toEqual(["First draft", "Your feedback", "Final polish"]);
    });

    it("includes only the stages a stopped run reached", () => {
        const segments = segmentsOf([snap(0, "idea"), snap(1000, "design"), snap(2000, "spec", "failed")]);

        expect(segments.map((segment) => segment.stage)).toEqual(["idea", "design", "spec"]);
    });

    it("starts a new segment when a loop-back revisits a stage", () => {
        const segments = segmentsOf([
            snap(0, "parallel"),
            snap(1000, "verify"),
            snap(3000, "parallel"),
            snap(6000, "verify"),
            flow(7000),
        ]);

        expect(segments.map((segment) => segment.label)).toEqual(["Build & Test", "Verify", "Build & Test", "Verify"]);
        expect(segments.map((segment) => [segment.startMs, segment.endMs])).toEqual([
            [0, 1000],
            [1000, 3000],
            [3000, 6000],
            [6000, 7000],
        ]);
    });
});

describe("reelTotalMs", () => {
    it("is 0 with fewer than two frames", () => {
        expect(reelTotalMs([])).toBe(0);
        expect(reelTotalMs(buildReelFrames([snap(5000, "idea")]))).toBe(0);
    });

    it("measures from the first frame to the last, ignoring dropped leading events", () => {
        const frames = buildReelFrames([flow(0), snap(1000, "idea"), flow(4000), snap(9000, "review")]);

        expect(reelTotalMs(frames)).toBe(8000);
    });

    it("formats an hour-long run with an hours unit", () => {
        const frames = buildReelFrames([snap(0, "idea"), snap(3_852_000, "review")]);

        expect(formatDuration(reelTotalMs(frames))).toBe("1h 4m 12s");
    });
});

describe("reelProgress", () => {
    it.each([0, -500])("shows nothing filled or active at elapsed %i", (elapsed) => {
        expect(reelProgress(threeStages(), elapsed)).toEqual({ fills: [0, 0, 0], active: null });
    });

    it.each([10_000, 25_000])("fills everything with nothing active at elapsed %i", (elapsed) => {
        expect(reelProgress(threeStages(), elapsed)).toEqual({ fills: [1, 1, 1], active: null });
    });

    it("fills prior segments, the containing one proportionally, and leaves later ones empty", () => {
        expect(reelProgress(threeStages(), 500)).toEqual({ fills: [0.25, 0, 0], active: 0 });
        expect(reelProgress(threeStages(), 3000)).toEqual({ fills: [1, 0.25, 0], active: 1 });
        expect(reelProgress(threeStages(), 8000)).toEqual({ fills: [1, 1, 0.5], active: 2 });
    });

    it("treats a zero-length segment as full once its start is reached", () => {
        const segments = segmentsOf([snap(0, "idea"), snap(2000, "design"), snap(2000, "spec"), snap(4000, "spec")]);

        expect(reelProgress(segments, 1000).fills).toEqual([0.5, 0, 0]);
        expect(reelProgress(segments, 2000).fills.slice(0, 2)).toEqual([1, 1]);
        expect(reelProgress(segments, 3000)).toEqual({ fills: [1, 1, 0.5], active: 2 });
    });

    it("handles no segments", () => {
        expect(reelProgress([], 1000).fills).toEqual([]);
        expect(reelProgress([], 1000).active).toBeNull();
    });
});

describe("scrubIndex", () => {
    function scrub(events: ReplayEvent[], segment: number): number {
        const frames = buildReelFrames(events);
        return scrubIndex(frames, stageSegments(frames)[segment]!);
    }

    it("picks the frame closest to the segment midpoint", () => {
        const events = [snap(0, "idea"), snap(1000, "design"), flow(1500), flow(4800), flow(8000), snap(11_000, "spec")];

        // design spans 1000-11000, so the midpoint is 6000
        expect(scrub(events, 1)).toBe(3);
    });

    it("breaks ties toward the lower index", () => {
        const events = [snap(0, "idea"), flow(3000), flow(7000), snap(10_000, "design")];

        expect(scrub(events, 0)).toBe(1);
    });

    it("stays inside the segment even when a neighbouring stage's frame is nearer the midpoint", () => {
        const events = [snap(0, "idea"), flow(100), snap(10_000, "design"), flow(10_100)];

        expect(scrub(events, 0)).toBe(1);
    });

    it("returns the only frame of a single-frame segment", () => {
        const events = [snap(0, "idea"), snap(1000, "design"), snap(9000, "spec")];

        expect(scrub(events, 1)).toBe(1);
        expect(scrub(events, 2)).toBe(2);
    });
});

describe("runMeta", () => {
    const at = (year: number, month: number, day: number, hour = 12, minute = 0) =>
        new Date(year, month, day, hour, minute).getTime();
    const now = at(2026, 5, 15);

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("reports merged runs without a stage", () => {
        expect(runMeta("merged", "review", at(2026, 5, 15, 9), now)).toBe("Merged · Today");
    });

    it.each(["failed", "abandoned"])("reports where a %s run stopped", (status) => {
        expect(runMeta(status, "verify", at(2026, 5, 14), now)).toBe("Stopped at Verify · Yesterday");
        expect(runMeta(status, "spec", now, now)).toBe("Stopped at Behavior · Today");
    });

    it("falls back to the raw stage when it has no label", () => {
        expect(runMeta("failed", "mystery", now, now)).toBe("Stopped at mystery · Today");
    });

    it("capitalizes any other status", () => {
        expect(runMeta("running", "parallel", now, now)).toBe("Running · Today");
        expect(runMeta("waiting", "design", at(2026, 5, 14), now)).toBe("Waiting · Yesterday");
    });

    it("uses local calendar days, not 24-hour windows", () => {
        const justAfterMidnight = at(2026, 0, 1, 0, 30);

        expect(runMeta("merged", "review", at(2026, 0, 1, 0, 0), justAfterMidnight)).toBe("Merged · Today");
        expect(runMeta("merged", "review", at(2025, 11, 31, 23, 30), justAfterMidnight)).toBe("Merged · Yesterday");
        expect(runMeta("merged", "review", at(2025, 11, 31, 0, 0), justAfterMidnight)).toBe("Merged · Yesterday");
    });

    it("finds yesterday across a 25-hour daylight-saving day", () => {
        vi.stubEnv("TZ", "America/New_York");

        expect(runMeta("merged", "review", at(2026, 9, 31), at(2026, 10, 1, 23, 30))).toBe("Merged · Yesterday");
    });

    it("shows the locale date for anything older", () => {
        const startedAt = at(2026, 5, 13, 23, 59);

        expect(runMeta("merged", "review", startedAt, now)).toBe(`Merged · ${new Date(startedAt).toLocaleDateString()}`);
    });
});

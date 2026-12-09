import { describe, expect, it } from "vitest";
import type { RunSummary } from "#shared/contract.ts";
import { formatDuration, formatRunElapsed, heldElapsedMs } from "./run-duration.ts";

type ElapsedInput = Pick<RunSummary, "active" | "startedAt" | "endedAt">;

describe("formatDuration", () => {
    it.each([
        [0, "0s"],
        [1, "0s"],
        [999, "0s"],
        [1000, "1s"],
        [8000, "8s"],
        [48_000, "48s"],
        [59_000, "59s"],
        [59_999, "59s"],
        [60_000, "1m 0s"],
        [135_000, "2m 15s"],
        [224_000, "3m 44s"],
        [3_599_000, "59m 59s"],
        [3_599_999, "59m 59s"],
        [3_600_000, "1h 0m 0s"],
        [3_661_000, "1h 1m 1s"],
        [3_854_000, "1h 4m 14s"],
        [7_200_000, "2h 0m 0s"],
        [90_061_000, "25h 1m 1s"],
    ])("formats %i ms as %s", (ms, expected) => {
        expect(formatDuration(ms)).toBe(expected);
    });

    it.each([-1, -5000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
        "clamps invalid or non-positive duration %s to 0s",
        (ms) => {
            expect(formatDuration(ms)).toBe("0s");
        },
    );
});

describe("heldElapsedMs", () => {
    it("returns full elapsed time when there are no holds", () => {
        expect(heldElapsedMs(0, 10_000, [])).toBe(10_000);
        expect(heldElapsedMs(5_000, 12_500, [])).toBe(7_500);
    });

    it("subtracts closed hold durations and resumes counting afterward", () => {
        expect(heldElapsedMs(0, 10_000, [{ start: 4_000, end: 7_000 }])).toBe(7_000);
        expect(
            heldElapsedMs(1_000, 15_000, [
                { start: 2_000, end: 4_000 },
                { start: 8_000, end: 11_000 },
            ]),
        ).toBe(9_000);
    });

    it("freezes elapsed time while an open hold (end === null) is active", () => {
        const holds = [{ start: 4_000, end: null }] as const;

        expect(heldElapsedMs(0, 4_000, holds)).toBe(4_000);
        expect(heldElapsedMs(0, 10_000, holds)).toBe(4_000);
        expect(heldElapsedMs(0, 99_000, holds)).toBe(4_000);
    });

    it("combines prior closed holds with a subsequent open hold", () => {
        const holds = [
            { start: 3_000, end: 5_000 },
            { start: 8_000, end: null },
        ] as const;

        expect(heldElapsedMs(1_000, 15_000, holds)).toBe(5_000);
    });

    it("clips holds to [startedAt, now]", () => {
        expect(heldElapsedMs(1_000, 10_000, [{ start: 500, end: 3_000 }])).toBe(7_000);
        expect(heldElapsedMs(0, 10_000, [{ start: 6_000, end: 15_000 }])).toBe(6_000);
        expect(heldElapsedMs(1_000, 5_000, [{ start: 100, end: 500 }])).toBe(4_000);
        expect(heldElapsedMs(0, 10_000, [{ start: 12_000, end: 15_000 }])).toBe(10_000);
        expect(heldElapsedMs(1_000, 5_000, [{ start: 500, end: null }])).toBe(0);
        expect(heldElapsedMs(0, 10_000, [{ start: 10_000, end: null }])).toBe(10_000);
        expect(heldElapsedMs(0, 10_000, [{ start: 12_000, end: null }])).toBe(10_000);
    });

    it("clamps elapsed time to 0 when now is at or before startedAt or held time covers the span", () => {
        expect(heldElapsedMs(10_000, 10_000, [])).toBe(0);
        expect(heldElapsedMs(10_000, 5_000, [])).toBe(0);
        expect(heldElapsedMs(10_000, 5_000, [{ start: 2_000, end: 8_000 }])).toBe(0);
        expect(heldElapsedMs(1_000, 5_000, [{ start: 0, end: 6_000 }])).toBe(0);
    });

    it("ignores zero-length holds", () => {
        expect(heldElapsedMs(0, 10_000, [{ start: 5_000, end: 5_000 }])).toBe(10_000);
    });
});

describe("formatRunElapsed", () => {
    it("calculates elapsed time from now - startedAt for active runs and advances across 1s ticks", () => {
        const activeRun: ElapsedInput = { active: true, startedAt: 10_000, endedAt: null };

        expect(formatRunElapsed(activeRun, 10_000)).toBe("0s");
        expect(formatRunElapsed(activeRun, 10_999)).toBe("0s");
        expect(formatRunElapsed(activeRun, 11_000)).toBe("1s");
        expect(formatRunElapsed(activeRun, 12_000)).toBe("2s");
        expect(formatRunElapsed(activeRun, 70_000)).toBe("1m 0s");
        expect(formatRunElapsed(activeRun, 3_671_000)).toBe("1h 1m 1s");
    });

    it("clamps active run elapsed time to 0s when now is before startedAt", () => {
        const activeRun: ElapsedInput = { active: true, startedAt: 10_000, endedAt: null };
        expect(formatRunElapsed(activeRun, 9_000)).toBe("0s");
    });

    it("calculates final duration from endedAt - startedAt for finished runs and ignores now", () => {
        const finishedRun: RunSummary = {
            runId: "run-1",
            threadId: "thread-1",
            nodeId: "p_code_t1",
            label: "Claude · Build",
            active: false,
            startedAt: 10_000,
            endedAt: 145_000,
        };

        expect(formatRunElapsed(finishedRun, 145_000)).toBe("2m 15s");
        expect(formatRunElapsed(finishedRun, 999_999)).toBe("2m 15s");
        expect(formatRunElapsed(finishedRun, 0)).toBe("2m 15s");
        expect(formatRunElapsed({ active: false, startedAt: 0, endedAt: 3_854_000 }, 0)).toBe("1h 4m 14s");
    });

    it("handles finished runs with endedAt === 0 or endedAt < startedAt", () => {
        expect(formatRunElapsed({ active: false, startedAt: 0, endedAt: 0 }, 5000)).toBe("0s");
        expect(formatRunElapsed({ active: false, startedAt: 10_000, endedAt: 5_000 }, 20_000)).toBe("0s");
    });

    it("returns null for interrupted runs (inactive with endedAt === null)", () => {
        const interruptedRun: ElapsedInput = { active: false, startedAt: 10_000, endedAt: null };
        expect(formatRunElapsed(interruptedRun, 25_000)).toBeNull();
    });
});

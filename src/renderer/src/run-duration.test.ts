import { describe, expect, it } from "vitest";
import type { RunSummary } from "#shared/contract.ts";
import { formatDuration, formatRunElapsed } from "./run-duration.ts";

type ElapsedInput = Pick<RunSummary, "active" | "startedAt" | "endedAt">;

describe("formatDuration", () => {
    it.each([
        [0, "0s"],
        [1, "0s"],
        [999, "0s"],
        [1000, "1s"],
        [8000, "8s"],
        [59_000, "59s"],
        [59_999, "59s"],
        [60_000, "1m 0s"],
        [135_000, "2m 15s"],
        [3_661_000, "61m 1s"],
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

describe("formatRunElapsed", () => {
    it("calculates elapsed time from now - startedAt for active runs and advances across 1s ticks", () => {
        const activeRun: ElapsedInput = { active: true, startedAt: 10_000, endedAt: null };

        expect(formatRunElapsed(activeRun, 10_000)).toBe("0s");
        expect(formatRunElapsed(activeRun, 10_999)).toBe("0s");
        expect(formatRunElapsed(activeRun, 11_000)).toBe("1s");
        expect(formatRunElapsed(activeRun, 12_000)).toBe("2s");
        expect(formatRunElapsed(activeRun, 70_000)).toBe("1m 0s");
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

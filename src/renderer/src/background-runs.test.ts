import { describe, expect, it } from "vitest";
import type { AgentRunRef } from "#shared/contract.ts";
import { activeBackgroundJobs } from "./background-runs.ts";

const run = (over: Partial<AgentRunRef>): AgentRunRef => ({ runId: "r", threadId: "t", nodeId: "x", label: "Opus · x", active: true, ...over });

describe("background jobs", () => {
    it("lists active runs that aren't stage nodes, from any feature, oldest first", () => {
        const jobs = activeBackgroundJobs([
            run({ runId: "a", nodeId: "d_opus", label: "Opus · design", startedAt: 1 }),
            run({ runId: "b", nodeId: "prompt-gardener", label: "Sonnet · prompt-gardener", featureId: "old", startedAt: 5_000 }),
            run({ runId: "c", nodeId: "distill-taste", label: "Opus · distill-taste", startedAt: 2_000 }),
            run({ runId: "d", nodeId: "taste-review", active: false, startedAt: 0 }),
            run({ runId: "e", nodeId: "p_split", label: "Opus · split", startedAt: 0 }),
            run({ runId: "f", nodeId: "workflow:copy", label: "Haiku · Copy review", startedAt: 3_000 }),
        ], 65_000);
        expect(jobs.map((j) => [j.runId, j.name, j.model, j.elapsed])).toEqual([
            ["c", "Learning your taste", "Opus", "1m 3s"],
            ["f", "Copy review", "Haiku", "1m 2s"],
            ["b", "Prompt gardener", "Sonnet", "1m 0s"],
        ]);
        expect(jobs[2]?.featureId).toBe("old");
    });
});

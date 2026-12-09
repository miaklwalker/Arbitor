import { describe, expect, it } from "vitest";
import type { VerifyState, VerifyTaskState } from "#shared/contract.ts";
import { fixingNodeIds, verifyLabel } from "./verify-view.ts";

const task = (over: Partial<VerifyTaskState>): VerifyTaskState => ({ taskId: "t1", title: "T", status: "verifying", round: 1, maxRounds: 3, fixing: [], ...over });
const state = (...tasks: VerifyTaskState[]): VerifyState => ({ tasks, rounds: [] });

describe("verify view", () => {
    it("names the rejected track nodes and extra stage nodes", () => {
        expect(fixingNodeIds(state(task({ fixing: ["code", "test"] }), task({ taskId: "t2", fixing: ["test"] })))).toEqual(["p_code_t1", "p_test_t1", "p_test_t2"]);
        expect(fixingNodeIds(state(), ["d_carbon"])).toEqual(["d_carbon"]);
        expect(fixingNodeIds(undefined)).toEqual([]);
    });
    it("labels the loop", () => {
        expect(verifyLabel(state(task({ round: 0, status: "running" })))).toBeNull();
        expect(verifyLabel(state(task({ round: 2 })))).toBe("round 2/3");
        expect(verifyLabel(state(task({ round: 1, status: "running", fixing: ["code"] })))).toBe("sent back · round 1/3");
        expect(verifyLabel(state(task({ round: 2, status: "done" })))).toBe("passed");
    });
});

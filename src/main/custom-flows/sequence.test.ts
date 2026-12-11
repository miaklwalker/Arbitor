import { describe, expect, it } from "vitest";
import type { CustomFlowOutput, CustomFlowStage } from "#shared/custom-flows.ts";
import { runStageSequence } from "./sequence.ts";

const stages: CustomFlowStage[] = [
    { kind: "arena", id: "angles", title: "Angles", role: "Writer", instructions: "Angle it.", output: "A note", contestants: 2, pick: "user", question: "Which angle?", inputs: [{ kind: "stage", stageId: "spec" }] },
    { kind: "agent", id: "risk", title: "Risk pass", role: "Reviewer", instructions: "Find risks.", output: "Risks", inputs: [{ kind: "stage", stageId: "angles" }] },
    { kind: "check", id: "gate", title: "Gate", role: "Lead", instructions: "Good enough?", sendBackTo: "risk", maxRounds: 1, inputs: [{ kind: "stage", stageId: "risk" }] },
];
const all: CustomFlowStage[] = [{ kind: "builtin", id: "spec", title: "Behavior", inputs: [] }, ...stages];

describe("stages added to the UI Build pipeline", () => {
    it("run with built-in artifacts as inputs, ask you to pick, and loop a failing check within themselves", async () => {
        const asked: string[] = [];
        const saved: Record<string, CustomFlowOutput | null> = {};
        let checks = 0;
        const result = await runStageSequence({
            stages, all, request: "Add dark mode",
            known: { spec: { title: "Behavior", output: { kind: "agent", markdown: "THE SPEC", modelKey: "Opus" } } },
            saved: {},
            execute: async (call) => {
                if (call.kind === "check") return { markdown: ++checks === 1 ? "FAIL\nMore risks." : "PASS", modelKey: "Opus" };
                return { markdown: `${call.stageId}:${call.inputs.map(({ text }) => text).join("|")}`, modelKey: "Sonnet" };
            },
            ask: async (question, card) => {
                asked.push(`${question} ${card?.choices?.join(",")}`);
                return "Option 2";
            },
            signal: new AbortController().signal,
            onOutput: (id, output) => { saved[id] = output; },
        });
        expect(asked).toEqual(["Which angle? Option 1,Option 2"]);
        expect(result?.angles).toMatchObject({ kind: "arena", chosen: 1 });
        expect((result?.angles as { candidates: { markdown: string }[] }).candidates[0]?.markdown).toBe("angles:THE SPEC");
        expect(result?.risk).toMatchObject({ markdown: "risk:angles:THE SPEC|FAIL\nMore risks." });
        expect(result?.gate).toMatchObject({ passed: true, round: 2 });
        expect(saved.gate).toMatchObject({ passed: true });
    });

    it("skips stages finished in an earlier attempt and stops when you withdraw a question", async () => {
        const calls: string[] = [];
        const result = await runStageSequence({
            stages, all, request: "x",
            known: { spec: { title: "Behavior", output: { kind: "agent", markdown: "S", modelKey: "Opus" } } },
            saved: { angles: { kind: "arena", candidates: [{ markdown: "a", modelKey: "A" }, { markdown: "b", modelKey: "B" }], chosen: null } },
            execute: async (call) => { calls.push(call.stageId); return { markdown: "x", modelKey: "M" }; },
            ask: async () => "",
            signal: new AbortController().signal,
            onOutput: () => {},
        });
        expect(result).toBeNull();
        expect(calls).toEqual([]);
    });
});

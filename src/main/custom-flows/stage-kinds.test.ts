import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CustomFlowDraft, CustomFlowStage } from "#shared/custom-flows.ts";
import { openDb } from "../db/client.ts";
import { type CustomFlowAgentCall, createCustomFlowRunner, createCustomFlowStore, finalMarkdown } from "./index.ts";
import { checkPassed, pickedOption } from "./runner.ts";

const agent = (id: string, inputs: CustomFlowStage["inputs"]): CustomFlowStage =>
    ({ kind: "agent", id, title: id, role: "Writer", instructions: "Do it.", output: "Text", inputs });

/** Answers every call at once; `reply` decides the text by call. */
function setup(stages: CustomFlowStage[], reply: (call: CustomFlowAgentCall, calls: CustomFlowAgentCall[]) => string = (call) => `${call.kind}:${call.stageId}:${call.slot?.lane ?? call.slot?.index ?? ""}`) {
    const store = createCustomFlowStore(openDb(":memory:", path.resolve("drizzle")));
    const { flowId } = store.approve({ name: "Kinds", description: "Every kind", stages } satisfies CustomFlowDraft);
    const calls: CustomFlowAgentCall[] = [];
    const sendBacks: string[] = [];
    const runner = createCustomFlowRunner({
        store,
        execute: async (call) => {
            calls.push(call);
            return { markdown: reply(call, calls), modelKey: ["Opus", "Sonnet", "Hydrogen", "GPT"][call.slot?.index ?? 0]! };
        },
        onSendBack: (_, from, to) => sendBacks.push(`${from}>${to}`),
    });
    return { runner, calls, sendBacks, flowId };
}

describe("arena, split and check stages", () => {
    it("runs arena contestants in parallel, waits for your pick, and passes on only the chosen one", async () => {
        const { runner, calls, flowId } = setup([
            { kind: "arena", id: "ideas", title: "Ideas", role: "Inventor", instructions: "Solve it.", output: "A solution", contestants: 3, pick: "user", question: "Which do you like best?", inputs: [{ kind: "request" }] },
            agent("use", [{ kind: "stage", stageId: "ideas" }]),
            agent("all", [{ kind: "stage", stageId: "ideas", take: "all" }]),
        ]);
        const waiting = await runner.start({ flowId, request: "Problem" });
        expect(calls.map(({ kind, slot }) => `${kind}${slot?.index}`)).toEqual(["arena0", "arena1", "arena2"]);
        expect(waiting.state.kind).toBe("waiting");
        const prompt = runner.prompt(waiting.id);
        expect(prompt?.card?.choices).toEqual(["Option 1", "Option 2", "Option 3"]);
        expect(prompt?.inputs.map(({ text }) => text)).toEqual(["arena:ideas:0", "arena:ideas:1", "arena:ideas:2"]);

        await expect(runner.answer(waiting.id, prompt!.promptId, "the purple one")).rejects.toThrow("Pick one of the options.");
        const { run } = await runner.answer(waiting.id, prompt!.promptId, "Option 2");
        expect(run.state.kind).toBe("completed");
        expect(calls.find(({ stageId }) => stageId === "use")?.inputs[0]?.text).toBe("arena:ideas:1");
        expect(calls.find(({ stageId }) => stageId === "all")?.inputs[0]?.text).toContain("### Option 2 (chosen)");
    });

    it("lets a judge pick an arena's winner", async () => {
        const { runner, calls, flowId } = setup([
            { kind: "arena", id: "ideas", title: "Ideas", role: "Inventor", instructions: "Solve it.", output: "A solution", contestants: 2, pick: "judge", question: "Which?", criteria: "Boldness", inputs: [{ kind: "request" }] },
            agent("use", [{ kind: "stage", stageId: "ideas" }]),
        ], (call) => call.kind === "judge" ? "Option 2\nIt is bolder." : `${call.kind}:${call.slot?.index ?? ""}`);
        const run = await runner.start({ flowId, request: "Problem" });
        expect(run.state.kind).toBe("completed");
        const judge = calls.find(({ kind }) => kind === "judge");
        expect(judge?.instructions).toContain("Boldness");
        expect(judge?.inputs.map(({ label }) => label)).toEqual(["Original request", "Option 1", "Option 2"]);
        expect(calls.at(-1)?.inputs[0]?.text).toBe("arena:1");
        expect(run.outputs.ideas).toMatchObject({ kind: "arena", chosen: 1 });
    });

    it("runs split lanes in parallel, each with its own brief, and passes their work on together", async () => {
        const { runner, calls, flowId } = setup([
            {
                kind: "split", id: "monks", title: "Monks", output: "An argument", inputs: [{ kind: "request" }],
                lanes: [
                    { id: "for", title: "For", role: "Believer", instructions: "Argue for it." },
                    { id: "against", title: "Against", role: "Believer", instructions: "Argue against it." },
                ],
            },
            agent("judge", [{ kind: "stage", stageId: "monks" }]),
        ]);
        const run = await runner.start({ flowId, request: "Topic" });
        const lanes = calls.filter(({ kind }) => kind === "split");
        expect(lanes.map(({ instructions, slot }) => `${slot?.lane}:${instructions}`)).toEqual(["for:Argue for it.", "against:Argue against it."]);
        expect(calls.at(-1)?.inputs[0]?.text).toBe("## For\n\nsplit:monks:for\n\n## Against\n\nsplit:monks:against");
        expect(finalMarkdown(run)).toBe("agent:judge:");
    });

    it("sends work back from a failing check with its findings, then goes on once it passes", async () => {
        const { runner, calls, sendBacks, flowId } = setup([
            agent("draft", [{ kind: "request" }]),
            agent("tighten", [{ kind: "stage", stageId: "draft" }]),
            { kind: "check", id: "chief", title: "Copy chief", role: "Editor", instructions: "Does it meet the brief?", sendBackTo: "draft", maxRounds: 2, inputs: [{ kind: "stage", stageId: "tighten" }] },
            agent("final", [{ kind: "stage", stageId: "tighten" }, { kind: "stage", stageId: "chief" }]),
        ], (call, all) => call.kind === "check"
            ? (all.filter(({ kind }) => kind === "check").length < 2 ? "FAIL\nThe headline is vague." : "PASS\nGood.")
            : `${call.stageId}`);
        const run = await runner.start({ flowId, request: "Copy" });
        expect(calls.map(({ stageId }) => stageId)).toEqual(["draft", "tighten", "chief", "draft", "tighten", "chief", "final"]);
        expect(sendBacks).toEqual(["chief>draft"]);
        const redo = calls[3]!;
        expect(redo.inputs.at(-1)).toMatchObject({ label: "Copy chief: what must change (round 1)", text: "FAIL\nThe headline is vague." });
        expect(calls[4]!.inputs.some(({ label }) => label.startsWith("Copy chief"))).toBe(false);
        expect(run.outputs.chief).toMatchObject({ kind: "check", passed: true, round: 2 });
        expect(run.state.kind).toBe("completed");
    });

    it("goes on with the findings attached when a check runs out of send-backs", async () => {
        const { runner, calls, sendBacks, flowId } = setup([
            agent("draft", [{ kind: "request" }]),
            { kind: "check", id: "chief", title: "Chief", role: "Editor", instructions: "Check.", sendBackTo: "draft", maxRounds: 1, inputs: [{ kind: "stage", stageId: "draft" }] },
            agent("final", [{ kind: "stage", stageId: "chief" }]),
        ], (call) => call.kind === "check" ? "FAIL\nStill vague." : call.stageId);
        const run = await runner.start({ flowId, request: "Copy" });
        expect(calls.map(({ stageId }) => stageId)).toEqual(["draft", "chief", "draft", "chief", "final"]);
        expect(sendBacks).toHaveLength(1);
        expect(run.outputs.chief).toMatchObject({ passed: false, exhausted: true, round: 2 });
        expect(run.state.kind).toBe("completed");
    });

    it("reads verdicts and picks strictly", () => {
        expect(checkPassed("PASS\nok")).toBe(true);
        expect(checkPassed("**PASS**")).toBe(true);
        expect(checkPassed("It would pass if...")).toBe(false);
        expect(checkPassed("FAIL")).toBe(false);
        expect(pickedOption("Option 3", 3)).toBe(2);
        expect(pickedOption("2 — the bold one", 3)).toBe(1);
        expect(pickedOption("Option 4", 3)).toBeNull();
        expect(pickedOption("none", 3)).toBeNull();
    });
});

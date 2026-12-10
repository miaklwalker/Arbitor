import { describe, expect, it } from "vitest";
import type { CustomFlowDraft } from "#shared/custom-flows.ts";
import {
    acceptProposal,
    addStage,
    ask,
    canSave,
    changeCount,
    discardProposal,
    draftIssues,
    moveStage,
    openFlowEditor,
    receiveReply,
    removeStage,
    saved,
    setMessage,
    setStageKind,
    stageChanges,
    startFromSeed,
    toggleFocus,
    toggleInput,
    undo,
    updateStage,
} from "./flow-editor-state.ts";

const draft: CustomFlowDraft = {
    name: "Blog post",
    description: "Write a post.",
    stages: [
        { id: "outline", kind: "agent", title: "Outline", inputs: [{ kind: "request" }], role: "Editor", instructions: "Outline it.", output: "An outline." },
        { id: "feedback", kind: "user", title: "Feedback", inputs: [{ kind: "stage", stageId: "outline" }], question: "Anything to change?" },
        { id: "write", kind: "agent", title: "Write", inputs: [{ kind: "stage", stageId: "outline" }, { kind: "stage", stageId: "feedback" }], role: "Writer", instructions: "Write it.", output: "The post." },
    ],
};

const open = () => openFlowEditor({ flowId: "custom:blog", draft });

describe("flow editor state", () => {
    it("opens a flow unchanged and not yet savable", () => {
        const s = open();
        expect(s.selectedId).toBe("outline");
        expect(changeCount(s)).toBe(0);
        expect(draftIssues(s.draft)).toEqual([]);
        // Nothing to save until something changes.
        expect(canSave(s)).toBe(false);
    });

    it("adds a stage fed by the one before it, selects it, and counts it as a change", () => {
        const s = addStage(open(), 1, "agent");
        const added = s.draft?.stages[1];
        expect(added).toMatchObject({ kind: "agent", inputs: [{ kind: "stage", stageId: "outline" }] });
        expect(s.selectedId).toBe(added?.id);
        expect(stageChanges(s.base, s.draft!).get(added!.id)).toBe("added");
        // A new agent stage needs instructions before the flow can be saved.
        expect(draftIssues(s.draft).join("\n")).toMatch(/New stage · instructions/);
        expect(canSave(s)).toBe(false);
        const filled = updateStage(s, added!.id, { instructions: "Fact-check the outline." });
        expect(canSave(filled)).toBe(true);
    });

    it("removes a stage along with every input that pointed at it", () => {
        const s = removeStage(open(), "feedback");
        expect(s.draft?.stages.map(({ id }) => id)).toEqual(["outline", "write"]);
        expect(s.draft?.stages[1]?.inputs).toEqual([{ kind: "stage", stageId: "outline" }]);
        expect(changeCount(s)).toBe(2); // write's inputs changed, feedback removed
    });

    it("moves a stage and drops inputs that would point forward", () => {
        const s = moveStage(open(), "write", -1);
        expect(s.draft?.stages.map(({ id }) => id)).toEqual(["outline", "write", "feedback"]);
        expect(s.draft?.stages[1]?.inputs).toEqual([{ kind: "stage", stageId: "outline" }]);
        // The last stage is now one you answer, which a flow can't end on.
        expect(draftIssues(s.draft)).toEqual(["stages: the last stage must be an agent stage"]);
    });

    it("toggles only inputs from earlier stages", () => {
        const s = toggleInput(open(), "write", { kind: "request" });
        expect(s.draft?.stages[2]?.inputs).toContainEqual({ kind: "request" });
        expect(toggleInput(s, "write", { kind: "request" }).draft?.stages[2]?.inputs).not.toContainEqual({ kind: "request" });
        expect(toggleInput(open(), "outline", { kind: "stage", stageId: "write" }).draft).toBe(draft);
    });

    it("switches a stage between an agent and you, carrying its text across", () => {
        const s = setStageKind(open(), "feedback", "agent");
        expect(s.draft?.stages[1]).toMatchObject({ kind: "agent", instructions: "Anything to change?" });
        expect(setStageKind(s, "feedback", "user").draft?.stages[1]).toMatchObject({ kind: "user", question: "Anything to change?" });
    });

    it("undoes edits in order", () => {
        const s = removeStage(addStage(open(), 0, "user"), "write");
        expect(undo(undo(s)).draft).toBe(draft);
    });

    it("sends the Architect the draft, the conversation and the stages you pointed at", () => {
        const s = setMessage(toggleFocus(open(), "feedback"), "  Make this a multiple choice  ");
        const sent = ask(s);
        expect(sent?.turn).toEqual({ draft, message: "Make this a multiple choice", conversation: [], focus: ["feedback"] });
        expect(sent?.state.conversation).toEqual([{ role: "you", text: "@Feedback Make this a multiple choice" }]);
        expect(sent?.state.pending).toBe("architect");
        expect(sent?.state.focus).toEqual([]); // pointers apply to one message
        expect(ask(sent!.state)).toBeNull(); // one message at a time
    });

    it("holds a revision until you accept it, and treats a no-change reply as an answer", () => {
        const sent = ask(setMessage(open(), "Drop the feedback step"))!.state;
        const revised = { ...draft, stages: [draft.stages[0]!, { ...draft.stages[2]!, inputs: [{ kind: "stage" as const, stageId: "outline" }] }] };
        const waiting = receiveReply(sent, { reply: "Removed Feedback.", draft: revised });
        expect(waiting.draft).toBe(draft);
        expect(waiting.proposal?.draft).toBe(revised);
        expect(waiting.conversation.at(-1)).toEqual({ role: "architect", text: "Removed Feedback." });
        expect(acceptProposal(waiting).draft).toBe(revised);
        expect(discardProposal(waiting).draft).toBe(draft);

        const answered = receiveReply(ask(setMessage(open(), "Why ask for feedback?"))!.state, { reply: "So you can steer it.", draft });
        expect(answered.proposal).toBeNull();
    });

    it("saving makes the saved draft the new baseline", () => {
        const s = saved(removeStage(open(), "feedback"), "custom:blog");
        expect(changeCount(s)).toBe(0);
        expect(s.history).toEqual([]);
    });

    it("lets a built-in flow be saved as a new flow without changes, and starts from a seed", () => {
        expect(canSave(openFlowEditor({ flowId: null, draft }))).toBe(true);
        const seeded = startFromSeed(openFlowEditor({ flowId: null, draft: null, seed: draft }));
        expect(seeded.draft).toBe(draft);
        expect(changeCount(seeded)).toBe(3);
    });
});

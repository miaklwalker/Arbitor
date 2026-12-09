import { describe, expect, it } from "vitest";
import type { Action, BehaviorItem, ModalView } from "#shared/contract.ts";
import {
    initialTriage,
    shouldAutoAdvance,
    toAnswers,
    triageCounts,
    triageReducer,
    validateSend,
} from "./behavior-answers.ts";
import type { TriageEvent } from "./behavior-answers.ts";

const modal: Extract<ModalView, { kind: "behaviorAnswers" }> = {
    kind: "behaviorAnswers",
    specModel: "review-model",
    protoName: "Review",
    items: [
        { id: "c", title: "Save a draft", description: "Keep edits locally.", category: "Editor" },
        { id: "a", title: "Send a reminder", description: "Remind the author." },
        { id: "b", title: "Archive the draft", description: "Move it out of the inbox." },
        { id: "d", title: "Restore the draft", description: "Return it to the inbox." },
    ] satisfies BehaviorItem[],
};

describe("behavior answers triage", () => {
    it("starts in focus mode on the first item with every answer unreviewed", () => {
        const state = initialTriage(modal.items);
        expect(state).toEqual({
            items: modal.items,
            index: 0,
            overview: false,
            verdicts: ["unreviewed", "unreviewed", "unreviewed", "unreviewed"],
            notes: ["", "", "", ""],
            noteError: null,
            sendError: null,
            sent: false,
        });
        expect(triageCounts(state)).toEqual({ important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: 4 });
        expect(validateSend(state)).toEqual(expect.any(String));
    });

    it("cannot submit an empty review", () => {
        const state = initialTriage([]);
        expect(triageCounts(state)).toEqual({ important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: 0 });
        expect(validateSend(state)).toEqual(expect.any(String));
        expect(toAnswers(state)).toEqual([]);
    });

    it.each([
        ["important", true],
        ["notNeeded", true],
        ["wrong", false],
    ] as const)("sets and toggles %s without moving the reducer index", (verdict, autoAdvance) => {
        const state = triageReducer(initialTriage(modal.items), { type: "next" });
        const event = { type: "verdict", verdict } as const;
        expect(shouldAutoAdvance(state, event)).toBe(autoAdvance);

        const marked = triageReducer(state, event);
        expect(marked.index).toBe(1);
        expect(marked.verdicts).toEqual(["unreviewed", verdict, "unreviewed", "unreviewed"]);
        expect(validateSend(marked)).toBeNull();
        expect(shouldAutoAdvance(marked, event)).toBe(false);

        const unmarked = triageReducer(marked, event);
        expect(unmarked.index).toBe(1);
        expect(unmarked.verdicts).toEqual(state.verdicts);
        expect(triageCounts(unmarked).triaged).toBe(0);
        expect(validateSend(unmarked)).toEqual(expect.any(String));
    });

    it("only requests auto-advance for a newly selected important or not-needed verdict before the last item", () => {
        const state = triageReducer(initialTriage(modal.items), { type: "verdict", verdict: "important" });
        expect(shouldAutoAdvance(state, { type: "verdict", verdict: "notNeeded" })).toBe(true);

        const last = triageReducer(state, { type: "jump", index: 3 });
        expect(shouldAutoAdvance(last, { type: "verdict", verdict: "important" })).toBe(false);
        expect(shouldAutoAdvance(last, { type: "verdict", verdict: "notNeeded" })).toBe(false);
        expect(shouldAutoAdvance(initialTriage([]), { type: "verdict", verdict: "important" })).toBe(false);

        const otherEvents: TriageEvent[] = [
            { type: "prev" },
            { type: "next" },
            { type: "jump", index: 2 },
            { type: "toggleOverview" },
            { type: "escape" },
            { type: "note", text: "Feedback" },
            { type: "sent" },
        ];
        for (const event of otherEvents) {
            expect(shouldAutoAdvance(state, event)).toBe(false);
        }
    });

    it("clamps step navigation at the first and last items", () => {
        const first = initialTriage(modal.items);
        expect(triageReducer(first, { type: "prev" }).index).toBe(0);

        const last = triageReducer(first, { type: "jump", index: 3 });
        expect(triageReducer(last, { type: "next" }).index).toBe(3);
        const previous = triageReducer(last, { type: "prev" });
        expect(previous.index).toBe(2);
        expect(triageReducer(previous, { type: "next" }).index).toBe(3);
    });

    it("toggles overview on the current item and exits it with Escape or a jump", () => {
        const focus = triageReducer(initialTriage(modal.items), { type: "next" });
        const overview = triageReducer(focus, { type: "toggleOverview" });
        expect(overview).toMatchObject({ overview: true, index: 1 });
        expect(triageReducer(overview, { type: "toggleOverview" })).toMatchObject({ overview: false, index: 1 });
        expect(triageReducer(overview, { type: "escape" })).toMatchObject({ overview: false, index: 1 });
        expect(triageReducer(overview, { type: "jump", index: 3 })).toMatchObject({ overview: false, index: 3 });
    });

    it.each(["wrong", "important", "notNeeded"] as const)(
        "clears note errors and preserves feedback when selecting %s on a wrong item",
        (verdict) => {
            const wrong = triageReducer(initialTriage(modal.items), { type: "verdict", verdict: "wrong" });
            const edited = triageReducer({ ...wrong, noteError: "Check feedback" }, { type: "note", text: "Keep this draft." });
            expect(edited.notes).toEqual(["Keep this draft.", "", "", ""]);
            expect(edited.noteError).toBeNull();

            const switched = triageReducer({ ...edited, noteError: "Check feedback" }, { type: "verdict", verdict });
            expect(switched.noteError).toBeNull();
            expect(switched.notes).toEqual(edited.notes);
            expect(toAnswers(switched)[0]).not.toHaveProperty("note");

            const away = triageReducer(switched, { type: "next" });
            const back = triageReducer(away, { type: "prev" });
            const restored = triageReducer(back, { type: "verdict", verdict: "wrong" });
            expect(toAnswers(restored)[0]).toEqual({ id: "c", verdict: "wrong", note: "Keep this draft." });
        },
    );

    it("accepts a wrong verdict without feedback and omits whitespace-only notes", () => {
        const wrong = triageReducer(initialTriage(modal.items), { type: "verdict", verdict: "wrong" });
        expect(validateSend(wrong)).toBeNull();
        expect(toAnswers(wrong)[0]).toEqual({ id: "c", verdict: "wrong" });

        const whitespace = triageReducer(wrong, { type: "note", text: " \t " });
        expect(validateSend(whitespace)).toBeNull();
        expect(toAnswers(whitespace)[0]).toEqual({ id: "c", verdict: "wrong" });
    });

    it("counts mixed verdicts and submits one answer per item in original order", () => {
        const events: TriageEvent[] = [
            { type: "jump", index: 2 },
            { type: "verdict", verdict: "wrong" },
            { type: "note", text: "Keep it in the inbox." },
            { type: "jump", index: 0 },
            { type: "verdict", verdict: "important" },
            { type: "next" },
            { type: "verdict", verdict: "notNeeded" },
        ];
        const state = events.reduce(triageReducer, initialTriage(modal.items));

        expect(triageCounts(state)).toEqual({ important: 1, notNeeded: 1, wrong: 1, triaged: 3, total: 4 });
        expect(validateSend(state)).toBeNull();
        const action: Extract<Action, { type: "submitBehaviorAnswers" }> = {
            type: "submitBehaviorAnswers",
            answers: toAnswers(state),
        };
        expect(action.answers).toEqual([
            { id: "c", verdict: "important" },
            { id: "a", verdict: "notNeeded" },
            { id: "b", verdict: "wrong", note: "Keep it in the inbox." },
            { id: "d", verdict: "unreviewed" },
        ]);

        const sent = triageReducer(state, { type: "sent" });
        expect(sent.sent).toBe(true);
        expect(triageCounts(sent)).toEqual(triageCounts(state));
        expect(toAnswers(sent)).toEqual(action.answers);
    });
});

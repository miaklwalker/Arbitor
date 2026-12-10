import { describe, expect, it } from "vitest";
import type { Action, BehaviorItem, ModalView } from "#shared/contract.ts";
import {
    initialTriage,
    parseSummary,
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
            fullSpec: false,
            verdicts: ["unreviewed", "unreviewed", "unreviewed", "unreviewed"],
            notes: ["", "", "", ""],
            noteError: null,
            sendError: null,
            sent: false,
        });
        expect(triageCounts(state)).toEqual({ agree: 0, important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: 4 });
        expect(validateSend(state)).toBe("Choose a verdict for at least one item before sending.");
    });

    it("cannot submit an empty review", () => {
        const state = initialTriage([]);
        expect(triageCounts(state)).toEqual({ agree: 0, important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: 0 });
        expect(validateSend(state)).toEqual(expect.any(String));
        expect(toAnswers(state)).toEqual([]);
    });

    it.each([
        ["agree", true],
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

    it("only requests auto-advance for a newly selected agree, important, or not-needed verdict before the last item", () => {
        const state = triageReducer(initialTriage(modal.items), { type: "verdict", verdict: "important" });
        expect(shouldAutoAdvance(state, { type: "verdict", verdict: "agree" })).toBe(true);

        const last = triageReducer(state, { type: "jump", index: 3 });
        expect(shouldAutoAdvance(last, { type: "verdict", verdict: "agree" })).toBe(false);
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
            { type: "toggleFullSpec" },
            { type: "reviewAgain" },
        ];
        for (const event of otherEvents) {
            expect(shouldAutoAdvance(state, event)).toBe(false);
        }
    });

    it("opens and closes the full spec on the active card", () => {
        const state = initialTriage(modal.items);
        const expanded = triageReducer(state, { type: "toggleFullSpec" });
        expect(expanded).toMatchObject({ index: 0, fullSpec: true });
        expect(triageReducer(expanded, { type: "toggleFullSpec" })).toMatchObject({ index: 0, fullSpec: false });
    });

    it.each([
        [{ type: "prev" }, 0],
        [{ type: "next" }, 2],
        [{ type: "jump", index: 3 }, 3],
    ] as const)("collapses the full spec when navigating with %j", (event, index) => {
        const active = triageReducer(initialTriage(modal.items), { type: "jump", index: 1 });
        const expanded = triageReducer(active, { type: "toggleFullSpec" });
        expect(triageReducer(expanded, event)).toMatchObject({ index, fullSpec: false });
    });

    it.each(["agree", "important", "notNeeded", "wrong"] as const)(
        "returns to the active card when applying %s from Overview",
        (verdict) => {
            const active = triageReducer(initialTriage(modal.items), { type: "jump", index: 1 });
            const overview = triageReducer(active, { type: "toggleOverview" });
            const marked = triageReducer(overview, { type: "verdict", verdict });
            expect(marked).toMatchObject({
                overview: false,
                index: 1,
                verdicts: ["unreviewed", verdict, "unreviewed", "unreviewed"],
            });
        },
    );

    it("can submit a partial review with Agree as the only verdict", () => {
        const state = triageReducer(initialTriage(modal.items), { type: "verdict", verdict: "agree" });
        expect(validateSend(state)).toBeNull();
        expect(triageCounts(state)).toEqual({ agree: 1, important: 0, notNeeded: 0, wrong: 0, triaged: 1, total: 4 });
        expect(toAnswers(state)).toEqual([
            { id: "c", verdict: "agree" },
            { id: "a", verdict: "unreviewed" },
            { id: "b", verdict: "unreviewed" },
            { id: "d", verdict: "unreviewed" },
        ]);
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

    it.each(["wrong", "agree", "important", "notNeeded"] as const)(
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
            { type: "jump", index: 3 },
            { type: "verdict", verdict: "agree" },
        ];
        const state = events.reduce(triageReducer, initialTriage(modal.items));

        expect(triageCounts(state)).toEqual({ agree: 1, important: 1, notNeeded: 1, wrong: 1, triaged: 4, total: 4 });
        expect(validateSend(state)).toBeNull();
        const action: Extract<Action, { type: "submitBehaviorAnswers" }> = {
            type: "submitBehaviorAnswers",
            answers: toAnswers(state),
        };
        expect(action.answers).toEqual([
            { id: "c", verdict: "important" },
            { id: "a", verdict: "notNeeded" },
            { id: "b", verdict: "wrong", note: "Keep it in the inbox." },
            { id: "d", verdict: "agree" },
        ]);

        const sent = triageReducer(state, { type: "sent" });
        expect(sent.sent).toBe(true);
        expect(triageCounts(sent)).toEqual(triageCounts(state));
        expect(toAnswers(sent)).toEqual(action.answers);

        const reopened = triageReducer(sent, { type: "reviewAgain" });
        expect(reopened.sent).toBe(false);
        expect(reopened.verdicts).toEqual(state.verdicts);
        expect(reopened.notes).toEqual(state.notes);
        expect(toAnswers(reopened)).toEqual(action.answers);
    });
});

describe("parseSummary", () => {
    it("keeps surrounding prose and maps multiple phrases to their UI parts", () => {
        expect(parseSummary("Place the [[wordmark|mark]] left and [[run controls|run-controls]] right.")).toEqual([
            { text: "Place the " },
            { text: "wordmark", part: "mark" },
            { text: " left and " },
            { text: "run controls", part: "run-controls" },
            { text: " right." },
        ]);
    });

    it("keeps adjacent phrases separate even when they refer to the same part", () => {
        expect(parseSummary("[[Save|save]][[draft|save]]")).toEqual([
            { text: "Save", part: "save" },
            { text: "draft", part: "save" },
        ]);
    });

    it.each([
        "Keep edits locally.",
        "Place the [[wordmark|mark",
        "Place the [[wordmark]] left.",
        "Place the [[wordmark|]] left.",
        "Place the [[|mark]] left.",
    ])("keeps %j as plain text", (summary) => {
        expect(parseSummary(summary)).toEqual([{ text: summary }]);
    });

    it("preserves unclosed markup after a valid phrase", () => {
        expect(parseSummary("[[Wordmark|mark]] followed by [[unfinished")).toEqual([
            { text: "Wordmark", part: "mark" },
            { text: " followed by [[unfinished" },
        ]);
    });
});

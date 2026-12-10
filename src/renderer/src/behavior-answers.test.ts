import { describe, expect, it } from "vitest";
import type { Action, BehaviorItem, ModalView } from "#shared/contract.ts";
import {
    initialTriage,
    parseSummary,
    shouldAutoAdvance,
    targetedCount,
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
        expect(state).toMatchObject({
            items: modal.items,
            index: 0,
            overview: false,
            fullSpec: false,
            verdicts: ["unreviewed", "unreviewed", "unreviewed", "unreviewed"],
            targets: [[], [], [], []],
            sendError: null,
            sent: false,
        });
        expect(triageCounts(state)).toEqual({ agree: 0, important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: 4 });
        expect(validateSend(state)).toEqual(expect.any(String));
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
            { type: "toggleTarget", part: "save" },
            { type: "targetNote", part: "save", text: "Feedback" },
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
        expect(toAnswers(state)).toStrictEqual([{ id: "c", verdict: "agree" }]);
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

    it("accepts a wrong verdict without any target or note", () => {
        const wrong = triageReducer(initialTriage(modal.items), { type: "verdict", verdict: "wrong" });
        expect(validateSend(wrong)).toBeNull();
        expect(toAnswers(wrong)).toStrictEqual([{ id: "c", verdict: "wrong" }]);
    });

    it("counts mixed verdicts and submits one answer per item in original order", () => {
        const events: TriageEvent[] = [
            { type: "jump", index: 2 },
            { type: "verdict", verdict: "wrong" },
            { type: "toggleTarget", part: "inbox" },
            { type: "targetNote", part: "inbox", text: "Keep it in the inbox." },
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
            { id: "b", verdict: "wrong", targets: [{ part: "inbox", phrase: "inbox", note: "Keep it in the inbox." }] },
            { id: "d", verdict: "agree" },
        ]);

        const sent = triageReducer(state, { type: "sent" });
        expect(sent.sent).toBe(true);
        expect(triageCounts(sent)).toEqual(triageCounts(state));
        expect(toAnswers(sent)).toEqual(action.answers);

        const reopened = triageReducer(sent, { type: "reviewAgain" });
        expect(reopened.sent).toBe(false);
        expect(reopened.verdicts).toEqual(state.verdicts);
        expect(reopened.targets).toEqual(state.targets);
        expect(toAnswers(reopened)).toEqual(action.answers);
    });
});

describe("pointed elements", () => {
    const items: BehaviorItem[] = [
        {
            id: "save",
            title: "Save a draft",
            description: "Keep edits locally.",
            summary: "Press [[Save|save-button]] to update the [[draft badge|badge]], then [[save again|save-button]].",
        },
        { id: "send", title: "Send a reminder", description: "Remind the author.", summary: "Use [[Remind|remind]]." },
        { id: "plain", title: "Archive the draft", description: "Move it out of the inbox." },
    ];
    const run = (events: TriageEvent[]) => events.reduce(triageReducer, initialTriage(items));
    const toggle = (part: string): TriageEvent => ({ type: "toggleTarget", part });
    const note = (part: string, text: string): TriageEvent => ({ type: "targetNote", part, text });

    const saveTarget = { part: "save-button", phrase: "Save", note: "" };
    const badgeTarget = { part: "badge", phrase: "draft badge", note: "" };

    it("marks an unreviewed item Outright wrong and docks the first matching phrase", () => {
        const initial = initialTriage(items);
        const state = triageReducer(initial, toggle("save-button"));

        expect(state.targets).toEqual([[saveTarget], [], []]);
        expect(state.verdicts).toEqual(["wrong", "unreviewed", "unreviewed"]);
        expect(state.index).toBe(0);
        expect(targetedCount(state, 0)).toBe(1);
        expect(targetedCount(state, 1)).toBe(0);
        expect(triageCounts(state)).toEqual({ agree: 0, important: 0, notNeeded: 0, wrong: 1, triaged: 1, total: 3 });
        expect(validateSend(state)).toBeNull();
        expect(toAnswers(state)).toStrictEqual([
            { id: "save", verdict: "wrong", targets: [{ part: "save-button", phrase: "Save" }] },
        ]);
        expect(initial.targets).toEqual([[], [], []]);
        expect(initial.verdicts).toEqual(["unreviewed", "unreviewed", "unreviewed"]);
    });

    it.each([
        ["an X-Ray part with no linked phrase", 0, "toolbar"],
        ["an item without a summary", 2, "inbox"],
    ] as const)("uses the part id as the phrase for %s", (_label, index, part) => {
        const state = run([{ type: "jump", index }, toggle(part)]);
        expect(state.targets[index]).toEqual([{ part, phrase: part, note: "" }]);
    });

    it.each(["agree", "important", "notNeeded", "wrong"] as const)("preserves an existing %s verdict", (verdict) => {
        const marked = run([{ type: "verdict", verdict }]);
        const added = triageReducer(marked, toggle("badge"));
        expect(added.verdicts[0]).toBe(verdict);
        expect(added.targets[0]).toEqual([badgeTarget]);

        const removed = triageReducer(added, toggle("badge"));
        expect(removed.verdicts[0]).toBe(verdict);
        expect(removed.targets[0]).toEqual([]);
    });

    it.each(["agree", "important", "notNeeded", "wrong"] as const)(
        "never auto-advances on a target, whether unreviewed or marked %s",
        (verdict) => {
            expect(shouldAutoAdvance(initialTriage(items), toggle("save-button"))).toBe(false);
            expect(shouldAutoAdvance(run([{ type: "verdict", verdict }]), toggle("save-button"))).toBe(false);
        },
    );

    it("removes only the toggled target and its note, keeping the verdict through the last removal", () => {
        const both = run([toggle("save-button"), toggle("badge"), note("save-button", "Wrong label"), note("badge", "Wrong colour")]);
        expect(targetedCount(both, 0)).toBe(2);

        const one = triageReducer(both, toggle("save-button"));
        expect(one.targets[0]).toEqual([{ ...badgeTarget, note: "Wrong colour" }]);
        expect(one.verdicts[0]).toBe("wrong");

        const none = triageReducer(one, toggle("badge"));
        expect(none.targets[0]).toEqual([]);
        expect(targetedCount(none, 0)).toBe(0);
        expect(none.verdicts[0]).toBe("wrong");
        expect(toAnswers(none)).toStrictEqual([{ id: "save", verdict: "wrong" }]);

        const again = triageReducer(none, toggle("save-button"));
        expect(again.targets[0]).toEqual([saveTarget]);
    });

    it("stores note edits exactly as typed without changing the verdict", () => {
        const text = "  Show 1234 instead  ";
        const state = run([
            { type: "verdict", verdict: "agree" },
            toggle("save-button"),
            toggle("badge"),
            note("badge", text),
        ]);
        expect(state.targets[0]).toEqual([saveTarget, { ...badgeTarget, note: text }]);
        expect(state.verdicts[0]).toBe("agree");
        expect(triageReducer(state, note("badge", "")).targets[0]).toEqual([saveTarget, badgeTarget]);
    });

    it.each(["", " \t "])("omits the blank note %j when submitting", (text) => {
        const state = run([toggle("save-button"), note("save-button", text)]);
        expect(validateSend(state)).toBeNull();
        expect(toAnswers(state)).toStrictEqual([
            { id: "save", verdict: "wrong", targets: [{ part: "save-button", phrase: "Save" }] },
        ]);
    });

    it("keeps targets and notes separately for each item across verdict changes, navigation and overview", () => {
        const state = run([
            toggle("save-button"),
            note("save-button", "Press 1 or 2"),
            { type: "verdict", verdict: "important" },
            { type: "next" },
            toggle("remind"),
            note("remind", "Too early"),
            { type: "toggleOverview" },
            { type: "escape" },
            { type: "jump", index: 2 },
            { type: "prev" },
            { type: "prev" },
        ]);

        expect(state.index).toBe(0);
        expect(state.verdicts).toEqual(["important", "wrong", "unreviewed"]);
        expect(state.targets).toEqual([
            [{ ...saveTarget, note: "Press 1 or 2" }],
            [{ part: "remind", phrase: "Remind", note: "Too early" }],
            [],
        ]);
    });

    it("keeps a cleared item's targets, reports it as unreviewed and still sends it", () => {
        const cleared = run([toggle("save-button"), note("save-button", "Should say Keep"), { type: "verdict", verdict: "wrong" }]);

        expect(cleared.verdicts[0]).toBe("unreviewed");
        expect(targetedCount(cleared, 0)).toBe(1);
        expect(triageCounts(cleared)).toEqual({ agree: 0, important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: 3 });
        expect(validateSend(cleared)).toBeNull();
        expect(toAnswers(cleared)).toStrictEqual([
            { id: "save", verdict: "unreviewed", targets: [{ part: "save-button", phrase: "Save", note: "Should say Keep" }] },
        ]);

        const removed = triageReducer(cleared, toggle("save-button"));
        expect(removed.verdicts[0]).toBe("unreviewed");
        expect(validateSend(removed)).toEqual(expect.any(String));
        expect(toAnswers(removed)).toEqual([]);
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

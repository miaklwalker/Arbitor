import { describe, expect, it } from "vitest";
import type { LovedRun } from "#shared/loved.ts";
import { filterLovedRuns, lovedEmptyMessage, shouldUndoUnlove } from "./loved-state.ts";

function prototype(featureId: string, protoId: string, name: string, note = ""): LovedRun["prototypes"][number] {
    return { featureId, protoId, name, note, pitch: "Compact layout", html: "<p>Preview</p>", modelKey: "Opus" };
}

const timeline = prototype("activity", "timeline", "Quiet timeline", "Use a subtle accent");
const grouped = prototype("activity", "grouped", "Grouped events", "Leave room for a TIMELINE marker");
const summary = prototype("activity", "summary", "Daily summary");
const board = prototype("workspace", "board", "Pinboard", "Try a timeline inset");
const canvas = prototype("workspace", "canvas", "Wide canvas");

const activity: LovedRun = {
    featureId: "activity", title: "Activity feed", projectId: "p1", projectName: "Dashboard",
    startedAt: 2_000, built: { protoId: "shipped", name: "Shipped list", html: "<p>Shipped</p>" },
    prototypes: [timeline, summary, grouped],
};
const workspace: LovedRun = {
    featureId: "workspace", title: "Timeline workspace", projectId: "p2", projectName: "Studio",
    startedAt: 1_000, built: null, prototypes: [board, canvas],
};
const runs = [activity, workspace] as const;

describe("filterLovedRuns", () => {
    it.each(["", " \t\n "])("keeps all runs and prototypes for a blank query %j", (query) => {
        expect(filterLovedRuns(runs, query)).toEqual(runs);
    });

    it("keeps every prototype when the run title matches and otherwise keeps name or note matches in order", () => {
        expect(filterLovedRuns(runs, "  TiMeLiNe  ")).toEqual([
            { ...activity, prototypes: [timeline, grouped] },
            workspace,
        ]);
        expect(activity.prototypes).toEqual([timeline, summary, grouped]);
    });

    it("drops runs without a matching prototype and searches only titles, names, and notes", () => {
        expect(filterLovedRuns(runs, "  SUBTLE ACC  ")).toEqual([{ ...activity, prototypes: [timeline] }]);
        for (const query of ["Dashboard", "Compact layout", "Preview", ".*"]) {
            expect(filterLovedRuns(runs, query), query).toEqual([]);
        }
    });

    it("matches literal punctuation within a prototype name", () => {
        const shortcut = { ...summary, name: "Search (⌘K)" };
        const run = { ...activity, prototypes: [timeline, shortcut] };

        expect(filterLovedRuns([run], " (⌘k) ")).toEqual([{ ...run, prototypes: [shortcut] }]);
    });

    it("drops a run whose prototype list is empty after removal", () => {
        const afterRemoval = { ...activity, prototypes: [] };

        expect(filterLovedRuns([afterRemoval, workspace], "timeline")).toEqual([workspace]);
    });

    it("keeps the shipped prototype in the comparison and out of searchable loves", () => {
        const compared: LovedRun = {
            ...activity,
            built: { protoId: "shipped", name: "Shipped timeline", html: "<p>Shipped</p>" },
        };
        expect(filterLovedRuns([compared], "timeline")).toEqual([
            { ...compared, prototypes: [timeline, grouped] },
        ]);
        expect(filterLovedRuns([compared], "shipped")).toEqual([]);
    });

    it("retains newest-first input order even when the older run has a title match", () => {
        const results = filterLovedRuns(runs, "timeline");
        expect(results.map(({ startedAt }) => startedAt)).toEqual([2_000, 1_000]);
        expect(filterLovedRuns([workspace, activity], "timeline").map(({ startedAt }) => startedAt))
            .toEqual([1_000, 2_000]);
    });

    it("matches the edited note and drops the run after its last matching note is cleared", () => {
        const query = "keep groups visible";
        const withEditedNote = { ...summary, note: "Keep groups visible at a glance" };
        expect(filterLovedRuns([{ ...activity, prototypes: [timeline, withEditedNote, grouped] }], query))
            .toEqual([{ ...activity, prototypes: [withEditedNote] }]);
        expect(filterLovedRuns([activity], query)).toEqual([]);
    });

    it("uses refreshed data after removal of the last matching card, even if other loves remain", () => {
        const query = "subtle accent";
        const afterRemoval = [{ ...activity, prototypes: [summary, grouped] }, workspace];
        expect(filterLovedRuns(afterRemoval, query)).toEqual([]);
        expect(lovedEmptyMessage(query)).toBe("No matching ideas.");
        expect(filterLovedRuns(runs, query)).toEqual([{ ...activity, prototypes: [timeline] }]);
    });
});

describe("lovedEmptyMessage", () => {
    it.each(["", " \t\n "])("uses the empty-library message without an active filter %j", (query) => {
        expect(filterLovedRuns([], query)).toEqual([]);
        expect(lovedEmptyMessage(query)).toBe("Prototypes you love will appear here.");
    });

    it("uses the no-results message for an active filter even when the library is empty", () => {
        expect(filterLovedRuns([], "  accent  ")).toEqual([]);
        expect(lovedEmptyMessage("  accent  ")).toBe("No matching ideas.");
    });
});

describe("shouldUndoUnlove", () => {
    const plainZ = { key: "z", metaKey: false, ctrlKey: false, targetIsTextField: false };

    it.each([
        { ...plainZ, metaKey: true },
        { ...plainZ, ctrlKey: true },
        { ...plainZ, key: "Z", metaKey: true },
        { ...plainZ, key: "Z", ctrlKey: true },
    ])("accepts a modified z with a pending removal and leaves text undo alone", (event) => {
        expect(shouldUndoUnlove(event, true)).toBe(true);
        expect(shouldUndoUnlove(event, false)).toBe(false);
        expect(shouldUndoUnlove({ ...event, targetIsTextField: true }, true)).toBe(false);
    });

    it("ignores unmodified z and modified keys other than z", () => {
        expect(shouldUndoUnlove(plainZ, true)).toBe(false);
        expect(shouldUndoUnlove({ ...plainZ, key: "y", ctrlKey: true }, true)).toBe(false);
        expect(shouldUndoUnlove({ ...plainZ, key: "Escape", metaKey: true }, true)).toBe(false);
    });
});

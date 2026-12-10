import { describe, expect, it } from "vitest";
import {
    NO_SPOTLIGHT,
    activeTag,
    diffSummary,
    durationPills,
    escapeTarget,
    spotlightReducer,
    type Spotlight,
} from "./final-review-state.ts";

describe("spotlightReducer and activeTag", () => {
    it("starts with no pinned or hovered tag", () => {
        expect(NO_SPOTLIGHT).toEqual({ pinned: null, hovered: null });
        expect(activeTag(NO_SPOTLIGHT)).toBeNull();
    });

    it("highlights a hovered requirement temporarily and clears it on leave", () => {
        const hovered = spotlightReducer(NO_SPOTLIGHT, { type: "hover", tag: "R2" });
        expect(hovered).toEqual({ pinned: null, hovered: "R2" });
        expect(activeTag(hovered)).toBe("R2");

        const left = spotlightReducer(hovered, { type: "leave" });
        expect(left).toEqual({ pinned: null, hovered: null });
        expect(activeTag(left)).toBeNull();
    });

    it("pins a requirement on click, unpins when clicked again, and switches pin on another tag", () => {
        const pinned = spotlightReducer(NO_SPOTLIGHT, { type: "click", tag: "R1" });
        expect(pinned).toEqual({ pinned: "R1", hovered: null });
        expect(activeTag(pinned)).toBe("R1");

        const switched = spotlightReducer(pinned, { type: "click", tag: "R3" });
        expect(switched).toEqual({ pinned: "R3", hovered: null });
        expect(activeTag(switched)).toBe("R3");

        const unpinned = spotlightReducer(switched, { type: "click", tag: "R3" });
        expect(unpinned.pinned).toBeNull();
        expect(activeTag({ ...unpinned, hovered: null })).toBeNull();
    });

    it("keeps the pinned tag active when hovering or leaving other requirements", () => {
        const pinned: Spotlight = { pinned: "R1", hovered: null };

        const hoveredOther = spotlightReducer(pinned, { type: "hover", tag: "R2" });
        expect(hoveredOther).toEqual({ pinned: "R1", hovered: "R2" });
        expect(activeTag(hoveredOther)).toBe("R1");

        const left = spotlightReducer(hoveredOther, { type: "leave" });
        expect(left).toEqual({ pinned: "R1", hovered: null });
        expect(activeTag(left)).toBe("R1");
    });

    it("does not mutate the input spotlight state", () => {
        const initial: Spotlight = { pinned: "R1", hovered: "R2" };
        spotlightReducer(initial, { type: "hover", tag: "R3" });
        spotlightReducer(initial, { type: "leave" });
        spotlightReducer(initial, { type: "click", tag: "R1" });

        expect(initial).toEqual({ pinned: "R1", hovered: "R2" });
    });
});

describe("escapeTarget", () => {
    it("closes the preview modal first even when the feedback composer is also open", () => {
        expect(escapeTarget({ previewOpen: true, composerOpen: true })).toBe("preview");
        expect(escapeTarget({ previewOpen: true, composerOpen: false })).toBe("preview");
    });

    it("closes the feedback composer when no preview modal is open", () => {
        expect(escapeTarget({ previewOpen: false, composerOpen: true })).toBe("composer");
    });

    it("returns null when neither the preview modal nor the composer is open", () => {
        expect(escapeTarget({ previewOpen: false, composerOpen: false })).toBeNull();
    });
});

describe("durationPills", () => {
    it("formats stage and total durations into segmented label/value pills", () => {
        expect(
            durationPills([
                { label: "design", ms: 48_000 },
                { label: "build", ms: 135_000 },
                { label: "total", ms: 183_000 },
            ]),
        ).toEqual([
            { label: "design", value: "48s" },
            { label: "build", value: "2m 15s" },
            { label: "total", value: "3m 3s" },
        ]);
    });

    it("uses hours units when durations are one hour or longer", () => {
        expect(
            durationPills([
                { label: "design", ms: 3_599_000 },
                { label: "build", ms: 3_600_000 },
                { label: "total", ms: 3_852_000 },
                { label: "marathon", ms: 90_061_000 },
            ]),
        ).toEqual([
            { label: "design", value: "59m 59s" },
            { label: "build", value: "1h 0m 0s" },
            { label: "total", value: "1h 4m 12s" },
            { label: "marathon", value: "25h 1m 1s" },
        ]);
    });

    it("handles empty inputs and zero or negative durations", () => {
        expect(durationPills([])).toEqual([]);
        expect(
            durationPills([
                { label: "design", ms: 0 },
                { label: "build", ms: 999 },
                { label: "total", ms: -500 },
            ]),
        ).toEqual([
            { label: "design", value: "0s" },
            { label: "build", value: "0s" },
            { label: "total", value: "0s" },
        ]);
    });
});

describe("diffSummary", () => {
    it("returns a quiet summary when there are no file changes", () => {
        expect(diffSummary([])).toBe("No file changes");
    });

    it("uses singular grammar for a single changed file", () => {
        expect(diffSummary([{ additions: 3, deletions: 0 }])).toBe("1 file changed (+3 −0)");
        expect(diffSummary([{ additions: 0, deletions: 5 }])).toBe("1 file changed (+0 −5)");
    });

    it("sums additions and deletions across multiple changed files", () => {
        expect(
            diffSummary([
                { additions: 80, deletions: 12 },
                { additions: 40, deletions: 20 },
                { additions: 22, deletions: 0 },
                { additions: 0, deletions: 6 },
            ]),
        ).toBe("4 files changed (+142 −38)");
    });
});

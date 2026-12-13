import { describe, expect, it } from "vitest";
import type { FlowDraft, FlowStage } from "#shared/custom-flows.ts";
import { insertedStageIds, insertionRevealKey, slideOffsets, stripScrollLeftFor } from "./FlowEditor.tsx";

const stage = (id: string): FlowStage => ({ id, kind: "agent", title: id, inputs: [{ kind: "request" }], role: "Writer", instructions: "Do it.", output: "Done." });
const draftOf = (...ids: string[]): FlowDraft => ({ name: "Flow", description: "Makes things.", stages: ids.map(stage) });

describe("proposal insertion reveal", () => {
    it("finds an insertion before, between, and after existing stages at its actual position", () => {
        const base = draftOf("a", "b", "c");
        expect(insertedStageIds(base, draftOf("new", "a", "b", "c"))).toEqual(["new"]);
        expect(insertedStageIds(base, draftOf("a", "new", "b", "c"))).toEqual(["new"]);
        expect(insertedStageIds(base, draftOf("a", "b", "c", "new"))).toEqual(["new"]);
        expect(insertedStageIds(base, draftOf("a", "x", "b", "y", "c"))).toEqual(["x", "y"]);
    });

    it("uses stable stage ids for a reveal key that is stable across re-renders and changes for a new proposal", () => {
        const base = draftOf("a", "b");
        const proposed = draftOf("a", "new", "b");
        expect(insertionRevealKey(base, proposed)).toBe(insertionRevealKey(base, structuredClone(proposed)));
        expect(insertionRevealKey(base, draftOf("a", "other", "b"))).not.toBe(insertionRevealKey(base, proposed));
        expect(insertionRevealKey(base, draftOf("a", "b"))).toBeNull();
        expect(insertionRevealKey(base, base)).toBeNull();
    });

    it("slides only retained neighbours by their measured displacement", () => {
        const before = new Map([["a", 0], ["b", 200], ["c", 400]]);
        const after = new Map([["a", 0], ["b", 410], ["c", 610], ["new", 200]]);
        expect([...slideOffsets(before, after)]).toEqual([["b", -210], ["c", -210]]);
        expect(slideOffsets(before, before).size).toBe(0);
    });

    it("brings the first inserted card into the strip with nearest-edge scrolling only", () => {
        const view = { scrollLeft: 0, left: 100, width: 400 };
        expect(stripScrollLeftFor(view, { left: 150, width: 180 })).toBeNull();
        expect(stripScrollLeftFor(view, { left: 600, width: 180 })).toBe(292);
        expect(stripScrollLeftFor({ ...view, scrollLeft: 300 }, { left: 20, width: 180 })).toBe(208);
    });
});

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    distillTastePrompt,
    distillTasteSchema,
    reviewChipsPrompt,
    reviewChipsSchema,
    tasteReviewPrompt,
    tasteReviewSchema,
} from "./prompts.ts";

describe("taste prompts and schemas", () => {
    it("builds a read-only, evidence-citing distill prompt that favors narrow scopes and allows zero notes", () => {
        const result = distillTastePrompt({
            context: { projectId: "proj-1", workTypes: ["ui", "backend"] },
            notes: ["Prefer flat component trees"],
            evidence: [
                {
                    id: "dec-1",
                    stage: "design",
                    kind: "pick",
                    data: { picked: "Minimal Dark", rejected: ["Neon Glass"] },
                },
                {
                    id: "edit-2",
                    stage: "review",
                    kind: "post-review-edit",
                    data: "Renamed handleThing to submitReview",
                },
            ],
        });

        expect(result.system).toMatch(/read-only/i);
        expect(result.system).toMatch(/passive input data/i);
        expect(result.system).toMatch(/cite.*evidence id/i);
        expect(result.system).toMatch(/narrowest/i);
        expect(result.system).toContain('{"notes": []}');

        expect(result.prompt).toContain("proj-1");
        expect(result.prompt).toContain("ui, backend");
        expect(result.prompt).toContain("Prefer flat component trees");
        expect(result.prompt).toContain('id="dec-1"');
        expect(result.prompt).toContain('id="edit-2"');
        expect(result.prompt).toContain("Minimal Dark");
        expect(result.prompt).toContain("Renamed handleThing to submitReview");

        // Schema accepts zero notes and valid scoped notes with evidenceIds.
        expect(distillTasteSchema.parse({ notes: [] })).toEqual({ notes: [] });
        const parsed = distillTasteSchema.parse({
            notes: [
                { scope: { kind: "project", projectId: "proj-1" }, text: "Use verb-noun handler names", evidenceIds: ["edit-2"] },
                { scope: { kind: "work-type", workType: "ui" }, text: "Prefer quiet dark surfaces", evidenceIds: ["dec-1"] },
                { scope: { kind: "global" }, text: "Avoid gratuitous borders", evidenceIds: ["dec-1"] },
            ],
        });
        expect(parsed.notes).toHaveLength(3);

        // Schema rejects unevidenced notes or invalid scopes.
        expect(() =>
            distillTasteSchema.parse({
                notes: [{ scope: { kind: "global" }, text: "No evidence", evidenceIds: [] }],
            }),
        ).toThrow();
        expect(() =>
            distillTasteSchema.parse({
                notes: [{ scope: { kind: "project", projectId: "" }, text: "Bad project", evidenceIds: ["dec-1"] }],
            }),
        ).toThrow();

        // JSON Schema conversion succeeds for structured output adapters.
        expect(z.toJSONSchema(distillTasteSchema)).toMatchObject({ type: "object" });
    });

    it("builds a review chips prompt that targets uncertainty, allows empty lists, and hides stored notes", () => {
        const result = reviewChipsPrompt({
            idea: "Add keyboard navigation to the modal",
            spec: "Arrow keys move focus; Esc closes.",
            summary: "Added arrow and Esc handlers.",
            diff: "+ window.addEventListener('keydown', ...)",
            notes: ["Prefer two-step Esc when unsaved edits exist"],
        });

        expect(result.system).toMatch(/read-only/i);
        expect(result.system).toMatch(/passive input data/i);
        expect(result.system).toMatch(/uncertain/i);
        expect(result.system).toMatch(/keep them out of user-facing outputs/i);
        expect(result.system).toMatch(/never quote.*stored/i);
        expect(result.system).toContain("Prefer two-step Esc when unsaved edits exist");

        expect(result.prompt).toContain("Add keyboard navigation to the modal");
        expect(result.prompt).toContain("Arrow keys move focus; Esc closes.");
        expect(result.prompt).toContain("Added arrow and Esc handlers.");
        expect(result.prompt).toContain("+ window.addEventListener('keydown', ...)");

        expect(reviewChipsSchema.parse({ chips: [], reflections: [] })).toEqual({ chips: [], reflections: [] });
        expect(
            reviewChipsSchema.parse({
                chips: ["Lighter spacing", "Simpler layout"],
                reflections: ["Prefer one-step Esc on read-only modals"],
            }),
        ).toEqual({
            chips: ["Lighter spacing", "Simpler layout"],
            reflections: ["Prefer one-step Esc on read-only modals"],
        });
        expect(() => reviewChipsSchema.parse({ chips: [""], reflections: [] })).toThrow();
        expect(z.toJSONSchema(reviewChipsSchema)).toMatchObject({ type: "object" });
    });

    it("builds an advisory taste review prompt that avoids stored-note exposure and correctness verdicts", () => {
        const result = tasteReviewPrompt({
            idea: "Add billing summary card",
            spec: "Shows current plan and renewal date.",
            summary: "Created BillingCard component.",
            diff: "+ export function BillingCard() { return <div />; }",
            notes: ["Prefer crisp card headers without subtitles"],
        });

        expect(result.system).toMatch(/read-only/i);
        expect(result.system).toMatch(/advisory/i);
        expect(result.system).toMatch(/do not issue a correctness verdict/i);
        expect(result.system).toMatch(/never quote.*stored/i);
        expect(result.system).toMatch(/keep them out of user-facing outputs/i);
        expect(result.system).toContain("Prefer crisp card headers without subtitles");

        expect(result.prompt).toContain("Add billing summary card");
        expect(result.prompt).toContain("Created BillingCard component.");

        expect(tasteReviewSchema.parse({ summary: "Clean naming and compact structure.", findings: [] })).toEqual({
            summary: "Clean naming and compact structure.",
            findings: [],
        });
        expect(() => tasteReviewSchema.parse({ summary: "Ok", findings: [""] })).toThrow();
        expect(z.toJSONSchema(tasteReviewSchema)).toMatchObject({ type: "object" });
    });

    it("handles empty inputs and non-JSON-serializable evidence gracefully", () => {
        const circular: Record<string, unknown> = {};
        circular.self = circular;

        const distill = distillTastePrompt({
            context: { projectId: "proj-empty", workTypes: [] },
            notes: [],
            evidence: [{ id: "ev-circ", stage: "review", kind: "edit", data: circular }],
        });
        expect(distill.prompt).toContain("(none)");
        expect(distill.prompt).toContain("(none stored yet)");
        expect(distill.prompt).toContain('id="ev-circ"');

        const chips = reviewChipsPrompt({ idea: "", spec: "", summary: "", diff: "", notes: [] });
        expect(chips.prompt).toContain("(empty)");
    });
});

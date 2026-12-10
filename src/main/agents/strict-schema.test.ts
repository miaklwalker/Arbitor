import { describe, expect, it } from "vitest";
import { z } from "zod";
import { convertSchemaToJsonSchema } from "@tanstack/ai";
import { suggestionProposalSchema } from "../suggestions/prompts.ts";
import { strictOutputSchema } from "./strict-schema.ts";

type Json = Record<string, unknown>;

// Every place OpenAI's strict mode rejects: a loose object, an optional key, or a oneOf.
function strictViolations(node: unknown, path = "#"): string[] {
    if (Array.isArray(node)) return node.flatMap((n, i) => strictViolations(n, `${path}/${i}`));
    if (!node || typeof node !== "object") return [];
    const n = node as Json;
    const found: string[] = [];
    if ("oneOf" in n) found.push(`${path} uses oneOf`);
    if (n.properties) {
        if (n.additionalProperties !== false) found.push(`${path} is not closed`);
        const required = new Set((n.required as string[] | undefined) ?? []);
        for (const key of Object.keys(n.properties as Json)) if (!required.has(key)) found.push(`${path}/${key} is optional`);
    }
    for (const [key, value] of Object.entries(n)) found.push(...strictViolations(value, `${path}/${key}`));
    return found;
}

const step = {
    id: "lint", stage: "verify", placement: "after", handler: "advisory-review", label: "Lint pass",
    advisory: true, readOnly: true, config: { focus: "lint", rubric: "no warnings" },
};

describe("strictOutputSchema", () => {
    it("closes every object in the workflow-suggestion schema, including inside unions", () => {
        // This is the schema GPT-6.2 Sol rejected: candidate.anyOf.0 had no additionalProperties.
        expect(strictViolations(convertSchemaToJsonSchema(suggestionProposalSchema, { forStructuredOutput: true }))).not.toEqual([]);
        const { json } = strictOutputSchema(suggestionProposalSchema);
        expect(strictViolations(json)).toEqual([]);
        // tanstack passes an already strict JSON schema through unchanged.
        expect(strictViolations(convertSchemaToJsonSchema(json, { forStructuredOutput: true }))).toEqual([]);
    });

    it("turns the nulls a strict model fills in for optional keys back into missing keys", () => {
        const { restore } = strictOutputSchema(suggestionProposalSchema);
        const reply = {
            candidate: {
                kind: "workflow", title: "Add lint", summary: "Lint before verify", evidenceIds: ["e1"],
                payload: { kind: "workflow", rationale: "Repeated lint failures", patch: { kind: "add-step", step: { ...step, config: { ...step.config, modelPool: null } } } },
            },
        };
        const parsed = suggestionProposalSchema.parse(restore(reply));
        const payload = parsed.candidate?.payload;
        expect(payload?.kind === "workflow" && payload.patch.kind === "add-step" && payload.patch.step.config).toEqual(step.config);
    });

    it("keeps a null that the schema itself allows", () => {
        const { restore } = strictOutputSchema(suggestionProposalSchema);
        expect(suggestionProposalSchema.parse(restore({ candidate: null }))).toEqual({ candidate: null });
    });

    it("widens optional keys at every depth and restores them", () => {
        const schema = z.object({
            top: z.string().optional(),
            list: z.array(z.object({ name: z.string(), note: z.string().optional() })),
            either: z.discriminatedUnion("kind", [
                z.object({ kind: z.literal("a"), extra: z.number().optional() }),
                z.object({ kind: z.literal("b"), keep: z.string().nullable() }),
            ]),
        });
        const { json, restore } = strictOutputSchema(schema);
        expect(strictViolations(json)).toEqual([]);
        const restored = restore({ top: null, list: [{ name: "x", note: null }], either: { kind: "b", keep: null } });
        expect(schema.parse(restored)).toEqual({ list: [{ name: "x" }], either: { kind: "b", keep: null } });
        expect(schema.parse(restore({ top: "t", list: [], either: { kind: "a", extra: null } }))).toEqual({ top: "t", list: [], either: { kind: "a" } });
    });
});

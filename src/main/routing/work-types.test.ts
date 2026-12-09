import { describe, expect, it } from "vitest";
import { z } from "zod";
import { WORK_TYPES, workTypePrompt, workTypeSchema } from "./work-types.ts";

describe("workTypeSchema", () => {
    it("uses the seven stable seed categories from PLAN §7.2", () => {
        expect(WORK_TYPES).toEqual(["ui", "backend", "data", "refactor", "bugfix", "infra", "tests"]);
    });

    it("accepts single, multiple, and empty workTypes arrays", () => {
        expect(workTypeSchema.parse({ workTypes: ["ui"] })).toEqual({ workTypes: ["ui"] });
        expect(workTypeSchema.parse({ workTypes: ["ui", "backend", "tests"] })).toEqual({
            workTypes: ["ui", "backend", "tests"],
        });
        expect(workTypeSchema.parse({ workTypes: [] })).toEqual({ workTypes: [] });
    });

    it("rejects unknown categories and missing workTypes", () => {
        expect(() => workTypeSchema.parse({ workTypes: ["unknown"] })).toThrow();
        expect(() => workTypeSchema.parse({})).toThrow();
    });

    it("converts cleanly to JSON Schema for structured agent output", () => {
        const jsonSchema = z.toJSONSchema(workTypeSchema);
        expect(jsonSchema).toMatchObject({
            type: "object",
            properties: {
                workTypes: {
                    type: "array",
                    items: {
                        type: "string",
                        enum: ["ui", "backend", "data", "refactor", "bugfix", "infra", "tests"],
                    },
                },
            },
            required: ["workTypes"],
        });
    });
});

describe("workTypePrompt", () => {
    it("includes all seven category keys, ambiguity guidance, and the feature idea", () => {
        const idea = "Add a SQLite migration and diff viewer button for failed verifies";
        const { system, prompt } = workTypePrompt({ idea });

        for (const key of WORK_TYPES) {
            expect(system).toContain(key);
            expect(prompt).toContain(key);
        }
        expect(system).toContain("[]");
        expect(system).toContain("JSON object only");
        expect(prompt).toContain(idea);
    });
});

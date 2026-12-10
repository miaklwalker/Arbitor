import { z } from "zod";
import type { CustomFlowDraft } from "#shared/custom-flows.ts";

/** Size caps, checked before anything is stored or sent to a model. Lengths are in characters. */
export const CUSTOM_FLOW_LIMITS = {
    stages: 12,
    stageId: 64,
    name: 120,
    description: 2_000,
    title: 120,
    role: 200,
    instructions: 8_000,
    expectedOutput: 1_000,
    question: 2_000,
    /** The whole draft as JSON. */
    draft: 64_000,
    request: 20_000,
    answer: 20_000,
    markdown: 100_000,
    /** Everything one stage receives or presents, summed over its inputs. */
    stageInput: 250_000,
} as const;

export class CustomFlowValidationError extends Error {
    constructor(readonly issues: readonly string[]) {
        super(issues.join("\n"));
        this.name = "CustomFlowValidationError";
    }
}

const text = (max: number) =>
    z.string().trim().min(1, "must not be blank").max(max, `must be at most ${max} characters`);

// Starting with a letter or digit keeps ids such as "__proto__" out of the outputs record.
const stageId = z
    .string()
    .max(CUSTOM_FLOW_LIMITS.stageId)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be letters, digits, - or _, starting with a letter or digit");

const input = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("request") }),
    z.object({ kind: z.literal("stage"), stageId }),
]);

const base = {
    id: stageId,
    title: text(CUSTOM_FLOW_LIMITS.title),
    inputs: z.array(input).max(CUSTOM_FLOW_LIMITS.stages),
};

export const flowQuestionCardSchema = z.object({
    html: text(12_000).optional(),
    choices: z.array(text(300)).min(2).max(8).optional(),
});

const stage = z.discriminatedUnion("kind", [
    z.object({
        ...base,
        kind: z.literal("agent"),
        role: text(CUSTOM_FLOW_LIMITS.role),
        instructions: text(CUSTOM_FLOW_LIMITS.instructions),
        output: text(CUSTOM_FLOW_LIMITS.expectedOutput),
    }),
    z.object({ ...base, kind: z.literal("user"), question: text(CUSTOM_FLOW_LIMITS.question), card: flowQuestionCardSchema.optional() }),
]);

export const customFlowDraftSchema = z.object({
    name: text(CUSTOM_FLOW_LIMITS.name),
    description: text(CUSTOM_FLOW_LIMITS.description),
    stages: z
        .array(stage)
        .min(1, "a flow needs at least one stage")
        .max(CUSTOM_FLOW_LIMITS.stages, `at most ${CUSTOM_FLOW_LIMITS.stages} stages`),
});

/**
 * Checks an untrusted draft (Architect output or an approval request) and returns
 * a clean copy: strings trimmed, unknown properties dropped.
 */
export function validateCustomFlowDraft(value: unknown): CustomFlowDraft {
    const parsed = customFlowDraftSchema.safeParse(value);
    if (!parsed.success) {
        throw new CustomFlowValidationError(parsed.error.issues.map((issue) => `${issue.path.join(".") || "draft"}: ${issue.message}`));
    }
    const draft: CustomFlowDraft = parsed.data;
    const issues: string[] = [];
    const all = new Set(draft.stages.map((s) => s.id));
    const earlier = new Set<string>();
    draft.stages.forEach((s, index) => {
        if (earlier.has(s.id)) issues.push(`stages.${index}.id: "${s.id}" is used twice`);
        const seen = new Set<string>();
        for (const ref of s.inputs) {
            const name = ref.kind === "request" ? "the request" : `"${ref.stageId}"`;
            const key = ref.kind === "request" ? "request" : `stage:${ref.stageId}`;
            if (seen.has(key)) issues.push(`stages.${index}.inputs: ${name} is listed twice`);
            seen.add(key);
            if (ref.kind === "stage" && !earlier.has(ref.stageId)) {
                issues.push(`stages.${index}.inputs: ${name} ${all.has(ref.stageId) ? "is not an earlier stage" : "does not exist"}`);
            }
        }
        earlier.add(s.id);
    });
    if (draft.stages.at(-1)?.kind !== "agent") issues.push("stages: the last stage must be an agent stage");
    if (JSON.stringify(draft).length > CUSTOM_FLOW_LIMITS.draft) issues.push(`draft: larger than ${CUSTOM_FLOW_LIMITS.draft} characters`);
    if (issues.length) throw new CustomFlowValidationError(issues);
    return draft;
}

/** A non-blank string within `max`, trimmed. For requests, answers and agent output. */
export function requireText(value: unknown, field: string, max: number): string {
    const parsed = text(max).safeParse(value);
    if (!parsed.success) throw new CustomFlowValidationError([`${field}: ${parsed.error.issues[0]?.message ?? "invalid"}`]);
    return parsed.data;
}

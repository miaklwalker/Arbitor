import { z } from "zod";
import type { CustomFlowDraft } from "./custom-flows.ts";
import { BUILTIN_STAGES } from "./main-flow.ts";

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
    contestants: 4,
    lanes: 4,
    checkRounds: 5,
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
    z.object({ kind: z.literal("stage"), stageId, take: z.enum(["chosen", "all"]).optional() }),
]);

const lane = z.object({
    id: stageId,
    title: text(CUSTOM_FLOW_LIMITS.title),
    role: text(CUSTOM_FLOW_LIMITS.role),
    instructions: text(CUSTOM_FLOW_LIMITS.instructions),
});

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
    z.object({
        ...base,
        kind: z.literal("arena"),
        role: text(CUSTOM_FLOW_LIMITS.role),
        instructions: text(CUSTOM_FLOW_LIMITS.instructions),
        output: text(CUSTOM_FLOW_LIMITS.expectedOutput),
        contestants: z.number().int().min(2, "an arena needs at least 2 contestants").max(CUSTOM_FLOW_LIMITS.contestants, `at most ${CUSTOM_FLOW_LIMITS.contestants} contestants`),
        pick: z.enum(["user", "judge"]),
        question: text(CUSTOM_FLOW_LIMITS.question),
        criteria: text(CUSTOM_FLOW_LIMITS.instructions).optional(),
    }),
    z.object({
        ...base,
        kind: z.literal("split"),
        lanes: z.array(lane).min(2, "a split needs at least 2 lanes").max(CUSTOM_FLOW_LIMITS.lanes, `at most ${CUSTOM_FLOW_LIMITS.lanes} lanes`),
        output: text(CUSTOM_FLOW_LIMITS.expectedOutput),
    }),
    z.object({
        ...base,
        kind: z.literal("check"),
        role: text(CUSTOM_FLOW_LIMITS.role),
        instructions: text(CUSTOM_FLOW_LIMITS.instructions),
        sendBackTo: stageId,
        maxRounds: z.number().int().min(1).max(CUSTOM_FLOW_LIMITS.checkRounds, `at most ${CUSTOM_FLOW_LIMITS.checkRounds} rounds`),
    }),
    z.object({ ...base, kind: z.literal("builtin") }),
]);

export const customFlowDraftSchema = z.object({
    name: text(CUSTOM_FLOW_LIMITS.name),
    description: text(CUSTOM_FLOW_LIMITS.description),
    stages: z
        .array(stage)
        .min(1, "a flow needs at least one stage")
        .max(CUSTOM_FLOW_LIMITS.stages + BUILTIN_STAGES.length, `at most ${CUSTOM_FLOW_LIMITS.stages} stages`),
});

/**
 * Checks an untrusted draft (Architect output or an approval request) and returns
 * a clean copy: strings trimmed, unknown properties dropped.
 */
export function validateCustomFlowDraft(value: unknown, { main = false }: { main?: boolean } = {}): CustomFlowDraft {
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
        if (s.kind === "split") {
            const lanes = new Set<string>();
            for (const { id } of s.lanes) {
                if (lanes.has(id)) issues.push(`stages.${index}.lanes: "${id}" is used twice`);
                lanes.add(id);
            }
        }
        if (s.kind === "check") {
            const target = draft.stages.find(({ id }) => id === s.sendBackTo);
            if (!target || !earlier.has(s.sendBackTo)) issues.push(`stages.${index}.sendBackTo: "${s.sendBackTo}" ${target ? "is not an earlier stage" : "does not exist"}`);
            else if (target.kind === "user") issues.push(`stages.${index}.sendBackTo: "${s.sendBackTo}" is a stage you answer; send work back to a stage a model does`);
        }
        earlier.add(s.id);
    });
    const builtins = draft.stages.filter(({ kind }) => kind === "builtin");
    if (main) {
        if (builtins.map(({ id }) => id).join() !== BUILTIN_STAGES.map(({ id }) => id).join()) {
            issues.push(`stages: the UI Build flow keeps its built-in stages ${BUILTIN_STAGES.map(({ title }) => title).join(", ")}, once each and in that order`);
        }
        if (draft.stages.at(-1)?.kind !== "builtin") issues.push("stages: nothing can come after Review");
        const build = draft.stages.findIndex(({ id, kind }) => kind === "builtin" && id === "build");
        if (build >= 0 && draft.stages[build + 1]?.kind !== "builtin") issues.push("stages: Build & Test and Verify run as one loop; nothing can go between them");
        if (draft.stages.length - builtins.length > CUSTOM_FLOW_LIMITS.stages) issues.push(`stages: at most ${CUSTOM_FLOW_LIMITS.stages} added stages`);
        // A check sends work back only within its own run of added stages, never into the code pipeline.
        draft.stages.forEach((stage, index) => {
            if (stage.kind !== "check") return;
            const target = draft.stages.findIndex(({ id }) => id === stage.sendBackTo);
            if (target >= 0 && draft.stages.slice(target, index).some(({ kind }) => kind === "builtin")) {
                issues.push(`stages.${index}.sendBackTo: a check can only send work back to an added stage after the last built-in stage before it`);
            }
        });
    } else {
        if (builtins.length) issues.push("stages: built-in stages belong to the UI Build flow");
        if (draft.stages.at(-1)?.kind !== "agent") issues.push("stages: the last stage must be an agent stage");
        if (draft.stages.length > CUSTOM_FLOW_LIMITS.stages) issues.push(`stages: at most ${CUSTOM_FLOW_LIMITS.stages} stages`);
    }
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

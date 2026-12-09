import { z } from "zod";

export const WORK_TYPES = ["ui", "backend", "data", "refactor", "bugfix", "infra", "tests"] as const;

export type WorkType = (typeof WORK_TYPES)[number];

export const workTypeSchema = z.object({
    workTypes: z
        .array(z.enum(WORK_TYPES))
        .describe("Applicable work-type keys from ui, backend, data, refactor, bugfix, infra, tests; empty array when ambiguous"),
});

export function workTypePrompt(input: { idea: string }): { system: string; prompt: string } {
    return {
        system: `You classify a software feature idea into zero or more work-type tags for Arbiter's routing engine.
Use only these seven category keys:
- ui: UI/visual changes (layout, components, styling, canvas, interactions, rendering)
- backend: API/backend changes (server handlers, IPC, orchestrator logic, agent wiring, business logic)
- data: data/schema changes (SQLite/Drizzle schema, migrations, queries, persistence, models)
- refactor: restructuring or cleaning up existing code without changing external behavior
- bugfix: fixing broken behavior, regressions, crashes, or edge-case defects
- infra: infra/tooling (build configuration, dependencies, scripts, CI, packaging, git/worktree tooling)
- tests: tests (test suites, harnesses, mocks, coverage, verification checks)

Rules:
- Select every tag that clearly applies (multiple tags are encouraged when a feature spans areas).
- Return an empty array [] when the idea is ambiguous or does not clearly fit any category.
- Classify the supplied idea alone. Do not use tools, inspect a repository, or draft the feature. Answer with the JSON object only.`,
        prompt: `Feature idea:
${input.idea}

Return {"workTypes": [...]} using only keys from ["ui", "backend", "data", "refactor", "bugfix", "infra", "tests"] (or {"workTypes": []} if ambiguous).`,
    };
}

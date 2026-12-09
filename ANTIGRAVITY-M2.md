# Antigravity handoff for M2 adaptive routing

Read [PLAN.md §7](PLAN.md#7-learning) and [the integration contract](src/main/orchestrator/learning.ts) first. Work from the current workspace or a checkout that includes its current changes. The model catalog and Build/Test selectors were still uncommitted when this handoff was written, so a checkout from HEAD alone omits them. Avoid committing, reverting, or stashing someone else's files.

## Task 1. Model learning engine

Own `src/main/routing/model-router.ts`, related implementation and tests under `src/main/routing/`, and any changes to `src/main/db/schema.ts` and `drizzle/`. Export `createModelRouter(db: Db): ModelRouter` from `src/main/routing/model-router.ts`. Import the contract types from `src/main/orchestrator/learning.ts`.

- Use Thompson sampling with Beta evidence, optimistic priors for new models, and evidence decay. Incorporate global observations and project-specific evidence. Scoping must distinguish Build from Test and use the supplied work types.
- Record outcome evidence durably and idempotently using `id`. Multiple observations in one call should be atomic. A duplicate ID must never count twice, including after restart. Add a migration if using a new table.
- Rank only the supplied candidates, return each once, and never return an empty list for a nonempty candidate list. The orchestrator handles provider availability, quota, and continuation with the current model. A quota failure isn't recorded as an outcome.
- Keep explicitly configured pools intact. The orchestrator and you can address automatic pruning of default pools after we've validated the evidence thresholds.
- Test seeded or injected randomness, learning from positive and negative evidence, global versus project scope, work-type and track isolation, idempotency, and an existing DB upgrade if adding a migration.

## Task 2. Work-type classification

Own `src/main/routing/work-types.ts` and its tests. Export `workTypePrompt(input: { idea: string }): { system: string; prompt: string }` and `workTypeSchema`, a Zod schema with output `{ workTypes: string[] }`. Use the seven seed categories from §7.2, with stable keys `ui`, `backend`, `data`, `refactor`, `bugfix`, `infra`, and `tests`. Support multiple tags and an empty list when the work is ambiguous. The orchestrator owns invoking Opus, handling unavailable classification, and updating `features.workTypes`. The router receives an empty array when tagging is unavailable and should still apply stage-level evidence.

## Handoff to Codex

Leave `src/main/orchestrator/`, `src/main/index.ts`, the renderer, and the contracts alone. Codex owns event attribution, selecting candidates, classifier invocation, app wiring, and integration tests. Report changed files, validation results, and any contract issues. Keep the existing single clean-room test track and correctness verifier. Taste notes, prompt tuning, and workflow suggestions are outside this handoff.

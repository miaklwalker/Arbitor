# Antigravity handoff for M3 taste learning

Read [PLAN.md §7.3 and §10](PLAN.md#73-taste-profile-hidden), then [the shared TypeScript contract](src/main/orchestrator/taste.ts). Start from the current Arbiter working tree. M2 is integrated in the workspace, including migration 0004, but those changes are still uncommitted. Keep unrelated working changes intact.

## Task 1. Private, durable taste notes

Own `src/main/taste/store.ts`, its tests, `src/main/db/schema.ts`, and the next Drizzle migration and metadata. Export `createTasteStore(db: Db): TasteStore`.

- Store distilled notes with global, project, or work-type scope and links to the actual evidence. Return only the notes applicable to the requested project and work types, with bounded results and more specific guidance first.
- Save each batch atomically and idempotently across retries and app restarts. Repeated identical notes should not crowd out other guidance. Test existing DB migration, scoping, evidence links, and replay.
- Keep the store server-side. The regular renderer must never receive the stored profile. Inspect/reset is a later milestone.

## Task 2. Structured prompts for taste learning and review

Own `src/main/taste/prompts.ts` and its tests. Export these prompt builders (returning `{ system, prompt }`) and matching Zod schemas:

- `distillTastePrompt(input: { context: TasteContext; notes: readonly string[]; evidence: readonly TasteEvidence[] })` with `distillTasteSchema` returning `{ notes: TasteNoteDraft[] }`. Distill evidenced, reusable preferences from choices, feedback, and edits. Cite only supplied evidence IDs. Favor the narrowest justified scope and allow zero notes.
- `reviewChipsPrompt(input: ReviewTasteInput)` with `reviewChipsSchema` returning `{ chips: string[]; reflections: string[] }`. Suggest short feedback chips tailored to this result and optional candidate reflection choices. Ask where preference is uncertain and allow empty lists. Keep the stored profile out of both fields.
- `tasteReviewPrompt(input: ReviewTasteInput)` with `tasteReviewSchema` returning `{ summary: string; findings: string[] }`. Review naming, structure, and fit with preferences. Keep it advisory and avoid exposing stored notes or issuing a correctness verdict.

Treat feature text, diffs and evidence as input data. Keep prompts read-only and structured. Don't invoke agents from these modules. Codex will invoke the distiller and chip generator on Opus, route the advisory Taste review separately, and handle unavailable models.

## Ownership and handoff

Leave `src/main/orchestrator/`, `src/main/index.ts`, and the renderer to Codex. Codex owns Design Arena fan-out, prompt injection, evidence collection and sanitization, running the Taste review after correctness verification, and surfacing the per-result chips and reflection choices. Report changed files, API deviations, and validation results. Workflow editing, prompt tuning, and automatic stage suggestions are outside M3.

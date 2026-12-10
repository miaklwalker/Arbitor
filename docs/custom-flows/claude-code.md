# Claude Code handoff

Implement durable storage and sequential execution for approved custom text flows. Read [the milestone](README.md) and [the shared TypeScript contract](../../src/shared/custom-flows.ts) before editing.

## Own

Create `src/main/custom-flows/` for the definition store, runtime validation, and runner. Own any required Drizzle schema and migration changes. Follow the repository’s existing migrations and upgrade tests if adding tables. Codex will wire the module into the app and orchestrator. Keep those files, existing flows, prompts for the Architect, and renderer code outside your patch.

## Deliver

- Export a main-process validation function for `unknown` drafts so Codex can use it on Architect output and on approval. Enforce the constraints in the milestone.
- Provide a store that approves a validated draft with app-generated IDs, lists available flows, loads a pinned version, and persists runs by ID. Approval alone creates no run. Return definitions with the exact types from the shared contract. Keep versions immutable so runs can finish with the original approved instructions.
- Provide a runner that takes an injected agent executor and the store. Start from the approved version, resolve only declared inputs, persist each completed output before advancing, and expose a waiting state with a unique prompt ID. A matching answer advances once. Duplicate or stale answers must leave state unchanged.
- Resume interrupted runs without redoing committed outputs. Define what happens when a process dies before the current agent output is committed. Aborted or failed runs should retain prior outputs and allow retry of the current stage. Ensure concurrent start, resume, or answer calls cannot launch duplicate work on a run. Treat the injected executor as asynchronous and cancellable.
- Cover the website-copy sequence with a mocked executor. Reopen persistent state while waiting for feedback, reject a stale answer, submit one valid answer, and assert that only final polish executes on resume. Also cover invalid graph inputs and overlapping resume requests.

Report the actual exported interfaces, the migration impact, and the commands and results. Give Codex a short sample call sequence for approval, start, answer, resume, and reading the final output.

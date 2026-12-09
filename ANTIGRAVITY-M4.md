# M4 handoff: workflow evolution

Read [PLAN.md §§3, 5, 7.4–7.6, 9 and 10](PLAN.md) first. Use the current working tree as the baseline. M2 and M3 changes include migrations 0004 and 0005 and may still be uncommitted. Leave other work in place. M4 modules can be developed while M3 finishes, but production wiring must use the verified M3 baseline.

## 1. Antigravity: Versioned workflow graphs and changes

Own `src/main/workflow/` and its tests. Start here. Define and validate a typed workflow graph and typed changes. Support loading the onboarding graph, deriving a child version, and adding a supported step while preserving valid handoffs. Keep the six existing canvas columns and attach new steps to a stage. Start with an advisory, read-only review step using the existing agent runtime. Reject unknown handlers, invalid graphs, and changes that remove, bypass, or weaken Build & Test, clean-room isolation, or correctness Verify. Accepted changes must construct a runnable graph.

Return graph and patch types, graph validation and patch application, and persistence requirements to Codex. For the first executable step, provide a decoder that reads the validated graph and returns the advisory steps in order as `{ id, title, instructions }[]` (see `src/main/orchestrator/workflow-execution.ts`). Preserve the graph when routing pool fields are added or updated in a child snapshot. Codex owns selecting the graph at feature start, pinning its version for resume, and executing registered steps and saving their outputs.

## 2. Antigravity: Evidence-based proposals

Own `src/main/suggestions/` and its tests. Implement bounded evidence selection and structured Opus prompts for workflow changes, taxonomy splits, and policy proposals. Use Task 1's patch types for workflow changes. Include evidence IDs and a stable fingerprint so phrasing changes don't resurface a declined proposal. Define when new evidence should lift suppression. Return zero or one candidate, including when evidence is sparse. Treat recorded text and agent output as data.

Policy proposals should translate a repeated approval pattern into a narrowly scoped rule the user can inspect. An agent-authored suggestion never grants permission by itself. Keep policy enforcement and the user's explicit decision in the Codex integration lane.

## 3. Antigravity: Prompt gardener and evaluation

Own `src/main/prompt-gardener/` and its tests after the first workflow and suggestion contracts are available. Define versioned prompt candidates with stable IDs and a parent version. Implement the Opus gardener prompt and a pure evaluator over comparable run outcomes. Return the evidence behind promotion or rollback, using first-pass verification and final acceptance. Preserve required output schemas, permission policy, and verification requirements. A candidate starts as a challenger, and insufficient evidence keeps the incumbent active. Use separate arm IDs for models and prompt variants. Agree on thresholds and cadence with Codex before enabling automatic promotion. Codex owns stage prompt selection, recording the exact variant used, and production lifecycle wiring.

## 4. Codex: Application integration

- Make the orchestrator execute the pinned workflow version and resume from its checkpoint. Render optional steps within the existing stage columns.
- After a finished feature, run the Opus proposal job and show at most one proposal across all categories in Review. **Add** applies an approved durable change. **Try once** applies it to the next eligible run in the same scope and consumes it atomically. **Decline** persists the suppression fingerprint. Existing in-progress runs retain their pinned graph.
- Apply approved taxonomy changes, route handoff prompt variants, and retain the existing permission checks when applying an approved rule.
- Connect onboarding's existing calibration choices to M3 taste evidence and initial routing priors. Add the private Settings inspect/reset taste view. Keep raw taste notes out of ordinary workflow views.
- Own renderer, IPC, orchestrator, app startup, runtime policy integration, and migration coordination. Antigravity should specify storage requirements before either lane edits schema or migration metadata.

## Order and acceptance

Start with the graph contract and proposal validation. The prompt gardener can proceed independently once its input and outcome contracts are agreed. Wire the graph and proposal lifecycle first, then taxonomy, policy, prompt tuning, and onboarding/settings. Verify an accepted step actually runs, a one-off survives restart and executes once, a declined equivalent stays suppressed, and older features resume against their original graph. Verify that a prompt regression rolls back and that no proposal changes mandatory verification or silently grants permissions.

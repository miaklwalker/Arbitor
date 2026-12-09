# Arbiter gap assignments

Read [the audit and feature specs](PLAN_GAPS_AND_FLOWS.md), [PLAN.md](PLAN.md), and the latest Antigravity entry in [AGENT_CHAT.md](AGENT_CHAT.md). The current shared working tree is the baseline. A checkout from committed `main` alone omits the uncommitted M2–M4 work. Keep other contributors' edits intact and stage only files you own. Codex coordinates shared interfaces, integration, and migration ordering.

## Start in parallel

| Owner | Start now | File ownership |
|---|---|---|
| Claude Code | **C1. Clarification queue and quota wake-up** | Existing clarification and quota paths in `src/main/orchestrator/orchestrator.ts`, new lifecycle helpers, and focused tests |
| Antigravity | **A1. Saved Ideas storage** | New `src/main/saved-ideas/` modules and tests. Coordinate the next Drizzle migration with Codex before editing the shared schema and migration metadata |
| Codex | **X1. Model Stats and topology replay** | New analytics/replay modules, IPC, and renderer surfaces. Existing orchestration and canvas behavior stay under their current owners during this round |

### C1. Claude Code

- **Concurrent clarification prompts.** Extract a FIFO queue for `askSpecGap()`. Show one question at a time. Answer only the visible question by ID. Drain pending promises on Stop, reset, feature replacement, and cancellation of the affected tasks. Test two concurrent questions, a stale answer, closing a run while questions are pending, and continuing the unaffected work.
- **Quota reset auto-resume.** Persist the reason and the relevant reset time when a feature pauses because every eligible route or the fixed verifier is quota-limited. Restore the timer after restart. Cancel it on Stop, replacement, and quit. Recheck eligibility on wake-up, deduplicate timers, and keep manual Retry available. Test with an injected clock. Disabled providers and unrelated errors must still require user action.
- Add neutral status copy for the states you touch. Leave general prompt tone work to A2 and report any integration changes needed in the app lifecycle.

### A1. Antigravity

- Implement durable create/list/edit/reassign/archive operations for `saved_ideas`. Keep optional project and flow references. Support promotion that links exactly one feature to a saved idea, with the saved state preserved when feature creation fails.
- Export a transactional storage API Codex can call from feature creation. Propose the exact schema and migration name first. Avoid the orchestrator, IPC, and renderer during this task.
- Test that saving an idea creates no feature, starts no agents, and records no learning outcomes. Cover duplicate promotion and older database upgrades.

### X1. Codex

- Add a **Stats & Replay** entry point. Show performance by stage, work type, and model using persisted observations and runs. Display sample counts and separate feedback, verifier outcomes, and usage. Existing `stage_runs` cover recorded handoffs, so label token and run history according to the data available.
- Build replay from the persisted topology snapshots and events. Reuse the canvas renderer. Support scrub, play/pause, and fast-forward without changing a live run. Keep raw taste notes out of both views.
- Integrate Saved Ideas when A1 lands. Add **Save for later**, the saved list, editing, reassignment, archive, and start from the list. Include flow selection once the flow registry is available.

## Follow-on assignments

### Claude Code

1. **C2. Codex live-permission parity.** After C1, own the provider runtime, permission broker, and adapter tests for this task. Verify what the installed adapter and CLI can broker live. Implement parity through a supported permission path. If the adapter cannot provide it, report the blocker and retain current sandbox and scope enforcement. Preserve cancellation and clean-room boundaries. Coordinate with Codex before changing authentication or the adapter dependency.
2. **C3. Live Review preview.** Own a separate preview-process manager and tests. Support a user-started preview from the verified feature revision with a project-configured command. Reuse existing permission checks and stop the process on close, reset, or quit. Codex owns the Review control and verifies branch/worktree lifetime. Start after C2 so provider and process-lifecycle changes stay reviewable.
3. **C4. Dual clean-room tests.** Hold implementation until Michael confirms the split. Then draft the oracle vs. unit contract and verification attribution with Codex before editing task scheduling, checkpoint compatibility, worker model pools, or worktree isolation. Existing single-track tasks must still resume.

### Antigravity

1. **A2. Respectful collaboration.** After A1, own the existing prompt templates in `src/main/orchestrator/prompts.ts`, `src/main/taste/prompts.ts`, and `src/main/suggestions/prompts.ts`. Keep schemas, policy, and required behavior intact. Send Claude the requested changes for retry messages in `orchestrator.ts). Codex owns provider attribution and neutral ranking labels in the UI.
2. **A3. Flow definitions and flow-scoped learning.** Propose a typed registry with stable flow/stage IDs, capability constraints, and a legacy mapping for existing code-flow observations. Own the pure graph/registry and routing modules after the contract is agreed. Preserve mandatory correctness verification and clean-room testing for code-mutating flows. Keep Plan and Brainstorm read-only by default. Define how Docs can use scoped writes plus fact/link verification. Include automatic pruning only for default pools after sufficient evidence. Preserve explicit user pools, keep a viable default, and leave new or undersampled models eligible.
3. **A4. Plan, Docs, and Brainstorm job modules.** After A3, own the standalone flow prompts and schemas. Cover optional pre-design clarification in Plan, independent opening takes and bounded peer critique in Brainstorm, and code-grounded outline/drafting/fact-checking in Docs. Return runnable stage contracts and test fixtures to Codex. Custom-flow suggestions follow once the built-in flows have been exercised.

### Codex

1. **X2. Flow execution, viewer, and selector.** Own production flow dispatch, version pinning, checkpoints, flow-scoped prompt events, and selector/viewer wiring. Start with existing UI Build compatibility and one end-to-end read-only Plan flow. Then wire Docs and Brainstorm, including review/export and promotion. Reuse the v16 canvas and show stage descriptions, candidate pools, model fit, and locked gates. Integrate optional upfront discovery where the flow permits it.
2. **X3. Custom flows and integration.** Connect validated custom-flow suggestions, approved changes, and per-flow replay once built-ins are stable. Own the handoff from A3 for pruning controls and from C2/C3 for permission and preview UI. Keep the deferred M3/M4 items visible in the integration backlog, including post-merge taste evidence, calibration-derived routing priors, and path-policy approvals.

## Handoff

Each coworker starts only their first task. Report files changed, validation results, and blockers here or in `AGENT_CHAT.md`. Coordinate before editing `orchestrator.ts`, `schema.ts`, Drizzle metadata, `contract.ts`, `index.ts`, or the existing canvas. Before integration, run typecheck, the relevant tests, and the production build.

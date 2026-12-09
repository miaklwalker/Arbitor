# Stage handoffs and clean-room boundaries

[PLAN.md](../PLAN.md) describes the overall workflow. The application sends the built-in handoffs from [prompts.ts](../src/main/orchestrator/prompts.ts) and invokes them from [orchestrator.ts](../src/main/orchestrator/orchestrator.ts). Use these boundaries when adding a stage, changing a prompt, or reviewing a trace.

| Stage | Inputs and scope | Output |
|---|---|---|
| Idea classification | Supplied idea only | Work-type tags |
| Design Arena | Idea, feedback, and directly relevant UI references when needed | Self-contained HTML mockups and short pitches |
| Behavior | Selected prototype, request, feedback, and clarifications. Uses a scratch directory and receives no project path | Observable behavior and acceptance criteria. Optional decision preview, blocking question, or targeted return to Design |
| Split | Locked behavior, original request for explicit implementation constraints, and the pinned, committed planning worktree | Minimal tasks, separate file reservations, shared public test contract, and an existing verification command |
| Build | Assigned task, spec, shared contract, and source files in its own worktree | Production code. Leave test execution to Verify |
| Test | Assigned task, spec, shared contract, and relevant existing test fixtures in its own worktree | Focused regression tests. Leave implementation discovery and execution of the new tests to Verify |
| Verify | Assembled worktree with both tracks | Check changed code and test coverage, run the supplied command, and attribute actionable findings |
| Review and learning | Supplied results, diff, decisions, and applicable guidance | Advisory feedback, reflections, suggestions, or learning evidence. The developer authorizes merges and workflow changes |

## Extending the workflow

- Behavior can ask a focused product question when the supplied prototype and request leave a consequential choice open. Missing repository details belong to Split. Split shares exact public names, signatures, or accessibility queries when the independent tracks need them.
- Build and Test may ask for a developer decision using `ASK_DEVELOPER:` followed by one question. Behavior, Split, and Verify use their structured question field. Keep authored tests and implementation separate until Verify.
- Keep required schemas, write reservations, the clean-room boundary, and correctness verification intact when changing prompts or trying a prompt variant. Prompts guide Build and Test behavior. Existing runtime policy remains the enforcement boundary.
- Behavior discourages tool use before a provider receives the task. Claude’s common tool list is disabled for this stage, permission requests received by Arbiter are rejected, and the Codex subprocess uses read-only mode. Provider-native reads that do not pass through those callbacks are still provider-controlled.

## Verifying a change

Use `npm run typecheck`, `npm test -- --no-cache`, and `npm run build`. The [orchestrator integration test](../src/main/orchestrator/loop-back.test.ts) checks the actual prompts passed to runtime. The [Codex adapter test](../src/main/agents/openai.test.ts) checks the Behavior sandbox argument with a test double.

For a live check, look at a small next run’s Behavior trace. Its handoff should contain the chosen prototype and no project path, and the agent should return a focused spec or a genuine blocking question. Treat any file exploration as a regression to investigate. Build should make production changes, Test should author the agreed regression coverage, and Verify should be the first stage to execute the combined change and its tests.

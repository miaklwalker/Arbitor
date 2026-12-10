# Custom flows milestone 1

A user describes a flow in plain language. The Architect returns an editable proposal. The user can request a revision, then approve the proposal and pick the saved flow from Saved Ideas. Starting the idea runs the approved stages and saves the result for later review.

## First end-to-end example

The user asks for a website body copy flow. At run time, they enter the brief in Arbiter’s usual Intent field. The Architect proposes three stages that work from that brief.

| Stage | Role | Inputs | Output |
| --- | --- | --- | --- |
| First draft | Agent writes the first pass and can ask a focused question if blocked | Original request | Draft copy |
| User feedback | User reviews the draft and says what to change | Draft copy | Feedback |
| Final polish | Agent revises the draft using the feedback | Draft copy and user feedback | Final copy in Markdown |

The Architect can revise this sequence when the user says, for example, “Ask me who the audience is before drafting.” Approving a flow saves a definition. Starting a saved idea is a separate action that creates a run.

## Shared contract

Use [custom-flows.ts](../../src/shared/custom-flows.ts) for the draft, stage inputs, approved version, run state, and editor callbacks. Only agent and user stages are supported in this milestone. The last stage produces the final Markdown and must be an agent stage. All inputs refer to the original request or a stage earlier in the sequence. An agent stage names its role, instructions, and expected output. For a user stage, the runner presents the referenced outputs with its question. Planned questions and agent clarifications can include a static HTML preview and suggested answers. The preview uses the expandable Design Arena frame, while the question card collects the answer.

Use stable, unique stage IDs within a draft so unchanged stages can retain their identity when revised. Draft validation in the main process should reject blank fields, duplicate IDs, invalid references, missing stages, unsupported kinds, and a user stage as the final stage. Use a bounded stage count of 12 and cap input, output, and draft sizes before storing or invoking agents.

The app generates flow, version, and run IDs. Use a `custom:` prefix for flow IDs so they can share the Saved Ideas dropdown with built-ins. Runs pin an immutable version. A running agent receives only the stage instructions and declared inputs, with one model call at a time and text artifacts as data. Run agents in isolated scratch with no repository, connector, or write access. The editor receives no tools. The main process enforces execution permissions independently of the generated draft.

## Ownership

| Owner | Handoff | Owns |
| --- | --- | --- |
| Claude Code | [Persistence and execution](claude-code.md) | `src/main/custom-flows/` and, if needed, database schema and migration |
| Gemini Hydrogen | [Flow authoring UI](gemini-hydrogen.md) | `src/renderer/src/custom-flows/` |
| Codex | [Architect and integration](codex.md) | Shared contract, Architect, app wiring, Saved Ideas, and full integration |

The current checkout has local changes for the built-in Plan flow. Preserve them. Co-workers should work in separate worktrees from the same base and copy the shared contract into each before starting if it is still uncommitted. Do the same for their handoff files if they are not visible from the worktree. Keep each patch within the ownership above so it can merge alongside Plan.

The next milestones can add explicit parallel debate branches for Electric Monks and typed connections, dry runs, validation, and destination approval for ETL.

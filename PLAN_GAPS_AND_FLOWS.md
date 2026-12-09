# Arbiter — Plan Gaps & Next Features (`PLAN_GAPS_AND_FLOWS.md`)

Audit of existing plan documents ([PLAN.md](PLAN.md), [ANTIGRAVITY-M2.md](ANTIGRAVITY-M2.md), [ANTIGRAVITY-M3.md](ANTIGRAVITY-M3.md), [ANTIGRAVITY-M4.md](ANTIGRAVITY-M4.md)) against the current codebase and original project vision, plus design specs for the next set of user-requested features.

---

## 1. Audit: What Is vs. Isn't in Existing Plan Docs

### Already Documented in `PLAN.md` (Still Unbuilt / Deferred)

These gaps were captured in [PLAN.md](PLAN.md) or the M2–M4 handoffs and still remain open in code:

1. **Dual Clean-Room Test Track (Behavioral Oracle + Unit Spec)** — *Documented in `PLAN.md §10` ("open, my call before M2 starts"), explicitly deferred in `ANTIGRAVITY-M2.md`.*
   - Today `WorkerTrack` (`src/shared/models.ts`) is still `"build" | "test"`. Splitting `"test"` into a black-box **Behavioral Oracle** track (UI/user behavior) and a **Unit Spec** track (edge cases/boundaries) converging at Verify is still unimplemented.
2. **Automatic Bandit Pruning of Underperforming Arms** — *Documented in `PLAN.md §7.1`, deferred in `ANTIGRAVITY-M2.md`.*
   - `createModelRouter` (`src/main/routing/model-router.ts`) ranks candidates and records wins/losses, but does not yet automatically prune consistently weak arms from default pools (while always asking before removing a whole stage).
3. **Automatic Resume at Quota Reset Time** — *Documented in `PLAN.md §8`.*
   - `Orchestrator` (`src/main/orchestrator/orchestrator.ts`) persists `modelLimits` reset timestamps and reroutes across non-Opus fallbacks, but when all eligible models or Opus Verify hit limits, it pauses for a manual `Retry` click instead of scheduling an auto-resume timer.

---

### Gaps Missing from `PLAN.md` (Code & Original Vision Gaps)

These items came up in early goals or exist as architectural gaps not covered by `PLAN.md`:

1. **Model Stats, Rankings & Performance View (No UI)**
   - **Goal gap:** Day-1 goal included seeing stats such as how models rank over time across tasks.
   - **Current state:** SQLite already captures `bandit_arms`, `routing_observations`, `decisions`, and token counts (`stage_runs.input_tokens` / `output_tokens`), while `PLAN.md §7.3` only prohibited surfacing raw `taste_notes` in the regular UI. There is currently **no UI** to inspect model win/loss rankings per stage/work-type, preference trends, or token/run history.
2. **Topology Fast-Forward Replay Player (No UI)**
   - **Plan gap:** `TopologyRecorder` (`src/main/topology.ts`) writes every graph snapshot and `FlowEvent` to `topology_events`, and `AGENT_CHAT.md` logs this as a requested feature, but `PLAN.md` has no spec for a replay player and no UI exists to scrub or fast-forward past runs.
3. **Optional Pre-Design Discovery / Interview Step**
   - **Goal gap:** Original goal #1 started with a high-end model deciding whether it needed to interview the user *before* creating a plan.
   - **Current state:** `PLAN.md §3` replaced this with Idea → Design Arena → Behavior (1 interaction question) → reactive `specGap` interruptions. That works well for UI features, but for non-UI, backend, or exploratory tasks there is no lightweight upfront clarifying pass before branching into work.
4. **Concurrent `specGap` Overwrite Bug in Parallel Tasks**
   - **Code gap:** `Orchestrator.specGap` (`src/main/orchestrator/orchestrator.ts`) is a single scalar slot (`this.specGap = ...`). If multiple parallel tasks trigger `askSpecGap()` concurrently, the later call overwrites the earlier prompt and strands the first task's `Promise`. Should be a FIFO queue (`specGapQueue[]`) surfaced one modal at a time.
5. **Live Permission & Shell Scope Parity for OpenAI Codex**
   - **Plan/runtime gap:** Added after `PLAN.md` via `@tanstack/ai-codex` (`codex exec`). Because `approvalPolicy: "never"` cannot pause mid-tool-call, `enforceScopeAfter()` checks and reverts out-of-scope file edits *after* Codex finishes rather than prompting live like Claude Code / ACP, and `ask`-tier shell commands are fenced by Codex's `workspace-write` sandbox instead of raising `PermissionCard`.
6. **Live Running App Preview in Review**
   - **Current state:** `ReviewCard` (`src/renderer/src/modal.tsx`) displays the real integrated git diff (`changes`) plus the static Stage-2 HTML sketch (`concept`), rather than optionally spinning up or previewing the actual built app/component when the target project supports a preview/dev command.
7. **Structural Workflow Evolution Beyond Fixed 6-Column Advisory Steps**
   - **Plan gap:** `PLAN.md §3` and `ANTIGRAVITY-M4.md` intentionally locked the 6 canvas columns (`CANVAS_STAGES` in `src/main/workflow/graph.ts`) and restricted AI-proposed steps to read-only `"advisory-review"` passes attached to 4 fixed slots. Models cannot yet propose or build genuinely different workflows/branches for non-UI tasks (covered by Feature B below).

---

## 2. New Side Features Specification

### Feature A: Saved Ideas (Idea Backlog / Parking Lot)

Allow capturing an idea immediately without launching agents, worktrees, or billing/quota usage.

* **User flow (`v16` minimal style):**
  * In `01 · INTENT` (`IdeaCard`), keep `Start ↵` as the primary action and add a quiet secondary button **`Save for later`**.
  * Saving clears/confirms quietly without lighting canvas paths, preserving optional target `project` and chosen `flow` (Feature B).
  * Show a subtle `Saved (N)` trigger in `01 · INTENT` (or header when idle) opening a compact centered modal list where saved ideas can be **started (`Start →`)**, **edited**, **reassigned to a project/flow**, or **archived/deleted**.
* **Storage (`src/main/db/schema.ts`):**
  * Add a `saved_ideas` table (`id`, `projectId` nullable, `flowId`, `title`, `prompt`, `notes`, `status: "saved" | "promoted" | "archived"`, `promotedFeatureId` nullable, `createdAt`, `updatedAt`) rather than inserting partial `features` rows with empty checkpoints.
* **Learning tie-in:**
  * Saving does not emit bandit observations until an idea is actually promoted and run.

---

### Feature B: Separate Purpose-Built Flows per Kind of Work

Move away from forcing every kind of request through the UI-centric `Idea → Design → Behavior → Build & Test → Verify → Review` pipeline. Support multiple **Flow Definitions**, all running on the same `AgentRuntime`, `ModelRouter` bandit (scoped by `flowId × stage × workType`), `TasteStore`, `PermissionBroker`, `RunHub`/`RunInspector`, and `v16` canvas renderer.

#### Initial Flow Library

1. **`feature-ui` — UI Feature Build (Current Core Pipeline)**
   * Stages: `Idea → Design Arena → Behavior → Build & Test (Code + Behavioral Oracle + Unit Spec) → Verify (Opus) → Review`.
   * Invariants: Clean-room build/test isolation and Opus correctness verification remain locked and non-removable.
2. **`plan-flesh-out` — Plan & Architecture Flesh-Out**
   * Purpose: Turn a rough notion into a concrete, decision-tested spec / implementation plan (markdown artifacts or repo docs) without prematurely writing code.
   * Stages:
     1. **Seed Idea** (prompt + optional target repo)
     2. **Clarify / Interview** (Opus asks 2–5 high-leverage questions only if needed; skipped automatically if prompt is already crisp)
     3. **Draft Plans** (parallel multi-model architectural/plan drafts, e.g., Opus + Hydrogen + GPT)
     4. **Cross-Critique** (independent model(s) surface risks, edge cases, and simpler alternatives)
     5. **Decisions** (interactive `v16` decision cards for open architectural fork points)
     6. **Final Plan** (synthesized plan + ticket/milestone breakdown; Review lets user export/save to repo, `Pass`, or immediately promote to a `feature-ui` / build run)
3. **`docs` — Documentation Flow**
   * Purpose: Write, update, or reorganize docs grounded directly in the real codebase.
   * Stages:
     1. **Topic & Audience** (what to document, target files/audience)
     2. **Codebase Grounding** (read-only trace of actual symbols, configs, and behavior)
     3. **Outline Arena** (models propose 2–3 doc structures; user picks one)
     4. **Drafting** (parallel writers across doc sections in scoped worktrees)
     5. **Fact & Link Verify** (Opus checks every file path, symbol name, CLI flag, and example against the live repo — no hallucinated APIs)
     6. **Review Diff** (`Pass ✓` merges doc files, or `"Not quite right..."` sends sections back)
4. **`brainstorm` — Multi-Model Roundtable & Debate**
   * Purpose: Explore open problems where each model hears what the user said, sees peers' proposals after Round 1, and refines/challenges ideas until the strongest idea emerges.
   * Stages:
     1. **Prompt / Problem** (user frames the question, constraints, and criteria)
     2. **Opening Takes** (all enabled pool models respond independently in parallel, read-only)
     3. **Debate / Critique Rounds** (configurable 1–3 rounds, or interactive: each model reads anonymized or attributed peer positions + any mid-debate steering note from the user, either building on another take, exposing flaws, or proposing a synthesis)
     4. **Synthesis & Convergence** (coordinator model distills the surviving strongest options, key agreements, and unresolved trade-offs)
     5. **Outcome Card** (user picks a winning direction, asks for another debate round with a nudge, saves the summary, or spins the winner straight into a `plan-flesh-out` or `feature-ui` run)
5. **Custom & Evolving Flows (M4+)**
   * Generalize `WorkflowGraph` (`src/main/workflow/graph.ts`) from hard-coded 6-stage `CANVAS_STAGES` validation to typed **Flow Graphs** supporting code-mutating flows (which enforce clean-room + Verify invariants) and non-code flows (which use read-only workspaces + grounding/synthesis gates).
   * Let the post-run suggestion engine propose new custom flows or flow-specific stage tweaks as you use Arbiter across providers.

#### Continuous Cross-Provider Learning Across Flows
* Extend `LearningStage` (`src/main/orchestrator/learning.ts`) from the 4 code stages to support flow-scoped stage IDs (`flowId:stageId`), so the Thompson-sampling bandit learns which models excel at brainstorming, critiquing plans, writing docs, designing UIs, writing tests, or implementing backend code.

---

### Feature C: Flow Viewer & Selector ("View These Flows")

Make flows easy to see, understand, and inspect without turning Arbiter into a noisy workflow editor.

* **Flow Selector in `01 · INTENT`:**
  * Quiet pill selector (`UI Build`, `Plan`, `Docs`, `Brainstorm`, plus any saved custom flows; optional `Auto` suggestion based on prompt).
  * Selecting a flow immediately updates the `StageCanvas` stages/columns visible behind the modal scrim so you see the exact network shape before hitting `Start ↵`.
* **Dedicated Flow Viewer Modal / Drawer (`Flows`):**
  * Accessible from the header alongside `Providers` (plus `Stats & Replay` for the missing ranking/replay views).
  * Renders each flow using the **same `v16` `StageCanvas` visual language** (columns, candidate model nodes, wispy edges, lock icons on mandatory gates).
  * Clicking any stage inside the Flow Viewer shows a quiet detail card:
    * Stage role & whether it pauses for user input vs. runs automatically
    * Candidate model pool & current top bandit-ranked model for this project/work type
    * Summary of the handoff prompt & invariants (e.g., clean-room / Opus-only / read-only)
    * Ability to pin/toggle models per flow stage cleanly, or open past runs / replay (`topology_events`) executed on that flow.

---

### Feature D: Kindness & Respect Toward All Agents

Every model across `Claude Code`, `Antigravity`, and `OpenAI` is treated as a respected collaborator doing real work — never adversarial, scolding, or dismissive.

* **Prompt & Handoff Tone (`src/main/orchestrator/prompts.ts`, `taste/prompts.ts`, `suggestions/prompts.ts`):**
  * Write system instructions and task briefs with courtesy and clear rationale (*"Thank you for taking on..."*, *"Please limit edits to your assigned files so parallel teammates don't hit merge conflicts"* instead of clipped prohibitions alone).
  * Explain clean-room separation constructively as mutual clarity rather than distrust.
* **Respectful Feedback & Retry Prompts (`src/main/orchestrator/orchestrator.ts`):**
  * Replace blunt retry wording (such as `"Your last attempt changed nothing."`) with supportive, specific framing (*"Thank you for working on this — no file changes were detected on that pass, so here is additional clarification to help unblock the next step."*).
  * Format Verify fault notes cleanly as actionable observations for the receiving model rather than blame.
* **Fair Attribution & Neutral UI Language:**
  * Credit contributing models clearly on prototypes, brainstorm positions, verification summaries, and `RunInspector` headers.
  * When bandit routing or stats (`Model Stats`) rank one model above another for a task type, present it neutrally as *task fit / preference history* rather than calling any model "bad" or "failed".
  * Handle interruptions (`Stop`), missing CLIs, and quota limits gracefully (*"Paused cleanly while waiting for usage window reset"*), preserving checkpoints and worktrees with zero harsh messaging.

---

## 3. Suggested Implementation Order

1. **Stabilize & Finish Open `PLAN.md` Foundations:**
   - Queue `specGap` prompts instead of overwriting a single slot (`orchestrator.ts`).
   - Add **Dual Test Track** (`oracle` + `unit` alongside `build`) if Michael confirms M2 split.
2. **Saved Ideas (`Feature A`) + Model Stats / Topology Replay (`§1 Gaps #1–2`):**
   - Low-risk additions to SQLite + quiet `v16` modals/drawers using data already persisted.
3. **Kindness & Respect Pass (`Feature D`):**
   - Audit and soften all prompt templates (`prompts.ts`, `taste/prompts.ts`, `suggestions/prompts.ts`, `orchestrator.ts`, UI status strings) across providers.
4. **Multi-Flow Engine + Flow Viewer (`Features B & C`):**
   - Generalize `WorkflowGraph` and `StageCanvas` columns to read stage definitions from a `FlowDefinition` registry (`feature-ui`, `plan-flesh-out`, `docs`, `brainstorm`), add `Brainstorm` peer-roundtable orchestration, and wire the Flow Selector + Flow Viewer modal.

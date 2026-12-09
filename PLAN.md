# Arbiter — Implementation Plan

Personal, single-user tool. It runs coding models across my Claude Code and Antigravity subscriptions, and over time it learns how I like apps built. The aim: I describe a feature, and Arbiter delivers it well tested, working, and looking the way I like.

> **UI rule:** `arbiter_wispy_v16.html` is the UI. Port it exactly, pixel-for-pixel: the same canvas, stages, modals, Design Arena, chips and reflection. The backend plugs into v16; v16 doesn't change to suit the backend. Any later UI change goes through Arbiter's own Design Arena once Arbiter is building itself.

---

## 1. Principles

1. **Zero agent management.** No terminals, no starting or tending sessions by hand. Arbiter owns every agent process.
2. **Decisions come to me as pop-ups.** Any stage can show a v16-style centered modal (options, previews, permission requests). Lots of choices are welcome. Babysitting processes isn't.
3. **Testing and verification can never be removed.** No workflow edit, suggestion or pruning can remove them.
4. **Tests and code are written independently.** They're built in parallel from the same spec in isolated sessions, and neither track sees the other until Verify.
5. **Learn from choices, not stated rules.** Picks, rejections, verify loops and accepts drive the learning. My taste is stored privately and never shown back in the UI.
6. **Personal only.** One user, my own subscriptions. No auth, sharing or distribution.

---

## 2. Architecture

```
┌──────────────────────────── Electron app ────────────────────────────┐
│ Renderer: v16 UI (canvas + modals), unchanged visually               │
│   ▲ IPC (typed events: stage updates, modal requests, user answers)  │
│ Main process (Node)                                                  │
│   ├─ Orchestrator: runs the stage graph, checkpoints every handoff   │
│   ├─ Agent runtime: TanStack AI over ACP                             │
│   │     ├─ Claude Code account  (Opus, Sonnet, …)                    │
│   │     └─ Antigravity account  (Gemini models, …)                   │
│   ├─ Permission broker: TanStack AI permission hook → policy → modal │
│   ├─ Workspace manager: git worktrees + file reservations            │
│   ├─ Router: Thompson-sampling bandit (model × work type × stage)    │
│   ├─ Learner: taste profile, prompt gardener, workflow suggestions   │
│   ├─ Quota monitor: per-account limit state, reroute/pause           │
│   └─ Store: SQLite (Drizzle) in ~/Library/Application Support/Arbiter│
└──────────────────────────────────────────────────────────────────────┘
```

- **Shell:** Electron. The main process starts all ACP agent processes as hidden child processes. It keeps the Mac awake while runs are active (`powerSaveBlocker`).
- **Agent runtime:** TanStack AI with its ACP adapters, already proven in my homework-helper app. Every model call and agent session goes through one `AgentRuntime` interface, so the orchestrator never knows which provider it's talking to.
- **IPC contract:** the renderer only renders state and sends answers. The orchestrator sends `stage:update`, `node:update` and `modal:request` (with a typed payload per modal kind). The renderer replies with `modal:answer`. v16's `state` object becomes a projection of orchestrator state.

---

## 3. The workflow (v16's six stages)

| v16 stage | What runs | Who decides |
|---|---|---|
| **Idea** | I describe the feature. Opus tags its work type(s) in the background. | me |
| **Design** (Design Arena) | Each Design model makes 3 prototypes (about 6 total) as rendered HTML. | I pick one, or use chips and text to send it back |
| **Behavior** | The spec model defines observable behavior using the request and chosen prototype. It asks only when a developer decision would materially change the result. Split owns repository discovery. | me when needed |
| **Build & Test** | **Split (internal):** the locked spec is broken into tasks, each reserving the files it expects to touch, and the canvas fans out one wisp per task. Each task then runs an implementation track and a test-authoring track from the same spec and public contract, in isolated sessions. Verify runs the tests. | automatic, with permission pop-ups when needed |
| **Verify** | **1. Correctness (Opus-class only):** checks that the tests really test the spec and the code passes them. **2. Taste review:** a second, bandit-picked model checks the code is written the way I like (naming, structure, fit). | automatic |
| **Review** | Exactly as v16: Pass, or "Not quite right…" (chips + text → back to the Design Arena). On pass, the optional reflection cards: pick one, None, or Skip. Then a ready branch for me to merge. | me |

The [stage handoff guide](docs/stage-handoffs.md) describes each stage’s inputs, output, and verification boundaries.

### Verify loop
- Opus labels each failure as a **test fault**, **code fault** or **spec gap**.
- Test faults go back to the test track and code faults to the build track, with the verifier's notes. Spec gaps come to me as a modal.
- After **3 loops** the feature comes to me. Each loop counts against that path in the bandit.

### Finish line
- Task worktrees are merged into a feature branch and the full suite runs again. Then the Review modal opens.
- **I merge into main.** Nothing is pushed to a remote without asking.

### Workflow representation
- A **versioned stage graph** stored in SQLite. Each stage holds a role, a candidate model pool, a handoff prompt (versioned), required outputs, and a `locked` flag (Build & Test, Verify).
- v16's six stages are how it's displayed. Split and Taste are sub-steps and appear as node states, not new columns.
- I can edit model pools exactly as v16 does now (click a stage title → toggle or pin models).

---

## 4. Parallelism: worktrees + file reservations

- One git worktree and branch per task: `arbiter/<feature-id>/<task-id>`.
- During Split, each task declares the files and globs it expects to touch. The scheduler won't run two tasks with overlapping reservations at the same time.
- Agents get an Arbiter MCP tool, `reserve_files(paths)`, to ask for more files during a run. If another task holds them, the agent waits or is told to work around them.
- Test files are reserved by the test track and blocked for the build track (via the permission broker), so the build track can't edit the tests.
- The build and test tracks can't see each other's worktrees or output until Verify.

---

## 5. Permissions: policy + escalate

TanStack AI's permission hook → **policy engine** → allow, deny, or **escalate to a v16 modal**.

- **Allowed automatically:** edits inside the task worktree, running tests, lint and typecheck, and installing from the lockfile.
- **Escalated:** writes outside the worktree, network or deploy, `git push`, destructive commands, and new dependencies.
- My approve and deny choices are recorded. When a pattern repeats, the policy proposes a rule through the one-suggestion-per-run channel (§7.5).

---

## 6. Data model (SQLite + Drizzle)

Core tables (names are a starting point):

- `projects`: repo path, detected stack, per-project overrides
- `accounts`: Claude Code / Antigravity connection, models available, quota state, reset time
- `models`: id, provider, class (opus-class etc.), first_seen
- `work_types`: taxonomy (seed set + accepted splits), parent_id
- `features`: idea text, work types, project, status, workflow_version_id
- `workflow_versions`: stage graph JSON, parent version, created_by (onboarding / me / suggestion)
- `stage_runs`: feature, stage, model, prompt_variant, ACP session id, status, checkpoint blob, timings
- `tasks` + `file_reservations`: task, worktree, globs, holder, state
- `artifacts`: prototypes, behavior previews, specs, diffs, test reports
- `decisions`: every modal answer (picks, rejects, chips, text, reflection choice, permission answers)
- `verify_findings`: fault class, loop number, notes
- `bandit_arms`: (scope, work_type, stage, arm) → α, β, last_updated (arm = model or prompt variant)
- `prompt_variants`: stage, version, text, parent, status (active / challenger / retired)
- `taste_notes`: private distilled preferences, scope (global / project / work type), evidence links. **Never shown in the UI** except in the hidden inspect/reset view.
- `suggestions`: kind (workflow / taxonomy / policy), payload, status (added / tried-once / declined), suppression state

---

## 7. Learning

### 7.1 Model routing: Thompson-sampling bandit
- One arm per (work type × stage × model). The arm's α/β come from: my picks and rejections in the Arena/Behavior/Review, verify loops (losses), first-pass verifies (wins), and final accept or reject.
- **Fair trial:** a newly detected model starts with an optimistic prior.
- **Favourites get challenged:** evidence decays over time, so a clear winner still loses a sample now and then.
- **Pruning:** an arm whose belief stays below a threshold over N trials is dropped from that stage's default pool without asking. Removing a whole *stage* always asks first.
- Global weights with per-project overrides, so what's learned carries over between apps.
- Runs rerouted because of usage limits don't count as losses for the limited model.

### 7.2 Work-type taxonomy
- Seed set: UI/visual, API/backend, data/schema, refactor, bugfix, infra/tooling, tests.
- When the tags keep clustering, Opus proposes a split (e.g. UI → forms vs dashboards), offered through the suggestion channel.

### 7.3 Taste profile (hidden)
- Inputs: Arena picks, Behavior picks, "Not quite right…" chips and text, reflection choices, accept/reject, and edits I make afterwards.
- Opus distills these into `taste_notes`, which are injected only into agent prompts (Design, Behavior, Taste review, handoffs).
- The UI shows choices and outcomes, never the stored notes. The v16 reflection cards show a candidate rule at the moment I choose, and after that it's never shown back to me.
- A hidden **Settings → Inspect / reset taste** view is the only way to see the notes, for correcting a wrong belief.
- Chips (like v16's "Lighter spacing", "Simpler layout") are generated per result by Opus and asked only when the belief is uncertain, so questions get rarer over time.

### 7.4 Handoff prompt tuning (invisible)
- Each stage's handoff prompt is versioned. Variants are bandit arms in the same router.
- Every N runs, the **prompt gardener** (Opus) reads recent decisions and findings and proposes a changed variant as a challenger.
- It's promoted quietly when it wins, and rolled back automatically if first-pass verify rate or my accept rate drops.

### 7.5 Workflow suggestions
- At most **one per finished feature**, shown in the Review reflection area: **Add**, **Try once**, or **Decline**.
- A declined idea is suppressed unless new evidence supports it.
- Suggestions can never remove Build & Test or Verify.

### 7.6 Meta jobs
Work-type tagging, chip and reflection writing, taste distillation, prompt gardening and workflow suggestions always run on **Opus via Claude Code**. They're kept out of the bandit, so the learner isn't scoring itself.

---

## 8. Usage limits & durability

- **Quota monitor:** tracks each account's limit state from ACP errors and usage signals.
- **Rerouting:** if a stage's chosen model is limited, the bandit picks the next-best available model. If nothing suitable is free, the run pauses and resumes on its own at the reset time. **The Opus verifier waits for Opus** and never downgrades.
- **Checkpoints:** every handoff saves stage state, outputs and the ACP session id. On restart, unfinished stages resume (ACP session resume where possible, otherwise the stage restarts in its existing worktree).

---

## 9. Onboarding (agent-driven)

1. **Connect:** detect the Claude Code and Antigravity logins through ACP and list the models available.
2. **Scan (optional):** point it at a repo to detect stack and conventions.
3. **Propose:** show the default graph (v16's six stages and default model pools). I edit it on the canvas.
4. **Calibrate:** 3–5 quick A/B questions in v16 modals to seed the taste profile and routing priors.

After that, learning takes over and suggestions arrive one per run.

---

## 10. Milestones

- **M1: Thin end-to-end.** Electron shell with v16 ported exactly. TanStack AI over ACP for both accounts. Fixed default graph. Worktrees + reservations. Permission broker + modals. SQLite logging and checkpoints. *Done when:* one real feature goes Idea → Review → ready branch with no terminal ever opened.
- **M1.5: Arbiter builds Arbiter.** Add the Arbiter repo as a project. From here on, the remaining milestones are built *as features through Arbiter itself*, so it learns my taste on its own codebase.
- **M2: Routing + feedback.** Bandit, decision capture, quota rerouting, verify fault labelling and loops.
  - *Open, my call before M2 starts:* split the clean-room test track in two: a **behavioural oracle** (black-box user/UI behaviour, an Opus-class or Hydrogen model) and a **unit spec** track (boundaries and edge cases, a fast model such as Sonnet or Hydrogen (low)), both converging at the verifier. M1 keeps one test track.
- **M3: Taste.** Hidden taste profile, per-result chips, reflection wired to `taste_notes`, Taste review step, full Design Arena fan-out.
- **M4: Self-evolution.** Prompt gardener, workflow and taxonomy suggestions, policy-rule suggestions, onboarding calibration, inspect/reset taste view.

---

## 11. Open items to verify during M1

- The exact TanStack AI ACP adapter APIs for Claude Code and Antigravity (session resume, permission hook payloads, model listing).
- How each provider signals usage limits over ACP, which the quota monitor depends on.
- Whether the Antigravity ACP path exposes non-Gemini models, which affects the Design Arena model pools.

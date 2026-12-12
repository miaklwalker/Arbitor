# Taste Test

**What it is.** A run mode, not a new flow. A Taste Test runs a request through the whole workflow on the same canvas, with the same stages and agents. Every decision that would normally open a modal for me is made by the **Taste Proxy** instead. The proxy decides only from what Arbiter has learned about my preferences. Permission prompts still come to me. At the end, a scorecard has me grade each choice the proxy made. The scores show how well Arbiter knows my taste, and History tracks them over time.

Start one with **Taste test** beside **Start** on the intent card.

## Ground rules

1. **One code path.** A Taste Test changes where an *answer* comes from, never how a stage runs. Each `show*` that would open a decision modal hands it to the proxy, and the answer goes through the handler my click would (`pickPrototype`, `submitBehaviorAnswers`, `lockBehavior`, `sendBack`). Every question for me goes through `Orchestrator.ask()`. That covers agent clarifications, spec gaps, and custom-flow `user` stages and `pick: "user"` arenas, so the main flow and custom flows share the path.
2. **Strictly preferences.** The proxy sees taste notes (`N…`), loved prototypes (`L…`), and my own past decisions of the same kind (`P…`), including my verdicts on earlier tests. It never sees which model made what: every `modelKey` is stripped, and the Arena stays blind. An answer that cites no listed evidence, or names nothing on offer, is **uncovered**, and a fixed default stands in: the first prototype, "agree" to every behavior, the first option or choice, "No stated preference; use your judgment.", or Pass.
3. **The test doesn't grade itself.** The proxy's choices live only in `taste_test_decisions`, never in `decisions`, so nothing that learns from my choices can read them. In a Taste Test, `decision()` writes nothing, `observe()` records nothing, and none of these run: `distillTaste`, prompt trials, the prompt gardener, workflow suggestions, or the Flow Architect's look-back.
4. **Policy still asks.** `PermissionBroker` is untouched. Quota pauses and resumes work as before.
5. **Nothing merges.** `pass()` never runs. The run ends at the scorecard, where I keep or discard the branch.

## What the proxy decides

| Site | In a Taste Test | Graded |
|---|---|---|
| Design Arena | Picks one card, and may say No to others | yes |
| Behavior triage | A verdict per item | yes |
| Interaction rule | Picks an option | yes |
| Questions (agents, spec gaps, custom-flow user stages and arenas) | Answers, or picks one of the choices | yes |
| Review | Pass, or one send-back to Design with chips (`PROXY_SEND_BACKS = 1`) | yes |
| Where findings go (verify failed, agent asks to revisit) | The agent's suggested target, otherwise the first allowed. After `PROXY_RETURNS = 2` automatic returns, the next one comes to me | no (logged) |
| Reflection cards, evolution suggestion | Never reached: they follow Pass | — |
| Permission prompts | **Still ask me** | — |

## Code

- `src/main/taste-test/proxy.ts`: the request types, the prompt, `resolveProxyAnswer` (validation, citations, defaults), `scoreTasteTest`, and `blind`.
- `src/main/taste-test/store.ts`: the `taste_tests` and `taste_test_decisions` tables (migration `0009_taste_test`). Each answer is recorded under a request key before it's acted on, so a resumed run replays it instead of asking again.
- `src/main/orchestrator/orchestrator.ts`, "Taste Test" section: `autoDecide`, `proxyRequest`, `proxyEvidence`, `proxyDecide`, `applyProxyDecision`, `autoReturn`, `endTasteRun`, `showTasteTest`, grading, and `finishTasteTest`. The proxy runs as the `tasteProxy` background role (Opus by default; it can be changed in the background-model settings).
- `src/renderer/src/taste-test-card.tsx` (scorecard) and `taste-test-view.ts` (its pure helpers). `mockup.tsx` was split out of `modal.tsx` so both can use it.

## Scorecard

- **Each decision:** what was offered, what Arbiter chose, its reasons, the preferences it cited and its confidence. I mark it **Agree**, **I'd choose otherwise…** (one of the options, or my answer in words, plus an optional why) or **Unsure**.
- **The result:** the concept, the live preview and the changed files (or the flow's output), and a rating: "Is this how you'd want it built?" from 1 to 5.
- **Scores:** agreement (agree ÷ agree+disagree), coverage (covered ÷ scored), calibration (1 − mean squared gap between confidence and verdict), and the number graded.
- **Finish:** **Keep** the branch for a manual merge, or **Discard** it (removes the feature and task branches). A flow without code just has **Done**.

On finish, each graded verdict becomes a `decisions` row of kind `taste-test-verdict` and `distillTaste` runs on them. A design verdict credits the card I'd pick (the proxy's, if I agreed) as a routing win, by the same rule `pickPrototype` uses. History → Fit & Findings lists every finished test with its scores.

## Not done

- The scorecard and the start button were built directly, in v16's existing styles. They haven't been through the Design Arena as PLAN's UI rule asks.

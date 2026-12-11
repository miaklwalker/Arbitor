import { randomUUID } from "node:crypto";
import type { CustomFlowOutput, CustomFlowRun, CustomFlowStage, FlowQuestionCard, CustomFlowVersion } from "#shared/custom-flows.ts";
import { pickedOption, resolveStageInputs, type StageCall, type StageInput, stepStage } from "./stage-step.ts";
import { CustomFlowNotFoundError, type CustomFlowStore } from "./store.ts";
import { CUSTOM_FLOW_LIMITS, CustomFlowValidationError, requireText } from "./validate.ts";

export { CHECK_FORMAT, checkPassed, outputDone, outputText, pickedOption, resolveStageInputs, stepStage, type StageCall, type StageExecutor, type StageInput, type StageStep } from "./stage-step.ts";

/** One declared input with its text. This is data, never instructions. */
export type CustomFlowResolvedInput = StageInput;

/** Everything an agent stage gets: its own definition and the declared inputs, nothing else. */
export interface CustomFlowAgentCall extends StageCall {
    runId: string;
    flowId: string;
    versionId: string;
}

/**
 * Makes one model call. It must run without tools, repository or write access, and
 * stop when `signal` aborts. An interrupted stage is called again, so it must have
 * no side effects.
 */
export type CustomFlowAgentExecutor = (call: CustomFlowAgentCall) => Promise<{ markdown: string; modelKey: string }>;

/** What to show the user while a run waits on them. */
export interface CustomFlowPrompt {
    runId: string;
    promptId: string;
    stageId: string;
    title: string;
    question: string;
    card?: FlowQuestionCard;
    inputs: CustomFlowResolvedInput[];
}

export interface CustomFlowRunnerOptions {
    store: CustomFlowStore;
    execute: CustomFlowAgentExecutor;
    /** Called after every persisted change, with the run as stored. */
    onChange?: (run: CustomFlowRun) => void;
    /** A check sent its stage's work back to `to`; the run is already on `to`. */
    onSendBack?: (run: CustomFlowRun, from: string, to: string) => void;
}

/** Promises resolve when the run stops advancing: waiting, paused or completed. */
export interface CustomFlowRunner {
    /** Persists a run without executing anything. Follow with `resume`. */
    create(input: { flowId: string; request: string; versionId?: string }): CustomFlowRun;
    start(input: { flowId: string; request: string; versionId?: string }): Promise<CustomFlowRun>;
    /** Continues a running or paused run. Safe to call repeatedly; no-op when waiting or completed. */
    resume(runId: string): Promise<CustomFlowRun>;
    /** `accepted` is false for a stale or duplicate `promptId`; the run is then unchanged. */
    answer(runId: string, promptId: string, answer: string): Promise<{ accepted: boolean; run: CustomFlowRun }>;
    /** Cancels the current agent call and pauses. Committed outputs stay. */
    abort(runId: string): CustomFlowRun;
    /** The pending question, or null when the run isn't waiting. */
    prompt(runId: string): CustomFlowPrompt | null;
    /** For app quit: cancels calls but leaves runs "running", to be resumed next launch. */
    dispose(): void;
}

/** The final Markdown of a completed run. */
export function finalMarkdown(run: CustomFlowRun): string | null {
    if (run.state.kind !== "completed") return null;
    const output = run.outputs[run.state.finalStageId];
    return output?.kind === "agent" ? output.markdown : null;
}

export function createCustomFlowRunner({ store, execute, onChange, onSendBack }: CustomFlowRunnerOptions): CustomFlowRunner {
    /** At most one drive loop per run, so overlapping calls never duplicate work. */
    const active = new Map<string, { controller: AbortController; done: Promise<CustomFlowRun> }>();

    const need = (runId: string): CustomFlowRun => {
        const run = store.getRun(runId);
        if (!run) throw new CustomFlowNotFoundError("run", runId);
        return run;
    };

    const versionOf = (run: CustomFlowRun): CustomFlowVersion => {
        const version = store.getVersion(run.versionId);
        if (!version) throw new CustomFlowNotFoundError("version", run.versionId);
        return version;
    };

    const changed = (run: CustomFlowRun): void => {
        try {
            onChange?.(run);
        } catch (error) {
            console.error("[custom-flows] onChange failed", error);
        }
    };

    function resolveInputs(version: CustomFlowVersion, run: CustomFlowRun, stage: CustomFlowStage): CustomFlowResolvedInput[] {
        const inputs = resolveStageInputs(stage, {
            request: run.request,
            stages: version.draft.stages,
            lookup: (id) => {
                const producer = version.draft.stages.find((s) => s.id === id);
                return producer ? { stage: producer, title: producer.title, output: Object.hasOwn(run.outputs, id) ? run.outputs[id] : undefined } : undefined;
            },
        });
        const size = inputs.reduce((sum, input) => sum + input.text.length, 0);
        if (size > CUSTOM_FLOW_LIMITS.stageInput) {
            throw new CustomFlowValidationError([`inputs of "${stage.title}": larger than ${CUSTOM_FLOW_LIMITS.stageInput} characters`]);
        }
        return inputs;
    }

    /** Advances `runId` stage by stage until it needs the user, fails or finishes. */
    async function drive(runId: string, signal: AbortSignal): Promise<CustomFlowRun> {
        for (;;) {
            let run = need(runId);
            if (signal.aborted || run.state.kind === "waiting" || run.state.kind === "completed") return run;
            const stageId = run.state.stageId;
            // Anything this loop writes applies only while the run is still on this stage.
            const onStage = (r: CustomFlowRun) => (r.state.kind === "running" || r.state.kind === "paused") && r.state.stageId === stageId;
            const write = (change: Parameters<CustomFlowStore["updateRun"]>[1]) => {
                const updated = store.updateRun(runId, (r) => (onStage(r) ? change(r) : null));
                if (updated) changed(updated);
                return updated;
            };
            try {
                const version = versionOf(run);
                const index = version.draft.stages.findIndex((s) => s.id === stageId);
                const stage = version.draft.stages[index];
                if (!stage) throw new Error(`Stage "${stageId}" is not in the approved version.`);
                if (stage.kind === "user") {
                    resolveInputs(version, run, stage);
                    write(() => ({ state: { kind: "waiting", stageId, promptId: randomUUID() } }));
                    return need(runId);
                }
                if (stage.kind === "builtin") throw new Error(`"${stage.title}" is a built-in UI Build stage; it runs only in that flow.`);
                if (run.state.kind === "paused") {
                    run = write(() => ({ state: { kind: "running", stageId } })) ?? run;
                    if (signal.aborted) return need(runId);
                }
                const next = version.draft.stages[index + 1];
                const step = await stepStage(stage, {
                    inputs: resolveInputs(version, run, stage), prior: run.outputs[stageId], signal,
                    execute: (call) => execute({ ...call, runId, flowId: run.flowId, versionId: run.versionId }),
                });
                // A result that arrives after an abort is dropped: the stage reruns on resume.
                if (!step || signal.aborted) return need(runId);
                if (step.kind === "done") {
                    write((r) => ({
                        outputs: { ...r.outputs, [stageId]: step.output },
                        state: next ? { kind: "running", stageId: next.id } : { kind: "completed", finalStageId: stageId },
                    }));
                } else if (step.kind === "pick") {
                    // The candidates are kept, so a restart asks again instead of running the arena twice.
                    write((r) => ({ outputs: { ...r.outputs, [stageId]: { kind: "arena", candidates: step.candidates, chosen: null } }, state: { kind: "waiting", stageId, promptId: randomUUID() } }));
                    return need(runId);
                } else {
                    // Back to the target: its work and everything after it is redone, with the findings as input.
                    const target = version.draft.stages.findIndex(({ id }) => id === step.to);
                    const redo = new Set(version.draft.stages.slice(Math.max(0, target), index).map(({ id }) => id));
                    const sent = write((r) => ({
                        outputs: { ...Object.fromEntries(Object.entries(r.outputs).filter(([id]) => !redo.has(id))), [stageId]: step.output },
                        state: { kind: "running", stageId: step.to },
                    }));
                    if (sent) {
                        try {
                            onSendBack?.(sent, stageId, step.to);
                        } catch (error) {
                            console.error("[custom-flows] onSendBack failed", error);
                        }
                    }
                }
            } catch (error) {
                if (signal.aborted) return need(runId);
                const reason = (error instanceof Error ? error.message : String(error)).slice(0, 2_000) || "The stage failed.";
                write(() => ({ state: { kind: "paused", stageId, reason } }));
                return need(runId);
            }
        }
    }

    function resume(runId: string): Promise<CustomFlowRun> {
        const current = active.get(runId);
        if (current) return current.done;
        const run = store.getRun(runId);
        if (!run) return Promise.reject(new CustomFlowNotFoundError("run", runId));
        // Nothing to execute, so no loop: one queued here could wake after an answer and duplicate it.
        if (run.state.kind === "waiting" || run.state.kind === "completed") return Promise.resolve(run);
        const controller = new AbortController();
        // Registered before the loop starts, so a re-entrant call from onChange or execute joins it.
        const entry = { controller, done: undefined as unknown as Promise<CustomFlowRun> };
        active.set(runId, entry);
        entry.done = Promise.resolve()
            .then(() => drive(runId, controller.signal))
            .finally(() => {
                if (active.get(runId) === entry) active.delete(runId);
            });
        return entry.done;
    }

    function create(input: { flowId: string; request: string; versionId?: string }): CustomFlowRun {
        const run = store.createRun(input);
        changed(run);
        return run;
    }

    return {
        create,
        resume,
        start: async (input) => resume(create(input).id),

        async answer(runId, promptId, answer) {
            const run = need(runId);
            if (run.state.kind !== "waiting" || run.state.promptId !== promptId) return { accepted: false, run };
            const text = requireText(answer, "answer", CUSTOM_FLOW_LIMITS.answer);
            const stages = versionOf(run).draft.stages;
            const waitingOn = stages.find(({ id }) => id === (run.state.kind === "waiting" ? run.state.stageId : ""));
            const made = waitingOn ? run.outputs[waitingOn.id] : undefined;
            const chosen = made?.kind === "arena" ? pickedOption(text, made.candidates.length) : null;
            if (waitingOn?.kind === "arena" && chosen === null) throw new CustomFlowValidationError(["Pick one of the options."]);
            // The check and the commit share a transaction, so only one answer can win.
            const updated = store.updateRun(runId, (r) => {
                if (r.state.kind !== "waiting" || r.state.promptId !== promptId) return null;
                const { stageId } = r.state;
                const next = stages[stages.findIndex((s) => s.id === stageId) + 1];
                const prior = r.outputs[stageId];
                const output: CustomFlowOutput = prior?.kind === "arena" && chosen !== null
                    ? { kind: "arena", candidates: prior.candidates, chosen, ...(pickedOption(text, prior.candidates.length) !== null && text.trim().length > 12 ? { why: text } : {}) }
                    : { kind: "user", answer: text };
                // Validation guarantees the last stage is an agent stage, so a wait always has a next stage.
                return { outputs: { ...r.outputs, [stageId]: output }, state: next ? { kind: "running", stageId: next.id } : { kind: "completed", finalStageId: stageId } };
            });
            if (!updated) return { accepted: false, run: need(runId) };
            // The loop that began the wait may not have unregistered yet. It has already returned.
            active.delete(runId);
            changed(updated);
            return { accepted: true, run: await resume(runId) };
        },

        abort(runId) {
            active.get(runId)?.controller.abort();
            active.delete(runId);
            const paused = store.updateRun(runId, (r) =>
                r.state.kind === "running" ? { state: { kind: "paused", stageId: r.state.stageId, reason: "Stopped. Resume to run this stage again." } } : null);
            if (paused) changed(paused);
            return paused ?? need(runId);
        },

        prompt(runId) {
            const run = need(runId);
            if (run.state.kind !== "waiting") return null;
            const { stageId, promptId } = run.state;
            const version = versionOf(run);
            const stage = version.draft.stages.find((s) => s.id === stageId);
            const made = stage ? run.outputs[stageId] : undefined;
            if (stage?.kind === "arena" && made?.kind === "arena") {
                return {
                    runId, promptId, stageId, title: stage.title, question: stage.question,
                    card: { choices: made.candidates.map((_, i) => `Option ${i + 1}`) },
                    inputs: made.candidates.map(({ markdown }, i) => ({ source: { kind: "stage", stageId }, label: `Option ${i + 1}`, text: markdown })),
                };
            }
            if (stage?.kind !== "user") return null;
            return { runId, promptId, stageId, title: stage.title, question: stage.question, ...(stage.card ? { card: stage.card } : {}), inputs: resolveInputs(version, run, stage) };
        },

        dispose() {
            for (const { controller } of active.values()) controller.abort();
            active.clear();
        },
    };
}

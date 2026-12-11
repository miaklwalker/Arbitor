import type { StageOutput, CustomFlowRun, FlowStage, FlowVersion, FlowQuestionCard } from "#shared/custom-flows.ts";
import { runStageSequence } from "./sequence.ts";
import type { StageCall, StageInput } from "./stage-step.ts";
import { FlowNotFoundError, type FlowStore } from "./store.ts";

export { CHECK_FORMAT, checkPassed, outputDone, outputText, pickedOption, resolveStageInputs, stepStage, type StageCall, type StageExecutor, type StageInput, type StageStep } from "./stage-step.ts";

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

/**
 * Asks you and waits, the same way for every flow (UI Build's added stages
 * included). "" means the question was withdrawn: the run stops there and asks
 * again when it resumes.
 */
export type FlowAsk = (question: string, card: FlowQuestionCard | undefined, inputs: StageInput[], stage: FlowStage, signal: AbortSignal) => Promise<string>;

export interface CustomFlowRunnerOptions {
    store: FlowStore;
    execute: CustomFlowAgentExecutor;
    ask: FlowAsk;
    /** Called after every persisted change, with the run as stored. */
    onChange?: (run: CustomFlowRun) => void;
    /** A stage's output was saved. */
    onOutput?: (run: CustomFlowRun, stage: FlowStage | undefined, output: StageOutput) => void;
    /** A check sent its stage's work back to `to`; the run is already on `to`. `redone`: the outputs it discarded. */
    onSendBack?: (run: CustomFlowRun, from: string, to: string, redone: Record<string, StageOutput>) => void;
}

/** Promises resolve when the run stops advancing: paused or completed. */
export interface CustomFlowRunner {
    /** Persists a run without executing anything. Follow with `resume`. */
    create(input: { flowId: string; request: string; versionId?: string }): CustomFlowRun;
    start(input: { flowId: string; request: string; versionId?: string }): Promise<CustomFlowRun>;
    /** Continues a running or paused run. Safe to call repeatedly; no-op when completed. */
    resume(runId: string): Promise<CustomFlowRun>;
    /** Cancels the current call (or question) and pauses. Committed outputs stay. */
    abort(runId: string): CustomFlowRun;
    /** For app quit: cancels calls but leaves runs "running", to be resumed next launch. */
    dispose(): void;
}

/** The final Markdown of a completed run. */
export function finalMarkdown(run: CustomFlowRun): string | null {
    if (run.state.kind !== "completed") return null;
    const output = run.outputs[run.state.finalStageId];
    return output?.kind === "agent" ? output.markdown : null;
}

/**
 * Keeps a flow's runs in the store and drives them with the stage sequence
 * every flow runs on. Nothing about how stages behave lives here: only where
 * the run's outputs and state are saved.
 */
export function createCustomFlowRunner({ store, execute, ask, onChange, onOutput, onSendBack }: CustomFlowRunnerOptions): CustomFlowRunner {
    /** At most one drive loop per run, so overlapping calls never duplicate work. */
    const active = new Map<string, { controller: AbortController; done: Promise<CustomFlowRun> }>();

    const need = (runId: string): CustomFlowRun => {
        const run = store.getRun(runId);
        if (!run) throw new FlowNotFoundError("run", runId);
        return run;
    };

    const versionOf = (run: CustomFlowRun): FlowVersion => {
        const version = store.getVersion(run.versionId);
        if (!version) throw new FlowNotFoundError("version", run.versionId);
        return version;
    };

    const changed = (run: CustomFlowRun): void => {
        try {
            onChange?.(run);
        } catch (error) {
            console.error("[custom-flows] onChange failed", error);
        }
    };

    /** Saves a change while the run is still going; a paused or finished run is left as it is. */
    const write = (runId: string, change: Parameters<FlowStore["updateRun"]>[1]) => {
        const updated = store.updateRun(runId, (r) => (r.state.kind === "completed" || r.state.kind === "paused" ? null : change(r)));
        if (updated) changed(updated);
        return updated;
    };

    async function drive(runId: string, signal: AbortSignal): Promise<CustomFlowRun> {
        const run = need(runId);
        if (signal.aborted || run.state.kind === "completed") return run;
        let stageId = run.state.stageId;
        try {
            const version = versionOf(run);
            const stages = version.draft.stages;
            const builtin = stages.find(({ kind }) => kind === "builtin");
            if (builtin) throw new Error(`"${builtin.title}" is a built-in UI Build stage; it runs only in that flow.`);
            // A paused (or older waiting) run continues on its stage.
            if (run.state.kind !== "running") {
                const resumed = store.updateRun(runId, (r) => (r.state.kind === "completed" ? null : { state: { kind: "running", stageId } }));
                if (resumed) changed(resumed);
            }
            const outputs = await runStageSequence({
                stages, all: stages, request: run.request, known: {}, saved: run.outputs, signal,
                execute: (call) => execute({ ...call, runId, flowId: run.flowId, versionId: run.versionId }),
                ask: (question, card, inputs, stage) => ask(question, card, inputs, stage, signal),
                onStage: (id) => {
                    stageId = id;
                    write(runId, (r) => (r.state.kind === "running" && r.state.stageId === id ? null : { state: { kind: "running", stageId: id } }));
                },
                onOutput: (id, output) => {
                    if (signal.aborted) return;
                    const saved = write(runId, (r) => {
                        const next = { ...r.outputs };
                        if (output) next[id] = output;
                        else delete next[id];
                        return { state: r.state, outputs: next };
                    });
                    if (!saved || !output) return;
                    try {
                        onOutput?.(saved, stages.find((stage) => stage.id === id), output);
                    } catch (error) {
                        console.error("[custom-flows] onOutput failed", error);
                    }
                },
                onSendBack: (from, to, redone) => {
                    const sent = write(runId, () => ({ state: { kind: "running", stageId: to } }));
                    if (!sent) return;
                    try {
                        onSendBack?.(sent, from, to, redone);
                    } catch (error) {
                        console.error("[custom-flows] onSendBack failed", error);
                    }
                },
            });
            // Stopped before the end (aborted, or a question withdrawn): resume picks up from the saved outputs.
            if (!outputs || signal.aborted) return need(runId);
            const last = stages.at(-1)!;
            write(runId, () => ({ state: { kind: "completed", finalStageId: last.id } }));
        } catch (error) {
            if (signal.aborted) return need(runId);
            const reason = (error instanceof Error ? error.message : String(error)).slice(0, 2_000) || "The stage failed.";
            write(runId, () => ({ state: { kind: "paused", stageId, reason } }));
        }
        return need(runId);
    }

    function resume(runId: string): Promise<CustomFlowRun> {
        const current = active.get(runId);
        if (current) return current.done;
        const run = store.getRun(runId);
        if (!run) return Promise.reject(new FlowNotFoundError("run", runId));
        if (run.state.kind === "completed") return Promise.resolve(run);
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

        abort(runId) {
            active.get(runId)?.controller.abort();
            active.delete(runId);
            const paused = store.updateRun(runId, (r) =>
                r.state.kind === "running" || r.state.kind === "waiting" ? { state: { kind: "paused", stageId: r.state.stageId, reason: "Stopped. Resume to run this stage again." } } : null);
            if (paused) changed(paused);
            return paused ?? need(runId);
        },

        dispose() {
            for (const { controller } of active.values()) controller.abort();
            active.clear();
        },
    };
}

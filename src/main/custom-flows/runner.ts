import { randomUUID } from "node:crypto";
import type { CustomFlowInput, CustomFlowRun, CustomFlowStage, FlowQuestionCard, CustomFlowVersion } from "#shared/custom-flows.ts";
import { CustomFlowNotFoundError, type CustomFlowStore } from "./store.ts";
import { CUSTOM_FLOW_LIMITS, CustomFlowValidationError, requireText } from "./validate.ts";

/** One declared input with its text. This is data, never instructions. */
export interface CustomFlowResolvedInput {
    source: CustomFlowInput;
    /** "Original request" or the producing stage's title. */
    label: string;
    text: string;
}

/** Everything an agent stage gets: its own definition and the declared inputs, nothing else. */
export interface CustomFlowAgentCall {
    runId: string;
    flowId: string;
    versionId: string;
    stageId: string;
    title: string;
    role: string;
    instructions: string;
    /** The expected output, as described in the draft. */
    output: string;
    inputs: CustomFlowResolvedInput[];
    signal: AbortSignal;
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

export function createCustomFlowRunner({ store, execute, onChange }: CustomFlowRunnerOptions): CustomFlowRunner {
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
        const inputs = stage.inputs.map((source): CustomFlowResolvedInput => {
            if (source.kind === "request") return { source, label: "Original request", text: run.request };
            const producer = version.draft.stages.find((s) => s.id === source.stageId);
            const output = Object.hasOwn(run.outputs, source.stageId) ? run.outputs[source.stageId] : undefined;
            if (!producer || !output) throw new Error(`Stage "${source.stageId}" has no saved output.`);
            return { source, label: producer.title, text: output.kind === "agent" ? output.markdown : output.answer };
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
                if (run.state.kind === "paused") {
                    run = write(() => ({ state: { kind: "running", stageId } })) ?? run;
                    if (signal.aborted) return need(runId);
                }
                const result = await untilAborted(
                    execute({
                        runId, flowId: run.flowId, versionId: run.versionId, stageId,
                        title: stage.title, role: stage.role, instructions: stage.instructions, output: stage.output,
                        inputs: resolveInputs(version, run, stage), signal,
                    }),
                    signal,
                );
                // A result that arrives after an abort is dropped: the stage reruns on resume.
                if (signal.aborted) return need(runId);
                const output = {
                    kind: "agent" as const,
                    markdown: requireText(result.markdown, "agent output", CUSTOM_FLOW_LIMITS.markdown),
                    modelKey: requireText(result.modelKey, "model key", CUSTOM_FLOW_LIMITS.title),
                };
                const next = version.draft.stages[index + 1];
                write((r) => ({
                    outputs: { ...r.outputs, [stageId]: output },
                    state: next ? { kind: "running", stageId: next.id } : { kind: "completed", finalStageId: stageId },
                }));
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
            // The check and the commit share a transaction, so only one answer can win.
            const updated = store.updateRun(runId, (r) => {
                if (r.state.kind !== "waiting" || r.state.promptId !== promptId) return null;
                const { stageId } = r.state;
                // Validation guarantees a user stage is never last.
                const next = stages[stages.findIndex((s) => s.id === stageId) + 1]!;
                return { outputs: { ...r.outputs, [stageId]: { kind: "user", answer: text } }, state: { kind: "running", stageId: next.id } };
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
            if (stage?.kind !== "user") return null;
            return { runId, promptId, stageId, title: stage.title, question: stage.question, ...(stage.card ? { card: stage.card } : {}), inputs: resolveInputs(version, run, stage) };
        },

        dispose() {
            for (const { controller } of active.values()) controller.abort();
            active.clear();
        },
    };
}

/** Settles as soon as `signal` aborts, even if the executor is slow to notice. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new Error("Aborted."));
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
        work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}

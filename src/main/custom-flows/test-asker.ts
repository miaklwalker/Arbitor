import type { FlowDraft, FlowQuestionCard, FlowStage, StageOutput } from "#shared/custom-flows.ts";
import { runStageSequence } from "./sequence.ts";
import type { StageExecutor, StageInput } from "./stage-step.ts";

type Ask = (question: string, card: FlowQuestionCard | undefined, inputs: StageInput[], stage: FlowStage, signal: AbortSignal) => Promise<string>;

/** For tests: the questions a run asked, each answered when the test says so. */
export function asker() {
    const asked: Array<{ question: string; card: FlowQuestionCard | undefined; inputs: StageInput[]; answer: (text: string) => void }> = [];
    const ask: Ask = (question, card, inputs, _stage, signal) => new Promise((resolve) => {
        if (signal.aborted) return resolve("");
        signal.addEventListener("abort", () => resolve(""), { once: true });
        asked.push({ question, card, inputs, answer: resolve });
    });
    /** Resolves once `count` questions have been asked. */
    const until = async (count: number) => {
        for (let i = 0; i < 200 && asked.length < count; i++) await new Promise((resolve) => setImmediate(resolve));
        if (asked.length < count) throw new Error(`Expected ${count} questions, got ${asked.length}.`);
        return asked[count - 1]!;
    };
    return { asked, ask, until };
}

/**
 * For tests: runs every stage of a flow without the code pipeline, the way a
 * run does. `saved` are outputs of an earlier attempt; `signal` stops it.
 */
export async function runFlow(o: {
    draft: FlowDraft; request: string; execute: StageExecutor; ask: Ask;
    saved?: Record<string, StageOutput>; signal?: AbortSignal; onSendBack?: (from: string, to: string) => void;
}) {
    const signal = o.signal ?? new AbortController().signal;
    const outputs: Record<string, StageOutput> = { ...o.saved };
    const result = await runStageSequence({
        stages: o.draft.stages, all: o.draft.stages, request: o.request, known: {}, saved: o.saved ?? {}, signal,
        execute: o.execute,
        ask: (question, card, inputs, stage) => o.ask(question, card, inputs, stage, signal),
        onOutput: (id, output) => {
            if (output) outputs[id] = output;
            else delete outputs[id];
        },
        ...(o.onSendBack ? { onSendBack: (from: string, to: string) => o.onSendBack!(from, to) } : {}),
    });
    const last = o.draft.stages.at(-1)!;
    const final = result?.[last.id];
    return { completed: result !== null, outputs, final: final?.kind === "agent" ? final.markdown : null };
}

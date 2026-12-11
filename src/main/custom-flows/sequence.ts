import type { StageOutput, FlowStage, FlowQuestionCard } from "#shared/custom-flows.ts";
import { outputDone, pickedOption, resolveStageInputs, type StageExecutor, type StageInput, stepStage } from "./stage-step.ts";
import { FLOW_LIMITS, FlowValidationError } from "./validate.ts";

/** What an earlier stage (an added one, or a built-in stage's artifact) passes on. */
export interface KnownOutput {
    title: string;
    output: StageOutput;
    stage?: FlowStage;
}

export interface StageSequenceOptions {
    /** The stages to run, in order: no built-in stages. */
    stages: readonly FlowStage[];
    /** Every stage of the flow, so checks and inputs can be found. */
    all: readonly FlowStage[];
    request: string;
    /** Outputs of earlier stages, by stage id. */
    known: Readonly<Record<string, KnownOutput>>;
    /** Outputs of these stages from an earlier attempt; finished ones are not run again. */
    saved: Readonly<Record<string, StageOutput>>;
    execute: StageExecutor;
    /** Asks you and waits; "" means the question was withdrawn (stop or abort). */
    ask: (question: string, card: FlowQuestionCard | undefined, inputs: StageInput[], stage: FlowStage) => Promise<string>;
    signal: AbortSignal;
    /** A stage started. */
    onStage?: (stageId: string) => void;
    /** A stage's output changed (null: cleared, to be redone). Persist it. */
    onOutput: (stageId: string, output: StageOutput | null) => void;
    /** A check sent work back to `to`; `redone` holds the outputs it discarded, by stage id. */
    onSendBack?: (from: string, to: string, redone: Record<string, StageOutput>) => void;
}

/**
 * Runs a flow's stages: every flow's, and the stages added to UI Build's
 * pipeline between its built-in ones. Arenas you or a judge pick, parallel
 * lanes, checks that send work back within these stages, and stages that ask
 * you. Returns their outputs, or null if it stopped before finishing; outputs
 * saved through `onOutput` let a later call pick up where this one stopped.
 */
export async function runStageSequence(o: StageSequenceOptions): Promise<Record<string, StageOutput> | null> {
    const outputs: Record<string, StageOutput> = { ...o.saved };
    const lookup = (id: string) => {
        const stage = o.all.find((item) => item.id === id);
        const own = Object.hasOwn(outputs, id) ? outputs[id] : undefined;
        if (own && stage) return { stage, title: stage.title, output: own };
        const known = Object.hasOwn(o.known, id) ? o.known[id] : undefined;
        return known ? { stage: known.stage ?? stage, title: known.title, output: known.output } : undefined;
    };
    const set = (id: string, output: StageOutput | null) => {
        if (output) outputs[id] = output;
        else delete outputs[id];
        o.onOutput(id, output);
    };

    for (let index = 0; index < o.stages.length;) {
        if (o.signal.aborted) return null;
        const stage = o.stages[index]!;
        const before = Object.hasOwn(outputs, stage.id) ? outputs[stage.id] : undefined;
        if (before && outputDone(before)) {
            index += 1;
            continue;
        }
        if (stage.kind === "builtin") throw new Error(`"${stage.title}" cannot run here.`);
        o.onStage?.(stage.id);
        const inputs = resolveStageInputs(stage, { request: o.request, stages: o.all, lookup });
        if (inputs.reduce((sum, input) => sum + input.text.length, 0) > FLOW_LIMITS.stageInput) {
            throw new FlowValidationError([`inputs of "${stage.title}": larger than ${FLOW_LIMITS.stageInput} characters`]);
        }
        if (stage.kind === "user") {
            const answer = (await o.ask(stage.question, stage.card, inputs, stage)).trim();
            if (!answer || o.signal.aborted) return null;
            set(stage.id, { kind: "user", answer });
            index += 1;
            continue;
        }
        const step = await stepStage(stage, { inputs, prior: before, execute: o.execute, signal: o.signal });
        if (!step) return null;
        if (step.kind === "pick") {
            set(stage.id, { kind: "arena", candidates: step.candidates, chosen: null });
            if (stage.kind !== "arena") return null;
            const options = step.candidates.map(({ markdown }, i): StageInput => ({ source: { kind: "stage", stageId: stage.id }, label: `Option ${i + 1}`, text: markdown }));
            // An answer that names no option is asked again: the pick is yours, never a guess.
            let answer = "";
            let chosen: number | null = null;
            for (let question = stage.question; chosen === null; question = `Pick one of the options. ${stage.question}`) {
                answer = (await o.ask(question, { choices: options.map(({ label }) => label) }, options, stage)).trim();
                if (!answer || o.signal.aborted) return null;
                chosen = pickedOption(answer, step.candidates.length);
            }
            set(stage.id, { kind: "arena", candidates: step.candidates, chosen, ...(answer.length > 12 ? { why: answer } : {}) });
            index += 1;
        } else if (step.kind === "sendBack") {
            const target = o.stages.findIndex(({ id }) => id === step.to);
            if (target < 0 || target >= index) {
                set(stage.id, { ...step.output, exhausted: true });
                index += 1;
                continue;
            }
            const redone: Record<string, StageOutput> = {};
            for (const redo of o.stages.slice(target, index)) {
                const prior = Object.hasOwn(outputs, redo.id) ? outputs[redo.id] : undefined;
                if (prior) redone[redo.id] = prior;
                set(redo.id, null);
            }
            set(stage.id, step.output);
            o.onSendBack?.(stage.id, step.to, redone);
            index = target;
        } else {
            set(stage.id, step.output);
            index += 1;
        }
    }
    return outputs;
}

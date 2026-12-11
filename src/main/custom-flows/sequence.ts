import type { CustomFlowOutput, CustomFlowStage, FlowQuestionCard } from "#shared/custom-flows.ts";
import { outputDone, pickedOption, resolveStageInputs, type StageExecutor, type StageInput, stepStage } from "./stage-step.ts";

/** What an earlier stage (an added one, or a built-in stage's artifact) passes on. */
export interface KnownOutput {
    title: string;
    output: CustomFlowOutput;
    stage?: CustomFlowStage;
}

export interface StageSequenceOptions {
    /** The stages to run, in order: no built-in stages. */
    stages: readonly CustomFlowStage[];
    /** Every stage of the flow, so checks and inputs can be found. */
    all: readonly CustomFlowStage[];
    request: string;
    /** Outputs of earlier stages, by stage id. */
    known: Readonly<Record<string, KnownOutput>>;
    /** Outputs of these stages from an earlier attempt; finished ones are not run again. */
    saved: Readonly<Record<string, CustomFlowOutput>>;
    execute: StageExecutor;
    /** Asks you and waits; "" means the question was withdrawn (stop or abort). */
    ask: (question: string, card: FlowQuestionCard | undefined, inputs: StageInput[], stage: CustomFlowStage) => Promise<string>;
    signal: AbortSignal;
    /** A stage started. */
    onStage?: (stageId: string) => void;
    /** A stage's output changed (null: cleared, to be redone). Persist it. */
    onOutput: (stageId: string, output: CustomFlowOutput | null) => void;
    onSendBack?: (from: string, to: string) => void;
}

/**
 * Runs stages added to a flow whose own stages run elsewhere (the UI Build
 * pipeline), with the same behaviour as a custom flow's runner: arenas you or
 * a judge pick, parallel lanes, checks that send work back within these
 * stages. Returns their outputs, or null if it stopped before finishing.
 */
export async function runStageSequence(o: StageSequenceOptions): Promise<Record<string, CustomFlowOutput> | null> {
    const outputs: Record<string, CustomFlowOutput> = { ...o.saved };
    const lookup = (id: string) => {
        const stage = o.all.find((item) => item.id === id);
        const own = Object.hasOwn(outputs, id) ? outputs[id] : undefined;
        if (own && stage) return { stage, title: stage.title, output: own };
        const known = Object.hasOwn(o.known, id) ? o.known[id] : undefined;
        return known ? { stage: known.stage ?? stage, title: known.title, output: known.output } : undefined;
    };
    const set = (id: string, output: CustomFlowOutput | null) => {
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
            const answer = (await o.ask(stage.question, { choices: options.map(({ label }) => label) }, options, stage)).trim();
            if (!answer || o.signal.aborted) return null;
            set(stage.id, { kind: "arena", candidates: step.candidates, chosen: pickedOption(answer, step.candidates.length) ?? 0, ...(answer.length > 12 ? { why: answer } : {}) });
            index += 1;
        } else if (step.kind === "sendBack") {
            const target = o.stages.findIndex(({ id }) => id === step.to);
            if (target < 0 || target >= index) {
                set(stage.id, { ...step.output, exhausted: true });
                index += 1;
                continue;
            }
            for (const redo of o.stages.slice(target, index)) set(redo.id, null);
            set(stage.id, step.output);
            o.onSendBack?.(stage.id, step.to);
            index = target;
        } else {
            set(stage.id, step.output);
            index += 1;
        }
    }
    return outputs;
}

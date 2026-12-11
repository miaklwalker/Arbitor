import type { CustomFlowCandidate, CustomFlowInput, CustomFlowOutput, CustomFlowStage } from "#shared/custom-flows.ts";
import { CUSTOM_FLOW_LIMITS, requireText } from "./validate.ts";

/**
 * How every kind of stage executes, shared by the stored-run runner (custom
 * flows) and the stages inserted into the UI Build pipeline. Nothing here
 * persists anything or talks to the user; callers do that with the result.
 */

/** One declared input with its text. This is data, never instructions. */
export interface StageInput {
    source: CustomFlowInput;
    /** "Original request" or the producing stage's title. */
    label: string;
    text: string;
}

/** One model call of a stage. */
export interface StageCall {
    stageId: string;
    /** What the call is: a stage's one model, an arena contestant, a split lane, a check, or an arena's judge. */
    kind: "agent" | "arena" | "split" | "check" | "judge";
    /** For a call that runs in parallel with others of its stage: which one. Each should use a different model where it can. */
    slot?: { index: number; of: number; lane?: string };
    title: string;
    role: string;
    instructions: string;
    /** The expected output, as described in the draft. */
    output: string;
    inputs: StageInput[];
    signal: AbortSignal;
}

export type StageExecutor = (call: StageCall) => Promise<{ markdown: string; modelKey: string }>;

/** The text a stage's output passes on: an arena's chosen candidate (or all of them), a split's lanes together. */
export function outputText(output: CustomFlowOutput, stage: CustomFlowStage | undefined, take: "chosen" | "all" = "chosen"): string {
    switch (output.kind) {
        case "agent":
        case "check":
            return output.markdown;
        case "user":
            return output.answer;
        case "arena": {
            const chosen = output.chosen === null ? undefined : output.candidates[output.chosen];
            if (take === "chosen" && chosen) return chosen.markdown;
            return output.candidates.map(({ markdown }, i) =>
                `### Option ${i + 1}${i === output.chosen ? " (chosen)" : ""}\n\n${markdown}`).join("\n\n");
        }
        case "split": {
            const lanes = stage?.kind === "split" ? stage.lanes : [];
            return Object.entries(output.lanes).map(([id, { markdown }]) =>
                `## ${lanes.find((lane) => lane.id === id)?.title ?? id}\n\n${markdown}`).join("\n\n");
        }
    }
}

/** Whether a stage's output is finished: an arena once picked, a check once passed or out of rounds. */
export function outputDone(output: CustomFlowOutput): boolean {
    if (output.kind === "arena") return output.chosen !== null;
    if (output.kind === "check") return output.passed || Boolean(output.exhausted);
    return true;
}

export const CHECK_FORMAT = "Start your reply with PASS or FAIL alone on the first line. After it, give your findings; on FAIL, say exactly what must change.";

/** A check's verdict from the first line of its reply. Anything but a clear PASS fails. */
export function checkPassed(markdown: string): boolean {
    return /^\W*pass\b/i.test(markdown.trim().split("\n")[0] ?? "");
}

/** The option an answer or a judge names ("Option 2", "2"), as an index; null when none is clear. */
export function pickedOption(text: string, count: number): number | null {
    const match = /option\s*(\d+)/i.exec(text) ?? /^\W*(\d+)\b/.exec(text.trim());
    const n = match ? Number(match[1]) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : null;
}


/** What a stage produced: its output, an arena waiting for your pick, or a check sending work back. */
export type StageStep =
    | { kind: "done"; output: CustomFlowOutput }
    | { kind: "pick"; candidates: CustomFlowCandidate[] }
    | { kind: "sendBack"; output: Extract<CustomFlowOutput, { kind: "check" }>; to: string };

/**
 * Runs one stage a model does. `prior` is its output from before (an arena's
 * candidates awaiting a pick, a check's last round). Resolves null if aborted.
 */
export async function stepStage(
    stage: Exclude<CustomFlowStage, { kind: "user" | "builtin" }>,
    { inputs, prior, execute, signal }: { inputs: StageInput[]; prior: CustomFlowOutput | undefined; execute: StageExecutor; signal: AbortSignal },
): Promise<StageStep | null> {
    const base = { stageId: stage.id, title: stage.title, inputs, signal };
    const candidate = (result: { markdown: string; modelKey: string }): CustomFlowCandidate => ({
        markdown: requireText(result.markdown, "agent output", CUSTOM_FLOW_LIMITS.markdown),
        modelKey: requireText(result.modelKey, "model key", CUSTOM_FLOW_LIMITS.title),
    });
    const parallel = <T>(count: number, call: (index: number) => Promise<T>) =>
        untilAborted(Promise.all(Array.from({ length: count }, (_, index) => call(index))), signal);

    switch (stage.kind) {
        case "agent": {
            const result = await untilAborted(execute({ ...base, kind: "agent", role: stage.role, instructions: stage.instructions, output: stage.output }), signal);
            return signal.aborted ? null : { kind: "done", output: { kind: "agent", ...candidate(result) } };
        }
        case "arena": {
            let candidates = prior?.kind === "arena" && prior.chosen === null ? prior.candidates : null;
            if (!candidates) {
                const results = await parallel(stage.contestants, (index) => execute({
                    ...base, kind: "arena", role: stage.role, instructions: stage.instructions, output: stage.output,
                    slot: { index, of: stage.contestants },
                }));
                if (signal.aborted) return null;
                candidates = results.map(candidate);
            }
            if (stage.pick === "user") return { kind: "pick", candidates };
            const options = candidates.map(({ markdown }, i): StageInput => ({ source: { kind: "stage", stageId: stage.id }, label: `Option ${i + 1}`, text: markdown }));
            const verdict = await untilAborted(execute({
                ...base, kind: "judge", title: `${stage.title} · judge`, inputs: [...inputs, ...options], role: "Judge",
                instructions: `Pick the strongest of the ${candidates.length} options for this task: ${stage.instructions}${stage.criteria ? `\n\nWeigh: ${stage.criteria}` : ""}\n\nStart your reply with "Option N" alone on the first line, then say why it wins and what the others do better.`,
                output: "The winning option and the reasons",
            }), signal);
            if (signal.aborted) return null;
            return { kind: "done", output: { kind: "arena", candidates, chosen: pickedOption(verdict.markdown, candidates.length) ?? 0, why: verdict.markdown } };
        }
        case "split": {
            const results = await parallel(stage.lanes.length, (index) => {
                const lane = stage.lanes[index]!;
                return execute({
                    ...base, kind: "split", title: `${stage.title} · ${lane.title}`, role: lane.role, instructions: lane.instructions,
                    output: stage.output, slot: { index, of: stage.lanes.length, lane: lane.id },
                });
            });
            if (signal.aborted) return null;
            return { kind: "done", output: { kind: "split", lanes: Object.fromEntries(stage.lanes.map((lane, i) => [lane.id, candidate(results[i]!)])) } };
        }
        case "check": {
            const result = await untilAborted(execute({
                ...base, kind: "check", role: stage.role, instructions: `${stage.instructions}\n\n${CHECK_FORMAT}`, output: "PASS or FAIL, then the findings",
            }), signal);
            if (signal.aborted) return null;
            const { markdown, modelKey } = candidate(result);
            const round = prior?.kind === "check" && !outputDone(prior) ? prior.round + 1 : 1;
            const passed = checkPassed(markdown);
            if (passed || round > stage.maxRounds) {
                return { kind: "done", output: { kind: "check", passed, round, markdown, modelKey, ...(passed ? {} : { exhausted: true }) } };
            }
            return { kind: "sendBack", output: { kind: "check", passed: false, round, markdown, modelKey }, to: stage.sendBackTo };
        }
    }
}

/**
 * A stage's declared inputs as text, plus the findings of any check that sent
 * its work back here. `lookup` finds an earlier stage and its output by id.
 */
export function resolveStageInputs(
    stage: CustomFlowStage,
    { request, stages, lookup }: {
        request: string;
        /** Every stage of the flow, to find checks that send work to this one. */
        stages: readonly CustomFlowStage[];
        lookup: (stageId: string) => { stage: CustomFlowStage | undefined; title: string; output: CustomFlowOutput | undefined } | undefined;
    },
): StageInput[] {
    const inputs = stage.inputs.map((source): StageInput => {
        if (source.kind === "request") return { source, label: "Original request", text: request };
        const found = lookup(source.stageId);
        if (!found?.output) throw new Error(`Stage "${source.stageId}" has no saved output.`);
        return { source, label: found.title, text: outputText(found.output, found.stage, source.take) };
    });
    for (const check of stages) {
        const output = check.kind === "check" && check.sendBackTo === stage.id ? lookup(check.id)?.output : undefined;
        if (output?.kind === "check" && !outputDone(output)) {
            inputs.push({ source: { kind: "stage", stageId: check.id }, label: `${check.title}: what must change (round ${output.round})`, text: output.markdown });
        }
    }
    return inputs;
}

/** Settles as soon as `signal` aborts, even if the executor is slow to notice. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new Error("Aborted."));
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
        work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}

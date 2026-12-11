import type { FlowQuestionCard } from "#shared/custom-flows.ts";
import type { FlowAsk } from "./runner.ts";
import type { StageInput } from "./stage-step.ts";

/** For tests: the questions a run asked, each answered when the test says so. */
export function asker() {
    const asked: Array<{ question: string; card: FlowQuestionCard | undefined; inputs: StageInput[]; answer: (text: string) => void }> = [];
    const ask: FlowAsk = (question, card, inputs, _stage, signal) => new Promise((resolve) => {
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

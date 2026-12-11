import type { FlowQuestionCard } from "#shared/custom-flows.ts";
import { randomUUID } from "node:crypto";

export interface Clarification {
    id: string;
    question: string;
    source?: string;
    card?: FlowQuestionCard;
    /** What you need in front of you to answer, e.g. the options you pick between. */
    context?: Array<{ label: string; text: string }>;
}

interface Entry extends Clarification {
    resolve: (answer: string) => void;
    cleanup: () => void;
}

/**
 * FIFO queue of questions for the user. Parallel tasks can each need an answer;
 * only the head is visible, so a later question never replaces an earlier one.
 * Anything that leaves the queue without an answer (aborted task, Stop, reset,
 * a replaced feature) resolves with "" so its awaiting task can unwind.
 */
export class ClarificationQueue {
    private readonly entries: Entry[] = [];

    constructor(private readonly onChange: () => void = () => {}) {}

    /** Waits for the answer. An aborted `signal` withdraws just this question. */
    ask(question: string, signal?: AbortSignal, source?: string, card?: FlowQuestionCard, context?: Clarification["context"]): Promise<string> {
        if (signal?.aborted) return Promise.resolve("");
        return new Promise((resolve) => {
            const entry: Entry = {
                id: randomUUID(),
                question,
                source,
                ...(card ? { card } : {}),
                ...(context?.length ? { context } : {}),
                resolve,
                cleanup: () => signal?.removeEventListener("abort", onAbort),
            };
            const onAbort = () => this.withdraw(entry);
            signal?.addEventListener("abort", onAbort, { once: true });
            this.entries.push(entry);
            if (this.entries.length === 1) this.onChange();
        });
    }

    /** The one question on screen. */
    current(): Clarification | null {
        const head = this.entries[0];
        return head ? {
            id: head.id, question: head.question, ...(head.source ? { source: head.source } : {}), ...(head.card ? { card: head.card } : {}),
            ...(head.context ? { context: head.context } : {}),
        } : null;
    }

    get size(): number {
        return this.entries.length;
    }

    /** Answers the visible question. A stale or unknown id (including a queued question) does nothing. */
    answer(id: string, text: string): boolean {
        const head = this.entries[0];
        if (!head || head.id !== id) return false;
        this.entries.shift();
        head.cleanup();
        head.resolve(text);
        this.onChange();
        return true;
    }

    /** Releases every pending question unanswered. */
    drain(): void {
        if (this.entries.length === 0) return;
        const pending = this.entries.splice(0);
        for (const entry of pending) {
            entry.cleanup();
            entry.resolve("");
        }
        this.onChange();
    }

    private withdraw(entry: Entry): void {
        const index = this.entries.indexOf(entry);
        if (index < 0) return;
        this.entries.splice(index, 1);
        entry.cleanup();
        entry.resolve("");
        // Only a change of the visible question needs a redraw.
        if (index === 0) this.onChange();
    }
}

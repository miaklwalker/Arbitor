import type { AgentRunRef } from "#shared/contract.ts";

/**
 * Keeps every agent run's TanStack AI stream chunks so the renderer's `useChat`
 * can join a run (replay from the start, then tail it). This is what makes each
 * agent visible in the TanStack AI devtools without the renderer driving it.
 */
export interface RunMeta {
    featureId: string;
    nodeId: string;
}

/** Durable storage, so past runs stay inspectable after they leave memory or the app restarts. */
export interface RunStore {
    started(runId: string, threadId: string, label: string, meta: RunMeta): void;
    ended(runId: string, chunks: unknown[]): void;
    load(runId: string): unknown[] | null;
}

interface RunRecord {
    threadId: string;
    label: string;
    meta: RunMeta;
    startedAt: number;
    chunks: unknown[];
    done: boolean;
    listeners: Set<{ onChunk: (c: unknown) => void; onEnd: () => void }>;
}

export class RunHub {
    private readonly runs = new Map<string, RunRecord>();
    private readonly threads = new Map<string, string[]>();
    private readonly order: string[] = [];

    constructor(
        private readonly onChange: () => void,
        private readonly store: RunStore | null = null,
        private readonly keep = 40,
    ) {}

    start(runId: string, threadId: string, label: string, meta: RunMeta): void {
        this.runs.set(runId, { threadId, label, meta, startedAt: Date.now(), chunks: [], done: false, listeners: new Set() });
        this.store?.started(runId, threadId, label, meta);
        this.threads.set(threadId, [...(this.threads.get(threadId) ?? []), runId]);
        this.order.push(runId);
        this.trim();
        this.onChange();
    }

    push(runId: string, chunk: unknown): void {
        const run = this.runs.get(runId);
        if (!run) return;
        // Chunks cross IPC, so keep them plain JSON.
        const plain = JSON.parse(JSON.stringify(chunk)) as unknown;
        run.chunks.push(plain);
        for (const l of run.listeners) l.onChunk(plain);
    }

    end(runId: string): void {
        const run = this.runs.get(runId);
        if (!run || run.done) return;
        run.done = true;
        this.store?.ended(runId, coalesceChunks(run.chunks));
        for (const l of run.listeners) l.onEnd();
        run.listeners.clear();
        this.onChange();
    }

    join(runId: string, onChunk: (c: unknown) => void, onEnd: () => void): () => void {
        const run = this.runs.get(runId);
        if (!run) {
            // Trimmed from memory or from an earlier session: replay what was stored.
            for (const c of this.store?.load(runId) ?? []) onChunk(c);
            onEnd();
            return () => {};
        }
        for (const c of run.chunks) onChunk(c);
        if (run.done) {
            onEnd();
            return () => {};
        }
        const listener = { onChunk, onEnd };
        run.listeners.add(listener);
        return () => run.listeners.delete(listener);
    }

    isActive(runId: string): boolean {
        const run = this.runs.get(runId);
        return Boolean(run && !run.done);
    }

    /** The newest run of a thread, which the chat client tails after hydrating. */
    latestRun(threadId: string): string | null {
        const ids = this.threads.get(threadId);
        return ids?.[ids.length - 1] ?? null;
    }

    refs(): AgentRunRef[] {
        const latest = new Map<string, AgentRunRef>();
        for (const runId of this.order) {
            const run = this.runs.get(runId);
            if (run) latest.set(run.threadId, {
                runId,
                threadId: run.threadId,
                label: run.label,
                active: !run.done,
                nodeId: run.meta.nodeId,
                featureId: run.meta.featureId,
                startedAt: run.startedAt,
            });
        }
        return [...latest.values()];
    }

    clear(): void {
        for (const [id] of this.runs) this.end(id);
        this.runs.clear();
        this.threads.clear();
        this.order.length = 0;
        this.onChange();
    }

    private trim(): void {
        while (this.order.length > this.keep) {
            const oldest = this.order.shift();
            if (!oldest) break;
            const run = this.runs.get(oldest);
            if (run && !run.done) {
                this.order.push(oldest);
                break;
            }
            this.runs.delete(oldest);
            if (run) this.threads.set(run.threadId, (this.threads.get(run.threadId) ?? []).filter((r) => r !== oldest));
        }
    }
}

/** Delta chunks that can merge, and the field that names their stream. */
const DELTAS: Record<string, string> = {
    TEXT_MESSAGE_CONTENT: "messageId",
    REASONING_MESSAGE_CONTENT: "messageId",
    TOOL_CALL_ARGS: "toolCallId",
};

/**
 * Joins runs of adjacent deltas for the same message or tool call into one
 * chunk before a finished run is stored. A replay builds the same messages
 * from far fewer rows (a long run streams thousands of one-word deltas).
 */
export function coalesceChunks(chunks: unknown[]): unknown[] {
    const out: unknown[] = [];
    for (const chunk of chunks) {
        const c = chunk as Record<string, unknown>;
        const key = DELTAS[String(c.type)];
        const prev = out[out.length - 1] as Record<string, unknown> | undefined;
        if (key && prev && prev.type === c.type && prev[key] === c[key] && typeof prev.delta === "string" && typeof c.delta === "string") {
            out[out.length - 1] = { ...prev, delta: prev.delta + c.delta };
        } else {
            out.push(chunk);
        }
    }
    return out;
}

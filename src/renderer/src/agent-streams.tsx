import type { StreamChunk } from "@tanstack/ai";
import { stream } from "@tanstack/ai-client";
import { useChat } from "@tanstack/ai-react";
import type { AgentRunRef } from "#shared/contract.ts";

/**
 * Agents run in the main process; the renderer only watches. Each agent thread
 * gets a TanStack AI `useChat` that hydrates from the main process and tails the
 * run over IPC, so every agent shows up live in the TanStack AI devtools.
 */

function joinRun(runId: string, abortSignal?: AbortSignal): AsyncIterable<StreamChunk> {
    return {
        [Symbol.asyncIterator]() {
            const buffer: StreamChunk[] = [];
            let ended = false;
            let wake: (() => void) | null = null;
            const notify = () => {
                wake?.();
                wake = null;
            };
            const leave = window.arbiter.joinRun(
                runId,
                (chunk) => {
                    buffer.push(chunk as StreamChunk);
                    notify();
                },
                () => {
                    ended = true;
                    notify();
                },
            );
            abortSignal?.addEventListener("abort", () => {
                ended = true;
                leave();
                notify();
            });
            return {
                async next(): Promise<IteratorResult<StreamChunk>> {
                    while (buffer.length === 0 && !ended) await new Promise<void>((r) => { wake = r; });
                    const value = buffer.shift();
                    if (value) return { value, done: false };
                    return { value: undefined, done: true };
                },
                async return(): Promise<IteratorResult<StreamChunk>> {
                    ended = true;
                    leave();
                    return { value: undefined, done: true };
                },
            };
        },
    };
}

/**
 * The inspector replays one run into its own thread ("<threadId>#<runId>"), so
 * each chunk is re-addressed to that thread before the chat client sees it.
 */
function joinRunAs(runId: string, abortSignal?: AbortSignal): AsyncIterable<StreamChunk> {
    const source = joinRun(runId, abortSignal);
    return {
        async *[Symbol.asyncIterator]() {
            for await (const chunk of source) {
                const c = chunk as StreamChunk & { threadId?: string };
                yield (typeof c.threadId === "string" ? { ...c, threadId: `${c.threadId}#${runId}` } : c) as StreamChunk;
            }
        },
    };
}

export const inspectConnection = stream(async function* () {}, {
    joinRun: joinRunAs,
    async hydrate(threadId) {
        const { activeRunId } = await window.arbiter.hydrateThread(threadId);
        return { messages: [], activeRun: activeRunId ? { runId: activeRunId } : null, interrupts: null };
    },
});

const connection = stream(
    // The renderer never sends prompts; the orchestrator does.
    async function* () {},
    {
        joinRun,
        async hydrate(threadId) {
            const { activeRunId } = await window.arbiter.hydrateThread(threadId);
            return { messages: [], activeRun: activeRunId ? { runId: activeRunId } : null, interrupts: null };
        },
    },
);

function AgentStream({ run }: { run: AgentRunRef }) {
    useChat({ threadId: run.threadId, persistence: true, connection, devtools: { name: run.label } });
    return null;
}

export function AgentStreams({ runs }: { runs: AgentRunRef[] }) {
    return (
        <>
            {runs.map((run) => (
                <AgentStream key={run.runId} run={run} />
            ))}
        </>
    );
}

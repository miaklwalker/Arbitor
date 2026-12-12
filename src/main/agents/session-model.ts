/**
 * Neither `agy acp` nor `muse acp` takes what we need on the command line, and
 * TanStack's ACP client sends none of it: the session's model (and, for Muse, its
 * approval mode). This wraps the JSON-RPC message stream so that, right after the
 * agent answers `session/new` (or load/resume), we send those requests and hold
 * the answer back until they're done. The client never sees the extra requests.
 */

type JsonRpcMessage = {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
    result?: Record<string, unknown> | null;
    error?: unknown;
};

export interface MessageStream<M = JsonRpcMessage> {
    writable: WritableStream<M>;
    readable: ReadableStream<M>;
}

const SESSION_OPENERS = new Set(["session/new", "session/load", "session/resume"]);

export interface SetupRequest {
    method: string;
    params: Record<string, unknown>;
    /** A failure fails the session, rather than running it without this setting. */
    required?: boolean;
}

export function withSessionSetup<M>(
    inner: MessageStream<M>,
    setup: readonly SetupRequest[],
    onError: (message: string) => void = () => {},
): MessageStream<M> {
    const writer = inner.writable.getWriter();
    /** Opener request id → the session id it names, when the request carries one. */
    const openers = new Map<string | number, string | undefined>();
    /** Our pending request id → the held opener response and what's left to send. */
    const held = new Map<string, { opener: JsonRpcMessage; sessionId: string; index: number }>();
    let counter = 0;

    async function send(opener: JsonRpcMessage, sessionId: string, index: number): Promise<void> {
        const { method, params } = setup[index] as SetupRequest;
        const id = `arbiter-setup-${++counter}`;
        held.set(id, { opener, sessionId, index });
        await writer.write({ jsonrpc: "2.0", id, method, params: { sessionId, ...params } } as M);
    }

    const writable = new WritableStream<M>({
        async write(message) {
            const msg = message as JsonRpcMessage;
            if (msg.method && SESSION_OPENERS.has(msg.method) && msg.id != null) {
                openers.set(msg.id, typeof msg.params?.sessionId === "string" ? msg.params.sessionId : undefined);
            }
            await writer.write(message);
        },
        async close() {
            await writer.close();
        },
        async abort(reason) {
            await writer.abort(reason);
        },
    });

    const readable = inner.readable.pipeThrough(
        new TransformStream<M, M>({
            async transform(message, controller) {
                const msg = message as JsonRpcMessage;
                const isResponse = msg.method === undefined && msg.id != null;
                const pending = isResponse && typeof msg.id === "string" ? held.get(msg.id) : undefined;
                if (pending) {
                    held.delete(msg.id as string);
                    const { opener, sessionId, index } = pending;
                    if (msg.error) {
                        const { method, required } = setup[index] as SetupRequest;
                        const reason = `${method} failed: ${JSON.stringify(msg.error)}`;
                        onError(reason);
                        if (required) {
                            controller.enqueue({ jsonrpc: "2.0", id: opener.id, error: { code: -32603, message: reason } } as M);
                            return;
                        }
                    }
                    if (index + 1 < setup.length) await send(opener, sessionId, index + 1);
                    else controller.enqueue(opener as M);
                    return;
                }
                if (isResponse && msg.id != null && openers.has(msg.id)) {
                    const requestedSession = openers.get(msg.id);
                    openers.delete(msg.id);
                    const sessionId = typeof msg.result?.sessionId === "string" ? msg.result.sessionId : requestedSession;
                    if (msg.error || !sessionId || !setup.length) {
                        controller.enqueue(message);
                        return;
                    }
                    await send(msg, sessionId, 0);
                    return;
                }
                controller.enqueue(message);
            },
        }),
    );

    return { writable, readable };
}

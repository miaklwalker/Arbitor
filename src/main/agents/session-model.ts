/**
 * `agy acp` has no `--model` flag: the model is chosen per session with ACP's
 * `session/set_model`, which TanStack's ACP client doesn't send. This wraps the
 * JSON-RPC message stream so that, right after the agent answers `session/new`
 * (or load/resume), we send `session/set_model` and hold the answer back until
 * the model is set. The client never sees the extra request.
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

export function withSessionModel<M>(
    inner: MessageStream<M>,
    modelId: string,
    onError: (message: string) => void = () => {},
): MessageStream<M> {
    const writer = inner.writable.getWriter();
    /** Opener request id → the session id it names, when the request carries one. */
    const openers = new Map<string | number, string | undefined>();
    /** Our set_model request id → the held opener response. */
    const held = new Map<string, JsonRpcMessage>();
    let counter = 0;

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
                if (isResponse && typeof msg.id === "string" && held.has(msg.id)) {
                    if (msg.error) onError(`session/set_model failed: ${JSON.stringify(msg.error)}`);
                    const original = held.get(msg.id);
                    held.delete(msg.id);
                    controller.enqueue(original as M);
                    return;
                }
                if (isResponse && msg.id != null && openers.has(msg.id)) {
                    const requestedSession = openers.get(msg.id);
                    openers.delete(msg.id);
                    const sessionId = typeof msg.result?.sessionId === "string" ? msg.result.sessionId : requestedSession;
                    if (msg.error || !sessionId) {
                        controller.enqueue(message);
                        return;
                    }
                    const requestId = `arbiter-set-model-${++counter}`;
                    held.set(requestId, msg);
                    await writer.write({
                        jsonrpc: "2.0",
                        id: requestId,
                        method: "session/set_model",
                        params: { sessionId, modelId },
                    } as M);
                    return;
                }
                controller.enqueue(message);
            },
        }),
    );

    return { writable, readable };
}

import { describe, expect, it } from "vitest";
import { type SetupRequest, withSessionSetup } from "./session-model.ts";

type Msg = Record<string, unknown>;

/** A fake agent: records what the client sends; lets the test push replies. */
function fakeAgent() {
    const sent: Msg[] = [];
    let push!: (m: Msg) => void;
    const readable = new ReadableStream<Msg>({
        start(controller) {
            push = (m) => controller.enqueue(m);
        },
    });
    const writable = new WritableStream<Msg>({
        write(m) {
            sent.push(m);
        },
    });
    return { sent, push: (m: Msg) => push(m), stream: { readable, writable } };
}

async function next(reader: ReadableStreamDefaultReader<Msg>): Promise<Msg> {
    const { value } = await reader.read();
    return value as Msg;
}

const model = (modelId: string): SetupRequest[] => [{ method: "session/set_model", params: { modelId } }];

describe("withSessionSetup", () => {
    it("sets the model after session/new and holds the reply until it is set", async () => {
        const agent = fakeAgent();
        const wrapped = withSessionSetup(agent.stream, model("gemini-4-hydrogen-high"));
        const writer = wrapped.writable.getWriter();
        const reader = wrapped.readable.getReader();

        await writer.write({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/x" } });
        agent.push({ jsonrpc: "2.0", id: 1, result: { sessionId: "s1" } });

        const pending = next(reader);
        await new Promise((r) => setTimeout(r, 10));
        const setModel = agent.sent.find((m) => m.method === "session/set_model");
        expect(setModel?.params).toEqual({ sessionId: "s1", modelId: "gemini-4-hydrogen-high" });

        agent.push({ jsonrpc: "2.0", id: setModel?.id, result: {} });
        expect(await pending).toEqual({ jsonrpc: "2.0", id: 1, result: { sessionId: "s1" } });
    });

    it("uses the requested session id on session/load", async () => {
        const agent = fakeAgent();
        const wrapped = withSessionSetup(agent.stream, model("m"));
        const writer = wrapped.writable.getWriter();
        const reader = wrapped.readable.getReader();

        await writer.write({ jsonrpc: "2.0", id: 7, method: "session/load", params: { sessionId: "old" } });
        agent.push({ jsonrpc: "2.0", id: 7, result: null });
        const pending = next(reader);
        await new Promise((r) => setTimeout(r, 10));
        const setModel = agent.sent.find((m) => m.method === "session/set_model");
        expect(setModel?.params).toEqual({ sessionId: "old", modelId: "m" });
        agent.push({ jsonrpc: "2.0", id: setModel?.id, error: { code: -32601, message: "nope" } });
        expect((await pending).id).toBe(7);
    });

    it("passes every other message straight through", async () => {
        const agent = fakeAgent();
        const wrapped = withSessionSetup(agent.stream, model("m"));
        const reader = wrapped.readable.getReader();
        agent.push({ jsonrpc: "2.0", method: "session/update", params: { x: 1 } });
        expect(await next(reader)).toEqual({ jsonrpc: "2.0", method: "session/update", params: { x: 1 } });
    });

    it("sends every setup request in order, and fails the session when a required one fails", async () => {
        const agent = fakeAgent();
        const wrapped = withSessionSetup(agent.stream, [
            { method: "session/set_config_option", params: { configId: "model", value: "m" }, required: true },
            { method: "session/set_mode", params: { modeId: "denyUnmatched" }, required: true },
        ]);
        const writer = wrapped.writable.getWriter();
        const reader = wrapped.readable.getReader();

        await writer.write({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/x" } });
        agent.push({ jsonrpc: "2.0", id: 1, result: { sessionId: "s1" } });
        const pending = next(reader);
        await new Promise((r) => setTimeout(r, 10));
        expect(agent.sent.map((m) => m.method)).toEqual(["session/new", "session/set_config_option"]);

        agent.push({ jsonrpc: "2.0", id: agent.sent[1]?.id, result: {} });
        await new Promise((r) => setTimeout(r, 10));
        expect(agent.sent[2]?.params).toEqual({ sessionId: "s1", modeId: "denyUnmatched" });

        agent.push({ jsonrpc: "2.0", id: agent.sent[2]?.id, error: { code: -32602, message: "no such mode" } });
        expect(await pending).toMatchObject({ id: 1, error: { message: expect.stringContaining("session/set_mode failed") } });
    });
});

import { describe, expect, it } from "vitest";
import { coalesceChunks } from "./run-hub.ts";

describe("coalesceChunks", () => {
    it("joins adjacent deltas of the same stream and keeps everything else in order", () => {
        const chunks = [
            { type: "RUN_STARTED" },
            { type: "REASONING_MESSAGE_CONTENT", messageId: "r", delta: "think" },
            { type: "REASONING_MESSAGE_CONTENT", messageId: "r", delta: "ing" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "Hel" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "lo" },
            { type: "TOOL_CALL_ARGS", toolCallId: "a", delta: '{"x":' },
            { type: "TOOL_CALL_ARGS", toolCallId: "b", delta: "{}" },
            { type: "TOOL_CALL_ARGS", toolCallId: "a", delta: "1}" },
            { type: "RUN_FINISHED" },
        ];
        expect(coalesceChunks(chunks)).toEqual([
            { type: "RUN_STARTED" },
            { type: "REASONING_MESSAGE_CONTENT", messageId: "r", delta: "thinking" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "Hello" },
            { type: "TOOL_CALL_ARGS", toolCallId: "a", delta: '{"x":' },
            { type: "TOOL_CALL_ARGS", toolCallId: "b", delta: "{}" },
            { type: "TOOL_CALL_ARGS", toolCallId: "a", delta: "1}" },
            { type: "RUN_FINISHED" },
        ]);
    });
});

import { describe, expect, it } from "vitest";
import { coalesceChunks, RunHub } from "./run-hub.ts";

describe("RunHub.refs", () => {
    it("attributes each run to the node and feature it was started for, live and finished", () => {
        const hub = new RunHub(() => {});
        hub.start("r1", "code", "Build", { featureId: "f1", nodeId: "p_code_t1" });
        hub.start("r2", "test", "Test", { featureId: "f2", nodeId: "p_test_t1" });
        hub.end("r2");
        expect(hub.refs()).toEqual([
            { runId: "r1", threadId: "code", label: "Build", active: true, nodeId: "p_code_t1", featureId: "f1", startedAt: expect.any(Number) },
            { runId: "r2", threadId: "test", label: "Test", active: false, nodeId: "p_test_t1", featureId: "f2", startedAt: expect.any(Number) },
        ]);
    });

    it("takes the attribution of the newest run on a thread", () => {
        const hub = new RunHub(() => {});
        hub.start("r1", "design", "Design", { featureId: "f1", nodeId: "d_hydrogen" });
        hub.end("r1");
        hub.start("r2", "design", "Design", { featureId: "f2", nodeId: "d_carbon" });
        expect(hub.refs()).toEqual([{ runId: "r2", threadId: "design", label: "Design", active: true, nodeId: "d_carbon", featureId: "f2", startedAt: expect.any(Number) }]);
    });
});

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

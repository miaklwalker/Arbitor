import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { EffortLevel } from "#shared/effort.ts";
import { PermissionBroker } from "./broker.ts";
import { RunHub } from "./run-hub.ts";
import { AgentRuntime } from "./runtime.ts";

const dirs: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeProvider(command: "claude" | "codex", events: unknown[]) {
    const dir = mkdtempSync(join(tmpdir(), "arbiter-runtime-effort-"));
    dirs.push(dir);
    const log = join(dir, "call.json");
    const executable = join(dir, command);
    writeFileSync(executable, `#!${process.execPath}
const fs = require("node:fs");
function reply() {
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
        argv: process.argv.slice(2),
        claudeEffort: process.env.CLAUDE_CODE_EFFORT_LEVEL,
    }));
    for (const event of ${JSON.stringify(events)}) process.stdout.write(JSON.stringify(event) + "\\n");
}
if (${command === "codex"}) {
    process.stdin.on("end", reply);
    process.stdin.resume();
} else {
    reply();
}
`);
    chmodSync(executable, 0o755);
    vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
    return {
        cwd: dir,
        call: () => JSON.parse(readFileSync(log, "utf8")) as { argv: string[]; claudeEffort?: string },
    };
}

const mappings: [EffortLevel, string, string][] = [
    ["low", "low", "low"],
    ["med", "medium", "medium"],
    ["high", "high", "high"],
    ["max", "max", "high"],
];

it.each(mappings)("translates %s effort for both provider paths", async (effort, claudeEffort, codexEffort) => {
    const claude = fakeProvider("claude", [
        { type: "system", subtype: "init", session_id: "claude-session", model: "claude-opus-5-5", tools: [] },
        {
            type: "assistant", parent_tool_use_id: null, session_id: "claude-session",
            message: { id: "msg_1", role: "assistant", content: [{ type: "text", text: "Done" }] },
        },
        { type: "result", subtype: "success", session_id: "claude-session", result: "Done", is_error: false },
    ]);
    const codex = fakeProvider("codex", [
        { type: "thread.started", thread_id: "codex-thread" },
        { type: "turn.started" },
        { type: "item.completed", item: { id: "msg_1", type: "agent_message", text: "Done" } },
        { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
    ]);

    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}), () => {});
    const baseCall = {
        featureId: "effort", role: "behavior", system: "Write a spec.",
        prompt: "Describe the interaction.", textOnly: true, effort,
    };

    await runtime.run({ ...baseCall, label: "Opus", modelKey: "Opus", cwd: claude.cwd });
    const claudeCall = claude.call();
    const claudeFlag = claudeCall.argv.join(" ").match(/(?:^|\s)--effort(?:=|\s+)(\w+)/)?.[1];
    expect(claudeFlag ?? claudeCall.claudeEffort).toBe(claudeEffort);

    await runtime.run({ ...baseCall, label: "GPT-6.2 Sol", modelKey: "GPT-6.2 Sol", cwd: codex.cwd });
    const setting = codex.call().argv.join(" ").match(/(?:^|\s)model_reasoning_effort\s*=\s*["']?(\w+)/)?.[1];
    expect(setting).toBe(codexEffort);
}, 15_000);

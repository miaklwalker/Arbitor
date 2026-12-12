import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { PermissionBroker } from "./broker.ts";
import { RunHub } from "./run-hub.ts";
import { AgentRuntime } from "./runtime.ts";

const dirs: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
}

/**
 * A `claude` that writes its answer as text instead of calling StructuredOutput,
 * then hangs, as the real CLI does while it makes the model resubmit.
 */
function fakeClaude(answer: string): void {
    const bin = tempDir("arbiter-claude-");
    const lines = [
        { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5", tools: [] },
        { type: "assistant", parent_tool_use_id: null, session_id: "s-1", message: { id: "msg_1", role: "assistant", content: [{ type: "text", text: answer }] } },
    ];
    writeFileSync(join(bin, "claude"), `#!${process.execPath}
process.stdin.resume();
for (const line of ${JSON.stringify(lines)}) process.stdout.write(JSON.stringify(line) + "\\n");
setInterval(() => {}, 1000);
`);
    chmodSync(join(bin, "claude"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
}

it("takes a Claude Code answer written as text when it fits the schema, without waiting for a resubmit", async () => {
    const schema = z.object({ question: z.string().nullable(), tasks: z.array(z.object({ title: z.string() })) });
    const plan = { question: null, tasks: [{ title: "Wire the shelf" }] };
    fakeClaude(JSON.stringify(plan));
    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}), () => {});
    const result = await runtime.run({
        featureId: "t", role: "split", label: "Opus · split", modelKey: "Opus", cwd: tempDir("arbiter-split-"),
        system: "Split the work.", prompt: "Plan it.", schema, textOnly: true,
    });
    expect(result.data).toEqual(plan);
}, 15_000);

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { behaviorSchema } from "../orchestrator/prompts.ts";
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
 * Puts a `codex` on PATH that records its argv and stdin, writes `writes` into
 * its working directory (as an agent would), then replies like
 * `codex exec --experimental-json`.
 */
function fakeCodex(reply: string, writes: Record<string, string> = {}): string {
    const bin = tempDir("arbiter-codex-");
    const log = join(bin, "call.json");
    const events = [
        { type: "thread.started", thread_id: "thread-abc" },
        { type: "turn.started" },
        { type: "item.completed", item: { id: "msg1", type: "agent_message", text: reply } },
        { type: "turn.completed", usage: { input_tokens: 20, cached_input_tokens: 0, output_tokens: 30 } },
    ];
    const script = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), input, apiKey: process.env.OPENAI_API_KEY ?? null }));
    for (const [file, text] of Object.entries(${JSON.stringify(writes)})) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    }
    for (const e of ${JSON.stringify(events)}) process.stdout.write(JSON.stringify(e) + "\\n");
});
`;
    writeFileSync(join(bin, "codex"), script);
    chmodSync(join(bin, "codex"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    return log;
}

/** A git worktree stand-in with one committed file, as Arbiter leaves a track before it runs. */
function repo(): string {
    const dir = tempDir("arbiter-track-");
    const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    g("init", "-q", "-b", "main");
    writeFileSync(join(dir, "README.md"), "original\n");
    g("add", "-A");
    g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    return dir;
}

it("runs a stage through the Codex CLI on the host login and validates its structured output", async () => {
    const output = {
        spec: "Escape closes the menu.",
        decision: {
            question: "Where does focus go?",
            options: [
                { label: "Restore", summary: "Restore focus", html: "<button>Menu</button>" },
                { label: "Keep", summary: "Keep focus", html: "<input>" },
            ],
        },
    };
    const log = fakeCodex(JSON.stringify(output));
    vi.stubEnv("OPENAI_API_KEY", "must-not-leak");

    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}), () => {});
    const result = await runtime.run({
        featureId: "test",
        role: "behavior",
        label: "GPT-6.2 Sol · behavior",
        modelKey: "GPT-6.2 Sol",
        cwd: tempDir("arbiter-scratch-"),
        system: "Write a behavior spec.",
        prompt: "Specify an Escape key interaction.",
        schema: behaviorSchema,
    });

    expect(result.data).toEqual(output);
    expect(result.sessionId).toBe("thread-abc");
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 30 });

    const call = JSON.parse(readFileSync(log, "utf8")) as { argv: string[]; input: string; apiKey: string | null };
    const args = call.argv.join(" ");
    expect(args).toContain("--model gpt-6.2-sol");
    expect(args).toContain("--sandbox read-only");
    expect(args).toContain("--output-schema");
    expect(call.input).toContain("Specify an Escape key interaction.");
    expect(call.apiKey).toBeNull();
});

it("runs a text-only flow stage through Codex in a read-only sandbox, like any provider", async () => {
    const log = fakeCodex(JSON.stringify({ markdown: "# Pitch" }));
    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}), () => {});
    const result = await runtime.run({
        featureId: "t", role: "custom-flow:pitch", label: "GPT-6.2 Sol · Pitch", modelKey: "GPT-6.2 Sol", cwd: tempDir("arbiter-flow-text-"),
        system: "Perform one text stage.", prompt: "Pitch it.", textOnly: true, writeScope: { patterns: [], outside: "deny" },
    });
    expect(result.text).toContain("# Pitch");
    const { argv } = JSON.parse(readFileSync(log, "utf8")) as { argv: string[] };
    expect(argv.join(" ")).toContain("--sandbox read-only");
});

it("resumes a Codex thread for a later round", async () => {
    const log = fakeCodex("done");
    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}), () => {});
    await runtime.run({ featureId: "t", role: "build:task-1", label: "GPT-6.2 Sol · code", modelKey: "GPT-6.2 Sol", cwd: repo(), system: "", prompt: "fix it", resumeSessionId: "thread-abc" });
    const { argv } = JSON.parse(readFileSync(log, "utf8")) as { argv: string[] };
    expect(argv.slice(-2)).toEqual(["resume", "thread-abc"]);
});

it("reverts a test track's writes outside its test files (deny scope)", async () => {
    fakeCodex("done", { "src/menu.test.ts": "test", "src/menu.ts": "stub", "README.md": "changed\n" });
    const cwd = repo();
    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}), () => {});
    await runtime.run({
        featureId: "t", role: "test:task-1", label: "GPT-6.2 Sol · test", modelKey: "GPT-6.2 Sol", cwd, system: "", prompt: "write tests",
        writeScope: { patterns: ["src/menu.test.ts"], outside: "deny" },
    });
    expect(readFileSync(join(cwd, "src/menu.test.ts"), "utf8")).toBe("test");
    expect(existsSync(join(cwd, "src/menu.ts"))).toBe(false);
    expect(readFileSync(join(cwd, "README.md"), "utf8")).toBe("original\n");
    // Nothing else lands in the worktree (no sandbox marker re-rooted under it).
    expect(execFileSync("git", ["status", "--porcelain", "-uall"], { cwd }).toString().trim()).toBe("?? src/menu.test.ts");
});

it("asks before keeping a build track's writes outside its files (ask scope)", async () => {
    for (const allow of [true, false]) {
        fakeCodex("done", { "src/menu.ts": "code", "src/helper.ts": "extra" });
        const cwd = repo();
        mkdirSync(join(cwd, "src"), { recursive: true });
        let broker: PermissionBroker;
        const asked: string[] = [];
        broker = new PermissionBroker(() => {
            const prompt = broker.current();
            if (!prompt) return;
            asked.push(prompt.title);
            queueMicrotask(() => broker.answer(prompt.id, allow));
        }, () => {});
        const runtime = new AgentRuntime(new RunHub(() => {}), broker, () => {});
        await runtime.run({
            featureId: `t-${allow}`, role: "build:task-1", label: "GPT-6.2 Sol · code", modelKey: "GPT-6.2 Sol", cwd, system: "", prompt: "build",
            writeScope: { patterns: ["src/menu.ts"], outside: "ask" },
        });
        expect(asked).toEqual(["Keep writes outside this task's files: src/helper.ts"]);
        expect(existsSync(join(cwd, "src/helper.ts"))).toBe(allow);
        expect(readFileSync(join(cwd, "src/menu.ts"), "utf8")).toBe("code");
    }
});

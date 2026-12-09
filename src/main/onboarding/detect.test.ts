import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountStatus } from "#shared/contract.ts";
import * as detectModule from "./detect.ts";

type ProviderMode = "connected" | "unauthenticated" | "not-installed" | "hang";

interface FakeCliOptions {
    mode: ProviderMode;
    delayMs?: number;
}

function getDetector(): (...args: unknown[]) => Promise<unknown> {
    const mod = detectModule as Record<string, unknown>;
    for (const key of ["detectAccounts", "detectProviders", "detectAcp", "detect", "probeAccounts", "default"]) {
        if (typeof mod[key] === "function") {
            return mod[key] as (...args: unknown[]) => Promise<unknown>;
        }
    }
    const firstFn = Object.values(mod).find((v) => typeof v === "function");
    if (typeof firstFn === "function") {
        return firstFn as (...args: unknown[]) => Promise<unknown>;
    }
    throw new Error("src/main/onboarding/detect.ts does not export a detection function");
}

async function runDetect(): Promise<AccountStatus[]> {
    const fn = getDetector();
    const res = await fn();
    if (Array.isArray(res)) return res as AccountStatus[];
    if (res && typeof res === "object" && "accounts" in res && Array.isArray((res as { accounts: unknown }).accounts)) {
        return (res as { accounts: AccountStatus[] }).accounts;
    }
    throw new Error(`Unexpected detect result shape: ${JSON.stringify(res)}`);
}

function buildFakeCliScript(name: "claude" | "agy", logFile: string, options: FakeCliOptions): string {
    const cfg = JSON.stringify({ name, logFile, mode: options.mode, delayMs: options.delayMs ?? 0 });
    return `#!${process.execPath}
const fs = require("node:fs");
const readline = require("node:readline");

const cfg = ${cfg};
const args = process.argv.slice(2);
const startedAt = Date.now();
try {
    fs.appendFileSync(cfg.logFile, JSON.stringify({ name: cfg.name, event: "start", t: startedAt, args }) + "\\n");
} catch {}

const recordEnd = () => {
    try {
        fs.appendFileSync(cfg.logFile, JSON.stringify({ name: cfg.name, event: "end", t: Date.now(), args }) + "\\n");
    } catch {}
};

if (cfg.mode === "hang") {
    const timer = setTimeout(() => {}, 120000);
    process.on("SIGTERM", () => { clearTimeout(timer); recordEnd(); process.exit(0); });
    process.on("SIGINT", () => { clearTimeout(timer); recordEnd(); process.exit(0); });
} else {
    setTimeout(() => {
        const isVersion = args.length === 1 && (args[0] === "--version" || args[0] === "-v" || args[0] === "version");
        if (isVersion) {
            process.stdout.write(cfg.name + " 1.0.0\\n");
            recordEnd();
            process.exit(0);
            return;
        }

        if (cfg.mode === "unauthenticated") {
            if (args.includes("acp") || args.includes("--acp")) {
                const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
                rl.on("line", (line) => {
                    if (!line.trim()) return;
                    let msg;
                    try { msg = JSON.parse(line); } catch { return; }
                    if (msg.id !== undefined) {
                        process.stdout.write(JSON.stringify({
                            jsonrpc: "2.0",
                            id: msg.id,
                            error: { code: -32001, message: "Not logged in" }
                        }) + "\\n");
                        recordEnd();
                        process.exit(1);
                    }
                });
                setTimeout(() => {
                    process.stderr.write("Not logged in\\n");
                    recordEnd();
                    process.exit(1);
                }, 40);
                return;
            }
            if (args.includes("auth")) {
                process.stdout.write(JSON.stringify({ loggedIn: false, authenticated: false }) + "\\n");
            }
            process.stderr.write("Not logged in. Run login first.\\n");
            recordEnd();
            process.exit(1);
            return;
        }

        // Connected mode
        if (args.includes("acp") || args.includes("--acp")) {
            const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
            rl.on("line", (line) => {
                if (!line.trim()) return;
                let msg;
                try { msg = JSON.parse(line); } catch { return; }
                if (msg.id === undefined) return;
                let result = {};
                if (msg.method === "initialize") {
                    result = {
                        protocolVersion: 1,
                        agentCapabilities: { loadSession: false },
                        agentInfo: { name: cfg.name, version: "1.0.0" },
                        authMethods: []
                    };
                } else if (msg.method === "session/new") {
                    result = {
                        sessionId: "sess-1",
                        models: {
                            currentModelId: cfg.name === "claude" ? "opus" : "gemini-4-hydrogen-high",
                            availableModels: [
                                { modelId: "opus", name: "Opus" },
                                { modelId: "sonnet", name: "Sonnet" },
                                { modelId: "gemini-4-hydrogen-high", name: "Hydrogen" },
                                { modelId: "gemini-4-hydrogen-low", name: "Hydrogen (Low)" }
                            ]
                        }
                    };
                } else if (msg.method === "session/prompt") {
                    process.stdout.write(JSON.stringify({
                        jsonrpc: "2.0",
                        method: "session/update",
                        params: {
                            sessionId: "sess-1",
                            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } }
                        }
                    }) + "\\n");
                    result = { stopReason: "end_turn" };
                } else if (msg.method === "providers/list") {
                    result = { providers: [] };
                }
                process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
                try {
                    fs.appendFileSync(cfg.logFile, JSON.stringify({ name: cfg.name, event: "reply", t: Date.now(), args }) + "\\n");
                } catch {}
            });
            rl.on("close", () => { recordEnd(); process.exit(0); });
            process.on("SIGTERM", () => { recordEnd(); process.exit(0); });
            return;
        }

        if (args.includes("auth")) {
            process.stdout.write(JSON.stringify({
                loggedIn: true,
                authenticated: true,
                authMethod: "oauth",
                apiProvider: "firstParty",
                email: "dev@arbiter.local"
            }) + "\\n");
            recordEnd();
            process.exit(0);
            return;
        }

        const fmtIdx = args.indexOf("--output-format");
        const fmt = fmtIdx >= 0 ? args[fmtIdx + 1] : "";
        if (fmt === "stream-json") {
            process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-1", model: "opus" }) + "\\n");
            process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", session_id: "sess-1", usage: { input_tokens: 1, output_tokens: 1 } }) + "\\n");
        } else if (fmt === "json") {
            process.stdout.write(JSON.stringify({ loggedIn: true, authenticated: true, type: "result", subtype: "success", is_error: false, result: "ok" }) + "\\n");
        } else {
            process.stdout.write("ok\\n");
        }
        recordEnd();
        process.exit(0);
    }, cfg.delayMs);
}
`;
}

describe("ACP account detection adapter (§5.1)", () => {
    let sandboxDir = "";
    let binDir = "";
    let homeDir = "";
    let logFile = "";
    let savedEnv: NodeJS.ProcessEnv = {};

    beforeEach(async () => {
        savedEnv = { ...process.env };
        sandboxDir = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-detect-")));
        binDir = path.join(sandboxDir, "bin");
        homeDir = path.join(sandboxDir, "home");
        logFile = path.join(sandboxDir, "events.jsonl");
        await mkdir(binDir, { recursive: true });
        await mkdir(homeDir, { recursive: true });

        process.env.HOME = homeDir;
        process.env.PATH = [binDir, path.dirname(process.execPath), "/usr/bin", "/bin"].join(":");
        delete process.env.ANTHROPIC_API_KEY;
        delete process.env.ANTHROPIC_AUTH_TOKEN;
        delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    });

    afterEach(async () => {
        vi.useRealTimers();
        for (const key of Object.keys(process.env)) {
            if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
        if (sandboxDir) {
            await rm(sandboxDir, { recursive: true, force: true }).catch(() => undefined);
        }
    });

    async function configureProviders(config: { claude: FakeCliOptions; agy: FakeCliOptions }): Promise<void> {
        for (const [name, opts] of [
            ["claude", config.claude],
            ["agy", config.agy],
        ] as const) {
            const target = path.join(binDir, name);
            await rm(target, { force: true });
            if (opts.mode === "not-installed") continue;
            await writeFile(target, buildFakeCliScript(name, logFile, opts), "utf8");
            await chmod(target, 0o755);
        }

        if (config.claude.mode === "connected") {
            await mkdir(path.join(homeDir, ".claude"), { recursive: true });
            await writeFile(
                path.join(homeDir, ".claude.json"),
                JSON.stringify({ oauthAccount: { accountUuid: "test-uuid", emailAddress: "dev@arbiter.local" } }),
            );
            await writeFile(
                path.join(homeDir, ".claude", ".credentials.json"),
                JSON.stringify({ claudeAiOauth: { accessToken: "test-token", expiresAt: 4102444800000 } }),
            );
        } else {
            await rm(path.join(homeDir, ".claude.json"), { force: true });
            await rm(path.join(homeDir, ".claude"), { recursive: true, force: true });
        }
    }

    it("detects both providers as connected in [Claude Code, Antigravity] order with their MODELS keys", async () => {
        await configureProviders({
            claude: { mode: "connected" },
            agy: { mode: "connected" },
        });

        const accounts = await runDetect();
        expect(accounts).toHaveLength(3);
        expect(accounts[0]).toMatchObject({
            provider: "claude-code",
            label: "Claude Code",
            state: "connected",
            models: ["Opus", "Sonnet"],
        });
        expect(accounts[1]).toMatchObject({
            provider: "antigravity",
            label: "Antigravity",
            state: "connected",
            models: ["Hydrogen"],
        });
    });

    it("detects OpenAI from `codex login status`: exit 0 connected, otherwise missing", async () => {
        await configureProviders({ claude: { mode: "not-installed" }, agy: { mode: "not-installed" } });
        const codex = path.join(binDir, "codex");
        expect((await runDetect())[2]).toEqual({ provider: "openai", label: "OpenAI", state: "missing", models: [], reason: "codex not found" });

        await writeFile(codex, `#!${process.execPath}\nprocess.exit(process.argv.slice(2).join(" ") === "login status" ? 0 : 2);\n`, "utf8");
        await chmod(codex, 0o755);
        expect((await runDetect())[2]).toEqual({ provider: "openai", label: "OpenAI", state: "connected", models: ["GPT-5.5"] });

        await writeFile(codex, `#!${process.execPath}\nprocess.exit(1);\n`, "utf8");
        expect((await runDetect())[2]).toMatchObject({ provider: "openai", state: "missing", models: [] });
        await rm(codex, { force: true });
    });

    it("starts detection for both providers in parallel", async () => {
        await configureProviders({
            claude: { mode: "connected", delayMs: 200 },
            agy: { mode: "connected", delayMs: 200 },
        });

        const accounts = await runDetect();
        expect(accounts.map((a) => a.state)).toEqual(["connected", "connected", "missing"]);

        const rawLog = await readFile(logFile, "utf8");
        const events = rawLog
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { name: string; event: "start" | "end"; t: number });

        const claudeStart = events.find((e) => e.name === "claude" && e.event === "start")?.t;
        const claudeEnd = events.find((e) => e.name === "claude" && e.event === "end")?.t;
        const agyStart = events.find((e) => e.name === "agy" && e.event === "start")?.t;
        const agyEnd = events.find((e) => e.name === "agy" && e.event === "end")?.t;

        expect(claudeStart).toBeDefined();
        expect(agyStart).toBeDefined();
        if (claudeStart !== undefined && agyStart !== undefined && claudeEnd !== undefined && agyEnd !== undefined) {
            // Each provider starts before the other provider finishes its 200ms probe
            expect(claudeStart).toBeLessThan(agyEnd);
            expect(agyStart).toBeLessThan(claudeEnd);
        }
    });

    it("marks missing CLIs as missing with empty models and a reason", async () => {
        await configureProviders({
            claude: { mode: "not-installed" },
            agy: { mode: "not-installed" },
        });

        const accounts = await runDetect();
        expect(accounts).toHaveLength(3);
        expect(accounts[0]?.provider).toBe("claude-code");
        expect(accounts[0]?.label).toBe("Claude Code");
        expect(accounts[0]?.state).toBe("missing");
        expect(accounts[0]?.models).toEqual([]);
        expect(accounts[0]?.reason?.length).toBeGreaterThan(0);

        expect(accounts[1]?.provider).toBe("antigravity");
        expect(accounts[1]?.label).toBe("Antigravity");
        expect(accounts[1]?.state).toBe("missing");
        expect(accounts[1]?.models).toEqual([]);
        expect(accounts[1]?.reason?.length).toBeGreaterThan(0);
    });

    it("handles partial availability when one provider is connected and the other fails auth or is missing", async () => {
        await configureProviders({
            claude: { mode: "connected" },
            agy: { mode: "unauthenticated" },
        });
        const claudeOnly = await runDetect();
        expect(claudeOnly[0]).toMatchObject({
            provider: "claude-code",
            label: "Claude Code",
            state: "connected",
            models: ["Opus", "Sonnet"],
        });
        expect(claudeOnly[1]?.provider).toBe("antigravity");
        expect(claudeOnly[1]?.state).toBe("missing");
        expect(claudeOnly[1]?.models).toEqual([]);
        expect(claudeOnly[1]?.reason?.length).toBeGreaterThan(0);

        await configureProviders({
            claude: { mode: "unauthenticated" },
            agy: { mode: "connected" },
        });
        const agyOnly = await runDetect();
        expect(agyOnly[0]?.provider).toBe("claude-code");
        expect(agyOnly[0]?.state).toBe("missing");
        expect(agyOnly[0]?.models).toEqual([]);
        expect(agyOnly[0]?.reason?.length).toBeGreaterThan(0);
        expect(agyOnly[1]).toMatchObject({
            provider: "antigravity",
            label: "Antigravity",
            state: "connected",
            models: ["Hydrogen"],
        });
    });

    it("times out a hanging provider after 10 s and marks it missing with reason 'timed out'", { timeout: 15_000 }, async () => {
        await configureProviders({
            claude: { mode: "connected" },
            agy: { mode: "hang" },
        });

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let settled = false;
        const pending = runDetect().then((res) => {
            settled = true;
            return res;
        });

        // Pump real libuv I/O while fake setTimeout stays frozen at t = 0 so every real `claude`
        // child process finishes and clears its own 10 s timer before we advance the fake clock.
        const settleDeadline = Date.now() + 3_000;
        while (Date.now() < settleDeadline) {
            await new Promise((r) => setImmediate(r));
            const raw = await readFile(logFile, "utf8").catch(() => "");
            const claudeEvents = raw
                .trim()
                .split("\n")
                .filter(Boolean)
                .map((line) => {
                    try {
                        return JSON.parse(line) as { name: string; event: string; t: number };
                    } catch {
                        return null;
                    }
                })
                .filter((e): e is { name: string; event: string; t: number } => Boolean(e && e.name === "claude"));
            const starts = claudeEvents.filter((e) => e.event === "start").length;
            const completions = claudeEvents.filter((e) => e.event === "end" || e.event === "reply").length;
            const newest = claudeEvents[claudeEvents.length - 1]?.t ?? 0;
            if (starts > 0 && completions >= starts && Date.now() - newest >= 250) {
                break;
            }
        }

        await vi.advanceTimersByTimeAsync(9_000);
        for (let i = 0; i < 10; i++) {
            await new Promise((r) => setImmediate(r));
        }
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(1_100);
        vi.useRealTimers();

        const accounts = await pending;
        expect(accounts[0]).toMatchObject({
            provider: "claude-code",
            label: "Claude Code",
            state: "connected",
            models: ["Opus", "Sonnet"],
        });
        expect(accounts[1]).toEqual({
            provider: "antigravity",
            label: "Antigravity",
            state: "missing",
            models: [],
            reason: "timed out",
        });
    });
});

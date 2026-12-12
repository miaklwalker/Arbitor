import { spawn } from "node:child_process";
import type { AccountStatus } from "#shared/contract.ts";
import { MODELS, type Provider } from "#shared/models.ts";
import { detectingAccounts } from "./onboarding.ts";

/** Account detection (PLAN §9.1): every provider in parallel, each with its own timeout. */

export const DETECT_TIMEOUT_MS = 10_000;

export interface ProbeResult {
    connected: boolean;
    reason?: string;
}
export type Probe = (provider: Provider, signal: AbortSignal) => Promise<ProbeResult>;

const MISSING = { "claude-code": "claude not found", antigravity: "agy not found", openai: "codex not found", muse: "muse not found" } as const;

/** OpenAI: `codex login status` exits 0 once `codex login` has signed in. */
function probeCodex(signal: AbortSignal): Promise<ProbeResult> {
    return new Promise((resolve) => {
        const child = spawn("codex", ["login", "status"], { stdio: ["ignore", "ignore", "ignore"], signal });
        child.once("error", () => resolve({ connected: false, reason: MISSING.openai }));
        child.once("close", (code) => resolve(code === 0 ? { connected: true } : { connected: false, reason: "not signed in (run codex login)" }));
    });
}

/** Claude Code: `claude auth status` must report a signed-in account. */
function probeClaude(signal: AbortSignal): Promise<ProbeResult> {
    return new Promise((resolve) => {
        const child = spawn("claude", ["auth", "status"], { stdio: ["ignore", "pipe", "ignore"], signal });
        let out = "";
        child.stdout?.on("data", (d: Buffer) => {
            out += d.toString();
        });
        child.once("error", () => resolve({ connected: false, reason: MISSING["claude-code"] }));
        child.once("close", (code) => {
            try {
                const status = JSON.parse(out) as { loggedIn?: boolean };
                if (status.loggedIn === false) return resolve({ connected: false, reason: "not signed in" });
                if (status.loggedIn === true) return resolve({ connected: true });
            } catch {
                // not JSON: fall back to the exit code
            }
            resolve(code === 0 ? { connected: true } : { connected: false, reason: "not signed in" });
        });
    });
}

/** Antigravity and Muse: `<cli> acp` must answer ACP `initialize` and open a session (which fails when signed out). */
function probeAcp(command: "agy" | "muse", missing: string, signal: AbortSignal): Promise<ProbeResult> {
    return new Promise((resolve) => {
        const child = spawn(command, ["acp"], { stdio: ["pipe", "pipe", "ignore"], signal });
        let buffer = "";
        let done = false;
        const finish = (result: ProbeResult) => {
            if (done) return;
            done = true;
            child.kill();
            resolve(result);
        };
        const send = (msg: unknown) => child.stdin?.write(`${JSON.stringify(msg)}\n`);
        child.stdin?.on("error", () => {});
        child.once("error", () => finish({ connected: false, reason: missing }));
        child.once("close", () => finish({ connected: false, reason: `${command} exited before answering` }));
        child.stdout?.on("data", (d: Buffer) => {
            buffer += d.toString();
            for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
                const line = buffer.slice(0, nl).trim();
                buffer = buffer.slice(nl + 1);
                let msg: { id?: number; result?: { sessionId?: string }; error?: { message?: string } };
                try {
                    msg = JSON.parse(line);
                } catch {
                    continue;
                }
                if (msg.id === 1) {
                    if (msg.error) return finish({ connected: false, reason: msg.error.message ?? "ACP initialize failed" });
                    send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: process.cwd(), mcpServers: [] } });
                } else if (msg.id === 2) {
                    finish(msg.error || !msg.result?.sessionId ? { connected: false, reason: msg.error?.message ?? "not signed in" } : { connected: true });
                }
            }
        });
        send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
    });
}

/** Default probe: asks each provider itself, so an installed but signed-out CLI is `missing`. */
export const cliProbe: Probe = (provider, signal) =>
    provider === "claude-code" ? probeClaude(signal) : provider === "openai" ? probeCodex(signal) : provider === "muse" ? probeAcp("muse", MISSING.muse, signal) : probeAcp("agy", MISSING.antigravity, signal);

function account(provider: Provider, result: ProbeResult): AccountStatus {
    const base = detectingAccounts().find((a) => a.provider === provider) as AccountStatus;
    if (!result.connected) return { ...base, state: "missing", ...(result.reason ? { reason: result.reason } : {}) };
    return { ...base, state: "connected", models: MODELS.filter((m) => m.provider === provider).map((m) => m.key) };
}

export interface DetectOptions {
    probe?: Probe;
    timeoutMs?: number;
    /** Called as each provider settles, with the accounts so far (others still `detecting`). */
    onUpdate?: (accounts: AccountStatus[]) => void;
}

/** Resolves with [Claude Code, Antigravity, OpenAI, Muse Code]; a provider that doesn't answer in time is `missing` ("timed out"). */
export async function detectAccounts(options: DetectOptions = {}): Promise<AccountStatus[]> {
    const probe = options.probe ?? cliProbe;
    const timeoutMs = options.timeoutMs ?? DETECT_TIMEOUT_MS;
    const accounts = detectingAccounts();
    const settle = async (index: number) => {
        const provider = (accounts[index] as AccountStatus).provider;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<ProbeResult>((resolve) => {
            timer = setTimeout(() => {
                controller.abort();
                resolve({ connected: false, reason: "timed out" });
            }, timeoutMs);
        });
        const result = await Promise.race([probe(provider, controller.signal).catch((err: unknown): ProbeResult => ({ connected: false, reason: err instanceof Error ? err.message : String(err) })), timeout]);
        clearTimeout(timer);
        accounts[index] = account(provider, result);
        options.onUpdate?.([...accounts]);
    };
    await Promise.all(accounts.map((_, i) => settle(i)));
    return accounts;
}

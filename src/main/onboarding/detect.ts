import { spawn } from "node:child_process";
import type { AccountStatus } from "#shared/contract.ts";
import { MODELS, type Provider } from "#shared/models.ts";
import { detectingAccounts } from "./onboarding.ts";

/** ACP account detection (PLAN §9.1): both providers in parallel, each with its own timeout. */

export const DETECT_TIMEOUT_MS = 10_000;

export interface ProbeResult {
    connected: boolean;
    reason?: string;
}
export type Probe = (provider: Provider, signal: AbortSignal) => Promise<ProbeResult>;

const LAUNCH: Record<Provider, { command: string; args: string[]; missing: string }> = {
    "claude-code": { command: "claude", args: ["--version"], missing: "claude not found" },
    antigravity: { command: "agy", args: ["--version"], missing: "agy not found" },
};

/** Default probe: the provider's CLI (which hosts its ACP agent) must launch and exit cleanly. */
export const cliProbe: Probe = (provider, signal) =>
    new Promise((resolve) => {
        const { command, args, missing } = LAUNCH[provider];
        const child = spawn(command, args, { stdio: "ignore", signal });
        child.once("error", () => resolve({ connected: false, reason: missing }));
        child.once("exit", (code) => resolve(code === 0 ? { connected: true } : { connected: false, reason: `${command} exited with ${code}` }));
    });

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

/** Resolves with [Claude Code, Antigravity]; a provider that doesn't answer in time is `missing` ("timed out"). */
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

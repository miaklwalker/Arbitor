import { spawn } from 'node:child_process';
import type { ProviderQuota, QuotaWindow } from '#shared/quota.ts';

type RawWindow = { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown } | null;
export function quotaWindow(raw: RawWindow): QuotaWindow | null {
    if (!raw || typeof raw.usedPercent !== 'number' || !Number.isFinite(raw.usedPercent)) return null;
    return { used: Math.max(0, Math.min(100, raw.usedPercent)), durationMinutes: typeof raw.windowDurationMins === 'number' && raw.windowDurationMins > 0 ? raw.windowDurationMins : null, resetsAt: typeof raw.resetsAt === 'number' && raw.resetsAt > 0 ? raw.resetsAt * 1000 : null };
}

/** Read subscription windows through the signed-in Codex CLI, without handling credentials. */
export function readCodexQuota(): Promise<ProviderQuota> {
    return new Promise((resolve) => {
        let done = false, buffer = '';
        const child = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
        const finish = (value: ProviderQuota) => { if (done) return; done = true; clearTimeout(timer); child.kill(); resolve(value); };
        const fail = (error: string) => finish({ provider: 'openai', short: null, weekly: null, plan: null, updatedAt: null, error });
        const timer = setTimeout(() => fail('Codex did not respond in time.'), 12000);
        child.on('error', () => fail('Codex CLI is unavailable.'));
        child.on('close', () => fail('Codex exited before returning quota data.'));
        child.stdin.on('error', () => {});
        const send = (v: unknown) => child.stdin.write(JSON.stringify(v) + '\n');
        child.stdout.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            for (let n = buffer.indexOf('\n'); n >= 0; n = buffer.indexOf('\n')) {
                const line = buffer.slice(0, n); buffer = buffer.slice(n + 1);
                try {
                    const msg = JSON.parse(line);
                    if (msg.id === 1) { if (msg.error) return fail('Codex initialization failed.'); send({ method: 'initialized', params: {} }); send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } }); }
                    if (msg.id === 2) {
                        if (msg.error || !msg.result?.rateLimits) return fail('Codex could not report quota. Check your sign-in and retry.');
                        const rate = msg.result.rateLimits;
                        finish({ provider: 'openai', short: quotaWindow(rate.primary), weekly: quotaWindow(rate.secondary), plan: typeof rate.planType === 'string' ? rate.planType : null, updatedAt: Date.now(), error: null });
                    }
                } catch { /* Ignore non-protocol output. */ }
            }
        });
        send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'arbiter', version: '0.1.0' }, capabilities: null } });
    });
}

/** Claude Code's local subscription credential is used only for its usage endpoint. */
export async function readClaudeQuota(): Promise<ProviderQuota> {
    const unavailable = (error: string): ProviderQuota => ({ provider: 'claude-code', short: null, weekly: null, plan: null, updatedAt: null, error });
    try {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const { readFile } = await import('node:fs/promises');
        const { homedir } = await import('node:os');
        const { join } = await import('node:path');
        let raw: string;
        if (process.platform === 'darwin') {
            const result = await promisify(execFile)('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-a', process.env.USER ?? '', '-w'], { timeout: 10000 });
            raw = result.stdout;
        } else raw = await readFile(join(homedir(), '.claude', '.credentials.json'), 'utf8');
        const auth = JSON.parse(raw).claudeAiOauth as { accessToken?: string; expiresAt?: number; subscriptionType?: string } | undefined;
        if (!auth?.accessToken || (auth.expiresAt && auth.expiresAt <= Date.now())) return unavailable('Claude Code sign-in is unavailable or expired. Sign in again and retry.');
        const response = await fetch('https://api.anthropic.com/api/oauth/usage', { headers: { Authorization: `Bearer ${auth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(10000) });
        if (!response.ok) return unavailable(`Claude Code could not report quota (HTTP ${response.status}).`);
        const body = await response.json() as Record<string, { utilization?: unknown; resets_at?: unknown } | null>;
        const convert = (v: typeof body[string] | undefined, duration: number): QuotaWindow | null => {
            const reset = typeof v?.resets_at === 'string' ? Date.parse(v.resets_at) : NaN;
            if (!v || typeof v.utilization !== 'number' || !Number.isFinite(v.utilization)) return null;
            return { used: Math.max(0, Math.min(100, v.utilization)), durationMinutes: duration, resetsAt: Number.isFinite(reset) ? reset : null };
        };
        const sublimits = Object.entries(body).filter(([key]) => key.startsWith('seven_day_')).flatMap(([key, value]) => { const window = convert(value, 10080); return window ? [{ name: key.slice(10).replaceAll('_', ' '), window }] : []; });
        return { provider: 'claude-code', short: convert(body.five_hour, 300), weekly: convert(body.seven_day, 10080), plan: auth.subscriptionType ?? null, updatedAt: Date.now(), error: null, sublimits };
    } catch { return unavailable('Claude Code quota is unavailable. Check sign-in and try again.'); }
}

/** Parse only agy's structured usage-command response, never a model reply. */
export function parseAgyQuota(output: string, now = Date.now()): ProviderQuota | null {
    for (const line of output.split('\n')) {
        let value: any;
        try { value = JSON.parse(line); } catch { continue; }
        if (value?.status !== 'SUCCESS' || value?.command?.name !== 'usage' || !Array.isArray(value.command.data?.groups)) continue;
        const buckets: Array<{ id: string; name: string; window: QuotaWindow }> = [];
        for (const group of value.command.data.groups) {
            if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) continue;
            for (const bucket of group.buckets) {
                if (bucket?.disabled || typeof bucket?.id !== 'string' || typeof bucket.remaining_fraction !== 'number' || !Number.isFinite(bucket.remaining_fraction)) continue;
                const reset = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
                buckets.push({ id: bucket.id, name: [group.name.replace(/\s*limit remaining$/i, ''), bucket.name].filter(Boolean).join(' · '), window: { used: Math.max(0, Math.min(100, (1 - bucket.remaining_fraction) * 100)), durationMinutes: bucket.window === '5h' ? 300 : bucket.window === 'weekly' ? 10080 : null, resetsAt: Number.isFinite(reset) ? reset : null } });
            }
        }
        if (!buckets.length) return null;
        const gemini = buckets.filter(b => /^gemini(?:-|$)/i.test(b.id));
        const relevant = gemini.length ? gemini : buckets;
        const worst = (minutes: number) => relevant.filter(b => b.window.durationMinutes === minutes).sort((a, b) => b.window.used - a.window.used)[0]?.window ?? null;
        return { provider: 'antigravity', short: worst(300), weekly: worst(10080), plan: null, updatedAt: now, error: null, sublimits: buckets.map(({ name, window }) => ({ name, window })) };
    }
    return null;
}

export async function readAgyQuota(): Promise<ProviderQuota> {
    const unavailable = (error: string): ProviderQuota => ({ provider: 'antigravity', short: null, weekly: null, plan: null, updatedAt: null, error });
    try {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const run = promisify(execFile);
        const env = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
        const version = await run('agy', ['--version'], { timeout: 5000, env });
        const match = version.stdout.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
        if (!match || Number(match[1]) < 1 || (Number(match[1]) === 1 && Number(match[2]) === 0) || (Number(match[1]) === 1 && Number(match[2]) === 1 && Number(match[3]) < 11)) return unavailable('Update the agy CLI to version 1.1.11 or newer to read quota safely.');
        const result = await run('agy', ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'], { timeout: 30000, maxBuffer: 512 * 1024, env });
        return parseAgyQuota(result.stdout) ?? unavailable('Antigravity did not return structured quota data. Check your sign-in and retry.');
    } catch { return unavailable('Antigravity quota could not be read. Check that agy is installed and signed in.'); }
}

/** `muse usage --json`: a 5-hour and a weekly window, read without a model turn. */
export function parseMuseQuota(output: string, now = Date.now()): ProviderQuota | null {
    let value: any;
    try { value = JSON.parse(output); } catch { return null; }
    const convert = (raw: any, durationMinutes: number): QuotaWindow | null => typeof raw?.usedPercent === 'number' && Number.isFinite(raw.usedPercent)
        ? { used: Math.max(0, Math.min(100, raw.usedPercent)), durationMinutes, resetsAt: typeof raw.resetsAtMs === 'number' ? raw.resetsAtMs : null }
        : null;
    const short = convert(value?.allowance?.window, 300);
    const weekly = convert(value?.allowance?.weekly, 10080);
    if (!short && !weekly) return null;
    return { provider: 'muse', short, weekly, plan: typeof value.allowance.tier === 'string' ? value.allowance.tier : null, updatedAt: now, error: null };
}

export async function readMuseQuota(): Promise<ProviderQuota> {
    const unavailable = (error: string): ProviderQuota => ({ provider: 'muse', short: null, weekly: null, plan: null, updatedAt: null, error });
    try {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const result = await promisify(execFile)('muse', ['usage', '--json'], { timeout: 30000, maxBuffer: 512 * 1024 });
        return parseMuseQuota(result.stdout) ?? unavailable('Muse Code reported no usage data. It can be empty before the first use in a new window.');
    } catch { return unavailable('Muse Code quota could not be read. Check that muse is installed and signed in.'); }
}

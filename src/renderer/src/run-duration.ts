import type { RunSummary } from "#shared/contract.ts";

export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return "0s";
    const seconds = Math.floor(ms / 1000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function formatRunElapsed(run: Pick<RunSummary, "active" | "startedAt" | "endedAt">, now: number): string | null {
    if (run.active) return formatDuration(now - run.startedAt);
    return run.endedAt === null ? null : formatDuration(run.endedAt - run.startedAt);
}

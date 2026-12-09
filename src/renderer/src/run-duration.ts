import type { RunSummary } from "#shared/contract.ts";

export interface HoldInterval {
    start: number;
    end: number | null;
}

export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return "0s";
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours}h ${minutes}m ${seconds % 60}s`;
}

export function heldElapsedMs(startedAt: number, now: number, holds: ReadonlyArray<HoldInterval>): number {
    if (!Number.isFinite(startedAt) || !Number.isFinite(now) || now <= startedAt) return 0;
    const clipped: Array<[number, number]> = [];
    for (const hold of holds) {
        if (!Number.isFinite(hold.start)) continue;
        if (hold.end !== null && !Number.isFinite(hold.end)) continue;
        const start = Math.max(startedAt, hold.start);
        const end = Math.min(now, hold.end ?? now);
        if (end > start) clipped.push([start, end]);
    }
    clipped.sort((a, b) => a[0] - b[0]);
    let heldMs = 0;
    let curStart = -Infinity;
    let curEnd = -Infinity;
    for (const [start, end] of clipped) {
        if (start <= curEnd) {
            if (end > curEnd) curEnd = end;
        } else {
            if (curEnd > curStart) heldMs += curEnd - curStart;
            curStart = start;
            curEnd = end;
        }
    }
    if (curEnd > curStart) heldMs += curEnd - curStart;
    return Math.max(0, now - startedAt - heldMs);
}

export function formatRunElapsed(run: Pick<RunSummary, "active" | "startedAt" | "endedAt">, now: number): string | null {
    if (run.active) return formatDuration(now - run.startedAt);
    return run.endedAt === null ? null : formatDuration(run.endedAt - run.startedAt);
}

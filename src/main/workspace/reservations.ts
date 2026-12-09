import path from "node:path";

/**
 * File reservations (PLAN §4). Each task declares the files or globs it expects to
 * touch; the scheduler never runs two tasks whose reservations overlap at once.
 *
 * Patterns are repo-relative POSIX paths and may use `*` (within a segment) and
 * `**` (any depth). Overlap is decided conservatively: if two patterns could
 * match one path, they overlap.
 */

export function normalizePattern(pattern: string): string {
    const posix = pattern.replaceAll("\\", "/").trim();
    const cleaned = path.posix.normalize(posix).replace(/^\.\/+/, "").replace(/\/+$/, "");
    if (cleaned.startsWith("..") || path.posix.isAbsolute(cleaned)) {
        throw new Error(`Reservation "${pattern}" is outside the repository.`);
    }
    return cleaned === "." ? "**" : cleaned;
}

/** Whether some path could match both patterns. */
export function patternsOverlap(a: string, b: string): boolean {
    return segmentsOverlap(normalizePattern(a).split("/"), normalizePattern(b).split("/"));
}

function segmentsOverlap(a: string[], b: string[]): boolean {
    if (a.length === 0 && b.length === 0) return true;
    const [ha, ...ta] = a;
    const [hb, ...tb] = b;
    if (ha === "**") return segmentsOverlap(ta, b) || (b.length > 0 && segmentsOverlap(a, tb));
    if (hb === "**") return segmentsOverlap(a, tb) || (a.length > 0 && segmentsOverlap(ta, b));
    // A plain directory reservation covers everything beneath it.
    if (ha === undefined) return false;
    if (hb === undefined) return false;
    if (!segmentPairCanMatch(ha, hb)) return false;
    if (ta.length === 0 && tb.length === 0) return true;
    if (ta.length === 0) return !hasWildcard(ha) && ha === hb; // `src` vs `src/x`: directory reserved whole
    if (tb.length === 0) return !hasWildcard(hb) && ha === hb;
    return segmentsOverlap(ta, tb);
}

function hasWildcard(segment: string): boolean {
    return segment.includes("*");
}

/** Whether one string could match both single-segment globs (`*` only). */
function segmentPairCanMatch(a: string, b: string): boolean {
    if (!hasWildcard(a) && !hasWildcard(b)) return a === b;
    if (!hasWildcard(a)) return globToRegex(b).test(a);
    if (!hasWildcard(b)) return globToRegex(a).test(b);
    // Both wildcards: compare the literal prefix and suffix around the stars.
    const [pa, sa] = [a.slice(0, a.indexOf("*")), a.slice(a.lastIndexOf("*") + 1)];
    const [pb, sb] = [b.slice(0, b.indexOf("*")), b.slice(b.lastIndexOf("*") + 1)];
    return (pa.startsWith(pb) || pb.startsWith(pa)) && (sa.endsWith(sb) || sb.endsWith(sa));
}

function globToRegex(glob: string): RegExp {
    const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
    return new RegExp(`^${escaped}$`);
}

/** Whether a concrete repo-relative file path falls under a pattern. */
export function matches(pattern: string, file: string): boolean {
    return patternsOverlap(pattern, file);
}

export interface Reservation {
    taskId: string;
    pattern: string;
}

export function reservationsConflict(a: readonly string[], b: readonly string[]): boolean {
    return a.some((pa) => b.some((pb) => patternsOverlap(pa, pb)));
}

/**
 * Picks which queued tasks may start now: in order, each task starts if its
 * reservations overlap neither a running task nor a task picked before it.
 */
export function schedulable<T extends { id: string; files: string[] }>(queued: readonly T[], running: readonly T[]): T[] {
    const taken: string[][] = running.map((t) => t.files);
    const picked: T[] = [];
    for (const task of queued) {
        if (taken.some((files) => reservationsConflict(files, task.files))) continue;
        picked.push(task);
        taken.push(task.files);
    }
    return picked;
}

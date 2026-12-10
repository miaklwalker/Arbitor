import type { LovedRun } from "#shared/loved.ts";

export function lovedProtoKey(featureId: string, protoId: string): string {
    return `${featureId}\0${protoId}`;
}

/**
 * Filter runs by trimmed case-insensitive substring across run title, prototype
 * name, and love note. Matching a run title keeps all its prototypes.
 */
export function filterLovedRuns(runs: readonly LovedRun[], query: string): LovedRun[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...runs];

    const filtered: LovedRun[] = [];
    for (const run of runs) {
        if (run.title.toLowerCase().includes(needle)) {
            filtered.push(run);
            continue;
        }
        const prototypes = run.prototypes.filter(
            (proto) => proto.name.toLowerCase().includes(needle) || proto.note.toLowerCase().includes(needle),
        );
        if (prototypes.length > 0) {
            filtered.push({ ...run, prototypes });
        }
    }
    return filtered;
}

export function lovedEmptyMessage(query: string): string {
    return query.trim() ? "No matching ideas." : "Prototypes you love will appear here.";
}

export function shouldUndoUnlove(
    event: { key: string; metaKey: boolean; ctrlKey: boolean; targetIsTextField: boolean },
    hasPendingUndo: boolean,
): boolean {
    return (
        hasPendingUndo
        && !event.targetIsTextField
        && (event.metaKey || event.ctrlKey)
        && (event.key === "z" || event.key === "Z")
    );
}

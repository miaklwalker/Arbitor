import { highlightMatches } from "./saved-ideas-filter.ts";

/** Compact token count: exact below a thousand, then `k`, then `M`. */
export function formatTokens(n: number): string {
    if (n < 1000) return String(n);
    if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
    return `${Number((n / 1_000_000).toFixed(2))}M`;
}

export function sharePercent(part: number, total: number): number {
    return total > 0 ? Math.round((part / total) * 100) : 0;
}

export function matchesQuery(fields: ReadonlyArray<unknown>, query: string): boolean {
    const needle = query.trim().toLowerCase();
    return !needle || fields.some((field) => String(field ?? "").toLowerCase().includes(needle));
}

export function highlightParts(text: string, query: string): { text: string; match: boolean }[] {
    return highlightMatches(text, query);
}

/** Adds up the numeric fields of rows that share a key, keeping the first row's other fields. */
export function sumBy<T extends object>(rows: readonly T[], keyOf: (row: T) => string, fields: readonly (keyof T)[]): T[] {
    const totals = new Map<string, T>();
    for (const row of rows) {
        const key = keyOf(row);
        const total = totals.get(key);
        if (!total) {
            totals.set(key, { ...row });
            continue;
        }
        for (const field of fields) total[field] = (Number(total[field]) + Number(row[field])) as T[keyof T];
    }
    return [...totals.values()];
}

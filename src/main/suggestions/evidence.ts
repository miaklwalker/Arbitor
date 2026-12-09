import type { SuggestionEvidence, SuggestionEvidenceKind } from "./types.ts";

const DEFAULT_MAX_EVIDENCE_ITEMS = 24;
const DEFAULT_MAX_PER_KIND = 8;
const DEFAULT_MAX_DATA_CHARS = 600;
const DEFAULT_MIN_EVIDENCE_FOR_PROPOSAL = 3;

export interface EvidenceSelectionOptions {
    /** Total bound on evidence records passed into the proposal prompt (default: 24). */
    maxItems?: number;
    /** Maximum records from any single evidence kind so one category cannot crowd out others (default: 8). */
    maxPerKind?: number;
    /** Maximum serialized characters per evidence payload (default: 600). */
    maxDataChars?: number;
    /** Optional project filter (records from other projects are kept only when projectId matches or global). */
    projectId?: string;
}

export interface BoundedEvidenceItem extends SuggestionEvidence {
    serializedData: string;
}

/**
 * Selects a bounded, balanced, newest-first slice of evidence items for the Opus proposal prompt,
 * truncating oversized payloads so untrusted text cannot bloat or hijack prompt context.
 */
export function selectSuggestionEvidence(
    rawEvidence: readonly SuggestionEvidence[],
    options: EvidenceSelectionOptions = {},
): BoundedEvidenceItem[] {
    const maxItems = options.maxItems ?? DEFAULT_MAX_EVIDENCE_ITEMS;
    const maxPerKind = options.maxPerKind ?? DEFAULT_MAX_PER_KIND;
    const maxDataChars = options.maxDataChars ?? DEFAULT_MAX_DATA_CHARS;

    if (maxItems <= 0 || maxPerKind <= 0) return [];

    const deduped: SuggestionEvidence[] = [];
    const seenIds = new Set<string>();
    for (const item of rawEvidence) {
        if (!item || typeof item.id !== "string" || item.id.trim().length === 0) continue;
        if (!Number.isFinite(item.at)) continue;
        if (options.projectId && item.projectId && item.projectId !== options.projectId) continue;
        const id = item.id.trim();
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        deduped.push({ ...item, id });
    }

    // Newest first with deterministic tie-breaker.
    deduped.sort((a, b) => (b.at !== a.at ? b.at - a.at : a.id.localeCompare(b.id)));

    const perKindCount = new Map<SuggestionEvidenceKind, number>();
    const selected: BoundedEvidenceItem[] = [];
    for (const item of deduped) {
        const count = perKindCount.get(item.kind) ?? 0;
        if (count >= maxPerKind) continue;
        perKindCount.set(item.kind, count + 1);
        selected.push({
            ...item,
            serializedData: serializeBounded(item.data, maxDataChars),
        });
        if (selected.length >= maxItems) break;
    }

    return selected;
}

export function hasMinimumSuggestionEvidence(
    evidence: readonly SuggestionEvidence[],
    minItems = DEFAULT_MIN_EVIDENCE_FOR_PROPOSAL,
): boolean {
    return evidence.length >= minItems;
}

function serializeBounded(data: unknown, maxChars: number): string {
    let raw: string;
    if (typeof data === "string") {
        raw = data;
    } else {
        try {
            raw = JSON.stringify(data, null, 2) ?? String(data);
        } catch {
            raw = String(data);
        }
    }
    if (raw.length <= maxChars) return raw;
    return `${raw.slice(0, Math.max(0, maxChars - 14))}...[truncated]`;
}

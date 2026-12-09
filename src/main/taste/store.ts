import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, or, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { tasteBatches, tasteNoteEvidence, tasteNotes } from "../db/schema.ts";
import type { TasteContext, TasteNoteDraft, TasteScope, TasteStore } from "../orchestrator/taste.ts";

const DEFAULT_MAX_NOTES = 16;

const SCOPE_RANK: Record<"project" | "work-type" | "global", number> = {
    project: 0,
    "work-type": 1,
    global: 2,
};

export interface TasteStoreOptions {
    /** Maximum number of notes returned by `list` for prompt injection (default: 16). */
    maxNotes?: number;
    /** Clock provider in milliseconds for timestamps. */
    now?: () => number;
}

interface NormalizedNote {
    scopeKind: "global" | "project" | "work-type";
    scopeTarget: string;
    text: string;
    normalizedText: string;
    evidenceIds: string[];
}

export function createTasteStore(db: Db, options: TasteStoreOptions = {}): TasteStore {
    const maxNotes = options.maxNotes ?? DEFAULT_MAX_NOTES;
    if (!Number.isInteger(maxNotes) || maxNotes < 0) {
        throw new Error(`Invalid maxNotes: ${maxNotes}`);
    }
    const nowMs = options.now ?? (() => Date.now());

    return {
        list(context: TasteContext): string[] {
            if (maxNotes === 0) return [];

            const projectId = context.projectId.trim();
            const workTypes = normalizeWorkTypes(context.workTypes);

            const clauses: SQL[] = [and(eq(tasteNotes.scopeKind, "global"), eq(tasteNotes.scopeTarget, ""))!];
            if (projectId.length > 0) {
                clauses.push(and(eq(tasteNotes.scopeKind, "project"), eq(tasteNotes.scopeTarget, projectId))!);
            }
            if (workTypes.length > 0) {
                clauses.push(and(eq(tasteNotes.scopeKind, "work-type"), inArray(tasteNotes.scopeTarget, workTypes))!);
            }

            const rows = db
                .select({
                    id: tasteNotes.id,
                    scopeKind: tasteNotes.scopeKind,
                    text: tasteNotes.text,
                    normalizedText: tasteNotes.normalizedText,
                    reinforcements: tasteNotes.reinforcements,
                    updatedAt: tasteNotes.updatedAt,
                })
                .from(tasteNotes)
                .where(or(...clauses))
                .orderBy(desc(tasteNotes.reinforcements), desc(tasteNotes.updatedAt), tasteNotes.id)
                .all();

            rows.sort((a, b) => {
                const rankDiff = SCOPE_RANK[a.scopeKind] - SCOPE_RANK[b.scopeKind];
                if (rankDiff !== 0) return rankDiff;
                if (b.reinforcements !== a.reinforcements) return b.reinforcements - a.reinforcements;
                const timeDiff = b.updatedAt.getTime() - a.updatedAt.getTime();
                if (timeDiff !== 0) return timeDiff;
                return a.text.localeCompare(b.text);
            });

            const out: string[] = [];
            const seenText = new Set<string>();
            for (const row of rows) {
                if (seenText.has(row.normalizedText)) continue;
                seenText.add(row.normalizedText);
                out.push(row.text);
                if (out.length >= maxNotes) break;
            }
            return out;
        },

        save(batchId: string, notes: readonly TasteNoteDraft[]): void {
            const cleanBatchId = validateBatchId(batchId);
            const normalized = notes.map(normalizeNoteDraft);

            db.transaction((tx) => {
                const timestamp = new Date(nowMs());
                const insertedBatch = tx
                    .insert(tasteBatches)
                    .values({
                        id: cleanBatchId,
                        noteCount: normalized.length,
                        createdAt: timestamp,
                    })
                    .onConflictDoNothing({ target: tasteBatches.id })
                    .run();

                if (insertedBatch.changes === 0) return;

                const touchedNoteIds = new Set<string>();
                for (const note of normalized) {
                    const existing = tx
                        .select({
                            id: tasteNotes.id,
                            reinforcements: tasteNotes.reinforcements,
                        })
                        .from(tasteNotes)
                        .where(
                            and(
                                eq(tasteNotes.scopeKind, note.scopeKind),
                                eq(tasteNotes.scopeTarget, note.scopeTarget),
                                eq(tasteNotes.normalizedText, note.normalizedText),
                            ),
                        )
                        .get();

                    let noteId: string;
                    if (!existing) {
                        noteId = randomUUID();
                        tx.insert(tasteNotes)
                            .values({
                                id: noteId,
                                scopeKind: note.scopeKind,
                                scopeTarget: note.scopeTarget,
                                text: note.text,
                                normalizedText: note.normalizedText,
                                reinforcements: 1,
                                createdAt: timestamp,
                                updatedAt: timestamp,
                            })
                            .run();
                        touchedNoteIds.add(noteId);
                    } else {
                        noteId = existing.id;
                        if (!touchedNoteIds.has(noteId)) {
                            tx.update(tasteNotes)
                                .set({
                                    reinforcements: existing.reinforcements + 1,
                                    updatedAt: timestamp,
                                })
                                .where(eq(tasteNotes.id, noteId))
                                .run();
                            touchedNoteIds.add(noteId);
                        }
                    }

                    for (const evidenceId of note.evidenceIds) {
                        tx.insert(tasteNoteEvidence)
                            .values({
                                noteId,
                                evidenceId,
                                batchId: cleanBatchId,
                                createdAt: timestamp,
                            })
                            .onConflictDoNothing()
                            .run();
                    }
                }
            });
        },
    };
}

function validateBatchId(batchId: string): string {
    if (typeof batchId !== "string" || batchId.trim().length === 0) {
        throw new Error("Taste batchId must be non-empty.");
    }
    return batchId.trim();
}

function normalizeNoteDraft(note: TasteNoteDraft): NormalizedNote {
    if (!note || typeof note !== "object") {
        throw new Error("TasteNoteDraft must be an object.");
    }
    if (typeof note.text !== "string" || note.text.trim().length === 0) {
        throw new Error("TasteNoteDraft.text must be non-empty.");
    }
    const { scopeKind, scopeTarget } = normalizeScope(note.scope);
    const evidenceIds = normalizeEvidenceIds(note.evidenceIds);
    const text = note.text.trim().replace(/\s+/g, " ");
    return {
        scopeKind,
        scopeTarget,
        text,
        normalizedText: text.toLowerCase(),
        evidenceIds,
    };
}

function normalizeScope(scope: TasteScope): { scopeKind: "global" | "project" | "work-type"; scopeTarget: string } {
    if (!scope || typeof scope !== "object") {
        throw new Error("TasteNoteDraft.scope must be an object.");
    }
    switch (scope.kind) {
        case "global":
            return { scopeKind: "global", scopeTarget: "" };
        case "project": {
            if (typeof scope.projectId !== "string" || scope.projectId.trim().length === 0) {
                throw new Error("TasteScope projectId must be non-empty.");
            }
            return { scopeKind: "project", scopeTarget: scope.projectId.trim() };
        }
        case "work-type": {
            if (typeof scope.workType !== "string" || scope.workType.trim().length === 0) {
                throw new Error("TasteScope workType must be non-empty.");
            }
            return { scopeKind: "work-type", scopeTarget: scope.workType.trim() };
        }
        default:
            throw new Error(`Invalid TasteScope kind: ${String((scope as { kind?: unknown }).kind)}`);
    }
}

function normalizeEvidenceIds(evidenceIds: readonly string[]): string[] {
    if (!Array.isArray(evidenceIds)) {
        throw new Error("TasteNoteDraft.evidenceIds must be an array.");
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of evidenceIds) {
        if (typeof raw !== "string" || raw.trim().length === 0) {
            throw new Error("TasteNoteDraft.evidenceIds entries must be non-empty strings.");
        }
        const id = raw.trim();
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(id);
    }
    return out;
}

function normalizeWorkTypes(workTypes: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of workTypes) {
        const tag = raw.trim();
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);
        out.push(tag);
    }
    return out;
}

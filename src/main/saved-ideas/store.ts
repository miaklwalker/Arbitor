import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { savedIdeas } from "../db/schema.ts";

export type SavedIdeaStatus = "saved" | "promoted" | "archived";

/** Accepts either the main `Db` handle or an active Drizzle `SQLiteTransaction`. */
export type SavedIdeasDbHandle = Pick<Db, "select" | "insert" | "update">;

export interface SavedIdeaRecord {
    id: string;
    projectId: string | null;
    flowId: string | null;
    title: string;
    prompt: string;
    notes: string;
    status: SavedIdeaStatus;
    promotedFeatureId: string | null;
    createdAt: number;
    updatedAt: number;
}

export interface CreateSavedIdeaInput {
    id?: string;
    projectId?: string | null;
    flowId?: string | null;
    title?: string;
    prompt: string;
    notes?: string;
}

export interface EditSavedIdeaInput {
    title?: string;
    prompt?: string;
    notes?: string;
}

export interface ReassignSavedIdeaInput {
    projectId?: string | null;
    flowId?: string | null;
}

export interface ListSavedIdeasFilter {
    status?: SavedIdeaStatus | readonly SavedIdeaStatus[];
    includeArchived?: boolean;
    /** Filter by project: `undefined` = any, `null` = unassigned only, `string` = specific project. */
    projectId?: string | null;
    /** Filter by flow: `undefined` = any, `null` = unassigned only, `string` = specific flow. */
    flowId?: string | null;
    limit?: number;
}

export interface SavedIdeasStoreOptions {
    now?: () => number;
}

export interface PromoteSavedIdeaResult {
    idea: SavedIdeaRecord;
    featureId: string;
}

export class SavedIdeaValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SavedIdeaValidationError";
    }
}

export class SavedIdeaNotFoundError extends Error {
    constructor(id: string) {
        super(`Saved idea "${id}" was not found.`);
        this.name = "SavedIdeaNotFoundError";
    }
}

export class SavedIdeaAlreadyPromotedError extends Error {
    constructor(id: string, featureId: string | null) {
        super(`Saved idea "${id}" was already promoted${featureId ? ` to feature "${featureId}"` : ""}.`);
        this.name = "SavedIdeaAlreadyPromotedError";
    }
}

export class SavedIdeaArchivedError extends Error {
    constructor(id: string) {
        super(`Saved idea "${id}" is archived and must be restored before this action.`);
        this.name = "SavedIdeaArchivedError";
    }
}

export interface SavedIdeasStore {
    create(input: CreateSavedIdeaInput): SavedIdeaRecord;
    get(id: string): SavedIdeaRecord | null;
    list(filter?: ListSavedIdeasFilter): SavedIdeaRecord[];
    edit(id: string, patch: EditSavedIdeaInput): SavedIdeaRecord;
    reassign(id: string, target: ReassignSavedIdeaInput): SavedIdeaRecord;
    archive(id: string): SavedIdeaRecord;
    restore(id: string): SavedIdeaRecord;
    /**
     * Atomically promotes a saved idea inside a single DB transaction alongside feature creation.
     * If `createFeature` throws or fails, the transaction rolls back and preserves the `"saved"` state.
     */
    promote(
        id: string,
        createFeature: (idea: SavedIdeaRecord, tx: SavedIdeasDbHandle) => string,
    ): PromoteSavedIdeaResult;
    /**
     * Transactional helper Codex can invoke directly inside an existing `db.transaction((tx) => ...)`
     * after creating the `features` row to link it 1:1 with the saved idea.
     */
    linkFeature(tx: SavedIdeasDbHandle, id: string, featureId: string): SavedIdeaRecord;
}

export function createSavedIdeasStore(db: Db, options: SavedIdeasStoreOptions = {}): SavedIdeasStore {
    const nowMs = options.now ?? (() => Date.now());

    function getById(handle: SavedIdeasDbHandle, id: string): SavedIdeaRecord | null {
        const cleanId = requireNonEmpty(id, "id");
        const row = handle.select().from(savedIdeas).where(eq(savedIdeas.id, cleanId)).get();
        return row ? toRecord(row) : null;
    }

    function linkFeatureInternal(handle: SavedIdeasDbHandle, id: string, featureId: string): SavedIdeaRecord {
        const cleanId = requireNonEmpty(id, "id");
        const cleanFeatureId = requireNonEmpty(featureId, "featureId");
        const timestamp = new Date(nowMs());

        const existing = getById(handle, cleanId);
        if (!existing) throw new SavedIdeaNotFoundError(cleanId);
        if (existing.status === "promoted") {
            throw new SavedIdeaAlreadyPromotedError(cleanId, existing.promotedFeatureId);
        }
        if (existing.status === "archived") {
            throw new SavedIdeaArchivedError(cleanId);
        }

        const res = handle
            .update(savedIdeas)
            .set({
                status: "promoted",
                promotedFeatureId: cleanFeatureId,
                updatedAt: timestamp,
            })
            .where(
                and(
                    eq(savedIdeas.id, cleanId),
                    eq(savedIdeas.status, "saved"),
                    isNull(savedIdeas.promotedFeatureId),
                ),
            )
            .run();

        if (res.changes === 0) {
            const latest = getById(handle, cleanId);
            if (!latest) throw new SavedIdeaNotFoundError(cleanId);
            if (latest.status === "promoted") {
                throw new SavedIdeaAlreadyPromotedError(cleanId, latest.promotedFeatureId);
            }
            throw new SavedIdeaArchivedError(cleanId);
        }

        return getById(handle, cleanId)!;
    }

    return {
        create(input: CreateSavedIdeaInput): SavedIdeaRecord {
            const id = input.id !== undefined ? requireNonEmpty(input.id, "id") : randomUUID();
            const prompt = requireNonEmpty(input.prompt, "prompt");
            const title = input.title !== undefined ? requireNonEmpty(input.title, "title") : deriveTitle(prompt);
            const notes = normalizeNotes(input.notes ?? "");
            const projectId = normalizeOptionalRef(input.projectId, "projectId");
            const flowId = normalizeOptionalRef(input.flowId, "flowId");
            const timestamp = new Date(nowMs());

            db.insert(savedIdeas)
                .values({
                    id,
                    projectId,
                    flowId,
                    title,
                    prompt,
                    notes,
                    status: "saved",
                    promotedFeatureId: null,
                    createdAt: timestamp,
                    updatedAt: timestamp,
                })
                .run();

            return getById(db, id)!;
        },

        get(id: string): SavedIdeaRecord | null {
            return getById(db, id);
        },

        list(filter: ListSavedIdeasFilter = {}): SavedIdeaRecord[] {
            const clauses: SQL[] = [];

            if (filter.status !== undefined) {
                const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
                if (statuses.length === 0) return [];
                clauses.push(inArray(savedIdeas.status, [...statuses]));
            } else if (filter.includeArchived) {
                clauses.push(inArray(savedIdeas.status, ["saved", "archived"]));
            } else {
                clauses.push(eq(savedIdeas.status, "saved"));
            }

            if (filter.projectId !== undefined) {
                if (filter.projectId === null) {
                    clauses.push(isNull(savedIdeas.projectId));
                } else {
                    clauses.push(eq(savedIdeas.projectId, requireNonEmpty(filter.projectId, "projectId")));
                }
            }

            if (filter.flowId !== undefined) {
                if (filter.flowId === null) {
                    clauses.push(isNull(savedIdeas.flowId));
                } else {
                    clauses.push(eq(savedIdeas.flowId, requireNonEmpty(filter.flowId, "flowId")));
                }
            }

            const baseQuery = db
                .select()
                .from(savedIdeas)
                .where(clauses.length > 0 ? and(...clauses) : undefined)
                .orderBy(desc(savedIdeas.updatedAt), desc(savedIdeas.createdAt), savedIdeas.id);

            const rows =
                filter.limit !== undefined
                    ? baseQuery.limit(validateLimit(filter.limit)).all()
                    : baseQuery.all();

            return rows.map(toRecord);
        },

        edit(id: string, patch: EditSavedIdeaInput): SavedIdeaRecord {
            const cleanId = requireNonEmpty(id, "id");
            if (patch.title === undefined && patch.prompt === undefined && patch.notes === undefined) {
                throw new SavedIdeaValidationError("At least one field (title, prompt, or notes) must be provided.");
            }

            return db.transaction((tx) => {
                const existing = getById(tx, cleanId);
                if (!existing) throw new SavedIdeaNotFoundError(cleanId);
                if (existing.status === "promoted") {
                    throw new SavedIdeaAlreadyPromotedError(cleanId, existing.promotedFeatureId);
                }

                const nextPrompt = patch.prompt !== undefined ? requireNonEmpty(patch.prompt, "prompt") : existing.prompt;
                const nextTitle = patch.title !== undefined ? requireNonEmpty(patch.title, "title") : existing.title;
                const nextNotes = patch.notes !== undefined ? normalizeNotes(patch.notes) : existing.notes;

                tx.update(savedIdeas)
                    .set({
                        title: nextTitle,
                        prompt: nextPrompt,
                        notes: nextNotes,
                        updatedAt: new Date(nowMs()),
                    })
                    .where(eq(savedIdeas.id, cleanId))
                    .run();

                return getById(tx, cleanId)!;
            });
        },

        reassign(id: string, target: ReassignSavedIdeaInput): SavedIdeaRecord {
            const cleanId = requireNonEmpty(id, "id");
            if (target.projectId === undefined && target.flowId === undefined) {
                throw new SavedIdeaValidationError("Reassign requires projectId or flowId.");
            }

            return db.transaction((tx) => {
                const existing = getById(tx, cleanId);
                if (!existing) throw new SavedIdeaNotFoundError(cleanId);
                if (existing.status === "promoted") {
                    throw new SavedIdeaAlreadyPromotedError(cleanId, existing.promotedFeatureId);
                }

                const nextProjectId =
                    target.projectId !== undefined
                        ? normalizeOptionalRef(target.projectId, "projectId")
                        : existing.projectId;
                const nextFlowId =
                    target.flowId !== undefined ? normalizeOptionalRef(target.flowId, "flowId") : existing.flowId;

                tx.update(savedIdeas)
                    .set({
                        projectId: nextProjectId,
                        flowId: nextFlowId,
                        updatedAt: new Date(nowMs()),
                    })
                    .where(eq(savedIdeas.id, cleanId))
                    .run();

                return getById(tx, cleanId)!;
            });
        },

        archive(id: string): SavedIdeaRecord {
            const cleanId = requireNonEmpty(id, "id");
            return db.transaction((tx) => {
                const existing = getById(tx, cleanId);
                if (!existing) throw new SavedIdeaNotFoundError(cleanId);
                if (existing.status === "promoted") {
                    throw new SavedIdeaAlreadyPromotedError(cleanId, existing.promotedFeatureId);
                }
                if (existing.status === "archived") return existing;

                tx.update(savedIdeas)
                    .set({ status: "archived", updatedAt: new Date(nowMs()) })
                    .where(eq(savedIdeas.id, cleanId))
                    .run();

                return getById(tx, cleanId)!;
            });
        },

        restore(id: string): SavedIdeaRecord {
            const cleanId = requireNonEmpty(id, "id");
            return db.transaction((tx) => {
                const existing = getById(tx, cleanId);
                if (!existing) throw new SavedIdeaNotFoundError(cleanId);
                if (existing.status === "promoted") {
                    throw new SavedIdeaAlreadyPromotedError(cleanId, existing.promotedFeatureId);
                }
                if (existing.status === "saved") return existing;

                tx.update(savedIdeas)
                    .set({ status: "saved", updatedAt: new Date(nowMs()) })
                    .where(eq(savedIdeas.id, cleanId))
                    .run();

                return getById(tx, cleanId)!;
            });
        },

        promote(
            id: string,
            createFeature: (idea: SavedIdeaRecord, tx: SavedIdeasDbHandle) => string,
        ): PromoteSavedIdeaResult {
            const cleanId = requireNonEmpty(id, "id");
            return db.transaction((tx) => {
                const existing = getById(tx, cleanId);
                if (!existing) throw new SavedIdeaNotFoundError(cleanId);
                if (existing.status === "promoted") {
                    throw new SavedIdeaAlreadyPromotedError(cleanId, existing.promotedFeatureId);
                }
                if (existing.status === "archived") {
                    throw new SavedIdeaArchivedError(cleanId);
                }

                const featureId = createFeature(existing, tx);
                const promoted = linkFeatureInternal(tx, cleanId, featureId);
                return { idea: promoted, featureId: promoted.promotedFeatureId! };
            });
        },

        linkFeature(tx: SavedIdeasDbHandle, id: string, featureId: string): SavedIdeaRecord {
            return linkFeatureInternal(tx, id, featureId);
        },
    };
}

function toRecord(row: typeof savedIdeas.$inferSelect): SavedIdeaRecord {
    return {
        id: row.id,
        projectId: row.projectId ?? null,
        flowId: row.flowId ?? null,
        title: row.title,
        prompt: row.prompt,
        notes: row.notes,
        status: row.status,
        promotedFeatureId: row.promotedFeatureId ?? null,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
    };
}

function requireNonEmpty(value: string, field: string): string {
    if (typeof value !== "string" || value.trim().length === 0) {
        throw new SavedIdeaValidationError(`Saved idea ${field} must be a non-empty string.`);
    }
    return value.trim();
}

function normalizeOptionalRef(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null) return null;
    return requireNonEmpty(value, field);
}

function normalizeNotes(notes: string): string {
    if (typeof notes !== "string") {
        throw new SavedIdeaValidationError("Saved idea notes must be a string.");
    }
    return notes.trim();
}

function deriveTitle(prompt: string): string {
    const firstLine = prompt
        .split(/\r?\n/)[0]!
        .trim()
        .replace(/\s+/g, " ");
    if (firstLine.length <= 72) return firstLine;
    return `${firstLine.slice(0, 69).trimEnd()}...`;
}

function validateLimit(limit: number): number {
    if (!Number.isInteger(limit) || limit < 0) {
        throw new SavedIdeaValidationError(`Invalid limit: ${limit}`);
    }
    return limit;
}

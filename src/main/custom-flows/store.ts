import { randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import type { CustomFlowOutput, CustomFlowRun, CustomFlowRunState, CustomFlowVersion } from "#shared/custom-flows.ts";
import { MAIN_FLOW_ID } from "#shared/main-flow.ts";
import type { Db } from "../db/client.ts";
import { customFlowRuns, customFlowVersions } from "../db/schema.ts";
import { CUSTOM_FLOW_LIMITS, CustomFlowValidationError, requireText, validateCustomFlowDraft } from "./validate.ts";

export class CustomFlowNotFoundError extends Error {
    constructor(kind: "flow" | "version" | "run", id: string) {
        super(`Custom flow ${kind} "${id}" was not found.`);
        this.name = "CustomFlowNotFoundError";
    }
}

export interface CustomFlowStore {
    /**
     * Validates and saves a draft as an immutable version. Without `flowId` it is a
     * new flow; with one it is that flow's next version. Starts nothing.
     */
    approve(draft: unknown, options?: { flowId?: string }): CustomFlowVersion;
    /** Stores `draft` as flow `flowId` unless that flow already exists (it may have evolved); returns its latest version. */
    ensure(flowId: string, draft: unknown): CustomFlowVersion;
    /** The latest version of each flow, newest first. */
    listFlows(): CustomFlowVersion[];
    latestVersion(flowId: string): CustomFlowVersion | null;
    getVersion(versionId: string): CustomFlowVersion | null;
    /** Persists a new run pinned to `versionId` (default: the flow's latest), at its first stage. */
    createRun(input: { flowId: string; request: string; versionId?: string }): CustomFlowRun;
    getRun(runId: string): CustomFlowRun | null;
    /** Newest first. */
    listRuns(filter?: { flowId?: string; state?: CustomFlowRunState["kind"] }): CustomFlowRun[];
    /**
     * Reads, changes and writes a run in one transaction. Returning null from
     * `change` leaves the run untouched, and so does this method's null result.
     */
    updateRun(
        runId: string,
        change: (run: CustomFlowRun) => { state: CustomFlowRunState; outputs?: Record<string, CustomFlowOutput> } | null,
    ): CustomFlowRun | null;
}

export function createCustomFlowStore(db: Db, options: { now?: () => number } = {}): CustomFlowStore {
    const now = () => new Date((options.now ?? Date.now)());
    const newest = [desc(customFlowVersions.createdAt), desc(sql`rowid`)];

    const toVersion = (row: typeof customFlowVersions.$inferSelect): CustomFlowVersion =>
        ({ flowId: row.flowId, versionId: row.versionId, draft: row.draft });
    const toRun = (row: typeof customFlowRuns.$inferSelect): CustomFlowRun =>
        ({ id: row.id, flowId: row.flowId, versionId: row.versionId, request: row.request, outputs: row.outputs, state: row.state });

    function latestVersion(flowId: string): CustomFlowVersion | null {
        const row = db.select().from(customFlowVersions).where(eq(customFlowVersions.flowId, flowId)).orderBy(...newest).get();
        return row ? toVersion(row) : null;
    }

    function getVersion(versionId: string): CustomFlowVersion | null {
        const row = db.select().from(customFlowVersions).where(eq(customFlowVersions.versionId, versionId)).get();
        return row ? toVersion(row) : null;
    }

    function getRun(runId: string): CustomFlowRun | null {
        const row = db.select().from(customFlowRuns).where(eq(customFlowRuns.id, runId)).get();
        return row ? toRun(row) : null;
    }

    return {
        latestVersion,
        getVersion,
        getRun,

        approve(draft, { flowId } = {}) {
            const clean = validateCustomFlowDraft(draft, { main: flowId === MAIN_FLOW_ID });
            if (flowId !== undefined && !latestVersion(flowId)) throw new CustomFlowNotFoundError("flow", flowId);
            const row = { versionId: randomUUID(), flowId: flowId ?? `custom:${randomUUID()}`, draft: clean, createdAt: now() };
            db.insert(customFlowVersions).values(row).run();
            return toVersion(row);
        },

        ensure(flowId, draft) {
            const existing = latestVersion(flowId);
            if (existing) return existing;
            const row = { versionId: randomUUID(), flowId, draft: validateCustomFlowDraft(draft, { main: flowId === MAIN_FLOW_ID }), createdAt: now() };
            db.insert(customFlowVersions).values(row).run();
            return toVersion(row);
        },

        listFlows() {
            const flows = new Map<string, CustomFlowVersion>();
            for (const row of db.select().from(customFlowVersions).orderBy(...newest).all()) {
                // The UI Build flow's definition is stored here too, but it is not a custom flow.
                if (row.flowId !== MAIN_FLOW_ID && !flows.has(row.flowId)) flows.set(row.flowId, toVersion(row));
            }
            return [...flows.values()];
        },

        createRun({ flowId, request, versionId }) {
            const clean = requireText(request, "request", CUSTOM_FLOW_LIMITS.request);
            const version = versionId === undefined ? latestVersion(flowId) : getVersion(versionId);
            if (!version) throw new CustomFlowNotFoundError(versionId === undefined ? "flow" : "version", versionId ?? flowId);
            if (version.flowId !== flowId) throw new CustomFlowValidationError([`version "${version.versionId}" belongs to another flow`]);
            const first = version.draft.stages[0]!;
            const timestamp = now();
            const row = {
                id: randomUUID(), flowId, versionId: version.versionId, request: clean,
                outputs: {}, state: { kind: "running" as const, stageId: first.id },
                createdAt: timestamp, updatedAt: timestamp,
            };
            db.insert(customFlowRuns).values(row).run();
            return toRun(row);
        },

        listRuns({ flowId, state } = {}) {
            const query = db.select().from(customFlowRuns);
            const rows = (flowId === undefined ? query : query.where(eq(customFlowRuns.flowId, flowId)))
                .orderBy(desc(customFlowRuns.createdAt), desc(sql`rowid`))
                .all();
            return rows.filter((row) => state === undefined || row.state.kind === state).map(toRun);
        },

        updateRun(runId, change) {
            return db.transaction((tx) => {
                const row = tx.select().from(customFlowRuns).where(eq(customFlowRuns.id, runId)).get();
                if (!row) throw new CustomFlowNotFoundError("run", runId);
                const next = change(toRun(row));
                if (!next) return null;
                const updated = { ...row, state: next.state, outputs: next.outputs ?? row.outputs, updatedAt: now() };
                tx.update(customFlowRuns)
                    .set({ state: updated.state, outputs: updated.outputs, updatedAt: updated.updatedAt })
                    .where(eq(customFlowRuns.id, runId))
                    .run();
                return toRun(updated);
            });
        },
    };
}

import { randomUUID } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import type { FlowVersion } from "#shared/custom-flows.ts";
import type { Db } from "../db/client.ts";
import { customFlowVersions } from "../db/schema.ts";
import { validateFlowDraft } from "./validate.ts";

export class FlowNotFoundError extends Error {
    constructor(kind: "flow" | "version", id: string) {
        super(`Flow ${kind} "${id}" was not found.`);
        this.name = "FlowNotFoundError";
    }
}

export interface FlowStore {
    /**
     * Validates and saves a draft as an immutable version. Without `flowId` it is a
     * new flow; with one it is that flow's next version. Starts nothing.
     */
    approve(draft: unknown, options?: { flowId?: string }): FlowVersion;
    /** Stores `draft` as flow `flowId` unless that flow already exists (it may have evolved); returns its latest version. */
    ensure(flowId: string, draft: unknown): FlowVersion;
    /** The latest version of every flow (UI Build and Plan included), newest first. */
    listFlows(): FlowVersion[];
    latestVersion(flowId: string): FlowVersion | null;
    getVersion(versionId: string): FlowVersion | null;
}

export function createFlowStore(db: Db, options: { now?: () => number } = {}): FlowStore {
    const now = () => new Date((options.now ?? Date.now)());
    const newest = [desc(customFlowVersions.createdAt), desc(sql`rowid`)];

    const toVersion = (row: typeof customFlowVersions.$inferSelect): FlowVersion =>
        ({ flowId: row.flowId, versionId: row.versionId, draft: row.draft });

    function latestVersion(flowId: string): FlowVersion | null {
        const row = db.select().from(customFlowVersions).where(eq(customFlowVersions.flowId, flowId)).orderBy(...newest).get();
        return row ? toVersion(row) : null;
    }

    function getVersion(versionId: string): FlowVersion | null {
        const row = db.select().from(customFlowVersions).where(eq(customFlowVersions.versionId, versionId)).get();
        return row ? toVersion(row) : null;
    }

    return {
        latestVersion,
        getVersion,

        approve(draft, { flowId } = {}) {
            const clean = validateFlowDraft(draft);
            if (flowId !== undefined && !latestVersion(flowId)) throw new FlowNotFoundError("flow", flowId);
            const row = { versionId: randomUUID(), flowId: flowId ?? `custom:${randomUUID()}`, draft: clean, createdAt: now() };
            db.insert(customFlowVersions).values(row).run();
            return toVersion(row);
        },

        ensure(flowId, draft) {
            const existing = latestVersion(flowId);
            if (existing) return existing;
            const row = { versionId: randomUUID(), flowId, draft: validateFlowDraft(draft), createdAt: now() };
            db.insert(customFlowVersions).values(row).run();
            return toVersion(row);
        },

        listFlows() {
            const flows = new Map<string, FlowVersion>();
            for (const row of db.select().from(customFlowVersions).orderBy(...newest).all()) {
                if (!flows.has(row.flowId)) flows.set(row.flowId, toVersion(row));
            }
            return [...flows.values()];
        },
    };
}

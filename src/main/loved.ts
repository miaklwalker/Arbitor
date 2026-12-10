import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { LovedOverview, LovedPrototype, LovedRun } from "#shared/loved.ts";
import type { Db } from "./db/client.ts";
import * as t from "./db/schema.ts";

const prototypeSchema = z.object({
    id: z.string().min(1),
    name: z.string(),
    pitch: z.string().catch(""),
    html: z.string().catch(""),
    modelKey: z.string().catch(""),
    loved: z.boolean().optional(),
    loveNote: z.string().nullish().catch(undefined),
});

const checkpointSchema = z.object({
    prototypes: z.array(z.unknown()).optional(),
    pickedProtoId: z.string().nullish().catch(undefined),
});

/** Load all runs that have at least one unbuilt loved prototype, newest first. */
export function loadLovedOverview(db: Db): LovedOverview {
    const rows = db
        .select({
            featureId: t.features.id,
            title: t.features.idea,
            projectId: t.features.projectId,
            projectName: t.projects.name,
            createdAt: t.features.createdAt,
            checkpoint: t.features.checkpoint,
        })
        .from(t.features)
        .leftJoin(t.projects, eq(t.features.projectId, t.projects.id))
        .orderBy(desc(t.features.createdAt), desc(sql`"features".rowid`))
        .all();

    const runs: LovedRun[] = [];
    for (const row of rows) {
        const parsed = checkpointSchema.safeParse(row.checkpoint);
        if (!parsed.success || !parsed.data.prototypes?.length) continue;

        const allPrototypes: Array<z.infer<typeof prototypeSchema>> = [];
        for (const raw of parsed.data.prototypes) {
            const proto = prototypeSchema.safeParse(raw);
            if (proto.success) allPrototypes.push(proto.data);
        }

        const pickedProtoId = parsed.data.pickedProtoId ?? undefined;
        const prototypes: LovedPrototype[] = [];
        for (const proto of allPrototypes) {
            if (proto.loved !== true || proto.id === pickedProtoId) continue;
            prototypes.push({
                featureId: row.featureId,
                protoId: proto.id,
                name: proto.name,
                pitch: proto.pitch,
                html: proto.html,
                modelKey: proto.modelKey,
                note: proto.loveNote ?? "",
            });
        }
        if (!prototypes.length) continue;

        const picked = pickedProtoId ? allPrototypes.find((proto) => proto.id === pickedProtoId) : undefined;
        runs.push({
            featureId: row.featureId,
            title: row.title,
            projectId: row.projectId,
            projectName: row.projectName ?? "",
            startedAt: row.createdAt.getTime(),
            built: picked ? { protoId: picked.id, name: picked.name, html: picked.html } : null,
            prototypes,
        });
    }
    return { runs };
}

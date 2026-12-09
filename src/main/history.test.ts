import path from "node:path";
import { expect, it } from "vitest";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import { openDb } from "./db/client.ts";
import * as t from "./db/schema.ts";
import { loadFeatureSummary, loadHistoryOverview, loadRunReplay } from "./history.ts";

it("summarizes observed model fit separately from usage and verifier findings", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        const now = Date.now();
        const older = new Date(now - 14 * 86_400_000);
        db.insert(t.projects).values({ id: "p", path: "/project", name: "Sample", baseBranch: "main" }).run();
        db.insert(t.features).values({ id: "f", projectId: "p", idea: "A feature", status: "merged", stage: "review" }).run();
        db.insert(t.routingObservations).values([
            { id: "first", projectId: "p", stage: "build", workTypes: ["ui", "ui", "backend"], modelKey: "Sonnet", outcome: "win", at: now },
            { id: "second", projectId: "p", stage: "build", workTypes: ["ui"], modelKey: "Sonnet", outcome: "loss", at: older.getTime() },
        ]).run();
        db.insert(t.stageRuns).values([
            { id: "new", featureId: "f", stage: "build", role: "build", modelKey: "Sonnet", threadId: "new", status: "done", inputTokens: 100, outputTokens: 30 },
            { id: "old", featureId: "f", stage: "build", role: "build", modelKey: "Sonnet", threadId: "old", status: "done", inputTokens: 40, outputTokens: 20, startedAt: older },
        ]).run();
        db.insert(t.verifyFindings).values({ id: "finding", featureId: "f", loop: 1, fault: "code", note: "Details", createdAt: older }).run();

        const all = loadHistoryOverview(db);
        expect(all.modelOutcomes.map(({ workType, wins, losses }) => ({ workType, wins, losses }))).toEqual([
            { workType: null, wins: 1, losses: 1 }, { workType: "ui", wins: 1, losses: 1 }, { workType: "backend", wins: 1, losses: 0 },
        ]);
        expect(all.usage).toMatchObject([{ runs: 2, inputTokens: 140, outputTokens: 50 }]);
        expect(all.findings).toEqual([{ projectId: "p", fault: "code", count: 1 }]);
        expect(all.replays).toEqual([]);

        const recent = loadHistoryOverview(db, 7);
        expect(recent.modelOutcomes.find(({ workType }) => workType === null)).toMatchObject({ wins: 1, losses: 0 });
        expect(recent.usage).toMatchObject([{ runs: 1, inputTokens: 100, outputTokens: 30 }]);
        expect(recent.findings).toEqual([]);
    } finally {
        db.$client.close();
    }
});

it("loads only one feature's valid timeline in recording order, including events with equal timestamps", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values({ id: "p", path: "/project", name: "Sample", baseBranch: "main" }).run();
        db.insert(t.features).values({ id: "f", projectId: "p", idea: "A recorded feature", status: "merged", stage: "review" }).run();
        const createdAt = new Date();
        const snapshot = {
            stage: "design", iteration: 1, stageConfigs: DEFAULT_STAGE_CONFIGS, designModels: ["d_opus"],
            parallelNodes: [], lit: ["idea"], status: "Comparing prototypes", runs: [],
        };
        db.insert(t.topologyEvents).values([
            { id: "z", featureId: "f", kind: "snapshot", data: snapshot, createdAt },
            { id: "outside", featureId: "other", kind: "flow", data: { kind: "reset" }, createdAt },
            { id: "b", featureId: "f", kind: "flow", data: { kind: "light", pairs: [{ from: "idea", to: "d_opus" }] }, createdAt },
            { id: "bad", featureId: "f", kind: "snapshot", data: { stage: "unknown" }, createdAt },
            { id: "a", featureId: "f", kind: "flow", data: { kind: "sendBack", from: "s_opus", to: ["d_opus"], rewindTo: "design" }, createdAt },
        ]).run();

        expect(loadHistoryOverview(db).replays).toMatchObject([{ id: "f", label: "A recorded feature" }]);
        const replay = loadRunReplay(db, "f");
        expect(replay.events).toEqual([
            { kind: "snapshot", at: createdAt.getTime(), data: snapshot },
            { kind: "flow", at: createdAt.getTime(), data: { kind: "light", pairs: [{ from: "idea", to: "d_opus" }] } },
            { kind: "flow", at: createdAt.getTime(), data: { kind: "sendBack", from: "s_opus", to: ["d_opus"], rewindTo: "design" } },
        ]);
        expect(loadRunReplay(db, { invalid: true }).events).toEqual([]);
    } finally {
        db.$client.close();
    }
});


it("keeps merged summaries and advisory results readable after another run is abandoned", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values({ id: "p", path: "/project", name: "Sample", baseBranch: "main" }).run();
        db.insert(t.features).values([
            {
                id: "merged", projectId: "p", idea: "Add elapsed time", status: "merged",
                stage: "review", branch: "arbiter/merged/feature", checkpoint: {
                    summary: "Elapsed time is displayed.",
                    workflowAdvisories: [{ stepId: "contract", title: "Spec contract check", summary: "The timestamp types are clear." }],
                    tasteReview: { title: "Taste review", summary: "The layout stays readable." },
                    internalPreference: "This field must not be sent to the renderer.",
                },
            },
            { id: "abandoned", projectId: "p", idea: "Show time on the canvas", status: "abandoned", stage: "idea" },
            { id: "legacy", projectId: "p", idea: "Legacy run", status: "paused", stage: "verify" },
        ]).run();
        db.insert(t.artifacts).values({
            id: "legacy-verdict", featureId: "legacy", kind: "verdict", data: { summary: "One test needs attention." },
        }).run();

        expect(loadHistoryOverview(db).summaries.map(({ id }) => id)).toEqual(expect.arrayContaining(["merged", "abandoned", "legacy"]));
        expect(loadFeatureSummary(db, "merged")).toEqual({
            request: "Add elapsed time", status: "merged", stage: "review", branch: "arbiter/merged/feature",
            summary: "Elapsed time is displayed.", advisories: [
                { title: "Taste review", summary: "The layout stays readable." },
                { title: "Spec contract check", summary: "The timestamp types are clear." },
            ],
        });
        expect(loadFeatureSummary(db, "abandoned")).toMatchObject({ request: "Show time on the canvas", status: "abandoned", summary: "" });
        expect(loadFeatureSummary(db, "legacy")).toMatchObject({ summary: "One test needs attention." });
        expect(loadFeatureSummary(db, "missing")).toBeNull();
    } finally {
        db.$client.close();
    }
});

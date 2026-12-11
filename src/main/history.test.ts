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

it("reports background model jobs apart from stage handoffs, grouped by project, role and model", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values([
            { id: "p", path: "/project", name: "Sample", baseBranch: "main" },
            { id: "q", path: "/other", name: "Other", baseBranch: "main" },
        ]).run();
        db.insert(t.features).values([
            { id: "f", projectId: "p", idea: "First", status: "merged", stage: "review" },
            { id: "g", projectId: "p", idea: "Second", status: "merged", stage: "review" },
            { id: "h", projectId: "q", idea: "Third", status: "merged", stage: "review" },
        ]).run();
        const row = (id: string, featureId: string, role: string, modelKey: string, inputTokens: number, outputTokens: number) => ({
            id, featureId, stage: "background", role, modelKey, threadId: id, status: "done" as const, inputTokens, outputTokens,
        });
        db.insert(t.stageRuns).values([
            row("a", "f", "workType", "Opus", 100, 10),
            row("b", "g", "workType", "Opus", 200, 20),
            row("c", "f", "workType", "Sonnet", 5, 1),
            row("d", "f", "tasteReview:auto", "Opus", 40, 4),
            row("e", "f", "tasteReview", "Opus", 30, 3),
            row("i", "h", "workType", "Opus", 7, 2),
        ]).run();

        const overview = loadHistoryOverview(db);
        expect(overview.usage).toEqual([]);
        expect(overview.backgroundUsage).toHaveLength(5);
        expect(overview.backgroundUsage).toEqual(expect.arrayContaining([
            { projectId: "p", role: "workType", modelKey: "Opus", auto: false, runs: 2, inputTokens: 300, outputTokens: 30 },
            { projectId: "p", role: "workType", modelKey: "Sonnet", auto: false, runs: 1, inputTokens: 5, outputTokens: 1 },
            { projectId: "p", role: "tasteReview", modelKey: "Opus", auto: true, runs: 1, inputTokens: 40, outputTokens: 4 },
            { projectId: "p", role: "tasteReview", modelKey: "Opus", auto: false, runs: 1, inputTokens: 30, outputTokens: 3 },
            { projectId: "q", role: "workType", modelKey: "Opus", auto: false, runs: 1, inputTokens: 7, outputTokens: 2 },
        ]));
    } finally {
        db.$client.close();
    }
});

it("limits background usage to the selected period by when each job started", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values({ id: "p", path: "/project", name: "Sample", baseBranch: "main" }).run();
        db.insert(t.features).values({ id: "f", projectId: "p", idea: "A feature", status: "merged", stage: "review" }).run();
        db.insert(t.stageRuns).values([[2, 1], [14, 10], [60, 100], [120, 1000]].map(([age, tokens]) => ({
            id: `r${age}`, featureId: "f", stage: "background", role: "advisory", modelKey: "Opus", threadId: `r${age}`,
            status: "done" as const, inputTokens: tokens!, outputTokens: tokens!, startedAt: new Date(Date.now() - age! * 86_400_000),
        }))).run();

        for (const [days, runs, tokens] of [[7, 1, 1], [30, 2, 11], [90, 3, 111], [undefined, 4, 1111]]) {
            expect(loadHistoryOverview(db, days).backgroundUsage).toEqual([
                { projectId: "p", role: "advisory", modelKey: "Opus", auto: false, runs, inputTokens: tokens, outputTokens: tokens },
            ]);
        }
    } finally {
        db.$client.close();
    }
});

it("totals each run's stage and background tokens separately, with zero when nothing was recorded", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values({ id: "p", path: "/project", name: "Sample", baseBranch: "main" }).run();
        db.insert(t.features).values([
            { id: "f", projectId: "p", idea: "Busy run", status: "merged", stage: "review" },
            { id: "empty", projectId: "p", idea: "Quiet run", status: "abandoned", stage: "idea" },
        ]).run();
        expect(loadHistoryOverview(db).backgroundUsage).toEqual([]);
        const run = (id: string, stage: string, inputTokens: number | null, outputTokens: number | null) => ({
            id, featureId: "f", stage, role: stage === "background" ? "suggestion" : stage, modelKey: "Opus",
            threadId: id, status: "done" as const, inputTokens, outputTokens,
        });
        db.insert(t.stageRuns).values([
            run("build", "build", 100, 30),
            run("test", "test", 50, 20),
            run("unknown", "verify", null, null),
            run("bg1", "background", 7, 3),
            run("bg2", "background", 11, null),
        ]).run();
        db.insert(t.topologyEvents).values([
            { id: "one", featureId: "f", kind: "flow", data: { kind: "reset" } },
            { id: "two", featureId: "empty", kind: "flow", data: { kind: "reset" } },
        ]).run();

        const overview = loadHistoryOverview(db, 30);
        expect(overview.usage.map(({ stage }) => stage).sort()).toEqual(["build", "test", "verify"]);
        for (const entries of [overview.summaries, overview.replays]) {
            expect(entries).toHaveLength(2);
            expect(entries.find(({ id }) => id === "f")).toMatchObject({ stageTokens: 200, backgroundTokens: 21 });
            expect(entries.find(({ id }) => id === "empty")).toMatchObject({ stageTokens: 0, backgroundTokens: 0 });
        }
    } finally {
        db.$client.close();
    }
});

it("replays any flow's run: its graph with every kind of stage, and its checks' send-backs", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values({ id: "p", path: "/project", name: "Sample", baseBranch: "main" }).run();
        db.insert(t.features).values({ id: "f", projectId: "p", idea: "Brainstorm onboarding", status: "ready", stage: "review", checkpoint: { result: "Pick the checklist." } }).run();
        const createdAt = new Date();
        const flowGraph = {
            key: "custom:brainstorm", title: "Brainstorm", completedIds: ["custom-flow:ideas"], currentId: "custom-flow:monks", currentState: "running",
            stages: [
                { id: "custom-flow:ideas", title: "Ideas", kind: "arena", models: ["Opus", "Sonnet"], contestants: 2 },
                { id: "custom-flow:monks", title: "Monks", kind: "split", lanes: [{ id: "for", title: "For" }, { id: "against", title: "Against" }] },
                { id: "custom-flow:chief", title: "Chief", kind: "check" },
            ],
            slotModels: { "custom-flow:ideas": ["Opus", "Sonnet"] }, chosen: { "custom-flow:ideas": 1 },
        };
        const snapshot = {
            stage: "idea", flowGraph, iteration: 1, stageConfigs: DEFAULT_STAGE_CONFIGS, designModels: [],
            parallelNodes: [], lit: ["idea"], status: "Brainstorm · Monks", runs: [],
        };
        const sendBack = { kind: "sendBack", from: "custom-flow:chief", to: ["custom-flow:ideas"], rewindTo: "custom-flow:ideas" };
        db.insert(t.topologyEvents).values([
            { id: "a", featureId: "f", kind: "snapshot", data: snapshot, createdAt },
            { id: "b", featureId: "f", kind: "flow", data: sendBack, createdAt },
        ]).run();
        expect(loadRunReplay(db, "f").events).toEqual([
            { kind: "snapshot", at: createdAt.getTime(), data: snapshot },
            { kind: "flow", at: createdAt.getTime(), data: sendBack },
        ]);
        expect(loadFeatureSummary(db, "f")).toMatchObject({ summary: "Pick the checklist.", resultMarkdown: "Pick the checklist." });
    } finally {
        db.$client.close();
    }
});

import path from "node:path";
import { expect, it } from "vitest";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import { openDb } from "../db/client.ts";
import { decisions, features, projects, workflowVersions } from "../db/schema.ts";
import type { SuggestionCandidate } from "../suggestions/index.ts";
import { defaultWorkflowGraph } from "../workflow/index.ts";
import { hasApprovedCommand, readWorkflow, resolveEvolution, setting } from "./evolution.ts";
import { pinWorkflow, previewWorkflow } from "./workflow-execution.ts";

it("applies a trial once, leaves another project untouched, and persists Add and Decline", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        const projectId = "project";
        const activeKey = `activeWorkflow:${projectId}`;
        const trialKey = `nextWorkflow:${projectId}`;
        const routing = { stageConfigs: DEFAULT_STAGE_CONFIGS, workerModels: {} };
        const base = defaultWorkflowGraph();
        db.insert(workflowVersions).values({ id: "base", createdBy: "default", graph: base }).run();
        const candidate: SuggestionCandidate = {
            title: "Check naming", summary: "Consider a naming review", kind: "workflow", fingerprint: "stable",
            evidenceIds: ["evidence-1"],
            payload: {
                kind: "workflow", rationale: "Repeated naming feedback.",
                patch: { kind: "add-step", step: {
                    id: "naming", label: "Naming review", stage: "verify", placement: "after",
                    handler: "advisory-review", advisory: true, readOnly: true,
                    config: { focus: "Naming", rubric: "Look for inconsistent names." },
                } },
            },
        };
        db.transaction((tx) => resolveEvolution(tx, projectId, "base", candidate, "try-once"));
        expect(previewWorkflow(db, "base", routing, trialKey)).toMatchObject({
            oneTimeId: "naming", steps: [{ id: "naming", stage: "verify", placement: "after" }],
        });
        expect(setting(db, trialKey)).toBeDefined();
        const other = db.transaction((tx) => pinWorkflow(tx, "base", routing, "nextWorkflow:other"));
        expect(readWorkflow(db, other)?.steps).toEqual([]);
        const trial = db.transaction((tx) => pinWorkflow(tx, "base", routing, trialKey));
        expect(readWorkflow(db, trial)?.steps.map(({ id }) => id)).toEqual(["naming"]);
        expect(setting(db, trialKey)).toBeUndefined();
        const following = db.transaction((tx) => pinWorkflow(tx, "base", routing, trialKey));
        expect(readWorkflow(db, following)?.steps).toEqual([]);
        expect(readWorkflow(db, "base")).toEqual(base);

        db.transaction((tx) => resolveEvolution(tx, projectId, trial, candidate, "add"));
        expect(readWorkflow(db, setting<string>(db, activeKey))?.steps.map(({ id }) => id)).toEqual(["naming"]);
        if (candidate.payload.kind !== "workflow" || candidate.payload.patch.kind !== "add-step") throw new Error("Unexpected fixture.");
        const step = candidate.payload.patch.step;
        const update: SuggestionCandidate = {
            ...candidate, fingerprint: "update", payload: { kind: "workflow", rationale: "Use the new focus.", patch: {
                kind: "update-step", step: { ...step, label: "Name and structure review", config: { ...step.config, focus: "Structure" } },
            } },
        };
        db.transaction((tx) => resolveEvolution(tx, projectId, "base", update, "add"));
        expect(readWorkflow(db, setting<string>(db, activeKey))?.steps).toMatchObject([{ id: "naming", label: "Name and structure review" }]);
        const removal: SuggestionCandidate = {
            ...candidate, fingerprint: "remove", payload: { kind: "workflow", rationale: "This step no longer helps.", patch: { kind: "remove-step", stepId: "naming" } },
        };
        db.transaction((tx) => resolveEvolution(tx, projectId, "base", removal, "add"));
        expect(readWorkflow(db, setting<string>(db, activeKey))?.steps).toEqual([]);

        db.transaction((tx) => resolveEvolution(tx, projectId, "base", candidate, "decline"));
        expect(setting(db, `declinedSuggestions:${projectId}`)).toMatchObject([
            { fingerprint: "stable", evidenceIdsAtDecline: ["evidence-1"] },
        ]);
    } finally {
        db.$client.close();
    }
});

it("applies a policy approval only to the exact command, approval key, and project", () => {
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(projects).values([{ id: "one", name: "One", path: "/one", baseBranch: "main" },
            { id: "two", name: "Two", path: "/two", baseBranch: "main" }]).run();
        db.insert(workflowVersions).values({ id: "version", createdBy: "default", graph: defaultWorkflowGraph() }).run();
        db.insert(features).values([{ id: "first", projectId: "one", idea: "Test one", status: "merged", stage: "review" },
            { id: "second", projectId: "two", idea: "Test two", status: "running", stage: "parallel" }]).run();
        const approval = { key: "Bash:npm exec eslint", title: "Run: npm exec eslint", allow: true };
        for (const id of ["permission-1", "permission-2"]) {
            db.insert(decisions).values({ id, featureId: "first", stage: "permission", kind: "allow", data: approval }).run();
        }
        const candidate: SuggestionCandidate = {
            kind: "policy", title: "Use the existing linter", summary: "Allow the exact command when it asks again.", fingerprint: "lint",
            evidenceIds: ["permission-1", "permission-2"], payload: {
                kind: "policy",
                rule: { scope: { kind: "project", projectId: "one" }, ruleKind: "command", pattern: "npm exec eslint", decision: "allow", rationale: "Repeated approval." },
            },
        };
        expect(hasApprovedCommand(db, { featureId: "first", ...approval })).toBe(false);
        db.transaction((tx) => resolveEvolution(tx, "one", "version", candidate, "add"));
        expect(hasApprovedCommand(db, { featureId: "first", ...approval })).toBe(true);
        expect(hasApprovedCommand(db, { featureId: "second", ...approval })).toBe(false);
        expect(hasApprovedCommand(db, { featureId: "first", ...approval, key: "Bash:npm exec eslint --fix" })).toBe(false);
        expect(hasApprovedCommand(db, { featureId: "first", ...approval, title: "Write outside this task's files" })).toBe(false);
    } finally {
        db.$client.close();
    }
});

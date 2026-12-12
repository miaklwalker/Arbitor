import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { ModalView } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import type { SuggestionCandidate } from "../suggestions/index.ts";
import { describeProposal } from "./evolution.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

function createOrchestrator(db: ReturnType<typeof openDb>, root: string, enableEvolution = false): Orchestrator {
    return new Orchestrator({
        db,
        runtime: {
            run: async () => ({ data: {} }),
        } as unknown as OrchestratorDeps["runtime"],
        broker: new PermissionBroker(() => {}, () => {}),
        hub: new RunHub(() => {}),
        emitState: () => {},
        emitFlow: () => {},
        pickProject: async () => root,
        scratchRoot: path.join(root, "scratch"),
        log: () => {},
        enableEvolution,
    });
}

function assertIdeaModal(modal: ModalView | null): Extract<ModalView, { kind: "idea" }> {
    if (modal?.kind !== "idea") {
        throw new Error(`Expected idea modal, got ${JSON.stringify(modal)}`);
    }
    return modal;
}

it("omits savedIdeas and reviewProposal when empty, and exposes savedIdeas after savedIdeas.save", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-intent-shelf-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: 1 }).run();
        const orch = createOrchestrator(db, root);
        await orch.init();

        const initial = assertIdeaModal(orch.view().modal);
        expect(initial).toEqual({ kind: "idea", prompt: "", project: null });
        expect("savedIdeas" in initial).toBe(false);
        expect("reviewProposal" in initial).toBe(false);

        await orch.act({ type: "savedIdeas.save", prompt: "Build a settings panel" });
        const afterSave = assertIdeaModal(orch.view().modal);
        expect(afterSave).toMatchObject({
            kind: "idea",
            prompt: "",
            saved: true,
            savedCount: 1,
            savedIdeas: [{ prompt: "Build a settings panel", status: "saved" }],
        });
        expect("reviewProposal" in afterSave).toBe(false);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("lists only status 'saved' ideas newest first and omits savedIdeas when none remain", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-intent-shelf-order-"));
    const db = openDb(":memory:", path.resolve("drizzle"));
    try {
        db.insert(t.projects).values({ id: "target", name: "Target", path: root, baseBranch: "main" }).run();
        db.insert(t.settings).values([
            { key: "onboarding.completedAt", value: 1 },
            { key: "currentProject", value: "target" },
        ]).run();
        db.insert(t.savedIdeas).values([
            {
                id: "older-saved",
                projectId: "target",
                flowId: null,
                title: "Older saved idea",
                prompt: "Older saved idea",
                notes: "",
                status: "saved",
                promotedFeatureId: null,
                createdAt: new Date(1_000),
                updatedAt: new Date(1_000),
            },
            {
                id: "archived-idea",
                projectId: "target",
                flowId: null,
                title: "Archived idea",
                prompt: "Archived idea",
                notes: "",
                status: "archived",
                promotedFeatureId: null,
                createdAt: new Date(2_000),
                updatedAt: new Date(2_000),
            },
            {
                id: "promoted-idea",
                projectId: "target",
                flowId: null,
                title: "Promoted idea",
                prompt: "Promoted idea",
                notes: "",
                status: "promoted",
                promotedFeatureId: null,
                createdAt: new Date(3_000),
                updatedAt: new Date(3_000),
            },
        ]).run();

        const orch = createOrchestrator(db, root);
        await orch.init();

        const beforeSave = assertIdeaModal(orch.view().modal);
        expect(beforeSave.savedCount).toBe(1);
        expect(beforeSave.savedIdeas).toMatchObject([
            { id: "older-saved", prompt: "Older saved idea", status: "saved", projectId: "target" },
        ]);

        await orch.act({ type: "savedIdeas.save", prompt: "Newest saved idea" });
        const afterSave = assertIdeaModal(orch.view().modal);
        expect(afterSave).toMatchObject({
            kind: "idea",
            saved: true,
            savedCount: 2,
        });
        expect(afterSave.savedIdeas?.map((idea) => idea.prompt)).toEqual([
            "Newest saved idea",
            "Older saved idea",
        ]);
        expect(afterSave.savedIdeas?.every((idea) => idea.status === "saved")).toBe(true);

        const newestId = afterSave.savedIdeas![0]!.id;
        await orch.act({ type: "savedIdeas.open", draft: "" });
        await orch.act({ type: "savedIdeas.archive", id: newestId });
        await orch.act({ type: "savedIdeas.archive", id: "older-saved" });
        await orch.act({ type: "savedIdeas.close" });

        const afterArchiveAll = assertIdeaModal(orch.view().modal);
        expect("savedCount" in afterArchiveAll).toBe(false);
        expect("savedIdeas" in afterArchiveAll).toBe(false);
    } finally {
        db.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

it("exposes reviewProposal with title and describeProposal summary when evolutionProposal exists, and omits it otherwise", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-intent-shelf-proposal-"));
    const dbNoProposal = openDb(":memory:", path.resolve("drizzle"));
    const dbWithProposal = openDb(":memory:", path.resolve("drizzle"));
    try {
        dbNoProposal.insert(t.projects).values({ id: "target", name: "Target", path: root, baseBranch: "main" }).run();
        dbNoProposal.insert(t.settings).values([
            { key: "onboarding.completedAt", value: 1 },
            { key: "currentProject", value: "target" },
        ]).run();
        dbNoProposal.insert(t.features).values({
            id: "feat-no-proposal",
            projectId: "target",
            idea: "First feature",
            status: "merged",
            stage: "review",
            iteration: 1,
            checkpoint: {
                id: "feat-no-proposal",
                projectId: "target",
                repo: root,
                baseBranch: "main",
                idea: "First feature",
                iteration: 1,
                stage: "review",
                step: "waiting",
                designModels: [],
                passed: true,
                reviewChoices: { chips: [], reflections: [], followUpIdea: "Refine filters" },
            },
            updatedAt: new Date(1_000),
        }).run();

        const orchNoProposal = createOrchestrator(dbNoProposal, root, true);
        await orchNoProposal.init();
        const modalWithoutProposal = assertIdeaModal(orchNoProposal.view().modal);
        expect(modalWithoutProposal).toMatchObject({
            kind: "idea",
            completedReview: true,
            reviewHasProposal: false,
            followUpIdea: "Refine filters",
        });
        expect("reviewProposal" in modalWithoutProposal).toBe(false);

        const proposal: SuggestionCandidate = {
            kind: "workflow",
            title: "Review keyboard access",
            summary: "Check keyboard navigation.",
            fingerprint: "fp-keyboard-access",
            evidenceIds: ["ev-1"],
            payload: {
                kind: "workflow",
                rationale: "Repeated feedback on keyboard navigation.",
                patch: {
                    kind: "add-step",
                    step: {
                        id: "accessibility",
                        label: "Accessibility review",
                        stage: "spec",
                        placement: "after",
                        handler: "advisory-review",
                        advisory: true,
                        readOnly: true,
                        config: { focus: "Accessibility", rubric: "Check keyboard access." },
                    },
                },
            },
        };
        const expectedSummary = describeProposal(proposal);

        dbWithProposal.insert(t.projects).values({ id: "target", name: "Target", path: root, baseBranch: "main" }).run();
        dbWithProposal.insert(t.settings).values([
            { key: "onboarding.completedAt", value: 1 },
            { key: "currentProject", value: "target" },
        ]).run();
        dbWithProposal.insert(t.features).values({
            id: "feat-with-proposal",
            projectId: "target",
            idea: "Second feature",
            status: "merged",
            stage: "review",
            iteration: 1,
            checkpoint: {
                id: "feat-with-proposal",
                projectId: "target",
                repo: root,
                baseBranch: "main",
                idea: "Second feature",
                iteration: 1,
                stage: "review",
                step: "waiting",
                designModels: [],
                passed: true,
                reviewChoices: { chips: [], reflections: [], followUpIdea: "Add keyboard shortcuts" },
                evolutionProposal: proposal,
            },
            updatedAt: new Date(2_000),
        }).run();

        const orchWithProposal = createOrchestrator(dbWithProposal, root, true);
        await orchWithProposal.init();
        const modalWithProposal = assertIdeaModal(orchWithProposal.view().modal);
        expect(modalWithProposal).toMatchObject({
            kind: "idea",
            completedReview: true,
            reviewHasProposal: true,
            followUpIdea: "Add keyboard shortcuts",
        });
        expect(typeof modalWithProposal.reviewProposal).toBe("string");
        expect(modalWithProposal.reviewProposal!.startsWith(proposal.title)).toBe(true);
        expect(modalWithProposal.reviewProposal).toContain(expectedSummary);

        await orchWithProposal.act({ type: "savedIdeas.save", prompt: "Add keyboard shortcuts" });
        const afterSaveWithProposal = assertIdeaModal(orchWithProposal.view().modal);
        expect(afterSaveWithProposal).toMatchObject({
            kind: "idea",
            saved: true,
            savedCount: 1,
            completedReview: true,
            reviewHasProposal: true,
            savedIdeas: [{ prompt: "Add keyboard shortcuts", status: "saved" }],
        });
        expect(afterSaveWithProposal.reviewProposal).toBe(modalWithProposal.reviewProposal);
    } finally {
        dbNoProposal.$client.close();
        dbWithProposal.$client.close();
        await rm(root, { recursive: true, force: true });
    }
});

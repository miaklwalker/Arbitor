import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CustomFlowAuthoring, CustomFlowVersion } from "#shared/custom-flows.ts";
import {
    CreateFlowDialog,
    FlowDraftPreview,
    canApproveDraft,
    canCloseDialog,
    canSubmitCreate,
    canSubmitRevision,
    createFlowAuthoringController,
    resolveStageInputTitles,
} from "./index.ts";
import { WEBSITE_COPY_INITIAL_DRAFT, createFakeCustomFlowAuthoring } from "./fake-authoring.ts";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe("CreateFlowDialog and authoring controller", () => {
    it("renders initial dialog markup with accessible labels and safe empty state", () => {
        const authoring = createFakeCustomFlowAuthoring();
        const html = renderToStaticMarkup(
            createElement(CreateFlowDialog, {
                authoring,
                close: () => {},
                onApproved: () => {},
            }),
        );

        expect(html).toContain('aria-labelledby="create-flow-title"');
        expect(html).toContain('aria-modal="true"');
        expect(html).toContain("Create a flow");
        expect(html).toContain('id="custom-flow-description"');
        expect(html).toContain("Draft flow");
        expect(html).not.toContain("Approve flow");
    });

    it("exercises the four-stage website-copy example, revises with an audience question before drafting, and approves", async () => {
        const authoring = createFakeCustomFlowAuthoring();
        const approved: CustomFlowVersion[] = [];
        const controller = createFlowAuthoringController(authoring, {
            initialDescription: "Build a website body copy workflow with feedback before final Markdown polish.",
            onApproved: (version) => approved.push(version),
        });

        expect(canSubmitCreate(controller.getSnapshot())).toBe(true);
        const initialDraft = await controller.submitCreate();
        expect(initialDraft).toEqual(WEBSITE_COPY_INITIAL_DRAFT);

        // Verify inputs resolve to prior stage titles in display order.
        expect(resolveStageInputTitles(initialDraft!.stages[0]!, initialDraft!.stages)).toEqual(["Original request"]);
        expect(resolveStageInputTitles(initialDraft!.stages[1]!, initialDraft!.stages)).toEqual([
            "Original request",
            "Rough content",
        ]);
        expect(resolveStageInputTitles(initialDraft!.stages[2]!, initialDraft!.stages)).toEqual(["First draft"]);
        expect(resolveStageInputTitles(initialDraft!.stages[3]!, initialDraft!.stages)).toEqual([
            "First draft",
            "User feedback",
        ]);

        // Revise in plain language to add an audience question before drafting.
        controller.setFeedback("Ask me who the audience is before drafting.");
        expect(canSubmitRevision(controller.getSnapshot())).toBe(true);
        const revisedDraft = await controller.submitRevision();
        expect(revisedDraft?.stages.map((s) => s.id)).toEqual([
            "rough-content",
            "audience-question",
            "first-draft",
            "user-feedback",
            "final-polish",
        ]);
        expect(controller.getSnapshot().feedback).toBe("");

        // First draft now references the new audience question by title.
        const firstDraft = revisedDraft!.stages.find((s) => s.id === "first-draft")!;
        expect(resolveStageInputTitles(firstDraft, revisedDraft!.stages)).toEqual([
            "Original request",
            "Rough content",
            "Target audience",
        ]);

        // Approve notifies parent once with the approved CustomFlowVersion.
        expect(canApproveDraft(controller.getSnapshot())).toBe(true);
        const version = await controller.approve();
        expect(version?.flowId).toBe("custom:website-body-copy");
        expect(version?.draft.stages.map((s) => s.id)).toEqual([
            "rough-content",
            "audience-question",
            "first-draft",
            "user-feedback",
            "final-polish",
        ]);
        expect(approved).toEqual([version]);

        // Double approval is blocked after success.
        expect(canApproveDraft(controller.getSnapshot())).toBe(false);
        expect(await controller.approve()).toBeNull();
        expect(approved).toHaveLength(1);
    });

    it("keeps the last successful draft visible on revision error, preserves proposal on approve failure, and supports retry", async () => {
        let failRevision = true;
        let failApprove = true;
        const base = createFakeCustomFlowAuthoring();
        const authoring: CustomFlowAuthoring = {
            propose: async (req) => {
                if (req.kind === "revise" && failRevision) {
                    throw new Error("Architect temporarily unavailable");
                }
                return base.propose(req);
            },
            approve: async (draft) => {
                if (failApprove) {
                    throw new Error("Could not write custom flow to disk");
                }
                return base.approve(draft);
            },
        };

        const onApproved = vi.fn();
        const controller = createFlowAuthoringController(authoring, {
            initialDescription: "Website body copy workflow",
            onApproved,
        });

        const draft = await controller.submitCreate();
        expect(draft).toEqual(WEBSITE_COPY_INITIAL_DRAFT);

        // Revision fails -> last draft and feedback stay intact, error recorded.
        controller.setFeedback("Ask me who the audience is before drafting.");
        expect(await controller.submitRevision()).toBeNull();
        expect(controller.getSnapshot().draft).toEqual(WEBSITE_COPY_INITIAL_DRAFT);
        expect(controller.getSnapshot().feedback).toBe("Ask me who the audience is before drafting.");
        expect(controller.getSnapshot().error).toBe("Architect temporarily unavailable");
        expect(controller.getSnapshot().lastFailedAction).toBe("revise");

        // Retry succeeds.
        failRevision = false;
        await controller.retry();
        expect(controller.getSnapshot().error).toBeNull();
        expect(controller.getSnapshot().draft?.stages.map((s) => s.id)).toContain("audience-question");

        // Approve fails -> proposal preserved, onApproved NOT called, error shown.
        const revisedSnapshot = controller.getSnapshot().draft;
        expect(await controller.approve()).toBeNull();
        expect(onApproved).not.toHaveBeenCalled();
        expect(controller.getSnapshot().draft).toEqual(revisedSnapshot);
        expect(controller.getSnapshot().approved).toBeNull();
        expect(controller.getSnapshot().error).toBe("Could not write custom flow to disk");
        expect(controller.getSnapshot().lastFailedAction).toBe("approve");

        // Retry approval succeeds and notifies parent once.
        failApprove = false;
        await controller.retry();
        expect(onApproved).toHaveBeenCalledTimes(1);
        expect(controller.getSnapshot().error).toBeNull();
    });

    it("prevents overlapping requests, double approval, and Escape closing while submissions are in flight", async () => {
        const createGate = deferred<typeof WEBSITE_COPY_INITIAL_DRAFT>();
        const reviseGate = deferred<typeof WEBSITE_COPY_INITIAL_DRAFT>();
        const approveGate = deferred<CustomFlowVersion>();

        const proposeSpy = vi.fn((req: Parameters<CustomFlowAuthoring["propose"]>[0]) => {
            return req.kind === "create" ? createGate.promise : reviseGate.promise;
        });
        const approveSpy = vi.fn(() => approveGate.promise);

        const onApproved = vi.fn();
        const controller = createFlowAuthoringController(
            { propose: proposeSpy, approve: approveSpy },
            { initialDescription: "Website body copy workflow", onApproved },
        );

        // Concurrent create calls only invoke propose once and block Escape.
        const firstCreate = controller.submitCreate();
        const secondCreate = controller.submitCreate();
        expect(proposeSpy).toHaveBeenCalledTimes(1);
        expect(canCloseDialog(controller.getSnapshot())).toBe(false);
        expect(controller.canClose()).toBe(false);

        createGate.resolve(WEBSITE_COPY_INITIAL_DRAFT);
        await Promise.all([firstCreate, secondCreate]);
        expect(controller.canClose()).toBe(true);

        // While revise is in flight, approve and another revise are blocked, and Escape is blocked.
        controller.setFeedback("Ask me who the audience is before drafting.");
        const revPromise = controller.submitRevision();
        expect(proposeSpy).toHaveBeenCalledTimes(2);
        expect(controller.canClose()).toBe(false);
        expect(await controller.approve()).toBeNull();
        expect(await controller.submitRevision()).toBeNull();
        expect(approveSpy).not.toHaveBeenCalled();
        expect(proposeSpy).toHaveBeenCalledTimes(2);

        reviseGate.resolve(WEBSITE_COPY_INITIAL_DRAFT);
        await revPromise;
        expect(controller.canClose()).toBe(true);

        // Concurrent approve calls only invoke approve once and block Escape until resolved.
        const app1 = controller.approve();
        const app2 = controller.approve();
        expect(approveSpy).toHaveBeenCalledTimes(1);
        expect(controller.canClose()).toBe(false);

        approveGate.resolve({
            flowId: "custom:website-body-copy",
            versionId: "v1",
            draft: WEBSITE_COPY_INITIAL_DRAFT,
        });
        await Promise.all([app1, app2]);
        expect(onApproved).toHaveBeenCalledTimes(1);
        expect(controller.canClose()).toBe(true);
    });

    it("renders the production FlowDraftPreview with stage order, prior-stage titles, and user-wait indicators", async () => {
        const authoring = createFakeCustomFlowAuthoring();
        const controller = createFlowAuthoringController(authoring, {
            initialDescription: "Website body copy",
        });
        const draft = await controller.submitCreate();
        const html = renderToStaticMarkup(
            createElement(FlowDraftPreview, {
                state: controller.getSnapshot(),
                draft: draft!,
                busy: false,
                controller,
            }),
        );

        expect(html).toContain("Website Body Copy");
        expect(html).toContain("4 stages");
        expect(html).toContain("Rough content");
        expect(html).toContain("First draft");
        expect(html).toContain("User feedback");
        expect(html).toContain("Final polish");
        expect(html).toContain("Original request");
        expect(html).toContain("Waits for you");
        expect(html).toContain("Flow pauses here and waits for your input");
        expect(html).toContain("Final copy in Markdown");
        expect(html).toContain('id="custom-flow-revision"');
    });
});

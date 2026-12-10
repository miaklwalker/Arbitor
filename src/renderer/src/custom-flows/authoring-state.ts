import type {
    CustomFlowAuthoring,
    CustomFlowDraft,
    CustomFlowStage,
    CustomFlowVersion,
} from "#shared/custom-flows.ts";

export type PendingOperation = "create" | "revise" | "approve" | null;
export type FailedAction = "create" | "revise" | "approve" | null;

export interface AuthoringState {
    description: string;
    feedback: string;
    draft: CustomFlowDraft | null;
    approved: CustomFlowVersion | null;
    pending: PendingOperation;
    error: string | null;
    lastFailedAction: FailedAction;
}

export function initialAuthoringState(description = ""): AuthoringState {
    return {
        description,
        feedback: "",
        draft: null,
        approved: null,
        pending: null,
        error: null,
        lastFailedAction: null,
    };
}

export function resolveStageInputTitles(
    stage: CustomFlowStage,
    stages: readonly CustomFlowStage[],
): string[] {
    const titleById = new Map(stages.map((item) => [item.id, item.title]));
    return stage.inputs.map((input) =>
        input.kind === "request" ? "Original request" : (titleById.get(input.stageId) ?? input.stageId),
    );
}

export function canCloseDialog(state: AuthoringState): boolean {
    return state.pending === null;
}

export function canSubmitCreate(state: AuthoringState): boolean {
    return state.pending === null && state.description.trim().length > 0;
}

export function canSubmitRevision(state: AuthoringState): boolean {
    return state.pending === null && state.draft !== null && state.feedback.trim().length > 0;
}

export function canApproveDraft(state: AuthoringState): boolean {
    return state.pending === null && state.draft !== null && state.approved === null;
}

export interface FlowAuthoringController {
    getSnapshot(): AuthoringState;
    subscribe(listener: () => void): () => void;
    setDescription(description: string): void;
    setFeedback(feedback: string): void;
    resetDraft(): void;
    canClose(): boolean;
    submitCreate(): Promise<CustomFlowDraft | null>;
    submitRevision(): Promise<CustomFlowDraft | null>;
    approve(): Promise<CustomFlowVersion | null>;
    retry(): Promise<void>;
}

export function createFlowAuthoringController(
    authoring: CustomFlowAuthoring,
    options: {
        initialDescription?: string;
        onApproved?: (version: CustomFlowVersion) => void;
    } = {},
): FlowAuthoringController {
    let state = initialAuthoringState(options.initialDescription ?? "");
    const listeners = new Set<() => void>();

    function update(patch: Partial<AuthoringState>): void {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
    }

    async function submitCreate(): Promise<CustomFlowDraft | null> {
        if (state.pending !== null) return null;
        const description = state.description.trim();
        if (!description) return null;

        update({ pending: "create", error: null, lastFailedAction: null });
        try {
            const draft = await authoring.propose({ kind: "create", description });
            update({
                draft,
                approved: null,
                pending: null,
                error: null,
                lastFailedAction: null,
            });
            return draft;
        } catch (err) {
            update({
                pending: null,
                error: errorMessage(err),
                lastFailedAction: "create",
            });
            return null;
        }
    }

    async function submitRevision(): Promise<CustomFlowDraft | null> {
        if (state.pending !== null || !state.draft) return null;
        const feedback = state.feedback.trim();
        if (!feedback) return null;

        const currentDraft = state.draft;
        update({ pending: "revise", error: null, lastFailedAction: null });
        try {
            const revised = await authoring.propose({
                kind: "revise",
                draft: currentDraft,
                feedback,
            });
            update({
                draft: revised,
                feedback: "",
                approved: null,
                pending: null,
                error: null,
                lastFailedAction: null,
            });
            return revised;
        } catch (err) {
            update({
                pending: null,
                error: errorMessage(err),
                lastFailedAction: "revise",
            });
            return null;
        }
    }

    async function approve(): Promise<CustomFlowVersion | null> {
        if (state.pending !== null || !state.draft || state.approved !== null) return null;

        const draftToApprove = state.draft;
        update({ pending: "approve", error: null, lastFailedAction: null });
        try {
            const version = await authoring.approve(draftToApprove);
            update({
                approved: version,
                pending: null,
                error: null,
                lastFailedAction: null,
            });
            options.onApproved?.(version);
            return version;
        } catch (err) {
            update({
                pending: null,
                error: errorMessage(err),
                lastFailedAction: "approve",
            });
            return null;
        }
    }

    async function retry(): Promise<void> {
        if (state.lastFailedAction === "create") {
            await submitCreate();
        } else if (state.lastFailedAction === "revise") {
            await submitRevision();
        } else if (state.lastFailedAction === "approve") {
            await approve();
        }
    }

    return {
        getSnapshot: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        setDescription(description) {
            if (state.pending !== null) return;
            update({ description });
        },
        setFeedback(feedback) {
            if (state.pending !== null) return;
            update({ feedback });
        },
        resetDraft() {
            if (state.pending !== null) return;
            update({
                draft: null,
                feedback: "",
                approved: null,
                error: null,
                lastFailedAction: null,
            });
        },
        canClose: () => canCloseDialog(state),
        submitCreate,
        submitRevision,
        approve,
        retry,
    };
}

function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

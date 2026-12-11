import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
    CustomFlowAuthoring,
    CustomFlowDraft,
    CustomFlowStage,
    CustomFlowVersion,
} from "#shared/custom-flows.ts";
import {
    type AuthoringState,
    canApproveDraft,
    canSubmitCreate,
    canSubmitRevision,
    createFlowAuthoringController,
    resolveStageInputTitles,
} from "./authoring-state.ts";

export interface CreateFlowDialogProps {
    authoring: CustomFlowAuthoring;
    close: () => void;
    suspended?: boolean;
    onApproved: (version: CustomFlowVersion) => void;
}

const quietBtn = "rounded-full quiet-box px-3.5 py-1.5 text-xs font-mono disabled:opacity-40 disabled:cursor-not-allowed";
const primaryBtn = `${quietBtn} selected-fill font-medium`;
const fieldClass = "w-full rounded-lg quiet-box px-3 py-2 text-sm text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--foreground)]/70 disabled:opacity-50";
const mutedText = "text-[var(--muted-foreground)]";

const PENDING_LABEL = {
    create: "Drafting flow stages…",
    revise: "Updating flow draft…",
    approve: "Saving approved flow…",
} as const;

export function CreateFlowDialog({ authoring, close, onApproved, suspended }: CreateFlowDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const onApprovedRef = useRef(onApproved);
    onApprovedRef.current = onApproved;

    const [controller] = useState(() =>
        createFlowAuthoringController(authoring, {
            onApproved: (version) => onApprovedRef.current(version),
        }),
    );

    const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
    const busy = state.pending !== null;

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (suspended && dialog.open) dialog.close();
        else if (!suspended && !dialog.open && typeof dialog.showModal === "function") dialog.showModal();
    }, [suspended]);

    const attemptClose = () => {
        if (controller.canClose()) close();
    };

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby="create-flow-title"
            aria-modal="true"
            aria-busy={busy}
            onCancel={(event) => {
                event.preventDefault();
                attemptClose();
            }}
            onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                attemptClose();
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) attemptClose();
            }}
            className="modal-card m-auto w-[min(46rem,94vw)] max-h-[88dvh] overflow-y-auto rounded-2xl p-5 sm:p-6 text-sm text-[var(--foreground)] backdrop:bg-black/50"
        >
            <div className="space-y-5">
                <header className="flex flex-wrap items-start justify-between gap-3 hairline-b pb-3">
                    <div className="space-y-1">
                        <h2 id="create-flow-title" className="text-base font-medium">
                            Create a flow
                        </h2>
                        <p className={`text-xs ${mutedText}`}>
                            Describe the workflow you want in plain language, inspect the stages, and refine before saving.
                        </p>
                    </div>
                    <button
                        type="button"
                        className={quietBtn}
                        disabled={busy}
                        onClick={attemptClose}
                    >
                        Close
                    </button>
                </header>

                {!state.draft ? (
                    <CreateDescriptionForm state={state} busy={busy} controller={controller} />
                ) : (
                    <FlowDraftPreview
                        state={state}
                        draft={state.draft}
                        busy={busy}
                        controller={controller}
                    />
                )}

                {state.pending && (
                    <p role="status" aria-live="polite" className={`font-mono text-xs ${mutedText}`}>
                        {PENDING_LABEL[state.pending]}
                    </p>
                )}

                {state.error && (
                    <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs"
                    >
                        <span>{state.error}</span>
                        {state.lastFailedAction && (
                            <button
                                type="button"
                                className={quietBtn}
                                disabled={busy}
                                onClick={() => void controller.retry()}
                            >
                                Retry
                            </button>
                        )}
                    </div>
                )}

                <footer className="flex flex-wrap items-center justify-between gap-3 hairline-t pt-3">
                    <span className={`font-mono text-[11px] ${mutedText}`}>
                        {busy
                            ? "Waiting for response · Esc disabled until finished"
                            : state.draft
                              ? "Esc closes · Approve saves a reusable flow definition"
                              : "Esc closes · Cmd/Ctrl+Enter drafts"}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className={quietBtn} disabled={busy} onClick={attemptClose}>
                            Cancel
                        </button>
                        {state.draft && (
                            <button
                                type="button"
                                className={primaryBtn}
                                disabled={!canApproveDraft(state)}
                                onClick={() => void controller.approve()}
                            >
                                {state.pending === "approve"
                                    ? "Approving…"
                                    : state.approved
                                      ? "Approved"
                                      : "Approve flow"}
                            </button>
                        )}
                    </div>
                </footer>
            </div>
        </dialog>
    );
}

function CreateDescriptionForm({
    state,
    busy,
    controller,
}: {
    state: AuthoringState;
    busy: boolean;
    controller: ReturnType<typeof createFlowAuthoringController>;
}) {
    return (
        <form
            className="space-y-3"
            onSubmit={(event) => {
                event.preventDefault();
                void controller.submitCreate();
            }}
        >
            <label htmlFor="custom-flow-description" className="block space-y-1.5">
                <span className="font-mono text-xs uppercase tracking-[0.08em] text-[var(--muted-foreground)]">
                    Workflow description
                </span>
                <textarea
                    id="custom-flow-description"
                    rows={4}
                    className={fieldClass}
                    placeholder="For example: Write website body copy — write a first draft from my request, ask me for feedback, then produce polished Markdown."
                    value={state.description}
                    disabled={busy}
                    onChange={(event) => controller.setDescription(event.currentTarget.value)}
                    onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                            event.preventDefault();
                            void controller.submitCreate();
                        }
                    }}
                />
            </label>
            <div className="flex justify-end">
                <button
                    type="submit"
                    className={primaryBtn}
                    disabled={!canSubmitCreate(state)}
                >
                    {state.pending === "create" ? "Drafting…" : "Draft flow"}
                </button>
            </div>
        </form>
    );
}

export function FlowDraftPreview({
    state,
    draft,
    busy,
    controller,
}: {
    state: AuthoringState;
    draft: CustomFlowDraft;
    busy: boolean;
    controller: ReturnType<typeof createFlowAuthoringController>;
}) {
    return (
        <div className="space-y-4">
            <section className="rounded-xl quiet-box p-3.5 space-y-1.5" aria-label="Proposed flow summary">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                        <h3 className="font-medium text-sm">{draft.name}</h3>
                        <p className={`text-xs ${mutedText}`}>{draft.description}</p>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-xs">
                        <span className={mutedText}>{draft.stages.length} stages</span>
                        <button
                            type="button"
                            className={quietBtn}
                            disabled={busy}
                            onClick={() => controller.resetDraft()}
                        >
                            Start over
                        </button>
                    </div>
                </div>
            </section>

            <section aria-label="Proposed stages" className="space-y-2">
                <h3 className="font-mono text-xs uppercase tracking-[0.08em] text-[var(--muted-foreground)]">
                    Stage sequence
                </h3>
                <ol className="space-y-2.5">
                    {draft.stages.map((stage, index) => (
                        <FlowStageCard
                            key={stage.id}
                            index={index}
                            stage={stage}
                            inputTitles={resolveStageInputTitles(stage, draft.stages)}
                        />
                    ))}
                </ol>
            </section>

            <form
                className="space-y-2.5 pt-1"
                onSubmit={(event) => {
                    event.preventDefault();
                    void controller.submitRevision();
                }}
            >
                <label htmlFor="custom-flow-revision" className="block space-y-1.5">
                    <span className="font-mono text-xs uppercase tracking-[0.08em] text-[var(--muted-foreground)]">
                        Request a revision
                    </span>
                    <textarea
                        id="custom-flow-revision"
                        rows={2}
                        className={fieldClass}
                        placeholder="Describe what to change, e.g. Ask me who the audience is before drafting."
                        value={state.feedback}
                        disabled={busy}
                        onChange={(event) => controller.setFeedback(event.currentTarget.value)}
                        onKeyDown={(event) => {
                            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                                event.preventDefault();
                                void controller.submitRevision();
                            }
                        }}
                    />
                </label>
                <div className="flex justify-end">
                    <button
                        type="submit"
                        className={quietBtn}
                        disabled={!canSubmitRevision(state)}
                    >
                        {state.pending === "revise" ? "Revising…" : "Revise draft"}
                    </button>
                </div>
            </form>
        </div>
    );
}

export function FlowStageCard({
    index,
    stage,
    inputTitles,
}: {
    index: number;
    stage: CustomFlowStage;
    inputTitles: readonly string[];
}) {
    const isUser = stage.kind === "user";
    return (
        <li
            className={`rounded-xl p-3.5 space-y-2 ${
                isUser
                    ? "border border-[var(--foreground)]/35 subtle-fill"
                    : "quiet-box"
            }`}
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-[var(--muted-foreground)]">
                        {String(index + 1).padStart(2, "0")}
                    </span>
                    <h4 className="font-medium text-sm">{stage.title}</h4>
                </div>
                <span
                    className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] ${
                        isUser
                            ? "selected-fill font-medium"
                            : "quiet-box text-[var(--muted-foreground)]"
                    }`}
                >
                    {isUser ? "Waits for you" : "Agent"}
                </span>
            </div>

            {stage.kind === "agent" ? (
                <dl className="grid gap-1.5 text-xs sm:grid-cols-[5.5rem_minmax(0,1fr)]">
                    <dt className={`font-mono ${mutedText}`}>Role</dt>
                    <dd>{stage.role}</dd>
                    <dt className={`font-mono ${mutedText}`}>Inputs</dt>
                    <dd className="flex flex-wrap gap-1">
                        {inputTitles.map((title) => (
                            <span key={title} className="rounded-md quiet-box px-2 py-0.5 font-mono text-[11px]">
                                {title}
                            </span>
                        ))}
                    </dd>
                    <dt className={`font-mono ${mutedText}`}>Guidance</dt>
                    <dd className={mutedText}>{stage.instructions}</dd>
                    <dt className={`font-mono ${mutedText}`}>Output</dt>
                    <dd>{stage.output}</dd>
                </dl>
            ) : stage.kind === "user" ? (
                <dl className="grid gap-1.5 text-xs sm:grid-cols-[5.5rem_minmax(0,1fr)]">
                    <dt className={`font-mono ${mutedText}`}>Status</dt>
                    <dd className="font-medium">Flow pauses here and waits for your input</dd>
                    <dt className={`font-mono ${mutedText}`}>Question</dt>
                    <dd>{stage.question}</dd>
                    {stage.card?.choices && <>
                        <dt className={`font-mono ${mutedText}`}>Choices</dt>
                        <dd>{stage.card.choices.join(" · ")}</dd>
                    </>}
                    {stage.card?.html && <>
                        <dt className={`font-mono ${mutedText}`}>Preview</dt>
                        <dd>Visual context shown with the question</dd>
                    </>}
                    <dt className={`font-mono ${mutedText}`}>Shown</dt>
                    <dd className="flex flex-wrap gap-1">
                        {inputTitles.map((title) => (
                            <span key={title} className="rounded-md quiet-box px-2 py-0.5 font-mono text-[11px]">
                                {title}
                            </span>
                        ))}
                    </dd>
                    <dt className={`font-mono ${mutedText}`}>Output</dt>
                    <dd>Your response</dd>
                </dl>
            ) : (
                <dl className="grid gap-1.5 text-xs sm:grid-cols-[5.5rem_minmax(0,1fr)]">
                    <dt className={`font-mono ${mutedText}`}>Kind</dt>
                    <dd>{stage.kind === "arena" ? `${stage.contestants} models compete; ${stage.pick === "user" ? "you pick" : "a judge picks"}`
                        : stage.kind === "split" ? `Lanes in parallel: ${stage.lanes.map(({ title }) => title).join(", ")}`
                        : stage.kind === "check" ? `A check that can send work back, at most ${stage.maxRounds}×`
                        : "A built-in UI Build stage"}</dd>
                    <dt className={`font-mono ${mutedText}`}>Guidance</dt>
                    <dd className={mutedText}>{stage.kind === "split" ? stage.lanes.map(({ title, instructions }) => `${title}: ${instructions}`).join(" · ") : stage.kind === "builtin" ? "" : stage.instructions}</dd>
                </dl>
            )}
        </li>
    );
}

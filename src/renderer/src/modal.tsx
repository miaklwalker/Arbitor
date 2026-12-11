import type { FlowOption } from "#shared/flows.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { LOOP_BACK_LABELS, LOOP_BACK_TARGETS, type Action, type LoopBackTarget, type ModalView, type OnboardingView, type PermissionPrompt, type Prototype, type SpecGapPrompt, type WorkflowStepView } from "#shared/contract.ts";
import { questionPreviewDocument } from "./question-preview.ts";
import { type ExpandedPreview, ReviewHeader, SendBackComposer, Triptych, VerificationDrawer } from "./final-review.tsx";
import { escapeTarget } from "./final-review-state.ts";
import { SavedIdeasCard } from "./saved-ideas.tsx";
import { OnboardingCard } from "./onboarding.tsx";
import { BehaviorAnswersCard } from "./behavior-answers-card.tsx";
import { designIdleStatus, designSteerStatus, shouldToggleLove } from "./prototype-love.ts";

/**
 * v16's centered modal contents, as JSX. Markup and classes follow
 * renderModal() / renderReviewControls() in docs/design/arbiter_wispy_v16.html;
 * the hard-coded demo content (⌘K prototypes, the Escape simulators) is replaced
 * by what the agents produced.
 */

type Act = (action: Action) => void | Promise<void>;

/** A model's HTML mockup, isolated: scripts run, but it can't reach Arbiter. */
function Mockup({ html, className, title = "Prototype", staticPreview = false }: {
    html: string; className: string; title?: string; staticPreview?: boolean;
}) {
    const srcDoc = useMemo(() => staticPreview ? questionPreviewDocument(html) : html, [staticPreview, html]);
    const sandbox = staticPreview ? "" : "allow-scripts";
    const [open, setOpen] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const expand = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (open) dialog.current?.showModal();
    }, [open]);
    const close = () => {
        dialog.current?.close();
        setOpen(false);
        expand.current?.focus();
    };
    const frame = "block w-full border-0 rounded-md bg-transparent";
    return (
        <div className="space-y-2">
            <button ref={expand} type="button" onClick={() => setOpen(true)} className="rounded-full quiet-box px-3 py-1 text-xs font-mono">
                Expand preview<span className="sr-only"> · {title}</span>
            </button>
            <iframe title={title} sandbox={sandbox} srcDoc={srcDoc} className={`${className} ${frame}`} />
            {open && (
                <dialog ref={dialog} aria-label={`${title} expanded preview`} onCancel={(event) => { event.preventDefault(); close(); }}
                    className="modal-card m-auto max-h-[94dvh] w-[min(94vw,88rem)] max-w-none rounded-2xl p-4 text-[var(--foreground)] backdrop:bg-black/55">
                    <div className="mb-3 flex items-center justify-between gap-3">
                        <h3 className="font-medium">{title}</h3>
                        <button type="button" onClick={close} className="rounded-full quiet-box px-3 py-1 text-xs font-mono">Close preview</button>
                    </div>
                    <iframe title={`${title} large preview`} sandbox={sandbox} srcDoc={srcDoc} className={`h-[min(78dvh,60rem)] ${frame}`} />
                </dialog>
            )}
        </div>
    );
}

export function ModalBody(props: {
    modal: ModalView | null;
    permission: PermissionPrompt | null;
    specGap: SpecGapPrompt | null;
    workflowSteps?: WorkflowStepView[];
    selectedFlow?: FlowOption | undefined;
    act: Act;
}) {
    const { modal, permission, specGap, act } = props;
    if (permission) return <PermissionCard prompt={permission} act={act} />;
    if (specGap) return <SpecGapCard prompt={specGap} act={act} />;
    if (!modal) return null;
    switch (modal.kind) {
        case "onboarding":
            return <OnboardingCard modal={modal satisfies OnboardingView} act={act} />;
        case "idea":
            return <IdeaCard modal={modal} act={act} selectedFlow={props.selectedFlow} workflowSteps={props.workflowSteps ?? []} />;
        case "result":
            return <MarkdownReview title={modal.title} markdown={modal.markdown} done={() => act({ type: "flow.finish" })} />;
        case "savedIdeas":
            return <SavedIdeasCard modal={modal} act={act} />;
        case "design":
            return <DesignCard key={modal.round ?? 1} modal={modal} act={act} />;
        case "spec":
            return <SpecCard modal={modal} act={act} />;
        case "behaviorAnswers":
            return <BehaviorAnswersCard modal={modal} act={act} />;
        case "review":
            return <ReviewCard modal={modal} act={act} />;
        case "verifyFailed":
            return (
                <div className="space-y-4">
                    <h2 className="font-medium">{modal.title}</h2>
                    <p className="text-sm whitespace-pre-line">{modal.findings}</p>
                    <LoopBackForm targets={modal.targets} {...(modal.suggested ? { suggested: modal.suggested } : {})} act={act} />
                </div>
            );
        case "error":
            return <ErrorCard modal={modal} act={act} />;
    }
}

export function isWide(modal: ModalView | null, interrupt: boolean): boolean {
    return !interrupt && (modal?.kind === "design" || modal?.kind === "spec" || modal?.kind === "behaviorAnswers" || modal?.kind === "review" || modal?.kind === "savedIdeas" || modal?.kind === "result");
}

function MarkdownReview({ title, markdown, done }: { title: string; markdown: string; done: () => void }) {
    const [copyStatus, setCopyStatus] = useState("");
    return (
        <section className="space-y-4">
            <h2 className="font-medium">{title}</h2>
            <pre className="quiet-box rounded-xl p-4 whitespace-pre-wrap break-words font-mono text-xs">{markdown}</pre>
            <div className="flex flex-wrap items-center justify-end gap-2 text-xs font-mono">
                {copyStatus && <span role="status">{copyStatus}</span>}
                <button type="button" className="rounded-full quiet-box px-4 py-2" onClick={async () => {
                    try {
                        await navigator.clipboard.writeText(markdown);
                        setCopyStatus("Copied");
                    } catch {
                        setCopyStatus("Copy failed. You can select the text.");
                    }
                }}>Copy Markdown</button>
                <button type="button" className="rounded-full selected-fill px-4 py-2" onClick={done}>Done</button>
            </div>
        </section>
    );
}

// ── 01 · INTENT ──────────────────────────────────────────────────────────────

function IdeaCard({ modal, act, workflowSteps, selectedFlow }: { selectedFlow?: FlowOption | undefined; modal: Extract<ModalView, { kind: "idea" }>; act: Act; workflowSteps: WorkflowStepView[] }) {
    const [prompt, setPrompt] = useState(modal.prompt);
    const [dismissedFollowUp, setDismissedFollowUp] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => input.current?.focus(), []);
    useEffect(() => {
        if (modal.saved) setPrompt("");
    }, [modal.saved, modal.savedCount]);
    const start = () => prompt.trim() && act({ type: "start", prompt });
    return (
        <div className="space-y-5">
            <div className="flex items-center justify-between text-xs font-mono text-[var(--muted-foreground)]">
                <span>01 · INTENT</span>
                <button type="button" className="hover:text-[var(--foreground)]" onClick={() => act({ type: "savedIdeas.open", draft: prompt })}>
                    Saved ({modal.savedCount ?? 0})
                </button>
            </div>
            <input
                ref={input}
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && start()}
                placeholder="What would you like to do?"
                className="w-full bg-transparent text-base sm:text-lg font-normal pb-3 hairline-b focus:outline-none placeholder:text-[var(--muted-foreground)]"
            />
            {(prompt || modal.completedReview || (modal.followUpIdea && !dismissedFollowUp)) && (
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2 text-xs font-mono">
                    {prompt && <button type="button" onClick={() => { setPrompt(""); input.current?.focus(); }} className="underline">Clear idea</button>}
                    {modal.completedReview && (
                        <button type="button" onClick={() => act({ type: "openCompletedReview" })} className="underline">{modal.reviewHasProposal ? "Previous review · suggestion available" : "Previous review"}</button>
                    )}
                    {modal.followUpIdea && !dismissedFollowUp && !prompt && (
                        <details className="min-w-0 open:w-full">
                            <summary className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)]">Suggested follow-up</summary>
                            <div className="mt-2 space-y-2 rounded-xl quiet-box p-3">
                                <p className="whitespace-pre-wrap break-words font-sans">{modal.followUpIdea}</p>
                                <div className="flex gap-3">
                                    <button type="button" className="underline" onClick={() => { setPrompt(modal.followUpIdea ?? ""); setDismissedFollowUp(true); input.current?.focus(); }}>Use idea</button>
                                    <button type="button" className="text-[var(--muted-foreground)]" onClick={() => setDismissedFollowUp(true)}>Dismiss</button>
                                </div>
                            </div>
                        </details>
                    )}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
                {!selectedFlow?.id.startsWith("custom:") && <button
                    type="button"
                    onClick={() => act({ type: "chooseProject" })}
                    className="text-xs font-mono text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition"
                >
                    {modal.project ? `project · ${modal.project}` : "choose project…"}
                </button>}
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2 text-xs font-mono">
                    <button type="button" disabled={!prompt.trim()} onClick={() => act({ type: "savedIdeas.save", prompt })} className="rounded-full quiet-box px-4 py-2 disabled:opacity-40">
                        Save for later
                    </button>
                    <button type="button" disabled={!prompt.trim()} onClick={start} className="px-5 py-2 rounded-full selected-fill font-medium hover:opacity-90 transition disabled:opacity-40">
                        Start ↵
                    </button>
                </div>
            </div>
            {(!selectedFlow || selectedFlow.stages.some(({ kind }) => kind === "builtin")) && workflowSteps.length > 0 && <ul className="space-y-1 text-xs font-mono text-[var(--muted-foreground)]" aria-label="Workflow steps for this run">
                {workflowSteps.map((step) => <li key={step.id}>{step.label}{step.oneTime ? " · next run only" : ""}</li>)}
            </ul>}
            {modal.saveError && <p role="alert" className="text-xs">{modal.saveError}</p>}
            {modal.saved && !prompt && <p role="status" className="text-xs text-[var(--muted-foreground)]">Saved for later.</p>}
        </div>
    );
}

// ── Design Arena ─────────────────────────────────────────────────────────────

function DesignCard({ modal, act }: { modal: Extract<ModalView, { kind: "design" }>; act: Act }) {
    const [dismissed, setDismissed] = useState<string[]>([]);
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [lastEditedId, setLastEditedId] = useState<string>();
    const [steer, setSteer] = useState<{ mode: "more"; protoId: string } | { mode: "none" }>();
    const [steerNote, setSteerNote] = useState("");
    const hoveredId = useRef<string | null>(null);
    // A loved card stays visible until the server confirms the unlove.
    const hiddenIds = dismissed.filter((id) => modal.prototypes.some((p) => p.id === id && !p.loved));
    const visible = modal.prototypes.filter((p) => !hiddenIds.includes(p.id));
    const errorId = visible.find(({ id }) => id === lastEditedId)?.id ?? visible[0]?.id;
    const round = modal.round ?? 1;
    const models = [...new Set(modal.designModels?.length ? modal.designModels : modal.prototypes.map((p) => p.modelKey))];
    const modelCount = modal.designModels?.length ? models.length : modal.modelCount || models.length;
    const targetModels = models.join(" · ") || "the arena models";
    const staged = steer?.mode === "more" ? visible.find((p) => p.id === steer.protoId) : undefined;
    const busy = modal.busy;
    const mode = busy ? "busy" : staged ? "more" : steer?.mode === "none" ? "none" : "idle";
    const thumbnail = busy ? undefined : staged;
    const thumbnailHtml = thumbnail?.html;
    const thumbnailDoc = useMemo(() => thumbnailHtml === undefined ? undefined : questionPreviewDocument(thumbnailHtml), [thumbnailHtml]);
    const steerPlaceholder = staged ? "Keep or change? (optional)" : "What missed? (optional)";
    const picked = modal.prototypes.find((p) => p.id === modal.pickedProtoId);
    const footerStatus = picked
        ? `Building from ${picked.name}.`
        : mode === "more" && staged
            ? designSteerStatus({ mode: "more", protoName: staged.name }, round, modelCount)
            : mode === "none"
                ? designSteerStatus({ mode: "none" }, round, modelCount)
                : designIdleStatus;
    const dockTitle = busy
        ? `Asking ${targetModels} for ${modelCount} ${busy.mode === "more" ? `prototypes like "${busy.protoName ?? staged?.name ?? "the staged prototype"}"` : "fresh prototypes"}…`
        : staged
            ? `Remix "${staged.name}" across all ${modelCount} models`
            : mode === "none"
                ? "None of these — discard batch and try again"
                : `Want another round across all ${modelCount} models?`;
    const dockSubtitle = busy
        ? busy.note.trim() ? `Steer: "${busy.note}"` : "Sending without optional note…"
        : mode === "idle"
            ? `Click "More like this" on any card above, or reject all ${modal.prototypes.length} below.`
            : `Target: ${targetModels} → ${modelCount} new prototypes (note is optional)`;

    function stage(next?: typeof steer) {
        setSteer(next);
        setSteerNote("");
    }

    function submitSteer() {
        if (mode !== "more" && mode !== "none") return;
        const note = steerNote.trim();
        void act({
            type: "iterateDesign", mode,
            ...(staged ? { protoId: staged.id } : {}),
            ...(note ? { note } : {}),
            ...(hiddenIds.length ? { rejected: hiddenIds } : {}),
        });
    }

    function saveLove(prototype: Prototype, loved: boolean) {
        const { id, loveNote } = prototype;
        const draft = drafts[id];
        setLastEditedId(id);
        void act({ type: "lovePrototype", id, loved, ...(draft !== undefined && draft !== (loveNote ?? "") ? { note: draft } : {}) });
    }

    function toggleLove(prototype: Prototype) {
        setDismissed((ids) => ids.filter((id) => id !== prototype.id));
        saveLove(prototype, !prototype.loved);
    }

    useEffect(() => {
        function isTextField(element: EventTarget | null): boolean {
            return element instanceof Element &&
                (!!element.closest("input, textarea") || (element instanceof HTMLElement && element.isContentEditable));
        }

        function onKeyDown(event: KeyboardEvent) {
            const targetIsTextField = isTextField(event.target) || isTextField(document.activeElement);
            if (busy || event.defaultPrevented || event.repeat || event.isComposing ||
                !shouldToggleLove({
                    key: event.key, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, targetIsTextField,
                }, hoveredId.current, hiddenIds)) return;
            const prototype = visible.find(({ id }) => id === hoveredId.current);
            if (!prototype) return;
            event.preventDefault();
            toggleLove(prototype);
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    });

    return (
        <section className="design-arena" aria-label="Design Arena">
            <header className="design-arena-bar hairline-b">
                <h2 className="font-semibold text-[var(--foreground)]">DESIGN ARENA · ROUND {round}</h2>
                <div className="flex flex-wrap gap-x-2">
                    <span>{visible.length} of {modal.prototypes.length} prototypes</span>
                    <span aria-hidden="true">·</span>
                    <span>L loves hovered</span>
                </div>
            </header>
            <div className="design-arena-body">
                {(modal.revisionFeedback || !!modal.failedModels?.length) && <div className="flex flex-wrap items-baseline gap-2">
                    {modal.revisionFeedback ? (
                        <span className="text-xs font-mono px-2.5 py-1 rounded-full quiet-box text-[var(--foreground)]">revision: "{modal.revisionFeedback}"</span>
                    ) : null}
                    {modal.failedModels?.length ? (
                        <span role="status" className="text-xs font-mono text-[var(--muted-foreground)]">
                            {modal.failedModels.join(", ")} failed; showing the other models' prototypes
                        </span>
                    ) : null}
                </div>}
                <div className="design-arena-grid">
                    {visible.map((p) => (
                        <article key={p.id} data-loved={!!p.loved} data-staged={staged?.id === p.id} data-picked={picked?.id === p.id}
                            onMouseEnter={() => { hoveredId.current = p.id; }}
                            onMouseLeave={() => { if (hoveredId.current === p.id) hoveredId.current = null; }}
                            className="design-prototype min-w-0 rounded-xl p-4 quiet-box flex flex-col gap-3.5">
                            <div className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="truncate font-medium" title={p.name}>{p.name}</span>
                                    <span className="shrink-0 font-mono text-[var(--muted-foreground)]">{p.modelKey}</span>
                                </div>
                                <p className="truncate text-xs text-[var(--muted-foreground)]" title={p.pitch}>{p.pitch}</p>
                                <div className="rounded-lg subtle-fill p-3 min-h-[116px] flex flex-col justify-center">
                                    <Mockup html={p.html} title={p.name} className="h-[clamp(12rem,28vh,18rem)]" />
                                </div>
                            </div>
                            {p.loved && <input
                                type="text"
                                disabled={!!busy}
                                aria-label={`What do you love about ${p.name}?`}
                                placeholder="What do you love? (optional)"
                                value={drafts[p.id] ?? p.loveNote ?? ""}
                                onChange={(event) => {
                                    const note = event.currentTarget.value;
                                    setDrafts((current) => ({ ...current, [p.id]: note }));
                                }}
                                onBlur={(event) => {
                                    if (event.currentTarget.value !== (p.loveNote ?? "")) saveLove(p, true);
                                }}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
                                }}
                                className="design-love-note w-full py-1.5 text-xs"
                            />}
                            <div className="mt-auto flex flex-wrap gap-1.5">
                                <button type="button" disabled={!!busy || p.id === modal.pickedProtoId}
                                    onClick={() => {
                                        hoveredId.current = null;
                                        if (staged?.id === p.id) stage();
                                        setDismissed((ids) => ids.includes(p.id) ? ids : [...ids, p.id]);
                                        if (p.loved) saveLove(p, false);
                                    }}
                                    className="design-arena-button quiet-box">
                                    No
                                </button>
                                <button type="button" disabled={!!busy} aria-pressed={!!p.loved} onClick={() => toggleLove(p)}
                                    className="design-arena-button design-love-button quiet-box">
                                    {p.loved ? "♥ Loved" : "♡ Love"}
                                </button>
                                <button type="button" disabled={!!busy} aria-pressed={staged?.id === p.id}
                                    onClick={() => stage(staged?.id === p.id ? undefined : { mode: "more", protoId: p.id })}
                                    className="design-arena-button design-more-button quiet-box">
                                    More like this
                                </button>
                                <button
                                    type="button"
                                    disabled={!!busy || !!modal.pickedProtoId}
                                    onClick={() => act({ type: "pickPrototype", id: p.id, ...(hiddenIds.length ? { rejected: hiddenIds } : {}) })}
                                    className={`design-arena-button quiet-box flex-1 ${picked?.id === p.id ? "selected-fill" : "enabled:hover:bg-[var(--foreground)] enabled:hover:text-[var(--background)]"}`}
                                >
                                    {picked?.id === p.id ? `Selected ${p.tag}` : `Select ${p.tag} →`}
                                </button>
                            </div>
                            {modal.loveError && p.id === errorId && <p role="alert" className="text-xs">{modal.loveError}</p>}
                        </article>
                    ))}
                </div>
                {modal.loveError && !errorId && <p role="alert" className="text-xs">{modal.loveError}</p>}
                <div className="design-steer-dock quiet-box" data-mode={mode}>
                    <div className="design-steer-summary">
                        {thumbnail && <div className="design-steer-thumb" aria-hidden="true">
                            <iframe title={`${thumbnail.name} thumbnail`} sandbox="" srcDoc={thumbnailDoc} tabIndex={-1} />
                        </div>}
                        <div className="min-w-0">
                            <p className="text-xs font-semibold">{dockTitle}</p>
                            <p className="text-[11px] font-mono text-[var(--muted-foreground)]">{dockSubtitle}</p>
                        </div>
                    </div>
                    {busy ? <span role="status" className="design-steer-generating">Generating…</span> : mode === "idle" ? (
                        <button type="button" className="design-arena-button quiet-box" onClick={() => stage({ mode: "none" })}>
                            None of these, try again
                        </button>
                    ) : (
                        <form className="design-steer-controls" onSubmit={(event) => { event.preventDefault(); submitSteer(); }}>
                            <input key={staged?.id ?? mode} autoFocus type="text" className="design-steer-input"
                                aria-label={steerPlaceholder} placeholder={steerPlaceholder}
                                value={steerNote} onChange={(event) => setSteerNote(event.currentTarget.value)}
                                onKeyDown={(event) => {
                                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                                    event.preventDefault();
                                    submitSteer();
                                }} />
                            <button type="button" className="design-arena-button quiet-box" onClick={() => stage()}>Cancel</button>
                            <button type="submit" className="design-arena-button quiet-box selected-fill">
                                {staged ? `Send to ${modelCount} models →` : `Try again (${modelCount} models) →`}
                            </button>
                        </form>
                    )}
                    {modal.steerError && <p role="alert" className="basis-full text-xs">{modal.steerError}</p>}
                </div>
            </div>
            <footer className="design-arena-bar hairline-t">
                <p role="status">{footerStatus}</p>
                {hiddenIds.length > 0 && <button type="button" disabled={!!busy} className="design-arena-button quiet-box" onClick={() => setDismissed([])}>Restore</button>}
            </footer>
        </section>
    );
}

// ── Behavior ─────────────────────────────────────────────────────────────────

function SpecCard({ modal, act }: { modal: Extract<ModalView, { kind: "spec" }>; act: Act }) {
    const [chosen, setChosen] = useState(modal.decision.options[0]?.id ?? "");
    const [askingFeedback, setAskingFeedback] = useState(false);
    return (
        <div className="space-y-5">
            <p className="text-xs font-mono text-[var(--muted-foreground)]">
                <strong className="text-[var(--foreground)]">{modal.specModel}</strong> generated behavior previews for{" "}
                <strong className="text-[var(--foreground)]">{modal.protoName}</strong> — {modal.decision.question.replace(/[.:?]\s*$/, "")}:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                {modal.decision.options.map((o) => (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: mirrors v16's clickable cards
                    <div
                        key={o.id}
                        onClick={() => setChosen(o.id)}
                        className={`rounded-xl p-4 quiet-box cursor-pointer space-y-3 ${chosen === o.id ? "ring-1 ring-[var(--foreground)]" : "opacity-75 hover:opacity-100"}`}
                    >
                        <div className="flex justify-between">
                            <span className="font-medium">{o.label}</span>
                            <span className="font-mono">{chosen === o.id ? "●" : "○"}</span>
                        </div>
                        {/* biome-ignore lint/a11y/useKeyWithClickEvents: keeps clicks inside the preview from selecting the card */}
                        <div onClick={(e) => e.stopPropagation()} className="rounded-lg subtle-fill p-2.5 space-y-2 font-mono">
                            <Mockup html={o.html} title={o.label} className="h-[clamp(11rem,25vh,16rem)]" />
                            <div className="text-[var(--muted-foreground)]">{o.summary}</div>
                        </div>
                    </div>
                ))}
            </div>
            {askingFeedback ? (
                <LoopBackForm targets={LOOP_BACK_TARGETS.spec} act={act} cancel={() => setAskingFeedback(false)} />
            ) : (
                <div className="flex flex-wrap justify-between gap-3 text-xs font-mono">
                    <button type="button" onClick={() => setAskingFeedback(true)} className="px-4 py-2 rounded-full quiet-box">
                        Send back…
                    </button>
                    <button type="button" onClick={() => act({ type: "lockBehavior", optionId: chosen })} className="px-5 py-2 rounded-full selected-fill font-medium">
                        Lock &amp; Synthesize →
                    </button>
                </div>
            )}
        </div>
    );
}

// ── Review ───────────────────────────────────────────────────────────────────

function ReviewCard({ modal, act }: { modal: Extract<ModalView, { kind: "review" }>; act: Act }) {
    const [expanded, setExpanded] = useState<ExpandedPreview | null>(null);
    const [composerOpen, setComposerOpen] = useState(false);
    const card = useRef<HTMLDivElement>(null);

    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            if (event.key !== "Escape" || event.isComposing) return;
            const target = escapeTarget({ previewOpen: expanded !== null, composerOpen: composerOpen && !modal.passed });
            // A hidden or covered card leaves Esc to whatever is on top of it.
            if (!target || (target === "composer" && card.current?.closest("[inert], .scrim-hidden"))) return;
            event.preventDefault();
            event.stopPropagation();
            if (target === "preview") setExpanded(null);
            else setComposerOpen(false);
        }
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [expanded, composerOpen, modal.passed]);

    return (
        <div ref={card} className="space-y-4">
            <ReviewHeader modal={modal} />
            <Triptych modal={modal} act={act} expanded={expanded} setExpanded={setExpanded} />
            <VerificationDrawer modal={modal} />
            {modal.advisories?.map((advisory) => (
                <section key={advisory.stepId} className="space-y-1 rounded-xl quiet-box px-3 py-2 text-xs">
                    <h3 className="font-medium">{advisory.title}</h3>
                    <p className="whitespace-pre-line text-[var(--muted-foreground)]">{advisory.summary}</p>
                </section>
            ))}
            {modal.evolution && <EvolutionProposal proposal={modal.evolution} act={act} />}
            <ReviewControls modal={modal} act={act} composerOpen={composerOpen} setComposerOpen={setComposerOpen} />
        </div>
    );
}

function EvolutionProposal({ proposal, act }: {
    proposal: NonNullable<Extract<ModalView, { kind: "review" }>["evolution"]>;
    act: Act;
}) {
    const decide = (choice: "add" | "try-once" | "decline") => act({ type: "resolveEvolution", fingerprint: proposal.fingerprint, choice });
    return (
        <section className="space-y-2 rounded-xl quiet-box p-3 text-xs" aria-label="Suggested change">
            <h3 className="font-medium">{proposal.title}</h3>
            <p className="whitespace-pre-line text-[var(--muted-foreground)]">{proposal.summary}</p>
            {proposal.error && <p role="alert">{proposal.error}</p>}
            <div className="flex flex-wrap gap-2 font-mono">
                <button type="button" className="quiet-box rounded-full px-3 py-1" onClick={() => decide("add")}>Add</button>
                {proposal.canTryOnce && <button type="button" className="quiet-box rounded-full px-3 py-1" onClick={() => decide("try-once")}>Try once</button>}
                <button type="button" className="quiet-box rounded-full px-3 py-1" onClick={() => decide("decline")}>Decline</button>
            </div>
        </section>
    );
}

function ReviewControls({ modal, act, composerOpen, setComposerOpen }: {
    modal: Extract<ModalView, { kind: "review" }>;
    act: Act;
    composerOpen: boolean;
    setComposerOpen: (open: boolean) => void;
}) {
    const [picked, setPicked] = useState(0);

    if (modal.passed) {
        if (modal.reflection || modal.suggestions.length === 0) {
            return (
                <div className="flex items-center justify-between text-xs font-mono text-[var(--muted-foreground)] pt-1">
                    <span>passed ✓{modal.reflection ? (modal.reflection === "saved" ? " · preference saved" : " · no profile changes") : ""}</span>
                    <button type="button" onClick={() => act({ type: "reset" })} className="text-[var(--foreground)]">
                        new idea →
                    </button>
                </div>
            );
        }
        return (
            <div className="space-y-3 pt-3 hairline-t text-xs">
                <div className="flex items-center justify-between font-mono">
                    <span>Passed ✓ — optional reflection?</span>
                    <button type="button" onClick={() => act({ type: "reset" })} className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                        Back to intent
                    </button>
                </div>
                <div className="space-y-2">
                    {modal.suggestions.map((s, i) => (
                        <button key={s} type="button" onClick={() => setPicked(i)} className={`w-full p-3 rounded-xl text-left quiet-box ${picked === i ? "selected-fill font-medium" : ""}`}>
                            {s}
                        </button>
                    ))}
                </div>
                <div className="flex items-center justify-between pt-1 font-mono">
                    <button type="button" onClick={() => act({ type: "reflect", choice: null })} className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                        None
                    </button>
                    <button type="button" onClick={() => act({ type: "reflect", choice: picked })} className="px-4 py-1.5 rounded-full selected-fill font-medium">
                        Save
                    </button>
                </div>
            </div>
        );
    }

    return (
        <footer className="review-strip hairline-t pt-3">
            {composerOpen ? (
                <SendBackComposer act={act} cancel={() => setComposerOpen(false)} />
            ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
                    <button type="button" onClick={() => setComposerOpen(true)} className="px-4 py-2 rounded-full quiet-box text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                        Not quite right…
                    </button>
                    <button type="button" onClick={() => act({ type: "pass" })} className="px-5 py-2 rounded-full selected-fill font-medium">
                        Pass ✓
                    </button>
                </div>
            )}
        </footer>
    );
}

// ── Sending work back from other stages ─────────────────────────────────────

function LoopBackForm({ targets, options = [], suggested, act, cancel }: {
    targets: readonly LoopBackTarget[];
    options?: string[];
    /** The agent's pick: preselected, and "only these nodes" is on until you untick it. */
    suggested?: { target: LoopBackTarget; nodes: string[]; label: string };
    act: Act;
    cancel?: () => void;
}) {
    const [target, setTarget] = useState(suggested && targets.includes(suggested.target) ? suggested.target : targets[0]!);
    const [onlySuggested, setOnlySuggested] = useState(true);
    const [chips, setChips] = useState<string[]>([]);
    const [text, setText] = useState("");
    const narrowed = suggested !== undefined && target === suggested.target;
    return (
        <form
            className="rounded-xl p-4 quiet-box space-y-3 text-xs"
            onSubmit={(event) => {
                event.preventDefault();
                act({ type: "sendBack", target, ...(narrowed && onlySuggested ? { nodes: suggested.nodes } : {}), chips: target === "design" ? chips : [], text });
            }}
        >
            <label className="flex flex-wrap items-center gap-2 font-mono">
                Return to
                <select value={target} onChange={(event) => setTarget(event.target.value as LoopBackTarget)} className="px-3 py-1.5 rounded-lg quiet-box">
                    {targets.map((stage) => <option key={stage} value={stage}>{LOOP_BACK_LABELS[stage]}</option>)}
                </select>
            </label>
            {narrowed && (
                <label className="flex items-center gap-2 font-mono">
                    <input type="checkbox" checked={onlySuggested} onChange={(event) => setOnlySuggested(event.target.checked)} />
                    Only {suggested.label} (suggested)
                </label>
            )}
            {target === "design" && options.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {options.map((chip) => (
                        <button
                            key={chip}
                            type="button"
                            aria-pressed={chips.includes(chip)}
                            onClick={() => setChips(chips.includes(chip) ? chips.filter((item) => item !== chip) : [...chips, chip])}
                            className={`px-2.5 py-1 rounded-full quiet-box ${chips.includes(chip) ? "selected-fill font-medium" : "text-[var(--muted-foreground)]"}`}
                        >
                            {chip}
                        </button>
                    ))}
                </div>
            )}
            <input
                type="text"
                aria-label="Revision feedback"
                autoComplete="off"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="What should this stage revisit?"
                className="w-full bg-transparent py-2 px-3 rounded-lg quiet-box focus:outline-none placeholder:text-[var(--muted-foreground)]"
            />
            <div className="flex items-center justify-end gap-3 font-mono">
                {cancel && <button type="button" onClick={cancel} className="text-[var(--muted-foreground)]">Cancel</button>}
                <button type="submit" className="px-4 py-2 rounded-full selected-fill font-medium">
                    Send to {LOOP_BACK_LABELS[target]} ↺
                </button>
            </div>
        </form>
    );
}

// ── Decisions any stage can raise (same card language) ──────────────────────

function PermissionCard({ prompt, act }: { prompt: PermissionPrompt; act: Act }) {
    return (
        <div className="space-y-5">
            <div className="flex items-center justify-between text-xs font-mono text-[var(--muted-foreground)]">
                <span>{prompt.agent} · asks permission</span>
                <span>outside the policy</span>
            </div>
            <p className="text-sm font-mono break-words">{prompt.title}</p>
            {prompt.detail ? <p className="text-xs text-[var(--muted-foreground)] whitespace-pre-line">{prompt.detail}</p> : null}
            <div className="flex items-center justify-between text-xs font-mono">
                <button type="button" onClick={() => act({ type: "permission", id: prompt.id, allow: false })} className="px-4 py-2 rounded-full quiet-box text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                    Deny
                </button>
                <button type="button" onClick={() => act({ type: "permission", id: prompt.id, allow: true })} className="px-5 py-2 rounded-full selected-fill font-medium">
                    Allow ✓
                </button>
            </div>
        </div>
    );
}

function SpecGapCard({ prompt, act }: { prompt: SpecGapPrompt; act: Act }) {
    const [answer, setAnswer] = useState("");
    const send = () => answer.trim() && act({ type: "specGap", id: prompt.id, answer });
    return (
        <div className="space-y-5">
            <div className="flex items-center justify-between text-xs font-mono text-[var(--muted-foreground)]">
                <span>{prompt.source ?? "Verify"} · needs your input</span>
            </div>
            {prompt.context?.map((input, index) => <details key={index} open className="rounded-lg quiet-box p-3 text-sm">
                <summary className="cursor-pointer font-medium">{input.label}</summary>
                <pre className="mt-2 whitespace-pre-wrap wrap-anywhere font-mono text-xs">{input.text}</pre>
            </details>)}
            <p className="text-sm whitespace-pre-line">{prompt.question}</p>
            {prompt.card?.html && <Mockup html={prompt.card.html} title="Question preview" className="h-56" staticPreview />}
            {prompt.card?.choices && <fieldset className="space-y-2">
                <legend className="text-xs font-medium">Suggested answers</legend>
                {[...new Set(prompt.card.choices)].map((choice) => (
                    <label key={choice} className="quiet-box flex cursor-pointer items-start gap-2 rounded-lg p-3 text-sm">
                        <input name={`question-${prompt.id}`} type="radio" checked={answer === choice} onChange={() => setAnswer(choice)} className="mt-1" />
                        <span>{choice}</span>
                    </label>
                ))}
            </fieldset>}
            {prompt.context || prompt.card ? <textarea aria-label="Your answer" value={answer} maxLength={20_000} onChange={(e) => setAnswer(e.target.value)}
                rows={4} className="quiet-box w-full rounded-lg p-3 text-sm" placeholder="Your answer..." />
                : <input aria-label="Your answer" type="text" autoComplete="off" value={answer}
                    onChange={(e) => setAnswer(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send()}
                    placeholder="Your answer..." className="w-full bg-transparent text-base font-normal pb-3 hairline-b focus:outline-none placeholder:text-[var(--muted-foreground)]"
                />}
            {prompt.error && <p role="alert" className="text-xs">{prompt.error}</p>}
            <div className="flex justify-end">
                <button type="button" onClick={send} className="px-5 py-2 rounded-full selected-fill text-xs font-mono font-medium">
                    Send ↵
                </button>
            </div>
        </div>
    );
}

function ErrorCard({ modal, act }: { modal: Extract<ModalView, { kind: "error" }>; act: Act }) {
    return (
        <div className="space-y-5">
            <div className="text-xs font-mono text-[var(--muted-foreground)]">stopped</div>
            <p className="text-sm whitespace-pre-line break-words">{modal.message}</p>
            <div className="flex items-center justify-between text-xs font-mono">
                <button type="button" onClick={() => act({ type: "reset" })} className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                    ↺ new idea
                </button>
                {modal.canRetry ? (
                    <button type="button" onClick={() => act({ type: "retry" })} className="px-5 py-2 rounded-full selected-fill font-medium">
                        Retry →
                    </button>
                ) : null}
            </div>
        </div>
    );
}

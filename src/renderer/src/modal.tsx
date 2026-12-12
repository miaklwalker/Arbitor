import type { FlowOption } from "#shared/flows.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LOOP_BACK_LABELS, LOOP_BACK_TARGETS, type Action, type DesignRound, type LoopBackTarget, type ModalView, type OnboardingView, type PermissionPrompt, type Prototype, type SpecGapPrompt, type WorkflowStepView } from "#shared/contract.ts";
import { questionPreviewDocument } from "./question-preview.ts";
import { type ExpandedPreview, ReviewHeader, SendBackComposer, Triptych, VerificationDrawer } from "./final-review.tsx";
import { escapeTarget } from "./final-review-state.ts";
import { SavedIdeasCard } from "./saved-ideas.tsx";
import { OnboardingCard } from "./onboarding.tsx";
import { BehaviorAnswersCard } from "./behavior-answers-card.tsx";
import { appendParagraph, composerMetrics, filterShelf, isStartShortcut, type ShelfItem, type ShelfTab } from "./intent-composer.ts";
import { highlightMatches } from "./saved-ideas-filter.ts";
import { arenaDock, roundBatchLabel, roundHeading, shouldToggleLove, tileState } from "./prototype-love.ts";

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
    /** Names the flow of each saved idea on the intent shelf. */
    flows?: FlowOption[];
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
            return <IdeaCard modal={modal} act={act} selectedFlow={props.selectedFlow} flows={props.flows ?? []} workflowSteps={props.workflowSteps ?? []} />;
        case "result":
            return <MarkdownReview title={modal.title} markdown={modal.markdown} done={() => act({ type: "flow.finish" })} />;
        case "savedIdeas":
            return <SavedIdeasCard modal={modal} act={act} />;
        case "design":
            return <DesignCard modal={modal} act={act} />;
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

const PILL = "rounded-full quiet-box px-3 py-1.5 disabled:opacity-40";
const LINK = "underline underline-offset-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]";

function IdeaCard({ modal, act, workflowSteps, selectedFlow, flows }: { selectedFlow?: FlowOption | undefined; flows: FlowOption[]; modal: Extract<ModalView, { kind: "idea" }>; act: Act; workflowSteps: WorkflowStepView[] }) {
    const [prompt, setPrompt] = useState(modal.prompt);
    /** The text before the last clear, replace, append or save; Undo swaps it back. */
    const [snapshot, setSnapshot] = useState<string | null>(null);
    const [tab, setTab] = useState<ShelfTab>("suggestions");
    const [query, setQuery] = useState("");
    const [dismissed, setDismissed] = useState<string[]>([]);
    const [banner, setBanner] = useState("");
    const [justSavedId, setJustSavedId] = useState<string>();
    const composer = useRef<HTMLTextAreaElement>(null);
    const search = useRef<HTMLInputElement>(null);

    const resize = () => {
        const box = composer.current;
        if (!box) return;
        box.style.height = "auto";
        box.style.height = `${Math.min(Math.max(box.scrollHeight, 112), 360)}px`;
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: measure again whenever the text changes
    useLayoutEffect(resize, [prompt]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: rewrapping on a window resize changes the height
    useEffect(() => {
        window.addEventListener("resize", resize);
        return () => window.removeEventListener("resize", resize);
    }, []);
    useEffect(() => {
        composer.current?.focus();
        composer.current?.setSelectionRange(composer.current.value.length, composer.current.value.length);
    }, []);
    // The undo snapshot was taken when Save was clicked, so this clear leaves it alone.
    // biome-ignore lint/correctness/useExhaustiveDependencies: react to each successful save, not to list updates
    useEffect(() => {
        if (!modal.saved) return;
        setPrompt("");
        setTab("saved");
        setJustSavedId(modal.savedIdeas?.[0]?.id);
        setBanner("Saved paragraph to your ideas list.");
    }, [modal.saved, modal.savedCount]);

    const empty = !prompt.trim();
    const start = () => !empty && act({ type: "start", prompt });
    const change = (next: string) => {
        setSnapshot(prompt);
        setPrompt(next);
        composer.current?.focus();
    };
    const undo = () => {
        if (snapshot === null) return;
        setSnapshot(prompt);
        setPrompt(snapshot);
        composer.current?.focus();
    };
    const save = () => {
        setSnapshot(prompt);
        setBanner("");
        composer.current?.focus();
        act({ type: "savedIdeas.save", prompt });
    };

    const savedMeta = (idea: NonNullable<typeof modal.savedIdeas>[number]) => {
        const project = idea.id === justSavedId ? modal.project : idea.projectId === null ? "No project assigned" : null;
        const flow = idea.id === justSavedId ? "Saved just now" : flows.find(({ id }) => id === (idea.flowId ?? "feature-ui"))?.label ?? idea.flowId ?? "Feature UI";
        return [project, flow].filter(Boolean).join(" · ");
    };
    const items: ShelfItem[] = [
        ...(modal.followUpIdea ? [{ id: "follow-up", kind: "suggestion", badge: "Suggested follow-up", meta: "From last run", text: modal.followUpIdea } as const] : []),
        ...(modal.reviewProposal ? [{ id: "review-proposal", kind: "suggestion", badge: "Review proposal", meta: "Previous review", text: modal.reviewProposal } as const] : []),
        ...(modal.savedIdeas ?? []).map((idea): ShelfItem => ({ id: `saved:${idea.id}`, kind: "saved", badge: "Saved idea", meta: savedMeta(idea), text: idea.prompt })),
    ].filter(({ id }) => !dismissed.includes(id));
    const visible = filterShelf(items, tab, query);
    const tabs: { id: ShelfTab; label: string }[] = [
        { id: "suggestions", label: `Suggestions (${filterShelf(items, "suggestions", "").length})` },
        { id: "saved", label: `Saved ideas (${filterShelf(items, "saved", "").length})` },
        { id: "all", label: "All" },
    ];
    const reviewLink = modal.completedReview && (
        <button type="button" onClick={() => act({ type: "openCompletedReview" })} className={LINK}>
            {modal.reviewHasProposal ? "Previous review · suggestion available" : "Previous review"}
        </button>
    );
    const reviewOnCard = visible.some(({ id }) => id === "review-proposal");
    const showSteps = (!selectedFlow || selectedFlow.stages.some(({ kind }) => kind === "builtin")) && workflowSteps.length > 0;

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-mono text-[var(--muted-foreground)]">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="tracking-wider text-[var(--foreground)]">01 · INTENT</span>
                    <span aria-hidden="true">·</span>
                    <span>{composerMetrics(prompt)}</span>
                </div>
                <button type="button" className={PILL} onClick={() => { setTab("saved"); search.current?.focus(); }}>
                    Saved ({modal.savedCount ?? 0})
                </button>
            </div>

            <div className="intent-composer quiet-box rounded-2xl px-4 pt-4 pb-3">
                <textarea
                    ref={composer}
                    rows={4}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="Intent"
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    onKeyDown={(event) => {
                        if (!isStartShortcut(event)) return;
                        event.preventDefault();
                        start();
                    }}
                    placeholder="What would you like to do?"
                    className="block w-full min-h-[112px] max-h-[360px] resize-none overflow-y-auto bg-transparent text-base leading-relaxed focus:outline-none placeholder:text-[var(--muted-foreground)]"
                />
                <div className="mt-3 pt-2.5 hairline-t flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[var(--muted-foreground)]">
                    <span>Enter adds newline · ⌘Enter starts run</span>
                    <div className="ml-auto flex items-center gap-3">
                        {snapshot !== null && <button type="button" className={LINK} onClick={undo}>Undo change</button>}
                        {prompt && <button type="button" className={LINK} onClick={() => change("")}>Clear idea</button>}
                    </div>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                {!selectedFlow?.id.startsWith("custom:") && <button type="button" onClick={() => act({ type: "chooseProject" })} className={PILL}>
                    {modal.project ? `project · ${modal.project}` : "choose project…"}
                </button>}
                {selectedFlow && <span className="text-[var(--muted-foreground)]">flow · {selectedFlow.label}</span>}
                {!reviewOnCard && reviewLink}
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                    <button type="button" disabled={empty} onClick={save} className="rounded-full quiet-box px-4 py-2 disabled:opacity-40">
                        Save for later
                    </button>
                    <button type="button" disabled={empty} onClick={start} className="px-5 py-2 rounded-full selected-fill font-medium hover:opacity-90 transition disabled:opacity-40">
                        Start ↵
                    </button>
                </div>
            </div>

            {modal.saveError && <p role="alert" className="text-xs">{modal.saveError}</p>}
            {banner && <div className="subtle-fill quiet-box rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs font-mono">
                <span role="status">{banner}</span>
                <button type="button" className={LINK} onClick={() => setBanner("")}>Dismiss</button>
            </div>}

            <section aria-label="Suggestions and saved ideas" className="hairline-t pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                    <div className="flex flex-wrap gap-1.5">
                        {tabs.map(({ id, label }) => (
                            <button key={id} type="button" aria-pressed={tab === id} className={`${PILL} ${tab === id ? "selected-fill font-medium" : ""}`} onClick={() => setTab(id)}>{label}</button>
                        ))}
                    </div>
                    <input
                        ref={search}
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Filter suggestions & ideas…"
                        aria-label="Filter suggestions and saved ideas"
                        className="quiet-box rounded-full px-3 py-1.5 min-w-48 focus:outline-none focus-visible:border-[var(--foreground)] placeholder:text-[var(--muted-foreground)]"
                    />
                </div>
                {visible.length === 0 && <p className="quiet-box rounded-xl p-3.5 text-sm text-[var(--muted-foreground)]">No matching suggestions or saved ideas.</p>}
                <ul className="space-y-2.5">
                    {visible.map((item) => (
                        <li key={item.id} className="intent-card quiet-box rounded-xl p-3.5 space-y-2" data-kind={item.kind}>
                            <div className="flex items-center justify-between gap-2 text-xs font-mono text-[var(--muted-foreground)]">
                                <span className="rounded-full quiet-box px-2 py-0.5 uppercase tracking-wide text-[var(--foreground)]">{item.badge}</span>
                                <span className="min-w-0 text-right break-words">{item.meta}</span>
                            </div>
                            <p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                                {highlightMatches(item.text, query).map((segment, index) => segment.match
                                    // biome-ignore lint/suspicious/noArrayIndexKey: segments have no identity beyond their position
                                    ? <mark key={index}>{segment.text}</mark>
                                    : segment.text)}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                                <button type="button" className={PILL} onClick={() => { change(item.text); setBanner(`Loaded "${item.badge}" into composer.`); }}>Replace editor</button>
                                <button type="button" className={PILL} onClick={() => { change(appendParagraph(prompt, item.text)); setBanner(`Appended "${item.badge}" as a new paragraph.`); }}>+ Append paragraph</button>
                                {item.id === "review-proposal" && reviewLink}
                                {item.kind === "suggestion" && <button type="button" className={`ml-auto ${LINK}`} onClick={() => setDismissed((ids) => [...ids, item.id])}>Dismiss</button>}
                            </div>
                        </li>
                    ))}
                </ul>
            </section>

            {showSteps && <p className="text-xs font-mono text-[var(--muted-foreground)]" aria-label="Workflow steps for this run">
                Pipeline: {workflowSteps.map((step) => step.oneTime ? `${step.label} (next run only)` : step.label).join(" → ")}
            </p>}
        </div>
    );
}

// ── Design Arena ─────────────────────────────────────────────────────────────

function DesignCard({ modal, act }: { modal: Extract<ModalView, { kind: "design" }>; act: Act }) {
    const rounds = useMemo<DesignRound[]>(() => {
        if (modal.rounds?.length) {
            return [...modal.rounds].sort((a, b) => a.round - b.round);
        }
        return [{
            round: 1,
            reason: "Initial batch",
            prototypes: modal.prototypes,
            ...(modal.failedModels?.length ? { failedModels: modal.failedModels } : {}),
        }];
    }, [modal.rounds, modal.prototypes, modal.failedModels]);
    const liveRound = modal.liveRound ?? rounds[rounds.length - 1]!.round;

    const [viewedRound, setViewedRound] = useState<number>(() => liveRound);
    const [drawerOpen, setDrawerOpen] = useState(true);
    const [pinned, setPinned] = useState<{ protoId: string; round: number } | null>(null);
    const [staged, setStaged] = useState<{ protoId: string; round: number }>();
    const [steerNote, setSteerNote] = useState("");
    const [dismissed, setDismissed] = useState<string[]>([]);
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [lastEditedId, setLastEditedId] = useState<string>();
    const hoveredId = useRef<string | null>(null);
    const pendingJumpFromRound = useRef<number | null>(null);

    useEffect(() => {
        if (pendingJumpFromRound.current !== null && liveRound > pendingJumpFromRound.current) {
            pendingJumpFromRound.current = null;
            setViewedRound(liveRound);
            setStaged(undefined);
            setSteerNote("");
        }
    }, [liveRound]);

    useEffect(() => {
        if (modal.steerError && !modal.busy) {
            pendingJumpFromRound.current = null;
        }
    }, [modal.steerError, modal.busy]);

    useEffect(() => {
        if (!rounds.some((r) => r.round === viewedRound)) {
            setViewedRound(liveRound);
        }
    }, [rounds, viewedRound, liveRound]);

    const activeRound = rounds.find((r) => r.round === viewedRound)
        ?? rounds.find((r) => r.round === liveRound)
        ?? rounds[rounds.length - 1]!;
    const isLiveRound = activeRound.round === liveRound;
    const allPrototypes = rounds.flatMap((r) => r.prototypes);
    const models = [...new Set(modal.designModels?.length ? modal.designModels : allPrototypes.map((p) => p.modelKey))];
    const modelCount = modal.designModels?.length ? models.length : (modal.modelCount || models.length);

    // A loved card stays visible until the server confirms the unlove.
    const hiddenIds = dismissed.filter((id) => allPrototypes.some((p) => p.id === id && !p.loved));
    const visible = activeRound.prototypes.filter((p) => !hiddenIds.includes(p.id));
    const pinnedProto = pinned
        ? rounds.find((r) => r.round === pinned.round)?.prototypes.find((p) => p.id === pinned.protoId)
        : undefined;
    const showPinnedCard = Boolean(pinnedProto && pinned && pinned.round !== activeRound.round);
    const stagedProto = staged && staged.round === activeRound.round
        ? visible.find((p) => p.id === staged.protoId)
        : undefined;
    const picked = allPrototypes.find((p) => p.id === modal.pickedProtoId);
    const busy = modal.busy;
    const anyPending = Boolean(busy || rounds.some((r) => r.pending));
    const displayedCards = [...(showPinnedCard && pinnedProto ? [pinnedProto] : []), ...visible];
    const errorId = displayedCards.find(({ id }) => id === lastEditedId)?.id ?? displayedCards[0]?.id;
    const roundsNewestFirst = [...rounds].sort((a, b) => b.round - a.round);
    const dockCopy = arenaDock({
        viewedRound: activeRound.round,
        liveRound,
        modelCount,
        ...(stagedProto ? { staged: { name: stagedProto.name, round: activeRound.round } } : {}),
    });
    const dockMode = stagedProto ? "more" : "idle";
    const steerPlaceholder = "Keep or change? (optional)";
    const pendingSlots = activeRound.pending
        ? Math.max(
              modelCount - activeRound.prototypes.length,
              activeRound.prototypes.length === 0 ? Math.max(modelCount, 1) : 0,
          )
        : 0;

    function selectRound(nextRound: number) {
        setViewedRound(nextRound);
        setStaged(undefined);
        setSteerNote("");
    }

    function stage(next?: typeof staged) {
        setStaged(next);
        setSteerNote("");
    }

    function submitMore() {
        if (anyPending || !stagedProto) return;
        const note = steerNote.trim();
        pendingJumpFromRound.current = liveRound;
        void act({
            type: "iterateDesign",
            mode: "more",
            protoId: stagedProto.id,
            ...(note ? { note } : {}),
            ...(hiddenIds.length ? { rejected: hiddenIds } : {}),
        });
    }

    function requestNone() {
        if (anyPending || !isLiveRound) return;
        pendingJumpFromRound.current = liveRound;
        void act({
            type: "iterateDesign",
            mode: "none",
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
            if (event.defaultPrevented || event.repeat || event.isComposing ||
                !shouldToggleLove({
                    key: event.key, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, targetIsTextField,
                }, hoveredId.current, hiddenIds)) return;
            const prototype = displayedCards.find(({ id }) => id === hoveredId.current);
            if (!prototype) return;
            event.preventDefault();
            toggleLove(prototype);
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    });

    function renderPrototypeCard(p: Prototype, roundNumber: number, isPinnedRef: boolean) {
        const isStaged = !isPinnedRef && stagedProto?.id === p.id;
        const isPicked = picked?.id === p.id;
        const isPinned = pinned?.protoId === p.id && pinned.round === roundNumber;
        const selectLabel = isPicked
            ? (p.tag ? `Selected ${p.tag}` : "Selected")
            : (p.tag ? `Select ${p.tag} →` : "Select →");

        return (
            <article
                key={isPinnedRef ? `pinned-${roundNumber}-${p.id}` : p.id}
                data-loved={!!p.loved}
                data-staged={isStaged}
                data-picked={isPicked}
                data-pinned={isPinnedRef || isPinned}
                onMouseEnter={() => { hoveredId.current = p.id; }}
                onMouseLeave={() => { if (hoveredId.current === p.id) hoveredId.current = null; }}
                className={`design-prototype min-w-0 rounded-xl p-4 quiet-box flex flex-col gap-3.5 ${isPinnedRef ? "pinned-ref" : ""}`}
            >
                <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-medium" title={p.name}>
                            {isPinnedRef ? `R${roundNumber} · ${p.name}` : p.name}
                        </span>
                        <span className="shrink-0 font-mono text-[var(--muted-foreground)]">{p.modelKey}</span>
                    </div>
                    <p className="truncate text-xs text-[var(--muted-foreground)]" title={p.pitch}>{p.pitch}</p>
                    <div className="rounded-lg subtle-fill p-3 min-h-[116px] flex flex-col justify-center">
                        <Mockup html={p.html} title={p.name} className="h-[clamp(12rem,28vh,18rem)]" />
                    </div>
                </div>
                {p.loved && (
                    <input
                        type="text"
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
                    />
                )}
                <div className="mt-auto flex flex-wrap gap-1.5">
                    {!isPinnedRef && (
                        <button
                            type="button"
                            aria-label={`No, hide ${p.name}`}
                            disabled={anyPending || p.id === modal.pickedProtoId}
                            onClick={() => {
                                hoveredId.current = null;
                                if (stagedProto?.id === p.id) stage();
                                if (pinned?.protoId === p.id && pinned.round === roundNumber) setPinned(null);
                                setDismissed((ids) => ids.includes(p.id) ? ids : [...ids, p.id]);
                                if (p.loved) saveLove(p, false);
                            }}
                            className="design-arena-button quiet-box"
                        >
                            No
                        </button>
                    )}
                    <button
                        type="button"
                        aria-pressed={!!p.loved}
                        onClick={() => toggleLove(p)}
                        className="design-arena-button design-love-button quiet-box"
                    >
                        {p.loved ? "♥ Loved" : "♡ Love"}
                    </button>
                    {isPinnedRef ? (
                        <button
                            type="button"
                            onClick={() => setPinned(null)}
                            className="design-arena-button quiet-box"
                        >
                            Unpin
                        </button>
                    ) : (
                        <>
                            <button
                                type="button"
                                aria-pressed={isPinned}
                                onClick={() => setPinned(isPinned ? null : { protoId: p.id, round: roundNumber })}
                                className={`design-arena-button quiet-box ${isPinned ? "is-active" : ""}`}
                            >
                                {isPinned ? "Pinned" : "Pin"}
                            </button>
                            <button
                                type="button"
                                disabled={anyPending}
                                aria-pressed={isStaged}
                                onClick={() => stage(isStaged ? undefined : { protoId: p.id, round: roundNumber })}
                                className="design-arena-button design-more-button quiet-box"
                            >
                                More like this
                            </button>
                        </>
                    )}
                    <button
                        type="button"
                        disabled={anyPending || !!modal.pickedProtoId}
                        onClick={() => act({ type: "pickPrototype", id: p.id, ...(hiddenIds.length ? { rejected: hiddenIds } : {}) })}
                        className={`design-arena-button quiet-box flex-1 ${isPicked ? "selected-fill" : "enabled:hover:bg-[var(--foreground)] enabled:hover:text-[var(--background)]"}`}
                    >
                        {selectLabel}
                    </button>
                </div>
                {modal.loveError && p.id === errorId && <p role="alert" className="text-xs">{modal.loveError}</p>}
            </article>
        );
    }

    return (
        <section className="design-arena" aria-label="Design Arena">
            <header className="design-arena-bar hairline-b">
                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        aria-expanded={drawerOpen}
                        onClick={() => setDrawerOpen((open) => !open)}
                        className={`design-arena-button quiet-box ${drawerOpen ? "is-active" : ""}`}
                    >
                        {`◧ Filmstrip (${rounds.length})`}
                    </button>
                    <h2 className="font-semibold tracking-[0.04em] text-[var(--foreground)]">
                        {roundHeading(activeRound.round, isLiveRound)}
                    </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <span>{`${visible.length} of ${activeRound.prototypes.length} prototypes`}</span>
                    <span aria-hidden="true">·</span>
                    <span>Pin any past card to compare side-by-side</span>
                    <span aria-hidden="true">·</span>
                    <span>L loves hovered</span>
                </div>
            </header>
            <div className={`design-arena-workspace ${drawerOpen ? "" : "collapsed"}`}>
                {drawerOpen && (
                    <aside className="design-arena-rail" aria-label="Round filmstrip">
                        <div className="design-arena-rail-head">
                            <span>All Rounds</span>
                            <span>{roundBatchLabel(rounds.length)}</span>
                        </div>
                        <div className="design-arena-rail-list">
                            {roundsNewestFirst.map((r) => {
                                const entryIsLive = r.round === liveRound;
                                const entrySelected = r.round === activeRound.round;
                                const entryPendingSlots = r.pending
                                    ? Math.max(
                                          modelCount - r.prototypes.length,
                                          r.prototypes.length === 0 ? Math.max(modelCount, 1) : 0,
                                      )
                                    : 0;
                                return (
                                    <button
                                        key={r.round}
                                        type="button"
                                        className="design-arena-rail-item"
                                        data-round={r.round}
                                        data-live={entryIsLive}
                                        aria-selected={entrySelected}
                                        onClick={() => selectRound(r.round)}
                                    >
                                        <div className="design-arena-rail-top">
                                            <strong>Round {r.round}</strong>
                                            <span className="design-arena-rail-tag">
                                                {entryIsLive ? "● Live" : "Archived"}
                                            </span>
                                        </div>
                                        <div className="design-arena-rail-reason" title={r.reason}>
                                            {r.reason}
                                        </div>
                                        <div className="design-arena-thumbs">
                                            {r.prototypes.map((p) => {
                                                const state = tileState(p, r.sourceIds);
                                                return (
                                                    <div
                                                        key={p.id}
                                                        className="design-arena-thumb"
                                                        data-tile-state={state}
                                                        title={p.name}
                                                    >
                                                        <div className="design-arena-thumb-line" style={{ width: "70%" }} />
                                                        <div className="design-arena-thumb-line" style={{ width: "45%" }} />
                                                        {state === "loved" ? (
                                                            <span className="design-arena-thumb-mark is-loved" aria-hidden="true">♥</span>
                                                        ) : state === "source" ? (
                                                            <span className="design-arena-thumb-mark is-source" aria-hidden="true">↻</span>
                                                        ) : null}
                                                    </div>
                                                );
                                            })}
                                            {Array.from({ length: entryPendingSlots }, (_, idx) => (
                                                <div
                                                    key={`pending-${r.round}-${idx}`}
                                                    className="design-arena-thumb animate-pulse"
                                                    data-tile-state="pending"
                                                    title="Generating…"
                                                >
                                                    <div className="design-arena-thumb-line" style={{ width: "65%" }} />
                                                    <div className="design-arena-thumb-line" style={{ width: "40%" }} />
                                                    <span className="design-arena-thumb-mark is-pending" aria-hidden="true">…</span>
                                                </div>
                                            ))}
                                            {!r.pending && r.failedModels?.map((model) => (
                                                <div
                                                    key={`failed-${r.round}-${model}`}
                                                    className="design-arena-thumb"
                                                    data-tile-state="failed"
                                                    title={`${model} failed`}
                                                >
                                                    <div className="design-arena-thumb-line" style={{ width: "60%" }} />
                                                    <div className="design-arena-thumb-line" style={{ width: "35%" }} />
                                                    <span className="design-arena-thumb-mark is-failed" aria-hidden="true">✕</span>
                                                </div>
                                            ))}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </aside>
                )}
                <div className="design-arena-body">
                    {pinnedProto && pinned && (
                        <div className="design-arena-pinned-bar">
                            <div className="text-xs">
                                <span className="font-mono text-[11px] text-[var(--steer-accent)]">PINNED REFERENCE</span>
                                <span className="ml-2">"{pinnedProto.name}" from Round {pinned.round}</span>
                            </div>
                            <button
                                type="button"
                                className="design-arena-button quiet-box"
                                onClick={() => setPinned(null)}
                            >
                                Unpin
                            </button>
                        </div>
                    )}
                    {(modal.revisionFeedback || !!activeRound.failedModels?.length) && (
                        <div className="flex flex-wrap items-baseline gap-2">
                            {modal.revisionFeedback ? (
                                <span className="text-xs font-mono px-2.5 py-1 rounded-full quiet-box text-[var(--foreground)]">
                                    revision: "{modal.revisionFeedback}"
                                </span>
                            ) : null}
                            {activeRound.failedModels?.length ? (
                                <span role="status" className="text-xs font-mono text-[var(--muted-foreground)]">
                                    {activeRound.failedModels.join(", ")} failed; showing the other models' prototypes
                                </span>
                            ) : null}
                        </div>
                    )}
                    <div className="design-arena-grid">
                        {showPinnedCard && pinnedProto && renderPrototypeCard(pinnedProto, pinned!.round, true)}
                        {visible.map((p) => renderPrototypeCard(p, activeRound.round, false))}
                        {Array.from({ length: pendingSlots }, (_, idx) => {
                            const modelLabel = models[activeRound.prototypes.length + idx] ?? `Model ${activeRound.prototypes.length + idx + 1}`;
                            return (
                                <article
                                    key={`pending-card-${activeRound.round}-${idx}`}
                                    data-pending="true"
                                    className="design-prototype min-w-0 rounded-xl p-4 quiet-box flex flex-col gap-3.5"
                                >
                                    <div className="space-y-2.5">
                                        <div className="flex items-center justify-between gap-2 text-xs">
                                            <span className="truncate font-medium text-[var(--muted-foreground)]">Generating…</span>
                                            <span className="shrink-0 font-mono text-[var(--muted-foreground)]">{modelLabel}</span>
                                        </div>
                                        <p role="status" className="text-xs text-[var(--muted-foreground)]">
                                            Generating Round {activeRound.round}…
                                        </p>
                                        <div className="rounded-lg subtle-fill p-3 min-h-[116px] flex flex-col justify-center gap-2 animate-pulse">
                                            <div className="h-3 w-2/3 rounded bg-[var(--border)]" />
                                            <div className="h-3 w-1/2 rounded bg-[var(--border)]" />
                                        </div>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                    {modal.loveError && !errorId && <p role="alert" className="text-xs">{modal.loveError}</p>}
                    <div className="design-steer-dock quiet-box" data-mode={dockMode}>
                        <div className="design-steer-summary">
                            {dockMode === "more" && <div className="design-steer-thumb" aria-hidden="true" />}
                            <div className="min-w-0">
                                <p className="text-xs font-semibold">{dockCopy.title}</p>
                                <p className="text-[11px] font-mono text-[var(--muted-foreground)]">{dockCopy.subtitle}</p>
                            </div>
                        </div>
                        {anyPending && <span role="status" className="design-steer-generating">Generating…</span>}
                        {stagedProto ? (
                            <form className="design-steer-controls" onSubmit={(event) => { event.preventDefault(); submitMore(); }}>
                                <input
                                    key={stagedProto.id}
                                    autoFocus
                                    type="text"
                                    className="design-steer-input"
                                    aria-label={steerPlaceholder}
                                    placeholder={steerPlaceholder}
                                    value={steerNote}
                                    onChange={(event) => setSteerNote(event.currentTarget.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                            event.preventDefault();
                                            submitMore();
                                        }
                                    }}
                                />
                                <button
                                    type="button"
                                    className="design-arena-button quiet-box"
                                    onClick={() => stage()}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={anyPending}
                                    className="design-arena-button quiet-box selected-fill"
                                >
                                    {`Send to ${modelCount} models →`}
                                </button>
                            </form>
                        ) : isLiveRound ? (
                            <button
                                type="button"
                                disabled={anyPending}
                                className="design-arena-button quiet-box"
                                onClick={requestNone}
                            >
                                None of these, try again
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="design-arena-button quiet-box"
                                onClick={() => selectRound(liveRound)}
                            >
                                {`Back to Round ${liveRound} (Live) →`}
                            </button>
                        )}
                        {modal.steerError && <p role="alert" className="basis-full text-xs">{modal.steerError}</p>}
                    </div>
                </div>
            </div>
            <footer className="design-arena-bar hairline-t">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>
                        {`Round ${liveRound} (Live) · Click any round in the filmstrip to preview or pin an earlier candidate.`}
                    </span>
                    {picked && (
                        <>
                            <span aria-hidden="true">·</span>
                            <p role="status" className="text-[var(--foreground)]">{`Building from ${picked.name}.`}</p>
                        </>
                    )}
                </div>
                <div className="flex items-center gap-2">
                    {hiddenIds.length > 0 && (
                        <button
                            type="button"
                            disabled={anyPending}
                            className="design-arena-button quiet-box"
                            onClick={() => setDismissed([])}
                        >
                            Restore
                        </button>
                    )}
                    <span>{`Batch ${activeRound.round} of ${rounds.length}`}</span>
                </div>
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

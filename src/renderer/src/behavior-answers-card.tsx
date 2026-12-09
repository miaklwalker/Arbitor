import { useEffect, useEffectEvent, useId, useReducer, useRef, useState } from "react";
import type { Action, BehaviorVerdict, ModalView } from "#shared/contract.ts";
import { initialTriage, shouldAutoAdvance, toAnswers, triageCounts, triageReducer, validateSend, type TriageEvent } from "./behavior-answers.ts";

const verdictChoices = [
    { verdict: "important", label: "Important", shortcut: "1" },
    { verdict: "notNeeded", label: "Not needed", shortcut: "2" },
    { verdict: "wrong", label: "Outright wrong", shortcut: "3" },
] as const;

const badgeLabels: Record<BehaviorVerdict, string> = {
    unreviewed: "Unreviewed",
    important: "Important",
    notNeeded: "Not needed",
    wrong: "Wrong",
};

const segmentColors: Record<BehaviorVerdict, string> = {
    unreviewed: "bg-[var(--border)]",
    important: "bg-emerald-400",
    notNeeded: "bg-sky-400",
    wrong: "bg-rose-400",
};

const quietButton = "quiet-box rounded-full px-3 py-1.5 disabled:opacity-40 disabled:cursor-default";
const sendButton = "selected-fill rounded-full px-4 py-2 font-medium disabled:opacity-40 disabled:cursor-default";

export function BehaviorAnswersCard({ modal, act }: {
    modal: Extract<ModalView, { kind: "behaviorAnswers" }>;
    act: (action: Action) => void | Promise<void>;
}) {
    const [state, dispatch] = useReducer(triageReducer, modal.items, initialTriage);
    const [sendError, setSendError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const submissionPending = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const card = useRef<HTMLElement>(null);
    const note = useRef<HTMLInputElement>(null);
    const noteErrorId = useId();
    const { index, overview, sent } = state;
    const { important, notNeeded, wrong, triaged, total } = triageCounts(state);
    const item = state.items[index];
    const verdict = state.verdicts[index];
    const showNote = verdict === "wrong" && !overview && !sent;

    useEffect(() => () => clearTimeout(timer.current), []);
    useEffect(() => {
        if (showNote) note.current?.focus();
    }, [index, showNote]);

    function transition(event: TriageEvent) {
        if (submissionPending.current) return;
        clearTimeout(timer.current);
        dispatch(event);
        if (event.type === "verdict") {
            setSendError(null);
            if (event.verdict === "wrong" && verdict !== "wrong" && overview) dispatch({ type: "escape" });
        }
        if (shouldAutoAdvance(state, event)) {
            timer.current = setTimeout(() => dispatch({ type: "next" }), 220);
        }
    }

    const onShortcut = useEffectEvent((event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
            || !item || sent || submissionPending.current || card.current?.closest(".scrim-hidden")) return;
        const target = event.target;
        if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable]")) return;

        const choice = verdictChoices.find(({ shortcut }) => shortcut === event.key);
        if (choice) {
            event.preventDefault();
            if (!event.repeat) transition({ type: "verdict", verdict: choice.verdict });
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            transition({ type: event.key === "ArrowLeft" ? "prev" : "next" });
        } else if (event.key === "Escape" && overview) {
            event.preventDefault();
            transition({ type: "escape" });
        }
    });

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => onShortcut(event);
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    async function send() {
        if (submissionPending.current) return;
        const error = validateSend(state);
        setSendError(error);
        if (error) return;

        clearTimeout(timer.current);
        submissionPending.current = true;
        setSending(true);
        try {
            await act({ type: "submitBehaviorAnswers", answers: toAnswers(state) });
            dispatch({ type: "sent" });
        } catch {
            setSendError("Couldn’t send answers. Try again.");
        } finally {
            submissionPending.current = false;
            setSending(false);
        }
    }

    if (!item) {
        return (
            <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 text-sm">
                <p className="text-[var(--muted-foreground)]">There are no items to review.</p>
                <button type="button" className={sendButton} disabled>Send answers</button>
            </div>
        );
    }

    if (sent) {
        return (
            <section role="status" className="quiet-box mx-auto max-w-3xl space-y-2 rounded-xl p-5">
                <h2 className="font-medium">Answers sent</h2>
                <p className="text-sm">{total} {total === 1 ? "item" : "items"} sent</p>
                <p className="text-sm text-[var(--muted-foreground)]">
                    {important} Important · {notNeeded} Not needed · {wrong} Outright wrong
                </p>
            </section>
        );
    }

    return (
        <section ref={card} aria-label="User Answers Card" className="mx-auto max-w-3xl space-y-4">
            <header className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-medium">User Answers Card</h2>
                <div className="flex items-center gap-3 text-xs font-mono">
                    <span aria-live="polite" className="text-[var(--muted-foreground)]">{triaged}/{total} triaged</span>
                    <button type="button" className={quietButton} disabled={sending} onClick={() => transition({ type: "toggleOverview" })}>
                        {overview ? "Focus card" : "Overview"}
                    </button>
                </div>
            </header>

            <div role="group" aria-label="Review progress" className="flex gap-1.5 overflow-x-auto p-1">
                {state.items.map(({ id, title }, i) => {
                    const status = state.verdicts[i] ?? "unreviewed";
                    return (
                        <button
                            key={id}
                            type="button"
                            aria-label={`Item ${i + 1}, ${title}, ${badgeLabels[status]}`}
                            aria-current={i === index ? "step" : undefined}
                            className="group/segment h-6 min-w-3 flex-1 px-0.5 disabled:cursor-default"
                            disabled={sending}
                            onClick={() => transition({ type: "jump", index: i })}
                        >
                            <span className={`block h-2 rounded-full ${segmentColors[status]} ${i === index ? "ring-1 ring-offset-2 ring-offset-[var(--card)] ring-[var(--foreground)]" : "group-hover/segment:brightness-125"}`} />
                        </button>
                    );
                })}
            </div>

            {overview ? (
                <ol className="quiet-box max-h-[42dvh] space-y-1 overflow-y-auto rounded-xl p-2">
                    {state.items.map(({ id, title }, i) => {
                        const status = state.verdicts[i] ?? "unreviewed";
                        return (
                            <li key={id}>
                                <button
                                    type="button"
                                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-white/5 ${i === index ? "subtle-fill" : ""}`}
                                    disabled={sending}
                                    onClick={() => transition({ type: "jump", index: i })}
                                >
                                    <span className="shrink-0 font-mono text-xs text-[var(--muted-foreground)]">{i + 1}</span>
                                    <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
                                    <span className="subtle-fill inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-xs">
                                        <span className={`size-1.5 rounded-full ${segmentColors[status]}`} />
                                        {badgeLabels[status]}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ol>
            ) : (
                <article className="quiet-box space-y-4 rounded-xl p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 text-xs font-mono text-[var(--muted-foreground)]">
                        <span className="shrink-0">#{index + 1} of {total}</span>
                        {item.category && <span className="subtle-fill rounded-full px-2.5 py-1 [overflow-wrap:anywhere]">{item.category}</span>}
                    </div>
                    <div className="space-y-2 [overflow-wrap:anywhere]">
                        <h3 className="text-lg font-medium">{item.title}</h3>
                        <p className="whitespace-pre-wrap text-sm text-[var(--muted-foreground)]">{item.description}</p>
                    </div>
                    <div role="group" aria-label="Verdict" className="grid gap-2 sm:grid-cols-3">
                        {verdictChoices.map((choice) => (
                            <button
                                key={choice.verdict}
                                type="button"
                                aria-pressed={verdict === choice.verdict}
                                aria-keyshortcuts={choice.shortcut}
                                className={`quiet-box flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm ${verdict === choice.verdict ? "selected-fill" : ""}`}
                                disabled={sending}
                                onClick={() => transition({ type: "verdict", verdict: choice.verdict })}
                            >
                                {choice.label}
                                <kbd aria-hidden="true" className="rounded border border-current/25 px-1.5 text-xs">{choice.shortcut}</kbd>
                            </button>
                        ))}
                    </div>
                    {showNote && (
                        <div className="space-y-2">
                            <label className="block space-y-1 text-sm">
                                <span>Note (optional)</span>
                                <input
                                    ref={note}
                                    type="text"
                                    value={state.notes[index] ?? ""}
                                    readOnly={sending}
                                    aria-invalid={state.noteError ? true : undefined}
                                    aria-describedby={state.noteError ? noteErrorId : undefined}
                                    className="quiet-box w-full rounded-lg px-3 py-2"
                                    onChange={(event) => transition({ type: "note", text: event.target.value })}
                                    onKeyDown={(event) => {
                                        if (event.nativeEvent.isComposing) return;
                                        if (event.key === "Escape") {
                                            event.preventDefault();
                                            event.currentTarget.blur();
                                        } else if (event.key === "Enter") {
                                            event.preventDefault();
                                            if (index < total - 1) transition({ type: "next" });
                                        }
                                    }}
                                />
                            </label>
                            {state.noteError && <p id={noteErrorId} role="alert" className="text-xs text-rose-300">{state.noteError}</p>}
                        </div>
                    )}
                </article>
            )}

            <footer className="flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
                <div className="flex gap-2">
                    <button type="button" className={quietButton} disabled={sending || index === 0} onClick={() => transition({ type: "prev" })}>Prev</button>
                    <button type="button" className={quietButton} disabled={sending || index === total - 1} onClick={() => transition({ type: "next" })}>Next</button>
                </div>
                <p className="text-[var(--muted-foreground)]">{important} important · {notNeeded} not needed · {wrong} wrong</p>
                <button type="button" className={sendButton} disabled={sending} onClick={() => void send()}>
                    {sending ? "Sending…" : "Send answers"}
                </button>
            </footer>
            {sendError && <p role="alert" className="text-sm text-rose-300">{sendError}</p>}
        </section>
    );
}

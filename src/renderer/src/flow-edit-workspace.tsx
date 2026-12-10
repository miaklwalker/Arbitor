import { Fragment, useEffect, useEffectEvent, useRef } from "react";
import {
    acceptDiff,
    canSend,
    clearRemoval,
    closeSplit,
    durationSegments,
    FLOW_EDIT_INTENTS,
    findNode,
    type FlowEditNode,
    type FlowEditState,
    forkBranch,
    isRemovable,
    openSplit,
    removalBarText,
    removeSelected,
    sendSuggestion,
    setIntent,
    setNote,
    setSplitValue,
    submitSplit,
    taskKey,
    toggleRemoval,
    toggleTag,
    undoRemoval,
    untag,
} from "./flow-edit-state.ts";

type Update = (transition: (state: FlowEditState) => FlowEditState) => void;

const muted = "text-[var(--muted-foreground)]";
const tiny = "rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-[3px] font-mono text-[10.5px] text-[var(--muted-foreground)] hover:border-sky-300 hover:text-sky-300";

export function FlowEditWorkspace({ state, update }: { state: FlowEditState; update: Update }) {
    const nodes = state.columns.flat();
    const splitCount = nodes.filter((node) => node.splits.length > 0).length;
    const taskCount = nodes.reduce((total, node) => total + node.splits.length, 0);
    const branchCount = nodes.filter((node) => node.proposed).length;
    const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

    const onShortcut = useEffectEvent((event: KeyboardEvent) => {
        // The split dialog and text fields keep their own Backspace, undo and Escape.
        if (state.split || event.isComposing) return;
        if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]")) return;
        if (event.key === "Backspace" || event.key === "Delete") {
            event.preventDefault();
            update(removeSelected);
        } else if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
            event.preventDefault();
            update(undoRemoval);
        } else if (event.key === "Escape") {
            event.preventDefault();
            update(clearRemoval);
        }
    });

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => onShortcut(event);
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    return (
        <main className="dot-field absolute inset-0 z-[25] flex flex-col gap-3 overflow-y-auto bg-[var(--background)] px-6 pt-5 pb-32 max-[720px]:px-3.5" aria-label="Flow edit workspace">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-[15px] font-semibold">Feature Build Flow — Suggest Changes Directly on Canvas</h1>
                    <p className={`text-xs ${muted}`}>
                        Click any added branch or task to select it. Click more to select several.
                    </p>
                </div>
                <ul className={`flex flex-wrap gap-3 font-mono text-[11px] ${muted}`} aria-label="Legend">
                    <li className="inline-flex items-center gap-1.5"><span className="size-[7px] animate-pulse rounded-full bg-[var(--foreground)]" aria-hidden="true" />Active</li>
                    <li className="inline-flex items-center gap-1.5"><span className="size-[7px] rounded-full bg-amber-300" aria-hidden="true" />Hold (steady)</li>
                    <li className="inline-flex items-center gap-1.5"><span className="size-[9px] rounded-full border border-dashed border-sky-300" aria-hidden="true" />Proposed parallel</li>
                </ul>
            </div>

            {state.mode === "diff" ? (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[9px] border border-emerald-300/45 bg-emerald-300/8 px-3 py-2 text-xs text-emerald-300">
                    <span>Diff Preview: {plural(splitCount, "stage")} split into {plural(taskCount, "concurrent task")} + {plural(branchCount, "proposed parallel branch", "proposed parallel branches")}.</span>
                    <button type="button" className="rounded-md border border-emerald-300 px-2 py-[3px] font-mono text-[10.5px]" onClick={() => update(acceptDiff)}>Accept into Flow Draft</button>
                </div>
            ) : null}

            <div className="min-h-40 min-w-0 flex-1 overflow-auto px-1 py-3.5">
                <div className="flex min-h-full w-max min-w-full items-center gap-2.5">
                    {state.columns.map((column, index) => (
                        <Fragment key={column[0]?.id ?? index}>
                            <div className="flex flex-col gap-2.5">
                                {column.map((node) => (
                                    <StageCard key={node.id} node={node} tagged={state.selected.includes(node.id)} removal={state.removal} update={update} />
                                ))}
                            </div>
                            {index < state.columns.length - 1 ? (
                                <div className="flex items-center">
                                    <span className="h-px w-4 bg-[var(--border)]" aria-hidden="true" />
                                    <button type="button" className="whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--card)] px-2 py-[3px] font-mono text-[10.5px] text-[var(--muted-foreground)] hover:border-sky-300 hover:text-sky-300"
                                        onClick={() => update((s) => forkBranch(s, index))}>+ ∥ branch</button>
                                    <span className="h-px w-4 bg-[var(--border)]" aria-hidden="true" />
                                </div>
                            ) : null}
                        </Fragment>
                    ))}
                </div>
            </div>

            <section className="modal-card mx-auto flex w-full max-w-[860px] shrink-0 flex-col gap-2.5 rounded-2xl px-4 py-3.5" aria-label="Flow suggestion composer">
                <div className="flex flex-wrap items-center gap-1.5">
                    {state.selected.length === 0 ? <p className={`text-xs ${muted}`}>No nodes tagged yet — use <span className="font-mono">@ Tag</span> on any node or add a parallel branch.</p> : (
                        <>
                            <span className={`font-mono text-[11px] ${muted}`}>Targets:</span>
                            {state.selected.map((id) => {
                                const title = findNode(state, id)?.title ?? id;
                                return (
                                    <span key={id} className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/45 bg-sky-300/10 px-[9px] py-[3px] font-mono text-[11px] text-sky-100">
                                        @{title}
                                        <button type="button" aria-label={`Untag ${title}`} onClick={() => update((s) => untag(s, id))}>×</button>
                                    </span>
                                );
                            })}
                        </>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                    <span className={muted}>Suggestion:</span>
                    {FLOW_EDIT_INTENTS.map((intent) => (
                        <button key={intent} type="button" aria-pressed={state.intent === intent} onClick={() => update((s) => setIntent(s, intent))}
                            className={`rounded-full border px-2.5 py-1 ${state.intent === intent ? "border-emerald-300 bg-emerald-300/9 text-emerald-300" : "border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]"}`}>
                            {intent}
                        </button>
                    ))}
                </div>
                <form className="flex flex-wrap items-end gap-2.5" onSubmit={(event) => { event.preventDefault(); update(sendSuggestion); }}>
                    <input type="text" aria-label="Optional note" value={state.note} onChange={(event) => { const { value } = event.currentTarget; update((s) => setNote(s, value)); }}
                        placeholder="Optional note (not required if you tagged nodes or added a parallel branch)…"
                        className="min-w-[220px] flex-1 rounded-[10px] border border-[var(--border)] bg-[var(--background)] px-[11px] py-[9px] text-[12.5px]" />
                    <button type="submit" disabled={!canSend(state)} className="selected-fill rounded-full px-4 py-[9px] text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40">Send edit suggestion</button>
                </form>
            </section>

            <div className="modal-card fixed bottom-16 left-1/2 z-10 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full py-2 pr-2.5 pl-[18px] text-xs" role="toolbar" aria-label="Remove and undo">
                <span role="status" className="min-w-0 truncate">{removalBarText(state)}</span>
                <button type="button" disabled={state.removal.length === 0} onClick={() => update(removeSelected)}
                    className="rounded-full border border-red-300 bg-red-300 px-3.5 py-[7px] font-semibold text-red-950 disabled:cursor-default disabled:opacity-35">
                    Remove<kbd className="ml-1.5 font-mono text-[10px] opacity-70">⌫</kbd>
                </button>
                <button type="button" disabled={state.history.length === 0} onClick={() => update(undoRemoval)}
                    className="rounded-full border border-[var(--border)] bg-[var(--background)] px-3.5 py-[7px] font-semibold disabled:cursor-default disabled:opacity-35">
                    Undo<kbd className="ml-1.5 font-mono text-[10px] opacity-70">⌘Z</kbd>
                </button>
            </div>

            {state.split ? <SplitDialog split={state.split} update={update} /> : null}
        </main>
    );
}

function StageCard({ node, tagged, removal, update }: { node: FlowEditNode; tagged: boolean; removal: string[]; update: Update }) {
    const hold = node.kind === "user";
    const added = isRemovable(node);
    const selected = removal.includes(node.id);
    const border = added ? "border-sky-300/65"
        : node.bottleneck ? "border-red-300/55"
        : hold ? "border-amber-300/50"
        : "border-[var(--border)] hover:border-[var(--foreground)]/45";
    const fill = added ? "bg-sky-300/6" : hold ? "bg-amber-300/5" : "bg-[var(--card)]/95";
    const outline = "outline-2 outline-offset-2 outline-[var(--foreground)] outline-solid";

    return (
        // The title button inside is the keyboard path; its click bubbles here.
        // biome-ignore lint/a11y/useKeyWithClickEvents: see above
        <article onClick={() => update((s) => toggleRemoval(s, node.id))}
            className={`flex w-56 cursor-pointer flex-col gap-2 rounded-xl border p-3 transition-[border-color] ${node.proposed ? "border-dashed" : ""} ${border} ${fill} ${selected ? outline : ""}`}>
            <button type="button" aria-pressed={added ? selected : undefined} className="min-w-0 text-left">
                <span className="block text-[13px] font-semibold [overflow-wrap:anywhere]">{node.title}</span>
                <span className={`block text-[11px] ${hold ? "text-amber-300" : muted}`}>
                    {hold ? "● Hold · paused for clarification" : added ? node.subtitle : "Agent"}
                </span>
            </button>
            {node.durationMs !== null ? (
                <span className={`inline-flex self-start divide-x divide-[var(--border)] overflow-hidden rounded-full border border-[var(--border)] bg-[var(--background)] font-mono text-[10.5px] ${muted}`}>
                    {durationSegments(node.durationMs).map((segment) => (
                        <span key={segment} className="px-1.5 py-px">{segment}</span>
                    ))}
                </span>
            ) : null}
            {node.splits.length > 0 ? (
                <ul className="flex flex-col gap-1 border-t border-[var(--border)]/65 pt-[7px] font-mono text-[11px]">
                    {node.splits.map((task, index) => {
                        const key = taskKey(node.id, index);
                        const picked = removal.includes(key);
                        return (
                            <li key={key}>
                                <button type="button" aria-pressed={picked} onClick={(event) => { event.stopPropagation(); update((s) => toggleRemoval(s, key)); }}
                                    className={`w-full cursor-pointer rounded-md border border-dashed border-emerald-300/45 bg-emerald-300/7 px-[7px] py-[3px] text-left text-emerald-100 [overflow-wrap:anywhere] ${picked ? outline : ""}`}>
                                    ∥ {task}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            <div className="flex flex-wrap gap-1.5">
                <button type="button" aria-pressed={tagged} aria-label={`Tag ${node.title}`} className={`${tiny} ${tagged ? "!border-sky-300 !text-sky-300" : ""}`}
                    onClick={(event) => { event.stopPropagation(); update((s) => toggleTag(s, node.id)); }}>@ {tagged ? "Tagged" : "Tag"}</button>
                {!hold ? (
                    <button type="button" className={tiny} onClick={(event) => { event.stopPropagation(); update((s) => openSplit(s, node.id)); }}>+ Concurrent task</button>
                ) : null}
            </div>
        </article>
    );
}

function SplitDialog({ split, update }: { split: NonNullable<FlowEditState["split"]>; update: Update }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const close = () => update(closeSplit);

    useEffect(() => {
        const opener = document.activeElement;
        dialog.current?.showModal();
        input.current?.focus();
        return () => {
            dialog.current?.close();
            if (opener instanceof HTMLElement) opener.focus();
        };
    }, []);

    return (
        <dialog ref={dialog} aria-labelledby="split-title"
            onCancel={(event) => { event.preventDefault(); close(); }}
            onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                close();
            }}
            className="modal-card m-auto w-[min(410px,calc(100vw-2rem))] rounded-[14px] p-[18px] text-[var(--foreground)] backdrop:bg-black/60 backdrop:backdrop-blur-sm">
            <div className="flex items-center justify-between gap-3">
                <h2 id="split-title" className="text-sm font-semibold">Split stage into concurrent tasks</h2>
                <button type="button" className={tiny} onClick={close}>Esc</button>
            </div>
            <form className="mt-3" onSubmit={(event) => { event.preventDefault(); update(submitSplit); }}>
                <label className="block">
                    <span className={`font-mono text-[10.5px] ${muted}`}>New concurrent task</span>
                    <input ref={input} type="text" autoComplete="off" value={split.value} placeholder="e.g. Integration test worker"
                        aria-invalid={split.error !== null} aria-describedby={split.error ? "split-error" : undefined}
                        onChange={(event) => { const { value } = event.currentTarget; update((s) => setSplitValue(s, value)); }}
                        className="mt-1 w-full rounded-[10px] border border-[var(--border)] bg-[var(--background)] px-[11px] py-[9px] text-[12.5px]" />
                </label>
                {split.error ? <p id="split-error" role="alert" className="mt-1 text-[11px] text-red-300">{split.error}</p> : null}
                <div className="mt-3 flex justify-end gap-2">
                    <button type="button" className={tiny} onClick={close}>Cancel</button>
                    <button type="submit" className="selected-fill rounded-full px-4 py-2 text-xs font-semibold">Add concurrent task</button>
                </div>
            </form>
        </dialog>
    );
}

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { LovedPrototype, LovedRun } from "#shared/loved.ts";
import { filterLovedRuns, lovedEmptyMessage, lovedProtoKey, shouldUndoUnlove } from "./loved-state.ts";
import { highlightMatches } from "./saved-ideas-filter.ts";

interface PendingUndo {
    proto: LovedPrototype;
    key: string;
    wasSelected: boolean;
}

function isTextField(element: EventTarget | null): boolean {
    return element instanceof Element
        && (!!element.closest("input, textarea") || (element instanceof HTMLElement && element.isContentEditable));
}

function formatRunDate(startedAt: number): string {
    return new Date(startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function highlighted(text: string, query: string) {
    return highlightMatches(text, query).map((segment, index) => segment.match
        ? <mark key={index} className="rounded-sm bg-[var(--foreground)]/20 text-inherit">{segment.text}</mark>
        : <Fragment key={index}>{segment.text}</Fragment>,
    );
}

export function LovedView({ query, setQuery, onOpenRun, onNewRun, close }: {
    query: string;
    setQuery: (query: string) => void;
    onOpenRun: (featureId: string) => void;
    onNewRun?: () => void;
    close: () => void;
}) {
    const root = useRef<HTMLElement>(null);
    const [runs, setRuns] = useState<LovedRun[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [unlovedKeys, setUnlovedKeys] = useState<Set<string>>(() => new Set());
    const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
    const [pendingUndo, setPendingUndo] = useState<PendingUndo | null>(null);
    const [zoomed, setZoomed] = useState<LovedPrototype | null>(null);

    useEffect(() => {
        let alive = true;
        setFailed(false);
        void window.arbiter.lovedOverview().then(
            (data) => { if (alive) setRuns(data.runs); },
            () => {
                if (!alive) return;
                setRuns([]);
                setFailed(true);
            },
        );
        return () => { alive = false; };
    }, []);

    const activeRuns = useMemo(() => {
        if (!runs) return [];
        const next: LovedRun[] = [];
        for (const run of runs) {
            const prototypes = run.prototypes.filter(
                (proto) => !unlovedKeys.has(lovedProtoKey(proto.featureId, proto.protoId)),
            );
            if (prototypes.length > 0) next.push({ ...run, prototypes });
        }
        return next;
    }, [runs, unlovedKeys]);

    const visibleRuns = useMemo(() => filterLovedRuns(activeRuns, query), [activeRuns, query]);

    const selectedItems = useMemo(() => {
        const items: { featureId: string; protoId: string }[] = [];
        for (const run of activeRuns) {
            for (const proto of run.prototypes) {
                if (selectedKeys.has(lovedProtoKey(proto.featureId, proto.protoId))) {
                    items.push({ featureId: proto.featureId, protoId: proto.protoId });
                }
            }
        }
        return items;
    }, [activeRuns, selectedKeys]);

    const handleUnlove = (proto: LovedPrototype) => {
        const key = lovedProtoKey(proto.featureId, proto.protoId);
        const wasSelected = selectedKeys.has(key);
        setUnlovedKeys((prev) => {
            const next = new Set(prev);
            next.add(key);
            return next;
        });
        if (wasSelected) {
            setSelectedKeys((prev) => {
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
        }
        setPendingUndo({ proto, key, wasSelected });
        void window.arbiter.act({ type: "loved.set", featureId: proto.featureId, protoId: proto.protoId, loved: false });
    };

    const handleUndo = () => {
        if (!pendingUndo) return;
        const { proto, key, wasSelected } = pendingUndo;
        setUnlovedKeys((prev) => {
            const next = new Set(prev);
            next.delete(key);
            return next;
        });
        if (wasSelected) {
            setSelectedKeys((prev) => {
                const next = new Set(prev);
                next.add(key);
                return next;
            });
        }
        setPendingUndo(null);
        void window.arbiter.act({ type: "loved.set", featureId: proto.featureId, protoId: proto.protoId, loved: true, note: proto.note });
    };

    const handleToggleSelect = (proto: LovedPrototype) => {
        const key = lovedProtoKey(proto.featureId, proto.protoId);
        setSelectedKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const handleNoteChange = (proto: LovedPrototype, nextNote: string) => {
        setRuns((prev) => prev
            ? prev.map((run) => run.featureId !== proto.featureId
                ? run
                : {
                    ...run,
                    prototypes: run.prototypes.map((item) => item.protoId === proto.protoId
                        ? { ...item, note: nextNote }
                        : item),
                })
            : prev);
        setPendingUndo((prev) => prev && prev.key === lovedProtoKey(proto.featureId, proto.protoId)
            ? { ...prev, proto: { ...prev.proto, note: nextNote } }
            : prev);
        void window.arbiter.act({ type: "loved.set", featureId: proto.featureId, protoId: proto.protoId, loved: true, note: nextNote });
    };

    const handleNewRun = () => {
        if (!selectedItems.length) return;
        void window.arbiter.act({ type: "loved.newRun", items: selectedItems });
        (onNewRun ?? close)();
    };

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (root.current?.closest("[inert]")) return;
            if (event.key === "Escape") {
                event.preventDefault();
                if (zoomed) setZoomed(null);
                else close();
                return;
            }
            const targetIsTextField = isTextField(event.target) || isTextField(document.activeElement);
            if (
                !event.defaultPrevented
                && !event.repeat
                && !event.isComposing
                && !event.shiftKey
                && !event.altKey
                && shouldUndoUnlove(
                    { key: event.key, metaKey: event.metaKey, ctrlKey: event.ctrlKey, targetIsTextField },
                    pendingUndo !== null,
                )
            ) {
                event.preventDefault();
                handleUndo();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    });

    const needle = query.trim().toLowerCase();
    const selectedCount = selectedItems.length;

    return (
        <main ref={root} aria-label="Loved, not built" className="dot-field absolute inset-0 z-[25] overflow-y-auto bg-[var(--background)]">
            <div className="mx-auto max-w-[1180px] px-[22px] pt-7 pb-28">
                <div className="mb-[22px] flex flex-wrap items-end gap-3">
                    <div className="mr-auto">
                        <h1 className="text-2xl font-semibold tracking-tight">Loved, not built</h1>
                        <p className="text-sm text-[var(--muted-foreground)]">Ideas you liked, beside what shipped in their place.</p>
                    </div>
                    <input
                        type="search"
                        aria-label="Search loved ideas, notes, and runs"
                        placeholder="Search ideas, notes, runs…"
                        value={query}
                        onChange={(event) => setQuery(event.currentTarget.value)}
                        className="w-[260px] max-w-full rounded-full border border-[var(--border)] bg-[var(--background)]/80 px-[15px] py-2 text-sm placeholder:text-[var(--muted-foreground)] focus:border-[var(--foreground)]/55 focus:outline-none"
                    />
                </div>

                {failed ? (
                    <p role="alert" className="text-sm text-[var(--muted-foreground)]">Couldn’t load loved prototypes.</p>
                ) : runs === null ? (
                    <p role="status" className="text-sm text-[var(--muted-foreground)]">Loading loved prototypes…</p>
                ) : visibleRuns.length === 0 ? (
                    <p className="text-sm text-[var(--muted-foreground)]">{lovedEmptyMessage(query)}</p>
                ) : (
                    <div>
                        {visibleRuns.map((run) => (
                            <section key={run.featureId} className="mb-[22px] rounded-[18px] border border-[var(--border)] bg-[#12141a] p-5">
                                <div className="mb-[15px] flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                                    <h2 className="text-base font-semibold break-words">{highlighted(run.title, query)}</h2>
                                    <span className="text-xs text-[var(--muted-foreground)]">
                                        {formatRunDate(run.startedAt)}{run.projectName ? ` · ${run.projectName}` : ""}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => onOpenRun(run.featureId)}
                                        className="ml-auto text-xs underline underline-offset-[3px] text-[var(--foreground)] hover:opacity-80"
                                    >
                                        Open run
                                    </button>
                                </div>

                                <div className="loved-lane">
                                    <div className="loved-ideas-grid">
                                        {run.prototypes.map((proto) => {
                                            const key = lovedProtoKey(proto.featureId, proto.protoId);
                                            const isSelected = selectedKeys.has(key);
                                            const showNoteSnippet = Boolean(needle && proto.note && proto.note.toLowerCase().includes(needle));
                                            return (
                                                <article
                                                    key={key}
                                                    data-selected={isSelected}
                                                    className={`rounded-xl border p-2.5 transition-colors ${isSelected ? "border-[var(--foreground)] bg-[var(--card)] shadow-[0_0_0_1px_var(--foreground)]" : "border-[var(--border)] bg-[var(--card)]"}`}
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={() => setZoomed(proto)}
                                                        aria-label={`Enlarge ${proto.name} preview`}
                                                        className="block w-full cursor-zoom-in overflow-hidden rounded-[7px] border-0 p-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--foreground)]/75"
                                                    >
                                                        <iframe
                                                            title={proto.name}
                                                            sandbox="allow-scripts"
                                                            srcDoc={proto.html}
                                                            tabIndex={-1}
                                                            className="pointer-events-none block h-40 w-full border-0 bg-transparent"
                                                        />
                                                    </button>
                                                    <div className="mt-2.5 mb-1 flex items-center gap-[7px]">
                                                        <strong className="mr-auto font-semibold break-words">{highlighted(proto.name, query)}</strong>
                                                        <button
                                                            type="button"
                                                            aria-pressed={true}
                                                            onClick={() => handleUnlove(proto)}
                                                            className="shrink-0 rounded-lg border border-[#ff8da1] px-2.5 py-[3px] text-xs text-[#ff8da1] hover:bg-[#ff8da1]/15"
                                                        >
                                                            ♥ Loved
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-pressed={isSelected}
                                                            onClick={() => handleToggleSelect(proto)}
                                                            className={`shrink-0 rounded-lg border border-[var(--border)] px-2.5 py-[3px] text-xs ${isSelected ? "selected-fill font-medium" : "hover:border-[var(--foreground)]/50"}`}
                                                        >
                                                            {isSelected ? "✓ Selected" : "Select"}
                                                        </button>
                                                    </div>
                                                    {showNoteSnippet && (
                                                        <p className="mt-1.5 text-xs text-[var(--muted-foreground)] break-words">
                                                            {highlighted(proto.note, query)}
                                                        </p>
                                                    )}
                                                    <textarea
                                                        aria-label={`Love note for ${proto.name}`}
                                                        placeholder="What do you love? (optional)"
                                                        value={proto.note}
                                                        onChange={(event) => handleNoteChange(proto, event.currentTarget.value)}
                                                        className="mt-2 h-[42px] w-full resize-none border-l-2 border-[#ff8da1] bg-transparent px-[9px] py-0.5 text-[13px] placeholder:text-[var(--muted-foreground)] focus:bg-[#1b1e26] focus:outline-none"
                                                    />
                                                </article>
                                            );
                                        })}
                                    </div>

                                    <aside className="loved-built">
                                        {run.built ? (
                                            <>
                                                <span className="block font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--muted-foreground)]">
                                                    Built instead
                                                </span>
                                                <div className="loved-built-thumb my-2 overflow-hidden rounded-[7px]">
                                                    <iframe
                                                        title={`Built instead: ${run.built.name}`}
                                                        sandbox="allow-scripts"
                                                        srcDoc={run.built.html}
                                                        tabIndex={-1}
                                                        className="loved-built-frame pointer-events-none block h-36 w-full border-0 bg-transparent"
                                                    />
                                                </div>
                                                <p className="text-sm">{run.built.name}</p>
                                            </>
                                        ) : (
                                            <>
                                                <span className="block font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--muted-foreground)]">
                                                    Nothing built
                                                </span>
                                                <p className="mt-2 text-sm text-[var(--muted-foreground)]">
                                                    This run stopped at design.
                                                </p>
                                            </>
                                        )}
                                    </aside>
                                </div>
                            </section>
                        ))}
                    </div>
                )}
            </div>

            {pendingUndo && (
                <div
                    role="status"
                    className={`fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#3a3e49] bg-[#22252e] px-5 py-2.5 text-sm shadow-xl ${selectedCount > 0 ? "bottom-[82px]" : "bottom-5"}`}
                >
                    <span>Removed from Loved ·</span>{" "}
                    <button
                        type="button"
                        onClick={handleUndo}
                        className="underline underline-offset-2 hover:text-[var(--foreground)]"
                    >
                        Undo ⌘Z
                    </button>
                </div>
            )}

            {selectedCount > 0 && (
                <div
                    role="toolbar"
                    aria-label="Selected loved prototypes"
                    className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3.5 whitespace-nowrap rounded-full border border-[#3a3e49] bg-[#22252e] py-2.5 pr-3 pl-5 text-sm shadow-xl"
                >
                    <span>{selectedCount} selected</span>
                    <button
                        type="button"
                        onClick={() => setSelectedKeys(new Set())}
                        className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    >
                        Clear
                    </button>
                    <button
                        type="button"
                        onClick={handleNewRun}
                        className="selected-fill rounded-full px-3.5 py-[7px] font-medium"
                    >
                        New run from these →
                    </button>
                </div>
            )}

            {zoomed && (
                // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the enlarged preview via the window keydown listener
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={`${zoomed.name} enlarged preview`}
                    onClick={() => setZoomed(null)}
                    className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/80 p-5"
                >
                    <div className="w-[min(960px,100%)] rounded-xl border border-[var(--border)] bg-[var(--card)] p-2 shadow-2xl">
                        <iframe
                            title={`${zoomed.name} enlarged preview`}
                            sandbox="allow-scripts"
                            srcDoc={zoomed.html}
                            tabIndex={-1}
                            className="pointer-events-none block h-[min(80vh,640px)] w-full rounded-lg border-0 bg-transparent"
                        />
                    </div>
                </div>
            )}
        </main>
    );
}

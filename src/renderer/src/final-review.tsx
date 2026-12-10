import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import { LOOP_BACK_LABELS, LOOP_BACK_TARGETS, type Action, type LoopBackTarget, type ModalView } from "#shared/contract.ts";
import { splitPatch } from "./diff-view.ts";
import { activeTag, diffSummary, durationPills, NO_SPOTLIGHT, spotlightReducer } from "./final-review-state.ts";
import { PREVIEW_STATUS_TEXT, PreviewCommand, ResultPlaceholder } from "./review-preview.tsx";

type Act = (action: Action) => unknown;
type Review = Extract<ModalView, { kind: "review" }>;
export type ExpandedPreview = "prototype" | "end";

const MUTED = "text-[var(--muted-foreground)]";
const SMALL_BUTTON = `shrink-0 rounded-full quiet-box px-2.5 py-0.5 text-[11px] font-mono ${MUTED} hover:text-[var(--foreground)]`;
const FRAME = "h-[clamp(14rem,34vh,24rem)] group-data-[expanded=true]:h-[46dvh]";
const LIVE_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";

export function ReviewHeader({ modal }: { modal: Review }) {
    return (
        <header className={`review-strip hairline-b flex flex-wrap items-center justify-between gap-2 pb-3 text-[11px] font-mono ${MUTED}`}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span>Final Review</span>
                <span aria-hidden="true">·</span>
                <h2 className="min-w-0 wrap-anywhere font-semibold text-[var(--foreground)]">{modal.title}</h2>
                <span>({modal.designer})</span>
                <span>
                    · verified by <strong className="text-[var(--foreground)]">{modal.verifier}</strong>
                </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
                {durationPills(modal.durations).map((pill) => (
                    <span key={pill.label} className="duration-pill">
                        <span>{pill.label}</span>
                        <span>{pill.value}</span>
                    </span>
                ))}
                <span>v{modal.iteration}</span>
            </div>
        </header>
    );
}

function Beat({ number, label, actions, caption, children }: {
    number: number; label: string; actions?: ReactNode; caption: string; children: ReactNode;
}) {
    return (
        <article className="review-beat">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={`flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider ${MUTED}`}>
                    <span className="review-beat-number">{number}</span>
                    {label}
                </h3>
                {actions}
            </div>
            {children}
            <p className={`mt-auto text-[11px] font-mono ${MUTED}`}>{caption}</p>
        </article>
    );
}

function StageCard({ left, right, tag, children }: { left: string; right: string; tag: string | null; children: ReactNode }) {
    return (
        <div className="review-stage quiet-box rounded-xl p-3 space-y-2" data-spotlight={!!tag}>
            <div className={`flex items-center justify-between gap-2 text-[10.5px] font-mono ${MUTED}`}>
                <span className="truncate" title={left}>{left}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                    {tag && <span className="rounded-full px-1.5 border selected-fill">{tag}</span>}
                    {right}
                </span>
            </div>
            {children}
        </div>
    );
}

/** The mockup, told which requirement is highlighted so it can light the matching region. */
function PrototypeFrame({ html, title, tag, className }: { html: string; title: string; tag: string | null; className: string }) {
    const frame = useRef<HTMLIFrameElement>(null);
    const post = () => frame.current?.contentWindow?.postMessage({ type: "arbiter:spotlight", tag }, "*");
    useEffect(post, [tag]);
    return <iframe ref={frame} title={title} sandbox="allow-scripts" srcDoc={html} onLoad={post} className={`block w-full rounded-md border-0 bg-transparent ${className}`} />;
}

function QuietLine({ children }: { children: ReactNode }) {
    return <p className={`text-xs font-mono ${MUTED}`}>{children}</p>;
}

export function Triptych({ modal, act, expanded, setExpanded }: {
    modal: Review; act: Act; expanded: ExpandedPreview | null; setExpanded: (preview: ExpandedPreview | null) => void;
}) {
    const [spotlight, dispatch] = useReducer(spotlightReducer, NO_SPOTLIGHT);
    const tag = activeTag(spotlight);
    const preview = modal.preview;
    const liveUrl = preview?.liveUrl;
    const port = liveUrl && URL.canParse(liveUrl) ? new URL(liveUrl).port : "";
    const status = preview ? PREVIEW_STATUS_TEXT[preview.status] : "preview off";
    return (
        <section className="review-triptych" aria-label="Request, prototype, and built UI comparison">
            <Beat number={1} label="What you asked for" caption="Click a requirement to pin its spotlight across the prototype and built UI.">
                <blockquote className="review-quote quiet-box max-h-40 overflow-y-auto rounded-lg px-3 py-2.5 text-[13px] whitespace-pre-wrap wrap-anywhere">
                    {modal.request}
                </blockquote>
                <p className={`text-[10.5px] font-mono ${MUTED}`}>Locked intent · hover or click to trace</p>
                {modal.requirements.length === 0 ? (
                    <QuietLine>No separate requirements were listed for this run.</QuietLine>
                ) : (
                    <ul className="max-h-64 space-y-1.5 overflow-y-auto">
                        {modal.requirements.map((requirement) => (
                            <li key={requirement.tag}>
                                <button
                                    type="button"
                                    data-active={tag === requirement.tag}
                                    aria-pressed={spotlight.pinned === requirement.tag}
                                    onMouseEnter={() => dispatch({ type: "hover", tag: requirement.tag })}
                                    onMouseLeave={() => dispatch({ type: "leave" })}
                                    onClick={() => dispatch({ type: "click", tag: requirement.tag })}
                                    className="review-requirement quiet-box flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs"
                                >
                                    <span className="shrink-0 rounded-full quiet-box px-1.5 text-[10px] font-mono">{requirement.tag}</span>
                                    <span className="min-w-0 wrap-anywhere">{requirement.text}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </Beat>

            <Beat
                number={2}
                label="What the prototype looked like"
                caption="The mockup picked in Design Arena before implementation."
                actions={modal.protoHtml ? <button type="button" className={SMALL_BUTTON} onClick={() => setExpanded("prototype")}>Expand</button> : null}
            >
                <StageCard left={`concept · ${modal.protoName}`} right="Stage 2 pick" tag={tag}>
                    {modal.protoHtml
                        ? <PrototypeFrame html={modal.protoHtml} title={`${modal.protoName} concept`} tag={tag} className={FRAME} />
                        : <div className={FRAME}><QuietLine>No prototype preview for this run.</QuietLine></div>}
                </StageCard>
            </Beat>

            <Beat
                number={3}
                label="What the end UI looked like"
                caption="The feature branch running on a throwaway copy of your data."
                actions={
                    <div className="flex items-center gap-1.5">
                        <span role="status" className="rounded-full subtle-fill px-2 py-0.5 text-[10.5px] font-mono">
                            {status}{preview?.status === "running" && port ? ` · :${port}` : ""}
                        </span>
                        {liveUrl && <button type="button" className={SMALL_BUTTON} onClick={() => setExpanded("end")}>Expand</button>}
                    </div>
                }
            >
                <StageCard left={`built · branch ${modal.branch}`} right="live preview" tag={tag}>
                    {liveUrl
                        ? <iframe title="The feature branch running" src={liveUrl} sandbox={LIVE_SANDBOX} className={`block w-full rounded-md border-0 bg-white ${FRAME}`} />
                        : <div className={`overflow-auto ${FRAME}`}><ResultPlaceholder preview={preview} act={act} /></div>}
                </StageCard>
                {preview && <div className="min-w-0 wrap-anywhere"><PreviewCommand preview={preview} act={act} /></div>}
            </Beat>

            {expanded && (
                <PreviewDialog
                    title={expanded === "prototype" ? `Prototype · ${modal.protoName}` : `End UI · ${modal.branch}`}
                    close={() => setExpanded(null)}
                >
                    {expanded === "prototype" ? (
                        <PrototypeFrame html={modal.protoHtml} title={`${modal.protoName} large preview`} tag={tag} className="h-[min(76dvh,60rem)]" />
                    ) : liveUrl ? (
                        <iframe title="The feature branch running, large preview" src={liveUrl} sandbox={LIVE_SANDBOX} className="block h-[min(76dvh,60rem)] w-full rounded-md border-0 bg-white" />
                    ) : (
                        <ResultPlaceholder preview={preview} act={act} />
                    )}
                </PreviewDialog>
            )}
        </section>
    );
}

function PreviewDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current;
        dialog?.showModal();
        // Closing before it unmounts hands focus back to the Expand button.
        return () => dialog?.close();
    }, []);
    return (
        // biome-ignore lint/a11y/useKeyWithClickEvents: Esc is handled by the review card
        <dialog
            ref={ref}
            aria-label={title}
            onCancel={(event) => { event.preventDefault(); close(); }}
            onClick={(event) => { if (event.target === event.currentTarget) close(); }}
            className="modal-card m-auto max-h-[94dvh] w-[min(94vw,88rem)] max-w-none rounded-2xl p-0 text-[var(--foreground)] backdrop:bg-black/65 backdrop:backdrop-blur-xs"
        >
            <div className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-3 text-xs font-mono">
                    <h3 className="min-w-0 truncate font-semibold">{title}</h3>
                    <button type="button" className={SMALL_BUTTON} onClick={close}>Close (Esc)</button>
                </div>
                {children}
            </div>
        </dialog>
    );
}

/** What Pass would merge: the verifier's summary, with the changed files one click away. */
export function VerificationDrawer({ modal }: { modal: Review }) {
    const [open, setOpen] = useState(false);
    const [openFile, setOpenFile] = useState<string | null>(null);
    const files = modal.diff?.files ?? [];
    const sections = splitPatch(modal.diff?.patch ?? "");
    return (
        <section className="space-y-2 text-[11px] font-mono" aria-label="Verification">
            <div className="flex items-start justify-between gap-3">
                <div className={`min-w-0 max-h-24 overflow-y-auto whitespace-pre-line wrap-anywhere ${MUTED}`}>
                    <p className="text-[var(--foreground)]">{diffSummary(files)}</p>
                    {modal.summary && <p>{modal.summary}</p>}
                </div>
                <button type="button" aria-expanded={open} className={SMALL_BUTTON} onClick={() => setOpen(!open)}>
                    {open ? "Hide diff" : "Inspect diff"}
                </button>
            </div>
            {open && (files.length === 0 ? (
                <p className={MUTED}>No recorded changes. Check branch {modal.branch} before passing.</p>
            ) : (
                <div className="quiet-box max-h-[42dvh] group-data-[expanded=true]:max-h-[65dvh] space-y-1 overflow-y-auto rounded-lg p-2">
                    {files.map((file) => (
                        <div key={file.path}>
                            <button type="button" aria-expanded={openFile === file.path} onClick={() => setOpenFile(openFile === file.path ? null : file.path)} className="flex w-full items-baseline justify-between gap-2 rounded-md px-2 py-1 text-left hover:bg-[var(--border)]/40">
                                <span className="min-w-0 truncate" title={file.path}>
                                    <span className={`inline-block w-4 ${MUTED}`}>{file.status}</span>
                                    {file.path}
                                </span>
                                <span className={`shrink-0 ${MUTED}`}>+{file.additions} −{file.deletions}</span>
                            </button>
                            {openFile === file.path ? <PatchView text={sections.get(file.path) ?? ""} /> : null}
                        </div>
                    ))}
                    {modal.diff?.truncated ? <p className={`px-2 pt-1 ${MUTED}`}>diff cut for size; the full patch is on the branch</p> : null}
                </div>
            ))}
        </section>
    );
}

/** One file's hunks, monochrome like the rest of v16: additions bright, removals dim. */
function PatchView({ text }: { text: string }) {
    if (!text) return <p className={`px-2 py-1 ${MUTED}`}>no text diff (binary or cut)</p>;
    const lines = text.split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l));
    return (
        <pre className="mx-2 my-1 px-3 py-2 rounded-md bg-[var(--background)]/60 overflow-x-auto leading-relaxed">
            {lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
                <div key={i} className={l.startsWith("+") ? "text-[var(--foreground)]" : l.startsWith("-") ? `${MUTED} opacity-70` : l.startsWith("@@") ? `${MUTED} opacity-60 pt-1` : MUTED}>
                    {l || " "}
                </div>
            ))}
        </pre>
    );
}

/** The inline send-back form. The note is optional; leaving it empty still sends. */
export function SendBackComposer({ act, cancel }: { act: Act; cancel: () => void }) {
    const [target, setTarget] = useState<LoopBackTarget>("parallel");
    const [text, setText] = useState("");
    return (
        <form
            className="space-y-2.5 text-[11px] font-mono"
            onSubmit={(event) => {
                event.preventDefault();
                act({ type: "sendBack", target, chips: [], text });
            }}
        >
            <div className={`flex items-center justify-between gap-3 ${MUTED}`}>
                <span>Send back to Build or Design (notes are optional)</span>
                <button type="button" className={SMALL_BUTTON} onClick={cancel}>Cancel</button>
            </div>
            <textarea
                // biome-ignore lint/a11y/noAutofocus: opened by your click, ready to type
                autoFocus
                rows={3}
                aria-label="Revision feedback"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Optional note about what drifted between the request, prototype, and end UI…"
                className="quiet-box block w-full resize-y rounded-lg px-3 py-2 placeholder:text-[var(--muted-foreground)]"
            />
            <div className="flex flex-wrap items-center justify-end gap-3">
                <label className={`flex items-center gap-2 ${MUTED}`}>
                    Return to
                    <select value={target} onChange={(event) => setTarget(event.target.value as LoopBackTarget)} className="quiet-box rounded-lg px-2 py-1.5 text-[var(--foreground)]">
                        {LOOP_BACK_TARGETS.review.map((stage) => <option key={stage} value={stage}>{LOOP_BACK_LABELS[stage]}</option>)}
                    </select>
                </label>
                <button type="submit" className="rounded-full quiet-box px-4 py-2 text-xs">Send back</button>
            </div>
        </form>
    );
}

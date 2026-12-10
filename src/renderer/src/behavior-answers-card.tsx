import { Fragment, useEffect, useEffectEvent, useId, useMemo, useReducer, useRef, useState } from "react";
import type { Action, BehaviorVerdict, ModalView } from "#shared/contract.ts";
import { initialTriage, parseSummary, shouldAutoAdvance, toAnswers, triageCounts, triageReducer, validateSend, type TriageEvent } from "./behavior-answers.ts";

const verdictChoices = [
    { verdict: "agree", label: "Agree / True", shortcut: "1" },
    { verdict: "important", label: "Important", shortcut: "2" },
    { verdict: "notNeeded", label: "Not needed", shortcut: "3" },
    { verdict: "wrong", label: "Outright wrong", shortcut: "4" },
] as const;

const badgeLabels: Record<BehaviorVerdict, string> = {
    unreviewed: "Unreviewed",
    agree: "Agree / True",
    important: "Important",
    notNeeded: "Not needed",
    wrong: "Wrong",
};

const segmentColors: Record<BehaviorVerdict, string> = {
    unreviewed: "bg-[var(--border)]",
    agree: "bg-teal-400",
    important: "bg-emerald-400",
    notNeeded: "bg-sky-400",
    wrong: "bg-rose-400",
};

const quietButton = "quiet-box rounded-full px-3 py-1.5 disabled:opacity-40 disabled:cursor-default";
const sendButton = "selected-fill rounded-full px-4 py-2 font-medium disabled:opacity-40 disabled:cursor-default";

/** Build a sandboxed srcDoc for an item's X-Ray slice with bidirectional part-hover messaging. */
export function buildXraySrcDoc(html: string, channel: string, nonce: string): string {
    const safeHtml = html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<\/script>/gi, "");
    const script = `(function(){
var channel=${JSON.stringify(channel)};
var activeHover=null;
function partOf(node){
  var cur=node&&node.nodeType===3?node.parentElement:node;
  var el=cur&&cur.closest?cur.closest('[data-part]'):null;
  return el?el.getAttribute('data-part'):null;
}
function postHover(part){
  if(part===activeHover)return;
  activeHover=part;
  window.parent.postMessage({type:'xray-hover',channel:channel,part:part},'*');
}
function applyLit(part){
  var lit=part||null;
  var nodes=document.querySelectorAll('[data-part]');
  for(var i=0;i<nodes.length;i++){
    var n=nodes[i];
    n.classList.toggle('xray-lit',lit!==null&&n.getAttribute('data-part')===lit);
  }
}
document.addEventListener('mouseover',function(e){postHover(partOf(e.target));});
document.addEventListener('mouseout',function(e){postHover(partOf(e.relatedTarget));});
document.documentElement.addEventListener('mouseleave',function(){postHover(null);});
window.addEventListener('message',function(e){
  if(e.source!==window.parent)return;
  var data=e.data;
  if(!data||data.channel!==channel||data.type!=='xray-lit')return;
  applyLit(typeof data.part==='string'?data.part:null);
});
function reportHeight(){
  var h=document.body?document.body.scrollHeight:0;
  if(h>0)window.parent.postMessage({type:'xray-resize',channel:channel,height:h},'*');
}
if(typeof ResizeObserver!=='undefined'&&document.body){
  new ResizeObserver(reportHeight).observe(document.body);
}
window.addEventListener('load',reportHeight);
reportHeight();
})();`;

    return `<!doctype html><html><head><meta charset="utf-8">`
        + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">`
        + `<meta name="color-scheme" content="dark">`
        + `<style>*,*::before,*::after{box-sizing:border-box}`
        + `html,body{margin:0;padding:0;background:transparent;color:#f5f6fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,sans-serif}`
        + `body{display:flex;align-items:center;justify-content:center;min-height:100%;padding:8px}`
        + `[data-part]{cursor:pointer;transition:box-shadow 140ms ease,outline-color 140ms ease,border-color 140ms ease}`
        + `[data-part].xray-lit{outline:2px solid #22d3ee!important;outline-offset:2px;box-shadow:0 0 0 2px #22d3ee,0 0 18px rgba(34,211,238,0.35)!important}`
        + `</style></head><body>${safeHtml}<script nonce="${nonce}">${script}</script></body></html>`;
}

export function BehaviorAnswersCard({ modal, act }: {
    modal: Extract<ModalView, { kind: "behaviorAnswers" }>;
    act: (action: Action) => void | Promise<void>;
}) {
    const [state, dispatch] = useReducer(triageReducer, modal.items, initialTriage);
    const [sendError, setSendError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const [litPart, setLitPart] = useState<string | null>(null);
    const [xrayHeight, setXrayHeight] = useState(112);
    const submissionPending = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const card = useRef<HTMLElement>(null);
    const note = useRef<HTMLInputElement>(null);
    const xrayFrame = useRef<HTMLIFrameElement>(null);
    const noteErrorId = useId();
    const xrayChannel = useId();
    const xrayNonce = useMemo(
        () => (typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID().replace(/-/g, "")
            : Math.random().toString(36).slice(2)),
        [],
    );
    const { index, overview, fullSpec, sent } = state;
    const { agree, important, notNeeded, wrong, triaged, total } = triageCounts(state);
    const item = state.items[index];
    const verdict = state.verdicts[index];
    const showNote = verdict === "wrong" && !overview && !sent;
    const summaryText = item?.summary?.trim() ? item.summary : undefined;
    const summarySegments = useMemo(
        () => (summaryText ? parseSummary(summaryText) : []),
        [summaryText],
    );
    const xrayHtml = item?.xray?.html;
    const xraySrcDoc = useMemo(
        () => (xrayHtml !== undefined ? buildXraySrcDoc(xrayHtml, xrayChannel, xrayNonce) : undefined),
        [xrayHtml, xrayChannel, xrayNonce],
    );

    useEffect(() => () => clearTimeout(timer.current), []);
    useEffect(() => {
        if (showNote) note.current?.focus();
    }, [index, showNote]);
    useEffect(() => {
        setLitPart(null);
        setXrayHeight(112);
    }, [index, overview, sent]);

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== xrayFrame.current?.contentWindow) return;
            const data = event.data as { type?: unknown; channel?: unknown; part?: unknown; height?: unknown } | null;
            if (!data || data.channel !== xrayChannel) return;
            if (data.type === "xray-hover") {
                setLitPart(typeof data.part === "string" ? data.part : null);
            } else if (data.type === "xray-resize" && typeof data.height === "number" && Number.isFinite(data.height)) {
                setXrayHeight(Math.max(88, Math.min(320, Math.ceil(data.height))));
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [xrayChannel]);

    useEffect(() => {
        xrayFrame.current?.contentWindow?.postMessage(
            { type: "xray-lit", channel: xrayChannel, part: litPart },
            "*",
        );
    }, [litPart, xrayChannel]);

    function transition(event: TriageEvent) {
        if (submissionPending.current) return;
        clearTimeout(timer.current);
        dispatch(event);
        if (event.type === "verdict" || event.type === "reviewAgain") {
            setSendError(null);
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
            <section role="status" className="quiet-box mx-auto max-w-3xl space-y-3 rounded-xl p-5">
                <h2 className="font-medium">Answers sent</h2>
                <p className="text-sm">{triaged} of {total} items triaged</p>
                <p className="text-sm text-[var(--muted-foreground)]">
                    {agree} Agree / True · {important} Important · {notNeeded} Not needed · {wrong} Outright wrong
                </p>
                <div>
                    <button type="button" className={quietButton} onClick={() => transition({ type: "reviewAgain" })}>
                        Review again
                    </button>
                </div>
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
                    <div className="space-y-2.5 [overflow-wrap:anywhere]">
                        <h3 className="text-lg font-medium">{item.title}</h3>
                        {summaryText ? (
                            <>
                                <p className="text-sm leading-relaxed text-[var(--foreground)]/90">
                                    {summarySegments.map((segment, segIndex) => {
                                        if (!("part" in segment)) {
                                            return <Fragment key={segIndex}>{segment.text}</Fragment>;
                                        }
                                        const isLit = litPart === segment.part;
                                        return (
                                            <button
                                                key={`${segIndex}-${segment.part}`}
                                                type="button"
                                                data-part={segment.part}
                                                data-lit={isLit ? "true" : undefined}
                                                className={`mx-0.5 inline rounded-md border px-1.5 py-0.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400 ${
                                                    isLit
                                                        ? "border-cyan-400 bg-cyan-400 font-semibold text-[#0d0e12]"
                                                        : "border-cyan-400/35 bg-cyan-400/10 text-cyan-100 hover:border-cyan-400 hover:bg-cyan-400 hover:font-semibold hover:text-[#0d0e12]"
                                                }`}
                                                onMouseEnter={() => setLitPart(segment.part)}
                                                onMouseLeave={() => setLitPart((cur) => (cur === segment.part ? null : cur))}
                                                onFocus={() => setLitPart(segment.part)}
                                                onBlur={() => setLitPart((cur) => (cur === segment.part ? null : cur))}
                                            >
                                                {segment.text}
                                            </button>
                                        );
                                    })}
                                </p>
                                <div className="flex flex-col items-start gap-2">
                                    <button
                                        type="button"
                                        aria-expanded={fullSpec}
                                        className="border-b border-dashed border-[var(--muted-foreground)]/45 font-mono text-xs text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
                                        onClick={() => transition({ type: "toggleFullSpec" })}
                                    >
                                        {fullSpec ? "Hide full spec paragraph" : "Show full spec paragraph"}
                                    </button>
                                    {fullSpec && (
                                        <div className="quiet-box w-full whitespace-pre-wrap rounded-lg p-3 text-xs leading-relaxed text-[var(--muted-foreground)]">
                                            {item.description}
                                        </div>
                                    )}
                                </div>
                            </>
                        ) : (
                            <p className="whitespace-pre-wrap text-sm text-[var(--muted-foreground)]">{item.description}</p>
                        )}
                    </div>

                    {item.xray && xraySrcDoc && (
                        <div className="space-y-2.5 rounded-xl border border-dashed border-cyan-400/40 bg-[var(--background)] p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-cyan-300">
                                <span>1:1 UI X-RAY · {item.xray.scope}</span>
                                <span className="text-cyan-300/80">Hover highlighted text or UI part</span>
                            </div>
                            <iframe
                                key={item.id}
                                ref={xrayFrame}
                                title={`UI X-Ray: ${item.xray.scope}`}
                                sandbox="allow-scripts"
                                srcDoc={xraySrcDoc}
                                style={{ height: `${xrayHeight}px` }}
                                className="block w-full border-0 bg-transparent"
                                onLoad={() => {
                                    xrayFrame.current?.contentWindow?.postMessage(
                                        { type: "xray-lit", channel: xrayChannel, part: litPart },
                                        "*",
                                    );
                                }}
                            />
                        </div>
                    )}

                    <div role="group" aria-label="Verdict" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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
                                <span>{choice.label}</span>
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
                <p className="text-[var(--muted-foreground)]">{agree} agree · {important} important · {notNeeded} not needed · {wrong} wrong</p>
                <button type="button" className={sendButton} disabled={sending} onClick={() => void send()}>
                    {sending ? "Sending…" : "Send answers"}
                </button>
            </footer>
            {sendError && <p role="alert" className="text-sm text-rose-300">{sendError}</p>}
        </section>
    );
}

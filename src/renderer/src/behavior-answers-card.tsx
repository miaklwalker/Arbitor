import { Fragment, useEffect, useEffectEvent, useId, useMemo, useReducer, useRef, useState } from "react";
import type { Action, BehaviorVerdict, ModalView } from "#shared/contract.ts";
import { initialTriage, parseSummary, shouldAutoAdvance, targetedCount, toAnswers, triageCounts, triageReducer, validateSend, type TriageEvent } from "./behavior-answers.ts";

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

/** Build a sandboxed srcDoc for an item's X-Ray slice with part targeting and hover messaging. */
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
document.addEventListener('click',function(e){
  var part=partOf(e.target);
  if(part===null)return;
  e.preventDefault();
  window.parent.postMessage({type:'xray-click',channel:channel,part:part},'*');
},true);
document.documentElement.addEventListener('mouseleave',function(){postHover(null);});
window.addEventListener('message',function(e){
  if(e.source!==window.parent)return;
  var data=e.data;
  if(!data||data.channel!==channel)return;
  if(data.type==='xray-lit')applyLit(typeof data.part==='string'?data.part:null);
  if(data.type==='xray-targets'&&Array.isArray(data.parts)){
    var nodes=document.querySelectorAll('[data-part]');
    for(var i=0;i<nodes.length;i++){
      var n=nodes[i];
      n.classList.toggle('xray-targeted',data.parts.includes(n.getAttribute('data-part')));
    }
  }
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
        + `[data-part].xray-targeted{outline:2px solid #fb7185!important;outline-offset:2px}[data-part].xray-targeted.xray-lit{box-shadow:0 0 0 4px #22d3ee,0 0 18px rgba(34,211,238,0.35)!important}`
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
    const pendingFocus = useRef<{ index: number; part: string } | null>(null);
    const dock = useRef<HTMLDivElement>(null);
    const xrayFrame = useRef<HTMLIFrameElement>(null);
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
    const targets = state.targets[index];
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
        const focus = pendingFocus.current;
        pendingFocus.current = null;
        if (focus?.index !== index) return;
        const inputs = dock.current?.querySelectorAll<HTMLInputElement>("input");
        Array.from(inputs ?? []).find((input) => input.dataset.dockInput === focus.part)?.focus();
    }, [index, targets]);
    useEffect(() => {
        setLitPart(null);
        setXrayHeight(112);
    }, [index, overview, sent]);

    const onXrayClick = useEffectEvent((part: string) => {
        toggleTarget(part);
    });

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== xrayFrame.current?.contentWindow) return;
            const data = event.data as { type?: unknown; channel?: unknown; part?: unknown; height?: unknown } | null;
            if (!data || data.channel !== xrayChannel) return;
            if (data.type === "xray-hover") {
                setLitPart(typeof data.part === "string" ? data.part : null);
            } else if (data.type === "xray-click" && typeof data.part === "string") {
                onXrayClick(data.part);
            } else if (data.type === "xray-resize" && typeof data.height === "number" && Number.isFinite(data.height)) {
                setXrayHeight(Math.max(88, Math.min(320, Math.ceil(data.height))));
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [xrayChannel]);

    function syncXray() {
        const frame = xrayFrame.current?.contentWindow;
        frame?.postMessage(
            { type: "xray-lit", channel: xrayChannel, part: litPart },
            "*",
        );
        frame?.postMessage(
            { type: "xray-targets", channel: xrayChannel, parts: targets?.map(({ part }) => part) ?? [] },
            "*",
        );
    }

    const syncXrayEffect = useEffectEvent(syncXray);
    useEffect(() => {
        syncXrayEffect();
    }, [litPart, targets, xrayChannel]);

    function toggleTarget(part: string) {
        if (submissionPending.current) return;
        pendingFocus.current = targets?.some((target) => target.part === part) ? null : { index, part };
        transition({ type: "toggleTarget", part });
    }

    function transition(event: TriageEvent) {
        if (submissionPending.current) return;
        clearTimeout(timer.current);
        dispatch(event);
        if (event.type === "verdict" || event.type === "toggleTarget" || event.type === "reviewAgain") {
            setSendError(null);
        }
        if (shouldAutoAdvance(state, event)) {
            timer.current = setTimeout(() => dispatch({ type: "next" }), 220);
        }
    }

    const onShortcut = useEffectEvent((event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
            || !item || sent || submissionPending.current || card.current?.closest("[inert], .scrim-hidden")) return;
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
                        const count = targetedCount(state, i);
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
                                        {count > 0 ? `${count} targeted · ` : ""}{badgeLabels[status]}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ol>
            ) : (
                <article className="quiet-box @container space-y-4 rounded-xl p-4 sm:p-5">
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
                                        const { part } = segment;
                                        const isLit = litPart === part;
                                        const isTargeted = targets?.some((target) => target.part === part);
                                        return (
                                            <button
                                                key={`${segIndex}-${segment.part}`}
                                                type="button"
                                                data-part={part}
                                                data-lit={isLit ? "true" : undefined}
                                                aria-pressed={isTargeted}
                                                disabled={sending}
                                                className={`mx-0.5 inline rounded-md border px-1.5 py-0.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400 ${
                                                    isTargeted
                                                        ? isLit ? "border-rose-400 bg-rose-400 text-[var(--background)]" : "border-rose-400/80 bg-rose-400/15 text-rose-100"
                                                        : isLit ? "border-cyan-400 bg-cyan-400 text-[var(--background)]" : "border-cyan-400/35 bg-cyan-400/10 text-cyan-100"
                                                }`}
                                                onMouseEnter={() => setLitPart(part)}
                                                onMouseLeave={() => setLitPart((cur) => cur === part ? null : cur)}
                                                onClick={() => toggleTarget(part)}
                                            >
                                                {isTargeted && <span aria-hidden="true" className="mr-1 inline-block size-1.5 rounded-full bg-current" />}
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

                    <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--background)]">
                        {item.xray && xraySrcDoc && (
                            <div className="space-y-2.5 border-b border-[var(--border)] p-3.5">
                                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-cyan-300">
                                    <span>1:1 UI X-RAY · {item.xray.scope}</span>
                                    <span className="text-cyan-300/80">Click any phrase or UI part to dock it below</span>
                                </div>
                                <iframe
                                    key={item.id}
                                    ref={xrayFrame}
                                    title={`UI X-Ray: ${item.xray.scope}`}
                                    sandbox="allow-scripts"
                                    srcDoc={xraySrcDoc}
                                    style={{ height: `${xrayHeight}px` }}
                                    className="block w-full border-0 bg-transparent"
                                    onLoad={syncXray}
                                />
                            </div>
                        )}
                        <div ref={dock} role="group" aria-label="Pointed elements dock" className="space-y-2 bg-[var(--card)]/60 p-3">
                            {!targets?.length ? (
                                <p className="text-xs text-[var(--muted-foreground)]">
                                    No elements pointed at yet — click a highlighted phrase or X-Ray part to mark what’s wrong without typing.
                                </p>
                            ) : (
                                <>
                                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                                        <span className="text-rose-300">Pointed elements ({targets.length})</span>
                                        <span className="text-[var(--muted-foreground)]">
                                            Notes optional{verdict === "wrong" && " · Verdict set to Wrong"}
                                        </span>
                                    </div>
                                    {targets.map(({ part, phrase, note }) => (
                                        <div
                                            key={part}
                                            className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border px-2 py-1.5 @min-[34rem]:grid-cols-[auto_minmax(0,1fr)_auto] ${
                                                litPart === part ? "border-rose-400 bg-rose-400/10" : "border-rose-400/35 bg-[var(--background)]"
                                            }`}
                                            onMouseEnter={() => setLitPart(part)}
                                            onMouseLeave={() => setLitPart((cur) => cur === part ? null : cur)}
                                        >
                                            <span className="col-start-1 row-start-1 inline-flex items-center gap-1.5 justify-self-start rounded-md bg-rose-400/15 px-2 py-1 font-mono text-[11px] text-rose-100 [overflow-wrap:anywhere]">
                                                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-rose-400" />
                                                <span>{part}</span>
                                            </span>
                                            <input
                                                type="text"
                                                data-dock-input={part}
                                                aria-label={`Optional note about “${phrase}”`}
                                                placeholder={`Optional note about “${phrase}”…`}
                                                value={note}
                                                readOnly={sending}
                                                className="col-span-full row-start-2 w-full min-w-0 rounded-md border border-transparent border-b-[var(--border)] px-2 py-1 text-xs focus:border-rose-400/60 focus:outline-none @min-[34rem]:col-[2/span_1] @min-[34rem]:row-start-1"
                                                onChange={(event) => transition({ type: "targetNote", part, text: event.target.value })}
                                                onKeyDown={(event) => {
                                                    if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                                                    event.preventDefault();
                                                    event.currentTarget.blur();
                                                }}
                                            />
                                            <button
                                                type="button"
                                                aria-label={`Remove ${part}`}
                                                disabled={sending}
                                                className="col-start-2 row-start-1 rounded-md px-2 text-[var(--muted-foreground)] hover:bg-rose-400/15 hover:text-rose-100 @min-[34rem]:col-start-3"
                                                onClick={() => {
                                                    setLitPart((cur) => cur === part ? null : cur);
                                                    toggleTarget(part);
                                                }}
                                            >
                                                ×
                                            </button>
                                        </div>
                                    ))}
                                </>
                            )}
                        </div>
                    </div>

                    <div role="group" aria-label="Verdict" className="grid grid-cols-2 gap-2 @min-[35rem]:grid-cols-4">
                        {verdictChoices.map((choice) => (
                            <button
                                key={choice.verdict}
                                type="button"
                                aria-pressed={verdict === choice.verdict}
                                aria-keyshortcuts={choice.shortcut}
                                className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm ${
                                    verdict === choice.verdict && choice.verdict === "wrong"
                                        ? "border border-rose-400 bg-rose-400 font-medium text-[var(--background)]"
                                        : verdict === choice.verdict ? "quiet-box selected-fill" : "quiet-box"
                                }`}
                                disabled={sending}
                                onClick={() => transition({ type: "verdict", verdict: choice.verdict })}
                            >
                                <span>{choice.label}</span>
                                <kbd aria-hidden="true" className="rounded border border-current/25 px-1.5 text-xs">{choice.shortcut}</kbd>
                            </button>
                        ))}
                    </div>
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

import { useChat } from "@tanstack/ai-react";
import { useEffect, useRef, useState } from "react";
import type { AgentRunRef, Fault, RunSummary, VerifyRound, VerifyState } from "#shared/contract.ts";
import { inspectConnection } from "./agent-streams.tsx";
import { formatDuration, formatRunElapsed, heldElapsedMs, type HoldInterval } from "./run-duration.ts";
import { VerifyScorecard } from "./verify-scorecard.tsx";

/**
 * Click a lit node on the canvas → its agent runs, live or past: the model's
 * thinking, its tool calls with their results, and what it answered. Each run is
 * replayed through a TanStack AI `useChat`, so this is exactly what devtools sees.
 */

const STAGE_OF: Record<string, string> = { d: "Design", s: "Behavior", p: "Build & Test", v: "Verify" };

function runElapsedLabel(run: RunSummary, now: number, nodeId: string, holds: ReadonlyArray<HoldInterval>): string | null {
    if (run.active) {
        return formatDuration(heldElapsedMs(run.startedAt, now, run.nodeId === nodeId ? holds : []));
    }
    return formatRunElapsed(run, now);
}

export function RunInspector({
    listRuns = window.arbiter.listRuns,
    nodeId,
    featureId,
    liveRuns,
    verify,
    now: externalNow,
    holds = [],
    close,
}: {
    listRuns?: typeof window.arbiter.listRuns;
    nodeId: string;
    /** Another feature's runs (a background job that outlived it); defaults to the current one. */
    featureId?: string;
    liveRuns: AgentRunRef[];
    verify?: VerifyState;
    now?: number;
    holds?: ReadonlyArray<HoldInterval>;
    close: () => void;
}) {
    const [runs, setRuns] = useState<RunSummary[]>([]);
    const [picked, setPicked] = useState<string | null>(null);
    const [internalNow, setInternalNow] = useState(() => Date.now());
    const now = externalNow ?? internalNow;
    const hasActiveRun = runs.some((r) => r.active);
    // Refetch whenever the set of live runs changes (a run started or ended).
    const liveKey = liveRuns.map((r) => `${r.runId}:${r.active}`).join(",");
    // biome-ignore lint/correctness/useExhaustiveDependencies: liveKey is the refresh signal
    useEffect(() => {
        let alive = true;
        void listRuns(nodeId, featureId).then((r) => alive && setRuns(r));
        return () => {
            alive = false;
        };
    }, [listRuns, nodeId, featureId, liveKey]);
    useEffect(() => setPicked(null), [nodeId]);
    useEffect(() => {
        if (externalNow !== undefined || !hasActiveRun) return;
        setInternalNow(Date.now());
        const interval = setInterval(() => setInternalNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [externalNow, hasActiveRun]);

    const own = runs.filter((r) => r.nodeId === nodeId);
    const run = runs.find((r) => r.runId === picked) ?? own[own.length - 1] ?? runs[runs.length - 1];
    const liveMatch = liveRuns.find((r) => r.nodeId === nodeId);
    const scorecardRun: Pick<RunSummary, "label" | "active" | "startedAt" | "endedAt"> | undefined =
        run ??
        (liveMatch?.startedAt !== undefined
            ? { label: liveMatch.label, active: liveMatch.active, startedAt: liveMatch.startedAt, endedAt: null }
            : undefined);
    const scorecardHolds = run ? (run.nodeId === nodeId ? holds : []) : holds;
    const stage = STAGE_OF[nodeId.split("_")[0] ?? ""] ?? "Agent";
    const model = run?.label.split(" · ")[0] ?? "";

    return (
        <aside className="absolute top-12 right-4 sm:right-6 bottom-4 w-[min(460px,calc(100%-2rem))] modal-card rounded-2xl flex flex-col z-10 overflow-hidden">
            <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5 text-xs font-mono border-b border-[var(--border)]">
                <span>
                    <strong>{stage}</strong>
                    {model ? <span className="text-[var(--muted-foreground)]"> · {model}</span> : null}
                </span>
                <button type="button" onClick={close} className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                    ✕
                </button>
            </div>
            {nodeId.startsWith("v_") && verify ? (
                verify.spec ? (
                    <div className="max-h-[55%] overflow-y-auto shrink-0 border-b border-[var(--border)]">
                        <VerifyScorecard
                            verify={verify}
                            run={scorecardRun ?? null}
                            now={now}
                            holds={scorecardHolds}
                            {...(!scorecardRun && liveMatch ? { model: liveMatch.label.split(" · ")[0] } : {})}
                        />
                    </div>
                ) : verify.rounds.length > 0 ? (
                    <VerifyHistory verify={verify} />
                ) : null
            ) : null}
            {runs.length > 1 ? (
                <div className="flex flex-wrap gap-1.5 px-4 py-2.5 border-b border-[var(--border)] font-mono text-[11px]">
                    {runs.map((r, i) => {
                        const isSelected = r.runId === run?.runId;
                        return (
                            <button
                                key={r.runId}
                                type="button"
                                aria-pressed={isSelected}
                                onClick={() => setPicked(r.runId)}
                                className={`inline-flex overflow-hidden rounded-full quiet-box ${isSelected ? "selected-fill font-medium" : "text-[var(--foreground)]"}`}
                            >
                                <span className="px-2.5 py-0.5">
                                    {r.active ? (
                                        r.nodeId === nodeId && holds.some((h) => h.end === null) ? (
                                            <span className="inline-block w-1.5 h-1.5 rounded-full border border-current mr-1.5 align-middle" />
                                        ) : (
                                            <span className="inline-block w-1.5 h-1.5 rounded-full bg-current mr-1.5 align-middle motion-safe:animate-pulse" />
                                        )
                                    ) : null}
                                    {r.label.split(" · ")[1] ?? r.label} {roundOf(runs, i)}
                                </span>
                                <time
                                    className={`whitespace-nowrap border-l border-[color-mix(in_srgb,currentColor_20%,transparent)] px-2 py-0.5 tabular-nums ${r.active ? "bg-[color-mix(in_srgb,currentColor_14%,transparent)] font-bold" : "bg-[color-mix(in_srgb,currentColor_7%,transparent)]"}`}
                                >
                                    {runElapsedLabel(r, now, nodeId, holds) ?? "—"}
                                </time>
                            </button>
                        );
                    })}
                </div>
            ) : null}
            {run ? (
                <RunTranscript key={run.runId} run={run} now={now} holds={run.nodeId === nodeId ? holds : []} />
            ) : (
                <p className="px-4 py-6 text-xs font-mono text-[var(--muted-foreground)]">no agent runs on this node yet</p>
            )}
        </aside>
    );
}

const FAULT_ROUTE: Record<Fault, string> = {
    code: "code → back to the builder",
    test: "test → back to the test writer",
    design: "design → back to the designer",
    spec: "spec → asked you",
};

/** The verify loop at a glance: each round's verdict and where its findings went. Newest first. */
function VerifyHistory({ verify }: { verify: VerifyState }) {
    const [open, setOpen] = useState<string | null>(null);
    const rounds = [...verify.rounds].reverse();
    const fixing = verify.tasks.filter((t) => t.fixing.length > 0);
    return (
        <div className="px-4 py-3 border-b border-[var(--border)] space-y-2 max-h-[45%] overflow-y-auto text-xs">
            {verify.tasks.map((t) =>
                t.round > 0 ? (
                    <div key={t.taskId} className="flex items-baseline justify-between font-mono text-[11px]">
                        <span className="truncate">{t.title}</span>
                        <span className="shrink-0 text-[var(--muted-foreground)]">
                            {t.status === "done" ? "passed" : t.fixing.length ? `fixing ${t.fixing.join(" + ")}` : t.status === "verifying" ? "verifying" : t.status}
                            {" · "}round {t.round}/{t.maxRounds}
                        </span>
                    </div>
                ) : null,
            )}
            {fixing.length === 0 && verify.tasks.every((t) => t.round === 0) ? null : <div className="border-t border-[var(--border)]" />}
            {rounds.map((r) => (
                <RoundRow key={`${r.taskId}-${r.round}`} round={r} open={open === `${r.taskId}-${r.round}`} toggle={() => setOpen((o) => (o === `${r.taskId}-${r.round}` ? null : `${r.taskId}-${r.round}`))} />
            ))}
        </div>
    );
}

function RoundRow({ round, open, toggle }: { round: VerifyRound; open: boolean; toggle: () => void }) {
    const byFault = (["code", "test", "design", "spec"] as const).map((fault) => ({ fault, notes: round.findings.filter((f) => f.fault === fault) })).filter((g) => g.notes.length);
    return (
        <div className="rounded-xl quiet-box px-3 py-2">
            <button type="button" onClick={toggle} className="w-full flex items-baseline justify-between gap-2 text-left font-mono text-[11px]">
                <span className="truncate">
                    <span className={round.verdict === "pass" ? "text-[var(--foreground)]" : "text-[var(--muted-foreground)]"}>{round.verdict === "pass" ? "✓ passed" : "↺ sent back"}</span>
                    <span className="text-[var(--muted-foreground)]">
                        {" · "}
                        {round.taskTitle} · round {round.round}
                    </span>
                </span>
                <span className="shrink-0 text-[var(--muted-foreground)]">{byFault.map((g) => `${g.notes.length} ${g.fault}`).join(" · ")}</span>
            </button>
            {open ? (
                <div className="mt-2 space-y-2">
                    {round.summary ? <p className="leading-relaxed text-[var(--muted-foreground)]">{round.summary}</p> : null}
                    {byFault.map((g) => (
                        <div key={g.fault}>
                            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-1">{FAULT_ROUTE[g.fault]}</div>
                            <ul className="space-y-1.5">
                                {g.notes.map((n) => (
                                    <li key={`${n.nodeId ?? ""}:${n.note}`} className="leading-relaxed">
                                        {n.nodeId ? <span className="font-mono text-[10px] text-[var(--muted-foreground)] mr-1.5">[{n.nodeId}]</span> : null}
                                        {n.note}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

/** "#2" when the same agent ran more than once (approval resumes, verify loops). */
function roundOf(runs: RunSummary[], i: number): string {
    const label = runs[i]?.label;
    const n = runs.slice(0, i + 1).filter((r) => r.label === label).length;
    return n > 1 ? `#${n}` : "";
}

type Part = { type: string; [k: string]: unknown };

function RunTranscript({ run, now, holds }: { run: RunSummary; now: number; holds: ReadonlyArray<HoldInterval> }) {
    const { messages } = useChat({ threadId: `${run.threadId}#${run.runId}`, persistence: true, connection: inspectConnection });
    const scroller = useRef<HTMLDivElement>(null);
    const stick = useRef(true);
    const parts = messages.filter((m) => m.role !== "user").flatMap((m) => m.parts as Part[]);
    const results = new Map(parts.filter((p) => p.type === "tool-result").map((p) => [String(p.toolCallId), p]));

    // Follow a live run unless the reader scrolled up.
    // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on every new part
    useEffect(() => {
        const el = scroller.current;
        if (el && stick.current) el.scrollTop = el.scrollHeight;
    }, [messages]);

    return (
        <div
            ref={scroller}
            onScroll={(e) => {
                const el = e.currentTarget;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
            className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5 text-xs"
        >
            <div className="font-mono text-[11px] text-[var(--muted-foreground)] tabular-nums">
                {run.label} · {new Date(run.startedAt).toLocaleTimeString()}
                {run.active ? ` · live · ${formatDuration(heldElapsedMs(run.startedAt, now, holds))}` : ` · ${formatRunElapsed(run, now) ?? "interrupted"}`}
            </div>
            {parts.length === 0 ? <p className="font-mono text-[var(--muted-foreground)]">{run.active ? "waiting for the model…" : "nothing was recorded"}</p> : null}
            {parts.map((p, i) => {
                const key = `${p.type}-${i}`;
                switch (p.type) {
                    case "thinking":
                        return <Thinking key={key} text={String(p.content ?? "")} />;
                    case "text":
                        return String(p.content ?? "").trim() ? <Collapsible key={key} text={String(p.content)} className="leading-relaxed" /> : null;
                    case "tool-call":
                        return <ToolCall key={key} call={p} result={results.get(String(p.id))} />;
                    case "activity":
                        return <Activity key={key} part={p} />;
                    default:
                        return null;
                }
            })}
            {run.active && parts.length > 0 ? (
                // Models can go quiet for a minute or more (writing a long final answer); show it's alive.
                <p className="font-mono text-[11px] text-[var(--muted-foreground)] animate-pulse">working…</p>
            ) : null}
        </div>
    );
}

function Thinking({ text }: { text: string }) {
    if (!text.trim()) return null;
    return (
        <div className="border-l border-[var(--border)] pl-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-1">thinking</div>
            <Collapsible text={text} className="italic text-[var(--muted-foreground)] leading-relaxed" />
        </div>
    );
}

function ToolCall({ call, result }: { call: Part; result: Part | undefined }) {
    const [open, setOpen] = useState(false);
    const input = (call.input as Record<string, unknown> | undefined) ?? parseArgs(String(call.arguments ?? ""));
    const output = result ? contentText(result.content) : call.output !== undefined ? contentText(call.output) : "";
    const failed = result?.state === "error" || Boolean(result?.error);
    const state = String(call.state ?? "");
    return (
        <div className="rounded-xl quiet-box px-3 py-2 font-mono text-[11px]">
            <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-baseline justify-between gap-2 text-left">
                <span className="truncate">
                    <span className="text-[var(--foreground)]">{String(call.name ?? "tool")}</span>
                    <span className="text-[var(--muted-foreground)]"> {summarize(input)}</span>
                </span>
                <span className={`shrink-0 ${failed ? "text-[var(--foreground)]" : "text-[var(--muted-foreground)]"}`}>
                    {failed ? "failed" : result || call.output !== undefined ? "done" : state.includes("approval") ? "awaiting approval" : "running…"}
                </span>
            </button>
            {open ? (
                <div className="mt-2 space-y-2">
                    <pre className="whitespace-pre-wrap break-words text-[var(--muted-foreground)] max-h-60 overflow-y-auto">{JSON.stringify(input, null, 2)}</pre>
                    {output ? <pre className="whitespace-pre-wrap break-words max-h-72 overflow-y-auto border-t border-[var(--border)] pt-2">{output}</pre> : null}
                    {result?.error ? <pre className="whitespace-pre-wrap break-words">{String(result.error)}</pre> : null}
                </div>
            ) : null}
        </div>
    );
}

function Activity({ part }: { part: Part }) {
    const content = (part.content ?? {}) as { title?: string; status?: string };
    if (!content.title) return null;
    return (
        <div className="font-mono text-[11px] text-[var(--muted-foreground)]">
            permission · {content.title} · {content.status ?? "pending"}
        </div>
    );
}

/** Long text folds to a few lines with "show all" (structured answers can be whole HTML pages). */
function Collapsible({ text, className }: { text: string; className?: string }) {
    const [open, setOpen] = useState(false);
    const long = text.length > 900;
    return (
        <div>
            <p className={`whitespace-pre-wrap break-words ${className ?? ""}`}>{long && !open ? `${text.slice(0, 900)}…` : text}</p>
            {long ? (
                <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 font-mono text-[11px] text-[var(--muted-foreground)] underline hover:text-[var(--foreground)]">
                    {open ? "show less" : "show all"}
                </button>
            ) : null}
        </div>
    );
}

function parseArgs(raw: string): Record<string, unknown> {
    try {
        const v = JSON.parse(raw) as unknown;
        return v && typeof v === "object" ? (v as Record<string, unknown>) : { value: v };
    } catch {
        return raw ? { arguments: raw } : {};
    }
}

/** The one argument that says what a tool call did: a command, a path, a pattern. */
function summarize(input: Record<string, unknown>): string {
    for (const k of ["command", "file_path", "path", "pattern", "url", "query", "description"]) {
        const v = input[k];
        if (typeof v === "string" && v) return v.length > 80 ? `${v.slice(0, 80)}…` : v;
    }
    const first = Object.values(input).find((v) => typeof v === "string") as string | undefined;
    return first ? (first.length > 80 ? `${first.slice(0, 80)}…` : first) : "";
}

function contentText(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map((c) => (typeof c === "object" && c && "text" in c ? String((c as { text: unknown }).text) : JSON.stringify(c))).join("\n");
    return content === undefined ? "" : JSON.stringify(content, null, 2);
}


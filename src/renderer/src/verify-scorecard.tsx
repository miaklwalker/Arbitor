import { useEffect, useState } from "react";
import type { RunSummary, VerifyRound, VerifyState } from "#shared/contract.ts";
import { formatDuration, formatRunElapsed, heldElapsedMs, type HoldInterval } from "./run-duration.ts";
import { type CheckState, verifyScorecard } from "./verify-scorecard.ts";

export interface VerifyScorecardProps {
    verify: VerifyState;
    run?: Pick<RunSummary, "label" | "active" | "startedAt" | "endedAt"> | null;
    now?: number;
    holds?: ReadonlyArray<HoldInterval>;
    model?: string;
    durationMs?: number;
}

const MARKER_GLYPH: Record<CheckState, string> = {
    passed: "✓",
    failed: "✕",
    checking: "",
    waiting: "",
};

function latestVerifier(rounds: VerifyRound[]): string {
    let best: VerifyRound | undefined;
    for (const r of rounds) {
        if (!best || r.at >= best.at) best = r;
    }
    return best?.verifier ?? "";
}

function StatusMarker({ state, column = false }: { state: CheckState; column?: boolean }) {
    const anim = state === "checking" ? "motion-safe:animate-pulse animate-pulse" : "";
    return (
        <span
            className={`verify-scorecard-marker is-${state}${column ? " is-col" : ""} ${anim}`.trim()}
            title={state}
            aria-label={state}
        >
            {MARKER_GLYPH[state]}
        </span>
    );
}

/** Displays the Verify Scorecard inside the Verify inspector or standalone. */
export function VerifyScorecard({ verify, run, now: externalNow, holds = [], model, durationMs }: VerifyScorecardProps) {
    const scorecard = verifyScorecard(verify);
    const [openRows, setOpenRows] = useState<Record<number, boolean>>({});
    const [internalNow, setInternalNow] = useState(() => Date.now());

    useEffect(() => {
        if (externalNow !== undefined || !run?.active) return;
        setInternalNow(Date.now());
        const interval = setInterval(() => setInternalNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [externalNow, run?.active]);

    if (!scorecard) return null;

    const currentNow = externalNow ?? internalNow;
    const verifierModel = model ?? (run?.label.split(" · ")[0] || latestVerifier(verify.rounds));

    let durationText = "—";
    if (durationMs !== undefined) {
        durationText = formatDuration(durationMs);
    } else if (run) {
        if (run.active) {
            durationText = formatDuration(heldElapsedMs(run.startedAt, currentNow, holds));
        } else {
            durationText = formatRunElapsed(run, currentNow) ?? "—";
        }
    }

    const toggleRow = (index: number) => {
        setOpenRows((prev) => ({ ...prev, [index]: !prev[index] }));
    };

    const specLabel = scorecard.title ? `Spec · ${scorecard.title}` : "Spec";

    return (
        <section className="verify-scorecard text-xs">
            <div className="verify-scorecard-sec flex items-center justify-between gap-2.5 font-mono text-xs">
                <span className="min-w-0 truncate">
                    <strong>Verify</strong>
                    {verifierModel ? <span className="text-[var(--muted-foreground)]"> · {verifierModel}</span> : null}
                </span>
                <span className="duration-pill shrink-0 font-mono text-[11px] tabular-nums">
                    <span>
                        Round {scorecard.round}/{scorecard.maxRounds}
                    </span>
                    <span>{durationText}</span>
                </span>
            </div>

            <div className="verify-scorecard-sec">
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <div className="text-2xl font-semibold leading-tight tracking-tight text-[var(--foreground)]">
                            {scorecard.scoreLabel}
                        </div>
                        {scorecard.outcome ? (
                            <div className="mt-1 text-xs text-[var(--muted-foreground)]">{scorecard.outcome}</div>
                        ) : null}
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px] leading-relaxed text-[var(--muted-foreground)] tabular-nums">
                        <div>{scorecard.buildLabel}</div>
                        <div>{scorecard.codeLabel}</div>
                    </div>
                </div>
                <div className="verify-scorecard-bar" aria-hidden="true">
                    {scorecard.segments.map((state, index) => (
                        <i key={index} className={`verify-scorecard-seg is-${state}`} data-state={state} />
                    ))}
                </div>
            </div>

            <div className="verify-scorecard-sec">
                <details className="verify-scorecard-spec">
                    <summary className="verify-scorecard-spec-summary font-mono text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                        {specLabel}
                    </summary>
                    <div className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--foreground)]">
                        {scorecard.specText}
                    </div>
                </details>
            </div>

            {scorecard.rows.length > 0 ? (
                <div>
                    <div className="verify-scorecard-cols font-mono text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
                        <span aria-hidden="true" />
                        <span>Behavior</span>
                        <span className="text-center">Build</span>
                        <span className="text-center">Code</span>
                    </div>
                    {scorecard.rows.map((row, index) => {
                        const isOpen = Boolean(openRows[index]);
                        return (
                            <div key={index} className="verify-scorecard-row">
                                <button
                                    type="button"
                                    aria-expanded={isOpen}
                                    onClick={() => toggleRow(index)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            toggleRow(index);
                                        }
                                    }}
                                    onKeyUp={(e) => {
                                        if (e.key === " ") {
                                            e.preventDefault();
                                        }
                                    }}
                                    className="verify-scorecard-row-btn"
                                >
                                    <StatusMarker state={row.overall} />
                                    <span className="min-w-0 break-words leading-snug text-[var(--foreground)]">{row.text}</span>
                                    <StatusMarker state={row.build} column />
                                    <StatusMarker state={row.code} column />
                                </button>
                                {isOpen ? (
                                    <div className="verify-scorecard-ev">
                                        <div className={`verify-scorecard-ev-line${row.build === "failed" ? " is-bad" : ""}`}>
                                            <strong>Build</strong> · {row.buildEvidence?.trim() ? row.buildEvidence : row.build}
                                        </div>
                                        <div className={`verify-scorecard-ev-line${row.code === "failed" ? " is-bad" : ""}`}>
                                            <strong>Code</strong> ·{" "}
                                            <code className="font-mono text-[11px] text-[var(--muted-foreground)]">
                                                {row.codeEvidence?.trim() ? row.codeEvidence : row.code}
                                            </code>
                                        </div>
                                    </div>
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            ) : null}
        </section>
    );
}

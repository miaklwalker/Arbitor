import { useState } from "react";
import type { Action, ModalView, TasteTestDecisionView } from "#shared/contract.ts";
import { Mockup } from "./mockup.tsx";
import { PREVIEW_STATUS_TEXT, PreviewCommand, ResultPlaceholder } from "./review-preview.tsx";
import { disagreeInput, gradeAction, myAnswerLabel, percent, scorePills, SITE_LABELS, ungradedCount, VERDICT_LABELS } from "./taste-test-view.ts";

type Act = (action: Action) => unknown;
type TasteTest = Extract<ModalView, { kind: "tasteTest" }>;

const MUTED = "text-[var(--muted-foreground)]";
const PILL = "rounded-full quiet-box px-3 py-1 text-xs font-mono disabled:opacity-40";
const LIVE_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";

/**
 * The end of a Taste Test: every choice the proxy made for you, what it based
 * each on, and your verdict on it; then the result itself, and keep or discard.
 */
export function TasteTestCard({ modal, act }: { modal: TasteTest; act: Act }) {
    const left = ungradedCount(modal.decisions);
    const code = modal.result === undefined;
    return (
        <section className="space-y-5" aria-label="Taste Test scorecard">
            <header className="hairline-b flex flex-wrap items-center justify-between gap-2 pb-3 text-[11px] font-mono">
                <div className={`flex min-w-0 flex-wrap items-center gap-x-2 ${MUTED}`}>
                    <span>Taste Test</span>
                    <span aria-hidden="true">·</span>
                    <h2 className="min-w-0 wrap-anywhere font-semibold text-[var(--foreground)]">{modal.title}</h2>
                </div>
                <ul className="flex flex-wrap items-center gap-1.5" aria-label="Scores">
                    {scorePills(modal.scores).map((pill) => (
                        <li key={pill.label} className="duration-pill" title={pill.hint}>
                            <span>{pill.label}</span>
                            <span>{pill.value}</span>
                        </li>
                    ))}
                </ul>
            </header>

            <p className={`text-xs ${MUTED}`}>
                Arbiter made every choice below from what it has learned about your taste. Grade each one: your verdicts are what it learns from, not its own picks.
            </p>

            {modal.decisions.length === 0
                ? <p className="quiet-box rounded-xl p-3.5 text-sm">No decisions came up in this run.</p>
                : <ol className="space-y-3">{modal.decisions.map((decision) => <DecisionRow key={decision.id} decision={decision} act={act} />)}</ol>}

            <ResultSection modal={modal} act={act} />

            <section className="hairline-t pt-4 space-y-2" aria-label="Overall rating">
                <h3 className="text-sm font-medium">{code ? "Is this how you'd want it built?" : "Is this what you'd want?"}</h3>
                <div className="flex flex-wrap items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((n) => (
                        <button key={n} type="button" aria-pressed={modal.overall === n} onClick={() => act({ type: "tasteTest.rate", overall: n })}
                            className={`${PILL} ${modal.overall === n ? "selected-fill font-medium" : ""}`}>{n}</button>
                    ))}
                    <span className={`text-[11px] font-mono ${MUTED}`}>1 not at all · 5 exactly</span>
                </div>
            </section>

            <footer className="flex flex-wrap items-center justify-end gap-2 text-xs font-mono">
                {left > 0 && <span className={MUTED}>{left} ungraded {left === 1 ? "choice doesn't" : "choices don't"} count</span>}
                {code && modal.branch ? (
                    <>
                        <button type="button" className="rounded-full quiet-box px-4 py-2" onClick={() => act({ type: "tasteTest.finish", keep: false })}>Discard branch</button>
                        <button type="button" className="rounded-full selected-fill px-4 py-2 font-medium" onClick={() => act({ type: "tasteTest.finish", keep: true })}>
                            Keep {modal.branch}
                        </button>
                    </>
                ) : (
                    <button type="button" className="rounded-full selected-fill px-4 py-2 font-medium" onClick={() => act({ type: "tasteTest.finish", keep: true })}>Done</button>
                )}
            </footer>
        </section>
    );
}

function DecisionRow({ decision, act }: { decision: TasteTestDecisionView; act: Act }) {
    const [choosing, setChoosing] = useState(false);
    const [text, setText] = useState(decision.verdict === "disagree" && disagreeInput(decision) === "text" ? decision.myAnswer ?? "" : "");
    const [note, setNote] = useState(decision.note ?? "");
    const chosen = decision.options.filter(({ id }) => decision.chosen.includes(id));
    const mine = myAnswerLabel(decision);
    const grade = (verdict: Parameters<typeof gradeAction>[1], myAnswer?: string) => {
        act(gradeAction(decision.id, verdict, myAnswer, note));
        setChoosing(false);
    };
    return (
        <li className="intent-card quiet-box rounded-xl p-3.5 space-y-2.5" data-verdict={decision.verdict ?? "none"}>
            <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono ${MUTED}`}>
                <span className="rounded-full quiet-box px-2 py-0.5 uppercase tracking-wide text-[var(--foreground)]">{SITE_LABELS[decision.site]}</span>
                <span>
                    {!decision.scored ? "procedural · not graded"
                        : decision.uncovered ? "no preference applied · default taken"
                        : `confidence ${percent(decision.confidence)}`}
                </span>
            </div>

            <p className="max-h-32 overflow-y-auto text-sm whitespace-pre-wrap wrap-anywhere">{decision.prompt}</p>

            <div className="space-y-1">
                <p className={`text-[11px] font-mono uppercase tracking-wider ${MUTED}`}>Arbiter chose</p>
                <p className="text-sm font-medium whitespace-pre-wrap wrap-anywhere">{decision.answer}</p>
                {decision.rationale && <p className={`text-xs ${MUTED}`}>{decision.rationale}</p>}
                {decision.cited.length > 0 && (
                    <details className={`text-xs ${MUTED}`}>
                        <summary className="cursor-pointer hover:text-[var(--foreground)]">Based on {decision.cited.length} {decision.cited.length === 1 ? "preference" : "preferences"}</summary>
                        <ul className="mt-1.5 list-disc space-y-1 pl-5">{decision.cited.map((item) => <li key={item} className="wrap-anywhere">{item}</li>)}</ul>
                    </details>
                )}
            </div>

            {decision.site === "design" && chosen[0]?.html && (
                <Mockup html={chosen[0].html} title={chosen[0].label} className="h-[clamp(11rem,26vh,16rem)]" />
            )}
            {decision.options.length > 1 && decision.site !== "review" && (
                <details className={`text-xs ${MUTED}`}>
                    <summary className="cursor-pointer hover:text-[var(--foreground)]">All {decision.options.length} options</summary>
                    <ul className="mt-2 space-y-2">
                        {decision.options.map((option) => (
                            <li key={option.id} className="quiet-box rounded-lg p-2.5 space-y-1.5" data-chosen={decision.chosen.includes(option.id)}>
                                <p className="text-[var(--foreground)]">
                                    {option.label}{decision.chosen.includes(option.id) ? " · Arbiter's pick" : ""}{decision.myAnswer === option.id ? " · your pick" : ""}
                                </p>
                                {option.detail && <p className="wrap-anywhere">{option.detail}</p>}
                                {option.html && !decision.chosen.includes(option.id) && <Mockup html={option.html} title={option.label} className="h-[clamp(9rem,20vh,13rem)]" />}
                            </li>
                        ))}
                    </ul>
                </details>
            )}

            {decision.scored && (
                <div className="hairline-t pt-2.5 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <button type="button" aria-pressed={decision.verdict === "agree"} onClick={() => grade("agree")}
                            className={`${PILL} ${decision.verdict === "agree" ? "selected-fill font-medium" : ""}`}>{VERDICT_LABELS.agree}</button>
                        <button type="button" aria-pressed={decision.verdict === "disagree"} aria-expanded={choosing} onClick={() => setChoosing((open) => !open)}
                            className={`${PILL} ${decision.verdict === "disagree" ? "selected-fill font-medium" : ""}`}>{VERDICT_LABELS.disagree}…</button>
                        <button type="button" aria-pressed={decision.verdict === "unsure"} onClick={() => grade("unsure")}
                            className={`${PILL} ${decision.verdict === "unsure" ? "selected-fill font-medium" : ""}`}>{VERDICT_LABELS.unsure}</button>
                        {decision.verdict === "disagree" && mine && <span className={`text-xs ${MUTED} wrap-anywhere`}>You'd choose: {mine}</span>}
                    </div>
                    {choosing && (
                        <div className="space-y-2">
                            <label className="grid gap-1 text-xs">
                                <span className={MUTED}>Why (optional)</span>
                                <input value={note} onChange={(event) => setNote(event.target.value)} className="quiet-box rounded-md px-2 py-1 bg-transparent" />
                            </label>
                            {disagreeInput(decision) === "options" ? (
                                <div className="flex flex-wrap gap-1.5">
                                    {decision.options.filter(({ id }) => !decision.chosen.includes(id)).map((option) => (
                                        <button key={option.id} type="button" className={PILL} onClick={() => grade("disagree", option.id)}>{option.label}</button>
                                    ))}
                                </div>
                            ) : (
                                <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); grade("disagree", text); }}>
                                    <label className="grid gap-1 text-xs">
                                        <span className={MUTED}>What you'd have said</span>
                                        <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} className="quiet-box rounded-md px-2 py-1 bg-transparent" />
                                    </label>
                                    <button type="submit" className={PILL}>Save</button>
                                </form>
                            )}
                        </div>
                    )}
                </div>
            )}
        </li>
    );
}

function ResultSection({ modal, act }: { modal: TasteTest; act: Act }) {
    if (modal.result !== undefined) {
        return (
            <section className="hairline-t pt-4 space-y-2" aria-label="Result">
                <h3 className="text-sm font-medium">What the flow produced</h3>
                <pre className="quiet-box max-h-96 overflow-y-auto rounded-xl p-4 whitespace-pre-wrap break-words font-mono text-xs">{modal.result}</pre>
            </section>
        );
    }
    const preview = modal.preview;
    const files = modal.diff?.files ?? [];
    const added = files.reduce((sum, file) => sum + file.additions, 0);
    const removed = files.reduce((sum, file) => sum + file.deletions, 0);
    return (
        <section className="hairline-t pt-4 space-y-3" aria-label="Result">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">What got built</h3>
                <span className={`text-[11px] font-mono ${MUTED}`}>
                    {modal.branch ?? "no branch"} · {files.length} {files.length === 1 ? "file" : "files"} · +{added} −{removed}
                </span>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1.5">
                    <p className={`text-[11px] font-mono ${MUTED}`}>concept{modal.protoName ? ` · ${modal.protoName}` : ""}</p>
                    {modal.protoHtml
                        ? <Mockup html={modal.protoHtml} title={`${modal.protoName ?? "Prototype"} concept`} className="h-[clamp(12rem,30vh,20rem)]" />
                        : <p className={`text-xs ${MUTED}`}>No prototype for this run.</p>}
                </div>
                <div className="space-y-1.5">
                    <p className={`text-[11px] font-mono ${MUTED}`}>built · {preview ? PREVIEW_STATUS_TEXT[preview.status] : "preview off"}</p>
                    <div className="quiet-box h-[clamp(12rem,30vh,20rem)] overflow-hidden rounded-md">
                        {preview?.liveUrl
                            ? <iframe title="Built feature" sandbox={LIVE_SANDBOX} src={preview.liveUrl} className="block h-full w-full border-0" />
                            : <ResultPlaceholder preview={preview} act={act} />}
                    </div>
                    {preview && <PreviewCommand preview={preview} act={act} />}
                </div>
            </div>
            {files.length > 0 && (
                <details className={`text-xs ${MUTED}`}>
                    <summary className="cursor-pointer hover:text-[var(--foreground)]">Changed files</summary>
                    <ul className="mt-1.5 space-y-0.5 font-mono">
                        {files.map((file) => <li key={file.path} className="wrap-anywhere">{file.status} {file.path} +{file.additions} −{file.deletions}</li>)}
                    </ul>
                </details>
            )}
        </section>
    );
}

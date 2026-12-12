import type { Action, TasteTestDecisionView, TasteTestScores, TasteTestSite, TasteTestVerdict } from "#shared/contract.ts";

export const SITE_LABELS: Record<TasteTestSite, string> = {
    design: "Design Arena",
    behavior: "Behavior triage",
    interaction: "Interaction rule",
    question: "Question",
    review: "Review",
    return: "Where findings went",
};

export const VERDICT_LABELS: Record<TasteTestVerdict, string> = {
    agree: "Agree",
    disagree: "I'd choose otherwise",
    unsure: "Unsure",
};

/** 0.724 → "72%"; null → "—". */
export function percent(value: number | null): string {
    return value === null ? "—" : `${Math.round(value * 100)}%`;
}

/** The score pills along the scorecard's header. */
export function scorePills(scores: TasteTestScores): { label: string; value: string; hint: string }[] {
    return [
        { label: "agreement", value: percent(scores.agreement), hint: "Graded decisions where you'd have chosen the same" },
        { label: "coverage", value: percent(scores.coverage), hint: "Decisions a learned preference spoke to" },
        { label: "calibration", value: percent(scores.calibration), hint: "How well its confidence matched your verdicts" },
        { label: "graded", value: `${scores.graded}/${scores.total}`, hint: "Decisions you've graded" },
    ];
}

/**
 * What "I'd choose otherwise" asks for: one of the options when the decision
 * had a single pick among them, otherwise your answer in words.
 */
export function disagreeInput(decision: TasteTestDecisionView): "options" | "text" {
    return decision.options.length > 1 && decision.chosen.length === 1 ? "options" : "text";
}

/** The label of your own pick, when it names an option. */
export function myAnswerLabel(decision: TasteTestDecisionView): string | null {
    if (!decision.myAnswer) return null;
    return decision.options.find(({ id }) => id === decision.myAnswer)?.label ?? decision.myAnswer;
}

export function gradeAction(decisionId: string, verdict: TasteTestVerdict, myAnswer?: string, note?: string): Action {
    return {
        type: "tasteTest.grade", decisionId, verdict,
        ...(myAnswer?.trim() ? { myAnswer: myAnswer.trim() } : {}),
        ...(note?.trim() ? { note: note.trim() } : {}),
    };
}

/** Scored decisions still without a verdict. */
export function ungradedCount(decisions: readonly TasteTestDecisionView[]): number {
    return decisions.filter((d) => d.scored && d.verdict === null).length;
}

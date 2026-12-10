import type { BehaviorAnswer, BehaviorItem, BehaviorVerdict } from "#shared/contract.ts";

export interface TriageState {
    items: BehaviorItem[];
    verdicts: BehaviorVerdict[];
    notes: string[];
    index: number;
    overview: boolean;
    fullSpec: boolean;
    noteError: string | null;
    sendError: string | null;
    sent: boolean;
}

export type TriageEvent =
    | { type: "verdict"; verdict: Exclude<BehaviorVerdict, "unreviewed"> }
    | { type: "note"; text: string }
    | { type: "prev" }
    | { type: "next" }
    | { type: "jump"; index: number }
    | { type: "toggleOverview" }
    | { type: "toggleFullSpec" }
    | { type: "escape" }
    | { type: "sent" }
    | { type: "reviewAgain" };

export type SummarySegment = { text: string } | { text: string; part: string };

/** Split `[[phrase|partId]]` markup into text and linked phrase-chip segments. */
export function parseSummary(summary: string): SummarySegment[] {
    if (!summary) return [];
    const segments: SummarySegment[] = [];
    const pushPlain = (text: string) => {
        if (!text) return;
        const last = segments[segments.length - 1];
        if (last && !("part" in last)) {
            last.text += text;
        } else {
            segments.push({ text });
        }
    };

    let cursor = 0;
    while (cursor < summary.length) {
        const open = summary.indexOf("[[", cursor);
        if (open === -1) {
            pushPlain(summary.slice(cursor));
            break;
        }
        const close = summary.indexOf("]]", open + 2);
        if (close === -1) {
            pushPlain(summary.slice(cursor));
            break;
        }
        const nested = summary.indexOf("[[", open + 2);
        if (nested !== -1 && nested < close) {
            pushPlain(summary.slice(cursor, nested));
            cursor = nested;
            continue;
        }
        const inner = summary.slice(open + 2, close);
        const pipe = inner.indexOf("|");
        const hasExtraPipe = pipe !== -1 && inner.indexOf("|", pipe + 1) !== -1;
        const phrase = pipe > 0 ? inner.slice(0, pipe) : "";
        const part = pipe > 0 && !hasExtraPipe ? inner.slice(pipe + 1).trim() : "";

        if (phrase.trim().length > 0 && part.length > 0 && !/[\r\n]/.test(inner) && !/\s/.test(part)) {
            pushPlain(summary.slice(cursor, open));
            segments.push({ text: phrase, part });
        } else {
            pushPlain(summary.slice(cursor, close + 2));
        }
        cursor = close + 2;
    }

    return segments;
}

export function initialTriage(items: BehaviorItem[]): TriageState {
    return {
        items,
        verdicts: items.map(() => "unreviewed"),
        notes: items.map(() => ""),
        index: 0,
        overview: false,
        fullSpec: false,
        noteError: null,
        sendError: null,
        sent: false,
    };
}

export function triageReducer(state: TriageState, event: TriageEvent): TriageState {
    const { index, items } = state;
    switch (event.type) {
        case "verdict": {
            if (!items[index]) return state;
            const verdicts = [...state.verdicts];
            const verdict = verdicts[index] === event.verdict ? "unreviewed" : event.verdict;
            verdicts[index] = verdict;
            return { ...state, verdicts, overview: false, noteError: verdict === "wrong" ? state.noteError : null, sendError: null };
        }
        case "note": {
            if (!items[index]) return state;
            const notes = [...state.notes];
            notes[index] = event.text;
            return { ...state, notes, noteError: null };
        }
        case "prev":
            return { ...state, index: Math.max(0, index - 1), fullSpec: false, noteError: null };
        case "next":
            return { ...state, index: Math.min(index + 1, Math.max(0, items.length - 1)), fullSpec: false, noteError: null };
        case "jump":
            return { ...state, index: Math.max(0, Math.min(event.index, items.length - 1)), overview: false, fullSpec: false, noteError: null };
        case "toggleOverview":
            return { ...state, overview: !state.overview };
        case "toggleFullSpec":
            return { ...state, fullSpec: !state.fullSpec };
        case "escape":
            return { ...state, overview: false };
        case "sent":
            return { ...state, sent: true, sendError: null };
        case "reviewAgain":
            return { ...state, sent: false };
    }
}

export function shouldAutoAdvance(state: TriageState, event: TriageEvent): boolean {
    return event.type === "verdict"
        && (event.verdict === "agree" || event.verdict === "important" || event.verdict === "notNeeded")
        && state.verdicts[state.index] !== event.verdict
        && state.index < state.items.length - 1;
}

export function triageCounts(state: TriageState): { agree: number; important: number; notNeeded: number; wrong: number; triaged: number; total: number } {
    const counts = { agree: 0, important: 0, notNeeded: 0, wrong: 0, triaged: 0, total: state.items.length };
    for (const verdict of state.verdicts) {
        if (verdict === "unreviewed") continue;
        counts[verdict]++;
        counts.triaged++;
    }
    return counts;
}

export function validateSend(state: TriageState): string | null {
    if (state.items.length === 0) return "There are no items to review.";
    if (triageCounts(state).triaged === 0) return "Choose a verdict for at least one item before sending.";
    return null;
}

export function toAnswers(state: TriageState): BehaviorAnswer[] {
    return state.items.map(({ id }, index) => {
        const verdict = state.verdicts[index] ?? "unreviewed";
        const note = state.notes[index]?.trim();
        return verdict === "wrong" && note ? { id, verdict, note } : { id, verdict };
    });
}

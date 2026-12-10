import type { BehaviorAnswer, BehaviorItem, BehaviorVerdict } from "#shared/contract.ts";

export interface TriageState {
    items: BehaviorItem[];
    verdicts: BehaviorVerdict[];
    targets: { part: string; phrase: string; note: string }[][];
    index: number;
    overview: boolean;
    fullSpec: boolean;
    sendError: string | null;
    sent: boolean;
}

export type TriageEvent =
    | { type: "verdict"; verdict: Exclude<BehaviorVerdict, "unreviewed"> }
    | { type: "toggleTarget"; part: string }
    | { type: "targetNote"; part: string; text: string }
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
        targets: items.map(() => []),
        index: 0,
        overview: false,
        fullSpec: false,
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
            return { ...state, verdicts, overview: false, sendError: null };
        }
        case "toggleTarget": {
            const item = items[index];
            if (!item) return state;
            const targets = [...state.targets];
            const current = targets[index] ?? [];
            const { part } = event;
            if (current.some((target) => target.part === part)) {
                targets[index] = current.filter((target) => target.part !== part);
                return { ...state, targets };
            }
            const segment = parseSummary(item.summary ?? "").find((segment) => "part" in segment && segment.part === part);
            targets[index] = [...current, { part, phrase: segment?.text ?? part, note: "" }];
            if (state.verdicts[index] !== "unreviewed") return { ...state, targets };
            const verdicts = [...state.verdicts];
            verdicts[index] = "wrong";
            return { ...state, targets, verdicts };
        }
        case "targetNote": {
            const current = state.targets[index];
            if (!current?.some((target) => target.part === event.part)) return state;
            const targets = [...state.targets];
            targets[index] = current.map((target) => target.part === event.part ? { ...target, note: event.text } : target);
            return { ...state, targets };
        }
        case "prev":
            return { ...state, index: Math.max(0, index - 1), fullSpec: false };
        case "next":
            return { ...state, index: Math.min(index + 1, Math.max(0, items.length - 1)), fullSpec: false };
        case "jump":
            return { ...state, index: Math.max(0, Math.min(event.index, items.length - 1)), overview: false, fullSpec: false };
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

export function targetedCount(state: TriageState, index: number): number {
    return state.targets[index]?.length ?? 0;
}

export function validateSend(state: TriageState): string | null {
    if (state.items.length === 0) return "There are no items to review.";
    if (triageCounts(state).triaged > 0 || state.targets.some((targets) => targets.length > 0)) return null;
    return "Choose a verdict or point to an element before sending.";
}

export function toAnswers(state: TriageState): BehaviorAnswer[] {
    return state.items.flatMap<BehaviorAnswer>(({ id }, index) => {
        const verdict = state.verdicts[index] ?? "unreviewed";
        const targets = (state.targets[index] ?? []).map(({ part, phrase, note }) => {
            const trimmed = note.trim();
            return trimmed ? { part, phrase, note: trimmed } : { part, phrase };
        });
        if (targets.length > 0) return [{ id, verdict, targets }];
        return verdict === "unreviewed" ? [] : [{ id, verdict }];
    });
}

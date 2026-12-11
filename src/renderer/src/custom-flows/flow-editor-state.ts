// The flow editor's model: a custom flow's draft that you edit by hand and with the
// Flow Architect. Pure: every transition returns a new state; nothing here talks to main.

import { CustomFlowValidationError, validateCustomFlowDraft } from "#shared/custom-flow-validate.ts";
import type {
    CustomFlowDraft,
    CustomFlowInput,
    CustomFlowLane,
    CustomFlowStage,
    CustomFlowStageKind,
    FlowArchitectMessage,
    FlowArchitectReply,
    FlowArchitectTurn,
    FlowEditSource,
} from "#shared/custom-flows.ts";

export type StageChange = "added" | "changed" | "removed";

export interface FlowEditorState {
    /** The flow a save versions; null when saving creates a new custom flow. */
    flowId: string | null;
    /** The draft as last saved (or as opened); edits are counted against it. */
    base: CustomFlowDraft | null;
    draft: CustomFlowDraft | null;
    /** A text-only starting point offered when the flow can't be edited as stages. */
    seed: CustomFlowDraft | null;
    note: string | null;
    selectedId: string | null;
    conversation: FlowArchitectMessage[];
    message: string;
    /** Stages the next Architect message points at. */
    focus: string[];
    /** The Architect's latest revision, waiting for Accept or Discard. */
    proposal: FlowArchitectReply | null;
    pending: "architect" | "save" | null;
    error: string | null;
    /** Drafts before each edit, oldest first, for undo. */
    history: CustomFlowDraft[];
    /** The open proposal is the Architect's suggestion from a recent run, not a reply. */
    suggested?: boolean;
}

export function openFlowEditor(source: FlowEditSource): FlowEditorState {
    return {
        flowId: source.flowId,
        base: source.draft,
        draft: source.draft,
        seed: source.seed ?? null,
        note: source.note ?? null,
        selectedId: source.draft?.stages[0]?.id ?? null,
        // A suggestion from a recent run opens as the Architect's proposal, waiting for Accept or Discard.
        conversation: source.suggestion ? [{ role: "architect", text: `From your last run: ${source.suggestion.reason}` }] : [],
        message: "",
        focus: [],
        proposal: source.suggestion ? { reply: source.suggestion.reason, draft: source.suggestion.draft } : null,
        ...(source.suggestion ? { suggested: true } : {}),
        pending: null,
        error: null,
        history: [],
    };
}

/** Starts editing from the seed, as a new flow. */
export function startFromSeed(s: FlowEditorState): FlowEditorState {
    if (!s.seed) return s;
    return { ...s, draft: s.seed, base: null, selectedId: s.seed.stages[0]?.id ?? null, history: [] };
}

function edit(s: FlowEditorState, draft: CustomFlowDraft): FlowEditorState {
    if (!s.draft || draft === s.draft) return s;
    const ids = new Set(draft.stages.map(({ id }) => id));
    return {
        ...s,
        draft,
        history: [...s.history, s.draft].slice(-50),
        selectedId: s.selectedId && ids.has(s.selectedId) ? s.selectedId : draft.stages[0]?.id ?? null,
        focus: s.focus.filter((id) => ids.has(id)),
        error: null,
    };
}

export function undo(s: FlowEditorState): FlowEditorState {
    const previous = s.history.at(-1);
    if (!previous) return s;
    const ids = new Set(previous.stages.map(({ id }) => id));
    return {
        ...s,
        draft: previous,
        history: s.history.slice(0, -1),
        selectedId: s.selectedId && ids.has(s.selectedId) ? s.selectedId : previous.stages[0]?.id ?? null,
        focus: s.focus.filter((id) => ids.has(id)),
    };
}

export function setFlowText(s: FlowEditorState, field: "name" | "description", value: string): FlowEditorState {
    return s.draft ? edit(s, { ...s.draft, [field]: value }) : s;
}

export function selectStage(s: FlowEditorState, id: string): FlowEditorState {
    return s.draft?.stages.some((stage) => stage.id === id) ? { ...s, selectedId: id } : s;
}

type StagePatch = Partial<{
    title: string; role: string; instructions: string; output: string; question: string;
    contestants: number; pick: "user" | "judge"; criteria: string; sendBackTo: string; maxRounds: number;
}>;

/** Applies the fields of `patch` the stage's kind has. */
export function updateStage(s: FlowEditorState, id: string, patch: StagePatch): FlowEditorState {
    if (!s.draft) return s;
    const stages = s.draft.stages.map((stage): CustomFlowStage => {
        if (stage.id !== id) return stage;
        const title = patch.title ?? stage.title;
        switch (stage.kind) {
            case "agent": {
                const { role = stage.role, instructions = stage.instructions, output = stage.output } = patch;
                return { ...stage, title, role, instructions, output };
            }
            case "user":
                return { ...stage, title, question: patch.question ?? stage.question };
            case "arena": {
                const { role = stage.role, instructions = stage.instructions, output = stage.output, question = stage.question, contestants = stage.contestants, pick = stage.pick } = patch;
                const criteria = patch.criteria ?? stage.criteria;
                return { ...stage, title, role, instructions, output, question, contestants, pick, ...(criteria ? { criteria } : { criteria: undefined }) };
            }
            case "split":
                return { ...stage, title, output: patch.output ?? stage.output };
            case "check": {
                const { role = stage.role, instructions = stage.instructions, sendBackTo = stage.sendBackTo, maxRounds = stage.maxRounds } = patch;
                return { ...stage, title, role, instructions, sendBackTo, maxRounds };
            }
            case "builtin":
                return stage;
        }
    });
    return edit(s, { ...s.draft, stages });
}

type LanePatch = Partial<{ title: string; role: string; instructions: string }>;

function editLanes(s: FlowEditorState, id: string, change: (lanes: CustomFlowLane[]) => CustomFlowLane[]): FlowEditorState {
    if (!s.draft) return s;
    const stages = s.draft.stages.map((stage): CustomFlowStage => stage.id === id && stage.kind === "split" ? { ...stage, lanes: change(stage.lanes) } : stage);
    return edit(s, { ...s.draft, stages });
}

export function updateLane(s: FlowEditorState, id: string, laneId: string, patch: LanePatch): FlowEditorState {
    return editLanes(s, id, (lanes) => lanes.map((lane) => lane.id === laneId ? { ...lane, ...patch } : lane));
}

export function addLane(s: FlowEditorState, id: string): FlowEditorState {
    return editLanes(s, id, (lanes) => {
        const taken = new Set(lanes.map((lane) => lane.id));
        let n = lanes.length + 1;
        while (taken.has(`lane-${n}`)) n += 1;
        return [...lanes, { id: `lane-${n}`, title: `Lane ${n}`, role: "Writer", instructions: "" }];
    });
}

export function removeLane(s: FlowEditorState, id: string, laneId: string): FlowEditorState {
    return editLanes(s, id, (lanes) => lanes.length > 2 ? lanes.filter((lane) => lane.id !== laneId) : lanes);
}

/** What each kind of stage does, in a few words, for the editor's kind picker. */
/** The kinds you can add or switch a stage to; built-in stages belong to the UI Build flow. */
export type EditableStageKind = Exclude<CustomFlowStageKind, "builtin">;

export const STAGE_KIND_LABELS: Record<EditableStageKind, string> = {
    agent: "An agent does it",
    user: "You answer",
    arena: "Models compete, one is picked",
    split: "Lanes work in parallel",
    check: "A check that can send work back",
};

/** A new stage of `kind`, keeping what the old one asked for as its brief. */
function stageOfKind(kind: EditableStageKind, base: { id: string; title: string; inputs: CustomFlowInput[] }, brief: string, earlier: readonly CustomFlowStage[]): CustomFlowStage {
    switch (kind) {
        case "agent":
            return { ...base, kind, role: "Writer", instructions: brief, output: "A Markdown document." };
        case "user":
            return { ...base, kind, question: brief };
        case "arena":
            return { ...base, kind, role: "Contestant", instructions: brief, output: "One complete candidate.", contestants: 3, pick: "user", question: "Which one should go on?" };
        case "split":
            return {
                ...base, kind, output: "Each lane's work.",
                lanes: [
                    { id: "lane-1", title: "Lane 1", role: "Writer", instructions: brief },
                    { id: "lane-2", title: "Lane 2", role: "Writer", instructions: "" },
                ],
            };
        case "check":
            return { ...base, kind, role: "Reviewer", instructions: brief, sendBackTo: [...earlier].reverse().find((stage) => stage.kind !== "user")?.id ?? "", maxRounds: 2 };
    }
}

function briefOf(stage: CustomFlowStage): string {
    switch (stage.kind) {
        case "user": return stage.question;
        case "split": return stage.lanes[0]?.instructions ?? "";
        case "builtin": return "";
        default: return stage.instructions;
    }
}

/** Changes what kind of stage it is, keeping its title, inputs and brief. */
export function setStageKind(s: FlowEditorState, id: string, kind: EditableStageKind): FlowEditorState {
    if (!s.draft) return s;
    const all = s.draft.stages;
    const stages = all.map((stage, index): CustomFlowStage => {
        if (stage.id !== id || stage.kind === kind || stage.kind === "builtin") return stage;
        const { id: stageId, title, inputs } = stage;
        return stageOfKind(kind, { id: stageId, title, inputs }, briefOf(stage), all.slice(0, index));
    });
    return edit(s, { ...s.draft, stages });
}

function freshId(draft: CustomFlowDraft): string {
    const taken = new Set(draft.stages.map(({ id }) => id));
    let n = draft.stages.length + 1;
    while (taken.has(`stage-${n}`)) n += 1;
    return `stage-${n}`;
}

/** Inserts a stage at `index`, fed by the stage before it (or the request when it is first). */
export function addStage(s: FlowEditorState, index: number, kind: EditableStageKind): FlowEditorState {
    if (!s.draft) return s;
    const at = Math.max(0, Math.min(index, s.draft.stages.length));
    const id = freshId(s.draft);
    const before = s.draft.stages[at - 1];
    const inputs: CustomFlowInput[] = before ? [{ kind: "stage", stageId: before.id }] : [{ kind: "request" }];
    const stage = stageOfKind(kind, { id, title: kind === "user" ? "Your input" : "New stage", inputs }, "", s.draft.stages.slice(0, at));
    const stages = [...s.draft.stages.slice(0, at), stage, ...s.draft.stages.slice(at)];
    return { ...edit(s, { ...s.draft, stages }), selectedId: id };
}

/** Removes a stage and every input that pointed at it. */
export function removeStage(s: FlowEditorState, id: string): FlowEditorState {
    if (!s.draft || s.draft.stages.length <= 1 || s.draft.stages.some((stage) => stage.id === id && stage.kind === "builtin")) return s;
    const stages = s.draft.stages
        .filter((stage) => stage.id !== id)
        .map((stage) => ({ ...stage, inputs: stage.inputs.filter((input) => input.kind !== "stage" || input.stageId !== id) }));
    return edit(s, { ...s.draft, stages });
}

/** Moves a stage one place; inputs that would now point forward are dropped. */
export function moveStage(s: FlowEditorState, id: string, by: -1 | 1): FlowEditorState {
    // Built-in stages keep their places; added stages move around them.
    if (!s.draft || s.draft.stages.some((stage) => stage.id === id && stage.kind === "builtin")) return s;
    const from = s.draft.stages.findIndex((stage) => stage.id === id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= s.draft.stages.length) return s;
    const order = [...s.draft.stages];
    const [moved] = order.splice(from, 1);
    if (!moved) return s;
    order.splice(to, 0, moved);
    const seen = new Set<string>();
    const stages = order.map((stage) => {
        const inputs = stage.inputs.filter((input) => input.kind !== "stage" || seen.has(input.stageId));
        seen.add(stage.id);
        return inputs.length === stage.inputs.length ? stage : { ...stage, inputs };
    });
    return edit(s, { ...s.draft, stages });
}

export function inputKey(input: CustomFlowInput): string {
    return input.kind === "request" ? "request" : `stage:${input.stageId}`;
}

export function toggleInput(s: FlowEditorState, id: string, input: CustomFlowInput): FlowEditorState {
    if (!s.draft) return s;
    const index = s.draft.stages.findIndex((stage) => stage.id === id);
    if (index < 0) return s;
    if (input.kind === "stage" && !s.draft.stages.slice(0, index).some((stage) => stage.id === input.stageId)) return s;
    const key = inputKey(input);
    const stages = s.draft.stages.map((stage) => {
        if (stage.id !== id) return stage;
        const has = stage.inputs.some((other) => inputKey(other) === key);
        return { ...stage, inputs: has ? stage.inputs.filter((other) => inputKey(other) !== key) : [...stage.inputs, input] };
    });
    return edit(s, { ...s.draft, stages });
}

// ── The Architect ────────────────────────────────────────────────────────────

export function setMessage(s: FlowEditorState, message: string): FlowEditorState {
    return { ...s, message };
}

export function toggleFocus(s: FlowEditorState, id: string): FlowEditorState {
    if (!s.draft?.stages.some((stage) => stage.id === id)) return s;
    return { ...s, focus: s.focus.includes(id) ? s.focus.filter((other) => other !== id) : [...s.focus, id] };
}

export function canAsk(s: FlowEditorState): boolean {
    return Boolean(s.draft) && s.pending === null && s.message.trim() !== "";
}

/** The turn to send, and the state while the Architect works on it. */
export function ask(s: FlowEditorState): { state: FlowEditorState; turn: FlowArchitectTurn } | null {
    if (!canAsk(s) || !s.draft) return null;
    const message = s.message.trim();
    const titles = s.focus.map((id) => s.draft?.stages.find((stage) => stage.id === id)?.title).filter(Boolean);
    const shown = titles.length ? `${titles.map((title) => `@${title}`).join(" ")} ${message}` : message;
    const turn: FlowArchitectTurn = { draft: s.draft, message, conversation: s.conversation, ...(s.focus.length ? { focus: s.focus } : {}) };
    return {
        turn,
        state: { ...s, conversation: [...s.conversation, { role: "you", text: shown }], message: "", focus: [], proposal: null, suggested: false, pending: "architect", error: null },
    };
}

export function receiveReply(s: FlowEditorState, reply: FlowArchitectReply): FlowEditorState {
    const changes = s.draft ? stageChanges(s.draft, reply.draft) : new Map();
    const unchanged = changes.size === 0 && s.draft?.name === reply.draft.name && s.draft?.description === reply.draft.description;
    return {
        ...s,
        pending: null,
        conversation: [...s.conversation, { role: "architect", text: reply.reply }],
        // A reply that changes nothing is just an answer.
        proposal: unchanged ? null : reply,
    };
}

export function architectFailed(s: FlowEditorState, error: string): FlowEditorState {
    return { ...s, pending: null, error };
}

export function acceptProposal(s: FlowEditorState): FlowEditorState {
    if (!s.proposal) return s;
    return { ...edit(s, s.proposal.draft), proposal: null, suggested: false };
}

export function discardProposal(s: FlowEditorState): FlowEditorState {
    return { ...s, proposal: null, suggested: false };
}

// ── Diff, validity, saving ───────────────────────────────────────────────────

/** How each stage differs between two drafts, by stage id; unchanged stages are absent. */
export function stageChanges(from: CustomFlowDraft | null, to: CustomFlowDraft): Map<string, StageChange> {
    const changes = new Map<string, StageChange>();
    const before = new Map((from?.stages ?? []).map((stage) => [stage.id, stage]));
    const after = new Set(to.stages.map(({ id }) => id));
    to.stages.forEach((stage, index) => {
        const old = before.get(stage.id);
        if (!old) changes.set(stage.id, "added");
        else if (JSON.stringify(old) !== JSON.stringify(stage) || from?.stages.indexOf(old) !== index) changes.set(stage.id, "changed");
    });
    for (const id of before.keys()) if (!after.has(id)) changes.set(id, "removed");
    return changes;
}

/** Changes since the last save, for the header: stages plus the name and description. */
export function changeCount(s: FlowEditorState): number {
    if (!s.draft) return 0;
    const fields = s.base ? Number(s.base.name !== s.draft.name) + Number(s.base.description !== s.draft.description) : 0;
    return stageChanges(s.base, s.draft).size + fields;
}

/** What stops the draft from saving, in plain words. */
export function draftIssues(draft: CustomFlowDraft | null): string[] {
    if (!draft) return [];
    try {
        // A draft with built-in stages is the UI Build flow, checked by its rules.
        validateCustomFlowDraft(draft, { main: draft.stages.some(({ kind }) => kind === "builtin") });
        return [];
    } catch (error) {
        if (!(error instanceof CustomFlowValidationError)) return [String(error)];
        return error.issues.map((issue) => describeIssue(draft, issue));
    }
}

function describeIssue(draft: CustomFlowDraft, issue: string): string {
    const match = /^stages\.(\d+)\.?([A-Za-z]*)[^:]*: (.*)$/.exec(issue);
    if (!match) return issue.replace(/^draft: /, "").replace(/^(name|description): /, (_, field: string) => `Flow ${field} `);
    const stage = draft.stages[Number(match[1])];
    const field = match[2] === "inputs" ? "inputs" : match[2] || "stage";
    return `${stage?.title || `Stage ${Number(match[1]) + 1}`} · ${field} ${match[3]}`;
}

export function canSave(s: FlowEditorState): boolean {
    return Boolean(s.draft) && s.pending === null && draftIssues(s.draft).length === 0 && (s.flowId === null || changeCount(s) > 0);
}

export function saving(s: FlowEditorState): FlowEditorState {
    return { ...s, pending: "save", error: null };
}

export function saved(s: FlowEditorState, flowId: string): FlowEditorState {
    return { ...s, pending: null, flowId, base: s.draft, history: [], proposal: null, note: null, seed: null };
}

export function saveFailed(s: FlowEditorState, error: string): FlowEditorState {
    return { ...s, pending: null, error };
}

/** Whether a stage reads only an arena's chosen candidate or all of them. */
export function setInputTake(s: FlowEditorState, id: string, stageId: string, take: "chosen" | "all"): FlowEditorState {
    if (!s.draft) return s;
    const stages = s.draft.stages.map((stage): CustomFlowStage => stage.id !== id ? stage : {
        ...stage,
        inputs: stage.inputs.map((input) => input.kind === "stage" && input.stageId === stageId
            ? (take === "all" ? { ...input, take } : { kind: "stage", stageId }) : input),
    });
    return edit(s, { ...s.draft, stages });
}

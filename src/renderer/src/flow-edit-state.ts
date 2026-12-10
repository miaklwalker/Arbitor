// The flow-edit workspace's graph model. Pure and renderer-local: nothing here is
// persisted or sent anywhere, and every transition returns a new state.

export type FlowEditIntent = "Make parallel ∥" | "Run tasks at same time" | "Reorder dependency" | "Insert user hold";

export const FLOW_EDIT_INTENTS: readonly FlowEditIntent[] = ["Make parallel ∥", "Run tasks at same time", "Reorder dependency", "Insert user hold"];

export interface FlowEditNode {
    id: string;
    title: string;
    kind: "agent" | "user";
    subtitle: string;
    durationMs: number | null;
    splits: string[];
    proposed: boolean;
    bottleneck: boolean;
    /** Added through this workspace, so it can be removed again. Originals leave this unset. */
    added?: boolean;
}

export interface FlowEditState {
    /** Stages left to right; several nodes in one column run in parallel. */
    columns: FlowEditNode[][];
    selected: string[];
    intent: FlowEditIntent;
    note: string;
    mode: "suggest" | "diff";
    status: string;
    split: { nodeId: string; value: string; error: string | null } | null;
    /** Node ids and task keys picked for removal; separate from the composer's `selected` targets. */
    removal: string[];
    /** Columns as they were before each removal, oldest first. */
    history: FlowEditNode[][][];
    removalMessage: string;
}

export const EMPTY_TARGETS_TEXT = "No nodes tagged yet — click any node on the canvas or add a parallel branch.";

const SUGGEST_STATUS = "Suggest Flow Edit";
const ACCEPTED_STATUS = "Flow Draft Updated";
const SAVED_STATUS = "Flow Saved";
const SPLIT_ERROR = "Enter a task name to add it to this stage.";
const PROPOSED_SUBTITLE = "Proposed ∥ branch";
const ADDED_SUBTITLE = "Added ∥ agent";

export function createFlowEditState(columns: FlowEditNode[][], status: string = SUGGEST_STATUS): FlowEditState {
    return { columns, selected: [], intent: "Make parallel ∥", note: "", mode: "suggest", status, split: null, removal: [], history: [], removalMessage: "" };
}

/** A confirmation no longer describes the draft once it has been edited again. */
function edited(status: string): string {
    return status === ACCEPTED_STATUS || status === SAVED_STATUS ? SUGGEST_STATUS : status;
}

export function findNode(s: FlowEditState, id: string): FlowEditNode | undefined {
    return s.columns.flat().find((node) => node.id === id);
}

export function toggleTag(s: FlowEditState, nodeId: string): FlowEditState {
    if (s.selected.includes(nodeId)) return untag(s, nodeId);
    return findNode(s, nodeId) ? { ...s, selected: [...s.selected, nodeId] } : { ...s };
}

export function untag(s: FlowEditState, nodeId: string): FlowEditState {
    return { ...s, selected: s.selected.filter((id) => id !== nodeId) };
}

function addProposed(s: FlowEditState, columnIndex: number): { state: FlowEditState; id: string } {
    let n = 1;
    while (findNode(s, `proposed-${n}`)) n += 1;
    const id = `proposed-${n}`;
    const node: FlowEditNode = {
        id,
        title: n === 1 ? "Parallel Branch" : `Parallel Branch ${n}`,
        kind: "agent",
        subtitle: PROPOSED_SUBTITLE,
        durationMs: 380_000,
        splits: [],
        proposed: true,
        bottleneck: false,
        added: true,
    };
    const columns = s.columns.map((column, index) => (index === columnIndex ? [...column, node] : column));
    return { state: { ...s, columns, status: edited(s.status) }, id };
}

/** Wire `i` joins column `i` to column `i + 1`; the branch lands downstream of it. */
export function forkBranch(s: FlowEditState, wireIndex: number): FlowEditState {
    if (!Number.isInteger(wireIndex) || wireIndex < 0 || wireIndex >= s.columns.length - 1) return { ...s };
    const { state, id } = addProposed(s, wireIndex + 1);
    return { ...state, selected: [...state.selected, id] };
}

export function setIntent(s: FlowEditState, intent: FlowEditIntent): FlowEditState {
    return { ...s, intent };
}

export function setNote(s: FlowEditState, note: string): FlowEditState {
    return { ...s, note };
}

function hasProposed(s: FlowEditState): boolean {
    return s.columns.some((column) => column.some((node) => node.proposed));
}

export function canSend(s: FlowEditState): boolean {
    return s.selected.length > 0 || s.note.trim() !== "" || hasProposed(s);
}

export function sendSuggestion(s: FlowEditState): FlowEditState {
    if (!canSend(s)) return { ...s };
    let next = s;
    if (!hasProposed(s) && s.columns.length > 0) {
        // Beside the first tagged stage, else the last one; never beside the entry stage if avoidable.
        const tagged = s.columns.findIndex((column) => column.some((node) => s.selected.includes(node.id)));
        const column = tagged >= 0 ? tagged : s.columns.length - 1;
        next = addProposed(s, Math.max(column, Math.min(1, s.columns.length - 1))).state;
    }
    return { ...next, mode: "diff" };
}

export function setMode(s: FlowEditState, mode: "suggest" | "diff"): FlowEditState {
    return { ...s, mode };
}

export function acceptDiff(s: FlowEditState): FlowEditState {
    const columns = s.columns.map((column) =>
        column.map((node) => (node.proposed ? { ...node, proposed: false, subtitle: ADDED_SUBTITLE } : node)),
    );
    return { ...s, columns, mode: "suggest", status: ACCEPTED_STATUS };
}

export function saveFlow(s: FlowEditState): FlowEditState {
    return { ...s, status: SAVED_STATUS };
}

export function openSplit(s: FlowEditState, nodeId: string): FlowEditState {
    const node = findNode(s, nodeId);
    if (!node || node.kind === "user") return { ...s };
    return { ...s, split: { nodeId, value: "", error: null } };
}

export function setSplitValue(s: FlowEditState, value: string): FlowEditState {
    return s.split ? { ...s, split: { ...s.split, value } } : { ...s };
}

export function closeSplit(s: FlowEditState): FlowEditState {
    return { ...s, split: null };
}

export function submitSplit(s: FlowEditState): FlowEditState {
    if (!s.split) return { ...s };
    const { nodeId } = s.split;
    const task = s.split.value.trim();
    if (!task) return { ...s, split: { ...s.split, error: SPLIT_ERROR } };
    const columns = s.columns.map((column) =>
        column.map((node) => (node.id === nodeId ? { ...node, splits: [...node.splits, task] } : node)),
    );
    return { ...s, columns, split: null, status: edited(s.status) };
}

export function taskKey(nodeId: string, index: number): string {
    return `${nodeId}::task:${index}`;
}

export function isRemovable(node: FlowEditNode): boolean {
    return node.added === true || node.proposed;
}

/** Nested tasks are always added items, so they are removable even inside an original stage. */
export function toggleRemoval(s: FlowEditState, key: string): FlowEditState {
    const node = findNode(s, key);
    if (node && !isRemovable(node)) {
        return s.removal.length === 0 ? { ...s, removalMessage: `${node.title} is part of the original flow and stays` } : { ...s };
    }
    if (!node && !s.columns.flat().some(({ id, splits }) => splits.some((_, index) => taskKey(id, index) === key))) return { ...s };
    const removal = s.removal.includes(key) ? s.removal.filter((other) => other !== key) : [...s.removal, key];
    return { ...s, removal, removalMessage: "" };
}

export function removeSelected(s: FlowEditState): FlowEditState {
    if (s.removal.length === 0) return { ...s };
    const picked = new Set(s.removal);
    const columns = s.columns
        .map((column) =>
            column
                .filter((node) => !picked.has(node.id))
                .map((node) => {
                    const splits = node.splits.filter((_, index) => !picked.has(taskKey(node.id, index)));
                    return splits.length === node.splits.length ? node : { ...node, splits };
                }),
        )
        .filter((column) => column.length > 0);
    return withColumns(s, columns, [...s.history, s.columns], `Removed ${s.removal.length}`);
}

export function undoRemoval(s: FlowEditState): FlowEditState {
    const previous = s.history.at(-1);
    return previous ? withColumns(s, previous, s.history.slice(0, -1), "Restored") : { ...s };
}

/** Swaps in a new graph, dropping any target or dialog that points at a node no longer in it. */
function withColumns(s: FlowEditState, columns: FlowEditNode[][], history: FlowEditNode[][][], removalMessage: string): FlowEditState {
    const ids = new Set(columns.flat().map((node) => node.id));
    return {
        ...s,
        columns,
        history,
        removalMessage,
        removal: [],
        selected: s.selected.filter((id) => ids.has(id)),
        split: s.split && ids.has(s.split.nodeId) ? s.split : null,
        status: edited(s.status),
    };
}

export function clearRemoval(s: FlowEditState): FlowEditState {
    return { ...s, removal: [], removalMessage: "" };
}

export function removalBarText(s: FlowEditState): string {
    return s.removal.length > 0 ? `${s.removal.length} selected` : s.removalMessage || "Nothing selected";
}

export function durationSegments(ms: number): string[] {
    const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
    if (total < 60) return [`${total}s`];
    const seconds = `${String(total % 60).padStart(2, "0")}s`;
    const minutes = `${Math.floor(total / 60) % 60}m`;
    return total < 3600 ? [minutes, seconds] : [`${Math.floor(total / 3600)}h`, minutes, seconds];
}

function stage(id: string, title: string, subtitle: string, durationMs: number | null, extra: Partial<FlowEditNode> = {}): FlowEditNode {
    return { id, title, kind: "agent", subtitle, durationMs, splits: [], proposed: false, bottleneck: false, ...extra };
}

/** One column per stage of the flow; a flow without declared stages gets a sample feature build. */
export function seedColumns(stages?: readonly { id: string; title: string; kind: "agent" | "user" }[]): FlowEditNode[][] {
    if (stages?.length) {
        return stages.map(({ id, title, kind }) => [
            stage(id, title, kind === "user" ? "Paused for clarification" : "Agent", null, { kind }),
        ]);
    }
    return [
        [stage("spec-intake", "Spec Intake", "Architect", 194_000)],
        [stage("codebase-map", "Codebase Map", "Research", 890_000)],
        [stage("implement-test", "Implement & Test", "Builder · bottleneck", 4_328_000, { bottleneck: true })],
        [stage("design-hold", "Design & Spec Hold", "Paused for clarification", null, { kind: "user" })],
        [stage("verify-merge", "Verify & Merge", "Verifier", 1_162_000)],
    ];
}

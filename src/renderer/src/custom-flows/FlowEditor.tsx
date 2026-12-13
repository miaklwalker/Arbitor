import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import "./FlowEditor.css";
import type { FlowDraft, FlowStage } from "#shared/custom-flows.ts";
import { BUILTIN_STAGES } from "#shared/main-flow.ts";
import {
    acceptProposal,
    addLane,
    addStage,
    canAsk,
    discardProposal,
    draftIssues,
    type FlowEditorState,
    inputKey,
    moveStage,
    removeLane,
    removeStage,
    selectStage,
    setInputTake,
    setFlowText,
    setMessage,
    setStageKind,
    STAGE_KIND_LABELS,
    type EditableStageKind,
    type StageChange,
    stageChanges,
    startFromSeed,
    toggleFocus,
    toggleInput,
    undo,
    updateLane,
    updateStage,
} from "./flow-editor-state.ts";

const KINDS = Object.keys(STAGE_KIND_LABELS) as EditableStageKind[];

/** Stages in `to` that were not in `from`, in their shown (actual) order. */
export function insertedStageIds(from: FlowDraft | null, to: FlowDraft): string[] {
    const existing = new Set((from?.stages ?? []).map((stage) => stage.id));
    return to.stages.filter((stage) => !existing.has(stage.id)).map((stage) => stage.id);
}

/** Stable key for one proposal reveal; null when the proposal inserts nothing. */
export function insertionRevealKey(from: FlowDraft | null, to: FlowDraft): string | null {
    const added = insertedStageIds(from, to);
    if (!added.length) return null;
    return `${to.stages.map((stage) => stage.id).join(">")}#${added.join(",")}`;
}

/** Horizontal offsets (px) retained stages must start from to slide into place. */
export function slideOffsets(previous: ReadonlyMap<string, number>, current: ReadonlyMap<string, number>): Map<string, number> {
    const offsets = new Map<string, number>();
    for (const [id, left] of current) {
        const before = previous.get(id);
        if (before !== undefined && before !== left) offsets.set(id, before - left);
    }
    return offsets;
}

/** scrollLeft that brings a card into the strip with nearest-edge movement; null when already visible. */
export function stripScrollLeftFor(view: { scrollLeft: number; left: number; width: number }, card: { left: number; width: number }, pad = 12): number | null {
    const cardRight = card.left + card.width;
    const viewRight = view.left + view.width;
    if (card.left >= view.left + pad && cardRight <= viewRight - pad) return null;
    if (card.width + pad * 2 >= view.width) return view.scrollLeft + (card.left - view.left) - pad;
    if (card.left < view.left + pad) return view.scrollLeft - (view.left + pad - card.left);
    return view.scrollLeft + (cardRight - (viewRight - pad));
}

function prefersReducedMotion(): boolean {
    try {
        return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    } catch {
        return false;
    }
}

/** One line under a stage's title: who does it and how. */
function stageSummary(stage: FlowStage): string {
    switch (stage.kind) {
        case "user": return "You answer";
        case "arena": return `${stage.contestants} compete · ${stage.pick === "user" ? "you pick" : "a judge picks"}`;
        case "split": return stage.lanes.map(({ title }) => title).join(" ∥ ");
        case "check": return `${stage.role || "Check"} · can send back`;
        case "builtin": return "Built-in code stage";
        default: return stage.role || "Agent";
    }
}

type Update = (transition: (state: FlowEditorState) => FlowEditorState) => void;

const muted = "text-[var(--muted-foreground)]";
const label = `font-mono text-[10.5px] uppercase tracking-[0.08em] ${muted}`;
const field = "w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[12.5px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--foreground)]/60 disabled:opacity-50";
const tiny = "rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-[3px] font-mono text-[10.5px] text-[var(--muted-foreground)] hover:border-sky-300 hover:text-sky-300 disabled:opacity-35 disabled:hover:border-[var(--border)] disabled:hover:text-[var(--muted-foreground)]";
const marker: Record<StageChange, { text: string; className: string }> = {
    added: { text: "new", className: "border-sky-300/60 text-sky-300" },
    changed: { text: "edited", className: "border-amber-300/60 text-amber-300" },
    removed: { text: "removed", className: "border-red-300/60 text-red-300" },
};

export function FlowEditor({ state, update, ask, dismissSuggestion }: { state: FlowEditorState; update: Update; ask: () => void; dismissSuggestion?: () => void }) {
    const onKey = useEffectEvent((event: KeyboardEvent) => {
        if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "z") return;
        if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]")) return;
        event.preventDefault();
        update(undo);
    });
    useEffect(() => {
        const listener = (event: KeyboardEvent) => onKey(event);
        window.addEventListener("keydown", listener);
        return () => window.removeEventListener("keydown", listener);
    }, []);

    return (
        <main className="dot-field absolute inset-0 z-[25] flex gap-4 overflow-hidden bg-[var(--background)] px-6 pt-5 pb-20 max-[900px]:flex-col max-[900px]:overflow-y-auto max-[720px]:px-3.5" aria-label="Flow editor">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
                {state.note ? <p className="rounded-xl border border-sky-300/35 bg-sky-300/8 px-3.5 py-2.5 text-xs">{state.note}</p> : null}
                {state.draft ? <DraftEditor state={state} draft={state.draft} update={update} />
                    : state.seed ? (
                        <div className="grid flex-1 place-items-center">
                            <button type="button" className="selected-fill rounded-full px-4 py-2 text-xs font-semibold" onClick={() => update(startFromSeed)}>
                                Start a text-only flow from these stages
                            </button>
                        </div>
                    ) : <p className={`text-sm ${muted}`} role={state.error ? "alert" : "status"}>{state.error ?? "Loading flow…"}</p>}
            </div>
            <ArchitectPanel state={state} update={update} ask={ask} dismissSuggestion={dismissSuggestion} />
        </main>
    );
}

function DraftEditor({ state, draft, update }: { state: FlowEditorState; draft: FlowDraft; update: Update }) {
    // While the Architect's revision waits for an answer, the strip previews it.
    const previewing = state.proposal?.draft ?? null;
    const shown = previewing ?? draft;
    const changes = previewing ? stageChanges(draft, previewing) : stageChanges(state.base, draft);
    const removed = [...changes].filter(([, change]) => change === "removed")
        .map(([id]) => (previewing ? draft : state.base)?.stages.find((stage) => stage.id === id)?.title ?? id);
    const selected = previewing ? null : draft.stages.find((stage) => stage.id === state.selectedId) ?? null;
    const issues = previewing ? [] : draftIssues(draft);
    const enteringIds = previewing ? insertedStageIds(draft, previewing) : [];
    const entering = new Set(enteringIds);
    const revealKey = previewing ? insertionRevealKey(draft, previewing) : null;
    const stripRef = useRef<HTMLDivElement>(null);
    const cardRefs = useRef(new Map<string, HTMLElement>());
    const positionsRef = useRef(new Map<string, number>());
    const revealedRef = useRef<string | null>(null);
    const setCardRef = (id: string) => (node: HTMLElement | null) => {
        if (node) cardRefs.current.set(id, node);
        else cardRefs.current.delete(id);
    };

    // Reveal a proposal insertion once: retained cards slide from where they were,
    // the first inserted card is scrolled into the strip. Typing, focus changes and
    // other re-renders keep the same revealKey, so they never replay this.
    useLayoutEffect(() => {
        const strip = stripRef.current;
        const current = new Map<string, number>();
        for (const stage of shown.stages) {
            const el = cardRefs.current.get(stage.id);
            if (el) current.set(stage.id, el.getBoundingClientRect().left);
        }
        if (!revealKey) revealedRef.current = null;
        const firstId = enteringIds[0];
        if (strip && revealKey && firstId && revealedRef.current !== revealKey) {
            revealedRef.current = revealKey;
            const reduced = prefersReducedMotion();
            if (!reduced) {
                const offsets = slideOffsets(positionsRef.current, current);
                // Opened directly on a saved suggestion: no pre-proposal frame was
                // measured, so neighbours after an insertion start one inserted
                // slot to the left and slide into their actual places.
                if (!positionsRef.current.size) {
                    const gap = 6;
                    shown.stages.forEach((stage, index) => {
                        if (entering.has(stage.id) || offsets.has(stage.id)) return;
                        const insertedBefore = shown.stages.slice(0, index).filter((s) => entering.has(s.id));
                        if (!insertedBefore.length) return;
                        let shift = 0;
                        for (const inserted of insertedBefore) {
                            const cardEl = cardRefs.current.get(inserted.id);
                            const insertEl = strip.querySelector<HTMLElement>(`[data-insert-index="${shown.stages.indexOf(inserted)}"]`);
                            shift += (cardEl?.offsetWidth ?? 192) + (insertEl?.offsetWidth ?? 0) + gap * 2;
                        }
                        if (shift) offsets.set(stage.id, -shift);
                    });
                }
                for (const [id, dx] of offsets) {
                    const el = cardRefs.current.get(id);
                    if (el && typeof el.animate === "function") {
                        el.animate(
                            [{ transform: `translateX(${dx}px)` }, { transform: "translateX(0px)" }],
                            { duration: 560, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
                        );
                    }
                }
            }
            const firstEl = cardRefs.current.get(firstId);
            if (strip && firstEl) {
                const stripRect = strip.getBoundingClientRect();
                const cardRect = firstEl.getBoundingClientRect();
                const target = stripScrollLeftFor(
                    { scrollLeft: strip.scrollLeft, left: stripRect.left, width: stripRect.width },
                    { left: cardRect.left, width: cardRect.width },
                );
                if (target !== null) {
                    if (typeof strip.scrollTo === "function") strip.scrollTo({ left: Math.max(0, target), behavior: reduced ? "auto" : "smooth" });
                    else strip.scrollLeft = Math.max(0, target);
                }
            }
        }
        positionsRef.current = current;
    });

    return (
        <>
            <div className="grid shrink-0 gap-2.5 sm:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
                <label className="space-y-1">
                    <span className={label}>Flow name</span>
                    <input type="text" className={field} value={draft.name} disabled={Boolean(previewing)}
                        onChange={(event) => { const { value } = event.currentTarget; update((s) => setFlowText(s, "name", value)); }} />
                </label>
                <label className="space-y-1">
                    <span className={label}>What it makes</span>
                    <input type="text" className={field} value={draft.description} disabled={Boolean(previewing)}
                        onChange={(event) => { const { value } = event.currentTarget; update((s) => setFlowText(s, "description", value)); }} />
                </label>
            </div>

            {previewing ? (
                <p className="shrink-0 rounded-xl border border-emerald-300/45 bg-emerald-300/8 px-3.5 py-2 text-xs text-emerald-300" role="status">
                    Previewing the Architect’s revision{removed.length ? ` · removes ${removed.join(", ")}` : ""}. Accept or discard it in the Architect panel.
                </p>
            ) : null}

            <div ref={stripRef} className="flow-editor-strip shrink-0 overflow-x-auto py-1" aria-label="Stages">
                <ol className="flex w-max min-w-full items-stretch gap-1.5">
                    <li className="flex items-center"><Endpoint text="Request" /></li>
                    {shown.stages.map((stage, index) => (
                        <Fragment key={stage.id}>
                            <li className="flex items-center" data-insert-index={index}><Insert index={index} disabled={Boolean(previewing)} update={update} /></li>
                            <li className="flex" ref={setCardRef(stage.id)}>
                                <StageCard stage={stage} index={index} count={shown.stages.length} change={changes.get(stage.id)} entering={entering.has(stage.id)}
                                    selected={stage.id === selected?.id} focused={state.focus.includes(stage.id)} readOnly={Boolean(previewing)} update={update} />
                            </li>
                        </Fragment>
                    ))}
                    <li className="flex items-center"><Insert index={shown.stages.length} disabled={Boolean(previewing)} update={update} /></li>
                    <li className="flex items-center"><Endpoint text="Result" /></li>
                </ol>
            </div>

            {issues.length ? (
                <ul className="shrink-0 space-y-0.5 rounded-xl border border-amber-300/35 bg-amber-300/8 px-3.5 py-2 text-xs text-amber-200" aria-label="Before you can save">
                    {issues.map((issue) => <li key={issue}>{issue}</li>)}
                </ul>
            ) : null}

            {selected ? <StageDetails key={selected.id} draft={draft} stage={selected} update={update} /> : null}
        </>
    );
}

function Endpoint({ text }: { text: string }) {
    return <span className={`rounded-full border border-dashed border-[var(--border)] px-2.5 py-1 font-mono text-[10.5px] ${muted}`}>{text}</span>;
}

function Insert({ index, disabled, update }: { index: number; disabled: boolean; update: Update }) {
    return (
        <span className="flex flex-col gap-1">
            <button type="button" className={tiny} disabled={disabled} title="Add an agent stage here" onClick={() => update((s) => addStage(s, index, "agent"))}>+ agent</button>
            <button type="button" className={tiny} disabled={disabled} title="Add a stage where you answer a question here" onClick={() => update((s) => addStage(s, index, "user"))}>+ you</button>
            <select className={tiny} disabled={disabled} aria-label="Add another kind of stage here" value=""
                onChange={(event) => {
                    const kind = event.currentTarget.value as EditableStageKind;
                    if (kind) update((s) => addStage(s, index, kind));
                }}>
                <option value="">+ more</option>
                <option value="arena">arena</option>
                <option value="split">split</option>
                <option value="check">check</option>
            </select>
        </span>
    );
}

function StageCard({ stage, index, count, change, entering, selected, focused, readOnly, update }: {
    stage: FlowStage; index: number; count: number; change: StageChange | undefined; entering?: boolean;
    selected: boolean; focused: boolean; readOnly: boolean; update: Update;
}) {
    const you = stage.kind === "user";
    const builtin = stage.kind === "builtin";
    return (
        <article data-entering={entering ? "true" : undefined} className={`flow-editor-stage flex w-48 flex-col gap-2 rounded-xl border p-3 ${you ? "border-amber-300/45 bg-amber-300/5" : "border-[var(--border)] bg-[var(--card)]/95"} ${selected ? "outline-2 outline-offset-2 outline-[var(--foreground)] outline-solid" : ""}`}>
            <button type="button" className="min-w-0 text-left disabled:cursor-default" disabled={readOnly} aria-pressed={selected} onClick={() => update((s) => selectStage(s, stage.id))}>
                <span className={`block font-mono text-[10px] ${muted}`}>{index + 1}</span>
                <span className="block text-[13px] font-semibold [overflow-wrap:anywhere]">{stage.title || "Untitled"}</span>
                <span className={`block text-[11px] ${you ? "text-amber-300" : muted} [overflow-wrap:anywhere]`}>{stageSummary(stage)}</span>
            </button>
            {change ? <span className={`self-start rounded-full border px-2 py-px font-mono text-[10px] ${marker[change].className}`}>{marker[change].text}</span> : null}
            {readOnly ? null : (
                <div className="mt-auto flex flex-wrap gap-1">
                    <button type="button" className={`${tiny} ${focused ? "!border-sky-300 !text-sky-300" : ""}`} aria-pressed={focused} title="Point your next Architect message at this stage"
                        onClick={() => update((s) => toggleFocus(s, stage.id))}>@</button>
                    {builtin ? <span className={`self-center font-mono text-[10px] ${muted}`}>keeps its place</span> : <>
                    <button type="button" className={tiny} disabled={index === 0} aria-label={`Move ${stage.title} earlier`} onClick={() => update((s) => moveStage(s, stage.id, -1))}>←</button>
                    <button type="button" className={tiny} disabled={index === count - 1} aria-label={`Move ${stage.title} later`} onClick={() => update((s) => moveStage(s, stage.id, 1))}>→</button>
                    <button type="button" className={`${tiny} hover:!border-red-300 hover:!text-red-300`} disabled={count <= 1} aria-label={`Remove ${stage.title}`} onClick={() => update((s) => removeStage(s, stage.id))}>×</button>
                    </>}
                </div>
            )}
        </article>
    );
}

function StageDetails({ draft, stage, update }: { draft: FlowDraft; stage: FlowStage; update: Update }) {
    const earlier = draft.stages.slice(0, draft.stages.findIndex(({ id }) => id === stage.id));
    const has = new Set(stage.inputs.map(inputKey));
    const set = (patch: Parameters<typeof updateStage>[2]) => update((s) => updateStage(s, stage.id, patch));
    // A built-in stage is shown in the same panel, locked: its code decides what it reads and does.
    const builtin = stage.kind === "builtin";
    return (
        <section className="modal-card shrink-0 space-y-3 rounded-2xl px-4 py-3.5" aria-label={`${stage.title} details`}>
            <div className="flex flex-wrap items-end gap-3">
                <label className="min-w-48 flex-1 space-y-1">
                    <span className={label}>Stage title</span>
                    <input type="text" className={field} value={stage.title} disabled={builtin} onChange={(event) => set({ title: event.currentTarget.value })} />
                </label>
                <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="What kind of stage">
                    {builtin ? (
                        <span role="radio" aria-checked className="rounded-full border border-emerald-300 bg-emerald-300/9 px-3 py-1.5 font-mono text-[11px] text-emerald-300">built in</span>
                    ) : KINDS.map((kind) => (
                        <button key={kind} type="button" role="radio" aria-checked={stage.kind === kind} onClick={() => update((s) => setStageKind(s, stage.id, kind))}
                            className={`rounded-full border px-3 py-1.5 font-mono text-[11px] ${stage.kind === kind ? "border-emerald-300 bg-emerald-300/9 text-emerald-300" : `border-[var(--border)] ${muted}`}`}>
                            {STAGE_KIND_LABELS[kind]}
                        </button>
                    ))}
                </div>
            </div>
            {builtin ? (
                <p className={`text-[12.5px] ${muted}`}>{BUILTIN_STAGES.find(({ id }) => id === stage.id)?.about} Add stages before or after it with the + buttons; what they produce is given to it. Its models are on its stage card on the canvas.</p>
            ) : <KindFields draft={draft} stage={stage} update={update} />}
            {builtin ? null : <fieldset className="space-y-1.5">
                <legend className={label}>It reads</legend>
                <div className="flex flex-wrap gap-1.5">
                    {[{ input: { kind: "request" as const }, title: "Your request", arena: false }, ...earlier.map((other) => ({ input: { kind: "stage" as const, stageId: other.id }, title: other.title, arena: other.kind === "arena" }))]
                        .map(({ input, title, arena }) => {
                            const on = has.has(inputKey(input));
                            const all = input.kind === "stage" && stage.inputs.some((item) => item.kind === "stage" && item.stageId === input.stageId && item.take === "all");
                            return (
                                <span key={inputKey(input)} className="flex items-center gap-1">
                                    <button type="button" aria-pressed={on} onClick={() => update((s) => toggleInput(s, stage.id, input))}
                                        className={`rounded-full border px-2.5 py-1 font-mono text-[11px] ${on ? "border-sky-300/60 bg-sky-300/10 text-sky-100" : `border-[var(--border)] ${muted}`}`}>
                                        {on ? "✓ " : ""}{title}
                                    </button>
                                    {on && arena && input.kind === "stage" ? (
                                        <button type="button" className={tiny} aria-pressed={all} title="Read every option, the chosen one marked, instead of only the chosen one"
                                            onClick={() => update((s) => setInputTake(s, stage.id, input.stageId, all ? "chosen" : "all"))}>
                                            {all ? "all options" : "chosen only"}
                                        </button>
                                    ) : null}
                                </span>
                            );
                        })}
                </div>
            </fieldset>}
        </section>
    );
}

function Text({ name, value, rows, placeholder, onChange }: { name: string; value: string; rows?: number; placeholder?: string; onChange: (value: string) => void }) {
    return (
        <label className="block space-y-1">
            <span className={label}>{name}</span>
            {rows ? <textarea rows={rows} className={field} value={value} placeholder={placeholder} onChange={(event) => onChange(event.currentTarget.value)} />
                : <input type="text" className={field} value={value} placeholder={placeholder} onChange={(event) => onChange(event.currentTarget.value)} />}
        </label>
    );
}

function Choice<T extends string | number>({ name, value, options, onChange }: { name: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (value: T) => void }) {
    return (
        <fieldset className="space-y-1">
            <legend className={label}>{name}</legend>
            <div className="flex flex-wrap gap-1">
                {options.map((option) => (
                    <button key={String(option.value)} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}
                        className={`rounded-full border px-2.5 py-1 font-mono text-[11px] ${value === option.value ? "border-sky-300/60 bg-sky-300/10 text-sky-100" : `border-[var(--border)] ${muted}`}`}>
                        {option.label}
                    </button>
                ))}
            </div>
        </fieldset>
    );
}

/** The fields of the stage's kind. */
function KindFields({ draft, stage, update }: { draft: FlowDraft; stage: FlowStage; update: Update }) {
    const set = (patch: Parameters<typeof updateStage>[2]) => update((s) => updateStage(s, stage.id, patch));
    switch (stage.kind) {
        case "user":
            return <Text name="Question for you" rows={3} value={stage.question} placeholder="What you’ll be asked at this point." onChange={(question) => set({ question })} />;
        case "agent":
            return (
                <>
                    <Text name="Role" value={stage.role} placeholder="e.g. Copy editor" onChange={(role) => set({ role })} />
                    <Text name="Instructions" rows={4} value={stage.instructions} placeholder="What this stage should do with its inputs." onChange={(instructions) => set({ instructions })} />
                    <Text name="It produces" value={stage.output} placeholder="e.g. A Markdown outline" onChange={(output) => set({ output })} />
                </>
            );
        case "arena":
            return (
                <>
                    <Text name="Each contestant's role" value={stage.role} placeholder="e.g. Inventor" onChange={(role) => set({ role })} />
                    <Text name="What each contestant does" rows={4} value={stage.instructions} placeholder="The same brief goes to every model." onChange={(instructions) => set({ instructions })} />
                    <Text name="Each produces" value={stage.output} onChange={(output) => set({ output })} />
                    <div className="flex flex-wrap gap-4">
                        <Choice name="Contestants" value={stage.contestants} options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} onChange={(contestants) => set({ contestants })} />
                        <Choice name="Who picks" value={stage.pick} options={[{ value: "user" as const, label: "You" }, { value: "judge" as const, label: "A judge model" }]} onChange={(pick) => set({ pick })} />
                    </div>
                    {stage.pick === "user"
                        ? <Text name="Question when you pick" value={stage.question} onChange={(question) => set({ question })} />
                        : <Text name="What the judge weighs" rows={2} value={stage.criteria ?? ""} placeholder="e.g. Originality, then feasibility." onChange={(criteria) => set({ criteria })} />}
                </>
            );
        case "split":
            return (
                <div className="space-y-2">
                    <span className={label}>Lanes, run in parallel</span>
                    {stage.lanes.map((lane) => (
                        <div key={lane.id} className="space-y-1.5 rounded-xl border border-[var(--border)] p-2.5">
                            <div className="flex gap-2">
                                <input type="text" className={field} value={lane.title} aria-label="Lane title" onChange={(event) => { const title = event.currentTarget.value; update((s) => updateLane(s, stage.id, lane.id, { title })); }} />
                                <input type="text" className={field} value={lane.role} aria-label="Lane role" placeholder="Role" onChange={(event) => { const role = event.currentTarget.value; update((s) => updateLane(s, stage.id, lane.id, { role })); }} />
                                <button type="button" className={`${tiny} hover:!border-red-300 hover:!text-red-300`} disabled={stage.lanes.length <= 2} aria-label={`Remove lane ${lane.title}`} onClick={() => update((s) => removeLane(s, stage.id, lane.id))}>×</button>
                            </div>
                            <textarea rows={3} className={field} value={lane.instructions} aria-label={`${lane.title} instructions`} placeholder="This lane's brief."
                                onChange={(event) => { const instructions = event.currentTarget.value; update((s) => updateLane(s, stage.id, lane.id, { instructions })); }} />
                        </div>
                    ))}
                    <button type="button" className={tiny} disabled={stage.lanes.length >= 4} onClick={() => update((s) => addLane(s, stage.id))}>+ lane</button>
                    <Text name="Each lane produces" value={stage.output} onChange={(output) => set({ output })} />
                </div>
            );
        case "check": {
            const earlier = draft.stages.slice(0, draft.stages.findIndex(({ id }) => id === stage.id)).filter(({ kind }) => kind !== "user");
            return (
                <>
                    <Text name="Role" value={stage.role} placeholder="e.g. Copy chief" onChange={(role) => set({ role })} />
                    <Text name="What it checks" rows={4} value={stage.instructions} placeholder="What passing means." onChange={(instructions) => set({ instructions })} />
                    <div className="flex flex-wrap gap-4">
                        <Choice name="On a fail, send back to" value={stage.sendBackTo} options={earlier.map(({ id, title }) => ({ value: id, label: title }))} onChange={(sendBackTo) => set({ sendBackTo })} />
                        <Choice name="At most" value={stage.maxRounds} options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n}×` }))} onChange={(maxRounds) => set({ maxRounds })} />
                    </div>
                </>
            );
        }
    }
}

function ArchitectPanel({ state, update, ask, dismissSuggestion }: { state: FlowEditorState; update: Update; ask: () => void; dismissSuggestion?: (() => void) | undefined }) {
    const log = useRef<HTMLOListElement>(null);
    const count = state.conversation.length;
    useEffect(() => {
        if (count) log.current?.lastElementChild?.scrollIntoView({ block: "end" });
    }, [count, state.pending]);
    const changes = state.proposal && state.draft ? [...stageChanges(state.draft, state.proposal.draft)] : [];
    const titleOf = (id: string) => state.proposal?.draft.stages.find((stage) => stage.id === id)?.title
        ?? state.draft?.stages.find((stage) => stage.id === id)?.title ?? id;
    const focus = state.focus.map((id) => ({ id, title: state.draft?.stages.find((stage) => stage.id === id)?.title ?? id }));

    return (
        <aside className="modal-card flex min-h-0 w-[24rem] shrink-0 flex-col rounded-2xl max-[900px]:w-full max-[900px]:min-h-80" aria-label="Flow Architect">
            <header className="hairline-b px-4 py-3">
                <h2 className="text-sm font-semibold">Flow Architect</h2>
                <p className={`text-xs ${muted}`}>Ask for changes or questions. Mark stages with @ to point at them.</p>
            </header>
            <ol ref={log} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3 text-[12.5px]" aria-live="polite">
                {count === 0 && state.pending === null ? (
                    <li className={`text-xs ${muted}`}>For example: “Add a fact-check stage before the final draft” or “Why does the outline need my answers?”</li>
                ) : null}
                {state.conversation.map((message, index) => (
                    <li key={index} className={message.role === "you" ? "ml-6 rounded-xl subtle-fill px-3 py-2" : "mr-6 whitespace-pre-wrap"}>
                        <span className={`block font-mono text-[10px] ${muted}`}>{message.role === "you" ? "You" : "Architect"}</span>
                        <span className="[overflow-wrap:anywhere]">{message.text}</span>
                    </li>
                ))}
                {state.pending === "architect" ? <li className={`font-mono text-xs ${muted}`} role="status">Architect is revising the flow…</li> : null}
            </ol>
            {state.proposal ? (
                <div className="mx-3 mb-2 space-y-2 rounded-xl border border-emerald-300/45 bg-emerald-300/8 px-3 py-2.5 text-xs">
                    <ul className="space-y-0.5">
                        {changes.map(([id, change]) => <li key={id}><span className={marker[change].className.split(" ")[1]}>{marker[change].text}</span> · {titleOf(id)}</li>)}
                        {changes.length === 0 ? <li>Renames or redescribes the flow.</li> : null}
                    </ul>
                    <div className="flex gap-2">
                        <button type="button" className="selected-fill rounded-full px-3 py-1 font-semibold" onClick={() => update(acceptProposal)}>Accept</button>
                        <button type="button" className={tiny} onClick={() => {
                            // Discarding a suggestion from a run is final; it won't be offered again for this version.
                            if (state.suggested) dismissSuggestion?.();
                            update(discardProposal);
                        }}>Discard</button>
                    </div>
                </div>
            ) : null}
            {state.error ? <p className="mx-3 mb-2 rounded-xl border border-amber-300/35 bg-amber-300/10 px-3 py-2 text-xs" role="alert">{state.error}</p> : null}
            <form className="hairline-t space-y-2 px-3 py-3" onSubmit={(event) => { event.preventDefault(); ask(); }}>
                {focus.length ? (
                    <div className="flex flex-wrap gap-1.5">
                        {focus.map(({ id, title }) => (
                            <span key={id} className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/45 bg-sky-300/10 px-2 py-px font-mono text-[11px] text-sky-100">
                                @{title}<button type="button" aria-label={`Stop pointing at ${title}`} onClick={() => update((s) => toggleFocus(s, id))}>×</button>
                            </span>
                        ))}
                    </div>
                ) : null}
                <textarea rows={3} className={field} value={state.message} disabled={!state.draft || state.pending !== null}
                    placeholder={state.draft ? "Tell the Architect what to change…" : "Start a flow first."}
                    aria-label="Message to the Flow Architect"
                    onChange={(event) => { const { value } = event.currentTarget; update((s) => setMessage(s, value)); }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            ask();
                        }
                    }} />
                <div className="flex items-center justify-between gap-2">
                    <span className={`font-mono text-[10.5px] ${muted}`}>⌘↵ sends</span>
                    <button type="submit" disabled={!canAsk(state)} className="selected-fill rounded-full px-4 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40">Send</button>
                </div>
            </form>
        </aside>
    );
}

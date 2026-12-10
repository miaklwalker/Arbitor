import { useEffect, useRef, useState } from "react";
import type { Action, ModalView, SavedIdeaView } from "#shared/contract.ts";
import { filterSavedIdeas, highlightMatches } from "./saved-ideas-filter.ts";

type SavedModal = Extract<ModalView, { kind: "savedIdeas" }>;
type Act = (action: Action) => void;
const quiet = "rounded-full quiet-box px-3 py-1 disabled:opacity-40";
const field = "w-full rounded-lg quiet-box px-3 py-2";
const muted = "text-[var(--muted-foreground)]";

function highlighted(text: string, query: string) {
    return highlightMatches(text, query).map((segment, index) => segment.match
        ? <mark key={index} className="rounded-sm bg-[var(--foreground)]/15 text-[var(--foreground)]">{segment.text}</mark>
        : segment.text,
    );
}

export function SavedIdeasCard({ modal, act, query: controlledQuery, setQuery: setControlledQuery }: {
    modal: SavedModal;
    act: Act;
    query?: string;
    setQuery?: (query: string) => void;
}) {
    const [showArchived, setShowArchived] = useState(false);
    const [editing, setEditing] = useState<string>();
    const [localQuery, setLocalQuery] = useState("");
    const query = controlledQuery ?? localQuery;
    const setQuery = setControlledQuery ?? setLocalQuery;
    const ideas = modal.ideas.filter(({ status }) => status === (showArchived ? "archived" : "saved"));
    const matches = filterSavedIdeas(ideas, query);
    const visibleIdeas = editing ? filterSavedIdeas(ideas, query, editing) : matches;

    return (
        <div className="space-y-4 text-sm">
            <header className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-medium">Saved ideas</h2>
                <button type="button" className={quiet} onClick={() => act({ type: "savedIdeas.close" })}>Back to intent</button>
            </header>
            <div className="flex gap-2 text-xs font-mono">
                <button type="button" aria-pressed={!showArchived} className={`${quiet} ${!showArchived ? "selected-fill" : ""}`} onClick={() => { setShowArchived(false); setEditing(undefined); }}>Saved</button>
                <button type="button" aria-pressed={showArchived} className={`${quiet} ${showArchived ? "selected-fill" : ""}`} onClick={() => { setShowArchived(true); setEditing(undefined); }}>Archived</button>
            </div>
            <div className="flex items-center gap-3">
                <input type="text" aria-label="Search ideas" placeholder="Search ideas…" className={`${field} min-w-0 flex-1`} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
                {query.trim() && <span aria-live="polite" className={`shrink-0 text-xs ${muted}`}>{matches.length} of {ideas.length}</span>}
            </div>
            {modal.error && <p role="alert" className="text-xs">{modal.error}</p>}
            {visibleIdeas.length === 0 && <p className={muted}>{ideas.length === 0 ? (showArchived ? "No archived ideas." : "Saved ideas will appear here.") : "No matching ideas."}</p>}
            <ul className="space-y-2">
                {visibleIdeas.map((idea) => (
                    <li key={idea.id} className="quiet-box rounded-xl p-3 sm:p-4">
                        {editing === idea.id ? <SavedIdeaEditor
                            idea={idea}
                            projects={modal.projects}
                            flows={modal.flows}
                            act={act}
                            close={() => setEditing(undefined)}
                        /> : <div className="space-y-2">
                            <h3 className="font-medium break-words">{highlighted(idea.title, query)}</h3>
                            <p className={`text-xs font-mono ${muted}`}>
                                {modal.projects.find(({ id }) => id === idea.projectId)?.name ?? "No project assigned"} · {modal.flows.find(({ id }) => id === (idea.flowId ?? "feature-ui"))?.label ?? idea.flowId}
                            </p>
                            {idea.prompt !== idea.title && <p className={`line-clamp-3 whitespace-pre-wrap break-words ${muted}`}>{highlighted(idea.prompt, query)}</p>}
                            <div className="flex flex-wrap gap-2 text-xs font-mono">
                                {idea.status === "archived" ? (
                                    <button type="button" className={quiet} onClick={() => act({ type: "savedIdeas.restore", id: idea.id })}>Restore</button>
                                ) : <>
                                    <button type="button" className={`${quiet} selected-fill`} disabled={!modal.flows.some(({ id }) => id === (idea.flowId ?? "feature-ui"))} onClick={() => act({ type: "savedIdeas.start", id: idea.id })}>Start →</button>
                                    <button type="button" className={quiet} onClick={() => setEditing(idea.id)}>Edit</button>
                                    <button type="button" className={quiet} onClick={() => act({ type: "savedIdeas.archive", id: idea.id })}>Archive</button>
                                </>}
                            </div>
                        </div>}
                    </li>
                ))}
            </ul>
        </div>
    );
}

function SavedIdeaEditor({ idea, projects, flows, act, close }: {
    idea: SavedIdeaView;
    projects: SavedModal["projects"];
    flows: SavedModal["flows"];
    act: Act;
    close: () => void;
}) {
    const [title, setTitle] = useState(idea.title);
    const [prompt, setPrompt] = useState(idea.prompt);
    const [notes, setNotes] = useState(idea.notes);
    const [projectId, setProject] = useState(idea.projectId ?? "");
    const [flowId, setFlow] = useState(idea.flowId ?? "");
    return (
        <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim() || !prompt.trim()) return;
            act({ type: "savedIdeas.edit", id: idea.id, title, prompt, notes, projectId: projectId || null, flowId: flowId || null });
            close();
        }}>
            <label className="block space-y-1">Title
                <input className={field} value={title} onChange={(event) => setTitle(event.currentTarget.value)} required />
            </label>
            <label className="block space-y-1">Idea
                <textarea className={field} rows={3} value={prompt} onChange={(event) => setPrompt(event.currentTarget.value)} required />
            </label>
            <label className="block space-y-1">Notes
                <textarea className={field} rows={2} value={notes} onChange={(event) => setNotes(event.currentTarget.value)} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1">Project
                    <select className={field} value={projectId} onChange={(event) => setProject(event.currentTarget.value)}>
                        <option value="">Unassigned</option>
                        {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    </select>
                </label>
                <label className="block space-y-1">Flow
                    <select className={field} value={flowId} onChange={(event) => setFlow(event.currentTarget.value)}>
                        <option value="">Default</option>
                        {flows.map((flow) => <option key={flow.id} value={flow.id}>{flow.label}</option>)}
                        {idea.flowId && !flows.some(({ id }) => id === idea.flowId) && <option value={idea.flowId}>{idea.flowId} (unavailable)</option>}
                    </select>
                    <span className={`block text-xs ${muted}`}>{flows.find(({ id }) => id === (flowId || "feature-ui"))?.description}</span>
                </label>
            </div>
            <div className="flex justify-end gap-2 text-xs font-mono">
                <button type="button" className={quiet} onClick={close}>Cancel</button>
                <button type="submit" className={`${quiet} selected-fill`} disabled={!title.trim() || !prompt.trim()}>Save changes</button>
            </div>
        </form>
    );
}

export function CaptureIdea({ flowLabel, prompt, setPrompt, close }: {
    flowLabel?: string | undefined;
    prompt: string;
    setPrompt: (prompt: string) => void;
    close: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => { dialog.current?.showModal(); }, []);

    return (
        <dialog ref={dialog} aria-labelledby="capture-idea-title" onCancel={(event) => {
            event.preventDefault();
            if (!saving) close();
        }} className="modal-card m-auto w-[min(32rem,94vw)] rounded-2xl p-5 text-[var(--foreground)] backdrop:bg-black/40">
            <form className="space-y-3 text-sm" onSubmit={async (event) => {
                event.preventDefault();
                if (saving || !prompt.trim()) return;
                setSaving(true);
                setError("");
                try {
                    await window.arbiter.act({ type: "savedIdeas.capture", prompt });
                    setPrompt("");
                    close();
                } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                    setSaving(false);
                }
            }}>
                <h2 id="capture-idea-title" className="font-medium">Save an idea for later</h2>
                {flowLabel && <p className={`text-xs ${muted}`}>Flow · {flowLabel}</p>}
                <textarea aria-label="Idea" placeholder="What would you like to try?" className={field} rows={5} value={prompt} onChange={(event) => setPrompt(event.currentTarget.value)} disabled={saving} />
                {error && <p role="alert">{error}</p>}
                <div className="flex justify-end gap-2 text-xs font-mono">
                    <button type="button" className={quiet} disabled={saving} onClick={close}>Close</button>
                    <button type="submit" className={`${quiet} selected-fill`} disabled={saving || !prompt.trim()}>Save idea</button>
                </div>
            </form>
        </dialog>
    );
}

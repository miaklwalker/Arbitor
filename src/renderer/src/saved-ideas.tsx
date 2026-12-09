import { useState } from "react";
import type { Action, ModalView, SavedIdeaView } from "#shared/contract.ts";

type SavedModal = Extract<ModalView, { kind: "savedIdeas" }>;
type Act = (action: Action) => void;
const quiet = "rounded-full quiet-box px-3 py-1 disabled:opacity-40";
const field = "w-full rounded-lg quiet-box px-3 py-2";
const muted = "text-[var(--muted-foreground)]";

export function SavedIdeasCard({ modal, act }: { modal: SavedModal; act: Act }) {
    const [showArchived, setShowArchived] = useState(false);
    const [editing, setEditing] = useState<string>();
    const ideas = modal.ideas.filter(({ status }) => status === (showArchived ? "archived" : "saved"));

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
            {modal.error && <p role="alert" className="text-xs">{modal.error}</p>}
            {ideas.length === 0 && <p className={muted}>{showArchived ? "No archived ideas." : "Saved ideas will appear here."}</p>}
            <ul className="space-y-2">
                {ideas.map((idea) => (
                    <li key={idea.id} className="quiet-box rounded-xl p-3 sm:p-4">
                        {editing === idea.id ? <SavedIdeaEditor
                            idea={idea}
                            projects={modal.projects}
                            act={act}
                            close={() => setEditing(undefined)}
                        /> : <div className="space-y-2">
                            <h3 className="font-medium break-words">{idea.title}</h3>
                            <p className={`text-xs font-mono ${muted}`}>
                                {modal.projects.find(({ id }) => id === idea.projectId)?.name ?? "No project assigned"} · {idea.flowId && idea.flowId !== "feature-ui" ? idea.flowId : "UI Build"}
                            </p>
                            {idea.prompt !== idea.title && <p className={`line-clamp-3 whitespace-pre-wrap break-words ${muted}`}>{idea.prompt}</p>}
                            <div className="flex flex-wrap gap-2 text-xs font-mono">
                                {idea.status === "archived" ? (
                                    <button type="button" className={quiet} onClick={() => act({ type: "savedIdeas.restore", id: idea.id })}>Restore</button>
                                ) : <>
                                    <button type="button" className={`${quiet} selected-fill`} disabled={Boolean(idea.flowId && idea.flowId !== "feature-ui")} onClick={() => act({ type: "savedIdeas.start", id: idea.id })}>Start →</button>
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

function SavedIdeaEditor({ idea, projects, act, close }: {
    idea: SavedIdeaView;
    projects: SavedModal["projects"];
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
                        <option value="feature-ui">UI Build</option>
                        {idea.flowId && idea.flowId !== "feature-ui" && <option value={idea.flowId}>{idea.flowId} (unavailable)</option>}
                    </select>
                </label>
            </div>
            <div className="flex justify-end gap-2 text-xs font-mono">
                <button type="button" className={quiet} onClick={close}>Cancel</button>
                <button type="submit" className={`${quiet} selected-fill`} disabled={!title.trim() || !prompt.trim()}>Save changes</button>
            </div>
        </form>
    );
}

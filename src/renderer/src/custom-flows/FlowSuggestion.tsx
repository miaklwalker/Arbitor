import { useEffect, useState } from "react";
import type { ArbiterBridge } from "#shared/contract.ts";
import type { FlowDraft, FlowEditSource } from "#shared/custom-flows.ts";

// Validation may reorder object fields. Stage and input array order still matters.
function draftKey(draft: FlowDraft) {
    return JSON.stringify(draft, (_, value) => value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
        : value);
}

export function insertionDetails(base: FlowDraft, proposed: FlowDraft) {
    const existing = new Set(base.stages.map(stage => stage.id));
    const retained = proposed.stages.filter(stage => existing.has(stage.id));
    const additions = proposed.stages.flatMap((stage, i, stages) => {
        if (existing.has(stage.id)) return [];
        const before = stages[i - 1]?.title ?? "Idea";
        const after = stages[i + 1]?.title;
        return [{ stage, position: after ? `Between ${before} and ${after}` : `After ${before}` }];
    });
    // A one-click save must never silently include removals, reordering or other edits.
    const standalone = additions.length > 0 && draftKey(base) === draftKey({ ...proposed, stages: retained });
    return { additions, standalone };
}

export function FlowSuggestion({ bridge, flowId, pinned, editing, review, resolved }: {
    bridge: Pick<ArbiterBridge, "act" | "flowSave" | "flowEditSource">;
    flowId: string;
    pinned: boolean;
    editing: boolean;
    review: () => void;
    resolved: (accepted: boolean) => void;
}) {
    const [source, setSource] = useState<FlowEditSource>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        let live = true;
        Promise.resolve().then(() => bridge.flowEditSource(flowId)).then(
            value => { if (live) setSource(value); },
            () => { if (live) setError("Couldn’t load the suggestion. Open the editor to retry."); },
        );
        return () => { live = false; };
    }, [bridge, flowId]);
    const proposal = source?.suggestion;
    const details = source?.draft && proposal && insertionDetails(source.draft, proposal.draft);
    async function decide(accept: boolean) {
        if (!proposal || busy) return;
        setBusy(true);
        setError("");
        try {
            const latest = await bridge.flowEditSource(flowId);
            if (JSON.stringify(latest.suggestion) !== JSON.stringify(proposal)) {
                setSource(latest);
                throw new Error("This suggestion changed. Review the current flow.");
            }
            if (accept) await bridge.flowSave(proposal.draft, flowId);
            else await bridge.act({ type: "customFlow.dismissSuggestion", flowId });
            resolved(accept);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setBusy(false);
        }
    }
    if (!proposal && !error) return null;
    return (
        <aside aria-label="Flow Architect suggestion" className="rounded-xl border border-emerald-400/25 bg-[var(--background)] p-4 text-sm shadow-lg">
            <div className="text-xs font-mono text-emerald-500">Flow Architect · From your last run</div>
            {details?.additions.map(({ stage, position }) => (
                <div key={stage.id} className="mt-2"><strong>Add {stage.title}</strong> · {position}</div>
            ))}
            <p className="mt-1 whitespace-pre-wrap break-words text-[var(--muted-foreground)]">{proposal?.reason}</p>
            {pinned && <p className="mt-1 text-xs">Changes apply to future runs. This run keeps its version.</p>}
            {error && <p role="alert" className="mt-2 text-red-500">{error}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-3">
                {details?.standalone && !editing && <button type="button" disabled={busy} onClick={() => void decide(true)}
                    className="rounded-full bg-emerald-300 px-3 py-1.5 font-medium text-emerald-950 disabled:opacity-50">Accept &amp; save</button>}
                <button type="button" disabled={busy} onClick={review}>{editing ? "Resume editing" : "Review changes"}</button>
                {proposal && !editing && <button type="button" disabled={busy} className="text-[var(--muted-foreground)]" onClick={() => void decide(false)}>Dismiss</button>}
                {busy && <span role="status">Updating…</span>}
            </div>
        </aside>
    );
}

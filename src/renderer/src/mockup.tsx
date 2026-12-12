import { useEffect, useMemo, useRef, useState } from "react";
import { questionPreviewDocument } from "./question-preview.ts";

/** A model's HTML mockup, isolated: scripts run, but it can't reach Arbiter. */
export function Mockup({ html, className, title = "Prototype", staticPreview = false }: {
    html: string; className: string; title?: string; staticPreview?: boolean;
}) {
    const srcDoc = useMemo(() => staticPreview ? questionPreviewDocument(html) : html, [staticPreview, html]);
    const sandbox = staticPreview ? "" : "allow-scripts";
    const [open, setOpen] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const expand = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (open) dialog.current?.showModal();
    }, [open]);
    const close = () => {
        dialog.current?.close();
        setOpen(false);
        expand.current?.focus();
    };
    const frame = "block w-full border-0 rounded-md bg-transparent";
    return (
        <div className="space-y-2">
            <button ref={expand} type="button" onClick={() => setOpen(true)} className="rounded-full quiet-box px-3 py-1 text-xs font-mono">
                Expand preview<span className="sr-only"> · {title}</span>
            </button>
            <iframe title={title} sandbox={sandbox} srcDoc={srcDoc} className={`${className} ${frame}`} />
            {open && (
                <dialog ref={dialog} aria-label={`${title} expanded preview`} onCancel={(event) => { event.preventDefault(); close(); }}
                    className="modal-card m-auto max-h-[94dvh] w-[min(94vw,88rem)] max-w-none rounded-2xl p-4 text-[var(--foreground)] backdrop:bg-black/55">
                    <div className="mb-3 flex items-center justify-between gap-3">
                        <h3 className="font-medium">{title}</h3>
                        <button type="button" onClick={close} className="rounded-full quiet-box px-3 py-1 text-xs font-mono">Close preview</button>
                    </div>
                    <iframe title={`${title} large preview`} sandbox={sandbox} srcDoc={srcDoc} className={`h-[min(78dvh,60rem)] ${frame}`} />
                </dialog>
            )}
        </div>
    );
}

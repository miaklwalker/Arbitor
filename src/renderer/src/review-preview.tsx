import { useEffect, useState } from "react";
import type { Action, PreviewView } from "#shared/contract.ts";

type Act = (action: Action) => unknown;

const STATUS_TEXT: Record<PreviewView["status"], string> = {
    starting: "starting the feature branch…",
    running: "running",
    failed: "didn't start",
    stopped: "stopped",
    unconfigured: "no preview command",
};

/** The concept you picked beside the feature branch actually running. */
export function ResultView({ preview, protoHtml, protoName, act }: { preview: PreviewView | undefined; protoHtml: string; protoName: string; act: Act }) {
    const frame = "block w-full h-[clamp(18rem,46vh,34rem)] group-data-[expanded=true]:h-[64dvh] rounded-md border-0";
    return (
        <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
                <figure className="space-y-1">
                    <figcaption className="text-[11px] font-mono text-[var(--muted-foreground)]">concept · {protoName}</figcaption>
                    <iframe title={`${protoName} concept`} sandbox="allow-scripts" srcDoc={protoHtml} className={`${frame} bg-transparent`} />
                </figure>
                <figure className="space-y-1">
                    <figcaption className="text-[11px] font-mono text-[var(--muted-foreground)]">
                        built · {preview ? STATUS_TEXT[preview.status] : "preview off"}
                    </figcaption>
                    {preview?.liveUrl ? (
                        <iframe title="The feature branch running" src={preview.liveUrl} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" className={`${frame} bg-white`} />
                    ) : (
                        <ResultPlaceholder preview={preview} act={act} />
                    )}
                </figure>
            </div>
            {preview ? <PreviewCommand preview={preview} act={act} /> : null}
        </div>
    );
}

function ResultPlaceholder({ preview, act }: { preview: PreviewView | undefined; act: Act }) {
    const box = "flex h-[clamp(18rem,46vh,34rem)] group-data-[expanded=true]:h-[64dvh] flex-col items-start justify-center gap-2 rounded-md quiet-box p-4 text-xs font-mono text-[var(--muted-foreground)]";
    if (!preview) return <div className={box}>Previews are off in this session.</div>;
    if (preview.status === "running") {
        return (
            <div className={box}>
                <p className="text-[var(--foreground)]">The feature branch opened in its own window.</p>
                <p>It uses a throwaway copy of your data, so nothing you do there reaches your real runs.</p>
            </div>
        );
    }
    if (preview.status === "starting") return <div className={box}><p>Building and starting the feature branch…</p></div>;
    if (preview.status === "unconfigured") return <div className={box}><p>Couldn't guess how to run this project. Set a preview command below.</p></div>;
    return (
        <div className={box}>
            <p role="alert" className="text-[var(--foreground)]">{preview.error ?? "The preview stopped."}</p>
            {preview.log ? <pre className="max-h-40 w-full overflow-auto whitespace-pre-wrap text-[10px] opacity-70">{preview.log}</pre> : null}
            <button type="button" className="rounded-full quiet-box px-3 py-1" onClick={() => act({ type: "preview.restart" })}>Try again</button>
        </div>
    );
}

/** The detected or saved command, editable and saved for this project. */
function PreviewCommand({ preview, act }: { preview: PreviewView; act: Act }) {
    const [command, setCommand] = useState(preview.command);
    const [url, setUrl] = useState(preview.url ?? "");
    useEffect(() => {
        setCommand(preview.command);
        setUrl(preview.url ?? "");
    }, [preview.command, preview.url]);
    const changed = command.trim() !== preview.command || url.trim() !== (preview.url ?? "");
    return (
        <details className="text-xs font-mono text-[var(--muted-foreground)]" open={preview.status === "unconfigured" || undefined}>
            <summary className="cursor-pointer hover:text-[var(--foreground)]">
                preview command{preview.detected ? " (guessed)" : ""}: {preview.command || "none"}
            </summary>
            <form
                className="mt-2 grid gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (command.trim()) act({ type: "preview.configure", command, ...(url.trim() ? { url } : {}) });
                }}
            >
                <label className="grid gap-1">
                    <span>Command, run in the feature branch. {"{port}"} and {"{dataDir}"} are filled in.</span>
                    <input value={command} onChange={(e) => setCommand(e.target.value)} className="rounded-md quiet-box px-2 py-1 text-[var(--foreground)]" />
                </label>
                <label className="grid gap-1">
                    <span>URL to show here (leave empty for an app that opens its own window)</span>
                    <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:{port}" className="rounded-md quiet-box px-2 py-1 text-[var(--foreground)]" />
                </label>
                <div className="flex gap-2">
                    <button type="submit" disabled={!command.trim() || (!changed && !preview.detected)} className="rounded-full quiet-box px-3 py-1 disabled:opacity-40">Save for this project and restart</button>
                    <button type="button" className="rounded-full quiet-box px-3 py-1" onClick={() => act({ type: "preview.restart" })}>Restart</button>
                </div>
            </form>
        </details>
    );
}

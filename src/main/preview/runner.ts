import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

export type PreviewStatus = "starting" | "running" | "failed" | "stopped";

export interface PreviewState {
    status: PreviewStatus;
    /** The command as run, placeholders filled. */
    command: string;
    url?: string;
    /** Last lines of output, for when it fails. */
    log: string;
    error?: string;
}

export interface PreviewRunner {
    start(input: { cwd: string; command: string; url?: string; env: Record<string, string> }): void;
    stop(): Promise<void>;
    state(): PreviewState | null;
}

const LOG_LINES = 40;
const URL_TIMEOUT_MS = 180_000;
/** A window app counts as running once it has stayed up this long. */
const DESKTOP_SETTLE_MS = 8_000;

export async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.unref();
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = typeof address === "object" && address ? address.port : 0;
            server.close(() => resolve(port));
        });
    });
}

/** Runs one preview process at a time, in its own process group so stopping it stops everything it started. */
export function createPreviewRunner(onChange: () => void, fetchUrl: (url: string) => Promise<boolean> = defaultFetch): PreviewRunner {
    let child: ChildProcess | null = null;
    let current: PreviewState | null = null;
    let generation = 0;
    const lines: string[] = [];

    const update = (patch: Partial<PreviewState>) => {
        if (!current) return;
        current = { ...current, ...patch, log: lines.join("\n") };
        onChange();
    };

    const kill = async (proc: ChildProcess) => {
        if (proc.exitCode !== null || proc.signalCode !== null || !proc.pid) return;
        const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
        try { process.kill(-proc.pid, "SIGTERM"); } catch { proc.kill("SIGTERM"); }
        const timer = setTimeout(() => { try { process.kill(-proc.pid!, "SIGKILL"); } catch { proc.kill("SIGKILL"); } }, 3000);
        await exited;
        clearTimeout(timer);
    };

    return {
        start({ cwd, command, url, env }) {
            const gen = ++generation;
            lines.length = 0;
            current = { status: "starting", command, ...(url ? { url } : {}), log: "" };
            onChange();
            const { ELECTRON_RUN_AS_NODE: _drop, ...inherited } = process.env;
            const proc = spawn("/bin/sh", ["-c", command], { cwd, env: { ...inherited, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
            child = proc;
            const take = (chunk: Buffer) => {
                for (const line of chunk.toString().split("\n")) if (line.trim()) lines.push(line);
                lines.splice(0, Math.max(0, lines.length - LOG_LINES));
            };
            proc.stdout?.on("data", take);
            proc.stderr?.on("data", take);
            proc.on("error", (error) => gen === generation && update({ status: "failed", error: error.message }));
            proc.on("exit", (code, signal) => {
                if (gen !== generation || current?.status === "stopped") return;
                if (code === 0 || signal) update({ status: "stopped" });
                else update({ status: "failed", error: `The preview command exited with code ${code}.` });
            });
            if (url) {
                void (async () => {
                    const deadline = Date.now() + URL_TIMEOUT_MS;
                    while (gen === generation && current?.status === "starting" && Date.now() < deadline) {
                        if (await fetchUrl(url)) return update({ status: "running" });
                        await new Promise((r) => setTimeout(r, 1000));
                    }
                    if (gen === generation && current?.status === "starting") update({ status: "failed", error: `Nothing answered at ${url} within ${URL_TIMEOUT_MS / 1000}s.` });
                })();
            } else {
                setTimeout(() => {
                    if (gen === generation && current?.status === "starting") update({ status: "running" });
                }, DESKTOP_SETTLE_MS);
            }
        },
        async stop() {
            generation++;
            const proc = child;
            child = null;
            if (current) current = { ...current, status: "stopped" };
            if (proc) await kill(proc);
            onChange();
        },
        state: () => current,
    };
}

async function defaultFetch(url: string): Promise<boolean> {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
        return response.status < 500;
    } catch {
        return false;
    }
}

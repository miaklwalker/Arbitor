import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ScanState } from "#shared/contract.ts";
import { detectStack } from "./onboarding.ts";

/** Read-only repo scanner (PLAN §9.2). It never writes, and reads only a whitelist of files. */

export const SCAN_TIMEOUT_MS = 5000;
const MAX_SOURCES = 20;
const FIXED_FILES = ["package.json", "tsconfig.json", ".editorconfig", ".prettierrc", ".prettierrc.json"];
const SOURCE = /\.(ts|tsx|js|jsx)$/;

async function isDir(p: string): Promise<boolean> {
    return stat(p).then((s) => s.isDirectory(), () => false);
}

async function listSources(root: string, rel = "src"): Promise<string[]> {
    const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
    const found: string[] = [];
    for (const e of entries) {
        const child = `${rel}/${e.name}`;
        if (e.isDirectory()) {
            if (e.name !== "node_modules" && e.name !== ".git") found.push(...(await listSources(root, child)));
        } else if (e.isFile() && SOURCE.test(e.name)) found.push(child);
    }
    return found;
}

async function read(dir: string): Promise<{ name: string; chips: string[] }> {
    const names = [...FIXED_FILES];
    for (const e of await readdir(dir)) if (/^prettier\.config\.[^.]+$/.test(e)) names.push(e);
    names.push(...(await listSources(dir)).sort().slice(0, MAX_SOURCES));
    const files: Record<string, string> = {};
    await Promise.all(
        names.map(async (n) => {
            const text = await readFile(path.join(dir, n), "utf8").catch(() => undefined);
            if (text !== undefined) files[n] = text;
        }),
    );
    return { name: path.basename(dir), chips: detectStack(files) };
}

/** Scans `dir`; resolves with `done` or `error` and the spec's messages. Never throws. */
export async function scanRepo(dir: string, options: { timeoutMs?: number } = {}): Promise<Extract<ScanState, { kind: "done" | "error" }>> {
    const error = (message: string) => ({ kind: "error" as const, path: dir, message });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ReturnType<typeof error>>((resolve) => {
        timer = setTimeout(() => resolve(error("Scan timed out.")), options.timeoutMs ?? SCAN_TIMEOUT_MS);
    });
    const work = (async () => {
        if (!(await isDir(dir))) return error("Couldn't read that folder.");
        if (!(await stat(path.join(dir, ".git")).then(() => true, () => false))) return error("Not a git repository.");
        const { name, chips } = await read(dir);
        return { kind: "done" as const, path: dir, name, chips };
    })().catch(() => error("Couldn't read that folder."));
    try {
        return await Promise.race([work, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

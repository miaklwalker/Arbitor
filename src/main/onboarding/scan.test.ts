import { execFileSync } from "node:child_process";
import * as realFs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsTracker = {
    reads: [] as string[],
    writes: [] as string[],
    hangDir: null as string | null,
};

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        readFile: (async (target: Parameters<typeof actual.readFile>[0], ...rest: unknown[]) => {
            const p = String(target);
            fsTracker.reads.push(p);
            if (fsTracker.hangDir && p.startsWith(fsTracker.hangDir)) {
                return new Promise<never>(() => {});
            }
            return (actual.readFile as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
        }) as typeof actual.readFile,
        writeFile: (async (target: Parameters<typeof actual.writeFile>[0], ...rest: unknown[]) => {
            fsTracker.writes.push(String(target));
            return (actual.writeFile as (...args: unknown[]) => Promise<unknown>)(target, ...rest);
        }) as typeof actual.writeFile,
    };
});

import * as scanModule from "./scan.ts";

type NormalizedScan =
    | { ok: true; path: string; name: string; chips: string[] }
    | { ok: false; path: string; message: string };

function getScanner(): (dir: string, ...rest: unknown[]) => Promise<unknown> {
    const mod = scanModule as Record<string, unknown>;
    for (const key of ["scanRepo", "scanProject", "scanFolder", "scanDirectory", "scan", "default"]) {
        if (typeof mod[key] === "function") {
            return mod[key] as (dir: string, ...rest: unknown[]) => Promise<unknown>;
        }
    }
    const firstFn = Object.values(mod).find((v) => typeof v === "function");
    if (typeof firstFn === "function") {
        return firstFn as (dir: string, ...rest: unknown[]) => Promise<unknown>;
    }
    throw new Error("src/main/onboarding/scan.ts does not export a scanner function");
}

async function runScan(dir: string): Promise<NormalizedScan> {
    const fn = getScanner();
    try {
        const res = (await fn(dir)) as Record<string, unknown>;
        if (res.kind === "done" || res.type === "scanned" || res.ok === true) {
            return {
                ok: true,
                path: String(res.path ?? dir),
                name: String(res.name ?? path.basename(dir)),
                chips: res.chips as string[],
            };
        }
        if (res.kind === "error" || res.type === "scanFailed" || res.ok === false) {
            return {
                ok: false,
                path: String(res.path ?? dir),
                message: String(res.message ?? ""),
            };
        }
        if (Array.isArray(res.chips)) {
            return {
                ok: true,
                path: String(res.path ?? dir),
                name: String(res.name ?? path.basename(dir)),
                chips: res.chips as string[],
            };
        }
        throw new Error(`Unexpected scan result shape: ${JSON.stringify(res)}`);
    } catch (err) {
        return {
            ok: false,
            path: dir,
            message: err instanceof Error ? err.message : String(err),
        };
    }
}

const tempDirs: string[] = [];

async function makeTempDir(prefix = "arbiter-scan-"): Promise<string> {
    const dir = await realFs.realpath(await realFs.mkdtemp(path.join(tmpdir(), prefix)));
    tempDirs.push(dir);
    return dir;
}

afterEach(async () => {
    fsTracker.reads = [];
    fsTracker.writes = [];
    fsTracker.hangDir = null;
    vi.useRealTimers();
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) await realFs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
});

describe("repo scan adapter (§5.2)", () => {
    it("scans a git repository and detects stack chips and project basename", async () => {
        const root = await makeTempDir();
        const repoDir = path.join(root, "quiet-app");
        await realFs.mkdir(path.join(repoDir, ".git"), { recursive: true });
        await realFs.mkdir(path.join(repoDir, "src"), { recursive: true });
        await realFs.writeFile(
            path.join(repoDir, "package.json"),
            JSON.stringify({
                dependencies: { react: "19.0.0", "drizzle-orm": "0.45.0", "better-sqlite3": "13.0.0" },
                devDependencies: { electron: "45.0.0", tailwindcss: "^4.2.0", vitest: "4.0.0" },
            }),
        );
        await realFs.writeFile(path.join(repoDir, "tsconfig.json"), "{}");
        await realFs.writeFile(path.join(repoDir, ".prettierrc"), '{"semi": false}');
        await realFs.writeFile(path.join(repoDir, ".editorconfig"), "[*]\nindent_size = 4\n");
        await realFs.writeFile(path.join(repoDir, "src", "index.tsx"), "export function App() {\n    return null\n}\n");

        const result = await runScan(repoDir);
        expect(result).toEqual({
            ok: true,
            path: repoDir,
            name: "quiet-app",
            chips: [
                "electron",
                "react",
                "tailwind v4",
                "drizzle · sqlite",
                "vitest",
                "typescript",
                "4-space",
                "no semicolons",
            ],
        });
    });

    it("accepts a git worktree where .git is a file and returns empty chips when nothing is recognised", async () => {
        const repoDir = await makeTempDir("arbiter-wt-");
        await realFs.writeFile(path.join(repoDir, ".git"), "gitdir: /tmp/somewhere/.git/worktrees/wt\n");

        const result = await runScan(repoDir);
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.name).toBe(path.basename(repoDir));
            expect(result.chips).toEqual([]);
        }
    });

    it("returns 'Not a git repository.' when the folder has no .git", async () => {
        const dir = await makeTempDir("arbiter-nogit-");
        await realFs.writeFile(path.join(dir, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0" } }));

        const result = await runScan(dir);
        expect(result).toEqual({
            ok: false,
            path: dir,
            message: "Not a git repository.",
        });
    });

    it("returns \"Couldn't read that folder.\" when the folder does not exist or cannot be read", async () => {
        const missing = path.join(tmpdir(), `arbiter-missing-${Date.now()}-${Math.random().toString(16).slice(2)}`);
        const result = await runScan(missing);
        expect(result).toEqual({
            ok: false,
            path: missing,
            message: "Couldn't read that folder.",
        });
    });

    it("reads only whitelisted config files and at most the first 20 sorted source files under src/", async () => {
        const repoDir = await makeTempDir("arbiter-whitelist-");
        await realFs.mkdir(path.join(repoDir, ".git"), { recursive: true });
        await realFs.mkdir(path.join(repoDir, "src"), { recursive: true });
        await realFs.mkdir(path.join(repoDir, "scripts"), { recursive: true });

        // First 20 sorted src files: 2-space indent WITH semicolons
        const extensions = [".ts", ".tsx", ".js", ".jsx"] as const;
        for (let i = 1; i <= 20; i++) {
            const ext = extensions[(i - 1) % extensions.length];
            const name = `a-${String(i).padStart(2, "0")}${ext}`;
            await realFs.writeFile(
                path.join(repoDir, "src", name),
                `export function f${i}() {\n  const v = ${i};\n  return v;\n}\n`,
            );
        }

        // Remaining 45 sorted src files: 4-space indent WITHOUT semicolons (would dominate if > 20 were read)
        for (let i = 1; i <= 45; i++) {
            const name = `z-${String(i).padStart(2, "0")}.ts`;
            await realFs.writeFile(
                path.join(repoDir, "src", name),
                `export function g${i}() {\n    const x = ${i}\n    const y = x + 1\n    return y\n}\n`,
            );
        }

        // Non-whitelisted files inside and outside src/
        await realFs.writeFile(path.join(repoDir, "src", "ignore.css"), ".a {\n    color: red\n}\n");
        await realFs.writeFile(path.join(repoDir, "src", "data.json"), '{\n    "a": 1\n}\n');
        await realFs.writeFile(path.join(repoDir, "scripts", "build.ts"), "function b() {\n    return 1\n}\n");
        await realFs.writeFile(path.join(repoDir, "root.ts"), "function r() {\n    return 1\n}\n");
        await realFs.writeFile(path.join(repoDir, ".env"), "SECRET_KEY=do_not_read\n");
        await realFs.writeFile(path.join(repoDir, "README.md"), "# Hello\n");

        fsTracker.reads = [];
        const result = await runScan(repoDir);
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.chips).toEqual(["2-space"]);
        }

        const repoReads = fsTracker.reads
            .filter((p) => p.startsWith(repoDir))
            .map((p) => path.relative(repoDir, p).replaceAll("\\", "/"));

        const srcReads = repoReads.filter((rel) => rel.startsWith("src/"));
        expect(srcReads.length).toBeLessThanOrEqual(20);
        for (const rel of srcReads) {
            expect(rel).toMatch(/^src\/a-\d{2}\.(ts|tsx|js|jsx)$/);
        }
        expect(repoReads).not.toContain(".env");
        expect(repoReads).not.toContain("README.md");
        expect(repoReads).not.toContain("root.ts");
        expect(repoReads).not.toContain("scripts/build.ts");
        expect(repoReads).not.toContain("src/ignore.css");
        expect(repoReads).not.toContain("src/data.json");
    });

    it("is strictly read-only and never modifies or creates files in the repository", async () => {
        const repoDir = await makeTempDir("arbiter-readonly-");
        execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
        await realFs.writeFile(path.join(repoDir, "package.json"), JSON.stringify({ dependencies: { vue: "3.5.0" } }));
        execFileSync("git", ["add", "-A"], { cwd: repoDir });
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], { cwd: repoDir });

        fsTracker.writes = [];
        const result = await runScan(repoDir);
        expect(result.ok).toBe(true);
        expect(fsTracker.writes.filter((p) => p.startsWith(repoDir))).toEqual([]);

        const status = execFileSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf8" });
        expect(status).toBe("");
    });

    it("times out after 5 s with 'Scan timed out.' when reading hangs", { timeout: 10_000 }, async () => {
        const repoDir = await makeTempDir("arbiter-timeout-");
        await realFs.mkdir(path.join(repoDir, ".git"), { recursive: true });
        const fifoPath = path.join(repoDir, "package.json");
        execFileSync("mkfifo", [fifoPath]);
        fsTracker.hangDir = repoDir;

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let settled = false;
        const pending = runScan(repoDir).then((r) => {
            settled = true;
            return r;
        });

        try {
            // Allow initial stat(.git) I/O to complete before advancing the 5 s timer
            for (let i = 0; i < 10; i++) {
                await new Promise((r) => setImmediate(r));
            }
            await vi.advanceTimersByTimeAsync(1_000);
            expect(settled).toBe(false);

            await vi.advanceTimersByTimeAsync(4_100);
            for (let i = 0; i < 10; i++) {
                await new Promise((r) => setImmediate(r));
            }
            if (!settled) {
                // Fallback if implementation used native AbortSignal.timeout(5000)
                vi.useRealTimers();
            }
            const result = await pending;
            expect(result).toEqual({
                ok: false,
                path: repoDir,
                message: "Scan timed out.",
            });
        } finally {
            vi.useRealTimers();
            const fh = await realFs.open(fifoPath, "r+").catch(() => null);
            await fh?.close().catch(() => undefined);
        }
    });
});

import { execFile } from "node:child_process";
import { appendFile, lstat, mkdir, readdir, readFile, readlink, realpath, rm, symlink, unlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function git(cwd: string, args: string[]): Promise<string> {
    const { stdout } = await run("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout.trim();
}

export async function isRepo(dir: string): Promise<boolean> {
    try {
        return (await git(dir, ["rev-parse", "--is-inside-work-tree"])) === "true";
    } catch {
        return false;
    }
}

export async function currentBranch(repo: string): Promise<string> {
    return git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

export async function isClean(dir: string): Promise<boolean> {
    return (await git(dir, ["status", "--porcelain"])) === "";
}

/** Where Arbiter keeps a project's worktrees: beside the repo's .git, never inside the working tree. */
export function worktreeRoot(repo: string): string {
    return path.join(repo, ".git", "arbiter-worktrees");
}

/**
 * Creates `branch` from `base` in its own worktree. If the branch already exists
 * (a resumed run), the worktree is re-attached to it instead.
 */
export async function addWorktree(repo: string, name: string, branch: string, base: string): Promise<string> {
    const dir = path.join(worktreeRoot(repo), name);
    await mkdir(worktreeRoot(repo), { recursive: true });
    const existing = await listWorktrees(repo);
    const resolvedDir = await realpath(dir).catch(() => dir);
    if (existing.includes(dir) || existing.includes(resolvedDir)) {
        await shareDependencies(repo, dir);
        return dir;
    }
    const branchExists = await git(repo, ["branch", "--list", branch]);
    await git(repo, branchExists ? ["worktree", "add", dir, branch] : ["worktree", "add", "-b", branch, dir, base]);
    await excludeLocal(repo);
    await shareDependencies(repo, dir);
    return dir;
}

/** A disposable committed view for planning, without shared dependency links. */
export async function addPlanningWorktree(repo: string, name: string, commit: string): Promise<string> {
    const dir = path.join(worktreeRoot(repo), name);
    await mkdir(worktreeRoot(repo), { recursive: true });
    const existing = await listWorktrees(repo);
    const resolved = await realpath(dir).catch(() => dir);
    if (existing.includes(dir) || existing.includes(resolved)) await removeWorktree(repo, dir);
    await git(repo, ["worktree", "add", "--detach", dir, commit]);
    return dir;
}

/** Reuse installed packages while keeping runner caches writable inside each worktree. */
export async function shareDependencies(repo: string, dir: string): Promise<void> {
    const source = path.join(repo, "node_modules");
    const target = path.join(dir, "node_modules");
    if (!(await exists(source))) return;

    const installed = await lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
    });
    if (installed) {
        // Older Arbiter worktrees pointed the entire directory at the base checkout.
        // Replace only that known layout and preserve independently installed packages.
        if (!installed.isSymbolicLink() || path.resolve(dir, await readlink(target)) !== source) return;
        await unlink(target);
    }

    await mkdir(target);
    const entries = await readdir(source);
    await Promise.all(entries.filter((entry) => entry === ".bin" || !entry.startsWith("."))
        .map((entry) => symlink(path.join(source, entry), path.join(target, entry))));
    await excludeLocal(repo);
}

/**
 * Files no agent commit should ever pick up (commits use `git add -A`): the
 * node_modules link, and the scratch files the Claude Code runner writes into
 * its working directory. In .git/info/exclude, shared by every worktree.
 */
export const LOCAL_EXCLUDES = ["/node_modules", "/tanstack-claude-*", "/.tanstack-mcp-bridge-*", "/.tanstack-projected-*", "/.tanstack-output-schema-*"];

export async function excludeLocal(repo: string): Promise<void> {
    const exclude = path.join(repo, ".git", "info", "exclude");
    const current = await readFile(exclude, "utf8").catch(() => "");
    const have = new Set(current.split("\n"));
    const missing = LOCAL_EXCLUDES.filter((line) => !have.has(line));
    if (missing.length === 0) return;
    await mkdir(path.dirname(exclude), { recursive: true });
    await appendFile(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
}

async function exists(p: string): Promise<boolean> {
    try {
        await lstat(p);
        return true;
    } catch {
        return false;
    }
}

export async function removeWorktree(repo: string, dir: string): Promise<void> {
    try {
        await git(repo, ["worktree", "remove", "--force", dir]);
    } catch {
        await rm(dir, { recursive: true, force: true });
        await git(repo, ["worktree", "prune"]);
    }
}

export async function listWorktrees(repo: string): Promise<string[]> {
    const out = await git(repo, ["worktree", "list", "--porcelain"]);
    return out
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length));
}

/** Commits everything in a worktree. Returns false when there was nothing to commit. */
export async function commitAll(dir: string, message: string): Promise<boolean> {
    await git(dir, ["add", "-A"]);
    if (await isClean(dir)) return false;
    await git(dir, ["-c", "user.name=Arbiter", "-c", "user.email=arbiter@localhost", "commit", "-q", "-m", message]);
    return true;
}

/** Merges `branch` into whatever `dir` has checked out. Throws (and aborts) on conflict. */
export async function mergeInto(dir: string, branch: string, message: string): Promise<void> {
    try {
        await git(dir, ["-c", "user.name=Arbiter", "-c", "user.email=arbiter@localhost", "merge", "--no-ff", "-q", "-m", message, branch]);
    } catch (err) {
        await git(dir, ["merge", "--abort"]).catch(() => undefined);
        throw err;
    }
}

export interface ChangedFile {
    path: string;
    /** git's letter: A added, M modified, D deleted, T type change. */
    status: string;
    additions: number;
    deletions: number;
}

/** Everything a branch changes against `base`: per-file counts and the full patch. */
export async function featureDiff(dir: string, base: string): Promise<{ files: ChangedFile[]; patch: string }> {
    const range = `${base}...HEAD`;
    const [names, counts, patch] = await Promise.all([
        git(dir, ["diff", "--name-status", "--no-renames", range]),
        git(dir, ["diff", "--numstat", "--no-renames", range]),
        git(dir, ["diff", "--no-renames", "--no-color", range]),
    ]);
    const numbers = new Map(
        counts.split("\n").filter(Boolean).map((line) => {
            const [add = "0", del = "0", file = ""] = line.split("\t");
            // Binary files show "-".
            return [file, { additions: Number(add) || 0, deletions: Number(del) || 0 }] as const;
        }),
    );
    const files = names.split("\n").filter(Boolean).map((line) => {
        const [status = "M", file = ""] = line.split("\t");
        return { path: file, status: status.slice(0, 1), ...(numbers.get(file) ?? { additions: 0, deletions: 0 }) };
    });
    return { files, patch };
}

export async function diffStat(dir: string, base: string): Promise<string> {
    return git(dir, ["diff", "--stat", `${base}...HEAD`]);
}

/** Every path with uncommitted changes in `dir` (modified, added, deleted, untracked), relative to it. */
export async function changedPaths(dir: string): Promise<string[]> {
    const { stdout } = await run("git", ["status", "--porcelain=v1", "-z", "-uall"], { cwd: dir, maxBuffer: 64 * 1024 * 1024 });
    const parts = stdout.split("\0");
    const paths: string[] = [];
    for (let i = 0; i < parts.length; i++) {
        const entry = parts[i] ?? "";
        if (entry.length < 4) continue;
        paths.push(entry.slice(3));
        // A rename or copy is followed by its source path.
        if (entry[0] === "R" || entry[0] === "C") paths.push(parts[++i] ?? "");
    }
    return [...new Set(paths.filter(Boolean))];
}

/** Puts `paths` back to how HEAD has them: tracked files restored, new files removed. */
export async function revertPaths(dir: string, paths: string[]): Promise<void> {
    for (const p of paths) {
        const tracked = await git(dir, ["ls-tree", "--name-only", "HEAD", "--", p]).catch(() => "");
        if (tracked) await git(dir, ["checkout", "HEAD", "--", p]);
        else {
            await git(dir, ["rm", "-q", "--cached", "--ignore-unmatch", "--", p]).catch(() => undefined);
            await rm(path.join(dir, p), { force: true });
        }
    }
}

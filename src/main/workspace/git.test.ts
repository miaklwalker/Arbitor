import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addWorktree, commitAll, featureDiff, git } from "./git.ts";

async function repo(): Promise<string> {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-git-")));
    await git(dir, ["init", "-q", "-b", "main"]);
    await writeFile(path.join(dir, "a.txt"), "a\n");
    await writeFile(path.join(dir, ".gitignore"), "node_modules/\n");
    await git(dir, ["add", "-A"]);
    await git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    return dir;
}

describe("addWorktree dependency sharing", () => {
    it("links installed packages into a local dependency directory without committing it", async () => {
        const dir = await repo();
        await mkdir(path.join(dir, "node_modules", "pkg"), { recursive: true });
        const wt = await addWorktree(dir, "t1", "arbiter/x/t1", "main");
        expect(await realpath(path.join(wt, "node_modules", "pkg"))).toBe(path.join(dir, "node_modules", "pkg"));
        await writeFile(path.join(wt, "b.txt"), "b\n");
        await commitAll(wt, "change");
        const files = await git(wt, ["show", "--name-only", "--format=", "HEAD"]);
        expect(files.split("\n")).toEqual(["b.txt"]);
        expect(await readFile(path.join(dir, ".git", "info", "exclude"), "utf8")).toContain("/node_modules\n");
    });

    it("never commits the Claude Code runner's scratch files", async () => {
        const dir = await repo();
        const wt = await addWorktree(dir, "t1", "arbiter/x/t1", "main");
        await writeFile(path.join(wt, "tanstack-claude-run-abc.mjs"), "x");
        await writeFile(path.join(wt, "tanstack-claude-argv-abc.json"), "{}");
        await writeFile(path.join(wt, ".tanstack-mcp-bridge-abc.json"), "{}");
        await writeFile(path.join(wt, "b.txt"), "b\n");
        await commitAll(wt, "change");
        const files = await git(wt, ["show", "--name-only", "--format=", "HEAD"]);
        expect(files.split("\n")).toEqual(["b.txt"]);
    });

    it("does nothing when the project has no node_modules", async () => {
        const dir = await repo();
        const wt = await addWorktree(dir, "t1", "arbiter/x/t1", "main");
        await expect(realpath(path.join(wt, "node_modules"))).rejects.toThrow();
    });
});

describe("featureDiff", () => {
    it("lists changed files with counts and the patch against the base", async () => {
        const dir = await repo();
        const wt = await addWorktree(dir, "f", "arbiter/f", "main");
        await writeFile(path.join(wt, "a.txt"), "a\nb\n");
        await writeFile(path.join(wt, "new.txt"), "n\n");
        await commitAll(wt, "change");
        const diff = await featureDiff(wt, "main");
        expect(diff.files).toEqual([
            { path: "a.txt", status: "M", additions: 1, deletions: 0 },
            { path: "new.txt", status: "A", additions: 1, deletions: 0 },
        ]);
        expect(diff.patch).toContain("+b");
    });
});

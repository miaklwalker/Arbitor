import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { addPlanningWorktree, commitAll, git, removeWorktree, shareDependencies } from "./git.ts";

it("plans from the pinned commit and keeps linked packages separate from writable caches", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arbiter-worktree-deps-"));
    const repo = path.join(root, "repo");
    try {
        await git(root, ["init", "-b", "main", repo]);
        await writeFile(path.join(repo, "feature.txt"), "Initial implementation");
        await git(repo, ["add", "feature.txt"]);
        await commitAll(repo, "Initial");
        const base = await git(repo, ["rev-parse", "HEAD"]);
        await writeFile(path.join(repo, "feature.txt"), "Later edit that agents must not see");
        const planner = await addPlanningWorktree(repo, "plan", base);
        expect(await readFile(path.join(planner, "feature.txt"), "utf8")).toBe("Initial implementation");
        expect(await git(planner, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("HEAD");

        const source = path.join(repo, "node_modules");
        const target = path.join(planner, "node_modules");
        await mkdir(path.join(source, "example-package"), { recursive: true });
        await mkdir(path.join(source, ".vite-temp"));
        await writeFile(path.join(source, "example-package", "index.js"), "export default 1;");
        await symlink(source, target, "dir");

        await shareDependencies(repo, planner);
        expect((await lstat(target)).isDirectory()).toBe(true);
        expect(await readlink(path.join(target, "example-package"))).toBe(path.join(source, "example-package"));
        await mkdir(path.join(target, ".vite-temp"));
        await writeFile(path.join(target, ".vite-temp", "generated.js"), "worktree cache only");
        await expect(lstat(path.join(source, ".vite-temp", "generated.js"))).rejects.toMatchObject({ code: "ENOENT" });
        expect(await git(planner, ["status", "--porcelain"])).toBe("");
        await removeWorktree(repo, planner);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

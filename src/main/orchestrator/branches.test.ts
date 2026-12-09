import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { git } from "../workspace/git.ts";
import { featureBranch, taskBranches } from "./branches.ts";

it("creates every task branch and the feature branch side by side in real git", async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-branches-")));
    await git(dir, ["init", "-q", "-b", "main"]);
    await writeFile(path.join(dir, "a.txt"), "a\n");
    await git(dir, ["add", "-A"]);
    await git(dir, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    for (const tid of ["t1", "t2"]) {
        for (const branch of Object.values(taskBranches("f1", tid))) await git(dir, ["branch", branch, "main"]);
    }
    // The old name, `arbiter/f1`, fails here: git can't hold it next to `arbiter/f1/t1`.
    await expect(git(dir, ["branch", "arbiter/f1", "main"])).rejects.toThrow();
    await git(dir, ["branch", featureBranch("f1"), "main"]);
    expect(await git(dir, ["branch", "--list", featureBranch("f1")])).toContain(featureBranch("f1"));
    // A send-back round's branches sit beside the first round's.
    for (const branch of Object.values(taskBranches("f1", "r2-t1"))) await git(dir, ["branch", branch, "main"]);
    await git(dir, ["branch", featureBranch("f1", 2), "main"]);
});

it("never names the feature branch like a task", () => {
    expect(Object.values(taskBranches("f1", "t1"))).not.toContain(featureBranch("f1"));
    expect(featureBranch("f1", 2)).toBe("arbiter/f1/feature-r2");
});

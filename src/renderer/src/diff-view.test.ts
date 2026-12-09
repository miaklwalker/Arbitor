import { expect, it } from "vitest";
import { splitPatch } from "./diff-view.ts";

it("splits a unified diff by file", () => {
    const patch = ["diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-x", "+y", "diff --git a/new.md b/new.md", "new file mode 100644", "@@ -0,0 +1 @@", "+hi"].join("\n");
    const out = splitPatch(patch);
    expect([...out.keys()]).toEqual(["src/a.ts", "new.md"]);
    expect(out.get("src/a.ts")).toContain("+y");
    expect(out.get("new.md")).toContain("+hi");
});

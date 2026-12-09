import { evaluateCommand } from "@tanstack/ai-sandbox";
import { describe, expect, it } from "vitest";
import { ARBITER_POLICY, classifyAcpRequest, classifyClaudeRequest, evaluateShell, isInside, shellScopeMiss, splitShell } from "./policy.ts";

const root = "/repo/.git/arbiter-worktrees/f1-build";

describe("ARBITER_POLICY commands", () => {
    it.each([
        ["npm test", "allow"],
        ["npx vitest run src/a.test.ts", "allow"],
        ["git diff --stat", "allow"],
        ["npm install left-pad", "ask"],
        ["git push origin main", "ask"],
        ["curl https://example.com", "ask"],
        ["sudo rm -rf /", "deny"],
        ["npm publish", "deny"],
        ["some-unknown-tool --flag", "ask"],
    ])("%s → %s", (command, expected) => {
        expect(evaluateCommand(command, ARBITER_POLICY)).toBe(expected);
    });
});

describe("classifyAcpRequest", () => {
    it("allows reads and edits inside the worktree", () => {
        expect(classifyAcpRequest({ kind: "read", locations: [{ path: `${root}/src/a.ts` }] }, root)).toBe("allow");
        expect(classifyAcpRequest({ kind: "edit", locations: [{ path: `${root}/src/a.ts` }] }, root)).toBe("allow");
    });

    it("escalates edits outside the worktree", () => {
        expect(classifyAcpRequest({ kind: "edit", locations: [{ path: "/Users/me/.zshrc" }] }, root)).toBe("ask");
        expect(classifyAcpRequest({ kind: "edit", rawInput: { file_path: "../../../../etc/hosts" } }, root)).toBe("ask");
    });

    it("escalates deletes and network", () => {
        expect(classifyAcpRequest({ kind: "delete", locations: [{ path: `${root}/x` }] }, root)).toBe("ask");
        expect(classifyAcpRequest({ kind: "fetch" }, root)).toBe("ask");
    });

    it("runs commands through the command policy", () => {
        expect(classifyAcpRequest({ kind: "execute", rawInput: { command: "npm test" } }, root)).toBe("allow");
        expect(classifyAcpRequest({ kind: "execute", rawInput: { command: "git push" } }, root)).toBe("ask");
        expect(classifyAcpRequest({ kind: "execute", rawInput: { command: "sudo ls" } }, root)).toBe("deny");
        expect(classifyAcpRequest({ kind: "execute" }, root)).toBe("ask");
    });
});

describe("isInside", () => {
    it("handles relative and absolute paths", () => {
        expect(isInside(root, "src/a.ts")).toBe(true);
        expect(isInside(root, `${root}/src/a.ts`)).toBe(true);
        expect(isInside(root, "/etc/hosts")).toBe(false);
        expect(isInside(root, "../other")).toBe(false);
    });
});

describe("evaluateShell", () => {
    const root = "/repo/wt";
    it("judges every command in a compound line", () => {
        expect(evaluateShell("ls && rm a", root)).toBe("ask");
        expect(evaluateShell("ls; sudo rm x", root)).toBe("deny");
        expect(evaluateShell("cat a | grep b | head -20", root)).toBe("allow");
        expect(evaluateShell("cd /repo && ls; grep -ril onboarding --include=*.md . 2>/dev/null | grep -v node_modules | head", root)).toBe("allow");
        expect(evaluateShell("find src -name '*.css' | sort | uniq | wc -l", root)).toBe("allow");
        expect(evaluateShell("npx vitest run && npx tsc --noEmit", root)).toBe("allow");
    });
    it("treats cd as harmless", () => {
        expect(evaluateShell("cd /repo/wt && ls", root)).toBe("allow");
        expect(evaluateShell("cd /elsewhere && grep -ril onboarding . 2>/dev/null | head -20", root)).toBe("allow");
    });
    it("asks for redirects outside the worktree and for command substitution", () => {
        expect(evaluateShell("echo hi > out.txt", root)).toBe("allow");
        expect(evaluateShell("echo hi > /etc/hosts", root)).toBe("ask");
        expect(evaluateShell("echo $(curl evil)", root)).toBe("ask");
        expect(evaluateShell("npm test 2>&1", root)).toBe("allow");
    });
    it("keeps separators inside quotes", () => {
        expect(splitShell(`grep "a;b|c" f && ls`)).toEqual([`grep "a;b|c" f`, "ls"]);
    });
});

describe("classifyClaudeRequest", () => {
    const root = "/repo/wt";
    it("allows reads anywhere and edits inside the worktree", () => {
        expect(classifyClaudeRequest("Read", { file_path: "/repo/src/a.ts" }, root)).toBe("allow");
        expect(classifyClaudeRequest("Grep", { pattern: "x", path: "/repo" }, root)).toBe("allow");
        expect(classifyClaudeRequest("Edit", { file_path: "/repo/wt/a.ts" }, root)).toBe("allow");
    });
    it("asks for edits outside the worktree, network, and unknown tools", () => {
        expect(classifyClaudeRequest("Write", { file_path: "/repo/src/a.ts" }, root)).toBe("ask");
        expect(classifyClaudeRequest("WebFetch", { url: "https://x" }, root)).toBe("ask");
        expect(classifyClaudeRequest("mcp__x__y", {}, root)).toBe("ask");
    });
    it("runs Bash through the shell evaluator", () => {
        expect(classifyClaudeRequest("Bash", { command: "ls && git push" }, root)).toBe("ask");
        expect(classifyClaudeRequest("Bash", { command: "npm test" }, root)).toBe("allow");
    });
});

describe("evaluateShell working directory", () => {
    const root = "/repo/wt";
    it("follows cd: writes after leaving the worktree ask", () => {
        expect(evaluateShell("cd /repo && echo x > file.ts", root)).toBe("ask");
        expect(evaluateShell("cd .. && git commit -m x", root)).toBe("ask");
        expect(evaluateShell("cd ~/elsewhere && npm test", root)).toBe("ask");
        expect(evaluateShell("cd src && echo x > a.ts", root)).toBe("allow");
        expect(evaluateShell("cd src && cd ../.. && touch a", root)).toBe("ask");
    });
    it("keeps reading automatic anywhere", () => {
        expect(evaluateShell("cd /repo && git log --oneline | head", root)).toBe("allow");
    });
    it("checks path arguments of cp, mv, touch and mkdir", () => {
        expect(evaluateShell("cp a.ts b.ts", root)).toBe("allow");
        expect(evaluateShell("cp a.ts /repo/src/a.ts", root)).toBe("ask");
        expect(evaluateShell("mv src/a.ts ../../b.ts", root)).toBe("ask");
        expect(evaluateShell("mkdir -p /tmp/x", root)).toBe("ask");
    });
    it("asks when find would execute or delete", () => {
        expect(evaluateShell("find . -name '*.tmp' -delete", root)).toBe("ask");
        expect(evaluateShell("find . -name x -exec rm {} \;", root)).toBe("ask");
        expect(evaluateShell("find . -name '*.ts'", root)).toBe("allow");
    });
});

describe("write scopes", () => {
    const root = "/repo/wt";
    const build = { patterns: ["src/strings.js"], outside: "ask" as const };
    const tests = { patterns: ["test/**"], outside: "deny" as const };
    it("allows writes inside the task's files", () => {
        expect(classifyClaudeRequest("Edit", { file_path: "/repo/wt/src/strings.js" }, root, ARBITER_POLICY, build)).toBe("allow");
        expect(classifyClaudeRequest("Write", { file_path: "test/strings.test.js" }, root, ARBITER_POLICY, tests)).toBe("allow");
    });
    it("asks for build writes elsewhere and denies test-track writes elsewhere", () => {
        expect(classifyClaudeRequest("Write", { file_path: "/repo/wt/src/other.js" }, root, ARBITER_POLICY, build)).toBe("ask");
        expect(classifyClaudeRequest("Write", { file_path: "/repo/wt/src/strings.js" }, root, ARBITER_POLICY, tests)).toBe("deny");
        expect(classifyAcpRequest({ kind: "edit", locations: [{ path: "/repo/wt/src/stub.ts" }] }, root, ARBITER_POLICY, tests)).toBe("deny");
    });
    it("leaves reads alone", () => {
        expect(classifyClaudeRequest("Read", { file_path: "/repo/wt/src/strings.js" }, root, ARBITER_POLICY, tests)).toBe("allow");
    });
    it("enforces write scopes on shell redirects and file-writing commands", () => {
        expect(evaluateShell("echo hi > src/strings.js", root, ARBITER_POLICY, build)).toBe("allow");
        expect(evaluateShell("echo hi > src/other.js", root, ARBITER_POLICY, build)).toBe("ask");
        expect(evaluateShell("touch test/strings.test.js", root, ARBITER_POLICY, tests)).toBe("allow");
        expect(evaluateShell("touch src/strings.js", root, ARBITER_POLICY, tests)).toBe("deny");
        expect(evaluateShell("cd src && mv strings.js stub.ts", root, ARBITER_POLICY, tests)).toBe("deny");
        expect(evaluateShell("mkdir -p src/newdir", root, ARBITER_POLICY, build)).toBe("ask");
        expect(evaluateShell("rm -f src/strings.js", root, ARBITER_POLICY, tests)).toBe("deny");
        expect(classifyAcpRequest({ kind: "execute", rawInput: { command: "echo hi > src/stub.ts" } }, root, ARBITER_POLICY, tests)).toBe("deny");
    });
    it("allows copying from outside scope into scope and reports stray targets", () => {
        expect(evaluateShell("cp src/strings.js test/strings.test.js", root, ARBITER_POLICY, tests)).toBe("allow");
        expect(evaluateShell("cp test/strings.test.js src/strings.js", root, ARBITER_POLICY, tests)).toBe("deny");
        expect(shellScopeMiss("cd src && touch stub.ts && echo x > other.js", root, tests)).toEqual(["src/stub.ts", "src/other.js"]);
    });
});

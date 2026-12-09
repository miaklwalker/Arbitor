import { evaluateCommand } from "@tanstack/ai-sandbox";
import { describe, expect, it } from "vitest";
import { ARBITER_POLICY, classifyAcpRequest, classifyClaudeRequest, evaluateShell, isInside, splitShell } from "./policy.ts";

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

import { evaluateCommand } from "@tanstack/ai-sandbox";
import { describe, expect, it } from "vitest";
import { ARBITER_POLICY, classifyAcpRequest, isInside } from "./policy.ts";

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

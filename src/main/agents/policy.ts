import path from "node:path";
import { defineSandboxPolicy, evaluateCommand, type PolicyDecision, type SandboxPolicy } from "@tanstack/ai-sandbox";

/**
 * Policy + escalate (PLAN §5). Work inside the task's own worktree is allowed;
 * anything that reaches outside it, touches the network, publishes, or deletes
 * becomes a pop-up. `ask` decisions are what the permission broker shows you.
 */
export const ARBITER_POLICY: SandboxPolicy = defineSandboxPolicy({
    commands: {
        allow: [
            "ls*", "pwd", "cat *", "head *", "tail *", "wc *", "grep *", "rg *", "find *", "echo *", "sed -n*", "diff *", "tree*",
            "which *", "mkdir *", "touch *", "cp *", "mv *",
            "git status*", "git diff*", "git log*", "git show*", "git add*", "git commit*", "git branch*", "git rev-parse*", "git ls-files*",
            "npm test*", "npm run *", "npm ci*", "npx vitest*", "npx tsc*", "npx biome*", "npx eslint*", "npx prettier*", "npx playwright test*",
            "pnpm test*", "pnpm run *", "pnpm install --frozen-lockfile*", "pnpm exec *", "yarn test*", "yarn run *", "bun test*", "bun run *",
            "node *", "tsc*", "vitest*", "pytest*", "python -m pytest*", "cargo test*", "cargo build*", "cargo check*", "go test*", "go build*", "go vet*",
        ],
        ask: [
            "npm install*", "npm i *", "npm add*", "pnpm add*", "pnpm install*", "yarn add*", "bun add*", "pip install*", "cargo add*", "go get*",
            "curl *", "wget *", "git push*", "git pull*", "git fetch*", "git reset*", "git checkout *", "git switch *", "git rebase*", "git merge*",
            "rm *", "docker *", "ssh *", "scp *", "open *", "kill *", "pkill *",
        ],
        deny: ["sudo *", "rm -rf /*", "rm -rf ~*", "git push --force*", "git push -f*", "npm publish*", "pnpm publish*", "yarn publish*"],
    },
    capabilities: { fileWrite: "allow", network: "ask" },
    default: "ask",
});

/** The parts of an ACP permission request the policy needs. */
export interface AcpToolCallLike {
    title?: string | null;
    kind?: string | null;
    rawInput?: unknown;
    locations?: Array<{ path?: string }> | null;
}

const READ_KINDS = new Set(["read", "search", "think"]);
const WRITE_KINDS = new Set(["edit", "move", "delete"]);

/**
 * Decides an ACP (`agy acp`) permission request. ACP requests carry paths, so
 * unlike Claude Code's prompt tool we can also escalate anything outside `root`.
 */
export function classifyAcpRequest(toolCall: AcpToolCallLike, root: string, policy: SandboxPolicy = ARBITER_POLICY): PolicyDecision {
    const paths = collectPaths(toolCall);
    if (paths.some((p) => !isInside(root, p))) return toolCall.kind && READ_KINDS.has(toolCall.kind) ? "allow" : "ask";

    const kind = toolCall.kind ?? "other";
    if (READ_KINDS.has(kind)) return "allow";
    if (WRITE_KINDS.has(kind)) return kind === "delete" ? "ask" : (policy.capabilities?.fileWrite ?? policy.default ?? "ask");
    if (kind === "fetch") return policy.capabilities?.network ?? policy.default ?? "ask";
    if (kind === "execute") {
        const command = commandOf(toolCall);
        return command ? evaluateCommand(command, policy) : "ask";
    }
    return policy.default ?? "ask";
}

export function commandOf(toolCall: AcpToolCallLike): string | undefined {
    const input = toolCall.rawInput;
    if (input && typeof input === "object") {
        for (const key of ["command", "cmd", "CommandLine", "commandLine"]) {
            const value = (input as Record<string, unknown>)[key];
            if (typeof value === "string") return value;
            if (Array.isArray(value)) return value.join(" ");
        }
    }
    return undefined;
}

function collectPaths(toolCall: AcpToolCallLike): string[] {
    const out = (toolCall.locations ?? []).map((l) => l.path).filter((p): p is string => typeof p === "string");
    const input = toolCall.rawInput;
    if (input && typeof input === "object") {
        for (const key of ["path", "file_path", "filePath", "TargetFile", "AbsolutePath", "target_file"]) {
            const value = (input as Record<string, unknown>)[key];
            if (typeof value === "string") out.push(value);
        }
    }
    return out;
}

export function isInside(root: string, candidate: string): boolean {
    const resolved = path.resolve(root, candidate);
    const rel = path.relative(path.resolve(root), resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

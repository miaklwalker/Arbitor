import path from "node:path";
import { matches } from "../workspace/reservations.ts";
import { defineSandboxPolicy, evaluateCommand, type PolicyDecision, type SandboxPolicy } from "@tanstack/ai-sandbox";

/**
 * Policy + escalate (PLAN §5). Work inside the task's own worktree is allowed;
 * anything that reaches outside it, touches the network, publishes, or deletes
 * becomes a pop-up. `ask` decisions are what the permission broker shows you.
 */
export const ARBITER_POLICY: SandboxPolicy = defineSandboxPolicy({
    commands: {
        allow: [
            "ls*", "pwd", "cat *", "head*", "tail*", "wc*", "sort*", "uniq*", "cut *", "tr *", "grep *", "rg *", "find *", "echo *", "sed -n*", "diff *", "tree*",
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
 * Decides an ACP (`agy acp`, `muse acp`) permission request. ACP requests carry paths, so
 * unlike Claude Code's prompt tool we can also escalate anything outside `root`.
 */
export function classifyAcpRequest(toolCall: AcpToolCallLike, root: string, policy: SandboxPolicy = ARBITER_POLICY, scope?: WriteScope): PolicyDecision {
    const paths = collectPaths(toolCall);
    if (paths.some((p) => !isInside(root, p))) return toolCall.kind && READ_KINDS.has(toolCall.kind) ? "allow" : "ask";

    const kind = toolCall.kind ?? "other";
    if (READ_KINDS.has(kind)) return "allow";
    if (WRITE_KINDS.has(kind)) {
        if (scope && outsideScope(paths, root, scope).length) return scope.outside;
        return kind === "delete" ? "ask" : (policy.capabilities?.fileWrite ?? policy.default ?? "ask");
    }
    if (kind === "fetch") return policy.capabilities?.network ?? policy.default ?? "ask";
    if (kind === "execute") {
        const command = commandOf(toolCall);
        return command ? evaluateShell(command, root, policy, scope) : "ask";
    }
    return policy.default ?? "ask";
}

/** Claude Code's built-in tools, by what they do. Anything else (MCP tools…) falls to the policy default. */
const CLAUDE_KINDS: Record<string, string> = {
    Read: "read", Glob: "search", Grep: "search", LS: "search", NotebookRead: "read",
    TodoWrite: "think", Task: "think", Agent: "think", ExitPlanMode: "think", BashOutput: "think", KillShell: "think",
    Write: "edit", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit",
    WebFetch: "fetch", WebSearch: "fetch",
    Bash: "execute",
};

/**
 * Decides a Claude Code permission request (its `--permission-prompt-tool`).
 * The request carries the tool's input, so paths and commands get the same
 * checks as an ACP request.
 */
export function classifyClaudeRequest(toolName: string, input: unknown, root: string, policy: SandboxPolicy = ARBITER_POLICY, scope?: WriteScope): PolicyDecision {
    return classifyAcpRequest({ title: toolName, kind: CLAUDE_KINDS[toolName] ?? "other", rawInput: input }, root, policy, scope);
}

/**
 * Which files a clean-room track may write (its task's reservation), and what
 * happens to a write elsewhere: the build track asks, the test track is denied.
 */
export interface WriteScope {
    patterns: string[];
    outside: "ask" | "deny";
}

/** The written paths (relative to `root`) that fall outside the scope. */
export function outsideScope(paths: string[], root: string, scope: WriteScope): string[] {
    return paths.map((p) => path.relative(path.resolve(root), path.resolve(root, p))).filter((rel) => !scope.patterns.some((pattern) => matches(pattern, rel)));
}

/** The paths a tool call touches, for messages. */
export function pathsOf(toolCall: AcpToolCallLike): string[] {
    return collectPaths(toolCall);
}

/**
 * Judges a whole shell line, not just its first word: every command joined by
 * `&&`, `||`, `;`, `|` or a newline must pass. `cd` alone is harmless; command
 * substitution can hide anything, and redirecting into a file outside `root`
 * is a write there, so both ask.
 */
export function evaluateShell(line: string, root: string, policy: SandboxPolicy = ARBITER_POLICY, scope?: WriteScope): PolicyDecision {
    if (/\$\(|`/.test(line)) return worst("ask", evaluateSegments(line, root, policy, scope).decision);
    return evaluateSegments(line, root, policy, scope).decision;
}

/** Targets a shell line writes inside `root` that fall outside `scope`, for messages. */
export function shellScopeMiss(line: string, root: string, scope: WriteScope): string[] {
    return evaluateSegments(line, root, ARBITER_POLICY, scope).missed;
}

/** Commands that only read: the only ones that pass without asking once a line has left the worktree. */
const READ_ONLY = /^(ls|pwd|cat|head|tail|wc|grep|rg|find|echo|sed -n|diff|tree|which|sort|uniq|cut|tr|git (status|diff|log|show|rev-parse|ls-files))(\s|$)/;
/** Commands whose path arguments are where they write. */
const PATH_WRITERS = /^(cp|mv|touch|mkdir|rm)\s/;

function evaluateSegments(
    line: string,
    root: string,
    policy: SandboxPolicy,
    scope?: WriteScope,
): { decision: PolicyDecision; missed: string[] } {
    const top = path.resolve(root);
    // Where the line is running, as `cd` moves it; null once it can't be known ($VAR, ~).
    let cwd: string | null = top;
    const inside = (target: string) => cwd !== null && !/[$~]/.test(target) && isInside(top, path.resolve(cwd, target));
    const missed: string[] = [];
    const checkScope = (target: string): PolicyDecision => {
        if (!scope || !inside(target) || cwd === null) return "allow";
        const miss = outsideScope([path.resolve(cwd, target)], top, scope);
        if (miss.length === 0) return "allow";
        for (const m of miss) if (!missed.includes(m)) missed.push(m);
        return scope.outside;
    };

    let result: PolicyDecision = "allow";
    for (const raw of splitShell(line)) {
        const segment = raw.replace(/^(\s*[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "").trim();
        if (!segment) continue;
        for (const target of redirectTargets(segment)) {
            if (target === "/dev/null" || target.startsWith("&")) continue;
            if (!inside(target)) result = worst(result, "ask");
            else result = worst(result, checkScope(target));
        }
        const bare = segment.replace(/\s*\d*>>?\s*(?:&\d+|"[^"]*"|'[^']*'|\S+)/g, "").trim();
        const cd = /^cd(?:\s+(.*))?$/.exec(bare);
        if (cd) {
            const target = unquote(cd[1]?.trim() ?? "");
            cwd = !target || /[$~]/.test(target) || cwd === null ? null : path.resolve(cwd, target);
            continue;
        }
        let decision = evaluateCommand(bare, policy);
        // Outside the worktree only reading is automatic: `cd ../main && git commit` asks.
        if (decision === "allow" && (cwd === null || !isInside(top, cwd)) && !READ_ONLY.test(bare)) decision = "ask";
        if (PATH_WRITERS.test(bare)) {
            const targets = writeArgsOf(bare);
            if (decision === "allow" && targets.some((a) => !inside(a))) decision = "ask";
            for (const target of targets) decision = worst(decision, checkScope(target));
        }
        if (decision === "allow" && /^find\s/.test(bare) && /\s-(exec|execdir|ok|okdir|delete|fprint\w*)(\s|$)/.test(bare)) decision = "ask";
        // No early return on deny: later segments' stray targets still go in `missed`.
        result = worst(result, decision);
    }
    return { decision: result, missed };
}

/** Path targets written/modified by `cp`, `mv`, `touch`, `mkdir`, or `rm`. */
function writeArgsOf(command: string): string[] {
    const args = argsOf(command);
    if (/^cp\s/.test(command) && !/\s-t(\s|$)/.test(command) && args.length >= 2) {
        const dest = args[args.length - 1];
        return dest ? [dest] : [];
    }
    return args;
}

/** The non-flag arguments after the command word. */
function argsOf(command: string): string[] {
    return (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).slice(1).filter((a) => !a.startsWith("-")).map(unquote);
}

function unquote(s: string): string {
    return s.replace(/^["']|["']$/g, "");
}

/** Splits on unquoted `&&`, `||`, `;`, `|`, `&` and newlines. */
export function splitShell(line: string): string[] {
    const out: string[] = [];
    let current = "";
    let quote: string | null = null;
    for (let i = 0; i < line.length; i++) {
        const c = line[i] as string;
        if (quote) {
            if (c === "\\" && quote === '"') {
                current += c + (line[++i] ?? "");
                continue;
            }
            if (c === quote) quote = null;
            current += c;
            continue;
        }
        if (c === "'" || c === '"') {
            quote = c;
            current += c;
        } else if (c === "\\") {
            current += c + (line[++i] ?? "");
        } else if (c === ";" || c === "\n" || c === "|" || (c === "&" && line[i - 1] !== ">" && line[i + 1] !== ">")) {
            if ((c === "|" || c === "&") && line[i + 1] === c) i++;
            out.push(current);
            current = "";
        } else {
            current += c;
        }
    }
    out.push(current);
    return out.map((s) => s.trim()).filter(Boolean);
}

function redirectTargets(segment: string): string[] {
    return [...segment.matchAll(/\d*>>?\s*("[^"]*"|'[^']*'|[^\s;&|]+)/g)].map((m) => (m[1] ?? "").replace(/^["']|["']$/g, ""));
}

const RANK: Record<PolicyDecision, number> = { allow: 0, ask: 1, deny: 2 };
function worst(a: PolicyDecision, b: PolicyDecision): PolicyDecision {
    return RANK[b] > RANK[a] ? b : a;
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
        for (const key of ["path", "file_path", "filePath", "notebook_path", "TargetFile", "AbsolutePath", "target_file"]) {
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

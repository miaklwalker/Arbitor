import type { EffortLevel } from "../../shared/effort.ts";
import { randomUUID } from "node:crypto";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { chat, type ModelMessage } from "@tanstack/ai";
import {
    type AcpHarnessContext,
    type AcpPermissionOutcome,
    type AcpPermissionRequest,
    type AcpSessionTransport,
    acpCompatibleText,
    spawnHandleToAcpTransport,
} from "@tanstack/ai-acp";
import { claudeCodeText } from "@tanstack/ai-claude-code";
import { codexText } from "@tanstack/ai-codex";
import { defineSandbox, withApprovalContinuation, withSandbox } from "@tanstack/ai-sandbox";
import { localProcessSandbox } from "@tanstack/ai-sandbox-local-process";
import type { z } from "zod";
import { type ModelInfo, modelByKey } from "#shared/models.ts";
import type { PermissionBroker } from "./broker.ts";
import { ARBITER_POLICY, classifyAcpRequest, classifyClaudeRequest, commandOf, outsideScope, pathsOf, shellScopeMiss, type WriteScope } from "./policy.ts";
import { nodeForRole } from "./nodes.ts";
import { strictOutputSchema } from "./strict-schema.ts";
import type { RunHub } from "./run-hub.ts";
import { changedPaths, revertPaths } from "../workspace/git.ts";
import { type SetupRequest, withSessionSetup } from "./session-model.ts";

/** Claude Code's and Antigravity's usage-limit messages. */
/**
 * True when a whole reply is just a usage-limit notice ("⚠ Individual quota
 * reached… Resets in 87h"): short, no tool calls. A real answer that merely
 * mentions quotas has tool calls or length.
 */
export function isLimitReply(reply: string, toolCalls: number): boolean {
    const r = reply.trim();
    return toolCalls === 0 && r.length > 0 && r.length < 500 && /quota (reached|exceeded)|usage limit|hit your limit|limit reached|out of (usage|credits)/i.test(r);
}

export const LIMIT = /usage limit|hit your limit|limit reached|quota|rate.?limit|resets? (at|in)|\b429\b|resource.?exhausted/i;

export class QuotaError extends Error {
    constructor(
        readonly modelKey: string,
        message: string,
    ) {
        super(message);
    }
}

export interface AgentCall<S extends z.ZodType | undefined = undefined> {
    featureId: string;
    /** What this agent is for, e.g. "design", "build:task-1", "verify". */
    role: string;
    /** The label shown on the canvas and in devtools, e.g. "Opus · test". */
    label: string;
    modelKey: string;
    effort?: EffortLevel;
    /** The agent's working directory: a worktree or a scratch folder. */
    cwd: string;
    system: string;
    prompt: string;
    schema?: S;
    /** Continue an earlier session of this agent (verify loops, restarts). */
    resumeSessionId?: string;
    /** Clean-room tracks may only write their task's files (see WriteScope). */
    writeScope?: WriteScope;
    /**
     * Takes and returns text only: no tools, no repository, no writes. Every
     * provider has a mode for it (Claude Code with tools disabled, Codex in a
     * read-only sandbox, Antigravity with every tool request refused, Muse with
     * writes, shell and network off), and the call runs in an empty scratch folder.
     */
    textOnly?: boolean;
    signal?: AbortSignal;
}

export interface AgentResult<T> {
    data: T;
    text: string;
    sessionId: string | undefined;
    threadId: string;
    usage: { inputTokens: number; outputTokens: number };
}

interface PendingApproval {
    approvalId: string;
    title: string;
}

const BEHAVIOR_TOOLS = ["Read", "Glob", "Grep", "LS", "NotebookRead", "Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "Task", "Agent", "WebFetch", "WebSearch"];

const SCRUB = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "META_API_KEY"];
const PASS = [
    "USER", "HOME", "PATH", "LANG", "TMPDIR", "SHELL", "XDG_CONFIG_HOME", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME",
    "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_CLI_DISABLE_AUTO_UPDATE", "MUSE_NO_AUTO_UPDATE",
];

/**
 * Runs one agent to completion in `cwd`, with every stream chunk published to the
 * run hub (for `useChat` and the devtools). Permission requests go to the broker:
 * an ACP agent waits for the answer; a Claude Code run that paused on an `ask`
 * resumes its session with the answer.
 */
export class AgentRuntime {
    constructor(
        private readonly hub: RunHub,
        private readonly broker: PermissionBroker,
        private readonly log: (msg: string) => void = console.log,
    ) {}

    async run<S extends z.ZodType | undefined = undefined>(
        call: AgentCall<S>,
    ): Promise<AgentResult<S extends z.ZodType ? z.infer<S> : undefined>> {
        const model = modelByKey(call.modelKey);
        const threadId = `${call.featureId}:${call.role}:${randomUUID().slice(0, 8)}`;
        let sessionId = call.resumeSessionId;
        let messages: Array<ModelMessage | Record<string, unknown>> = [{ role: "user", content: call.prompt }];
        let text = "";
        let data: unknown;
        const usage = { inputTokens: 0, outputTokens: 0 };
        const output = call.schema ? strictOutputSchema(call.schema) : undefined;

        // A Claude Code run that hits an `ask` ends with a pending approval; we ask
        // you, then resume the same session with the decision. ACP never loops here.
        for (let round = 0; round < 25; round++) {
            const runId = randomUUID();
            this.hub.start(runId, threadId, call.label, { featureId: call.featureId, nodeId: nodeForRole(call.role, model.key) });
            const pending: PendingApproval[] = [];
            let error: string | undefined;
            let toolCalls = 0;
            const roundStart = text.length;
            // Ends this round early: the caller's signal, or a Claude Code answer that already fits the schema.
            const stop = call.signal ? abortFrom(call.signal) : new AbortController();
            let message = "";
            try {
                const stream = chat({
                    adapter: this.adapterFor(model, call),
                    systemPrompts: [call.system],
                    messages: messages as ModelMessage[],
                    threadId,
                    runId,
                    stream: true,
                    ...(call.effort ? { reasoning: call.effort === "med" ? "medium" : call.effort } : {}),
                    ...(output ? { outputSchema: output.json } : {}),
                    ...(sessionId ? { modelOptions: { sessionId } } : {}),
                    abortController: stop,
                    middleware: [withSandbox(this.sandboxFor(call.cwd, model.provider !== "openai"))],
                } as unknown as Parameters<typeof chat>[0]) as unknown as AsyncIterable<Record<string, unknown>>;

                for await (const chunk of stream) {
                    this.hub.push(runId, chunk);
                    const type = chunk.type;
                    if (type === "TEXT_MESSAGE_START") message = "";
                    else if (type === "TEXT_MESSAGE_CONTENT" && typeof chunk.delta === "string") {
                        text += chunk.delta;
                        message += chunk.delta;
                    } else if (type === "TEXT_MESSAGE_END" && model.provider === "claude-code" && data === undefined && pending.length === 0) {
                        // Claude Code sometimes writes the answer as text instead of calling its
                        // StructuredOutput tool, then makes the model write it all again. An answer
                        // that already fits the schema is the answer: take it and end the run.
                        const answer = schemaAnswer(call.schema, output, message);
                        if (answer !== undefined) {
                            data = answer;
                            stop.abort();
                            break;
                        }
                    } else if (type === "TOOL_CALL_START") toolCalls++;
                    else if (type === "RUN_ERROR") {
                        error = errorMessage(chunk.error ?? chunk);
                        console.error(`[agent] ${call.label} RUN_ERROR`, JSON.stringify(chunk).slice(0, 2000));
                    }
                    else if (type === "RUN_FINISHED") addUsage(usage, chunk.usage);
                    else if (type === "CUSTOM") {
                        const name = String(chunk.name);
                        const value = chunk.value as Record<string, unknown> | undefined;
                        if (name.endsWith(".session-id")) sessionId = String(value?.sessionId ?? value ?? sessionId);
                        else if (name === "structured-output.complete") data = value?.object;
                        else if (name === "approval-requested" && value?.approvalId) {
                            pushUnique(pending, { approvalId: String(value.approvalId), title: String(value.title ?? "Approve action") });
                        }
                    } else if (type === "ACTIVITY_SNAPSHOT" && chunk.activityType === "sandbox.approval") {
                        const content = chunk.content as { approvalId?: string; title?: string; status?: string } | undefined;
                        if (content?.approvalId && content.status === "pending") {
                            pushUnique(pending, { approvalId: content.approvalId, title: content.title ?? "Approve action" });
                        }
                    }
                }
            } catch (err) {
                // Ending the run after taking a text answer is not a failure.
                if (!(stop.signal.aborted && data !== undefined && !call.signal?.aborted)) {
                    error = errorMessage(err);
                    console.error(`[agent] ${call.label} threw`, err);
                }
            } finally {
                this.hub.end(runId);
            }

            // Antigravity reports a spent quota as an ordinary reply and a clean finish.
            if (!error && isLimitReply(text.slice(roundStart), toolCalls)) error = text.slice(roundStart).trim();
            if (error) {
                if (LIMIT.test(error)) throw new QuotaError(model.key, `${model.label} hit its usage limit: ${error}`);
                throw new Error(`${call.label} failed: ${error}`);
            }
            if (pending.length === 0) {
                // A text-only call ran in a read-only sandbox, in a scratch folder that is no repository: nothing to check.
                // Codex and Muse write inside their own sandbox without asking.
                if ((model.provider === "openai" || model.provider === "muse") && call.writeScope && !call.textOnly) await this.enforceScopeAfter(call, model);
                if (call.schema && data === undefined) data = parseTrailingJson(text);
                const parsed = call.schema && output ? call.schema.parse(output.restore(data)) : undefined;
                return { data: parsed as never, text, sessionId, threadId, usage };
            }

            const decisions: Array<{ approvalId: string; title: string; allow: boolean }> = [];
            for (const p of pending) {
                const allow = call.role !== "behavior" && await this.broker.request({
                    featureId: call.featureId,
                    nodeId: nodeForRole(call.role, model.key),
                    agent: call.label,
                    key: p.approvalId,
                    title: p.title,
                });
                decisions.push({ ...p, allow });
            }
            const approvals = new Map(decisions.map((d) => [d.approvalId, d.allow]));
            const activity = decisions.map((d) => ({
                role: "activity",
                id: `sandbox.approval:${d.approvalId}`,
                activityType: "sandbox.approval",
                content: { approvalId: d.approvalId, title: d.title, status: d.allow ? "granted" : "denied" },
            }));
            messages = [...activity, ...withApprovalContinuation([{ role: "assistant", content: text || "…" }], approvals)];
            this.log(`[${call.label}] resuming after ${decisions.length} decision(s)`);
        }
        throw new Error(`${call.label} kept asking for permission; stopped after 25 rounds.`);
    }

    /**
     * `workspace` is left off for Codex: with it, the adapter writes its
     * projection marker at the host path re-rooted inside `dir`
     * (`<worktree>/var/folders/…`), which would be committed with the task.
     */
    private sandboxFor(dir: string, withWorkspace = true) {
        return defineSandbox({
            id: "arbiter",
            provider: localProcessSandbox({ dir, removeOnDestroy: false, scrubEnv: SCRUB, passEnv: PASS }),
            ...(withWorkspace ? { workspace: { source: { type: "none" } } } : {}),
            lifecycle: { reuse: "none", destroyOnComplete: true },
            policy: ARBITER_POLICY,
            fileEvents: false,
        } as Parameters<typeof defineSandbox>[0]);
    }

    private adapterFor(model: ModelInfo, call: AgentCall<z.ZodType | undefined>) {
        if (model.provider === "openai") {
            // The Codex CLI on your `codex login` (ChatGPT plan), never an API key.
            // `codex exec` can't stop to ask, so Codex's own sandbox does the
            // fencing: writes only inside this worktree or scratch folder (not its
            // git refs, which live in the main repo), and no network. Write scopes
            // are checked when the run ends (enforceScopeAfter).
            // No `cwd`: the sandbox's root is already `call.cwd`, and the adapter
            // resolves its cwd inside that root.
            return codexText(model.modelId, {
                authMode: "host",
                sandboxMode: isReadOnly(call) ? "read-only" : "workspace-write",
                approvalPolicy: "never",
                skipGitRepoCheck: true,
                ...(call.effort ? { modelReasoningEffort: call.effort === "med" ? "medium" : call.effort === "max" ? "high" : call.effort } : {}),
            });
        }
        if (model.provider === "claude-code") {
            const adapter = claudeCodeText(model.modelId as never, {
                // Claude Code streams thinking events with empty text unless
                // thinking summaries are on; the run inspector shows them.
                // (The adapter splits this on spaces into argv, no shell.)
                claudeExecutable: `claude ${call.textOnly ? "--tools= --strict-mcp-config " : ""}--settings ${CLAUDE_SETTINGS}`,
                authMode: "host",
                permissionMode: "default",
                settingSources: call.textOnly ? [] : ["project", "local"],
                ...(call.role === "behavior" ? { disallowedTools: BEHAVIOR_TOOLS } : {}),
                streamPartials: true,
                emitDiff: false,
            });
            // The adapter's own resolver denies an `ask` at once and expects a
            // re-run, so the agent saw a failure and the pop-up came after the run.
            // Ours holds Claude's permission prompt open until the broker has an
            // answer, the same as the ACP path. (The tool bridge awaits it.)
            (adapter as unknown as { buildPermissionResolver: () => (r: ClaudePermissionRequest) => Promise<ClaudePermissionAnswer> }).buildPermissionResolver = () => (request) =>
                this.decideClaude(request, call, model);
            return adapter;
        }
        const acp = model.provider === "muse" ? museLaunch(model.modelId, isReadOnly(call)) : agyLaunch(model.modelId);
        return acpCompatibleText(model.modelId, {
            name: model.provider,
            cwd: call.cwd,
            authMode: "host",
            emitDiff: false,
            onPermissionRequest: (request) => this.decideAcp(request, call, model),
            openTransport: (ctx) => openAcpTransport(ctx, acp, this.log),
        });
    }

    /**
     * Codex has no permission callback, and Muse doesn't ask before writing in its
     * folder, so a clean-room track's writes outside its files are judged after the run: a `deny` scope reverts them, an `ask`
     * scope asks you whether to keep them.
     */
    private async enforceScopeAfter(call: AgentCall<z.ZodType | undefined>, model: ModelInfo): Promise<void> {
        if (!call.writeScope) return;
        // The sandbox's own bookkeeping files aren't the agent's writes.
        const written = (await changedPaths(call.cwd)).filter((p) => !p.startsWith(".tanstack-"));
        const stray = outsideScope(written, call.cwd, call.writeScope);
        if (stray.length === 0) return;
        const keep =
            call.writeScope.outside === "ask" &&
            (await this.broker.request({
                featureId: call.featureId,
                nodeId: nodeForRole(call.role, model.key),
                agent: call.label,
                key: `scope:${stray.join(",")}`,
                title: `Keep writes outside this task's files: ${stray.join(", ")}`,
                detail: `The task reserved ${call.writeScope.patterns.join(", ") || "no files"}. Declining puts them back.`,
            }));
        if (keep) return;
        await revertPaths(call.cwd, stray);
        this.log(`[${call.label}] reverted writes outside its files: ${stray.join(", ")}`);
    }

    private async decideClaude(request: ClaudePermissionRequest, call: AgentCall<z.ZodType | undefined>, model: ModelInfo): Promise<ClaudePermissionAnswer> {
        if (call.textOnly) return { behavior: "deny", message: "This flow accepts and returns text only." };
        if (call.role === "behavior") return { behavior: "deny", message: "Use the supplied prototype and requirements to write the behavior spec." };
        const toolName = request.tool_name ?? "tool";
        const input = (request.input ?? {}) as Record<string, unknown>;
        const decision = classifyClaudeRequest(toolName, input, call.cwd, ARBITER_POLICY, call.writeScope);
        const command = typeof input.command === "string" ? input.command : undefined;
        const stray = toolName === "Bash" && command && call.writeScope
            ? shellScopeMiss(command, call.cwd, call.writeScope)
            : scopeMiss({ rawInput: input }, call);
        if (decision === "allow") return { behavior: "allow", updatedInput: input };
        if (decision === "deny") return { behavior: "deny", message: stray.length ? scopeDenial(stray, call) : "Blocked by Arbiter's policy. Don't retry it; find another way." };
        const target = ["file_path", "notebook_path", "path", "url"].map((k) => input[k]).find((v): v is string => typeof v === "string");
        const allow = await this.broker.request({
            featureId: call.featureId,
            nodeId: nodeForRole(call.role, model.key),
            agent: call.label,
            key: `${toolName}:${command ?? target ?? JSON.stringify(input).slice(0, 200)}`,
            title: stray.length ? `Write outside this task's files: ${stray.join(", ")}` : command ? `Run: ${command}` : `${toolName}${target ? ` ${target}` : ""}`,
            ...(stray.length ? { detail: `The task reserved ${call.writeScope?.patterns.join(", ") || "no files"}.` } : command && target ? { detail: target } : {}),
        });
        return allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Declined in Arbitor. Continue without it." };
    }

    private async decideAcp(request: AcpPermissionRequest, call: AgentCall<z.ZodType | undefined>, model: ModelInfo): Promise<AcpPermissionOutcome> {
        const pick = (kinds: string[]): AcpPermissionOutcome => {
            for (const kind of kinds) {
                const option = request.options.find((o) => o.kind === kind);
                if (option) return { outcome: "selected", optionId: option.optionId };
            }
            return { outcome: "cancelled" };
        };
        if (call.textOnly || call.role === "behavior") return pick(["reject_once", "reject_always"]);
        const toolCall = request.toolCall as Parameters<typeof classifyAcpRequest>[0];
        const decision = classifyAcpRequest(toolCall, call.cwd, ARBITER_POLICY, call.writeScope);
        if (decision === "allow") return pick(["allow_once", "allow_always"]);
        if (decision === "deny") return pick(["reject_once", "reject_always"]);
        const command = commandOf(toolCall);
        const stray = toolCall.kind === "edit" || toolCall.kind === "move" || toolCall.kind === "delete"
            ? scopeMiss(toolCall, call)
            : toolCall.kind === "execute" && command && call.writeScope
                ? shellScopeMiss(command, call.cwd, call.writeScope)
                : [];
        const title = stray.length ? `Write outside this task's files: ${stray.join(", ")}` : command ? `Run: ${command}` : (request.toolCall.title ?? "Approve action");
        const allow = await this.broker.request({
            featureId: call.featureId,
            nodeId: nodeForRole(call.role, model.key),
            agent: call.label,
            key: `${request.toolCall.kind ?? "tool"}:${command ?? request.toolCall.title ?? request.toolCall.toolCallId}`,
            title,
        });
        return allow ? pick(["allow_once", "allow_always"]) : pick(["reject_once", "reject_always"]);
    }
}

/** Planning, behavior and text-only calls never write. */
function isReadOnly(call: AgentCall<z.ZodType | undefined>): boolean {
    return Boolean(call.textOnly) || call.role === "behavior" || call.role.startsWith("plan:");
}

interface AcpLaunch {
    command: string;
    setup: SetupRequest[];
}

function agyLaunch(modelId: string): AcpLaunch {
    return { command: "agy acp", setup: [{ method: "session/set_model", params: { modelId } }] };
}

/**
 * Muse fences itself with its own OS sandbox and only asks to step outside it.
 * Network is restricted, since its default proxy lets requests out unasked. A
 * read-only call also loses writes and shell, and refuses anything unmatched.
 * The mode is always set, so a saved "allow all" never applies here.
 */
export function museLaunch(modelId: string, readOnly: boolean): AcpLaunch {
    return {
        command: `muse acp --sandbox-network restricted${readOnly ? " --disable-write --disable-shell" : ""}`,
        setup: [
            { method: "session/set_config_option", params: { configId: "model", value: modelId }, required: true },
            { method: "session/set_mode", params: { modeId: readOnly ? "denyUnmatched" : "onRequest" }, required: true },
        ],
    };
}

/** Launches an ACP agent in the sandbox and applies its session settings over ACP. */
async function openAcpTransport(ctx: AcpHarnessContext, { command, setup }: AcpLaunch, log: (m: string) => void): Promise<AcpSessionTransport> {
    const handle = await ctx.sandbox.process.spawn(command, { cwd: ctx.cwd, ...(ctx.signal ? { signal: ctx.signal } : {}) });
    const bytes = spawnHandleToAcpTransport(handle);
    const stream = withSessionSetup(ndJsonStream(bytes.writable, bytes.readable), setup, (m) => log(`[${command.split(" ")[0]}] ${m}`));
    return { kind: "stream", stream: stream as never, dispose: () => bytes.kill(), stderrTail: bytes.stderrTail };
}

/** The written paths a tool call has outside its track's write scope. */
function scopeMiss(toolCall: Parameters<typeof pathsOf>[0], call: AgentCall<z.ZodType | undefined>): string[] {
    return call.writeScope ? outsideScope(pathsOf(toolCall), call.cwd, call.writeScope) : [];
}

function scopeDenial(stray: string[], call: AgentCall<z.ZodType | undefined>): string {
    return `You may only write ${call.writeScope?.patterns.join(", ")} in this clean-room track; ${stray.join(", ")} is outside it. Write tests against the spec's interface without creating implementation files or stubs.`;
}

/**
 * Settings for every Claude agent. They ride in `claudeExecutable`, which the
 * adapter splits on spaces, so the JSON must contain no whitespace.
 */
const CLAUDE_SETTINGS = JSON.stringify({ showThinkingSummaries: true });
if (/\s/.test(CLAUDE_SETTINGS)) throw new Error("CLAUDE_SETTINGS must not contain whitespace (it is split into argv).");

/** What Claude Code sends its `--permission-prompt-tool`, and what it expects back. */
interface ClaudePermissionRequest {
    tool_name?: string;
    input?: unknown;
}
type ClaudePermissionAnswer = { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string };

function pushUnique(list: PendingApproval[], item: PendingApproval): void {
    if (!list.some((p) => p.approvalId === item.approvalId)) list.push(item);
}

function addUsage(total: { inputTokens: number; outputTokens: number }, usage: unknown): void {
    const u = usage as { promptTokens?: number; completionTokens?: number } | undefined;
    total.inputTokens += u?.promptTokens ?? 0;
    total.outputTokens += u?.completionTokens ?? 0;
}

function errorMessage(err: unknown): string {
    if (err instanceof Error) return err.message;
    if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
    return String(err);
}

function abortFrom(signal: AbortSignal): AbortController {
    const controller = new AbortController();
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
    return controller;
}

/** The JSON object in `text` when it fits the call's schema, else undefined. */
function schemaAnswer(schema: z.ZodType | undefined, output: ReturnType<typeof strictOutputSchema> | undefined, text: string): unknown {
    if (!schema || !output || !text.trim()) return undefined;
    const parsed = parseTrailingJson(text);
    if (parsed === undefined) return undefined;
    try {
        return schema.safeParse(output.restore(parsed)).success ? parsed : undefined;
    } catch {
        return undefined;
    }
}

/** Fallback when a harness answered in text: the last JSON object in it. */
export function parseTrailingJson(text: string): unknown {
    const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).filter(Boolean);
    for (const candidate of [...fenced.reverse(), text]) {
        const start = candidate?.indexOf("{") ?? -1;
        const end = candidate?.lastIndexOf("}") ?? -1;
        if (candidate && start >= 0 && end > start) {
            try {
                return JSON.parse(candidate.slice(start, end + 1));
            } catch {}
        }
    }
    return undefined;
}

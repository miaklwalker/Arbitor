import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Action, FlowEvent, ModalView, OnboardingView, ViewState } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, DEFAULT_TRACKS } from "#shared/models.ts";
import { ModalBody } from "../../renderer/src/modal.tsx";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import * as detectModule from "../onboarding/detect.ts";
import { CALIBRATION_QUESTIONS } from "../onboarding/onboarding.ts";
import * as scanModule from "../onboarding/scan.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

type ProviderMode = "connected" | "missing" | "hang";

function fakeCliScript(name: "claude" | "agy" | "muse", mode: ProviderMode, delayMs = 0): string {
    const cfg = JSON.stringify({ name, mode, delayMs });
    return `#!${process.execPath}
const readline = require("node:readline");
const cfg = ${cfg};
const args = process.argv.slice(2);

if (cfg.mode === "hang") {
    const timer = setTimeout(() => {}, 120000);
    process.on("SIGTERM", () => { clearTimeout(timer); process.exit(0); });
    process.on("SIGINT", () => { clearTimeout(timer); process.exit(0); });
} else {
    setTimeout(() => {
        if (cfg.mode === "missing") {
            if (args.includes("acp") || args.includes("--acp")) {
                const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
                rl.on("line", (line) => {
                    try {
                        const msg = JSON.parse(line);
                        if (msg.id !== undefined) {
                            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "Not logged in" } }) + "\\n");
                            process.exit(1);
                        }
                    } catch {}
                });
                setTimeout(() => { process.stderr.write("Not logged in\\n"); process.exit(1); }, 25);
                return;
            }
            if (args.includes("auth")) {
                process.stdout.write(JSON.stringify({ loggedIn: false, authenticated: false }) + "\\n");
            }
            process.stderr.write("Not logged in\\n");
            process.exit(1);
            return;
        }

        if (args.includes("acp") || args.includes("--acp")) {
            const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
            rl.on("line", (line) => {
                if (!line.trim()) return;
                let msg;
                try { msg = JSON.parse(line); } catch { return; }
                if (msg.id === undefined) return;
                let result = {};
                if (msg.method === "initialize") {
                    result = { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: cfg.name, version: "1.0.0" }, authMethods: [] };
                } else if (msg.method === "session/new") {
                    result = { sessionId: "sess-1" };
                } else if (msg.method === "session/prompt") {
                    result = { stopReason: "end_turn" };
                }
                process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
            });
            rl.on("close", () => process.exit(0));
            process.on("SIGTERM", () => process.exit(0));
            return;
        }

        if (args.includes("auth")) {
            process.stdout.write(JSON.stringify({ loggedIn: true, authenticated: true, authMethod: "oauth" }) + "\\n");
            process.exit(0);
            return;
        }

        const fmtIdx = args.indexOf("--output-format");
        const fmt = fmtIdx >= 0 ? args[fmtIdx + 1] : "";
        if (fmt === "stream-json") {
            process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "s1", model: "opus" }) + "\\n");
            process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", session_id: "s1", usage: { input_tokens: 1, output_tokens: 1 } }) + "\\n");
        } else if (fmt === "json") {
            process.stdout.write(JSON.stringify({ loggedIn: true, authenticated: true, type: "result", subtype: "success", is_error: false, result: "ok" }) + "\\n");
        } else {
            process.stdout.write("1.0.0\\n");
        }
        process.exit(0);
    }, cfg.delayMs);
}
`;
}

function resolveFirstFn(mod: Record<string, unknown>, preferred: string[]): ((...args: unknown[]) => unknown) | undefined {
    for (const k of preferred) {
        if (typeof mod[k] === "function") return mod[k] as (...args: unknown[]) => unknown;
    }
    return Object.values(mod).find((v) => typeof v === "function") as ((...args: unknown[]) => unknown) | undefined;
}

async function waitFor<T>(fn: () => T, predicate: (value: T) => boolean, timeoutMs = 4_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let last = fn();
    while (!predicate(last)) {
        if (Date.now() >= deadline) {
            throw new Error(`Timed out waiting for condition. Last state: ${JSON.stringify(last)}`);
        }
        await new Promise((r) => setTimeout(r, 15));
        last = fn();
    }
    return last;
}

function expectOnboarding(modal: ModalView | null): OnboardingView {
    expect(modal?.kind).toBe("onboarding");
    if (!modal || modal.kind !== "onboarding") {
        throw new Error(`Expected onboarding modal, got ${JSON.stringify(modal)}`);
    }
    return modal;
}

function decodeHtml(html: string): string {
    return html
        .replaceAll("&amp;", "&")
        .replaceAll("&quot;", '"')
        .replaceAll("&#x27;", "'")
        .replaceAll("&apos;", "'")
        .replaceAll("&middot;", "·")
        .replaceAll("&hellip;", "…")
        .replaceAll("&rarr;", "→");
}

describe("Orchestrator onboarding integration, storage & UI (§1, §2, §5, §7, §8, §9, §10)", () => {
    let sandboxDir = "";
    let binDir = "";
    let homeDir = "";
    let dbFile = "";
    let db!: Db;
    let pickedDir: string | null = null;
    let savedEnv: NodeJS.ProcessEnv = {};

    beforeEach(async () => {
        savedEnv = { ...process.env };
        sandboxDir = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-orch-onb-")));
        binDir = path.join(sandboxDir, "bin");
        homeDir = path.join(sandboxDir, "home");
        dbFile = path.join(sandboxDir, "arbiter.db");
        pickedDir = null;

        await mkdir(binDir, { recursive: true });
        await mkdir(homeDir, { recursive: true });

        process.env.HOME = homeDir;
        process.env.PATH = [binDir, path.dirname(process.execPath), "/usr/bin", "/bin"].join(":");
        delete process.env.ANTHROPIC_API_KEY;
        delete process.env.ANTHROPIC_AUTH_TOKEN;
        delete process.env.CLAUDE_CODE_OAUTH_TOKEN;

        db = openDb(dbFile, path.resolve("drizzle"));
        await setProviders({ claude: { mode: "connected" }, agy: { mode: "connected" } });
    });

    afterEach(async () => {
        for (const key of Object.keys(process.env)) {
            if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
        if (sandboxDir) {
            await rm(sandboxDir, { recursive: true, force: true }).catch(() => undefined);
        }
    });

    async function setProviders(cfg: {
        claude: { mode: ProviderMode; delayMs?: number };
        agy: { mode: ProviderMode; delayMs?: number };
    }): Promise<void> {
        for (const [name, opts] of [
            ["claude", cfg.claude],
            ["agy", cfg.agy],
            // Muse follows Antigravity: both are probed over ACP.
            ["muse", cfg.agy],
        ] as const) {
            const binPath = path.join(binDir, name);
            await rm(binPath, { force: true });
            if (opts.mode === "missing") continue;
            await writeFile(binPath, fakeCliScript(name, opts.mode, opts.delayMs ?? 0), "utf8");
            await chmod(binPath, 0o755);
        }
        // OpenAI follows Claude Code: `codex login status` exits 0 when connected.
        const codexPath = path.join(binDir, "codex");
        await rm(codexPath, { force: true });
        if (cfg.claude.mode !== "missing") {
            const body = cfg.claude.mode === "hang" ? "setTimeout(() => {}, 120000);" : "process.exit(0);";
            await writeFile(codexPath, `#!${process.execPath}\n${body}\n`, "utf8");
            await chmod(codexPath, 0o755);
        }
        if (cfg.claude.mode === "connected") {
            await mkdir(path.join(homeDir, ".claude"), { recursive: true });
            await writeFile(path.join(homeDir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u1" } }));
            await writeFile(
                path.join(homeDir, ".claude", ".credentials.json"),
                JSON.stringify({ claudeAiOauth: { accessToken: "tok", expiresAt: 4102444800000 } }),
            );
        } else {
            await rm(path.join(homeDir, ".claude.json"), { force: true });
            await rm(path.join(homeDir, ".claude"), { recursive: true, force: true });
        }
    }

    async function createGitRepo(name: string, files: Record<string, string> = {}): Promise<string> {
        const repoDir = path.join(sandboxDir, name);
        await mkdir(repoDir, { recursive: true });
        execFileSync("/usr/bin/git", ["init", "-q", "-b", "main"], { cwd: repoDir });
        await writeFile(path.join(repoDir, ".gitignore"), "node_modules/\n");
        for (const [rel, content] of Object.entries(files)) {
            const full = path.join(repoDir, rel);
            await mkdir(path.dirname(full), { recursive: true });
            await writeFile(full, content);
        }
        execFileSync("/usr/bin/git", ["add", "-A"], { cwd: repoDir });
        execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-qm", "init"], {
            cwd: repoDir,
        });
        return repoDir;
    }

    function createOrchestrator() {
        const states: ViewState[] = [];
        const flows: FlowEvent[] = [];
        let orch!: Orchestrator;
        const hub = new RunHub(() => orch?.push());
        const broker = new PermissionBroker(
            () => orch?.push(),
            () => {},
        );
        const runtime = new AgentRuntime(hub, broker, () => {});
        const detectFn = resolveFirstFn(detectModule as Record<string, unknown>, [
            "detectAccounts",
            "detectProviders",
            "detectAcp",
            "detect",
        ]);
        const scanFn = resolveFirstFn(scanModule as Record<string, unknown>, [
            "scanRepo",
            "scanProject",
            "scanFolder",
            "scan",
        ]);

        const rawDeps = {
            db,
            runtime,
            broker,
            hub,
            emitState: (s: ViewState) => {
                states.push(structuredClone(s));
            },
            emitFlow: (e: FlowEvent) => {
                flows.push(e);
            },
            pickProject: async () => pickedDir,
            pickRepo: async () => pickedDir,
            chooseRepo: async () => pickedDir,
            ...(detectFn ? { detectAccounts: detectFn, detect: detectFn } : {}),
            ...(scanFn ? { scanRepo: scanFn, scan: scanFn } : {}),
            scratchRoot: path.join(sandboxDir, "scratch"),
            log: () => {},
        };
        orch = new Orchestrator(rawDeps as unknown as OrchestratorDeps);
        return { orch, broker, states, flows };
    }

    it("applies migration 0003 so settings has key, value, and updated_at columns (§2)", () => {
        const sqlite = new Database(dbFile, { readonly: true });
        try {
            const cols = sqlite.prepare("PRAGMA table_info(settings)").all() as Array<{ name: string }>;
            const names = cols.map((c) => c.name);
            expect(names).toContain("key");
            expect(names).toContain("value");
            expect(names).toContain("updated_at");
        } finally {
            sqlite.close();
        }
    });

    it("opens onboarding at connect when onboarding.completedAt is missing, and opens idea when it is set (§1, §10.1)", async () => {
        await setProviders({
            claude: { mode: "connected", delayMs: 120 },
            agy: { mode: "connected", delayMs: 120 },
        });
        const first = createOrchestrator();
        await first.orch.init();

        const initialModal = first.states[0]?.modal ?? first.orch.view().modal;
        const onb = expectOnboarding(initialModal);
        expect(onb.step).toBe("connect");

        await waitFor(
            () => expectOnboarding(first.orch.view().modal),
            (m) => m.accounts.every((a) => a.state !== "detecting"),
        );

        // Now mark onboarding.completedAt and launch a new Orchestrator
        db.insert(t.settings)
            .values({ key: "onboarding.completedAt", value: Date.now() })
            .onConflictDoUpdate({ target: t.settings.key, set: { value: Date.now() } })
            .run();

        const second = createOrchestrator();
        await second.orch.init();
        expect(second.orch.view().modal).toEqual({ kind: "idea", prompt: "", project: null });
    });

    it("ignores Continue while detecting or when both accounts are missing, and re-detects on retryDetect (§10.2)", async () => {
        await setProviders({
            claude: { mode: "hang" },
            agy: { mode: "hang" },
        });
        const { orch } = createOrchestrator();
        await orch.init();

        // While detecting, Continue is a no-op
        expect(expectOnboarding(orch.view().modal).accounts.some((a) => a.state === "detecting")).toBe(true);
        await orch.act({ type: "onboarding.continue" });
        expect(expectOnboarding(orch.view().modal).step).toBe("connect");

        // Switch to both missing and restart detection
        await setProviders({
            claude: { mode: "missing" },
            agy: { mode: "missing" },
        });
        await orch.act({ type: "onboarding.restart" });
        const missingModal = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "missing"),
        );
        expect(missingModal.accounts.map((a) => a.state)).toEqual(["missing", "missing", "missing", "missing"]);

        // Continue when both missing is a no-op
        await orch.act({ type: "onboarding.continue" });
        expect(expectOnboarding(orch.view().modal).step).toBe("connect");

        // Now connect Claude Code and trigger retryDetect
        await setProviders({
            claude: { mode: "connected" },
            agy: { mode: "missing" },
        });
        await orch.act({ type: "onboarding.retryDetect" });
        const reconnected = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state !== "detecting"),
        );
        expect(reconnected.accounts[0]?.state).toBe("connected");
        expect(reconnected.accounts[0]?.models).toEqual(["Opus", "Sonnet"]);
        expect(reconnected.stageConfigs).toEqual({
            design: ["Opus", "Sonnet"],
            spec: ["Opus"],
            verify: ["Opus"],
        });
        expect(reconnected.verifyBlocked).toBe(false);
    });

    it("handles chooseRepo cancel, scan, rescan, error, pre-filled currentProject auto-scan, and skipScan while scanning (§5.2, §10.8)", async () => {
        // Seed an existing currentProject to verify auto-scan when entering the scan step
        const existingRepo = await createGitRepo("existing-proj", {
            "package.json": JSON.stringify({ dependencies: { svelte: "5.0.0" } }),
        });
        db.insert(t.projects)
            .values({
                id: "proj-1",
                path: existingRepo,
                name: "existing-proj",
                baseBranch: "main",
                overrides: null,
                createdAt: new Date(),
            })
            .run();
        db.insert(t.settings).values({ key: "currentProject", value: "proj-1" }).run();

        const { orch } = createOrchestrator();
        await orch.init();
        await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );

        await orch.act({ type: "onboarding.continue" });
        const autoScanned = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.step === "scan" && m.scan.kind === "done",
        );
        expect(autoScanned.scan).toEqual({
            kind: "done",
            path: existingRepo,
            name: "existing-proj",
            chips: ["svelte"],
        });

        // Cancelling chooseRepo changes nothing
        pickedDir = null;
        await orch.act({ type: "onboarding.chooseRepo" });
        expect(expectOnboarding(orch.view().modal).scan).toEqual(autoScanned.scan);

        // Choosing a valid repo scans it; updating files and dispatching onboarding.scan rescans it
        const chosenRepo = await createGitRepo("fresh-repo", {
            "package.json": JSON.stringify({ dependencies: { react: "19.0.0" } }),
        });
        pickedDir = chosenRepo;
        await orch.act({ type: "onboarding.chooseRepo" });
        const firstScan = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.scan.kind === "done" && m.scan.path === chosenRepo,
        );
        expect(firstScan.scan).toEqual({
            kind: "done",
            path: chosenRepo,
            name: "fresh-repo",
            chips: ["react"],
        });

        await writeFile(path.join(chosenRepo, "tsconfig.json"), "{}");
        await orch.act({ type: "onboarding.scan" });
        const rescanned = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.scan.kind === "done" && m.scan.chips.includes("typescript"),
        );
        expect(rescanned.scan).toEqual({
            kind: "done",
            path: chosenRepo,
            name: "fresh-repo",
            chips: ["react", "typescript"],
        });

        // Choosing a non-git folder yields 'Not a git repository.'
        const nonGitDir = path.join(sandboxDir, "plain-folder");
        await mkdir(nonGitDir, { recursive: true });
        pickedDir = nonGitDir;
        await orch.act({ type: "onboarding.chooseRepo" });
        const errScan = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.scan.kind === "error",
        );
        expect(errScan.scan).toEqual({
            kind: "error",
            path: nonGitDir,
            message: "Not a git repository.",
        });

        // Slow scan via FIFO + skipScan ignores late completion (§10.8)
        const slowRepo = path.join(sandboxDir, "slow-fifo-repo");
        await mkdir(path.join(slowRepo, ".git"), { recursive: true });
        const fifoPkg = path.join(slowRepo, "package.json");
        execFileSync("mkfifo", [fifoPkg]);
        pickedDir = slowRepo;

        const choosePromise = orch.act({ type: "onboarding.chooseRepo" });
        await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.scan.kind === "scanning" && m.scan.path === slowRepo,
        );

        // Continue while scanning is ignored
        await orch.act({ type: "onboarding.continue" });
        expect(expectOnboarding(orch.view().modal).step).toBe("scan");

        // Skip while scanning moves immediately to propose with idle scan
        await orch.act({ type: "onboarding.skipScan" });
        expect(expectOnboarding(orch.view().modal).step).toBe("propose");
        expect(expectOnboarding(orch.view().modal).scan).toEqual({ kind: "idle" });

        // Unblock the FIFO so the in-flight scan finishes later
        const fh = await import("node:fs/promises").then((fs) => fs.open(fifoPkg, "r+"));
        await fh.write('{"dependencies":{"vue":"3.5.0"}}');
        await fh.close();
        await choosePromise.catch(() => undefined);
        await new Promise((r) => setTimeout(r, 40));

        expect(expectOnboarding(orch.view().modal).step).toBe("propose");
        expect(expectOnboarding(orch.view().modal).scan).toEqual({ kind: "idle" });
    });

    it("writes nothing to committed tables before finish, then commits atomically on finish and updates live stageConfigs (§2, §7, §10.10, §10.11)", async () => {
        const repoDir = await createGitRepo("craft-app", {
            "package.json": JSON.stringify({
                dependencies: { react: "19.0.0" },
                devDependencies: { vitest: "4.0.0", typescript: "5.8.0" },
            }),
        });
        const { orch } = createOrchestrator();
        await orch.init();
        await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );

        // connect -> scan
        await orch.act({ type: "onboarding.continue" });
        pickedDir = repoDir;
        await orch.act({ type: "onboarding.chooseRepo" });
        await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.scan.kind === "done",
        );

        // scan -> propose
        await orch.act({ type: "onboarding.continue" });
        expect(expectOnboarding(orch.view().modal).step).toBe("propose");

        // Modify draft pools: remove Sonnet from design -> ["Opus", "Hydrogen"], add Opus to spec -> ["Opus", "Hydrogen"]
        await orch.act({ type: "onboarding.toggleModel", stage: "design", model: "Sonnet" });
        await orch.act({ type: "onboarding.toggleModel", stage: "spec", model: "Opus" });
        const expectedPools = {
            design: ["Opus", "Hydrogen"],
            spec: ["Opus", "Hydrogen"],
            verify: ["Opus"],
        };
        expect(expectOnboarding(orch.view().modal).stageConfigs).toEqual(expectedPools);

        // propose -> calibrate -> 4 picks -> ready
        await orch.act({ type: "onboarding.continue" });
        const picks: Array<{ id: string; choice: "a" | "b"; label: string }> = [
            { id: "esc-with-text", choice: "a", label: CALIBRATION_QUESTIONS[0]?.a ?? "" },
            { id: "empty-list", choice: "b", label: CALIBRATION_QUESTIONS[1]?.b ?? "" },
            { id: "invalid-field", choice: "a", label: CALIBRATION_QUESTIONS[2]?.a ?? "" },
            { id: "run-list-density", choice: "b", label: CALIBRATION_QUESTIONS[3]?.b ?? "" },
        ];
        for (const p of picks) {
            await orch.act({ type: "onboarding.pick", questionId: p.id, choice: p.choice });
        }
        expect(expectOnboarding(orch.view().modal).step).toBe("ready");

        // §10.11: Before finish, committed tables are untouched and live stageConfigs is unchanged
        expect(db.select().from(t.projects).all()).toEqual([]);
        expect(db.select().from(t.workflowVersions).all()).toEqual([]);
        expect(db.select().from(t.decisions).all()).toEqual([]);
        expect(db.select().from(t.settings).where(eq(t.settings.key, "onboarding.completedAt")).get()).toBeUndefined();
        expect(orch.view().stageConfigs).toEqual(DEFAULT_STAGE_CONFIGS);

        // §7: Force transaction failure on step 4 and verify rollback + inline error
        const rawSqlite = new Database(dbFile);
        rawSqlite.exec(`
            CREATE TRIGGER fail_onboarding_commit_ins
            BEFORE INSERT ON settings
            WHEN NEW.key = 'onboarding.completedAt'
            BEGIN
                SELECT RAISE(ABORT, 'simulated commit error');
            END;
            CREATE TRIGGER fail_onboarding_commit_upd
            BEFORE UPDATE ON settings
            WHEN NEW.key = 'onboarding.completedAt'
            BEGIN
                SELECT RAISE(ABORT, 'simulated commit error');
            END;
        `);

        try {
            await orch.act({ type: "onboarding.finish" });

            // Everything rolled back; live stageConfigs still unchanged; modal stays on ready with inline error
            expect(db.select().from(t.projects).all()).toEqual([]);
            expect(db.select().from(t.workflowVersions).all()).toEqual([]);
            expect(db.select().from(t.decisions).all()).toEqual([]);
            expect(db.select().from(t.settings).where(eq(t.settings.key, "onboarding.completedAt")).get()).toBeUndefined();
            expect(orch.view().stageConfigs).toEqual(DEFAULT_STAGE_CONFIGS);

            const failedReady = expectOnboarding(orch.view().modal);
            expect(failedReady.step).toBe("ready");
            const renderedFailedHtml = decodeHtml(
                renderToStaticMarkup(
                    createElement(ModalBody, {
                        modal: orch.view().modal,
                        permission: null,
                        specGap: null,
                        act: () => {},
                    }),
                ),
            );
            const stateJson = JSON.stringify(orch.view());
            expect(stateJson.includes("Couldn't save. Try again.") || renderedFailedHtml.includes("Couldn't save. Try again.")).toBe(
                true,
            );
        } finally {
            rawSqlite.exec("DROP TRIGGER IF EXISTS fail_onboarding_commit_ins; DROP TRIGGER IF EXISTS fail_onboarding_commit_upd;");
            rawSqlite.close();
        }

        // Retry finish -> succeeds in one transaction (§7, §10.10)
        const beforeMs = Date.now();
        await orch.act({ type: "onboarding.finish" });
        const afterMs = Date.now();

        const projectRows = db.select().from(t.projects).all();
        expect(projectRows).toHaveLength(1);
        expect(projectRows[0]?.path).toBe(repoDir);
        expect(projectRows[0]?.name).toBe("craft-app");

        const wfRows = db.select().from(t.workflowVersions).all();
        expect(wfRows).toHaveLength(1);
        expect(wfRows[0]?.createdBy).toBe("onboarding");
        expect(wfRows[0]?.parentId).toBeNull();
        expect(wfRows[0]?.graph).toEqual({
            stages: ["idea", "design", "spec", "parallel", "verify", "review"],
            stageConfigs: expectedPools,
            tracks: DEFAULT_TRACKS,
            locked: ["parallel", "verify"],
            stack: ["react", "vitest", "typescript"],
        });

        const decisionRows = db.select().from(t.decisions).all();
        expect(decisionRows).toHaveLength(4);
        for (const p of picks) {
            const match = decisionRows.find((r) => (r.data as { questionId?: string }).questionId === p.id);
            expect(match).toBeDefined();
            expect(match?.featureId).toBeNull();
            expect(match?.stage).toBe("onboarding");
            expect(match?.kind).toBe("calibration");
            expect(match?.data).toEqual({
                questionId: p.id,
                choice: p.choice,
                label: p.label,
            });
        }

        const completedSetting = db.select().from(t.settings).where(eq(t.settings.key, "onboarding.completedAt")).get();
        expect(typeof completedSetting?.value).toBe("number");
        expect(completedSetting?.value as number).toBeGreaterThanOrEqual(beforeMs);
        expect(completedSetting?.value as number).toBeLessThanOrEqual(afterMs);

        const draftSetting = db.select().from(t.settings).where(eq(t.settings.key, "onboarding.draft")).get();
        expect(draftSetting).toBeUndefined();

        expect(orch.view().stageConfigs).toEqual(expectedPools);
        expect(orch.view().modal).toEqual({
            kind: "idea",
            prompt: "",
            project: "craft-app",
        });
    });

    it("does not write a projects row when scan was skipped, and records only picks made before skipCalibration (§10.9, §10.10)", async () => {
        const { orch } = createOrchestrator();
        await orch.init();
        await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );

        await orch.act({ type: "onboarding.continue" }); // -> scan
        await orch.act({ type: "onboarding.skipScan" }); // -> propose
        await orch.act({ type: "onboarding.continue" }); // -> calibrate
        await orch.act({ type: "onboarding.pick", questionId: "esc-with-text", choice: "a" });
        await orch.act({ type: "onboarding.pick", questionId: "empty-list", choice: "b" });
        await orch.act({ type: "onboarding.skipCalibration" }); // -> ready

        expect(expectOnboarding(orch.view().modal).step).toBe("ready");
        await orch.act({ type: "onboarding.finish" });

        expect(db.select().from(t.projects).all()).toEqual([]);
        const wfRows = db.select().from(t.workflowVersions).all();
        expect(wfRows).toHaveLength(1);
        expect((wfRows[0]?.graph as { stack: string[] }).stack).toEqual([]);
        expect(db.select().from(t.decisions).all()).toHaveLength(2);
        expect(orch.view().modal).toEqual({ kind: "idea", prompt: "", project: null });
    });

    it("persists onboarding.draft across steps and resumes on next launch with model filtering/refill and no-account fallback (§9, §10.14)", async () => {
        const repoDir = await createGitRepo("resume-repo", {
            "package.json": JSON.stringify({ dependencies: { next: "15.0.0" } }),
        });

        // Session 1: progress to calibrate with a done scan, custom pools, and 2 picks, then quit before finish
        const session1 = createOrchestrator();
        await session1.orch.init();
        await waitFor(
            () => expectOnboarding(session1.orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );
        await session1.orch.act({ type: "onboarding.continue" });
        pickedDir = repoDir;
        await session1.orch.act({ type: "onboarding.chooseRepo" });
        await waitFor(
            () => expectOnboarding(session1.orch.view().modal),
            (m) => m.scan.kind === "done",
        );
        await session1.orch.act({ type: "onboarding.continue" }); // -> propose
        // Pin design to ["Hydrogen"] (remove Opus and Sonnet)
        await session1.orch.act({ type: "onboarding.toggleModel", stage: "design", model: "Opus" });
        await session1.orch.act({ type: "onboarding.toggleModel", stage: "design", model: "Sonnet" });
        await session1.orch.act({ type: "onboarding.continue" }); // -> calibrate
        await session1.orch.act({ type: "onboarding.pick", questionId: "esc-with-text", choice: "b" });
        await session1.orch.act({ type: "onboarding.pick", questionId: "empty-list", choice: "a" });

        const savedDraft = db.select().from(t.settings).where(eq(t.settings.key, "onboarding.draft")).get();
        expect(savedDraft).toBeDefined();

        // Session 2: relaunch with both accounts still connected -> resumes at calibrate with scan, pools, and picks intact
        const session2 = createOrchestrator();
        await session2.orch.init();
        const resumed2 = await waitFor(
            () => expectOnboarding(session2.orch.view().modal),
            (m) => m.accounts.every((a) => a.state !== "detecting"),
        );
        expect(resumed2.step).toBe("calibrate");
        expect(resumed2.scan).toEqual({
            kind: "done",
            path: repoDir,
            name: "resume-repo",
            chips: ["next"],
        });
        expect(resumed2.stageConfigs).toEqual({
            design: ["Hydrogen"],
            spec: ["Hydrogen"],
            verify: ["Opus"],
        });
        expect(resumed2.calibration.index).toBe(2);
        expect(resumed2.calibration.picks).toEqual({
            "esc-with-text": "b",
            "empty-list": "a",
        });

        // Session 3: relaunch when Antigravity is now missing -> Hydrogen filtered out and design/spec refilled to ["Opus"]
        await setProviders({
            claude: { mode: "connected" },
            agy: { mode: "missing" },
        });
        const session3 = createOrchestrator();
        await session3.orch.init();
        const resumed3 = await waitFor(
            () => expectOnboarding(session3.orch.view().modal),
            (m) => m.accounts.every((a) => a.state !== "detecting"),
        );
        expect(resumed3.step).toBe("calibrate");
        expect(resumed3.stageConfigs).toEqual({
            design: ["Opus"],
            spec: ["Opus"],
            verify: ["Opus"],
        });

        // Session 4: relaunch when NO accounts are connected -> falls back to connect
        await setProviders({
            claude: { mode: "missing" },
            agy: { mode: "missing" },
        });
        const session4 = createOrchestrator();
        await session4.orch.init();
        const resumed4 = await waitFor(
            () => expectOnboarding(session4.orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "missing"),
        );
        expect(resumed4.step).toBe("connect");
    });

    it("restart deletes onboarding.draft, resets to connect, and preserves already-committed data and completedAt (§1, §8, §10.13)", async () => {
        const { orch } = createOrchestrator();
        await orch.init();
        await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );

        await orch.act({ type: "onboarding.continue" });
        await orch.act({ type: "onboarding.skipScan" });
        await orch.act({ type: "onboarding.toggleModel", stage: "design", model: "Sonnet" });
        await orch.act({ type: "onboarding.continue" });
        await orch.act({ type: "onboarding.pick", questionId: "esc-with-text", choice: "a" });
        await orch.act({ type: "onboarding.skipCalibration" });
        expect(expectOnboarding(orch.view().modal).step).toBe("ready");

        // Restart from ready before finish -> deletes draft and returns to connect with defaults
        await orch.act({ type: "onboarding.restart" });
        expect(db.select().from(t.settings).where(eq(t.settings.key, "onboarding.draft")).get()).toBeUndefined();
        const afterRestart = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );
        expect(afterRestart.step).toBe("connect");
        expect(afterRestart.stageConfigs).toEqual(DEFAULT_STAGE_CONFIGS);
        expect(afterRestart.calibration.picks).toEqual({});
        expect(afterRestart.calibration.skipped).toBe(false);

        // Now complete onboarding so committed rows exist
        await orch.act({ type: "onboarding.continue" });
        await orch.act({ type: "onboarding.skipScan" });
        await orch.act({ type: "onboarding.continue" });
        await orch.act({ type: "onboarding.pick", questionId: "esc-with-text", choice: "b" });
        await orch.act({ type: "onboarding.skipCalibration" });
        await orch.act({ type: "onboarding.finish" });
        expect(orch.view().modal?.kind).toBe("idea");

        const originalCompletedAt = db
            .select()
            .from(t.settings)
            .where(eq(t.settings.key, "onboarding.completedAt"))
            .get()?.value;
        expect(typeof originalCompletedAt).toBe("number");

        // Run Onboarding Again… from menu dispatches onboarding.restart: opens at connect without clearing completedAt or committed rows
        await orch.act({ type: "onboarding.restart" });
        const rerun = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );
        expect(rerun.step).toBe("connect");
        expect(
            db.select().from(t.settings).where(eq(t.settings.key, "onboarding.completedAt")).get()?.value,
        ).toBe(originalCompletedAt);
        expect(db.select().from(t.workflowVersions).all()).toHaveLength(1);
        expect(db.select().from(t.decisions).all()).toHaveLength(1);
    });

    it("disables Run Onboarding Again… while a feature is running or waiting, and ignores restart then (§1)", async () => {
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: Date.now() }).run();
        const { orch } = createOrchestrator();
        await orch.init();
        expect(orch.view().modal?.kind).toBe("idea");
        expect(orch.canRestartOnboarding()).toBe(true);

        const repo = await createGitRepo("busy");
        db.insert(t.projects).values({ id: "p1", path: repo, name: "busy", baseBranch: "main" }).run();
        db.insert(t.features).values({ id: "f1", projectId: "p1", idea: "x", status: "running", stage: "parallel" }).run();
        // The orchestrator's current feature (normally set by start/resume).
        (orch as unknown as { feature: unknown }).feature = { id: "f1", designModels: [], tasks: [], lit: ["idea"], prototypes: [], iteration: 1, stage: "parallel", step: "working" };

        for (const status of ["running", "waiting"] as const) {
            db.update(t.features).set({ status }).where(eq(t.features.id, "f1")).run();
            expect(orch.canRestartOnboarding()).toBe(false);
            const before = structuredClone(orch.view());
            await orch.act({ type: "onboarding.restart" });
            expect(orch.view().modal).toEqual(before.modal);
        }

        db.update(t.features).set({ status: "merged" }).where(eq(t.features.id, "f1")).run();
        expect(orch.canRestartOnboarding()).toBe(true);
        await orch.act({ type: "onboarding.restart" });
        expect(expectOnboarding(orch.view().modal).step).toBe("connect");
    });

    it("ignores non-onboarding actions while the card is open (§6)", async () => {
        const { orch } = createOrchestrator();
        await orch.init();
        const opened = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );
        const configs = structuredClone(orch.view().stageConfigs);
        for (const action of [{ type: "reset" }, { type: "setStageModels", flowId: "feature-ui", stageId: "design", models: ["Hydrogen"] }, { type: "chooseProject" }, { type: "start", prompt: "x" }] as Action[]) {
            await orch.act(action);
            expect(orch.view().modal).toEqual(opened);
            expect(orch.view().stageConfigs).toEqual(configs);
        }
    });

    it("renders all onboarding step UIs in ModalBody and keeps permission/spec-gap prompts higher priority (§1, §5)", async () => {
        const { orch, broker } = createOrchestrator();
        await orch.init();
        const connected = await waitFor(
            () => expectOnboarding(orch.view().modal),
            (m) => m.accounts.every((a) => a.state === "connected"),
        );

        // Permission prompt takes priority in both ViewState and ModalBody (§1)
        const permPromise = broker.request({
            featureId: "onb",
            agent: "Opus · check",
            key: "net:test",
            title: "Run: curl https://example.com",
        });
        expect(orch.view().permission?.title).toBe("Run: curl https://example.com");
        const permHtml = decodeHtml(
            renderToStaticMarkup(
                createElement(ModalBody, {
                    modal: connected,
                    permission: orch.view().permission,
                    specGap: null,
                    act: () => {},
                }),
            ),
        );
        expect(permHtml).toContain("Run: curl https://example.com");
        expect(permHtml).not.toContain("Connecting your accounts");
        const permId = orch.view().permission?.id ?? "";
        await orch.act({ type: "permission", id: permId, allow: false });
        await permPromise;

        // Spec-gap prompt also takes priority over onboarding (§1)
        const gapHtml = decodeHtml(
            renderToStaticMarkup(
                createElement(ModalBody, {
                    modal: connected,
                    permission: null,
                    specGap: { id: "g1", question: "Clarify timeout handling?" },
                    act: () => {},
                }),
            ),
        );
        expect(gapHtml).toContain("Clarify timeout handling?");
        expect(gapHtml).not.toContain("Connecting your accounts");

        const renderStep = (view: OnboardingView): string =>
            decodeHtml(
                renderToStaticMarkup(
                    createElement(ModalBody, {
                        modal: view,
                        permission: null,
                        specGap: null,
                        act: () => {},
                    }),
                ),
            );

        // 5.1 connect: connected vs both-missing Retry
        const connectConnectedHtml = renderStep(connected);
        expect(connectConnectedHtml).toContain("Connecting your accounts");
        expect(connectConnectedHtml).toContain("Found from the CLIs signed in on this Mac.");
        expect(connectConnectedHtml).toContain("Claude Code");
        expect(connectConnectedHtml).toContain("Antigravity");
        expect(connectConnectedHtml).toContain("6 models available");
        expect(connectConnectedHtml).toContain("GPT-6.2 Sol");

        const connectMissingHtml = renderStep({
            ...connected,
            accounts: [
                { provider: "claude-code", label: "Claude Code", state: "missing", models: [], reason: "not found" },
                { provider: "antigravity", label: "Antigravity", state: "missing", models: [], reason: "timed out" },
            ],
        });
        expect(connectMissingHtml).toContain("No accounts found");
        expect(connectMissingHtml).toContain("Retry");

        // 5.2 scan: idle & empty-chips done
        const scanIdleHtml = renderStep({ ...connected, step: "scan", scan: { kind: "idle" } });
        expect(scanIdleHtml).toContain("Point it at a repo");
        expect(scanIdleHtml).toContain("Optional. Arbitor reads the stack and house style.");
        expect(scanIdleHtml).toContain("No repo chosen");

        const scanEmptyChipsHtml = renderStep({
            ...connected,
            step: "scan",
            scan: { kind: "done", path: "/tmp/bare", name: "bare", chips: [] },
        });
        expect(scanEmptyChipsHtml).toContain("Nothing recognised. Arbitor will learn the style as it goes.");

        // 5.3 propose: normal & verifyBlocked
        const proposeHtml = renderStep({ ...connected, step: "propose" });
        expect(proposeHtml).toContain("Your starting workflow");
        expect(proposeHtml).toContain("Models generate prototypes for you to compare.");
        for (const provider of ["Claude Code", "Antigravity", "OpenAI"]) {
            expect(proposeHtml).toContain(`<legend class="font-medium">${provider}</legend>`);
        }
        expect(proposeHtml).toContain("Build & Test");
        expect(proposeHtml).toContain("Verify");
        expect(proposeHtml).toContain("workflow v1");
        expect(proposeHtml).toContain("Looks right");

        const proposeBlockedHtml = renderStep({
            ...connected,
            step: "propose",
            stageConfigs: { design: ["Hydrogen"], spec: ["Hydrogen"], verify: [] },
            verifyBlocked: true,
        });
        expect(proposeBlockedHtml).toContain("Verify needs an Opus-class model. Connect Claude Code.");

        // 5.4 calibrate
        const q0 = CALIBRATION_QUESTIONS[0];
        if (!q0) throw new Error("Missing first calibration question");
        const calibrateHtml = renderStep({
            ...connected,
            step: "calibrate",
            calibration: { index: 0, total: 4, question: q0, picks: {}, skipped: false },
        });
        expect(calibrateHtml).toContain(q0.prompt);
        expect(calibrateHtml).toContain("Quick pick 1 of 4. Go with your gut.");
        expect(calibrateHtml).toContain(q0.a);
        expect(calibrateHtml).toContain(q0.b);
        expect(calibrateHtml).toContain("Skip the rest");
        expect(calibrateHtml).toContain("seeds routing priors");

        // 5.5 ready: partial picks ("2 of 4"), skipped ("skipped"), and all picked ("done")
        const readyPartialHtml = renderStep({
            ...connected,
            step: "ready",
            scan: { kind: "done", path: "/tmp/arbiter", name: "arbiter", chips: ["electron"] },
            calibration: {
                index: 2,
                total: 4,
                question: null,
                picks: { "esc-with-text": "a", "empty-list": "b" },
                skipped: true,
            },
        });
        expect(readyPartialHtml).toContain("Ready");
        expect(readyPartialHtml).toContain("From here Arbitor learns from what you pick. At most one suggestion per run.");
        expect(readyPartialHtml).toContain("4 · 6 models");
        expect(readyPartialHtml).toContain("arbiter");
        expect(readyPartialHtml).toContain("v1 · 6 stages");
        expect(readyPartialHtml).toContain("2 of 4");
        expect(readyPartialHtml).toContain("Describe a feature");

        const readySkippedZeroHtml = renderStep({
            ...connected,
            step: "ready",
            scan: { kind: "idle" },
            calibration: { index: 0, total: 4, question: null, picks: {}, skipped: true },
        });
        expect(readySkippedZeroHtml).toContain("none");
        expect(readySkippedZeroHtml).toContain("skipped");
    });
});

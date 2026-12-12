import { readAgyQuota, readMuseQuota, readClaudeQuota, readCodexQuota } from "./quota.ts";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, shell } from "electron";
import { and, asc, eq, inArray } from "drizzle-orm";
import { type Action, type FlowEvent, IPC, type RunSummary, type ViewState } from "#shared/contract.ts";
import { PermissionBroker } from "./agents/broker.ts";
import { nodesToShow } from "./agents/nodes.ts";
import { RunHub } from "./agents/run-hub.ts";
import { loadCodexCatalog } from "./agents/codex-catalog.ts";
import { AgentRuntime } from "./agents/runtime.ts";
import { openDb, type Db } from "./db/client.ts";
import * as t from "./db/schema.ts";
import { hasApprovedCommand } from "./orchestrator/evolution.ts";
import { Orchestrator } from "./orchestrator/orchestrator.ts";
import { createModelRouter } from "./routing/model-router.ts";
import { workTypePrompt, workTypeSchema } from "./routing/work-types.ts";
import { createTasteStore } from "./taste/store.ts";
import { workflowAdvisorySteps } from "./orchestrator/workflow-execution.ts";
import { loadFeatureSummary, loadHistoryOverview, loadRunReplay } from "./history.ts";
import { loadLovedOverview } from "./loved.ts";
import { TopologyRecorder } from "./topology.ts";
import { createPreviewRunner } from "./preview/runner.ts";

// A preview of a feature branch runs with its own data folder, never your real one.
if (process.env.ARBITER_USER_DATA_DIR) app.setPath("userData", process.env.ARBITER_USER_DATA_DIR);

const isDev = !app.isPackaged;
let window: BrowserWindow | null = null;
let orchestrator: Orchestrator | null = null;
let keepAwake: number | null = null;

/**
 * A Finder-launched app gets a bare PATH, so `claude`, `agy` and `muse` wouldn't be found.
 * Take PATH from the login shell, once, before any agent starts.
 */
function adoptLoginShellPath(): void {
    try {
        const shellPath = execFileSync(process.env.SHELL || "/bin/zsh", ["-ilc", "printf %s \"$PATH\""], { encoding: "utf8", timeout: 5000 });
        if (shellPath.trim()) process.env.PATH = shellPath.trim();
    } catch {
        process.env.PATH = [process.env.PATH, `${process.env.HOME}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":");
    }
}

function send(channel: string, payload: unknown): void {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function createWindow(): void {
    window = new BrowserWindow({
        width: 1360,
        height: 900,
        minWidth: 900,
        minHeight: 640,
        backgroundColor: "#0d0e12",
        title: "Arbiter",
        show: false,
        webPreferences: {
            preload: path.join(import.meta.dirname, "../preload/index.cjs"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });
    window.once("ready-to-show", () => window?.show());
    // Links inside prototypes or summaries open in the browser, never in Arbiter.
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/.test(url)) void shell.openExternal(url);
        return { action: "deny" };
    });
    if (isDev && process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
    else void window.loadFile(path.join(import.meta.dirname, "../renderer/index.html"));
}

async function inspectTaste(db: Db): Promise<void> {
    const rows = db.select().from(t.tasteNotes).orderBy(asc(t.tasteNotes.scopeKind), asc(t.tasteNotes.text)).all();
    if (!rows.length) {
        await dialog.showMessageBox({ title: "Private taste profile", message: "No taste preferences have been saved." });
        return;
    }
    const { response } = await dialog.showMessageBox({
        title: "Private taste profile",
        message: "Saved taste preferences",
        detail: rows.map(({ scopeKind, scopeTarget, text }) => `${scopeTarget ? `${scopeKind} (${scopeTarget})` : scopeKind}: ${text}`).join("\n\n"),
        buttons: ["Close", "Reset…"], defaultId: 0, cancelId: 0,
    });
    if (response !== 1) return;
    const confirmed = await dialog.showMessageBox({
        type: "warning", title: "Reset taste profile", message: "Remove all saved taste preferences?",
        buttons: ["Cancel", "Reset"], defaultId: 0, cancelId: 0,
    });
    if (confirmed.response === 1) db.delete(t.tasteNotes).run();
}

function buildMenu(db: Db): void {
    const template: Electron.MenuItemConstructorOptions[] = [
        {
            label: "Arbiter",
            submenu: [
                { role: "about" },
                { type: "separator" },
                { id: "run-onboarding", label: "Run Onboarding Again…", click: () => void orchestrator?.act({ type: "onboarding.restart" }) },
                { type: "separator" },
                { label: "Private Taste Settings…", click: () => void inspectTaste(db) },
                { role: "services" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
            ],
        },
        {
            label: "File",
            submenu: [
                { label: "Open Project…", accelerator: "CmdOrCtrl+O", click: () => void orchestrator?.act({ type: "chooseProject" }) },
                { type: "separator" },
                { role: "close" },
            ],
        },
        { role: "editMenu" },
        { role: "viewMenu" },
        { role: "windowMenu" },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function startDevtoolsBus(): Promise<void> {
    if (!isDev) return;
    try {
        const { ServerEventBus } = await import("@tanstack/devtools-event-bus/server");
        const bus = new ServerEventBus({ port: 4206 });
        const port = await bus.start();
        console.log(`[devtools] TanStack event bus on :${port}`);
    } catch (err) {
        console.warn("[devtools] event bus not started:", err);
    }
}

let recorder: TopologyRecorder | null = null;

function onState(state: ViewState): void {
    send(IPC.state, state);
    const item = Menu.getApplicationMenu()?.getMenuItemById("run-onboarding");
    if (item) item.enabled = orchestrator?.canRestartOnboarding() ?? true;
    recorder?.state(state);
    // Keep the Mac awake while agents work (PLAN §8).
    const busy = state.moving || state.agentRuns.some((r) => r.active);
    if (busy && keepAwake === null) keepAwake = powerSaveBlocker.start("prevent-app-suspension");
    if (!busy && keepAwake !== null) {
        powerSaveBlocker.stop(keepAwake);
        keepAwake = null;
    }
}

app.whenReady().then(async () => {
    adoptLoginShellPath();
    await loadCodexCatalog();
    await startDevtoolsBus();

    const db = openDb(path.join(app.getPath("userData"), "arbiter.db"), path.join(app.getAppPath(), "drizzle"));
    recorder = new TopologyRecorder(db);
    const push = () => orchestrator?.push();
    const hub = new RunHub(push, {
        started: (runId, threadId, label, meta) => {
            db.insert(t.agentRuns).values({ id: runId, threadId, featureId: meta.featureId, nodeId: meta.nodeId, label }).run();
        },
        ended: (runId, chunks) => {
            db.update(t.agentRuns).set({ chunks, endedAt: new Date() }).where(eq(t.agentRuns.id, runId)).run();
        },
        load: (runId) => db.select({ chunks: t.agentRuns.chunks }).from(t.agentRuns).where(eq(t.agentRuns.id, runId)).get()?.chunks ?? null,
    });
    const broker = new PermissionBroker(push, (r) => {
        db.insert(t.decisions)
            .values({ id: crypto.randomUUID(), featureId: r.featureId, stage: "permission", kind: r.allow ? "allow" : "deny", data: r })
            .run();
    }, (request) => hasApprovedCommand(db, request));
    const runtime = new AgentRuntime(hub, broker);
    const preview = createPreviewRunner(push);
    app.on("before-quit", () => {
        void preview.stop();
        orchestrator?.dispose();
        hub.clear();
    });
    orchestrator = new Orchestrator({
        db,
        runtime,
        modelRouter: createModelRouter(db),
        tasteStore: createTasteStore(db),
        enableEvolution: true,
        workflowAdvisorySteps,
        workTypeClassifier: { prompt: workTypePrompt, schema: workTypeSchema },
        broker,
        hub,
        emitState: onState,
        emitFlow: (event: FlowEvent) => {
            send(IPC.flow, event);
            recorder?.flow(orchestrator?.view().featureId ?? null, event);
        },
        pickProject: async () => {
            // Dev/testing: preselect a project without the native folder dialog.
            if (isDev && process.env.ARBITER_PROJECT) return process.env.ARBITER_PROJECT;
            const result = await dialog.showOpenDialog({ title: "Choose a project (a git repository)", properties: ["openDirectory"] });
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        pickRepo: async () => {
            const result = await dialog.showOpenDialog({ title: "Choose a repository to scan", properties: ["openDirectory"] });
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        scratchRoot: path.join(app.getPath("userData"), "scratch"),
        preview,
        log: (m) => console.log(m),
    });

    ipcMain.handle(IPC.readQuota, (_event, provider: unknown) => provider === "claude-code" ? readClaudeQuota() : provider === "antigravity" ? readAgyQuota() : provider === "muse" ? readMuseQuota() : readCodexQuota());
    ipcMain.handle(IPC.getState, () => orchestrator?.view());
    ipcMain.handle(IPC.act, (_e, action: Action) => orchestrator?.act(action));
    ipcMain.handle(IPC.flowPropose, (_e, request: unknown) => orchestrator?.proposeFlow(request));
    ipcMain.handle(IPC.flowApprove, (_e, draft: unknown) => orchestrator?.approveFlow(draft));
    ipcMain.handle(IPC.flowEditSource, (_e, flowId: unknown) => orchestrator?.flowEditSource(flowId));
    ipcMain.handle(IPC.flowConverse, (_e, turn: unknown) => orchestrator?.converseFlow(turn));
    ipcMain.handle(IPC.flowSave, (_e, draft: unknown, flowId: unknown) => orchestrator?.saveFlowVersion(draft, flowId));
    ipcMain.handle(IPC.historyOverview, (_e, days: unknown) => loadHistoryOverview(db, days));
    ipcMain.handle(IPC.featureSummary, (_e, featureId: unknown) => loadFeatureSummary(db, featureId));
    ipcMain.handle(IPC.runReplay, (_e, featureId: unknown) => loadRunReplay(db, featureId));
    ipcMain.handle(IPC.lovedOverview, () => loadLovedOverview(db));
    // An inspector thread is "<threadId>#<runId>": it replays exactly that run.
    ipcMain.handle(IPC.hydrate, (_e, threadId: string) => {
        const [base = threadId, runId] = threadId.split("#");
        return { messages: [], activeRunId: runId ?? hub.latestRun(base) };
    });
    ipcMain.handle(IPC.listRuns, (_e, nodeId: string, requested?: unknown): RunSummary[] => {
        const featureId = typeof requested === "string" && requested ? requested : orchestrator?.view().featureId;
        if (!featureId) return [];
        return db
            .select()
            .from(t.agentRuns)
            .where(and(eq(t.agentRuns.featureId, featureId), inArray(t.agentRuns.nodeId, nodesToShow(nodeId))))
            .orderBy(asc(t.agentRuns.createdAt))
            .all()
            .map((r) => ({
                runId: r.id,
                threadId: r.threadId,
                nodeId: r.nodeId,
                label: r.label,
                active: hub.isActive(r.id),
                startedAt: r.createdAt.getTime(),
                endedAt: r.endedAt?.getTime() ?? null,
            }));
    });

    const subscriptions = new Map<string, () => void>();
    ipcMain.on(IPC.join, (event, { sub, runId }: { sub: string; runId: string }) => {
        const unsubscribe = hub.join(
            runId,
            (chunk) => event.sender.send(IPC.chunk, { sub, chunk }),
            () => {
                subscriptions.delete(sub);
                event.sender.send(IPC.end, { sub });
            },
        );
        subscriptions.set(sub, unsubscribe);
    });
    ipcMain.on(IPC.leave, (_e, { sub }: { sub: string }) => {
        subscriptions.get(sub)?.();
        subscriptions.delete(sub);
    });

    buildMenu(db);
    createWindow();
    await orchestrator.init();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});

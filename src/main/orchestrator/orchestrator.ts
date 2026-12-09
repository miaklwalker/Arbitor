import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, inArray, isNull, like } from "drizzle-orm";
import { LOOP_BACK_LABELS, LOOP_BACK_TARGETS, type LoopBackTarget } from "#shared/contract.ts";
import type { AccountStatus, Action, FlowEvent, ModalView, Prototype, ReviewDiff, ScanState, StageKey, TrackNode, VerifyRound, VerifyState, ViewState } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS, DEFAULT_TRACKS, knownPools, MODELS, modelByKey, PROVIDER_LABELS, type Provider, type StageConfigs } from "#shared/models.ts";
import type { PermissionBroker } from "../agents/broker.ts";
import { SPLIT_NODE } from "../agents/nodes.ts";
import type { RunHub } from "../agents/run-hub.ts";
import { type AgentRuntime, QuotaError } from "../agents/runtime.ts";
import type { Db } from "../db/client.ts";
import * as t from "../db/schema.ts";
import * as gitOps from "../workspace/git.ts";
import { matches, schedulable } from "../workspace/reservations.ts";
import { detectAccounts as defaultDetect, scanRepo as defaultScan } from "../onboarding/index.ts";
import { CALIBRATION_QUESTIONS, initialOnboarding, type OnboardingEvent, type OnboardingState, reduceOnboarding, restoreOnboarding, serializeDraft } from "../onboarding/onboarding.ts";
import * as P from "./prompts.ts";
import { featureBranch, taskBranches } from "./branches.ts";
import { resolveTargetNode, routeVerifyFindings, upstreamTargets } from "./return-targets.ts";

const V16_CHIPS = ["Lighter spacing", "Simpler layout", "Show status badges", "More keyboard-driven"];
const MAX_VERIFY_LOOPS = 3;
/**
 * Verifier passes a feature may spend before it pauses, however the loop is
 * reset by your answers: 3 per task plus one for the merged feature. Retry adds
 * another round per task. Verify is Opus, so this is the usage ceiling.
 */
export function verifyAllowance(tasks: number): number {
    return Math.max(4, tasks * 3 + 1);
}

/** The feature has used its verifier passes; it pauses until you look. */
class VerifyBudgetError extends Error {}

class ProviderDisabledError extends Error {
    constructor(provider: Provider) {
        super(`${PROVIDER_LABELS[provider]} is disabled for this session. Enable it under Providers, then Retry.`);
    }
}

/** Raised inside a parallel task when the verifier routes work back to an earlier stage node. */
class StageReturnSignal extends Error {
    constructor(
        readonly findings: string,
        readonly suggested: ReturnSuggestion,
    ) {
        super("stage-return");
    }
}

/** Where an agent wants work to go: a stage and the exact node(s) in it. */
interface ReturnSuggestion {
    target: LoopBackTarget;
    nodes: string[];
}

const STAGE_NAMES: Record<StageKey, string> = { idea: "Idea", design: "Design Arena", spec: "Behavior", parallel: "Build & Test", verify: "Verify", review: "Review" };

/** The earliest stage routed findings point at (Design before Behavior), or none when they stay within Build & Test. */
function suggestionFrom(routed: ReturnType<typeof routeVerifyFindings>): ReturnSuggestion | undefined {
    if (routed.designTargets.length) return { target: "design", nodes: routed.designTargets.map((d) => d.nodeId) };
    if (routed.specTargets.length) return { target: "spec", nodes: routed.specTargets.slice(0, 1).map((d) => d.nodeId) };
    return undefined;
}

interface TaskState {
    id: string;
    title: string;
    description: string;
    files: string[];
    testFiles: string[];
    buildModel: string;
    testModel: string;
    buildBranch: string;
    testBranch: string;
    verifyBranch: string;
    buildSession?: string | undefined;
    testSession?: string | undefined;
    status: "queued" | "running" | "verifying" | "done" | "failed";
    /** The verifier's passes over this task (shown in the Verify UI). */
    rounds?: VerifyRound[];
    /** Rounds used in the current budget (resets after you clarify). */
    budgetUsed?: number;
    fixing?: Array<"code" | "test">;
    /** Pending targeted track feedback (e.g. from merged feature verification). */
    fixFeedback?: { code?: string; test?: string };
}

/** Everything needed to resume a feature after a restart (PLAN §8). */
interface Checkpoint {
    id: string;
    projectId: string;
    repo: string;
    baseBranch: string;
    idea: string;
    iteration: number;
    stage: StageKey;
    /** Which step of the stage we are in; waiting steps resume by re-showing the modal. */
    step: "working" | "waiting";
    designModels: string[];
    /** When set, only these Design model keys re-run while other design nodes keep their prototypes. */
    designTargets?: string[];
    prototypes: Prototype[];
    pickedProtoId?: string;
    revisionFeedback: string;
    buildFeedback?: string;
    verifyFeedback?: string;
    verificationFailure?: string;
    /** An agent's request to send work back: the stages you may pick and its own suggestion. */
    returnRequest?: { targets: LoopBackTarget[]; suggested?: ReturnSuggestion };
    specModel?: string;
    spec?: string;
    decision?: { id: string; question: string; options: Array<{ id: string; label: string; summary: string; html: string }> };
    behaviorChoice?: string;
    tasks: TaskState[];
    testCommand?: string;
    verifier?: string;
    featureBranch?: string;
    summary?: string;
    diffStat?: string;
    /** Full-suite verifier passes over the merged feature. */
    featureRounds?: VerifyRound[];
    /** Verifier passes spent, and how many this feature may spend before pausing. */
    verifyRuns?: number;
    verifyAllowance?: number;
    lit: string[];
    fixingNodes?: string[];
    passed?: boolean;
    merged?: string;
}

export interface OrchestratorDeps {
    db: Db;
    runtime: AgentRuntime;
    broker: PermissionBroker;
    hub: RunHub;
    emitState: (state: ViewState) => void;
    emitFlow: (event: FlowEvent) => void;
    pickProject: () => Promise<string | null>;
    /** Folder dialog for onboarding's scan step; falls back to `pickProject`. */
    pickRepo?: () => Promise<string | null>;
    /** ACP account detection; `onUpdate` reports each provider as it settles. */
    detectAccounts?: (onUpdate: (accounts: AccountStatus[]) => void) => Promise<AccountStatus[]>;
    scanRepo?: (path: string) => Promise<Extract<ScanState, { kind: "done" | "error" }>>;
    scratchRoot: string;
    log: (msg: string) => void;
}

export const nodeId = {
    design: (key: string) => `d_${key.toLowerCase()}`,
    spec: (key: string) => `s_${key.toLowerCase()}`,
    verify: (key: string) => `v_${key.toLowerCase()}`,
};

export class Orchestrator {
    private feature: Checkpoint | null = null;
    private stageConfigs: StageConfigs = structuredClone(DEFAULT_STAGE_CONFIGS);
    private readonly disabledProviders = new Set<Provider>();
    private status = "awaiting intent";
    private moving = false;
    private modal: ModalView | null = null;
    private specGap: { id: string; question: string; resolve: (answer: string) => void } | null = null;
    private abort = new AbortController();
    private lastPrompt = "";
    private onboarding: OnboardingState | null = null;
    private onboardingError: string | undefined;
    private detectGen = 0;
    private scanGen = 0;
    /** The last draft JSON written, so unchanged slices aren't rewritten. */
    private lastDraft: string | null = null;

    constructor(private readonly d: OrchestratorDeps) {}

    // ── lifecycle ────────────────────────────────────────────────────────────

    /** modelKey → when its usage limit resets (ms). */
    private readonly limited = new Map<string, number>();

    async init(): Promise<void> {
        const saved = this.d.db.select().from(t.settings).where(eq(t.settings.key, "stageConfigs")).get();
        if (saved) this.stageConfigs = knownPools(saved.value as Partial<StageConfigs>);
        const limits = this.d.db.select().from(t.settings).where(eq(t.settings.key, "modelLimits")).get();
        for (const [key, until] of Object.entries((limits?.value ?? {}) as Record<string, number>)) {
            if (until > Date.now()) this.limited.set(key, until);
        }
        const completed = this.getSetting("onboarding.completedAt");
        const open = this.d.db
            .select()
            .from(t.features)
            .where(inArray(t.features.status, ["running", "waiting", "paused"]))
            .orderBy(desc(t.features.createdAt))
            .get();
        if (open?.checkpoint) {
            this.feature = open.checkpoint as Checkpoint;
            if (open.status === "paused") {
                // Paused on a usage limit or an error: let the user choose when to retry.
                this.fail(`Feature "${this.feature.idea.slice(0, 80)}" is paused at ${this.feature.stage}. Retry to continue it, or start a new idea.`);
                return;
            }
            this.d.log(`Resuming feature ${open.id} at ${this.feature.stage}/${this.feature.step}`);
            void this.resume();
        } else if (completed === undefined) {
            const draft = this.getSetting("onboarding.draft");
            this.lastDraft = draft === undefined ? null : JSON.stringify(draft);
            this.onboarding = draft === undefined ? initialOnboarding() : restoreOnboarding(draft);
            this.showOnboarding();
            this.startDetection();
        } else {
            this.showIdea();
        }
    }

    view(): ViewState {
        const f = this.feature;
        return {
            featureId: f?.id ?? null,
            stage: f?.stage ?? "idea",
            status: this.status,
            iteration: f?.iteration ?? 1,
            moving: this.moving,
            modal: this.modal,
            stageConfigs: this.stageConfigs,
            disabledProviders: [...this.disabledProviders],
            modelKeys: MODELS.map((m) => m.key),
            designModels: f?.designModels.map(nodeId.design) ?? [],
            parallelNodes: f ? this.parallelNodes(f) : [],
            verify: f ? this.verifyState(f) : { tasks: [], rounds: [] },
            lit: f?.lit ?? ["idea"],
            ...(f?.fixingNodes?.length ? { fixingNodes: f.fixingNodes } : {}),
            permission: this.d.broker.current(),
            specGap: this.specGap ? { id: this.specGap.id, question: this.specGap.question } : null,
            agentRuns: this.d.hub.refs(),
        };
    }

    push(): void {
        this.d.emitState(this.view());
    }

    async act(action: Action): Promise<void> {
        if (action.type.startsWith("onboarding.")) return this.onboardingAct(action as Extract<Action, { type: `onboarding.${string}` }>);
        // The card's own buttons are the only way out of onboarding.
        if (this.onboarding && !["permission", "specGap"].includes(action.type)) return;
        switch (action.type) {
            case "start":
                return this.start(action.prompt);
            case "chooseProject":
                await this.chooseProject();
                return this.showIdea();
            case "pickPrototype":
                return this.pickPrototype(action.id);
            case "lockBehavior":
                return this.lockBehavior(action.optionId);
            case "pass":
                return this.pass();
            case "reflect":
                return this.reflect(action.choice);
            case "sendBack":
                return this.sendBack(action.target ?? "design", action.chips, action.text, action.nodes ?? []);
            case "reset":
                return this.reset();
            case "stop":
                return this.stop();
            case "retry":
                return this.feature ? this.resume() : this.showIdea();
            case "setProviderEnabled":
                if (action.enabled) this.disabledProviders.delete(action.provider);
                else if (Object.hasOwn(PROVIDER_LABELS, action.provider)) this.disabledProviders.add(action.provider);
                return this.push();
            case "setStageModels":
                return this.setStageModels(action.stage, action.models);
            case "permission":
                return this.d.broker.answer(action.id, action.allow);
            case "specGap":
                if (this.specGap?.id === action.id) {
                    const gap = this.specGap;
                    this.specGap = null;
                    gap.resolve(action.answer);
                    this.push();
                }
                return;
        }
    }

    // ── onboarding (PLAN §9) ─────────────────────────────────────────────────

    /** The menu item is disabled while a feature is running or waiting. */
    canRestartOnboarding(): boolean {
        const f = this.feature;
        if (!f) return true;
        const row = this.d.db.select({ status: t.features.status }).from(t.features).where(eq(t.features.id, f.id)).get();
        return row?.status !== "running" && row?.status !== "waiting";
    }

    private showOnboarding(): void {
        const s = this.onboarding;
        if (!s) return;
        this.status = "onboarding";
        this.moving = false;
        this.modal = this.onboardingError ? { ...s, error: this.onboardingError } : s;
        this.push();
    }

    private async onboardingAct(action: Extract<Action, { type: `onboarding.${string}` }>): Promise<void> {
        if (!this.onboarding) {
            if (action.type !== "onboarding.restart" || !this.canRestartOnboarding()) return;
            this.onboarding = initialOnboarding();
        }
        switch (action.type) {
            case "onboarding.finish":
                return this.finishOnboarding();
            case "onboarding.chooseRepo": {
                if (this.onboarding.step !== "scan") return;
                const dir = await (this.d.pickRepo ?? this.d.pickProject)();
                if (dir && this.onboarding?.step === "scan") this.startScan(dir);
                return;
            }
            case "onboarding.scan": {
                const { scan, step } = this.onboarding;
                if (step === "scan" && (scan.kind === "done" || scan.kind === "error")) this.startScan(scan.path);
                return;
            }
            default:
                return this.dispatch(action);
        }
    }

    private dispatch(event: OnboardingEvent): void {
        const prev = this.onboarding;
        if (!prev) return;
        const next = reduceOnboarding(prev, event);
        if (next === prev && event.type !== "onboarding.restart") return;
        this.onboarding = next;
        this.onboardingError = undefined;
        if (event.type === "onboarding.skipScan") this.scanGen++;
        if (event.type === "onboarding.restart") {
            this.scanGen++;
            this.deleteSetting("onboarding.draft");
            this.lastDraft = null;
        }
        this.persistDraft();
        this.showOnboarding();
        if (event.type === "onboarding.restart" || event.type === "onboarding.retryDetect") this.startDetection();
        // Opening scan pre-fills the current project and scans it.
        if (prev.step === "connect" && next.step === "scan" && next.scan.kind === "idle") {
            const project = this.currentProject();
            if (project) this.startScan(project.path);
        }
    }

    /** Draft = the persisted slice; transient state (scanning, detecting) isn't in it, and connect never has one. */
    private persistDraft(): void {
        const s = this.onboarding;
        if (!s) return;
        if (s.step === "connect") {
            // Fell back to connect (or restarted): a stale later-step draft must not survive.
            if (this.lastDraft !== null) {
                this.deleteSetting("onboarding.draft");
                this.lastDraft = null;
            }
            return;
        }
        const json = JSON.stringify(serializeDraft(s));
        if (json === this.lastDraft) return;
        this.lastDraft = json;
        this.setSetting("onboarding.draft", JSON.parse(json));
    }

    private startDetection(): void {
        const gen = ++this.detectGen;
        const feed = (accounts: AccountStatus[]) => {
            if (gen === this.detectGen) this.dispatch({ type: "detected", accounts });
        };
        const detect = this.d.detectAccounts ?? ((onUpdate) => defaultDetect({ onUpdate }));
        detect(feed).then(feed, (err: unknown) => {
            this.d.log(`[onboarding] detection failed: ${err instanceof Error ? err.message : String(err)}`);
            const reason = "detection failed";
            feed([
                { provider: "claude-code", label: "Claude Code", state: "missing", models: [], reason },
                { provider: "antigravity", label: "Antigravity", state: "missing", models: [], reason },
            ]);
        });
    }

    private startScan(dir: string): void {
        const gen = ++this.scanGen;
        this.dispatch({ type: "scanStarted", path: dir });
        (this.d.scanRepo ?? defaultScan)(dir).then(
            (result) => {
                if (gen !== this.scanGen) return;
                this.dispatch(result.kind === "done" ? { type: "scanned", path: dir, name: result.name, chips: result.chips } : { type: "scanFailed", path: dir, message: result.message });
            },
            () => gen === this.scanGen && this.dispatch({ type: "scanFailed", path: dir, message: "Couldn't read that folder." }),
        );
    }

    /** Commits everything in one transaction; live stageConfigs change only after it succeeds. */
    private async finishOnboarding(): Promise<void> {
        const s = this.onboarding;
        if (!s || s.step !== "ready" || s.accounts.some((a) => a.state === "detecting")) return;
        try {
            let repo: { path: string; name: string; baseBranch: string } | null = null;
            if (s.scan.kind === "done") {
                // Same registration as chooseProject: resolve the repo root and base branch first.
                const toplevel = await gitOps.git(s.scan.path, ["rev-parse", "--show-toplevel"]).catch(() => s.scan.kind === "done" ? s.scan.path : "");
                const baseBranch = await gitOps.currentBranch(toplevel).catch(() => "main");
                repo = { path: toplevel, name: path.basename(toplevel), baseBranch };
            }
            const configs = structuredClone(s.stageConfigs);
            const now = Date.now();
            const project = this.d.db.transaction((tx) => {
                const put = (key: string, value: unknown) => tx.insert(t.settings).values({ key, value, updatedAt: now }).onConflictDoUpdate({ target: t.settings.key, set: { value, updatedAt: now } }).run();
                let registered: typeof t.projects.$inferSelect | undefined;
                if (repo) {
                    registered = tx.select().from(t.projects).where(eq(t.projects.path, repo.path)).get();
                    if (!registered) {
                        registered = { id: randomUUID(), path: repo.path, name: repo.name, baseBranch: repo.baseBranch, overrides: null, createdAt: new Date() };
                        tx.insert(t.projects).values(registered).run();
                    }
                    put("currentProject", registered.id);
                }
                tx.insert(t.workflowVersions)
                    .values({
                        id: randomUUID(),
                        parentId: null,
                        createdBy: "onboarding",
                        graph: {
                            stages: ["idea", "design", "spec", "parallel", "verify", "review"],
                            stageConfigs: configs,
                            tracks: DEFAULT_TRACKS,
                            locked: ["parallel", "verify"],
                            stack: s.scan.kind === "done" ? s.scan.chips : [],
                        },
                    })
                    .run();
                for (const q of CALIBRATION_QUESTIONS) {
                    const choice = s.calibration.picks[q.id];
                    if (!choice) continue;
                    tx.insert(t.decisions).values({ id: randomUUID(), featureId: null, stage: "onboarding", kind: "calibration", data: { questionId: q.id, choice, label: choice === "a" ? q.a : q.b } }).run();
                }
                put("onboarding.completedAt", now);
                tx.delete(t.settings).where(eq(t.settings.key, "onboarding.draft")).run();
                return registered;
            });
            this.stageConfigs = configs;
            this.setSetting("stageConfigs", configs);
            this.onboarding = null;
            this.onboardingError = undefined;
            this.lastDraft = null;
            this.detectGen++;
            this.scanGen++;
            this.lastPrompt = "";
            this.feature = null;
            this.status = "awaiting intent";
            this.modal = { kind: "idea", prompt: "", project: project?.name ?? this.currentProject()?.name ?? null };
            this.push();
        } catch (err) {
            this.d.log(`[onboarding] finish failed: ${err instanceof Error ? err.message : String(err)}`);
            this.onboardingError = "Couldn't save. Try again.";
            this.showOnboarding();
        }
    }

    // ── 01 · intent ──────────────────────────────────────────────────────────

    private showIdea(): void {
        this.feature = null;
        this.moving = false;
        this.status = "awaiting intent";
        const project = this.currentProject();
        this.modal = { kind: "idea", prompt: this.lastPrompt, project: project?.name ?? null };
        this.push();
    }

    private currentProject() {
        const setting = this.d.db.select().from(t.settings).where(eq(t.settings.key, "currentProject")).get();
        if (!setting) return undefined;
        return this.d.db.select().from(t.projects).where(eq(t.projects.id, setting.value as string)).get();
    }

    private async chooseProject() {
        const dir = await this.d.pickProject();
        if (!dir) return undefined;
        if (!(await gitOps.isRepo(dir))) {
            this.fail(`${dir} isn't a git repository. Arbiter works in git worktrees, so the project needs \`git init\` and one commit first.`);
            return undefined;
        }
        const repo = await gitOps.git(dir, ["rev-parse", "--show-toplevel"]);
        let project = this.d.db.select().from(t.projects).where(eq(t.projects.path, repo)).get();
        if (!project) {
            project = { id: randomUUID(), path: repo, name: path.basename(repo), baseBranch: await gitOps.currentBranch(repo), overrides: null, createdAt: new Date() };
            this.d.db.insert(t.projects).values(project).run();
        }
        this.setSetting("currentProject", project.id);
        return project;
    }

    private async start(prompt: string): Promise<void> {
        if (this.moving || !prompt.trim()) return;
        this.lastPrompt = prompt.trim();
        const project = this.currentProject() ?? (await this.chooseProject());
        if (!project) return this.showIdea();
        if (this.feature) {
            this.abort.abort();
            this.d.db.update(t.features).set({ status: "abandoned", updatedAt: new Date() }).where(eq(t.features.id, this.feature.id)).run();
        }

        const id = randomUUID().slice(0, 8);
        const pool = this.stageConfigs.design;
        this.feature = {
            id,
            projectId: project.id,
            repo: project.path,
            baseBranch: project.baseBranch,
            idea: this.lastPrompt,
            iteration: 1,
            stage: "idea",
            step: "working",
            // v16 sends the idea to the first two design models of the pool.
            designModels: pool.slice(0, Math.min(2, pool.length)),
            prototypes: [],
            revisionFeedback: "",
            tasks: [],
            lit: ["idea"],
        };
        this.d.db
            .insert(t.features)
            .values({ id, projectId: project.id, idea: this.lastPrompt, status: "running", stage: "idea", iteration: 1, checkpoint: this.feature })
            .run();
        this.abort = new AbortController();
        await this.runDesign();
    }

    // ── 02 · Design Arena ────────────────────────────────────────────────────

    private async runDesign(): Promise<void> {
        const f = this.need();
        const targets = f.designTargets?.length ? f.designTargets : f.designModels;
        this.working(f.designTargets?.length ? `design arena · revising ${targets.join(", ")}` : "design arena · generating 3 prototypes per model");
        if (f.iteration === 1 && !f.designTargets?.length) this.light(f.designModels.map((k) => ({ from: "idea", to: nodeId.design(k) })));
        const scratch = await this.scratch(f, "design");
        await this.guard(async () => {
            const previous = f.prototypes.map((p) => p.name);
            const enabledSlots = targets.filter((key) => {
                const model = MODELS.find((model) => model.key === key);
                return model && !this.disabledProviders.has(model.provider);
            });
            const slots = f.designTargets?.length ? targets : enabledSlots.length ? enabledSlots : targets.slice(0, 1);
            const results = await Promise.all(
                slots.map((slotKey) => {
                    const slotIndex = f.designModels.indexOf(slotKey);
                    const { system, prompt } = P.designPrompt({ idea: f.idea, repo: f.repo, feedback: f.revisionFeedback, previous });
                    const fallbacks = [...this.stageConfigs.design, ...fallbacksFor(slotKey)].filter((k) => !f.designModels.includes(k));
                    return this.routed(slotKey, fallbacks, async (key) => {
                        if (slotIndex >= 0 && f.designModels[slotIndex] !== key) {
                            f.designModels[slotIndex] = key;
                            f.lit = ["idea", ...f.designModels.map(nodeId.design)];
                            if (f.fixingNodes?.length) {
                                f.fixingNodes = f.fixingNodes.map((id) => (id === nodeId.design(slotKey) ? nodeId.design(key) : id));
                            }
                            this.push();
                        }
                        const result = await this.d.runtime.run({ featureId: f.id, role: `design:${key}`, label: `${key} · design`, modelKey: key, cwd: scratch, system, prompt, schema: P.prototypesSchema, signal: this.abort.signal });
                        return { key, prototypes: result.data.prototypes };
                    });
                }),
            );
            const generated = results.flatMap(({ key: modelKey, prototypes }) =>
                prototypes.map((p) => ({ id: randomUUID().slice(0, 8), tag: "", name: p.name, pitch: p.pitch, html: p.html, modelKey })),
            );
            const replaced = new Set([...slots, ...results.map(({ key }) => key)]);
            const combined = f.designTargets?.length ? [...f.prototypes.filter((p) => !replaced.has(p.modelKey)), ...generated] : generated;
            f.prototypes = combined.map((p, idx) => ({ ...p, tag: String(idx + 1).padStart(2, "0") }));
            if (f.pickedProtoId && !f.prototypes.some((p) => p.id === f.pickedProtoId)) f.pickedProtoId = undefined;
            f.designTargets = undefined;
            f.fixingNodes = undefined;
            this.artifact(f, "prototype", f.prototypes);
            f.stage = "design";
            this.waiting(f.iteration > 1 ? "design arena · revised prototypes" : "design arena · choose prototype");
            this.showDesign();
        });
    }

    private showDesign(): void {
        const f = this.need();
        this.modal = { kind: "design", prototypes: f.prototypes, modelCount: new Set(f.prototypes.map((prototype) => prototype.modelKey)).size, revisionFeedback: f.revisionFeedback };
        this.push();
    }

    private async pickPrototype(protoId: string): Promise<void> {
        const f = this.need();
        if (this.moving || f.stage !== "design") return;
        const proto = f.prototypes.find((p) => p.id === protoId);
        if (!proto) return;
        f.pickedProtoId = protoId;
        this.decision(f, "design", "pick-prototype", { protoId, name: proto.name, modelKey: proto.modelKey, iteration: f.iteration, shown: f.prototypes.map((p) => ({ id: p.id, modelKey: p.modelKey, name: p.name })) });
        f.specModel = this.stageConfigs.spec[0] ?? DEFAULT_STAGE_CONFIGS.spec[0] ?? "Hydrogen";
        f.stage = "spec";
        this.working("routing chosen prototype to behavior spec");
        this.light([{ from: nodeId.design(proto.modelKey), to: nodeId.spec(f.specModel) }]);
        await this.runBehavior();
    }

    // ── 03 · Behavior ────────────────────────────────────────────────────────

    private async runBehavior(): Promise<void> {
        const f = this.need();
        const proto = this.picked(f);
        const specModel = f.specModel ?? "Hydrogen";
        const scratch = await this.scratch(f, "behavior");
        await this.guard(async () => {
            const targets = upstreamTargets(f, "spec");
            const { system, prompt } = P.behaviorPrompt({ idea: f.idea, repo: f.repo, protoName: proto.name, protoHtml: proto.html, feedback: f.revisionFeedback, targets });
            const result = await this.routed(specModel, [...this.stageConfigs.spec, ...fallbacksFor(specModel)], (key) => {
                f.specModel = key;
                return this.d.runtime.run({ featureId: f.id, role: "behavior", label: `${key} · behavior`, modelKey: key, cwd: scratch, system, prompt, schema: P.behaviorSchema, signal: this.abort.signal });
            });
            if (result.data.sendBack) {
                const target = resolveTargetNode(result.data.sendBack.nodeId, targets) ?? targets.find((t) => t.nodeId === nodeId.design(proto.modelKey)) ?? targets[0];
                if (target?.stage === "design") {
                    f.stage = "spec";
                    return this.requestReturn(f, `${f.specModel ?? specModel} asks for another design pass:\n${result.data.sendBack.reason}`, ["design"], { target: "design", nodes: [target.nodeId] });
                }
            }
            if (!result.data.spec || !result.data.decision) throw new Error("Behavior agent returned no spec or decision.");
            f.fixingNodes = undefined;
            f.spec = result.data.spec;
            f.decision = {
                id: randomUUID().slice(0, 8),
                question: result.data.decision.question,
                options: result.data.decision.options.map((o, i) => ({ id: `opt${i}`, ...o })),
            };
            this.artifact(f, "behavior", { spec: f.spec, decision: f.decision });
            f.stage = "spec";
            // A Review → Design revision carries the locked interaction rule forward.
            if (f.iteration > 1 && f.behaviorChoice) {
                await this.lockBehavior(f.behaviorChoice, true);
                return;
            }
            this.waiting("behavior · confirm interaction rule");
            this.showSpec();
        });
    }

    private showSpec(): void {
        const f = this.need();
        if (!f.decision) return;
        this.modal = { kind: "spec", specModel: f.specModel ?? "", protoName: this.picked(f).name, decision: f.decision };
        this.push();
    }

    private async lockBehavior(optionId: string, auto = false): Promise<void> {
        const f = this.need();
        if ((!auto && this.moving) || f.stage !== "spec" || !f.decision) return;
        const option = f.decision.options.find((o) => o.id === optionId) ?? f.decision.options[0];
        if (!option) return;
        f.behaviorChoice = option.id;
        if (!auto) this.decision(f, "spec", "lock-behavior", { question: f.decision.question, chose: option.label, options: f.decision.options.map((o) => o.label) });
        f.spec = `${f.spec}\n\n## Locked interaction rule\n${f.decision.question}\n→ ${option.label}: ${option.summary}`;
        await this.runBuildAndTest();
    }

    // ── 04 · Build & Test (split → clean-room tracks) ────────────────────────

    private async runBuildAndTest(): Promise<void> {
        const f = this.need();
        f.stage = "parallel";
        this.working("parallel clean-room · splitting into tasks");
        await this.guard(async () => {
            const scratch = await this.scratch(f, "split");
            const targets = upstreamTargets(f, "split");
            const split = await this.routed(DEFAULT_TRACKS.split, fallbacksFor(DEFAULT_TRACKS.split), (key) =>
                this.d.runtime.run({
                    featureId: f.id, role: "split", label: `${key} · split`, modelKey: key, cwd: scratch,
                    ...P.splitPrompt({ spec: f.spec ?? "", repo: f.repo, targets, ...(f.buildFeedback ? { feedback: f.buildFeedback } : {}) }), schema: P.splitSchema, signal: this.abort.signal,
                }),
            );
            if (split.data.sendBack) {
                const target = resolveTargetNode(split.data.sendBack.nodeId, targets) ?? targets.find((x) => x.stage === "spec");
                const stage = target?.stage === "design" ? "design" : "spec";
                const node = target?.nodeId ?? nodeId.spec(f.specModel ?? DEFAULT_STAGE_CONFIGS.spec[0] ?? "Hydrogen");
                return this.requestReturn(f, `The split planner can't divide this into tasks yet:\n${split.data.sendBack.reason}`, ["spec", "design"], { target: stage, nodes: [node] });
            }
            if (split.data.tasks.length === 0) throw new Error("Split planner returned no tasks.");
            f.testCommand = split.data.testCommand;
            f.tasks = split.data.tasks.map((task, i) => {
                const tid = f.iteration === 1 ? `t${i + 1}` : `r${f.iteration}-t${i + 1}`;
                return {
                    id: tid, title: task.title, description: task.description, files: task.files, testFiles: task.testFiles,
                    buildModel: DEFAULT_TRACKS.build, testModel: DEFAULT_TRACKS.test,
                    ...taskBranches(f.id, tid), status: "queued",
                };
            });
            this.d.db.insert(t.tasks).values(f.tasks.map((task) => ({
                id: `${f.id}-${task.id}`, featureId: f.id, title: task.title, description: task.description,
                files: task.files, testFiles: task.testFiles, branch: task.verifyBranch, status: "queued" as const,
            }))).onConflictDoNothing().run();
            this.artifact(f, "split", split.data);

            this.working("parallel clean-room · writing code & tests separately");
            const specNode = nodeId.spec(f.specModel ?? "Hydrogen");
            this.light(this.parallelNodes(f).map((n) => ({ from: specNode, to: n.id })));

            await this.scheduleTasks(f);
        });
    }

    /**
     * Runs queued tasks, together when their reservations don't overlap and in
     * turn when they do, then integrates. A fresh split and a resume both come here.
     */
    private async scheduleTasks(f: Checkpoint): Promise<void> {
        const running = new Map<string, Promise<void>>();
        const taskAbort = new AbortController();
        const onParentAbort = () => taskAbort.abort();
        this.abort.signal.addEventListener("abort", onParentAbort, { once: true });
        let returnSignal: StageReturnSignal | null = null;
        try {
            while (f.tasks.some((task) => task.status === "queued" || task.status === "running" || task.status === "verifying")) {
                const queued = f.tasks.filter((task) => task.status === "queued");
                const active = f.tasks.filter((task) => task.status === "running" || task.status === "verifying");
                const reserve = (task: TaskState) => ({ id: task.id, files: [...task.files, ...task.testFiles] });
                for (const pick of schedulable(queued.map(reserve), active.map(reserve))) {
                    const task = f.tasks.find((x) => x.id === pick.id);
                    if (!task) continue;
                    task.status = "running";
                    this.reserve(f, task);
                    const p = this.runTask(f, task, taskAbort.signal)
                        .catch((err) => {
                            if (err instanceof StageReturnSignal && !returnSignal) {
                                returnSignal = err;
                                taskAbort.abort();
                                return;
                            }
                            if (taskAbort.signal.aborted && !this.abort.signal.aborted && returnSignal) return;
                            throw err;
                        })
                        .finally(() => running.delete(task.id));
                    running.set(task.id, p);
                }
                this.checkpoint();
                if (running.size === 0) break;
                await Promise.race(running.values());
                if (returnSignal) {
                    await Promise.allSettled(running.values());
                    break;
                }
                if (f.verificationFailure) break;
            }
        } finally {
            this.abort.signal.removeEventListener("abort", onParentAbort);
        }
        if (returnSignal) {
            // A verifier pointed at an earlier stage: the other tasks are stopped
            // and you choose where the work goes (nothing restarts by itself).
            const sig = returnSignal as StageReturnSignal;
            f.stage = "verify";
            for (const task of f.tasks) if (task.status !== "done") this.release(f, task);
            this.requestReturn(f, sig.findings, LOOP_BACK_TARGETS.verify, sig.suggested);
            return;
        }
        if (f.verificationFailure) return;
        if (f.tasks.some((task) => task.status === "failed")) throw new Error("A task couldn't be verified.");
        await this.integrate();
    }

    private async runTask(f: Checkpoint, task: TaskState, signal: AbortSignal = this.abort.signal): Promise<void> {
        const buildDir = await gitOps.addWorktree(f.repo, `${f.id}-${task.id}-build`, task.buildBranch, f.baseBranch);
        const testDir = await gitOps.addWorktree(f.repo, `${f.id}-${task.id}-test`, task.testBranch, f.baseBranch);
        if (task.fixFeedback && (task.fixFeedback.code || task.fixFeedback.test)) {
            const { code, test } = task.fixFeedback;
            delete task.fixFeedback;
            await this.runTargetedTracks(f, task, buildDir, testDir, code, test, signal);
        } else {
            await Promise.all([this.runBuild(f, task, buildDir, f.buildFeedback, signal), this.runTests(f, task, testDir, f.buildFeedback, signal)]);
        }
        await this.verifyLoop(f, task, buildDir, testDir, signal);
    }

    private async runTargetedTracks(
        f: Checkpoint,
        task: TaskState,
        buildDir: string,
        testDir: string,
        codeFeedback: string | undefined,
        testFeedback: string | undefined,
        signal: AbortSignal,
    ): Promise<boolean> {
        const before = await Promise.all([gitOps.git(buildDir, ["rev-parse", "HEAD"]), gitOps.git(testDir, ["rev-parse", "HEAD"])]);
        await Promise.all([
            codeFeedback ? this.runBuild(f, task, buildDir, codeFeedback, signal) : Promise.resolve(),
            testFeedback ? this.runTests(f, task, testDir, testFeedback, signal) : Promise.resolve(),
        ]);
        const after = await Promise.all([gitOps.git(buildDir, ["rev-parse", "HEAD"]), gitOps.git(testDir, ["rev-parse", "HEAD"])]);
        return (!codeFeedback || before[0] === after[0]) && (!testFeedback || before[1] === after[1]);
    }

    private async verifyLoop(f: Checkpoint, task: TaskState, buildDir: string, testDir: string, signal: AbortSignal): Promise<void> {
        const pickedProto = f.prototypes.find((p) => p.id === f.pickedProtoId) ?? f.prototypes[0];
        const defaultDesignNodeId = pickedProto ? nodeId.design(pickedProto.modelKey) : undefined;
        for (let loop = 1; ; loop++) {
            task.status = "verifying";
            task.budgetUsed = loop;
            task.fixing = [];
            const verdict = await this.verifyTask(f, task, signal);
            task.rounds = [...(task.rounds ?? []), this.round(task.id, task.title, (task.rounds?.length ?? 0) + 1, verdict)];
            this.checkpoint();
            this.push();
            if (verdict.verdict === "pass") {
                task.status = "done";
                f.summary = [f.summary, verdict.summary].filter(Boolean).join("\n\n");
                this.release(f, task);
                return;
            }
            for (const finding of verdict.findings) {
                this.d.db.insert(t.verifyFindings).values({ id: randomUUID(), featureId: f.id, taskId: task.id, loop, fault: finding.fault, note: finding.note }).run();
            }
            const targets = upstreamTargets(f, "verify", task.id);
            const routed = routeVerifyFindings(verdict.findings, targets, { defaultTaskId: task.id, defaultDesignNodeId });
            const verifier = f.verifier ?? this.verifierModel();
            const findingsText = [`Could not verify "${task.title}".`, ...verdict.findings.map((finding) => `• (${finding.fault}) ${finding.note}`)].join("\n");
            const suggested = suggestionFrom(routed);
            if (suggested) {
                task.status = "failed";
                throw new StageReturnSignal(findingsText, suggested);
            }
            const gaps = routed.specGaps;
            if (f.tasks.length === 1 && (gaps.length > 0 || loop >= MAX_VERIFY_LOOPS)) {
                f.stage = "verify";
                task.status = "failed";
                this.release(f, task);
                this.requestReturn(f, findingsText, LOOP_BACK_TARGETS.verify);
                return;
            }
            if (loop >= MAX_VERIFY_LOOPS) {
                const answer = await this.askSpecGap(`The verifier still fails "${task.title}" after ${MAX_VERIFY_LOOPS} rounds:\n${verdict.findings.map((x) => `• (${x.fault}) ${x.note}`).join("\n")}\n\nHow should it proceed?`);
                if (signal.aborted) return;
                f.spec = `${f.spec}\n\n## Clarification\n${answer}`;
                loop = 0;
            } else {
                for (const gap of gaps) {
                    const answer = await this.askSpecGap(gap);
                    if (signal.aborted) return;
                    f.spec = `${f.spec}\n\n## Clarification\n${gap}\n→ ${answer}`;
                }
            }
            const codeNotes = (routed.parallelNotes.get(`p_code_${task.id}`) ?? []).map((n) => `- ${n}`).join("\n");
            const testNotes = (routed.parallelNotes.get(`p_test_${task.id}`) ?? []).map((n) => `- ${n}`).join("\n");
            task.fixing = [...(codeNotes || gaps.length ? (["code"] as const) : []), ...(testNotes || gaps.length ? (["test"] as const) : [])];
            task.status = "running";
            this.d.emitFlow({ kind: "sendBack", from: nodeId.verify(verifier), to: task.fixing.map((track) => `p_${track}_${task.id}`) });
            this.working(`verifier sent back ${task.title.toLowerCase()} · fixing`);
            const codeFeed = codeNotes || (gaps.length ? "The spec was clarified; update the code to match." : undefined);
            const testFeed = testNotes || (gaps.length ? "The spec was clarified; update the tests to match." : undefined);
            const unchanged = await this.runTargetedTracks(f, task, buildDir, testDir, codeFeed, testFeed, signal);
            if (unchanged) {
                // Nothing changed, so verifying again can only fail the same way (and spend the verifier's usage).
                const answer = await this.askSpecGap(
                    `"${task.title}" came back from the ${task.fixing.join(" and ")} track${task.fixing.length > 1 ? "s" : ""} with no changes, so verifying again would fail the same way:\n${verdict.findings.map((x) => `• (${x.fault}) ${x.note}`).join("\n")}\n\nHow should it proceed?`,
                );
                f.spec = `${f.spec}\n\n## Clarification\n${answer}`;
                loop = 0;
                const told = `The verifier's findings were:\n${verdict.findings.map((x) => `- (${x.fault}) ${x.note}`).join("\n")}\n\nYour last attempt changed nothing. The developer says: ${answer}`;
                await this.runTargetedTracks(
                    f,
                    task,
                    buildDir,
                    testDir,
                    task.fixing.includes("code") ? told : undefined,
                    task.fixing.includes("test") ? told : undefined,
                    signal,
                );
            }
        }
    }

    private async runBuild(f: Checkpoint, task: TaskState, dir: string, feedback?: string, signal: AbortSignal = this.abort.signal): Promise<void> {
        const { system, prompt } = P.buildPrompt({ spec: f.spec ?? "", task, ...(feedback ? { feedback } : {}) });
        const result = await this.routed(task.buildModel, fallbacksFor(task.buildModel), (key) => {
            if (key !== task.buildModel) {
                // A different harness can't resume the old session.
                task.buildModel = key;
                delete task.buildSession;
                this.push();
            }
            return this.d.runtime.run({
                featureId: f.id, role: `build:${task.id}`, label: `${key} · code`, modelKey: key, cwd: dir, system, prompt,
                writeScope: { patterns: task.files, outside: "ask" },
                ...(task.buildSession ? { resumeSessionId: task.buildSession } : {}), signal,
            });
        });
        task.buildSession = result.sessionId;
        await gitOps.commitAll(dir, `${task.title} (build${feedback ? ", fix" : ""})`);
        this.checkpoint();
    }

    private async runTests(f: Checkpoint, task: TaskState, dir: string, feedback?: string, signal: AbortSignal = this.abort.signal): Promise<void> {
        const { system, prompt } = P.testPrompt({ spec: f.spec ?? "", task, testCommand: f.testCommand ?? "npm test", ...(feedback ? { feedback } : {}) });
        const result = await this.routed(task.testModel, fallbacksFor(task.testModel), (key) => {
            if (key !== task.testModel) {
                // A different harness can't resume the old session.
                task.testModel = key;
                delete task.testSession;
                this.push();
            }
            return this.d.runtime.run({
                featureId: f.id, role: `test:${task.id}`, label: `${key} · test`, modelKey: key, cwd: dir, system, prompt,
                writeScope: { patterns: task.testFiles, outside: "deny" },
                ...(task.testSession ? { resumeSessionId: task.testSession } : {}), signal,
            });
        });
        task.testSession = result.sessionId;
        await gitOps.commitAll(dir, `${task.title} (tests${feedback ? ", fix" : ""})`);
        this.checkpoint();
    }

    // ── 05 · Verify ──────────────────────────────────────────────────────────

    /** Merges the two tracks into a fresh worktree (dropping builder edits to test files) and has the verifier judge it. */
    /** Counts one verifier pass; past the feature's allowance it pauses instead. */
    private spendVerify(f: Checkpoint): void {
        const allowed = f.verifyAllowance ?? verifyAllowance(f.tasks.length);
        const used = f.verifyRuns ?? 0;
        if (used >= allowed) {
            throw new VerifyBudgetError(
                `Verify has run ${used} times on this feature, its whole budget, so the run is paused before spending more Opus usage.\n\nOpen the Verify node to see each round's findings. Retry allows ${f.tasks.length} more pass${f.tasks.length === 1 ? "" : "es"}.`,
            );
        }
        f.verifyRuns = used + 1;
        f.verifyAllowance = allowed;
        this.checkpoint();
    }

    private async verifyTask(f: Checkpoint, task: TaskState, signal: AbortSignal = this.abort.signal) {
        const verifier = this.verifierModel();
        this.requireEnabled(verifier);
        f.verifier = verifier;
        const name = `${f.id}-${task.id}-verify`;
        const dir = path.join(gitOps.worktreeRoot(f.repo), name);
        await gitOps.removeWorktree(f.repo, dir).catch(() => undefined);
        await gitOps.git(f.repo, ["branch", "-D", task.verifyBranch]).catch(() => undefined);
        await gitOps.addWorktree(f.repo, name, task.verifyBranch, f.baseBranch);
        await gitOps.mergeInto(dir, task.buildBranch, `Merge build track: ${task.title}`);

        const touched = (await gitOps.git(dir, ["diff", "--name-only", `${f.baseBranch}...HEAD`])).split("\n").filter(Boolean);
        const intrusions = touched.filter((file) => task.testFiles.some((p) => matches(p, file)));
        for (const file of intrusions) {
            await gitOps.git(dir, ["checkout", f.baseBranch, "--", file]).catch(() => gitOps.git(dir, ["rm", "-q", "-f", file]));
        }
        if (intrusions.length) await gitOps.commitAll(dir, `Drop build-track edits to reserved test files: ${intrusions.join(", ")}`);
        await this.takeTestFiles(f, task, dir);

        this.working(`${verifier.toLowerCase()} verifying tests & feature code`);
        const parallel = this.parallelNodes(f).filter((n) => n.id.endsWith(`_${task.id}`));
        this.light(parallel.map((n) => ({ from: n.id, to: nodeId.verify(verifier) })), 820);

        const targets = upstreamTargets(f, "verify", task.id);
        const { system, prompt } = P.verifyPrompt({ spec: f.spec ?? "", testCommand: f.testCommand ?? "npm test", scope: `Task "${task.title}": ${task.description}`, targets });
        this.requireEnabled(verifier);
        this.spendVerify(f);
        const result = await this.d.runtime.run({ featureId: f.id, role: `verify:${task.id}`, label: `${verifier} · verify`, modelKey: verifier, cwd: dir, system, prompt, schema: P.verdictSchema, signal });
        // The verifier reports; it never changes the code it judges.
        await gitOps.git(dir, ["reset", "-q", "--hard"]);
        await gitOps.git(dir, ["clean", "-q", "-fd"]);
        this.artifact(f, "verdict", { task: task.id, ...result.data });
        return result.data;
    }

    /**
     * Brings in only the test track's test files. The test track writes before
     * the code exists, so it may leave stubs under src/; merging its branch
     * whole would overwrite or conflict with the real implementation.
     */
    private async takeTestFiles(f: Checkpoint, task: TaskState, dir: string): Promise<void> {
        const changes = (await gitOps.git(dir, ["diff", "--name-status", "--no-renames", `${f.baseBranch}...${task.testBranch}`]))
            .split("\n")
            .filter(Boolean)
            .map((line) => {
                const [status = "", file = ""] = line.split("\t");
                return { status, file };
            });
        const tests = changes.filter((c) => task.testFiles.some((p) => matches(p, c.file)));
        const dropped = changes.filter((c) => !tests.includes(c)).map((c) => c.file);
        for (const { status, file } of tests) {
            if (status.startsWith("D")) await gitOps.git(dir, ["rm", "-q", "-f", "--ignore-unmatch", file]);
            else await gitOps.git(dir, ["checkout", task.testBranch, "--", file]);
        }
        if (tests.length) {
            const note = dropped.length ? `\n\nDropped test-track edits outside its test files: ${dropped.join(", ")}` : "";
            await gitOps.commitAll(dir, `Test track: ${task.title}${note}`);
        }
        if (dropped.length) this.d.log(`[orchestrator] ${task.title}: dropped test-track edits outside test files: ${dropped.join(", ")}`);
    }

    private round(taskId: string, taskTitle: string, round: number, data: { verdict: "pass" | "fail"; summary: string; findings: VerifyRound["findings"] }): VerifyRound {
        return { taskId, taskTitle, round, verifier: this.need().verifier ?? this.verifierModel(), verdict: data.verdict, summary: data.summary, findings: data.findings, at: Date.now() };
    }

    private verifyState(f: Checkpoint): VerifyState {
        return {
            tasks: f.tasks.map((task) => ({
                taskId: task.id,
                title: task.title,
                status: task.status,
                round: task.budgetUsed ?? 0,
                maxRounds: MAX_VERIFY_LOOPS,
                fixing: task.fixing ?? [],
            })),
            rounds: [...f.tasks.flatMap((task) => task.rounds ?? []), ...(f.featureRounds ?? [])].sort((a, b) => a.at - b.at),
        };
    }

    private verifierModel(): string {
        const key = this.stageConfigs.verify.find((k) => modelByKey(k).opusClass) ?? this.stageConfigs.verify[0];
        return key ?? "Opus";
    }

    /** Merges every task into the feature branch, re-runs the whole suite, then opens Review. */
    private async integrate(): Promise<void> {
        const f = this.need();
        f.stage = "verify";
        const verifier = this.verifierModel();
        const needsVerification = f.tasks.length > 1 || f.verifyFeedback !== undefined;
        if (needsVerification) this.requireEnabled(verifier);
        f.verifier = verifier;
        const branch = featureBranch(f.id, f.iteration);
        f.featureBranch = branch;
        const name = `${f.id}-feature`;
        const dir = path.join(gitOps.worktreeRoot(f.repo), name);
        await gitOps.removeWorktree(f.repo, dir).catch(() => undefined);
        await gitOps.git(f.repo, ["branch", "-D", branch]).catch(() => undefined);
        await gitOps.addWorktree(f.repo, name, branch, f.baseBranch);
        for (const task of f.tasks) await gitOps.mergeInto(dir, task.verifyBranch, `Merge ${task.title}`);

        if (needsVerification) {
            this.working("verifying the merged feature · full suite");
            const targets = upstreamTargets(f, "verify");
            const { system, prompt } = P.verifyPrompt({ spec: f.spec ?? "", testCommand: f.testCommand ?? "npm test", scope: "The whole feature after merging every task. Run the full test suite.", targets, ...(f.verifyFeedback ? { feedback: f.verifyFeedback } : {}) });
            this.requireEnabled(verifier);
            this.spendVerify(f);
            const result = await this.d.runtime.run({ featureId: f.id, role: "verify:feature", label: `${verifier} · verify`, modelKey: verifier, cwd: dir, system, prompt, schema: P.verdictSchema, signal: this.abort.signal });
            await gitOps.git(dir, ["reset", "-q", "--hard"]);
            const roundNum = (f.featureRounds?.length ?? 0) + 1;
            f.featureRounds = [...(f.featureRounds ?? []), this.round("feature", "Whole feature", roundNum, result.data)];
            this.artifact(f, "verdict", { task: "feature", ...result.data });
            if (result.data.verdict === "fail") {
                for (const finding of result.data.findings) {
                    this.d.db.insert(t.verifyFindings).values({ id: randomUUID(), featureId: f.id, taskId: "feature", loop: roundNum, fault: finding.fault, note: finding.note }).run();
                }
                const findingsText = [result.data.summary, ...result.data.findings.map((x) => `• (${x.fault}) ${x.note}`)].join("\n");
                const pickedProto = f.prototypes.find((p) => p.id === f.pickedProtoId) ?? f.prototypes[0];
                const routed = routeVerifyFindings(result.data.findings, targets, pickedProto ? { defaultDesignNodeId: nodeId.design(pickedProto.modelKey) } : {});
                // Findings for an earlier stage: you choose (the suggestion is preselected).
                const suggested = suggestionFrom(routed);
                if (suggested) return this.requestReturn(f, findingsText, LOOP_BACK_TARGETS.verify, suggested);

                const gaps = routed.specGaps;
                for (const gap of gaps) {
                    const answer = await this.askSpecGap(gap);
                    if (this.abort.signal.aborted) return;
                    f.spec = `${f.spec}\n\n## Clarification\n${gap}\n→ ${answer}`;
                }

                // Findings for specific tracks go straight back to them (within the verify budget).
                const fallbackAll = routed.parallelNotes.size === 0;
                const sentBackNodes: string[] = [];
                for (const task of f.tasks) {
                    const codeNotes = (routed.parallelNotes.get(`p_code_${task.id}`) ?? []).map((n) => `- ${n}`).join("\n");
                    const testNotes = (routed.parallelNotes.get(`p_test_${task.id}`) ?? []).map((n) => `- ${n}`).join("\n");
                    const codeFeed = codeNotes || (fallbackAll && gaps.length ? "The merged feature failed verification and the spec was clarified; update the code to match." : undefined);
                    const testFeed = testNotes || (fallbackAll && gaps.length ? "The merged feature failed verification and the spec was clarified; update the tests to match." : undefined);
                    if (!codeFeed && !testFeed) continue;
                    task.fixing = [...(codeFeed ? (["code"] as const) : []), ...(testFeed ? (["test"] as const) : [])];
                    task.fixFeedback = { ...(codeFeed ? { code: codeFeed } : {}), ...(testFeed ? { test: testFeed } : {}) };
                    task.status = "queued";
                    for (const track of task.fixing) sentBackNodes.push(`p_${track}_${task.id}`);
                }
                // Nothing pointed anywhere: ask rather than re-run every track blind.
                if (sentBackNodes.length === 0) return this.requestReturn(f, findingsText, LOOP_BACK_TARGETS.verify);

                await gitOps.removeWorktree(f.repo, dir).catch(() => undefined);
                this.d.emitFlow({ kind: "sendBack", from: nodeId.verify(verifier), to: sentBackNodes });
                f.stage = "parallel";
                this.working(`verifier sent back ${sentBackNodes.length === 1 ? sentBackNodes[0] : `${sentBackNodes.length} nodes`} · fixing`);
                return await this.scheduleTasks(f);
            }
            f.summary = result.data.summary;
        }
        f.diffStat = await gitOps.diffStat(dir, f.baseBranch).catch(() => "");
        const diff = await gitOps.featureDiff(dir, f.baseBranch).catch(() => ({ files: [], patch: "" }));
        this.artifact(f, "diff", { branch, base: f.baseBranch, ...diff });
        await gitOps.removeWorktree(f.repo, dir);
        for (const task of f.tasks) await this.removeTaskWorktrees(f, task);
        this.d.db.update(t.features).set({ branch }).where(eq(t.features.id, f.id)).run();

        this.working("verified · opening final implementation");
        this.light([{ from: nodeId.verify(verifier), to: "review" }], 760);
        f.stage = "review";
        f.passed = false;
        this.waiting("review · final implementation");
        this.showReview();
    }

    /**
     * An agent (Behavior, the split planner, or the verifier) wants work to go
     * back to an earlier stage. It never goes by itself: the feature waits for
     * you, with the agent's target preselected.
     */
    private requestReturn(f: Checkpoint, findings: string, targets: readonly LoopBackTarget[], suggested?: ReturnSuggestion): void {
        f.verificationFailure = findings;
        f.returnRequest = { targets: [...targets], ...(suggested ? { suggested } : {}) };
        this.waiting(`${STAGE_NAMES[f.stage]} · choose where to send the findings`);
        this.showVerifyFailure();
    }

    private showVerifyFailure(): void {
        const f = this.need();
        const request = f.returnRequest;
        const suggested = request?.suggested;
        this.modal = {
            kind: "verifyFailed",
            title: f.stage === "verify" ? "Verification failed" : `${STAGE_NAMES[f.stage]} asks to revisit earlier work`,
            findings: f.verificationFailure ?? "",
            targets: request?.targets ?? [...LOOP_BACK_TARGETS.verify],
            ...(suggested ? { suggested: { ...suggested, label: suggested.nodes.map((id) => this.nodeLabel(f, id)).join(", ") } } : {}),
        };
        this.push();
    }

    /** "Hydrogen · design" for `d_hydrogen`. */
    private nodeLabel(f: Checkpoint, id: string): string {
        const design = f.designModels.find((k) => nodeId.design(k) === id);
        if (design) return `${design} · design`;
        const spec = MODELS.find((m) => nodeId.spec(m.key) === id);
        if (spec) return `${spec.key} · behavior`;
        return id;
    }

    // ── 06 · Review ──────────────────────────────────────────────────────────

    private showReview(reflection: "saved" | "none" | null = null): void {
        const f = this.need();
        const proto = this.picked(f);
        this.modal = {
            kind: "review",
            diff: this.reviewDiff(f),
            protoName: proto.name,
            protoHtml: proto.html,
            designer: proto.modelKey,
            verifier: f.verifier ?? "Opus",
            iteration: f.iteration,
            summary: [f.summary, f.diffStat].filter(Boolean).join("\n\n"),
            branch: f.featureBranch ?? "",
            suggestions: this.reflectionSuggestions(f),
            chips: V16_CHIPS,
            passed: Boolean(f.passed),
            merged: f.merged ?? "",
            reflection,
        };
        this.push();
    }

    /** The latest integrated diff, from its artifact so a resumed Review has it too. */
    private reviewDiff(f: Checkpoint): ReviewDiff {
        const row = this.d.db
            .select({ data: t.artifacts.data })
            .from(t.artifacts)
            .where(and(eq(t.artifacts.featureId, f.id), eq(t.artifacts.kind, "diff")))
            .orderBy(desc(t.artifacts.createdAt))
            .get();
        const data = (row?.data ?? { files: [], patch: "" }) as { files: ReviewDiff["files"]; patch: string };
        const limit = 300_000;
        return { files: data.files, patch: data.patch.slice(0, limit), truncated: data.patch.length > limit };
    }

    /** Pass is your merge click: the feature branch merges into the project's base branch locally. Nothing is pushed. */
    private async pass(): Promise<void> {
        const f = this.need();
        if (this.moving || f.stage !== "review" || f.passed || !f.featureBranch) return;
        this.moving = true;
        const current = await gitOps.currentBranch(f.repo);
        if (current !== f.baseBranch || !(await gitOps.isClean(f.repo))) {
            this.fail(`To merge, ${f.repo} needs ${f.baseBranch} checked out with no uncommitted changes (it has ${current}${(await gitOps.isClean(f.repo)) ? "" : " with changes"}). The feature is ready on branch ${f.featureBranch}.`);
            return;
        }
        try {
            await gitOps.mergeInto(f.repo, f.featureBranch, `Arbiter: ${f.idea}`);
        } catch (error) {
            this.fail(error instanceof Error ? error.message : String(error));
            return;
        }
        f.passed = true;
        f.merged = `${f.featureBranch} → ${f.baseBranch}`;
        this.decision(f, "review", "pass", { iteration: f.iteration });
        this.d.db.update(t.features).set({ status: "merged", stage: "review", checkpoint: f, updatedAt: new Date() }).where(eq(t.features.id, f.id)).run();
        this.moving = false;
        this.status = "review · merged";
        this.showReview();
    }

    private reflect(choice: number | null): void {
        const f = this.feature;
        if (!f?.passed) return;
        const suggestions = this.reflectionSuggestions(f);
        const saved = choice !== null && suggestions[choice] !== undefined;
        this.decision(f, "review", "reflection", { choice, suggestion: saved ? suggestions[choice ?? 0] : null });
        this.showReview(saved ? "saved" : "none");
    }

    /** v16's reflection cards: a candidate preference built from what you picked. */
    private reflectionSuggestions(f: Checkpoint): string[] {
        const proto = this.picked(f);
        const rule = f.decision?.options.find((o) => o.id === f.behaviorChoice);
        return [`Prefer ${proto.modelKey} for ${proto.name.toLowerCase()} interfaces`, ...(rule ? [`Default to ${rule.label.toLowerCase()} in future features`] : [])];
    }

    private async sendBack(target: LoopBackTarget, chips: string[], text: string, nodes: string[] = []): Promise<void> {
        const f = this.feature;
        // An agent's request names the stages it may go to; otherwise the stage's own list.
        const allowed = f?.returnRequest?.targets ?? (f ? LOOP_BACK_TARGETS[f.stage] : []);
        if (!f || this.moving || f.passed || !allowed.includes(target)) return;
        if (f.stage === "verify" && !f.verificationFailure) return;

        const source = f.stage;
        const verifierNode = nodeId.verify(f.verifier ?? this.verifierModel());
        const specNode = nodeId.spec(f.specModel ?? DEFAULT_STAGE_CONFIGS.spec[0] ?? "Hydrogen");
        const designNodes = f.designModels.map(nodeId.design);
        const trackNodes = this.parallelNodes(f).map((n) => n.id);
        const chosen = (all: string[]) => (nodes.some((n) => all.includes(n)) ? all.filter((n) => nodes.includes(n)) : all);
        const specTarget = nodes.find((n) => MODELS.some((m) => nodeId.spec(m.key) === n)) ?? specNode;
        const destinations = { design: chosen(designNodes), spec: [specTarget], parallel: trackNodes, verify: [verifierNode] };
        const litByTarget = {
            design: designNodes,
            spec: [...designNodes, specNode],
            parallel: [...designNodes, specNode],
            verify: [...designNodes, specNode, ...trackNodes, verifierNode],
        };
        const feedback = [f.verificationFailure, ...chips, text.trim()].filter(Boolean).join("\n") ||
            (source === "review" && target === "design" ? "Lighter visual chrome and tighter spacing" : "");
        this.decision(f, source, "send-back", { target, chips, text, feedback, iteration: f.iteration });

        // Emit while the old nodes are still on the canvas.
        if (source === "review" && target === "design") this.d.emitFlow({ kind: "return" });
        else this.d.emitFlow({
            kind: "sendBack",
            from: source === "spec" ? specNode : source === "verify" ? verifierNode : source === "parallel" ? SPLIT_NODE : "review",
            to: destinations[target],
            rewindTo: target,
        });

        const oldTasks = f.tasks;
        const featureDir = path.join(gitOps.worktreeRoot(f.repo), `${f.id}-feature`);
        f.iteration += 1;
        f.stage = target;
        f.lit = ["idea", ...litByTarget[target]];
        delete f.featureBranch;
        delete f.diffStat;
        delete f.verificationFailure;
        delete f.returnRequest;
        delete f.verifyFeedback;
        delete f.designTargets;
        delete f.fixingNodes;
        if (target !== "verify") {
            f.tasks = [];
            delete f.summary;
            delete f.testCommand;
            delete f.featureRounds;
            delete f.verifyRuns;
            delete f.verifyAllowance;
            delete f.buildFeedback;
        }
        if (target === "design" || target === "spec") {
            f.revisionFeedback = [f.revisionFeedback, feedback].filter(Boolean).join("\n");
            delete f.spec;
            delete f.decision;
            if (source !== "review" || target !== "design") delete f.behaviorChoice;
        }
        if (target === "design") {
            delete f.pickedProtoId;
            // Only the chosen design nodes re-run; the others keep their prototypes.
            const only = f.designModels.filter((k) => nodes.includes(nodeId.design(k)));
            if (only.length && only.length < f.designModels.length) {
                f.designTargets = only;
                f.fixingNodes = only.map(nodeId.design);
            }
        }
        if (target === "spec") {
            const model = MODELS.find((m) => nodes.includes(nodeId.spec(m.key)));
            if (model) {
                f.specModel = model.key;
                f.fixingNodes = [nodeId.spec(model.key)];
            }
        }
        if (target === "parallel") f.buildFeedback = feedback;
        if (target === "verify") {
            f.verifyFeedback = feedback;
            f.verifyAllowance = Math.max(f.verifyAllowance ?? 0, (f.verifyRuns ?? 0) + 1);
        }

        this.working(`returning to ${LOOP_BACK_LABELS[target]}`);
        const signal = this.abort.signal;
        await this.guard(async () => {
            if (source === "verify" && oldTasks.every((task) => task.status === "done")) {
                await gitOps.removeWorktree(f.repo, featureDir);
            }
            if (target !== "verify") {
                for (const task of oldTasks) {
                    this.release(f, task);
                    await this.removeTaskWorktrees(f, task);
                }
            }
            if (signal.aborted) return;
            if (target === "design") return this.runDesign();
            if (target === "spec") return this.runBehavior();
            if (target === "parallel") return this.runBuildAndTest();
            return this.integrate();
        });
    }

    /**
     * Kills every running agent of the feature and pauses it. The checkpoint,
     * worktrees and branches stay, so Retry picks the stage up again.
     */
    private stop(): void {
        const f = this.feature;
        if (!f || !this.moving) return;
        this.abort.abort();
        this.d.broker.cancelFeature(f.id);
        if (this.specGap) this.specGap.resolve("");
        this.specGap = null;
        this.d.db.update(t.features).set({ status: "paused", checkpoint: f, updatedAt: new Date() }).where(eq(t.features.id, f.id)).run();
        this.moving = false;
        this.status = "stopped";
        this.modal = { kind: "error", message: `Stopped during ${STAGE_NAMES[f.stage] ?? f.stage}. Retry picks it up from there, or start a new idea.`, canRetry: true };
        this.push();
    }

    private async reset(): Promise<void> {
        const f = this.feature;
        this.abort.abort();
        if (f) {
            this.d.broker.cancelFeature(f.id);
            this.d.db.update(t.features).set({ status: f.passed ? "merged" : "abandoned", updatedAt: new Date() }).where(eq(t.features.id, f.id)).run();
            for (const task of f.tasks) await this.removeTaskWorktrees(f, task).catch(() => undefined);
        }
        if (this.specGap) this.specGap.resolve("");
        this.specGap = null;
        this.d.hub.clear();
        this.d.emitFlow({ kind: "reset" });
        this.showIdea();
    }

    private setStageModels(stage: keyof StageConfigs, models: string[]): void {
        if (models.length === 0 || models.some((m) => !MODELS.some((x) => x.key === m))) return;
        this.stageConfigs = { ...this.stageConfigs, [stage]: models };
        this.setSetting("stageConfigs", this.stageConfigs);
        this.push();
    }

    // ── resume after restart ─────────────────────────────────────────────────

    private async resume(): Promise<void> {
        const f = this.need();
        this.abort = new AbortController();
        // Paused on the verify budget: Retry is your OK to spend one more pass per task.
        if ((f.verifyRuns ?? 0) >= (f.verifyAllowance ?? Number.POSITIVE_INFINITY)) f.verifyAllowance = (f.verifyRuns ?? 0) + Math.max(1, f.tasks.length);
        if (f.step === "waiting") {
            this.moving = false;
            // An agent's request to send work back waits on you, whatever the stage.
            if (f.verificationFailure) return this.showVerifyFailure();
            if (f.stage === "design") return this.showDesign();
            if (f.stage === "spec") return this.showSpec();
            if (f.stage === "review") return this.showReview();
        }
        // An agent step was interrupted: run that stage again (worktrees and branches are reused).
        if (f.stage === "idea" || f.stage === "design") return this.runDesign();
        if (f.stage === "spec") return f.decision && f.behaviorChoice ? this.lockBehavior(f.behaviorChoice, true) : this.runBehavior();
        if (f.stage === "parallel") {
            for (const task of f.tasks) if (task.status !== "done") task.status = "queued";
            return f.tasks.length ? this.guard(() => this.continueTasks()) : this.runBuildAndTest();
        }
        if (f.stage === "verify") return this.guard(() => this.integrate());
        this.showIdea();
    }

    private async continueTasks(): Promise<void> {
        const f = this.need();
        f.stage = "parallel";
        this.working("parallel clean-room · resuming");
        // Reservations from before the restart belong to agents that no longer run.
        this.d.db
            .update(t.fileReservations)
            .set({ releasedAt: new Date() })
            .where(and(like(t.fileReservations.taskId, `${f.id}-%`), isNull(t.fileReservations.releasedAt)))
            .run();
        await this.scheduleTasks(f);
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private parallelNodes(f: Checkpoint): TrackNode[] {
        return f.tasks.flatMap((task) => [
            { id: `p_test_${task.id}`, label: `${task.testModel} · test` },
            { id: `p_code_${task.id}`, label: `${task.buildModel} · code` },
        ]);
    }

    private picked(f: Checkpoint): Prototype {
        const proto = f.prototypes.find((p) => p.id === f.pickedProtoId) ?? f.prototypes[0];
        if (!proto) throw new Error("No prototype chosen.");
        return proto;
    }

    private need(): Checkpoint {
        if (!this.feature) throw new Error("No feature in progress.");
        return this.feature;
    }

    private working(status: string): void {
        this.moving = true;
        this.status = status;
        this.modal = null;
        if (this.feature) this.feature.step = "working";
        this.checkpoint();
        this.push();
    }

    private waiting(status: string): void {
        this.moving = false;
        this.status = status;
        if (this.feature) this.feature.step = "waiting";
        this.checkpoint("waiting");
    }

    private light(pairs: Array<{ from: string; to: string }>, duration?: number): void {
        const f = this.feature;
        if (f) for (const p of pairs) if (!f.lit.includes(p.to)) f.lit.push(p.to);
        this.d.emitFlow({ kind: "light", pairs, ...(duration ? { duration } : {}) });
    }

    private checkpoint(status: "running" | "waiting" = "running"): void {
        const f = this.feature;
        if (!f) return;
        this.d.db
            .update(t.features)
            .set({ checkpoint: f, stage: f.stage, iteration: f.iteration, branch: f.featureBranch ?? null, status: f.passed ? "merged" : status, updatedAt: new Date() })
            .where(eq(t.features.id, f.id))
            .run();
    }

    private decision(f: Checkpoint, stage: string, kind: string, data: unknown): void {
        this.d.db.insert(t.decisions).values({ id: randomUUID(), featureId: f.id, stage, kind, data }).run();
    }

    private artifact(f: Checkpoint, kind: (typeof t.artifacts.$inferInsert)["kind"], data: unknown): void {
        this.d.db.insert(t.artifacts).values({ id: randomUUID(), featureId: f.id, kind, data }).run();
    }

    private setSetting(key: string, value: unknown): void {
        const updatedAt = Date.now();
        this.d.db.insert(t.settings).values({ key, value, updatedAt }).onConflictDoUpdate({ target: t.settings.key, set: { value, updatedAt } }).run();
    }

    private getSetting(key: string): unknown {
        return this.d.db.select().from(t.settings).where(eq(t.settings.key, key)).get()?.value;
    }

    private deleteSetting(key: string): void {
        this.d.db.delete(t.settings).where(eq(t.settings.key, key)).run();
    }

    private reserve(f: Checkpoint, task: TaskState): void {
        const rows = [
            ...task.files.map((pattern) => ({ mode: "write" as const, pattern })),
            ...task.testFiles.map((pattern) => ({ mode: "write" as const, pattern })),
        ].map((r) => ({ id: randomUUID(), projectId: f.projectId, taskId: `${f.id}-${task.id}`, ...r }));
        if (rows.length) this.d.db.insert(t.fileReservations).values(rows).run();
    }

    private release(f: Checkpoint, task: TaskState): void {
        this.d.db.update(t.fileReservations).set({ releasedAt: new Date() }).where(eq(t.fileReservations.taskId, `${f.id}-${task.id}`)).run();
    }

    private async removeTaskWorktrees(f: Checkpoint, task: TaskState): Promise<void> {
        for (const suffix of ["build", "test", "verify"]) {
            await gitOps.removeWorktree(f.repo, path.join(gitOps.worktreeRoot(f.repo), `${f.id}-${task.id}-${suffix}`)).catch(() => undefined);
        }
    }

    private async scratch(f: Checkpoint, name: string): Promise<string> {
        const dir = path.join(this.d.scratchRoot, f.id, name);
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true });
        return dir;
    }

    private askSpecGap(question: string): Promise<string> {
        return new Promise((resolve) => {
            this.specGap = { id: randomUUID(), question, resolve };
            this.push();
        });
    }

    private requireEnabled(key: string): void {
        const { provider } = modelByKey(key);
        if (this.disabledProviders.has(provider)) throw new ProviderDisabledError(provider);
    }

    /**
     * Runs on `key`; when its subscription is out of usage, reroutes through
     * `fallbacks` (plan: reroute, else pause). A spent model is skipped until
     * the reset time its CLI reported. The verifier passes no fallbacks: it waits for Opus.
     */
    private async routed<T>(key: string, fallbacks: string[], run: (key: string) => Promise<T>): Promise<T> {
        const order = [...new Set([key, ...fallbacks])];
        let last: QuotaError | undefined;
        let disabled: ProviderDisabledError | undefined;
        for (const k of order) {
            // A checkpoint from before a provider dropped a model (Carbon, Neon): use the fallbacks.
            const model = MODELS.find((m) => m.key === k);
            if (!model) continue;
            if (this.disabledProviders.has(model.provider)) {
                disabled ??= new ProviderDisabledError(model.provider);
                continue;
            }
            const until = this.limited.get(k);
            if (until && until > Date.now()) {
                last ??= new QuotaError(k, `${k} is out of usage until ${new Date(until).toLocaleTimeString()}`);
                continue;
            }
            try {
                return await run(k);
            } catch (err) {
                if (!(err instanceof QuotaError)) throw err;
                this.limited.set(k, Date.now() + resetMs(err.message));
                // Survives restarts: an 87-hour reset shouldn't be rediscovered on every launch.
                this.setSetting("modelLimits", Object.fromEntries(this.limited));
                this.d.log(`[orchestrator] ${k} out of usage; rerouting`);
                last = err;
            }
        }
        throw last ?? disabled ?? new QuotaError(key, `${key} is out of usage`);
    }

    /** Runs a stage step; failures become an error modal instead of a crash. */
    private async guard(step: () => Promise<void>): Promise<void> {
        try {
            await step();
        } catch (err) {
            if (this.abort.signal.aborted) return;
            const message = err instanceof QuotaError
                ? `${err.message}\n\nThe run is paused. Start it again once the limit resets, or switch this stage to another model.`
                : err instanceof VerifyBudgetError ? err.message
                : err instanceof Error ? err.message : String(err);
            this.d.log(`[orchestrator] ${message}`);
            if (this.feature) {
                this.d.db.update(t.features).set({ status: "paused", checkpoint: this.feature, updatedAt: new Date() }).where(eq(t.features.id, this.feature.id)).run();
            }
            this.fail(message);
        }
    }

    private fail(message: string): void {
        this.moving = false;
        this.status = "stopped · see message";
        this.modal = { kind: "error", message, canRetry: this.feature !== null };
        this.push();
    }
}

/**
 * Reroute order when `key` is out of usage: the other subscription first, then the rest.
 * Never an Opus-class model: those are the verifier's, and rerouting worker tracks
 * onto them is how a quota outage turns into an Opus bill. Out of options → pause.
 */
export function fallbacksFor(key: string): string[] {
    const provider = MODELS.find((m) => m.key === key)?.provider;
    const others = MODELS.filter((m) => m.key !== key && !m.opusClass);
    return [...others.filter((m) => m.provider !== provider), ...others.filter((m) => m.provider === provider)].map((m) => m.key);
}

/** "Resets in 48m59s" → ms; an hour when the CLI didn't say. */
export function resetMs(message: string): number {
    const m = /resets? in\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/i.exec(message);
    const ms = m ? ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000 : 0;
    return ms > 0 ? ms : 60 * 60 * 1000;
}

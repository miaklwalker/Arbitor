import { formatDuration } from "./run-duration.ts";

export type RailMode = "idle" | "running" | "waiting" | "editing" | "finished" | "stopped" | "failed";
export type RailStepState = "done" | "active" | "waiting" | "pending" | "stopped" | "failed" | "draft";
export type RailAction =
    | "answer"
    | "viewFlow"
    | "reset"
    | "stop"
    | "retry"
    | "close"
    | "suggest"
    | "diff"
    | "branch"
    | "saveFlow";

export interface HeaderRailInput {
    mode: RailMode;
    steps: ReadonlyArray<{ id: string; label: string }>;
    currentId?: string | null;
    completedIds?: readonly string[];
    stepDurationsMs?: Readonly<Record<string, number>>;
    currentElapsedMs?: number;
    totalElapsedMs?: number;
    round?: number;
    activity?: string;
    waitingDetail?: string;
    waitingCount?: number;
    draftedChanges?: number;
    hasBranch?: boolean;
    canRetry?: boolean;
}

export interface RailStep {
    id: string;
    label: string;
    state: RailStepState;
    pill: string[] | null;
    pulse: boolean;
}

export interface HeaderRailModel {
    headline: string;
    detail: string;
    steps: RailStep[];
    actions: RailAction[];
}

function durationParts(ms: number | undefined): string[] | null {
    if (ms === undefined || !Number.isFinite(ms)) return null;
    return formatDuration(ms).split(" ");
}

function activePill(elapsedMs: number | undefined): string[] {
    return formatDuration(elapsedMs ?? 0).split(" ");
}

function resolveStepState(
    mode: Exclude<RailMode, "idle" | "editing" | "finished">,
    stepId: string,
    index: number,
    currentIndex: number,
    completed: ReadonlySet<string>,
): RailStepState {
    if (currentIndex >= 0) {
        if (index < currentIndex) return "done";
        if (index === currentIndex) return mode === "running" ? "active" : mode;
        // Loop-back: steps after currentId belong to a future point in the current round.
        return "pending";
    }
    return completed.has(stepId) ? "done" : "pending";
}

function buildSteps(input: HeaderRailInput, currentIndex: number): RailStep[] {
    const { mode, steps, completedIds, stepDurationsMs, currentElapsedMs } = input;
    if (mode === "idle") {
        return steps.map(({ id, label }) => ({ id, label, state: "pending", pill: null, pulse: false }));
    }
    if (mode === "editing") {
        return steps.map(({ id, label }) => ({ id, label, state: "draft", pill: null, pulse: false }));
    }
    if (mode === "finished") {
        return steps.map(({ id, label }) => ({
            id,
            label,
            state: "done",
            pill: durationParts(stepDurationsMs?.[id]),
            pulse: false,
        }));
    }

    const completed = new Set(completedIds ?? []);
    return steps.map(({ id, label }, index) => {
        const state = resolveStepState(mode, id, index, currentIndex, completed);
        let pill: string[] | null = null;
        if (state === "done") pill = durationParts(stepDurationsMs?.[id]);
        else if (state === "active") pill = activePill(currentElapsedMs);
        else if (state === "waiting") pill = ["❚❚", ...activePill(currentElapsedMs)];

        return { id, label, state, pill, pulse: state === "active" };
    });
}

function buildStatus(
    input: HeaderRailInput,
    currentStep: { id: string; label: string } | undefined,
): { headline: string; detail: string } {
    switch (input.mode) {
        case "idle": {
            const count = input.steps.length;
            return {
                headline: "Ready for an idea",
                detail: `${count} ${count === 1 ? "step" : "steps"} ahead`,
            };
        }
        case "running": {
            const total = formatDuration(input.totalElapsedMs ?? 0);
            const round = input.round !== undefined && Number.isFinite(input.round) ? input.round : 0;
            return {
                headline: input.activity?.trim() || "Running",
                detail: round > 1 ? `round ${round} · ${total} total` : `${total} total`,
            };
        }
        case "waiting": {
            const base =
                input.waitingDetail?.trim() ||
                (currentStep ? `${currentStep.label} needs an answer` : "Needs an answer");
            const count = input.waitingCount !== undefined && Number.isFinite(input.waitingCount) ? input.waitingCount : 0;
            return {
                headline: "Waiting on you",
                detail: count > 1 ? `${base} · ${count} waiting` : base,
            };
        }
        case "editing": {
            const changes =
                input.draftedChanges !== undefined && Number.isFinite(input.draftedChanges)
                    ? Math.max(0, Math.floor(input.draftedChanges))
                    : 0;
            return {
                headline: "Editing flow",
                detail: `${changes} ${changes === 1 ? "change" : "changes"} drafted`,
            };
        }
        case "finished":
            return {
                headline: "Run finished",
                detail: formatDuration(input.totalElapsedMs ?? 0),
            };
        case "stopped":
        case "failed":
            return {
                headline: input.mode === "stopped" ? "Run stopped" : "Run failed",
                detail: currentStep ? `${input.mode} at ${currentStep.label}` : input.mode,
            };
    }
}

function buildActions(input: HeaderRailInput): RailAction[] {
    switch (input.mode) {
        case "idle":
            return [];
        case "running":
            return ["viewFlow", "reset", "stop"];
        case "waiting":
            return ["answer", "viewFlow", "reset", "stop"];
        case "editing":
            return input.hasBranch
                ? ["close", "suggest", "diff", "branch", "saveFlow"]
                : ["close", "suggest", "diff", "saveFlow"];
        case "finished":
        case "stopped":
        case "failed":
            return input.canRetry ? ["viewFlow", "reset", "retry"] : ["viewFlow", "reset"];
    }
}

/** Derive the Live Run Rail status block, step states/pills, and action list from plain run inputs. */
export function buildHeaderRail(input: HeaderRailInput): HeaderRailModel {
    const currentIndex =
        input.currentId != null ? input.steps.findIndex((step) => step.id === input.currentId) : -1;
    const currentStep = currentIndex >= 0 ? input.steps[currentIndex] : undefined;
    const { headline, detail } = buildStatus(input, currentStep);
    return {
        headline,
        detail,
        steps: buildSteps(input, currentIndex),
        actions: buildActions(input),
    };
}

/** Collapse multi-agent statuses for a single rail segment: waiting > active > done > pending. */
export function aggregateStepState(
    agents: ReadonlyArray<"waiting" | "running" | "done" | "pending">,
): "waiting" | "active" | "done" | "pending" {
    if (agents.includes("waiting")) return "waiting";
    if (agents.includes("running")) return "active";
    if (agents.length > 0 && agents.every((agent) => agent === "done")) return "done";
    return "pending";
}

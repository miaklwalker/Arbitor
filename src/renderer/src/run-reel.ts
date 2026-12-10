import type { StageKey } from "#shared/contract.ts";
import type { ReplayEvent, ReplaySnapshot } from "#shared/history.ts";

export interface ReelFrame {
    event: ReplayEvent;
    snapshot: ReplaySnapshot;
}

export function buildReelFrames(events: ReadonlyArray<ReplayEvent>): ReelFrame[] {
    const frames: ReelFrame[] = [];
    let snapshot: ReplaySnapshot | undefined;
    for (const event of events) {
        if (event.kind === "snapshot") snapshot = event.data;
        if (snapshot) frames.push({ event, snapshot });
    }
    return frames;
}

export const reelStageLabels: Record<StageKey, string> = {
    idea: "Idea",
    design: "Design",
    spec: "Behavior",
    parallel: "Build & Test",
    verify: "Verify",
    review: "Review",
};

export interface StageSegment {
    stage: string;
    label: string;
    startIndex: number;
    endIndex: number;
    startMs: number;
    endMs: number;
}

export function stageSegments(frames: ReadonlyArray<ReelFrame>): StageSegment[] {
    const segments: StageSegment[] = [];
    const first = frames[0];
    if (!first) return segments;

    frames.forEach(({ event, snapshot }, index) => {
        const offset = event.at - first.event.at;
        const previous = segments.at(-1);
        if (previous) previous.endMs = offset;
        const flowStageId = snapshot.flowGraph?.currentId ?? snapshot.flowGraph?.completedIds.at(-1);
        const flowStage = snapshot.flowGraph?.stages.find(({ id }) => id === flowStageId);
        const stage = flowStage?.id ?? snapshot.stage;
        if (previous?.stage === stage) {
            previous.endIndex = index;
        } else {
            segments.push({
                stage,
                label: flowStage?.title ?? reelStageLabels[snapshot.stage],
                startIndex: index,
                endIndex: index,
                startMs: offset,
                endMs: offset,
            });
        }
    });
    return segments;
}

export function reelTotalMs(frames: ReadonlyArray<ReelFrame>): number {
    const first = frames[0];
    const last = frames.at(-1);
    return first && last ? last.event.at - first.event.at : 0;
}

export function reelProgress(segments: ReadonlyArray<StageSegment>, elapsedMs: number): { fills: number[]; active: number | null } {
    let active: number | null = null;
    const fills = segments.map(({ startMs, endMs }, index) => {
        if (elapsedMs <= 0) return 0;
        if (elapsedMs >= endMs) return 1;
        if (elapsedMs < startMs) return 0;
        active = index;
        return (elapsedMs - startMs) / (endMs - startMs);
    });
    return { fills, active };
}

export function scrubIndex(frames: ReadonlyArray<ReelFrame>, segment: StageSegment): number {
    const midpoint = (segment.startMs + segment.endMs) / 2;
    const origin = frames[0]?.event.at ?? 0;
    let closest = segment.startIndex;
    let distance = Infinity;
    for (let index = segment.startIndex; index <= segment.endIndex; index++) {
        const frame = frames[index];
        if (!frame) continue;
        const delta = Math.abs(frame.event.at - origin - midpoint);
        if (delta < distance) {
            closest = index;
            distance = delta;
        }
    }
    return closest;
}

export function runMeta(status: string, stage: StageKey | string, startedAt: number, now: number): string {
    const started = new Date(startedAt);
    const today = new Date(now);
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const day = started.toDateString() === today.toDateString() ? "Today"
        : started.toDateString() === yesterday.toDateString() ? "Yesterday" : started.toLocaleDateString();

    const label = Object.hasOwn(reelStageLabels, stage) ? reelStageLabels[stage as StageKey] : stage;
    const state = status === "failed" || status === "abandoned" ? `Stopped at ${label}`
        : status.charAt(0).toUpperCase() + status.slice(1);
    return `${state} · ${day}`;
}

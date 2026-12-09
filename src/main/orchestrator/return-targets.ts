import type { Fault, Prototype } from "#shared/contract.ts";

/** An upstream canvas node an agent may return work to. */
export interface UpstreamTarget {
    nodeId: string;
    stage: "design" | "spec" | "parallel";
    modelKey?: string;
    taskId?: string;
    track?: "code" | "test";
    description: string;
}

export interface TargetFeatureInput {
    designModels: string[];
    prototypes: Prototype[];
    pickedProtoId?: string;
    specModel?: string;
    tasks: Array<{
        id: string;
        title: string;
        files: string[];
        testFiles: string[];
        buildModel: string;
        testModel: string;
    }>;
}

export interface FindingInput {
    fault: Fault;
    nodeId?: string;
    note: string;
}

export interface StageReturnTarget {
    nodeId: string;
    modelKey: string;
    notes: string[];
}

export interface RoutedFindings {
    designTargets: StageReturnTarget[];
    specTargets: StageReturnTarget[];
    /** Targeted `parallel` node ID (`p_code_<taskId>` / `p_test_<taskId>`) → notes for that node. */
    parallelNotes: Map<string, string[]>;
    /** Spec-gap questions for the developer (`fault: "spec"` without a spec node target). */
    specGaps: string[];
}

/**
 * Lists the upstream nodes reachable from an agent at `fromStage`.
 * When `onlyTaskId` is set (per-task verify), only that task's Build & Test
 * nodes are included alongside the upstream Spec and Design nodes.
 */
export function upstreamTargets(
    feature: TargetFeatureInput,
    fromStage: "spec" | "split" | "verify",
    onlyTaskId?: string,
): UpstreamTarget[] {
    const targets: UpstreamTarget[] = [];

    const picked = feature.prototypes.find((p) => p.id === feature.pickedProtoId) ?? feature.prototypes[0];
    for (const model of feature.designModels) {
        const protoNames = feature.prototypes.filter((p) => p.modelKey === model).map((p) => p.name);
        const chosen = picked?.modelKey === model ? ` [chosen: "${picked.name}"]` : "";
        const list = protoNames.length ? ` (prototypes: ${protoNames.join(", ")})` : "";
        targets.push({
            nodeId: `d_${model.toLowerCase()}`,
            stage: "design",
            modelKey: model,
            description: `${model} · design${chosen}${list}`,
        });
    }

    if ((fromStage === "split" || fromStage === "verify") && feature.specModel) {
        targets.push({
            nodeId: `s_${feature.specModel.toLowerCase()}`,
            stage: "spec",
            modelKey: feature.specModel,
            description: `${feature.specModel} · behavior`,
        });
    }

    if (fromStage === "verify") {
        const tasks = onlyTaskId ? feature.tasks.filter((t) => t.id === onlyTaskId) : feature.tasks;
        for (const task of tasks) {
            targets.push({
                nodeId: `p_code_${task.id}`,
                stage: "parallel",
                taskId: task.id,
                track: "code",
                modelKey: task.buildModel,
                description: `${task.buildModel} · code — Task "${task.title}" (${task.files.join(", ")})`,
            });
            targets.push({
                nodeId: `p_test_${task.id}`,
                stage: "parallel",
                taskId: task.id,
                track: "test",
                modelKey: task.testModel,
                description: `${task.testModel} · test — Task "${task.title}" (${task.testFiles.join(", ")})`,
            });
        }
    }

    return targets;
}

/** Matches `rawNodeId` against `targets` case-insensitively. */
export function resolveTargetNode(rawNodeId: string | undefined, targets: UpstreamTarget[]): UpstreamTarget | undefined {
    const id = rawNodeId?.trim().toLowerCase();
    if (!id) return undefined;
    return targets.find((t) => t.nodeId.toLowerCase() === id);
}

/** Renders available upstream targets for an agent prompt. */
export function formatTargetsForPrompt(targets: UpstreamTarget[]): string {
    if (targets.length === 0) return "";
    return targets.map((t) => `- ${t.nodeId} (${t.stage}${t.track ? ` · ${t.track}` : ""}): ${t.description}`).join("\n");
}

function pushNote(map: Map<string, string[]>, key: string, note: string): void {
    const list = map.get(key);
    if (list) list.push(note);
    else map.set(key, [note]);
}

/**
 * Routes verifier findings to exact upstream nodes. Explicit `nodeId` targets
 * always win so a verifier can return work to a single node even when a stage
 * has multiple nodes.
 */
export function routeVerifyFindings(
    findings: FindingInput[],
    targets: UpstreamTarget[],
    options: { defaultTaskId?: string; defaultDesignNodeId?: string } = {},
): RoutedFindings {
    const designMap = new Map<string, StageReturnTarget>();
    const specMap = new Map<string, StageReturnTarget>();
    const parallelNotes = new Map<string, string[]>();
    const specGaps: string[] = [];

    const addStageNote = (map: Map<string, StageReturnTarget>, target: UpstreamTarget, note: string) => {
        const existing = map.get(target.nodeId);
        if (existing) existing.notes.push(note);
        else map.set(target.nodeId, { nodeId: target.nodeId, modelKey: target.modelKey ?? target.nodeId, notes: [note] });
    };

    for (const f of findings) {
        const explicit = resolveTargetNode(f.nodeId, targets);
        if (explicit) {
            if (explicit.stage === "design") addStageNote(designMap, explicit, f.note);
            else if (explicit.stage === "spec") addStageNote(specMap, explicit, f.note);
            else pushNote(parallelNotes, explicit.nodeId, f.note);
            continue;
        }

        if (f.fault === "design") {
            const fallback = resolveTargetNode(options.defaultDesignNodeId, targets) ?? targets.find((t) => t.stage === "design");
            if (fallback) addStageNote(designMap, fallback, f.note);
            else specGaps.push(f.note);
            continue;
        }

        if (f.fault === "spec") {
            specGaps.push(f.note);
            continue;
        }

        const track = f.fault; // "code" | "test"
        if (options.defaultTaskId) {
            const nodeId = `p_${track}_${options.defaultTaskId}`;
            const target = resolveTargetNode(nodeId, targets);
            if (target) {
                pushNote(parallelNotes, target.nodeId, f.note);
                continue;
            }
        }

        const matching = targets.filter((t) => t.stage === "parallel" && t.track === track);
        if (matching.length > 0) {
            for (const m of matching) pushNote(parallelNotes, m.nodeId, f.note);
        } else {
            specGaps.push(f.note);
        }
    }

    return {
        designTargets: [...designMap.values()],
        specTargets: [...specMap.values()],
        parallelNotes,
        specGaps,
    };
}

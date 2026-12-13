import type { ViewState } from "#shared/contract.ts";
import {
    DEFAULT_EFFORT_CONFIG, EFFORT_STAGE_FLOORS, applyPresetToConfig, clampEffortForStage,
    cycleEffortLevel, effortWeightMultiplier, formatEstimatedDuration, isStageMixed,
    resolveStageEffort, stageAggregateEffort,
    type EffortConfig, type EffortLevel, type EffortPresetId, type EffortStageId,
} from "#shared/effort.ts";
import { DEFAULT_STAGE_CONFIGS, DEFAULT_TRACKS, MODELS, PROVIDER_LABELS } from "#shared/models.ts";
import { NEUTRAL_WEIGHT } from "./route-weights.ts";

export interface EffortLaneView {
    key: string;
    model: string;
    provider: string;
    winRate: number;
    effort: EffortLevel;
}

export interface EffortStageView {
    id: EffortStageId;
    title: string;
    kind: string;
    description: string;
    floor: EffortLevel;
    lanes: EffortLaneView[];
    aggregate: EffortLevel;
    mixed: boolean;
}

export interface EffortSummary {
    multiplier: number;
    highCount: number;
    totalLanes: number;
    durationMinutes: number;
    durationLabel: string;
}

const STAGES = [
    { id: "design", title: "Design", kind: "arena", description: "Competing prototypes generated in parallel." },
    { id: "spec", title: "Spec", kind: "spec", description: "Turns the chosen prototype into a behavior contract." },
    { id: "build", title: "Build & Test", kind: "parallel", description: "Plans the split and runs the build and test tracks in isolation." },
    { id: "verify", title: "Verify", kind: "gate", description: "Checks code and tests against the behavior contract." },
    { id: "review", title: "Review", kind: "review", description: "Summarizes the diff, risks, and merge readiness." },
] as const;

const TRACK_LABELS = { split: "Split planner", build: "Build track", test: "Test track" } as const;

export function buildEffortStages(
    view: ViewState | null | undefined, config: EffortConfig = view?.effortConfig ?? DEFAULT_EFFORT_CONFIG,
): EffortStageView[] {
    const pools = view?.stageConfigs;
    const workers = view?.workerModels;
    return STAGES.map((stage) => {
        const { id } = stage;
        const lane = (key: string, model = key, route: string = id, role?: string): EffortLaneView => {
            const provider = (view?.models ?? MODELS).find((entry) => entry.key === model)?.provider
                ?? MODELS.find((entry) => entry.key === model)?.provider;
            return {
                key,
                model,
                provider: role ?? (provider ? PROVIDER_LABELS[provider] : model),
                winRate: Math.round((view?.routeWeights?.[route]?.[model] ?? NEUTRAL_WEIGHT) * 100),
                effort: resolveStageEffort(config, id, key),
            };
        };
        const lanes = id === "build" ? [
            lane("split", DEFAULT_TRACKS.split, "split", TRACK_LABELS.split),
            lane("build", workers?.build?.[0] ?? DEFAULT_TRACKS.build, "build", TRACK_LABELS.build),
            lane("test", workers?.test?.[0] ?? DEFAULT_TRACKS.test, "test", TRACK_LABELS.test),
        ] : (id === "review" ? ["Opus"] : pools?.[id]?.length ? pools[id] : DEFAULT_STAGE_CONFIGS[id])
            .map((key) => lane(key));
        const efforts = lanes.map(({ effort }) => effort);
        return {
            ...stage, lanes, floor: EFFORT_STAGE_FLOORS[id],
            aggregate: stageAggregateEffort(efforts), mixed: isStageMixed(efforts),
        };
    });
}

export function applyPresetToStages(config: EffortConfig, presetId: EffortPresetId, view?: ViewState): EffortConfig {
    const stageLanes = Object.fromEntries(buildEffortStages(view, config)
        .map(({ id, lanes }) => [id, lanes.map(({ key }) => key)]));
    return applyPresetToConfig(config, presetId, stageLanes);
}

export function setAllLanesInConfig(config: EffortConfig, stageId: EffortStageId, level: EffortLevel, view?: ViewState): EffortConfig {
    const stage = buildEffortStages(view, config).find(({ id }) => id === stageId)!;
    const effort = clampEffortForStage(stageId, level);
    const lanes = Object.fromEntries(stage.lanes.map(({ key }) => [key, effort]));
    return { preset: "custom", stages: { ...config.stages, [stageId]: { ...config.stages[stageId], ...lanes } } };
}

export function cycleStageInConfig(config: EffortConfig, stageId: EffortStageId, view?: ViewState): EffortConfig {
    const stage = buildEffortStages(view, config).find(({ id }) => id === stageId)!;
    return setAllLanesInConfig(config, stageId, cycleEffortLevel(stageId, stage.aggregate), view);
}

export function setSingleLaneInConfig(config: EffortConfig, stageId: EffortStageId, laneKey: string, level: EffortLevel): EffortConfig {
    const effort = clampEffortForStage(stageId, level);
    return { preset: "custom", stages: { ...config.stages, [stageId]: { ...config.stages[stageId], [laneKey]: effort } } };
}

export function computeEffortSummary(stages: readonly EffortStageView[]): EffortSummary {
    const efforts = stages.flatMap(({ lanes }) => lanes.map(({ effort }) => effort));
    const multiplier = effortWeightMultiplier(efforts);
    const durationMinutes = multiplier * 14;
    return {
        multiplier,
        highCount: efforts.filter((effort) => effort === "high" || effort === "max").length,
        totalLanes: efforts.length,
        durationMinutes,
        durationLabel: formatEstimatedDuration(durationMinutes),
    };
}

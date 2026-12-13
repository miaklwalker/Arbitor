export const EFFORT_LEVELS = ["low", "med", "high", "max"] as const;
export type EffortLevel = typeof EFFORT_LEVELS[number];
export type EffortPresetId = "draft" | "balanced" | "hardened";
export type EffortStageId = "design" | "spec" | "build" | "verify" | "review";

export interface EffortConfig {
    preset: EffortPresetId | "custom";
    stages: Record<EffortStageId, Record<string, EffortLevel>>;
}

export const EFFORT_LABELS = { low: "Low", med: "Med", high: "High", max: "Max" } as const;
export const EFFORT_PCT = { low: 25, med: 50, high: 75, max: 100 } as const;
export const EFFORT_COST = { low: 0.6, med: 1.0, high: 1.7, max: 2.5 } as const;
export const EFFORT_STAGE_FLOORS = {
    design: "low", spec: "low", build: "low", verify: "med", review: "low",
} as const satisfies Record<EffortStageId, EffortLevel>;

export const EFFORT_PRESETS = {
    draft: { design: "low", spec: "low", build: "low", verify: "med", review: "low" },
    balanced: { design: "med", spec: "high", build: "med", verify: "max", review: "med" },
    hardened: { design: "med", spec: "max", build: "high", verify: "max", review: "high" },
} as const satisfies Record<EffortPresetId, Record<EffortStageId, EffortLevel>>;

export const DEFAULT_EFFORT_CONFIG: EffortConfig = {
    preset: "custom",
    stages: {
        design: { Opus: "med", Hydrogen: "med", Sonnet: "low" },
        spec: { Hydrogen: "high" },
        build: { split: "high", build: "med", test: "med" },
        verify: { Opus: "max" },
        review: { Opus: "med" },
    },
};

const stageIds = Object.keys(EFFORT_STAGE_FLOORS) as EffortStageId[];

function isEffortLevel(value: unknown): value is EffortLevel {
    return EFFORT_LEVELS.some((level) => level === value);
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function clampEffortForStage(stageId: EffortStageId, level: EffortLevel): EffortLevel {
    const floor = EFFORT_STAGE_FLOORS[stageId];
    return EFFORT_LEVELS.indexOf(level) < EFFORT_LEVELS.indexOf(floor) ? floor : level;
}

export function normalizeEffortConfig(raw: unknown): EffortConfig {
    const saved = asRecord(raw);
    const preset = saved.preset === "draft" || saved.preset === "balanced" || saved.preset === "hardened"
        ? saved.preset
        : "custom";
    const stages = asRecord(saved.stages);
    const config = structuredClone(DEFAULT_EFFORT_CONFIG);
    config.preset = preset;
    for (const stageId of stageIds) {
        const defaults = config.stages[stageId];
        const savedLanes = asRecord(stages[stageId]);
        const laneKeys = new Set([...Object.keys(defaults), ...Object.keys(savedLanes)]);
        config.stages[stageId] = Object.fromEntries([...laneKeys].flatMap((laneKey) => {
            const savedLevel = savedLanes[laneKey];
            if (isEffortLevel(savedLevel)) return [[laneKey, clampEffortForStage(stageId, savedLevel)] as const];
            const fallback = defaults[laneKey];
            if (!isEffortLevel(fallback)) return [];
            const level = preset === "custom" ? fallback : EFFORT_PRESETS[preset][stageId];
            return [[laneKey, clampEffortForStage(stageId, level)] as const];
        }));
    }
    return config;
}

export function resolveStageEffort(config: EffortConfig, stageId: EffortStageId, laneKey: string): EffortLevel {
    const level = config.stages[stageId]?.[laneKey];
    const fallback = config.preset === "custom"
        ? DEFAULT_EFFORT_CONFIG.stages[stageId][laneKey]
        : EFFORT_PRESETS[config.preset][stageId];
    return clampEffortForStage(stageId, isEffortLevel(level) ? level : isEffortLevel(fallback) ? fallback : "med");
}

export function stageAggregateEffort(efforts: readonly EffortLevel[]): EffortLevel {
    const total = efforts.reduce((sum, level) => sum + EFFORT_LEVELS.indexOf(level), 0);
    return EFFORT_LEVELS[Math.round(total / efforts.length)] ?? "low";
}

export function isStageMixed(efforts: readonly EffortLevel[]): boolean {
    return new Set(efforts).size > 1;
}

export function cycleEffortLevel(stageId: EffortStageId, current: EffortLevel): EffortLevel {
    const next = EFFORT_LEVELS[EFFORT_LEVELS.indexOf(current) + 1] ?? EFFORT_STAGE_FLOORS[stageId];
    return clampEffortForStage(stageId, next);
}

export function applyPresetToConfig(
    config: EffortConfig, presetId: EffortPresetId, stageLanes: Partial<Record<EffortStageId, readonly string[]>>,
): EffortConfig {
    const stages = { ...config.stages };
    for (const stageId of stageIds) {
        const level = clampEffortForStage(stageId, EFFORT_PRESETS[presetId][stageId]);
        const keys = new Set([...Object.keys(stages[stageId]), ...(stageLanes[stageId] ?? [])]);
        stages[stageId] = Object.fromEntries([...keys].map((key) => [key, level]));
    }
    return { preset: presetId, stages };
}

export function effortWeightMultiplier(efforts: readonly EffortLevel[]): number {
    if (!efforts.length) return 1;
    return efforts.reduce((sum, level) => sum + EFFORT_COST[level], 0) / efforts.length;
}

export function formatEstimatedDuration(minutes: number): string {
    const rounded = Math.round(minutes);
    if (rounded < 60) return `~${rounded}m`;
    return `~${Math.floor(rounded / 60)}h ${rounded % 60}m`;
}

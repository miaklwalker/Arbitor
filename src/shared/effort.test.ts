import { describe, expect, it } from "vitest";
import {
    clampEffortForStage,
    cycleEffortLevel,
    DEFAULT_EFFORT_CONFIG,
    EFFORT_COST,
    EFFORT_LABELS,
    EFFORT_LEVELS,
    EFFORT_PCT,
    EFFORT_STAGE_FLOORS,
    effortWeightMultiplier,
    formatEstimatedDuration,
    isStageMixed,
    normalizeEffortConfig,
    resolveStageEffort,
    stageAggregateEffort,
    type EffortConfig,
    type EffortLevel,
} from "./effort.ts";

const defaults: EffortConfig = {
    preset: "custom",
    stages: {
        design: { Opus: "med", Hydrogen: "med", Sonnet: "low" },
        spec: { Hydrogen: "high" },
        build: { split: "high", build: "med", test: "med" },
        verify: { Opus: "max" },
        review: { Opus: "med" },
    },
};

describe("shared effort configuration", () => {
    it("defines the tiers, display values, weights, floors, and default lanes", () => {
        expect(EFFORT_LEVELS).toEqual(["low", "med", "high", "max"]);
        expect(EFFORT_LABELS).toEqual({ low: "Low", med: "Med", high: "High", max: "Max" });
        expect(EFFORT_PCT).toEqual({ low: 25, med: 50, high: 75, max: 100 });
        expect(EFFORT_COST).toEqual({ low: 0.6, med: 1, high: 1.7, max: 2.5 });
        expect(EFFORT_STAGE_FLOORS).toEqual({
            design: "low", spec: "low", build: "low", verify: "med", review: "low",
        });
        expect(DEFAULT_EFFORT_CONFIG).toEqual(defaults);
    });

    it("fills missing lanes, replaces invalid tiers, and clamps saved Verify lanes", () => {
        expect(normalizeEffortConfig(undefined)).toEqual(defaults);
        expect(normalizeEffortConfig({
            preset: "obsolete",
            stages: {
                design: { Opus: "max", Hydrogen: "turbo" },
                verify: { Opus: "low" },
            },
        })).toEqual({
            preset: "custom",
            stages: {
                ...defaults.stages,
                design: { ...defaults.stages.design, Opus: "max" },
                verify: { Opus: "med" },
            },
        });
    });

    it("resolves model lanes and Build & Test roles independently and enforces the floor", () => {
        const config: EffortConfig = {
            preset: "custom",
            stages: {
                ...defaults.stages,
                design: { Opus: "max", Hydrogen: "low" },
                build: { split: "med", build: "high", test: "low" },
                verify: { Opus: "low" },
            },
        };

        expect(resolveStageEffort(config, "design", "Opus")).toBe("max");
        expect(resolveStageEffort(config, "design", "Hydrogen")).toBe("low");
        expect(resolveStageEffort(config, "build", "split")).toBe("med");
        expect(resolveStageEffort(config, "build", "build")).toBe("high");
        expect(resolveStageEffort(config, "build", "test")).toBe("low");
        expect(resolveStageEffort(config, "verify", "Opus")).toBe("med");
        expect(clampEffortForStage("verify", "low")).toBe("med");
        expect(clampEffortForStage("verify", "max")).toBe("max");
        expect(clampEffortForStage("review", "low")).toBe("low");
    });
});

describe("stage effort signals", () => {
    it.each<{ lanes: EffortLevel[]; aggregate: EffortLevel; mixed: boolean }>([
        { lanes: ["low", "med", "med"], aggregate: "med", mixed: true },
        { lanes: ["low", "low", "med"], aggregate: "low", mixed: true },
        { lanes: ["low", "max"], aggregate: "high", mixed: true },
        { lanes: ["high", "high", "high"], aggregate: "high", mixed: false },
        { lanes: ["max"], aggregate: "max", mixed: false },
    ])("aggregates $lanes to $aggregate with mixed=$mixed", ({ lanes, aggregate, mixed }) => {
        expect(stageAggregateEffort(lanes)).toBe(aggregate);
        expect(isStageMixed(lanes)).toBe(mixed);
    });

    it("advances from the displayed aggregate and wraps to the stage floor", () => {
        expect(cycleEffortLevel("build", stageAggregateEffort(["low", "med", "med"]))).toBe("high");
        expect(EFFORT_LEVELS.map((level) => cycleEffortLevel("design", level))).toEqual(["med", "high", "max", "low"]);
        expect(cycleEffortLevel("verify", "med")).toBe("high");
        expect(cycleEffortLevel("verify", "high")).toBe("max");
        expect(cycleEffortLevel("verify", "max")).toBe("med");
    });
});

describe("effort weight multiplier", () => {
    it("averages the weight of each lane, counting repeated tiers separately", () => {
        const lanes = Object.values(defaults.stages).flatMap((stage) => Object.values(stage));
        expect(effortWeightMultiplier(lanes)).toBeCloseTo(11.5 / 9, 8);
    });

    it("uses baseline weight when there are no lanes", () => {
        expect(effortWeightMultiplier([])).toBe(1);
    });
});

describe("estimated duration", () => {
    it.each([
        [18, "~18m"],
        [59, "~59m"],
        [65, "~1h 5m"],
        [125, "~2h 5m"],
    ])("formats %i minutes as %s", (minutes, label) => {
        expect(formatEstimatedDuration(minutes)).toBe(label);
    });

    it("switches to hours at sixty minutes", () => {
        expect(formatEstimatedDuration(60)).toMatch(/^~1h(?: 0m)?$/);
    });
});

import { describe, expect, it } from "vitest";
import { NEUTRAL_WEIGHT, restingLineStyle } from "./route-weights.ts";

describe("resting line weights", () => {
    it("draws heavier learned weights thicker and brighter", () => {
        const rejected = restingLineStyle(0.4);
        const neutral = restingLineStyle(NEUTRAL_WEIGHT);
        const favoured = restingLineStyle(0.85);
        const strongest = restingLineStyle(1);
        expect(rejected.width).toBeLessThan(neutral.width);
        expect(neutral.width).toBeLessThan(favoured.width);
        expect(favoured.width).toBeLessThanOrEqual(strongest.width);
        expect(rejected.alpha).toBeLessThan(neutral.alpha);
        expect(neutral.alpha).toBeLessThan(favoured.alpha);
    });

    it("keeps the old faint guide for lines with no routing weight", () => {
        expect(restingLineStyle(undefined)).toEqual({ width: 0.7, alpha: 0.025 });
    });
});

import { describe, expect, it } from "vitest";
import { NEUTRAL_WEIGHT, restingLineStyle, WEAKEST_LINE } from "./route-weights.ts";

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

    it("never fades a rejected model's connection below an unweighted guide line", () => {
        // GPT-6.2 Sol after two No's in Design Arena sat at 0.42 and its line vanished.
        for (const weight of [0, 0.2, 0.416]) {
            const style = restingLineStyle(weight);
            expect(style).toEqual(WEAKEST_LINE);
            expect(style.width).toBeGreaterThanOrEqual(restingLineStyle(undefined).width);
            expect(style.alpha).toBeGreaterThanOrEqual(restingLineStyle(undefined).alpha);
        }
    });

    it("keeps the old faint guide for lines with no routing weight", () => {
        expect(restingLineStyle(undefined)).toEqual({ width: 0.7, alpha: 0.025 });
    });
});

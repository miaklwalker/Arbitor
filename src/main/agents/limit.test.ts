import { describe, expect, it } from "vitest";
import { isLimitReply, LIMIT } from "./runtime.ts";

describe("isLimitReply", () => {
    const agy = "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 87h3m50s.\n";
    it("spots Antigravity's quota notice delivered as a normal reply", () => {
        expect(isLimitReply(agy, 0)).toBe(true);
        expect(LIMIT.test(agy)).toBe(true);
        expect(isLimitReply("You've hit your limit · resets 3am", 0)).toBe(true);
    });
    it("leaves real answers alone", () => {
        expect(isLimitReply(agy, 2)).toBe(false);
        expect(isLimitReply("Added tests for quota rerouting: when a model's quota is exceeded the stage falls back.".repeat(8), 0)).toBe(false);
        expect(isLimitReply("Tests cover the rescan flow.", 0)).toBe(false);
        expect(isLimitReply("", 0)).toBe(false);
    });
});

import { describe, expect, it } from "vitest";
import { fallbacksFor, resetMs, verifyAllowance } from "./orchestrator.ts";

describe("fallbacksFor", () => {
    it("tries the other subscription first", () => {
        expect(fallbacksFor("Carbon")[0]).toBe("Sonnet");
        expect(fallbacksFor("Sonnet")[0]).toBe("Carbon");
        expect(fallbacksFor("Carbon")).not.toContain("Carbon");
    });
    it("never reroutes onto the verifier's Opus", () => {
        for (const key of ["Carbon", "Sonnet", "Neon", "Opus"]) expect(fallbacksFor(key)).not.toContain("Opus");
    });
});

describe("verifyAllowance", () => {
    it("is three passes per task plus the merged check", () => {
        expect(verifyAllowance(1)).toBe(4);
        expect(verifyAllowance(3)).toBe(10);
    });
});

describe("resetMs", () => {
    it("parses agy's reset hint", () => {
        expect(resetMs("Individual quota reached. Resets in 48m59s.")).toBe((48 * 60 + 59) * 1000);
        expect(resetMs("Resets in 2h5m")).toBe((2 * 60 + 5) * 60 * 1000);
    });
    it("defaults to an hour", () => {
        expect(resetMs("usage limit reached")).toBe(3600 * 1000);
    });
});

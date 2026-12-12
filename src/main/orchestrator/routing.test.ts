import { describe, expect, it } from "vitest";
import { knownPools } from "#shared/models.ts";
import { fallbacksFor, resetMs, verifyAllowance } from "./orchestrator.ts";

describe("fallbacksFor", () => {
    it("tries the other subscription first", () => {
        expect(fallbacksFor("Hydrogen")[0]).toBe("Sonnet");
        expect(fallbacksFor("Sonnet")[0]).toBe("Hydrogen");
        expect(fallbacksFor("Hydrogen")).not.toContain("Hydrogen");
    });
    it("never reroutes onto the verifier's Opus", () => {
        for (const key of ["Hydrogen", "Sonnet", "Opus"]) expect(fallbacksFor(key)).not.toContain("Opus");
    });
});

describe("GPT-6.2 Sol", () => {
    it("is a fallback like any other non-Opus model, after a different provider's", () => {
        expect(fallbacksFor("Sonnet")).toEqual(["Hydrogen", "Muse Wonder", "Muse Spark", "GPT-6.2 Sol"]);
        expect(fallbacksFor("GPT-6.2 Sol")).toEqual(["Hydrogen", "Sonnet", "Muse Wonder", "Muse Spark"]);
    });
    it("is kept in any saved stage pool", () => {
        expect(knownPools({ design: ["GPT-5.5"], spec: ["GPT-6.2 Sol"], verify: ["Opus", "GPT-6.2 Sol"] })).toEqual({ design: ["GPT-6.2 Sol"], spec: ["GPT-6.2 Sol"], verify: ["Opus", "GPT-6.2 Sol"] });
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

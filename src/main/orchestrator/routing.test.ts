import { describe, expect, it } from "vitest";
import { fallbacksFor, resetMs } from "./orchestrator.ts";

describe("fallbacksFor", () => {
    it("tries the other subscription first", () => {
        expect(fallbacksFor("Carbon").slice(0, 2)).toEqual(["Opus", "Sonnet"]);
        expect(fallbacksFor("Sonnet")[0]).toBe("Carbon");
        expect(fallbacksFor("Carbon")).not.toContain("Carbon");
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

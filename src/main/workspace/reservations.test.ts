import { describe, expect, it } from "vitest";
import { matches, normalizePattern, patternsOverlap, reservationsConflict, schedulable } from "./reservations.ts";

describe("patternsOverlap", () => {
    it.each([
        ["src/a.ts", "src/a.ts", true],
        ["src/a.ts", "src/b.ts", false],
        ["src", "src/a.ts", true],
        ["src/a.ts", "src", true],
        ["src/*.ts", "src/a.ts", true],
        ["src/*.ts", "src/a.tsx", false],
        ["src/**", "src/deep/x/y.ts", true],
        ["src/**/*.test.ts", "src/x/a.test.ts", true],
        ["src/**/*.test.ts", "src/x/a.ts", false],
        ["lib/**", "src/**", false],
        ["**", "anything/at/all", true],
        ["src/ui/*.tsx", "src/api/*.ts", false],
        ["src/*.ts", "src/a*.ts", true],
        ["./src/a.ts", "src/a.ts", true],
    ])("%s vs %s → %s", (a, b, expected) => {
        expect(patternsOverlap(a, b)).toBe(expected);
        expect(patternsOverlap(b, a)).toBe(expected);
    });
});

describe("normalizePattern", () => {
    it("refuses paths outside the repo", () => {
        expect(() => normalizePattern("../etc/passwd")).toThrow(/outside/);
        expect(() => normalizePattern("/etc/passwd")).toThrow(/outside/);
    });
    it("treats the repo root as everything", () => {
        expect(normalizePattern(".")).toBe("**");
    });
});

describe("matches", () => {
    it("matches files under a reservation", () => {
        expect(matches("src/ui/**", "src/ui/button.tsx")).toBe(true);
        expect(matches("src/ui/**", "src/api/route.ts")).toBe(false);
    });
});

describe("schedulable", () => {
    const task = (id: string, ...files: string[]) => ({ id, files });

    it("runs non-overlapping tasks together and holds back conflicts", () => {
        const queued = [task("a", "src/ui/**"), task("b", "src/api/**"), task("c", "src/ui/button.tsx")];
        expect(schedulable(queued, []).map((t) => t.id)).toEqual(["a", "b"]);
    });

    it("respects tasks already running", () => {
        expect(schedulable([task("b", "src/api/x.ts")], [task("a", "src/api/**")])).toEqual([]);
    });

    it("detects conflicts between reservation sets", () => {
        expect(reservationsConflict(["a/**", "b.ts"], ["c.ts", "b.ts"])).toBe(true);
        expect(reservationsConflict(["a/**"], ["c/**"])).toBe(false);
    });
});

import { describe, expect, it } from "vitest";
import { formatTokens, highlightParts, matchesQuery, sharePercent } from "./history-studio.ts";

describe("formatTokens", () => {
    it("shows exact integers below one thousand", () => {
        expect([0, 1, 48, 999].map(formatTokens)).toEqual(["0", "1", "48", "999"]);
    });

    it("rounds thousands to whole k units", () => {
        expect([1_000, 1_499, 1_500, 12_400, 999_000].map(formatTokens)).toEqual(["1k", "1k", "2k", "12k", "999k"]);
        expect(formatTokens(999_999)).toBe("1000k");
    });

    it("shows millions with at most two decimals and no trailing zeros", () => {
        expect([1_000_000, 1_500_000, 1_234_567, 2_000_000, 2_050_000, 10_000_000, 100_000_000].map(formatTokens))
            .toEqual(["1M", "1.5M", "1.23M", "2M", "2.05M", "10M", "100M"]);
    });
});

describe("sharePercent", () => {
    it("rounds the share to a whole percentage", () => {
        expect(sharePercent(1, 3)).toBe(33);
        expect(sharePercent(2, 3)).toBe(67);
        expect(sharePercent(0, 10)).toBe(0);
        expect(sharePercent(10, 10)).toBe(100);
    });

    it("is zero, never NaN or Infinity, when there is no total", () => {
        expect(sharePercent(0, 0)).toBe(0);
        expect(sharePercent(5, 0)).toBe(0);
        expect(sharePercent(5, -1)).toBe(0);
    });
});

describe("matchesQuery", () => {
    const fields = ["Add elapsed time", "Sample project", "merged"];

    it("matches everything for an empty or blank query, even with no fields", () => {
        expect(matchesQuery(fields, "")).toBe(true);
        expect(matchesQuery(fields, "   ")).toBe(true);
        expect(matchesQuery([], "")).toBe(true);
    });

    it("finds a case-insensitive substring in any field, ignoring surrounding spaces", () => {
        expect(matchesQuery(fields, "ELAPSED")).toBe(true);
        expect(matchesQuery(fields, "ple pro")).toBe(true);
        expect(matchesQuery(fields, "  Merg  ")).toBe(true);
        expect(matchesQuery(["GPT-6.2 Sol"], "gpt")).toBe(true);
    });

    it("rejects text that is absent or only appears by joining two fields", () => {
        expect(matchesQuery(fields, "abandoned")).toBe(false);
        expect(matchesQuery([], "a")).toBe(false);
        expect(matchesQuery(["foo", "bar"], "foobar")).toBe(false);
    });

    it("treats regex characters literally", () => {
        expect(matchesQuery(["axb"], "a.b")).toBe(false);
        expect(matchesQuery(["fix (a.b)"], "(a.b)")).toBe(true);
        expect(matchesQuery(["plain"], "[")).toBe(false);
    });

    it("tolerates missing fields", () => {
        expect(matchesQuery([null, undefined, "Opus"], "opus")).toBe(true);
        expect(matchesQuery([null, undefined], "opus")).toBe(false);
    });
});

describe("highlightParts", () => {
    /** Empty segments render nothing, so only the visible ones are compared. */
    const parts = (text: string, query: string) => highlightParts(text, query).filter((part) => part.text !== "");

    it("marks every occurrence in order and keeps the original casing", () => {
        expect(parts("Opus then opus, OPUS!", "opus")).toEqual([
            { text: "Opus", match: true },
            { text: " then ", match: false },
            { text: "opus", match: true },
            { text: ", ", match: false },
            { text: "OPUS", match: true },
            { text: "!", match: false },
        ]);
    });

    it("marks a match inside a word, using the trimmed query", () => {
        expect(parts("Add elapsed time", "  LAP ")).toEqual([
            { text: "Add e", match: false },
            { text: "lap", match: true },
            { text: "sed time", match: false },
        ]);
        expect(parts("Sonnet", "sonnet")).toEqual([{ text: "Sonnet", match: true }]);
    });

    it("returns the whole text unmarked for an empty query or no match", () => {
        for (const query of ["", "   ", "zebra"]) {
            expect(highlightParts("Add elapsed time", query)).toEqual([{ text: "Add elapsed time", match: false }]);
        }
    });

    it("treats regex characters literally", () => {
        expect(highlightParts("axb", "a.b")).toEqual([{ text: "axb", match: false }]);
        expect(parts("use (a+b) or a+b", "a+b")).toEqual([
            { text: "use (", match: false },
            { text: "a+b", match: true },
            { text: ") or ", match: false },
            { text: "a+b", match: true },
        ]);
        expect(parts("list[0]", "[")).toEqual([
            { text: "list", match: false },
            { text: "[", match: true },
            { text: "0]", match: false },
        ]);
    });

    it("marks nothing in empty text", () => {
        for (const query of ["", "a"]) {
            const result = highlightParts("", query);
            expect(result.length).toBeLessThanOrEqual(1);
            expect(result.every((part) => part.text === "" && !part.match)).toBe(true);
        }
    });
});

import { describe, expect, it } from "vitest";
import { blind, defaultDecision, evidenceRefs, type ProxyAnswer, type ProxyEvidence, type ProxyRequest, proxyPrompt, resolveProxyAnswer, scoreTasteTest } from "./proxy.ts";

const evidence: ProxyEvidence = {
    notes: ["Prefer roomy cards over dense tables."],
    loved: [{ name: "Airy list", pitch: "Lots of whitespace", note: null }],
    past: [{ kind: "lock-behavior", data: { chose: "Close" } }],
};

const design: ProxyRequest = {
    site: "design", request: "Show runs",
    prototypes: [
        { id: "a1", name: "Dense table", pitch: "Everything at once", html: "<table/>" },
        { id: "b2", name: "Roomy cards", pitch: "One run per card", html: "<div/>" },
    ],
};

function answer(overrides: Partial<ProxyAnswer>): ProxyAnswer {
    return { choice: "", rejected: [], verdicts: [], chips: [], cited: [], confidence: 0.8, rationale: "Because.", uncovered: false, ...overrides };
}

describe("resolveProxyAnswer", () => {
    it("keeps a choice backed by listed evidence, with the evidence as text", () => {
        const decision = resolveProxyAnswer(design, evidence, answer({ choice: "b2", rejected: ["a1", "b2", "zz"], cited: ["n1", "L1", "Q9"] }));
        expect(decision).toMatchObject({ choice: "b2", rejected: ["a1"], uncovered: false, confidence: 0.8 });
        expect(decision.cited).toEqual(["Prefer roomy cards over dense tables.", "Loved prototype \"Airy list\": Lots of whitespace"]);
    });

    it("takes the default when the proxy cites nothing it was shown", () => {
        expect(resolveProxyAnswer(design, evidence, answer({ choice: "b2", cited: ["N7"] }))).toMatchObject({ choice: "a1", uncovered: true, cited: [], confidence: 0 });
        expect(resolveProxyAnswer(design, evidence, answer({ choice: "b2", cited: ["N1"], uncovered: true }))).toMatchObject({ choice: "a1", uncovered: true });
    });

    it("takes the default when the choice names nothing offered, or the proxy was unavailable", () => {
        expect(resolveProxyAnswer(design, evidence, answer({ choice: "nope", cited: ["N1"] }))).toMatchObject({ choice: "a1", uncovered: true });
        expect(resolveProxyAnswer(design, evidence, undefined)).toMatchObject({ choice: "a1", uncovered: true });
    });

    it("gives every behavior item a verdict, agree when the proxy skipped one", () => {
        const request: ProxyRequest = { site: "behavior", request: "x", protoName: "p", items: [{ id: "b1", title: "One", description: "" }, { id: "b2", title: "Two", description: "" }] };
        const decision = resolveProxyAnswer(request, evidence, answer({ choice: "triage", cited: ["P1"], verdicts: [{ id: "b2", verdict: "wrong", note: " no " }, { id: "x", verdict: "important", note: "" }] }));
        expect(decision.verdicts).toEqual([{ id: "b1", verdict: "agree" }, { id: "b2", verdict: "wrong", note: "no" }]);
        expect(defaultDecision(request, "").verdicts.map(({ verdict }) => verdict)).toEqual(["agree", "agree"]);
    });

    it("matches a question's choices exactly, and answers an open question in words", () => {
        const choices: ProxyRequest = { site: "question", request: "x", question: "Pick", choices: ["Option 1", "Option 2"] };
        expect(resolveProxyAnswer(choices, evidence, answer({ choice: "option 2", cited: ["N1"] })).choice).toBe("Option 2");
        expect(resolveProxyAnswer(choices, evidence, answer({ choice: "Option 3", cited: ["N1"] }))).toMatchObject({ choice: "Option 1", uncovered: true });
        const open: ProxyRequest = { site: "question", request: "x", question: "Dark mode?" };
        expect(resolveProxyAnswer(open, evidence, answer({ choice: "Yes, follow the system", cited: ["N1"] })).choice).toBe("Yes, follow the system");
        expect(defaultDecision(open, "").choice).toBe("No stated preference; use your judgment.");
    });

    it("only sends back from Review when allowed and it says what to change", () => {
        const review = (sendBackAllowed: boolean): ProxyRequest => ({ site: "review", request: "x", spec: "", summary: "", diff: "", protoName: "", chips: [], sendBackAllowed });
        expect(resolveProxyAnswer(review(true), evidence, answer({ choice: "sendBack", chips: ["More air"], cited: ["N1"] }))).toMatchObject({ choice: "sendBack", chips: ["More air"] });
        expect(resolveProxyAnswer(review(true), evidence, answer({ choice: "sendBack", chips: [], cited: ["N1"] }))).toMatchObject({ choice: "pass", chips: [] });
        expect(resolveProxyAnswer(review(false), evidence, answer({ choice: "sendBack", chips: ["More air"], cited: ["N1"] }))).toMatchObject({ choice: "pass", chips: [] });
    });

    it("clamps confidence to 0..1", () => {
        expect(resolveProxyAnswer(design, evidence, answer({ choice: "b2", cited: ["N1"], confidence: 3 })).confidence).toBe(1);
    });
});

describe("proxyPrompt", () => {
    it("lists the evidence refs and never mentions models", () => {
        const { prompt } = proxyPrompt(design, evidence);
        const body = JSON.parse(prompt);
        expect(body.evidence.map(({ ref }: { ref: string }) => ref)).toEqual(["N1", "L1", "P1"]);
        expect(prompt).not.toContain("modelKey");
        expect(JSON.parse(proxyPrompt(design, { notes: [], loved: [], past: [] }).prompt).evidence).toMatch(/none/);
    });

    it("numbers refs in order", () => {
        expect(evidenceRefs({ notes: ["a", "b"], loved: [], past: [{ kind: "k", data: 1 }] }).map(({ ref }) => ref)).toEqual(["N1", "N2", "P1"]);
    });
});

describe("blind", () => {
    it("drops model keys at any depth", () => {
        expect(blind({ modelKey: "Opus", shown: [{ id: "a", modelKey: "Sonnet" }], name: "x" })).toEqual({ shown: [{ id: "a" }], name: "x" });
    });
});

describe("scoreTasteTest", () => {
    it("scores agreement and calibration over agree/disagree, coverage over everything scored", () => {
        const scores = scoreTasteTest([
            { scored: true, uncovered: false, confidence: 1, verdict: "agree" },
            { scored: true, uncovered: false, confidence: 1, verdict: "disagree" },
            { scored: true, uncovered: true, confidence: 0, verdict: "unsure" },
            { scored: true, uncovered: true, confidence: 0, verdict: null },
            { scored: false, uncovered: false, confidence: 0, verdict: null },
        ]);
        expect(scores).toEqual({ agreement: 0.5, coverage: 0.5, calibration: 0.5, graded: 3, total: 4 });
    });

    it("has nothing to say before any grading", () => {
        expect(scoreTasteTest([])).toEqual({ agreement: null, coverage: null, calibration: null, graded: 0, total: 0 });
    });
});

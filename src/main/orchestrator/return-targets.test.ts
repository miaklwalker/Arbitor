import { describe, expect, it } from "vitest";
import { formatTargetsForPrompt, resolveTargetNode, routeVerifyFindings, type TargetFeatureInput, upstreamTargets } from "./return-targets.ts";

const sampleFeature: TargetFeatureInput = {
    designModels: ["Opus", "Carbon"],
    prototypes: [
        { id: "p1", tag: "01", name: "Minimal Grid", pitch: "Clean", html: "<div/>", modelKey: "Opus" },
        { id: "p2", tag: "02", name: "Split Drawer", pitch: "Fast", html: "<div/>", modelKey: "Carbon" },
    ],
    pickedProtoId: "p2",
    specModel: "Carbon",
    tasks: [
        { id: "t1", title: "API store", files: ["src/api.ts"], testFiles: ["src/api.test.ts"], buildModel: "Sonnet", testModel: "Carbon" },
        { id: "t2", title: "Modal UI", files: ["src/ui.tsx"], testFiles: ["src/ui.test.tsx"], buildModel: "Sonnet", testModel: "Carbon" },
    ],
};

describe("upstreamTargets", () => {
    it("lists design nodes only for spec stage", () => {
        const targets = upstreamTargets(sampleFeature, "spec");
        expect(targets.map((t) => t.nodeId)).toEqual(["d_opus", "d_carbon"]);
        expect(targets[1]?.description).toContain('[chosen: "Split Drawer"]');
    });

    it("lists design and spec nodes for split stage", () => {
        const targets = upstreamTargets(sampleFeature, "split");
        expect(targets.map((t) => t.nodeId)).toEqual(["d_opus", "d_carbon", "s_carbon"]);
    });

    it("lists all parallel task nodes plus spec and design for merged verify", () => {
        const targets = upstreamTargets(sampleFeature, "verify");
        expect(targets.map((t) => t.nodeId)).toEqual([
            "d_opus",
            "d_carbon",
            "s_carbon",
            "p_code_t1",
            "p_test_t1",
            "p_code_t2",
            "p_test_t2",
        ]);
    });

    it("scopes parallel nodes to a single task when onlyTaskId is set", () => {
        const targets = upstreamTargets(sampleFeature, "verify", "t2");
        expect(targets.map((t) => t.nodeId)).toEqual(["d_opus", "d_carbon", "s_carbon", "p_code_t2", "p_test_t2"]);
    });

    it("formats targets clearly for prompts", () => {
        const text = formatTargetsForPrompt(upstreamTargets(sampleFeature, "verify"));
        expect(text).toContain("p_test_t1 (parallel · test)");
        expect(text).toContain("d_carbon (design)");
    });
});

describe("resolveTargetNode", () => {
    it("matches case-insensitively and ignores unknown ids", () => {
        const targets = upstreamTargets(sampleFeature, "verify");
        expect(resolveTargetNode("P_Test_T1", targets)?.nodeId).toBe("p_test_t1");
        expect(resolveTargetNode("d_unknown", targets)).toBeUndefined();
        expect(resolveTargetNode(undefined, targets)).toBeUndefined();
    });
});

describe("routeVerifyFindings", () => {
    it("routes a single test finding to only that test node in a multi-task stage", () => {
        const targets = upstreamTargets(sampleFeature, "verify");
        const routed = routeVerifyFindings([{ fault: "test", nodeId: "p_test_t1", note: "Missing empty-input assertion" }], targets);
        expect(routed.designTargets).toEqual([]);
        expect(routed.specTargets).toEqual([]);
        expect(routed.specGaps).toEqual([]);
        expect([...routed.parallelNotes.entries()]).toEqual([["p_test_t1", ["Missing empty-input assertion"]]]);
    });

    it("routes a UI code finding to only that UI node in a multi-task stage", () => {
        const targets = upstreamTargets(sampleFeature, "verify");
        const routed = routeVerifyFindings([{ fault: "code", nodeId: "p_code_t2", note: "Modal button lacks focus ring" }], targets);
        expect([...routed.parallelNotes.entries()]).toEqual([["p_code_t2", ["Modal button lacks focus ring"]]]);
    });

    it("routes a design finding to a single design node even with multiple design nodes", () => {
        const targets = upstreamTargets(sampleFeature, "verify");
        const routed = routeVerifyFindings([{ fault: "design", nodeId: "d_carbon", note: "Layout is cramped" }], targets);
        expect(routed.designTargets).toEqual([{ nodeId: "d_carbon", modelKey: "Carbon", notes: ["Layout is cramped"] }]);
        expect(routed.parallelNotes.size).toBe(0);
    });

    it("routes a spec finding with s_* nodeId to the spec node instead of asking the developer", () => {
        const targets = upstreamTargets(sampleFeature, "verify");
        const routed = routeVerifyFindings([{ fault: "spec", nodeId: "s_carbon", note: "Clarify keyboard shortcut edge cases" }], targets);
        expect(routed.specTargets).toEqual([{ nodeId: "s_carbon", modelKey: "Carbon", notes: ["Clarify keyboard shortcut edge cases"] }]);
        expect(routed.specGaps).toEqual([]);
    });

    it("keeps developer spec-gap questions when fault is spec without a nodeId", () => {
        const targets = upstreamTargets(sampleFeature, "verify", "t1");
        const routed = routeVerifyFindings([{ fault: "spec", note: "Should Esc save or discard?" }], targets, { defaultTaskId: "t1" });
        expect(routed.specTargets).toEqual([]);
        expect(routed.specGaps).toEqual(["Should Esc save or discard?"]);
    });
});

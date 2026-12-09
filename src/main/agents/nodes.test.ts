import { describe, expect, it } from "vitest";
import { nodeForRole, nodesToShow } from "./nodes.ts";

describe("nodeForRole", () => {
    it("maps roles to canvas nodes", () => {
        expect(nodeForRole("design:Opus", "Opus")).toBe("d_opus");
        expect(nodeForRole("behavior", "Sonnet")).toBe("s_sonnet");
        expect(nodeForRole("split", "Opus")).toBe("p_split");
        expect(nodeForRole("build:t2", "Sonnet")).toBe("p_code_t2");
        expect(nodeForRole("test:t1", "Hydrogen")).toBe("p_test_t1");
        expect(nodeForRole("verify:t1", "Opus")).toBe("v_opus");
        expect(nodeForRole("verify:feature", "Opus")).toBe("v_opus");
    });
    it("shows the split planner under Build & Test nodes", () => {
        expect(nodesToShow("p_code_t1")).toEqual(["p_split", "p_code_t1"]);
        expect(nodesToShow("d_opus")).toEqual(["d_opus"]);
    });
});

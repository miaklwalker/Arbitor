import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../db/client.ts";
import { createFlowStore, validateFlowDraft } from "./index.ts";

const agent = (id: string, inputs: unknown[] = []) => ({ kind: "agent", id, title: "T", role: "R", instructions: "I", output: "O", inputs });
const user = (id: string) => ({ kind: "user", id, title: "T", question: "Q?", inputs: [] });
const flow = (...stages: unknown[]) => ({ name: "N", description: "D", stages });
const ref = (stageId: string) => ({ kind: "stage", stageId });

describe("validateFlowDraft", () => {
    it("trims strings and drops unknown properties", () => {
        const clean = validateFlowDraft({ ...flow({ ...agent("a"), tools: ["Bash"] }), name: "  N  ", permissions: "all" });
        expect(clean).toEqual(flow(agent("a")));
    });

    it.each([
        ["not an object", "nope"],
        ["no stages", flow()],
        ["too many stages", flow(...Array.from({ length: 13 }, (_, i) => agent(`s${i}`)))],
        ["blank name", { ...flow(agent("a")), name: " " }],
        ["blank instructions", flow({ ...agent("a"), instructions: "" })],
        ["oversized instructions", flow({ ...agent("a"), instructions: "x".repeat(8_001) })],
        ["oversized draft", flow(...Array.from({ length: 12 }, (_, i) => ({ ...agent(`s${i}`), instructions: "x".repeat(8_000) })))],
        ["unsafe id", flow(agent("__proto__"))],
        ["duplicate id", flow(agent("a"), agent("a"))],
        ["missing reference", flow(agent("a", [ref("zzz")]))],
        ["self reference", flow(agent("a", [ref("a")]))],
        ["forward reference", flow(agent("a", [ref("b")]), agent("b"))],
        ["repeated input", flow(agent("a", [{ kind: "request" }, { kind: "request" }]))],
        ["unsupported stage kind", flow({ ...agent("a"), kind: "shell" })],
        ["unsupported input kind", flow(agent("a", [{ kind: "file" }]))],
        ["user stage last", flow(agent("a"), user("b"))],
    ])("rejects %s", (_name, value) => {
        expect(() => validateFlowDraft(value)).toThrow(expect.objectContaining({ name: "FlowValidationError" }));
    });

    it("stores nothing for an invalid approval", () => {
        const store = createFlowStore(openDb(":memory:", path.resolve("drizzle")));
        expect(() => store.approve(flow(user("a")))).toThrow("last stage");
        expect(() => store.approve(flow(agent("a")), { flowId: "custom:none" })).toThrow("not found");
        expect(store.listFlows()).toEqual([]);
    });
});

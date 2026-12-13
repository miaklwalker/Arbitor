import { expect, it } from "vitest";
import { MAIN_FLOW_DRAFT } from "#shared/main-flow.ts";
import { insertionDetails } from "./FlowSuggestion.tsx";

it("describes the proposed location and reserves direct approval for insertions alone", () => {
    const proposed = structuredClone(MAIN_FLOW_DRAFT);
    const stage = { kind: "user" as const, id: "audit", title: "Audit", question: "Ready?", inputs: [] };
    proposed.stages.splice(3, 0, stage);
    expect(insertionDetails(MAIN_FLOW_DRAFT, proposed)).toEqual({
        standalone: true, additions: [{ stage, position: "Between Build & Test and Verify" }],
    });
    proposed.stages.shift();
    expect(insertionDetails(MAIN_FLOW_DRAFT, proposed).standalone).toBe(false);
});

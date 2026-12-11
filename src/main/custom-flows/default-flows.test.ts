import path from "node:path";
import { expect, it } from "vitest";
import { validateCustomFlowDraft } from "#shared/custom-flow-validate.ts";
import { openDb } from "../db/client.ts";
import { BODY_COPY_FLOW, BRAINSTORM_FLOW, createCustomFlowRunner, createCustomFlowStore, DEFAULT_FLOWS, finalMarkdown } from "./index.ts";

it("ships valid default flows that use every kind of stage", () => {
    for (const { draft } of DEFAULT_FLOWS) expect(validateCustomFlowDraft(draft)).toEqual(draft);
    const kinds = new Set(DEFAULT_FLOWS.flatMap(({ draft }) => draft.stages.map(({ kind }) => kind)));
    expect([...kinds].sort()).toEqual(["agent", "arena", "check", "split", "user"]);
});

it("stores a default flow once and keeps its evolved version after that", () => {
    const store = createCustomFlowStore(openDb(":memory:", path.resolve("drizzle")));
    const first = store.ensure("custom:brainstorm", BRAINSTORM_FLOW);
    const evolved = store.approve({ ...BRAINSTORM_FLOW, name: "Brainstorm, evolved" }, { flowId: first.flowId });
    expect(store.ensure("custom:brainstorm", BRAINSTORM_FLOW).versionId).toBe(evolved.versionId);
});

it("runs the Brainstorm flow end to end: arena pick, two monks in parallel, judge, your verdict, decision", async () => {
    const store = createCustomFlowStore(openDb(":memory:", path.resolve("drizzle")));
    const { flowId } = store.ensure("custom:brainstorm", BRAINSTORM_FLOW);
    const seen: string[] = [];
    const runner = createCustomFlowRunner({
        store,
        execute: async (call) => {
            seen.push(`${call.stageId}${call.slot ? `#${call.slot.lane ?? call.slot.index}` : ""}`);
            return { markdown: `${call.stageId} ${call.slot?.lane ?? call.slot?.index ?? ""}`, modelKey: "Sonnet" };
        },
    });
    let run = await runner.start({ flowId, request: "Our onboarding loses half its users on day one." });
    expect(seen).toEqual(["solutions#0", "solutions#1", "solutions#2"]);
    run = (await runner.answer(run.id, runner.prompt(run.id)!.promptId, "Option 3")).run;
    expect(seen.slice(3)).toEqual(["monks#believer", "monks#heretic", "judge"]);
    const verdict = runner.prompt(run.id)!;
    expect(verdict.card?.choices).toContain("The Heretic's case");
    run = (await runner.answer(run.id, verdict.promptId, "The Heretic's case")).run;
    expect(finalMarkdown(run)).toBe("decision");
});

it("gates the Body copy rewrite with the copy chief", () => {
    const chief = BODY_COPY_FLOW.stages.find(({ id }) => id === "chief");
    expect(chief).toMatchObject({ kind: "check", sendBackTo: "rewrite" });
});

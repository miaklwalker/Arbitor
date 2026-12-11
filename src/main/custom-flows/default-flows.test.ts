import path from "node:path";
import { expect, it } from "vitest";
import { validateFlowDraft } from "#shared/custom-flow-validate.ts";
import { openDb } from "../db/client.ts";
import { BODY_COPY_FLOW, BRAINSTORM_FLOW, createCustomFlowRunner, createFlowStore, DEFAULT_FLOWS, finalMarkdown } from "./index.ts";
import { asker } from "./test-asker.ts";

it("ships valid default flows that use every kind of stage", () => {
    for (const { draft } of DEFAULT_FLOWS) expect(validateFlowDraft(draft)).toEqual(draft);
    const kinds = new Set(DEFAULT_FLOWS.flatMap(({ draft }) => draft.stages.map(({ kind }) => kind)));
    expect([...kinds].sort()).toEqual(["agent", "arena", "check", "split", "user"]);
});

it("stores a default flow once and keeps its evolved version after that", () => {
    const store = createFlowStore(openDb(":memory:", path.resolve("drizzle")));
    const first = store.ensure("custom:brainstorm", BRAINSTORM_FLOW);
    const evolved = store.approve({ ...BRAINSTORM_FLOW, name: "Brainstorm, evolved" }, { flowId: first.flowId });
    expect(store.ensure("custom:brainstorm", BRAINSTORM_FLOW).versionId).toBe(evolved.versionId);
});

it("runs the Brainstorm flow end to end: arena pick, two monks in parallel, judge, your verdict, decision", async () => {
    const store = createFlowStore(openDb(":memory:", path.resolve("drizzle")));
    const { flowId } = store.ensure("custom:brainstorm", BRAINSTORM_FLOW);
    const seen: string[] = [];
    const questions = asker();
    const runner = createCustomFlowRunner({
        store,
        ask: questions.ask,
        execute: async (call) => {
            seen.push(`${call.stageId}${call.slot ? `#${call.slot.lane ?? call.slot.index}` : ""}`);
            return { markdown: `${call.stageId} ${call.slot?.lane ?? call.slot?.index ?? ""}`, modelKey: "Sonnet" };
        },
    });
    const done = runner.start({ flowId, request: "Our onboarding loses half its users on day one." });
    (await questions.until(1)).answer("Option 3");
    expect(seen).toEqual(["solutions#0", "solutions#1", "solutions#2"]);
    const verdict = await questions.until(2);
    expect(seen.slice(3)).toEqual(["monks#believer", "monks#heretic", "judge"]);
    expect(verdict.card?.choices).toContain("The Heretic's case");
    verdict.answer("The Heretic's case");
    expect(finalMarkdown(await done)).toBe("decision");
});

it("gates the Body copy rewrite with the copy chief", () => {
    const chief = BODY_COPY_FLOW.stages.find(({ id }) => id === "chief");
    expect(chief).toMatchObject({ kind: "check", sendBackTo: "rewrite" });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { splitPatch } from "./diff-view.ts";
import { MAIN_FLOW_STAGES, runCanvasFlow } from "./main-flow-canvas.ts";
import { ModalBody } from "./modal.tsx";
import { cards, createSession, positions } from "./simulator.ts";
import { insertionDetails } from "./custom-flows/FlowSuggestion.tsx";
import { MAIN_FLOW_ID } from "#shared/main-flow.ts";

it.each(positions)("waits for approval, then inserts after $key on the UI Build graph", async ({ key }) => {
    const session = createSession({ after: key }, vi.fn());
    const before = session.view;
    const { draft, suggestion } = await session.bridge.flowEditSource(MAIN_FLOW_ID);
    expect(insertionDetails(draft!, suggestion!.draft).standalone).toBe(true);
    expect(before.flowGraph?.stages).toHaveLength(5);
    await session.bridge.flowSave(suggestion!.draft, MAIN_FLOW_ID);
    const view = session.view;
    const ids: string[] = MAIN_FLOW_STAGES.map(stage => stage.key);
    ids.splice(ids.indexOf(key) + 1, 0, "custom-flow:accessibility");
    expect(runCanvasFlow(view, view.lit, view.flowGraph).columns.map(c => c.id)).toEqual(ids);
    expect(view.flows[0]?.suggested).toBe(false);
    expect(before.flowGraph?.stages).toHaveLength(5);
});

it("dismisses locally and rejects impossible positions", async () => {
    expect(() => createSession({ after: "review" }, vi.fn())).toThrow();
    const { bridge } = createSession({ after: "parallel" }, vi.fn());
    await bridge.act({ type: "customFlow.dismissSuggestion", flowId: MAIN_FLOW_ID });
    const source = await bridge.flowEditSource(MAIN_FLOW_ID);
    expect(source.suggestion).toBeUndefined();
    expect(source.draft?.stages).toHaveLength(5);
});

it("carries decisions into review, reflection and reset without Electron", async () => {
    const session = createSession({ card: "Verify failure" }, vi.fn());
    const { act } = session.bridge;
    await act({ type: "sendBack", target: "design", chips: [], text: "Try again" });
    expect(session.view.stage).toBe("design");
    await act({ type: "pickPrototype", id: "1" });
    expect(session.view.modal).toMatchObject({ kind: "behaviorAnswers", protoName: "Favorites" });
    await act({ type: "submitBehaviorAnswers", answers: [] });
    expect(session.view.modal).toMatchObject({ kind: "review", protoName: "Favorites" });
    await act({ type: "pass" });
    expect(session.view.modal).toMatchObject({ passed: true });
    await act({ type: "reflect", choice: null });
    expect(session.view.modal).toMatchObject({ reflection: "none" });
    await act({ type: "reset" });
    expect(session.view.stage).toBe("idea");
    expect(cards["Final Review"].passed).toBe(false);
});

it("renders real scenario cards without a bridge and includes a local preview and matching patch", () => {
    const render = (modal: typeof cards[keyof typeof cards]) =>
        renderToStaticMarkup(createElement(ModalBody, { modal, permission: null, specGap: null, act: vi.fn() }));
    const review = cards["Final Review"];
    const html = render(review);
    expect(html).toContain(review.request);
    expect(html).toContain("verified by");
    expect(html).toContain("data:text/html");
    expect(splitPatch(review.diff.patch).get(review.diff.files[0]!.path)).toContain("togglePin");
    expect(render(cards.Design)).toContain("Design Arena");
    expect(render(cards.Behavior)).toContain("Pin toggle");
    expect(render(cards["Verify failure"])).toContain("Verify found a regression");
});

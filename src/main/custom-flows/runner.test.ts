import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FlowDraft, CustomFlowRun, FlowStage } from "#shared/custom-flows.ts";
import { openDb } from "../db/client.ts";
import { type CustomFlowAgentCall, type CustomFlowAgentExecutor, createCustomFlowRunner, createFlowStore } from "./index.ts";
import { asker } from "./test-asker.ts";

const step = (id: string, inputs: FlowStage["inputs"] = [{ kind: "request" }]): FlowStage =>
    ({ kind: "agent", id, title: id, role: "Writer", instructions: "Do it.", output: "Text", inputs });
const ask: FlowStage = { kind: "user", id: "ask", title: "Ask", question: "Ready?", inputs: [] };
const draft = (...stages: FlowStage[]): FlowDraft => ({ name: "Test", description: "Test flow", stages });

/** An executor whose calls settle only when the test says so. */
function held() {
    const calls: Array<{ call: CustomFlowAgentCall; finish(markdown?: string): void; fail(error: Error): void }> = [];
    const execute: CustomFlowAgentExecutor = (call) => new Promise((resolve, reject) => {
        calls.push({ call, finish: (markdown = `# ${call.stageId}`) => resolve({ markdown, modelKey: "Sonnet" }), fail: reject });
    });
    return { calls, execute };
}

function setup(flow: FlowDraft) {
    const store = createFlowStore(openDb(":memory:", path.resolve("drizzle")));
    const { flowId } = store.approve(flow);
    const agent = held();
    const changes: CustomFlowRun[] = [];
    const questions = asker();
    const runner = createCustomFlowRunner({ store, execute: agent.execute, ask: questions.ask, onChange: (run) => changes.push(run) });
    return { store, runner, agent, changes, questions, input: { flowId, request: "Request" } };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("custom flow runner", () => {
    it("shares one execution between overlapping resume calls", async () => {
        const { runner, agent, input } = setup(draft(step("a"), step("b")));
        const run = runner.create(input);
        const first = runner.resume(run.id);
        const second = runner.resume(run.id);
        await tick();
        expect(agent.calls).toHaveLength(1);
        agent.calls[0]!.finish();
        await tick();
        const third = runner.resume(run.id);
        await tick();
        expect(agent.calls).toHaveLength(2);
        agent.calls[1]!.finish();
        const results = await Promise.all([first, second, third]);
        expect(results.map((r) => r.state.kind)).toEqual(["completed", "completed", "completed"]);
    });

    it("asks through the host, and a resume while it waits joins the run instead of asking twice", async () => {
        const { runner, agent, questions, input } = setup(draft(ask, step("a")));
        const run = runner.create(input);
        const done = runner.resume(run.id);
        const question = await questions.until(1);
        const joined = runner.resume(run.id);
        await tick();
        expect(questions.asked).toHaveLength(1);
        question.answer("Yes");
        await tick();
        expect(agent.calls).toHaveLength(1);
        agent.calls[0]!.finish();
        expect((await done).state.kind).toBe("completed");
        expect((await joined).outputs.ask).toEqual({ kind: "user", answer: "Yes" });
        expect(agent.calls).toHaveLength(1);
    });

    it("keeps earlier outputs after a failure and retries only the current stage", async () => {
        const { runner, agent, input } = setup(draft(step("a"), step("b")));
        const done = runner.start(input);
        await tick();
        agent.calls[0]!.finish();
        await tick();
        agent.calls[1]!.fail(new Error("model unavailable"));
        const paused = await done;
        expect(paused.state).toEqual({ kind: "paused", stageId: "b", reason: "model unavailable" });
        expect(Object.keys(paused.outputs)).toEqual(["a"]);

        const retry = runner.resume(paused.id);
        await tick();
        expect(agent.calls.map((c) => c.call.stageId)).toEqual(["a", "b", "b"]);
        agent.calls[2]!.finish();
        expect((await retry).state.kind).toBe("completed");
    });

    it("pauses on abort, drops the late result and can run the stage again", async () => {
        const { store, runner, agent, input, changes } = setup(draft(step("a")));
        const run = runner.create(input);
        const stopped = runner.resume(run.id);
        await tick();
        expect(runner.abort(run.id).state.kind).toBe("paused");
        expect(agent.calls[0]!.call.signal.aborted).toBe(true);
        expect((await stopped).state.kind).toBe("paused");

        const again = runner.resume(run.id);
        await tick();
        agent.calls[0]!.finish("# late");
        await tick();
        expect(store.getRun(run.id)!.outputs).toEqual({});
        agent.calls[1]!.finish("# fresh");
        expect((await again).outputs.a).toMatchObject({ markdown: "# fresh" });
        // Created, stopped, resumed, its output saved, then finished.
        expect(changes.map((r) => r.state.kind)).toEqual(["running", "paused", "running", "running", "completed"]);
    });

    it("reruns an uncommitted stage after the process goes away", async () => {
        const { store, runner, agent, input } = setup(draft(step("a")));
        const run = runner.create(input);
        const lost = runner.resume(run.id);
        await tick();
        runner.dispose();
        await lost;
        expect(store.listRuns({ state: "running" }).map((r) => r.id)).toEqual([run.id]);

        const next = held();
        const done = createCustomFlowRunner({ store, execute: next.execute, ask: asker().ask }).resume(run.id);
        await tick();
        expect(next.calls.map((c) => c.call.stageId)).toEqual(["a"]);
        next.calls[0]!.finish();
        expect((await done).state.kind).toBe("completed");
    });

    it("pauses instead of committing blank output", async () => {
        const { runner, agent, input } = setup(draft(step("a")));
        const done = runner.start(input);
        await tick();
        agent.calls[0]!.finish("  ");
        const run = await done;
        expect(run.state).toMatchObject({ kind: "paused", reason: "agent output: must not be blank" });
        expect(run.outputs).toEqual({});
    });

    it("does not confuse object property names with saved outputs", async () => {
        const { runner, agent, input } = setup(draft(step("constructor"), step("b", [{ kind: "stage", stageId: "constructor" }])));
        const done = runner.start(input);
        await tick();
        agent.calls[0]!.finish("# one");
        await tick();
        expect(agent.calls[1]!.call.inputs[0]!.text).toBe("# one");
        agent.calls[1]!.finish();
        await done;
    });

    it("rejects unknown flows, runs and blank requests", async () => {
        const { store, runner, input } = setup(draft(step("a")));
        expect(() => runner.create({ ...input, flowId: "custom:none" })).toThrow("not found");
        expect(() => runner.create({ ...input, request: " " })).toThrow("blank");
        await expect(runner.resume("none")).rejects.toThrow("not found");
        expect(store.listRuns()).toEqual([]);
    });
});

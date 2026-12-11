import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowDraft } from "#shared/custom-flows.ts";
import { openDb } from "../db/client.ts";
import { type CustomFlowAgentCall, type CustomFlowAgentExecutor, createCustomFlowRunner, createFlowStore, finalMarkdown } from "./index.ts";
import { asker } from "./test-asker.ts";

const websiteCopy: FlowDraft = {
    name: "Website body copy",
    description: "Brief, draft, your feedback, then a polished page.",
    stages: [
        { kind: "agent", id: "brief", title: "Rough content", role: "Organizer", instructions: "Organize the brief and flag gaps.", output: "Content brief", inputs: [{ kind: "request" }] },
        { kind: "agent", id: "draft", title: "First draft", role: "Writer", instructions: "Write the first pass.", output: "Draft copy", inputs: [{ kind: "request" }, { kind: "stage", stageId: "brief" }] },
        { kind: "user", id: "feedback", title: "User feedback", question: "What should change?", inputs: [{ kind: "stage", stageId: "draft" }] },
        { kind: "agent", id: "polish", title: "Final polish", role: "Editor", instructions: "Revise using the feedback.", output: "Final copy in Markdown", inputs: [{ kind: "stage", stageId: "draft" }, { kind: "stage", stageId: "feedback" }] },
    ],
};

function agent() {
    const calls: CustomFlowAgentCall[] = [];
    const execute: CustomFlowAgentExecutor = async (call) => {
        calls.push(call);
        return { markdown: `# ${call.stageId}`, modelKey: "Sonnet" };
    };
    return { calls, execute };
}

const dirs: string[] = [];
afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempFile() {
    const dir = await mkdtemp(path.join(tmpdir(), "arbiter-custom-flows-"));
    dirs.push(dir);
    return path.join(dir, "arbiter.sqlite");
}

const open = (file: string) => createFlowStore(openDb(file, path.resolve("drizzle")));

describe("website copy flow", () => {
    it("runs end to end and resumes after feedback without repeating completed stages", async () => {
        const file = await tempFile();
        const first = agent();
        const store = open(file);
        const version = store.approve(websiteCopy);
        expect(version.flowId).toMatch(/^custom:/);
        expect(store.listRuns()).toEqual([]);

        const questions = asker();
        const runner = createCustomFlowRunner({ store, execute: first.execute, ask: questions.ask });
        const started = runner.start({ flowId: version.flowId, request: "Copy for a bakery site" });
        const question = await questions.until(1);
        expect(first.calls.map((c) => c.stageId)).toEqual(["brief", "draft"]);
        expect(first.calls[0]!.inputs).toEqual([{ source: { kind: "request" }, label: "Original request", text: "Copy for a bakery site" }]);
        expect(first.calls[1]!.inputs.map((i) => i.text)).toEqual(["Copy for a bakery site", "# brief"]);
        expect(question).toMatchObject({ question: "What should change?", inputs: [{ label: "First draft", text: "# draft" }] });
        // A newer version must not change what this run does.
        store.approve({ ...websiteCopy, stages: [{ ...websiteCopy.stages[0]!, instructions: "Something else" }] }, { flowId: version.flowId });

        // Quit while it waits: the question is withdrawn and the run stays on the feedback stage.
        runner.dispose();
        const waiting = await started;
        expect(waiting.state).toEqual({ kind: "running", stageId: "feedback" });

        // Restart: a new database handle, store, runner and agent. It asks again; nothing finished runs twice.
        const second = agent();
        const reopened = open(file);
        const again = asker();
        const restarted = createCustomFlowRunner({ store: reopened, execute: second.execute, ask: again.ask });
        expect(reopened.getRun(waiting.id)).toEqual(waiting);
        const resumed = restarted.resume(waiting.id);
        const asked = await again.until(1);
        expect({ question: asked.question, inputs: asked.inputs }).toEqual({ question: question.question, inputs: question.inputs });
        expect(second.calls).toEqual([]);

        asked.answer("Warmer, please");
        const done = await resumed;
        expect(second.calls.map((c) => c.stageId)).toEqual(["polish"]);
        expect(second.calls[0]!.instructions).toBe("Revise using the feedback.");
        expect(second.calls[0]!.inputs.map((i) => i.text)).toEqual(["# draft", "Warmer, please"]);

        expect(open(file).getRun(waiting.id)).toEqual(done);
        expect(done.state).toEqual({ kind: "completed", finalStageId: "polish" });
        expect(done.outputs.feedback).toEqual({ kind: "user", answer: "Warmer, please" });
        expect(finalMarkdown(done)).toBe("# polish");
        expect(await restarted.resume(done.id)).toEqual(done);
        expect(second.calls).toHaveLength(1);
    });
});

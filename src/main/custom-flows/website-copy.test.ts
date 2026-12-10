import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CustomFlowDraft } from "#shared/custom-flows.ts";
import { openDb } from "../db/client.ts";
import { type CustomFlowAgentCall, type CustomFlowAgentExecutor, createCustomFlowRunner, createCustomFlowStore, finalMarkdown } from "./index.ts";

const websiteCopy: CustomFlowDraft = {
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

const open = (file: string) => createCustomFlowStore(openDb(file, path.resolve("drizzle")));

describe("website copy flow", () => {
    it("runs end to end and resumes after feedback without repeating completed stages", async () => {
        const file = await tempFile();
        const first = agent();
        const store = open(file);
        const version = store.approve(websiteCopy);
        expect(version.flowId).toMatch(/^custom:/);
        expect(store.listRuns()).toEqual([]);

        const runner = createCustomFlowRunner({ store, execute: first.execute });
        const waiting = await runner.start({ flowId: version.flowId, request: "Copy for a bakery site" });
        expect(waiting.state).toMatchObject({ kind: "waiting", stageId: "feedback" });
        expect(first.calls.map((c) => c.stageId)).toEqual(["brief", "draft"]);
        expect(first.calls[0]!.inputs).toEqual([{ source: { kind: "request" }, label: "Original request", text: "Copy for a bakery site" }]);
        expect(first.calls[1]!.inputs.map((i) => i.text)).toEqual(["Copy for a bakery site", "# brief"]);
        const prompt = runner.prompt(waiting.id)!;
        expect(prompt).toMatchObject({ question: "What should change?", inputs: [{ label: "First draft", text: "# draft" }] });
        // A newer version must not change what this run does.
        store.approve({ ...websiteCopy, stages: [{ ...websiteCopy.stages[0]!, instructions: "Something else" }] }, { flowId: version.flowId });

        // Restart: a new database handle, store, runner and agent.
        const second = agent();
        const reopened = open(file);
        const restarted = createCustomFlowRunner({ store: reopened, execute: second.execute });
        expect(reopened.getRun(waiting.id)).toEqual(waiting);
        expect(restarted.prompt(waiting.id)).toEqual(prompt);
        expect(await restarted.resume(waiting.id)).toEqual(waiting);

        const stale = await restarted.answer(waiting.id, "not-the-prompt", "Ignore me");
        expect(stale).toEqual({ accepted: false, run: waiting });
        await expect(restarted.answer(waiting.id, prompt.promptId, "   ")).rejects.toThrow("blank");
        expect(reopened.getRun(waiting.id)).toEqual(waiting);
        expect(second.calls).toEqual([]);

        const [one, two] = await Promise.all([
            restarted.answer(waiting.id, prompt.promptId, "Warmer, please"),
            restarted.answer(waiting.id, prompt.promptId, "Colder, please"),
        ]);
        expect([one.accepted, two.accepted]).toEqual([true, false]);
        expect(second.calls.map((c) => c.stageId)).toEqual(["polish"]);
        expect(second.calls[0]!.instructions).toBe("Revise using the feedback.");
        expect(second.calls[0]!.inputs.map((i) => i.text)).toEqual(["# draft", "Warmer, please"]);

        const done = open(file).getRun(waiting.id)!;
        expect(done.state).toEqual({ kind: "completed", finalStageId: "polish" });
        expect(done.outputs.feedback).toEqual({ kind: "user", answer: "Warmer, please" });
        expect(finalMarkdown(done)).toBe("# polish");
        expect((await restarted.answer(done.id, prompt.promptId, "Again")).accepted).toBe(false);
        expect(await restarted.resume(done.id)).toEqual(done);
        expect(second.calls).toHaveLength(1);
    });
});

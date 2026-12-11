import { describe, expect, it } from "vitest";
import type { FlowDraft, StageOutput } from "#shared/custom-flows.ts";
import type { StageCall, StageExecutor } from "./index.ts";
import { asker, runFlow } from "./test-asker.ts";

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
    const calls: StageCall[] = [];
    const execute: StageExecutor = async (call) => {
        calls.push(call);
        return { markdown: `# ${call.stageId}`, modelKey: "Sonnet" };
    };
    return { calls, execute };
}

describe("website copy flow", () => {
    it("runs end to end and picks up after a stop without repeating finished stages", async () => {
        const first = agent();
        const questions = asker();
        const stop = new AbortController();
        // What the run saves as it goes (a run keeps these in its checkpoint).
        const saved: Record<string, StageOutput> = {};
        const started = runFlow({ draft: websiteCopy, request: "Copy for a bakery site", execute: first.execute, ask: questions.ask, signal: stop.signal });
        const question = await questions.until(1);
        expect(first.calls.map((c) => c.stageId)).toEqual(["brief", "draft"]);
        expect(first.calls[0]!.inputs).toEqual([{ source: { kind: "request" }, label: "Original request", text: "Copy for a bakery site" }]);
        expect(first.calls[1]!.inputs.map((i) => i.text)).toEqual(["Copy for a bakery site", "# brief"]);
        expect(question).toMatchObject({ question: "What should change?", inputs: [{ label: "First draft", text: "# draft" }] });

        // Stopped while it waits: the question is withdrawn, and what finished is kept.
        stop.abort();
        const waiting = await started;
        expect(waiting.completed).toBe(false);
        Object.assign(saved, waiting.outputs);
        expect(Object.keys(saved)).toEqual(["brief", "draft"]);

        // Retry: it asks again; nothing finished runs twice.
        const second = agent();
        const again = asker();
        const resumed = runFlow({ draft: websiteCopy, request: "Copy for a bakery site", execute: second.execute, ask: again.ask, saved });
        const asked = await again.until(1);
        expect({ question: asked.question, inputs: asked.inputs }).toEqual({ question: question.question, inputs: question.inputs });
        expect(second.calls).toEqual([]);

        asked.answer("Warmer, please");
        const done = await resumed;
        expect(second.calls.map((c) => c.stageId)).toEqual(["polish"]);
        expect(second.calls[0]!.inputs.map((i) => i.text)).toEqual(["# draft", "Warmer, please"]);
        expect(done.outputs.feedback).toEqual({ kind: "user", answer: "Warmer, please" });
        expect(done.final).toBe("# polish");
    });
});

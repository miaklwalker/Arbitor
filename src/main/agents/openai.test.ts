import { afterEach, expect, it, vi } from "vitest";
import { behaviorSchema } from "../orchestrator/prompts.ts";
import { PermissionBroker } from "./broker.ts";
import { RunHub } from "./run-hub.ts";
import { AgentRuntime } from "./runtime.ts";

vi.mock("#shared/models.ts", () => ({
    modelByKey: () => ({ key: "GPT-5.5", label: "GPT-5.5", provider: "openai", modelId: "gpt-5.5", opusClass: false }),
}));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

it("streams an OpenAI Behavior response through the runtime and validates its structured output", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("OPENAI_BASE_URL", "https://openai.test/v1");
    const output = {
        spec: "Escape closes the menu.",
        decision: {
            question: "Where does focus go?",
            options: [
                { label: "Restore", summary: "Restore focus", html: "<button>Menu</button>" },
                { label: "Keep", summary: "Keep focus", html: "<input>" },
            ],
        },
    };
    const events = [
        { type: "response.created", response: { id: "resp_test", model: "gpt-5.5" } },
        { type: "response.output_text.delta", item_id: "msg_test", delta: JSON.stringify(output) },
        { type: "response.completed", response: { id: "resp_test", model: "gpt-5.5", usage: { input_tokens: 20, output_tokens: 30 } } },
    ];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
        expect(url).toBe("https://openai.test/v1/responses");
        expect(JSON.parse(String(init.body))).toMatchObject({
            model: "gpt-5.5",
            stream: true,
            text: { format: { type: "json_schema", strict: true } },
        });
        return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
            headers: { "Content-Type": "text/event-stream" },
        });
    });
    vi.stubGlobal("fetch", fetch);

    const runtime = new AgentRuntime(new RunHub(() => {}), new PermissionBroker(() => {}, () => {}));
    const result = await runtime.run({
        featureId: "test",
        role: "behavior",
        label: "GPT-5.5 · behavior",
        modelKey: "GPT-5.5",
        cwd: process.cwd(),
        system: "Write a behavior spec.",
        prompt: "Specify an Escape key interaction.",
        schema: behaviorSchema,
    });

    expect(fetch).toHaveBeenCalledOnce();
    expect(result.data).toEqual(output);
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 30 });
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MODELS, knownPools, modelByKey, setCodexModels } from "#shared/models.ts";
import { expect, it, vi } from "vitest";
import { loadCodexCatalog } from "./codex-catalog.ts";

it("uses visible Codex model IDs and carries old saved selections to the first listed model", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "arbiter-codex-catalog-"));
    const original = MODELS.filter((model) => model.provider === "openai");
    vi.stubEnv("CODEX_HOME", dir);
    try {
        await writeFile(path.join(dir, "models_cache.json"), JSON.stringify({
            models: [
                { slug: "gpt-6.2-sol", display_name: "GPT-6.2-Sol", visibility: "list" },
                { slug: "gpt-6.2-astra", display_name: "GPT-6.2-Astra", visibility: "list" },
                { slug: "hidden-model", display_name: "Hidden model", visibility: "hide" },
                null,
            ],
        }));
        await loadCodexCatalog();

        expect(MODELS.filter((model) => model.provider === "openai").map((model) => model.key))
            .toEqual(["GPT-6.2 Sol", "GPT-6.2 Astra"]);
        expect(modelByKey("GPT-6.2 Astra").modelId).toBe("gpt-6.2-astra");
        expect(knownPools({ spec: ["GPT-5.5"] }).spec).toEqual(["GPT-6.2 Sol"]);
    } finally {
        setCodexModels(original);
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
    }
});

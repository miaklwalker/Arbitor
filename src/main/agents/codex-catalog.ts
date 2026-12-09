import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setCodexModels, type ModelInfo } from "#shared/models.ts";
import { z } from "zod";

const catalogSchema = z.object({
    models: z.array(z.object({
        slug: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
        display_name: z.string().trim().min(1),
        visibility: z.string(),
    }).optional().catch(undefined)),
});

export async function loadCodexCatalog(): Promise<void> {
    const codexHome = process.env.CODEX_HOME || path.join(homedir(), ".codex");
    try {
        const raw = await readFile(path.join(codexHome, "models_cache.json"), "utf8");
        const result = catalogSchema.safeParse(JSON.parse(raw));
        if (!result.success) return;
        const catalog = new Map<string, ModelInfo>();
        for (const entry of result.data.models) {
            if (!entry || entry.visibility !== "list") continue;
            const { slug, display_name } = entry;
            const key = display_name.replace(/^GPT-([\d.]+)-/, "GPT-$1 ");
            if (catalog.has(key)) continue;
            catalog.set(key, { key, label: key, provider: "openai", modelId: slug, opusClass: false });
        }
        setCodexModels([...catalog.values()]);
    } catch {
        // A fresh Codex installation may not have a local catalog yet.
    }
}

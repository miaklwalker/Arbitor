/**
 * The models Arbiter can route work to. `key` is the short name v16 shows on the
 * canvas and in the stage editor; `modelId` is the provider's model identifier.
 *
 * Claude Code models run on the `claude login` subscription. Antigravity models run
 * through `agy acp` on the Google sign-in, which also offers Claude models: those are
 * listed under Claude Code only, so one subscription's quota isn't spent twice.
 *
 * OpenAI models run through the Codex CLI on the `codex login` ChatGPT plan, and
 * go anywhere a Claude Code or Antigravity model can.
 */
export type Provider = "claude-code" | "antigravity" | "openai";

export const PROVIDER_LABELS: Record<Provider, string> = {
    "claude-code": "Claude Code",
    antigravity: "Antigravity",
    openai: "OpenAI",
};

export interface ModelInfo {
    key: string;
    label: string;
    provider: Provider;
    modelId: string;
    /** Opus-class models may run the verifier, which never downgrades (PLAN §8). */
    opusClass: boolean;
}

export const MODELS: readonly ModelInfo[] = [
    { key: "Opus", label: "Opus", provider: "claude-code", modelId: "opus", opusClass: true },
    { key: "Hydrogen", label: "Hydrogen", provider: "antigravity", modelId: "gemini-4-hydrogen-high", opusClass: false },
    { key: "Sonnet", label: "Sonnet", provider: "claude-code", modelId: "sonnet", opusClass: false },
    { key: "GPT-5.5", label: "GPT-5.5", provider: "openai", modelId: "gpt-5.5", opusClass: false },
];


export function modelByKey(key: string): ModelInfo {
    const model = MODELS.find((m) => m.key === key);
    if (!model) throw new Error(`Unknown model "${key}".`);
    return model;
}

/** The configurable stages of v16's canvas and their default model pools. */
export interface StageConfigs {
    design: string[];
    spec: string[];
    verify: string[];
}

export const DEFAULT_STAGE_CONFIGS: StageConfigs = {
    design: ["Opus", "Hydrogen", "Sonnet"],
    spec: ["Hydrogen"],
    verify: ["Opus"],
};

/** Track defaults for Build & Test until routing (M2) learns better. */
export const DEFAULT_TRACKS = { build: "Sonnet", test: "Hydrogen", split: "Opus" } as const;

/**
 * Saved stage pools may name models a provider has since dropped (Antigravity
 * retired Carbon and Neon for Hydrogen). Keeps the known ones and falls back to
 * the default pool when a stage would be left empty.
 */
export function knownPools(saved: Partial<StageConfigs> | null | undefined): StageConfigs {
    const keys = new Set(MODELS.map((m) => m.key));
    const pick = (stage: keyof StageConfigs) => {
        const kept = (saved?.[stage] ?? []).filter((k) => keys.has(k));
        return kept.length ? kept : [...DEFAULT_STAGE_CONFIGS[stage]];
    };
    return { design: pick("design"), spec: pick("spec"), verify: pick("verify") };
}

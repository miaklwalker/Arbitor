/**
 * The models Arbiter can route work to. `key` is the short name v16 shows on the
 * canvas and in the stage editor; `modelId` is the provider's model identifier.
 *
 * Claude Code models run on the `claude login` subscription. Antigravity models run
 * through `agy acp` on the Google sign-in, which also offers Claude models: those are
 * listed under Claude Code only, so one subscription's quota isn't spent twice.
 */
export type Provider = "claude-code" | "antigravity" | "openai";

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
    { key: "Carbon", label: "Carbon", provider: "antigravity", modelId: "gemini-4-carbon-high", opusClass: false },
    { key: "Sonnet", label: "Sonnet", provider: "claude-code", modelId: "sonnet", opusClass: false },
    { key: "Neon", label: "Neon", provider: "antigravity", modelId: "gemini-4-neon-high", opusClass: false },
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
    design: ["Opus", "Carbon", "Sonnet"],
    spec: ["Carbon"],
    verify: ["Opus"],
};

/** Track defaults for Build & Test until routing (M2) learns better. */
export const DEFAULT_TRACKS = { build: "Sonnet", test: "Carbon", split: "Opus" } as const;

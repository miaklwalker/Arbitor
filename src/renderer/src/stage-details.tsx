import type { ReactNode } from "react";
import type { StageKey } from "#shared/contract.ts";
import { PROVIDER_LABELS, type Provider } from "#shared/models.ts";

export const STAGE_DESCRIPTIONS: Record<StageKey, string> = {
    idea: "Describe what you want to build and the outcome you want.",
    design: "Models generate prototypes for you to compare. Pick one to guide the rest of the work.",
    spec: "A model turns the chosen prototype into a behavior spec and asks you to resolve a key decision.",
    parallel: "The planner splits the spec into tasks. Separate agents implement the code and write tests from the same spec.",
    verify: "A verifier checks the implementation and tests against the spec, then reports what passed or what needs revision.",
    review: "Inspect the final diff and verification summary, then merge the feature or send it back for revision.",
};

/** What each built-in stage takes in and hands on. */
export const STAGE_HANDOFFS: Record<StageKey, { takes: string; handsOn: string }> = {
    idea: { takes: "Your goal", handsOn: "Your idea" },
    design: { takes: "Your idea", handsOn: "1 chosen prototype" },
    spec: { takes: "Chosen prototype", handsOn: "Behavior spec" },
    parallel: { takes: "Behavior spec", handsOn: "Feature branch" },
    verify: { takes: "Branch and spec", handsOn: "Pass or fix list" },
    review: { takes: "Verified branch", handsOn: "Merged feature" },
};

export function ModelGroups({ models, children }: {
    models: readonly { key: string; provider: Provider }[];
    children: (keys: string[]) => ReactNode;
}) {
    return (
        <div className="space-y-3 font-mono">
            {Object.entries(PROVIDER_LABELS).map(([provider, label]) => {
                const keys = models.filter((model) => model.provider === provider).map((model) => model.key);
                if (!keys.length) return null;
                return (
                    <fieldset key={provider} className="space-y-1.5">
                        <legend className="font-medium">{label}</legend>
                        {children(keys)}
                    </fieldset>
                );
            })}
        </div>
    );
}

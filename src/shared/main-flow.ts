import type { CustomFlowDraft, CustomFlowStage } from "./custom-flows.ts";

/**
 * The UI Build flow as a flow definition. Its five code stages are `builtin`
 * stages: they keep their order and cannot be removed yet, but any other kind
 * of stage can be inserted before or between them, and those run when the
 * pipeline reaches them. Builtins are only valid in this flow.
 */
export const MAIN_FLOW_ID = "feature-ui";

export const BUILTIN_STAGES = [
    { id: "design", title: "Design", about: "Several models design competing prototypes; you pick one." },
    { id: "spec", title: "Behavior", about: "The chosen design becomes a behavior spec." },
    { id: "build", title: "Build & Test", about: "The work is split into tasks; builders and testers work in parallel worktrees." },
    { id: "verify", title: "Verify", about: "A verifier checks the build against the spec and sends failures back." },
    { id: "review", title: "Review", about: "You review the result and merge, or send it back." },
] as const;

export type BuiltinStageId = (typeof BUILTIN_STAGES)[number]["id"];

export function isBuiltinStageId(id: string): id is BuiltinStageId {
    return BUILTIN_STAGES.some((stage) => stage.id === id);
}

export const MAIN_FLOW_DRAFT: CustomFlowDraft = {
    name: "UI Build",
    description: "Design, implement, test, and review a feature.",
    stages: BUILTIN_STAGES.map(({ id, title }): CustomFlowStage => ({ kind: "builtin", id, title, inputs: [] })),
};

/** The stages inserted into the main flow, grouped by the built-in stage they run before. */
export function insertedStages(draft: CustomFlowDraft): Record<BuiltinStageId, CustomFlowStage[]> {
    const groups: Record<BuiltinStageId, CustomFlowStage[]> = { design: [], spec: [], build: [], verify: [], review: [] };
    let pending: CustomFlowStage[] = [];
    for (const stage of draft.stages) {
        if (stage.kind === "builtin") {
            if (isBuiltinStageId(stage.id)) groups[stage.id] = pending;
            pending = [];
        } else {
            pending.push(stage);
        }
    }
    return groups;
}

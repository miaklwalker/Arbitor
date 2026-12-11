import type { FlowDraft, FlowStage } from "./custom-flows.ts";

/**
 * The UI Build flow as a flow definition. Its five code stages are `builtin`
 * stages: they keep their order and cannot be removed yet, but any other kind
 * of stage can be inserted before or between them, and those run when the
 * pipeline reaches them. Builtins are only valid in this flow.
 */
export const MAIN_FLOW_ID = "feature-ui";

/**
 * Each built-in stage is one of the ordinary stage kinds (Design is an arena,
 * Build & Test a split with a pool per lane, Verify a check, Review a stage you
 * answer), and names its model pools the way any stage does: by stage id, or
 * `stageId:lane` for a lane with its own pool.
 */
export const BUILTIN_STAGES = [
    { id: "design", title: "Design", kind: "arena", about: "Several models design competing prototypes; you pick one.", pools: [{ key: "design" }] },
    { id: "spec", title: "Behavior", kind: "agent", about: "The chosen design becomes a behavior spec.", pools: [{ key: "spec" }] },
    {
        id: "build", title: "Build & Test", kind: "split", about: "The work is split into tasks; builders and testers work in parallel worktrees.",
        pools: [{ key: "build:build", label: "Build models" }, { key: "build:test", label: "Test models" }],
    },
    { id: "verify", title: "Verify", kind: "check", about: "A verifier checks the build against the spec and sends failures back.", pools: [{ key: "verify" }] },
    { id: "review", title: "Review", kind: "user", about: "You review the result and merge, or send it back.", pools: [] },
] as const satisfies ReadonlyArray<{ id: string; title: string; kind: string; about: string; pools: ReadonlyArray<{ key: string; label?: string }> }>;

export type BuiltinStageId = (typeof BUILTIN_STAGES)[number]["id"];

export function isBuiltinStageId(id: string): id is BuiltinStageId {
    return BUILTIN_STAGES.some((stage) => stage.id === id);
}

export const MAIN_FLOW_DRAFT: FlowDraft = {
    name: "UI Build",
    description: "Design, implement, test, and review a feature.",
    stages: BUILTIN_STAGES.map(({ id, title }): FlowStage => ({ kind: "builtin", id, title, inputs: [] })),
};

/** The stages inserted into the main flow, grouped by the built-in stage they run before. */
export function insertedStages(draft: FlowDraft): Record<BuiltinStageId, FlowStage[]> {
    const groups: Record<BuiltinStageId, FlowStage[]> = { design: [], spec: [], build: [], verify: [], review: [] };
    let pending: FlowStage[] = [];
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

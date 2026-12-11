import type { FlowDraft, FlowStage } from "./custom-flows.ts";

/**
 * The code pipeline's stages. UI Build is the flow made of them, but any flow
 * can include them: a flow that does keeps all five in order, and any other
 * kind of stage can be inserted before or between them; those run when the
 * pipeline reaches them. A flow without them runs only its own stages.
 */
export const MAIN_FLOW_ID = "feature-ui";

/**
 * Each built-in stage is one of the ordinary stage kinds (Design is an arena,
 * Build & Test a split with a pool per lane, Verify a check, Review a stage you
 * answer), and names its model pools the way any stage does: by stage id, or
 * `stageId:lane` for a lane with its own pool.
 */
export const BUILTIN_STAGES = [
    { id: "design", column: "design", title: "Design", kind: "arena", about: "Several models design competing prototypes; you pick one.", pools: [{ key: "design" }] },
    { id: "spec", column: "spec", title: "Behavior", kind: "agent", about: "The chosen design becomes a behavior spec.", pools: [{ key: "spec" }] },
    {
        id: "build", column: "parallel", title: "Build & Test", kind: "split", about: "The work is split into tasks; builders and testers work in parallel worktrees.",
        pools: [{ key: "build:build", label: "Build models" }, { key: "build:test", label: "Test models" }],
    },
    { id: "verify", column: "verify", title: "Verify", kind: "check", about: "A verifier checks the build against the spec and sends failures back.", pools: [{ key: "verify" }] },
    { id: "review", column: "review", title: "Review", kind: "user", about: "You review the result and merge, or send it back.", pools: [] },
] as const satisfies ReadonlyArray<{ id: string; column: string; title: string; kind: string; about: string; pools: ReadonlyArray<{ key: string; label?: string }> }>;

export type BuiltinStageId = (typeof BUILTIN_STAGES)[number]["id"];

export function isBuiltinStageId(id: string): id is BuiltinStageId {
    return BUILTIN_STAGES.some((stage) => stage.id === id);
}

export const MAIN_FLOW_DRAFT: FlowDraft = {
    name: "UI Build",
    description: "Design, implement, test, and review a feature.",
    stages: BUILTIN_STAGES.map(({ id, title }): FlowStage => ({ kind: "builtin", id, title, inputs: [] })),
};

/** Where a flow's stages run, by the built-in stage they run before; `end` holds those after the last one (all of them, in a flow without built-in stages). */
export type StageGroup = BuiltinStageId | "end";

/** A flow's own stages, grouped by the built-in stage they run before. */
export function insertedStages(draft: FlowDraft): Record<StageGroup, FlowStage[]> {
    const groups: Record<StageGroup, FlowStage[]> = { design: [], spec: [], build: [], verify: [], review: [], end: [] };
    let pending: FlowStage[] = [];
    for (const stage of draft.stages) {
        if (stage.kind === "builtin") {
            if (isBuiltinStageId(stage.id)) groups[stage.id] = pending;
            pending = [];
        } else {
            pending.push(stage);
        }
    }
    groups.end = pending;
    return groups;
}

/** Whether a flow builds code: it includes the built-in pipeline, so a run needs a clean repository and worktrees. */
export function buildsCode(draft: FlowDraft): boolean {
    return draft.stages.some(({ kind }) => kind === "builtin");
}

/** The canvas column (and rail step) a built-in stage is drawn as. */
export function builtinColumn(id: string): string | undefined {
    return BUILTIN_STAGES.find((stage) => stage.id === id)?.column;
}

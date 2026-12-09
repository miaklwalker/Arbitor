import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import {
    CANVAS_STAGES,
    WorkflowValidationError,
    advisoryReviewSchema,
    applyWorkflowPatch,
    compileWorkflowPlan,
    defaultWorkflowGraph,
    deriveWorkflowVersion,
    loadOnboardingWorkflowGraph,
    runAdvisoryReviewStep,
    validateWorkflowGraph,
    type WorkflowStep,
    type WorkflowVersionRecord,
} from "./index.ts";

function makeAdvisoryStep(overrides: Partial<WorkflowStep> = {}): WorkflowStep {
    return {
        id: "step-security-review",
        stage: "verify",
        placement: "after",
        handler: "advisory-review",
        label: "Security check",
        advisory: true,
        readOnly: true,
        config: {
            focus: "security",
            rubric: "Check for unsanitized inputs, leaked secrets, and unsafe file or shell handling.",
        },
        ...overrides,
    };
}

describe("workflow graph and patches", () => {
    it("loads the onboarding graph JSON shape and compiles a runnable 6-column plan", () => {
        const legacyOnboardingJson = {
            stages: ["idea", "design", "spec", "parallel", "verify", "review"],
            stageConfigs: {
                design: ["Opus", "Hydrogen"],
                spec: ["Hydrogen"],
                verify: ["Opus"],
            },
            tracks: {
                build: "Sonnet",
                test: "Hydrogen",
                split: "Opus",
            },
            locked: ["parallel", "verify"],
            stack: ["TypeScript", "Vitest"],
        };

        const graph = loadOnboardingWorkflowGraph(legacyOnboardingJson);
        expect(graph.stages).toEqual(CANVAS_STAGES);
        expect(graph.cleanRoom).toBe(true);
        expect(graph.correctnessVerify).toEqual({ required: true, opusOnly: true });
        expect(graph.steps).toEqual([]);
        expect(graph.stack).toEqual(["TypeScript", "Vitest"]);

        const plan = compileWorkflowPlan(graph);
        expect(plan.stages).toEqual(CANVAS_STAGES);
        expect(plan.sequence.map((n) => n.id)).toEqual([
            "stage:idea",
            "stage:design",
            "stage:spec",
            "stage:parallel",
            "stage:verify",
            "stage:review",
        ]);
        expect(plan.handoffs).toHaveLength(5);
    });

    it("derives a child workflow version with an advisory step while keeping the 6 columns and valid handoffs", () => {
        const root: WorkflowVersionRecord = {
            id: "wf-v1",
            parentId: null,
            createdBy: "onboarding",
            graph: defaultWorkflowGraph(),
        };

        const securityStep = makeAdvisoryStep();
        const v2 = deriveWorkflowVersion(
            root,
            { kind: "add-step", step: securityStep },
            { id: "wf-v2", createdBy: "suggestion" },
        );

        expect(v2.id).toBe("wf-v2");
        expect(v2.parentId).toBe("wf-v1");
        expect(v2.createdBy).toBe("suggestion");
        expect(v2.graph.stages).toEqual(CANVAS_STAGES);
        expect(v2.graph.steps).toEqual([securityStep]);

        // Root graph remains untouched for in-progress features pinned to wf-v1.
        expect(root.graph.steps).toEqual([]);

        const plan = compileWorkflowPlan(v2.graph);
        expect(plan.sequence.map((n) => n.id)).toEqual([
            "stage:idea",
            "stage:design",
            "stage:spec",
            "stage:parallel",
            "stage:verify",
            "step:verify:step-security-review",
            "stage:review",
        ]);
        expect(plan.stepsByStage.verify.after).toEqual([securityStep]);

        // Attach a second advisory step before review and verify removal works too.
        const v3 = deriveWorkflowVersion(v2, {
            kind: "add-step",
            step: makeAdvisoryStep({
                id: "step-a11y-review",
                stage: "review",
                placement: "before",
                label: "Accessibility check",
                config: { focus: "accessibility", rubric: "Check focus order, keyboard shortcuts, and labels." },
            }),
        });
        expect(compileWorkflowPlan(v3.graph).sequence.map((n) => n.id)).toEqual([
            "stage:idea",
            "stage:design",
            "stage:spec",
            "stage:parallel",
            "stage:verify",
            "step:verify:step-security-review",
            "step:review:step-a11y-review",
            "stage:review",
        ]);

        const v4 = applyWorkflowPatch(v3.graph, { kind: "remove-step", stepId: "step-security-review" });
        expect(v4.steps.map((s) => s.id)).toEqual(["step-a11y-review"]);
    });

    it("rejects unknown handlers, non-advisory/writable steps, and unsafe attachment points", () => {
        const graph = defaultWorkflowGraph();

        // Unknown handler
        expect(() =>
            applyWorkflowPatch(graph, {
                kind: "add-step",
                step: { ...makeAdvisoryStep(), handler: "shell-exec" },
            }),
        ).toThrow(WorkflowValidationError);

        // Non-advisory or writable step
        expect(() =>
            applyWorkflowPatch(graph, {
                kind: "add-step",
                step: { ...makeAdvisoryStep(), advisory: false },
            }),
        ).toThrow(WorkflowValidationError);
        expect(() =>
            applyWorkflowPatch(graph, {
                kind: "add-step",
                step: { ...makeAdvisoryStep(), readOnly: false },
            }),
        ).toThrow(WorkflowValidationError);

        // Cannot attach inside Build & Test (clean-room isolation), before Verify, or on Idea
        expect(() =>
            applyWorkflowPatch(graph, {
                kind: "add-step",
                step: makeAdvisoryStep({ stage: "parallel", placement: "after" }),
            }),
        ).toThrow(WorkflowValidationError);
        expect(() =>
            applyWorkflowPatch(graph, {
                kind: "add-step",
                step: makeAdvisoryStep({ stage: "verify", placement: "before" }),
            }),
        ).toThrow(WorkflowValidationError);
        expect(() =>
            applyWorkflowPatch(graph, {
                kind: "add-step",
                step: makeAdvisoryStep({ stage: "idea", placement: "after" }),
            }),
        ).toThrow(WorkflowValidationError);

        // Duplicate step IDs rejected
        const withOne = applyWorkflowPatch(graph, { kind: "add-step", step: makeAdvisoryStep() });
        expect(() => applyWorkflowPatch(withOne, { kind: "add-step", step: makeAdvisoryStep() })).toThrow(WorkflowValidationError);
    });

    it("rejects invalid graphs and any change that removes, bypasses, or weakens Build & Test or Verify", () => {
        const base = defaultWorkflowGraph();

        // Removing Build & Test or Verify from stages
        expect(() =>
            validateWorkflowGraph({ ...base, stages: ["idea", "design", "spec", "verify", "review"] }),
        ).toThrow(WorkflowValidationError);
        expect(() =>
            validateWorkflowGraph({ ...base, stages: ["idea", "design", "spec", "parallel", "review"] }),
        ).toThrow(WorkflowValidationError);

        // Unlocking mandatory stages
        expect(() => validateWorkflowGraph({ ...base, locked: ["verify"] })).toThrow(WorkflowValidationError);
        expect(() => validateWorkflowGraph({ ...base, locked: ["parallel"] })).toThrow(WorkflowValidationError);

        // Weakening cleanRoom or correctnessVerify
        expect(() =>
            loadOnboardingWorkflowGraph({ ...base, cleanRoom: false }),
        ).toThrow(WorkflowValidationError);
        expect(() =>
            loadOnboardingWorkflowGraph({ ...base, correctnessVerify: { required: true, opusOnly: false } }),
        ).toThrow(WorkflowValidationError);

        // Bypassing parallel or verify in handoffs
        const bypassParallelHandoffs = base.handoffs.filter(
            (h) => !(h.from.kind === "stage" && h.from.stage === "parallel") && !(h.to.kind === "stage" && h.to.stage === "parallel"),
        );
        bypassParallelHandoffs.splice(2, 0, {
            from: { kind: "stage", stage: "spec" },
            to: { kind: "stage", stage: "verify" },
        });
        expect(() => validateWorkflowGraph({ ...base, handoffs: bypassParallelHandoffs })).toThrow(WorkflowValidationError);

        // Removing Opus-class models from Verify pool
        expect(() =>
            applyWorkflowPatch(base, {
                kind: "set-stage-pool",
                stage: "verify",
                models: ["Hydrogen"],
            }),
        ).toThrow(WorkflowValidationError);

        // Unsupported patch kinds (for example attempting to remove a stage)
        expect(() =>
            applyWorkflowPatch(base, { kind: "remove-stage", stage: "verify" }),
        ).toThrow(WorkflowValidationError);
    });
});

describe("runAdvisoryReviewStep", () => {
    it("runs an advisory read-only step via AgentRuntime with deny-all writeScope", async () => {
        const step = makeAdvisoryStep({
            config: {
                focus: "api-consistency",
                rubric: "Check naming consistency and error shape.",
            },
        });

        const calls: Array<AgentCall<typeof advisoryReviewSchema>> = [];
        const mockRuntime: Pick<AgentRuntime, "run"> = {
            async run<S extends z.ZodType | undefined = undefined>(call: AgentCall<S>) {
                calls.push(call as unknown as AgentCall<typeof advisoryReviewSchema>);
                return {
                    data: {
                        summary: "API naming is consistent with one optional suggestion.",
                        findings: ["Consider renaming `doThing` to `createSession` for clarity."],
                    },
                    text: '{"summary":"...","findings":["..."]}',
                    sessionId: "sess-adv-1",
                    threadId: "feat-1:step:step-security-review",
                    usage: { inputTokens: 120, outputTokens: 45 },
                } as unknown as AgentResult<S extends z.ZodType ? z.infer<S> : undefined>;
            },
        };

        const out = await runAdvisoryReviewStep(mockRuntime, {
            featureId: "feat-1",
            step,
            modelKey: "Hydrogen",
            cwd: "/tmp/worktree",
            idea: "Add session creation endpoint",
            spec: "POST /sessions returns 201",
            summary: "Added doThing handler",
            diff: "+ export function doThing() {}",
        });

        expect(calls).toHaveLength(1);
        expect(calls[0]?.role).toBe("step:step-security-review");
        expect(calls[0]?.writeScope).toEqual({ patterns: [], outside: "deny" });
        expect(calls[0]?.system).toMatch(/read-only/i);
        expect(calls[0]?.system).toMatch(/advisory/i);
        expect(calls[0]?.system).toMatch(/passive input data/i);
        expect(calls[0]?.prompt).toContain("api-consistency");
        expect(calls[0]?.prompt).toContain("POST /sessions returns 201");

        expect(out).toEqual({
            stepId: "step-security-review",
            stage: "verify",
            handler: "advisory-review",
            advisory: true,
            readOnly: true,
            modelKey: "Hydrogen",
            summary: "API naming is consistent with one optional suggestion.",
            findings: ["Consider renaming `doThing` to `createSession` for clarity."],
            sessionId: "sess-adv-1",
            threadId: "feat-1:step:step-security-review",
            usage: { inputTokens: 120, outputTokens: 45 },
        });
    });
});

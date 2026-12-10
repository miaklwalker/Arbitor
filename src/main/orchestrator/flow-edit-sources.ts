import type { CustomFlowDraft } from "#shared/custom-flows.ts";

// Built-in flows, written as custom-flow drafts so the flow editor can open them.
// Saving one creates the developer's own copy; the built-in flow is never changed.

/** The Plan flow: clarifying questions, your answers, then the implementation plan. */
export const PLAN_EDIT_DRAFT: CustomFlowDraft = {
    name: "Plan (edited)",
    description: "Turn an idea into a reviewable implementation plan.",
    stages: [
        {
            id: "clarify", kind: "agent", title: "Clarify",
            inputs: [{ kind: "request" }],
            role: "Planning lead",
            instructions: "Identify only the decisions that materially change the implementation plan. List two to five concise questions if clarification is needed, or say that none is needed.",
            output: "A short numbered list of clarifying questions, or “No questions”.",
        },
        {
            id: "answers", kind: "user", title: "Your answers",
            inputs: [{ kind: "stage", stageId: "clarify" }],
            question: "Answer the clarifying questions above, or reply “none” if there were none.",
        },
        {
            id: "draft", kind: "agent", title: "Draft",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "clarify" }, { kind: "stage", stageId: "answers" }],
            role: "Planning lead",
            instructions: "Write a Markdown implementation plan with scope, decisions, milestones, risks, and acceptance criteria. Use the idea and clarifications as evidence. Explicitly mark assumptions and repo details that need verification.",
            output: "A Markdown implementation plan.",
        },
    ],
};

/** A text-only starting point taken from UI Build's stages. */
export const UI_BUILD_SEED_DRAFT: CustomFlowDraft = {
    name: "UI Build (text)",
    description: "Design and specify a feature in writing, ready to hand to a builder.",
    stages: [
        {
            id: "design", kind: "agent", title: "Design",
            inputs: [{ kind: "request" }],
            role: "Product designer",
            instructions: "Describe the interface for the requested feature: layout, states, interactions and copy. Be concrete enough that a developer could build it without guessing.",
            output: "A Markdown design brief.",
        },
        {
            id: "spec", kind: "agent", title: "Spec",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "design" }],
            role: "Tech lead",
            instructions: "Turn the design brief into a behaviour spec with numbered acceptance criteria, edge cases and anything left undecided.",
            output: "A Markdown behaviour spec with acceptance criteria.",
        },
        {
            id: "review", kind: "user", title: "Review",
            inputs: [{ kind: "stage", stageId: "design" }, { kind: "stage", stageId: "spec" }],
            question: "Anything to change in the design or spec before the build plan is written?",
        },
        {
            id: "build-plan", kind: "agent", title: "Build plan",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "design" }, { kind: "stage", stageId: "spec" }, { kind: "stage", stageId: "review" }],
            role: "Senior engineer",
            instructions: "Write a step-by-step implementation and test plan for the feature, applying the review feedback.",
            output: "A Markdown implementation and test plan.",
        },
    ],
};

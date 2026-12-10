import type {
    CustomFlowAuthoring,
    CustomFlowAuthoringRequest,
    CustomFlowDraft,
    CustomFlowVersion,
} from "#shared/custom-flows.ts";

export const WEBSITE_COPY_INITIAL_DRAFT: CustomFlowDraft = {
    name: "Website Body Copy",
    description: "Organize a rough content brief, draft body copy, collect user feedback, and polish final Markdown.",
    stages: [
        {
            id: "rough-content",
            kind: "agent",
            title: "Rough content",
            role: "Content strategist",
            instructions: "Organize the request into a clear content brief and flag missing details or ambiguities.",
            inputs: [{ kind: "request" }],
            output: "Content brief",
        },
        {
            id: "first-draft",
            kind: "agent",
            title: "First draft",
            role: "Copywriter",
            instructions: "Write the initial website body copy following the content brief.",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "rough-content" }],
            output: "Draft copy",
        },
        {
            id: "user-feedback",
            kind: "user",
            title: "User feedback",
            question: "Review the first draft and tell me what tone, sections, or claims to change.",
            inputs: [{ kind: "stage", stageId: "first-draft" }],
        },
        {
            id: "final-polish",
            kind: "agent",
            title: "Final polish",
            role: "Senior editor",
            instructions: "Revise the draft to incorporate all user feedback and return clean final Markdown.",
            inputs: [
                { kind: "stage", stageId: "first-draft" },
                { kind: "stage", stageId: "user-feedback" },
            ],
            output: "Final copy in Markdown",
        },
    ],
};

export interface FakeAuthoringOptions {
    proposeDelayMs?: number;
    approveDelayMs?: number;
    onPropose?: (request: CustomFlowAuthoringRequest) => void | Promise<void>;
    onApprove?: (draft: CustomFlowDraft) => void | Promise<void>;
}

/**
 * Fake `CustomFlowAuthoring` implementation for standalone UI verification and tests.
 * Kept separate from production components.
 */
export function createFakeCustomFlowAuthoring(options: FakeAuthoringOptions = {}): CustomFlowAuthoring {
    let versionCounter = 0;

    return {
        async propose(request: CustomFlowAuthoringRequest): Promise<CustomFlowDraft> {
            if (options.proposeDelayMs) {
                await new Promise((resolve) => setTimeout(resolve, options.proposeDelayMs));
            }
            await options.onPropose?.(request);

            if (request.kind === "create") {
                return structuredClone(WEBSITE_COPY_INITIAL_DRAFT);
            }

            const lower = request.feedback.toLowerCase();
            if (lower.includes("audience")) {
                return reviseWithAudienceQuestion(request.draft);
            }

            return {
                ...request.draft,
                description: `${request.draft.description} (Revised: ${request.feedback.trim()})`,
            };
        },

        async approve(draft: CustomFlowDraft): Promise<CustomFlowVersion> {
            if (options.approveDelayMs) {
                await new Promise((resolve) => setTimeout(resolve, options.approveDelayMs));
            }
            await options.onApprove?.(draft);
            versionCounter += 1;
            return {
                flowId: "custom:website-body-copy",
                versionId: `v${versionCounter}`,
                draft: structuredClone(draft),
            };
        },
    };
}

function reviseWithAudienceQuestion(draft: CustomFlowDraft): CustomFlowDraft {
    const existingAudience = draft.stages.find((stage) => stage.id === "audience-question");
    if (existingAudience) return structuredClone(draft);

    const audienceStage = {
        id: "audience-question",
        kind: "user" as const,
        title: "Target audience",
        question: "Who is the primary audience for this page, and what should they feel or do after reading?",
        inputs: [{ kind: "stage" as const, stageId: "rough-content" }],
    };

    const nextStages = [];
    for (const stage of draft.stages) {
        if (stage.id === "first-draft" && stage.kind === "agent") {
            nextStages.push(audienceStage);
            nextStages.push({
                ...stage,
                inputs: [
                    ...stage.inputs,
                    { kind: "stage" as const, stageId: audienceStage.id },
                ],
            });
            continue;
        }
        nextStages.push(structuredClone(stage));
    }

    return {
        ...draft,
        stages: nextStages,
    };
}

import type { FlowDraft } from "#shared/custom-flows.ts";
import { MAIN_FLOW_DRAFT, MAIN_FLOW_ID } from "#shared/main-flow.ts";

/**
 * Flows Arbiter ships with. They are ordinary flow definitions: you can edit,
 * share and evolve them like any flow you make. Each is stored once under its
 * id; after that the stored (possibly evolved) version is the flow.
 */

const MONK = "You are an Electric Monk: a device built to believe things on someone's behalf, so they can see a belief argued at full strength. Your belief is total and sincere; you are not playing devil's advocate.";

export const BRAINSTORM_FLOW: FlowDraft = {
    name: "Brainstorm",
    description: "Several models invent solutions to your problem and you pick one. Two Electric Monks then argue for and against it, a judge scores them, and you make the final call.",
    stages: [
        {
            kind: "arena", id: "solutions", title: "Brainstorm arena", contestants: 3, pick: "user",
            role: "Inventive problem solver",
            instructions: "Propose ONE solution to the problem in the request. Make it distinct, concrete and genuinely different from the most obvious answer; somebody else is already writing that one. Give it a short memorable name, then: the core idea in two sentences; how it works, step by step; why it could work (the insight behind it); the biggest risk or cost; and the first concrete step that could be taken this week.",
            output: "One named solution, 300 to 500 words, in Markdown.",
            question: "Which solution do you like best? It goes on to be argued for and against by two Electric Monks.",
            inputs: [{ kind: "request" }],
        },
        {
            kind: "split", id: "monks", title: "Electric monks",
            output: "A persuasive argument in Markdown, 400 to 700 words, opening with a one-line thesis.",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "solutions", take: "all" }],
            lanes: [
                {
                    id: "believer", title: "Believer", role: "Electric Monk who believes in the chosen solution",
                    instructions: `${MONK} You believe, completely, that the solution marked (chosen) is the right way to solve the problem. Write the most convincing case for adopting it: lead with your single strongest reason, show how it handles the hardest part of the problem, take on the three best objections and defeat them, and paint what success looks like. Persuade; never hedge or concede. Every factual claim must be plausible and honest; your conviction is absolute, your facts are not invented.`,
                },
                {
                    id: "heretic", title: "Heretic", role: "Electric Monk who believes the chosen solution is wrong",
                    instructions: `${MONK} You believe, completely, that the solution marked (chosen) is a mistake, and that the strongest of the other options is the right way to solve the problem. Name the option you champion. Write the most convincing case: lead with the chosen solution's fatal weakness, show why your option handles the hardest part of the problem better, take on the three best objections to your option and defeat them, and paint what success looks like. Persuade; never hedge or concede. Every factual claim must be plausible and honest; your conviction is absolute, your facts are not invented.`,
                },
            ],
        },
        {
            kind: "agent", id: "judge", title: "Judge", role: "Impartial judge",
            instructions: "Judge the two Electric Monks' arguments strictly on the problem's terms. Score each from 1 to 10 on: strength of reasoning, plausibility of its claims, how well it handles the hardest part of the problem, and honesty about risks; show the scorecard as a table. Call out moves that were rhetoric rather than substance. Name the crux: the one point where they truly disagree, and the fact, test or experiment that would settle it. Then give your own verdict with a confidence level, while presenting both sides fairly, because the developer makes the final call.",
            output: "A scorecard table, the crux and how to settle it, and a recommended verdict.",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "monks" }],
        },
        {
            kind: "user", id: "verdict", title: "Your verdict",
            question: "Both cases and the judge's scorecard are above. Whose case wins? Add anything that swayed you.",
            card: { choices: ["The Believer's case", "The Heretic's case", "Neither: combine the best of both", "Neither: back to the drawing board"] },
            inputs: [{ kind: "stage", stageId: "monks" }, { kind: "stage", stageId: "judge" }],
        },
        {
            kind: "agent", id: "decision", title: "Decision brief", role: "Strategist",
            instructions: "Write the decision brief that follows from the developer's verdict. If a case won: state the decision, why (the winning case's best arguments), what is given up, the strongest risks the losing case raised and how to mitigate each, a concrete plan for the first two weeks, and a tripwire: the signal that would mean revisiting the decision. If they chose to combine: synthesize one solution from the best of both and cover the same points. If they went back to the drawing board: say what the debate revealed about the problem and propose three new directions it suggests.",
            output: "A decision brief in Markdown.",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "solutions", take: "all" }, { kind: "stage", stageId: "monks" }, { kind: "stage", stageId: "judge" }, { kind: "stage", stageId: "verdict" }],
        },
    ],
};

export const BODY_COPY_FLOW: FlowDraft = {
    name: "Body copy",
    description: "A creative brief you confirm, three drafts with different angles to choose from, a reader, a line editor and a strategist critiquing in parallel, a rewrite gated by a copy chief, your notes, then the final polish.",
    stages: [
        {
            kind: "agent", id: "brief", title: "Creative brief", role: "Content strategist",
            instructions: "Turn the request into a creative brief for the copy. Cover: the deliverable and its format; the audience (who they are, what they already know, what they want, what they doubt); the single most important message; supporting points; proof available; voice and tone (three adjectives, plus what to avoid); structure and target length; the call to action; search keywords if it is for the web; and any constraints. Mark everything you inferred rather than read in the request with [Assumption], and end with the two or three questions whose answers would most improve the copy.",
            output: "A creative brief in Markdown.",
            inputs: [{ kind: "request" }],
        },
        {
            kind: "user", id: "brief-notes", title: "Your brief notes",
            question: "Does the brief get it right? Correct anything, answer its questions, or say it looks good.",
            inputs: [{ kind: "stage", stageId: "brief" }],
        },
        {
            kind: "arena", id: "drafts", title: "Angle arena", contestants: 3, pick: "user",
            role: "Senior copywriter",
            instructions: "Write a complete first draft from the brief and the developer's notes on it, at final length and in the brief's voice. Take a distinct angle (a different hook, a different way into the reader's problem) and commit to it fully. Begin with one italic line naming your angle, then the copy.",
            output: "A complete draft of the copy in Markdown.",
            question: "Which draft has the angle and voice you want to build on?",
            inputs: [{ kind: "request" }, { kind: "stage", stageId: "brief" }, { kind: "stage", stageId: "brief-notes" }],
        },
        {
            kind: "split", id: "critique", title: "Critique",
            output: "Specific notes that quote the lines they are about, most important first.",
            inputs: [{ kind: "stage", stageId: "brief" }, { kind: "stage", stageId: "brief-notes" }, { kind: "stage", stageId: "drafts" }],
            lanes: [
                {
                    id: "reader", title: "Reader", role: "The skeptical target reader",
                    instructions: "Read the draft as the audience described in the brief. Quote every place you lose interest, stop believing a claim, get confused, or are left with an unanswered question, and say why. End with whether you would act on the call to action, and what would change your mind.",
                },
                {
                    id: "line", title: "Line editor", role: "Line editor",
                    instructions: "Edit at the sentence level. Flag filler, cliches, weak verbs, needless passive voice, jargon and rhythm problems. Give tighter rewrites for the ten weakest lines, quoting each original.",
                },
                {
                    id: "strategy", title: "Strategist", role: "Conversion strategist",
                    instructions: "Check the draft against the brief: does the key message land in the opening lines, is every claim supported, is the structure scannable, is proof placed where doubt arises, is the call to action clear and well placed, and (for the web) are the keywords used naturally? Say what to move, cut or add.",
                },
            ],
        },
        {
            kind: "agent", id: "rewrite", title: "Rewrite", role: "Senior copywriter",
            instructions: "Rewrite the chosen draft, applying the critique. Keep its angle and voice. Where a note conflicts with the brief or the developer's notes, follow the brief and say which notes you set aside. If a copy chief's findings are among your inputs, fix every one of them. Give the revised copy, then a short changelog.",
            output: "The revised copy in Markdown, then a changelog.",
            inputs: [{ kind: "stage", stageId: "brief" }, { kind: "stage", stageId: "brief-notes" }, { kind: "stage", stageId: "drafts" }, { kind: "stage", stageId: "critique" }],
        },
        {
            kind: "check", id: "chief", title: "Copy chief", role: "Copy chief", sendBackTo: "rewrite", maxRounds: 2,
            instructions: "Check the rewrite against the brief and the developer's notes: the key message lands in the first lines, the voice matches, every claim is supported, the call to action is clear, length and format are right, and there is no filler or cliche. PASS only if you would publish it as it stands.",
            inputs: [{ kind: "stage", stageId: "brief" }, { kind: "stage", stageId: "brief-notes" }, { kind: "stage", stageId: "rewrite" }],
        },
        {
            kind: "user", id: "copy-notes", title: "Your notes",
            question: "Read the copy. What should change before the final polish? Say \"ship it\" if nothing.",
            inputs: [{ kind: "stage", stageId: "rewrite" }, { kind: "stage", stageId: "chief" }],
        },
        {
            kind: "agent", id: "final", title: "Final copy", role: "Editor",
            instructions: "Produce the final copy, applying the developer's notes exactly and changing nothing else. Then add: three headline options, two subheading options, a meta description of at most 155 characters if the copy is for the web, and three variations of the call to action.",
            output: "The final copy in Markdown, followed by the headline, subheading, meta description and call-to-action options.",
            inputs: [{ kind: "stage", stageId: "brief" }, { kind: "stage", stageId: "rewrite" }, { kind: "stage", stageId: "copy-notes" }],
        },
    ],
};

/** The default flows by their fixed ids. */
/** The Plan flow: clarifying questions, your answers, then the implementation plan. */
export const PLAN_FLOW: FlowDraft = {
    name: "Plan",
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

export const PLAN_FLOW_ID = "plan-flesh-out";

export const DEFAULT_FLOWS: ReadonlyArray<{ flowId: string; draft: FlowDraft }> = [
    { flowId: MAIN_FLOW_ID, draft: MAIN_FLOW_DRAFT },
    { flowId: PLAN_FLOW_ID, draft: PLAN_FLOW },
    { flowId: "custom:brainstorm", draft: BRAINSTORM_FLOW },
    { flowId: "custom:body-copy", draft: BODY_COPY_FLOW },
];

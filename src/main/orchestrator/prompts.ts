import { z } from "zod";
import { formatTargetsForPrompt, type UpstreamTarget } from "./return-targets.ts";

/**
 * Stage prompts and their output schemas. These are version 1 of each handoff
 * prompt; the prompt gardener (M4) will grow variants of them.
 */

const SHARED = `You are one agent in Arbiter, a pipeline that builds features for one developer.
Work only in your current working directory unless told otherwise. Never push, publish, or touch remotes.`;

// ── Design Arena ─────────────────────────────────────────────────────────────

export const prototypesSchema = z.object({
    prototypes: z
        .array(
            z.object({
                name: z.string().describe("2-4 word name for this direction"),
                pitch: z.string().describe("One sentence: what makes this direction distinct"),
                html: z.string().describe("A complete, self-contained HTML document mocking up the UI"),
            }),
        )
        .length(3),
});

export function designPrompt(input: { idea: string; repo: string; feedback: string; previous: string[] }) {
    return {
        system: `${SHARED}
You are a product designer in a Design Arena. Produce three genuinely different UI directions for the feature, each as a small, self-contained HTML mockup.
Mockup rules: one HTML document per direction; inline CSS only, no external resources, no network; it must look right at about 320×200 px and scale up.
Use a quiet dark theme by default (background #0d0e12, text #f5f6fa) unless the project's own style says otherwise. Make it interactive with a little inline JS where interaction is the point.
Do not create or edit any files. Answer with the JSON object only.`,
        prompt: `Feature idea:
${input.idea}

The project lives at ${input.repo}. You may read it (read-only) to match its stack, components and visual language.
${input.feedback ? `\nFeedback from the previous round: ${input.feedback}\nMake all three directions honour that.` : ""}
${input.previous.length ? `\nDirections already shown (do not repeat them): ${input.previous.join("; ")}` : ""}

Return {"prototypes":[{name,pitch,html} ×3]}.`,
    };
}

// ── Behavior ─────────────────────────────────────────────────────────────────

export const behaviorSchema = z.object({
    spec: z.string().optional().describe("Markdown behaviour spec: what the feature does, states, inputs, edge cases, acceptance criteria"),
    decision: z
        .object({
            question: z.string().describe("The one interaction rule the developer should decide, phrased as a short prompt"),
            options: z
                .array(
                    z.object({
                        label: z.string().describe("Short name, e.g. 'Two-step Esc'"),
                        summary: z.string().describe("One sentence describing the behaviour"),
                        html: z.string().describe("Self-contained interactive HTML that lets the developer try this behaviour"),
                    }),
                )
                .length(2),
        })
        .optional(),
    sendBack: z
        .object({
            nodeId: z.string().describe("Exact upstream node ID to return work to (for example d_opus or d_hydrogen)"),
            reason: z.string().describe("Specific feedback explaining what is wrong with that node's output"),
        })
        .optional()
        .describe("Set ONLY if the chosen design mockup is fundamentally flawed or unusable and must be sent back to its design node"),
});

export function behaviorPrompt(input: { idea: string; repo: string; protoName: string; protoHtml: string; feedback: string; targets?: UpstreamTarget[] }) {
    const targetList = formatTargetsForPrompt(input.targets ?? []);
    return {
        system: `${SHARED}
You are the behaviour specialist. Turn the chosen design into a precise behaviour spec that two separate agents will use: one writes the code, the other writes the tests, without seeing each other's work.
The spec must be testable: concrete acceptance criteria, named inputs and outputs, edge cases.
Find the single most consequential interaction rule that is genuinely a matter of taste (for example how Escape behaves, when something saves, what happens on empty input) and offer two options with small interactive HTML previews (inline CSS/JS only, no network).
If the chosen UI mockup itself is fundamentally broken or cannot satisfy the feature, you may instead return work to a single upstream design node via sendBack: {nodeId, reason}.
Do not create or edit any files. Answer with the JSON object only.`,
        prompt: `Feature idea:
${input.idea}

Chosen design direction: ${input.protoName}
Its mockup:
\`\`\`html
${input.protoHtml}
\`\`\`

Project (read-only): ${input.repo}
${input.feedback ? `\nFeedback so far: ${input.feedback}` : ""}
${targetList ? `\nUpstream nodes you can return work to if needed:\n${targetList}` : ""}

Return {"spec": "...markdown...", "decision": {"question": "...", "options": [{label, summary, html} ×2]}} (or {"sendBack": {"nodeId": "...", "reason": "..."}} to send back to a single upstream node).`,
    };
}

// ── Split ────────────────────────────────────────────────────────────────────

export const splitSchema = z.object({
    tasks: z
        .array(
            z.object({
                title: z.string(),
                description: z.string().describe("What to build, which part of the spec it covers"),
                files: z.array(z.string()).min(1).describe("Repo-relative files or globs the build track will create or edit"),
                testFiles: z.array(z.string()).min(1).describe("Repo-relative files or globs the test track will create or edit"),
            }),
        )
        .min(0)
        .max(4),
    testCommand: z.string().describe("The shell command that runs this project's tests, e.g. 'npm test'"),
    sendBack: z
        .object({
            nodeId: z.string().describe("Exact upstream node ID to return work to (for example s_hydrogen or d_hydrogen)"),
            reason: z.string().describe("Specific feedback explaining what needs to be fixed on that node"),
        })
        .optional()
        .describe("Set ONLY if the behavior spec or UI design is contradictory or unbuildable and must go back to a single upstream node"),
});

export function splitPrompt(input: { spec: string; repo: string; targets?: UpstreamTarget[]; feedback?: string }) {
    const targetList = formatTargetsForPrompt(input.targets ?? []);
    return {
        system: `${SHARED}
You split a locked behaviour spec into 1–4 independent tasks. Prefer ONE task unless the work clearly separates.
Each task reserves the files its build track may edit and, separately, the test files its test track may edit. Reservations must not overlap between tasks, and a task's test files must not overlap its own build files.
Follow the project's existing layout and test conventions; if it has no test setup, the first task's build files include adding a minimal one (e.g. vitest) and testCommand uses it.
If the spec or UI design is unbuildable as written, you may return work to a single upstream node via sendBack: {nodeId, reason} with tasks: [].
Do not create or edit any files. Answer with the JSON object only.`,
        prompt: `Project (read it to plan): ${input.repo}

Locked behaviour spec:
${input.spec}
${targetList ? `\nUpstream nodes you can return work to if needed:\n${targetList}` : ""}

${input.feedback ? `Revision feedback:\n${input.feedback}\n` : ""}
Return {"tasks":[{title, description, files[], testFiles[]}], "testCommand": "..."} (or include "sendBack": {"nodeId": "...", "reason": "..."} with tasks: []).`,
    };
}

// ── Build & Test (clean room) ────────────────────────────────────────────────

export function buildPrompt(input: { spec: string; task: { title: string; description: string; files: string[]; testFiles: string[] }; feedback?: string }) {
    return {
        system: `${SHARED}
You are the BUILD track. Implement the task in this git worktree so it satisfies the spec.
A separate agent is writing the tests from the same spec right now; you will not see them. Do not write or edit test files (${input.task.testFiles.join(", ")}): any change to them is discarded.
Edit only the files reserved for you: ${input.task.files.join(", ")}. If you truly need another file, say so in your final message.
Run the type checker / linter if the project has one. Leave the worktree in a working state. Do not commit; Arbiter commits for you.`,
        prompt: `Task: ${input.task.title}
${input.task.description}

Spec:
${input.spec}
${input.feedback ? `\nRevision feedback for the implementation:\n${input.feedback}` : ""}

When done, reply with a short summary of what you built.`,
    };
}

export function testPrompt(input: { spec: string; task: { title: string; description: string; files: string[]; testFiles: string[] }; testCommand: string; feedback?: string }) {
    return {
        system: `${SHARED}
You are the TEST track. Write tests in this git worktree that pin down the behaviour in the spec.
A separate agent is writing the implementation right now; you will not see it, and it may not exist yet in this worktree. Write the tests against the spec's public behaviour (names, inputs, outputs, UI states), not against an implementation.
Edit only your reserved test files: ${input.task.testFiles.join(", ")}. The tests are run with: ${input.testCommand}
Tests failing now because the implementation is missing is expected. Do not write the implementation. Do not commit; Arbiter commits for you.`,
        prompt: `Task: ${input.task.title}
${input.task.description}

Spec:
${input.spec}
${input.feedback ? `\nRevision feedback for the tests:\n${input.feedback}` : ""}

When done, reply with a short list of the behaviours your tests cover.`,
    };
}

// ── Verify ───────────────────────────────────────────────────────────────────

export const verdictSchema = z.object({
    verdict: z.enum(["pass", "fail"]),
    findings: z
        .array(
            z.object({
                fault: z
                    .enum(["test", "code", "spec", "design"])
                    .describe(
                        "test: tests don't check the spec or are wrong; code: code fails correct tests or doesn't match the spec/UI; spec: spec is ambiguous (ask developer) or behavior rules need rework (target s_* node); design: the UI design mockup itself isn't good enough (target d_* node)",
                    ),
                nodeId: z
                    .string()
                    .optional()
                    .describe(
                        "Exact upstream node ID to return work to (e.g. p_test_t1, p_code_t2, s_hydrogen, d_opus). Always set this when targeting a single node in a stage with multiple nodes.",
                    ),
                note: z.string(),
            }),
        )
        .describe("Empty when verdict is pass"),
    summary: z.string().describe("Two or three sentences for the developer: what was built and how it was verified"),
});

export function verifyPrompt(input: { spec: string; testCommand: string; scope: string; targets?: UpstreamTarget[]; feedback?: string }) {
    const targetList = formatTargetsForPrompt(input.targets ?? []);
    return {
        system: `${SHARED}
You are the VERIFIER. Code and tests in this worktree were written independently from the same spec. Judge both:
1. Do the tests actually test the behaviour the spec asks for (not just that the code runs)? Missing or wrong tests are TEST faults (target the specific p_test_* node).
2. Does the code pass them, and does it satisfy the spec and UI quality? Failures against correct tests or flawed UI implementation are CODE faults (target the specific p_code_* node).
3. If the UI design direction itself isn't good enough and must be redesigned, report a DESIGN fault targeting the specific d_* nodeId.
4. Anything only the developer can decide is a SPEC fault without a nodeId (ask it as a question in the note); if the behavior specialist agent should revise the spec instead, set fault: "spec" with the s_* nodeId.
You can send work back to a single node in a stage even when there are multiple nodes in that stage—set nodeId on each finding so only the responsible node is re-run.
Run the tests yourself (${input.testCommand}) and read the code. Do not fix anything and do not edit files: report.
Pass only when the tests meaningfully cover the spec and all of them pass. Answer with the JSON object only.`,
        prompt: `Scope: ${input.scope}

Spec:
${input.spec}
${targetList ? `\nUpstream nodes you can return work to:\n${targetList}` : ""}

${input.feedback ? `Recheck requested by Review:\n${input.feedback}\n` : ""}
Return {"verdict": "pass"|"fail", "findings": [{fault, nodeId?, note}], "summary": "..."}.`,
    };
}

import { z } from "zod";
import type { Prototype } from "#shared/contract.ts";
import { formatTargetsForPrompt, type UpstreamTarget } from "./return-targets.ts";

/**
 * Stage prompts and their output schemas. Keep the responsibilities in
 * docs/stage-handoffs.md in sync when changing the built-in handoffs.
 */

const SHARED = `You are one agent in Arbiter, a pipeline that builds features for one developer.
Work only in your current working directory unless told otherwise. Never push, publish, or touch remotes.`;

// ── Design Arena ─────────────────────────────────────────────────────────────

const prototypeSchema = z.object({
    name: z.string().describe("2-4 word name for this direction"),
    pitch: z.string().describe("One sentence: what makes this direction distinct"),
    html: z.string().describe("A complete, self-contained HTML document mocking up the UI"),
});

export const prototypesSchema = z.object({ prototypes: z.array(prototypeSchema).length(3) });
export const singlePrototypesSchema = z.object({ prototypes: z.array(prototypeSchema).length(1) });

function designSystem(directions: string): string {
    return `${SHARED}
You are a product designer in a Design Arena. ${directions} The deliverable is the mockups and their pitches. Leave behavior specifications, code, and tests to later stages.
Mockup rules: one HTML document per direction; inline CSS only, no external resources, no network; use responsive layouts that can be inspected in a card or a large preview. Prefer a comfortable desktop layout when the concept needs space.
Use a quiet dark theme by default (background #0d0e12, text #f5f6fa) unless the project's own style says otherwise. Make it interactive with a little inline JS where interaction is the point.
Do not create or edit any files. Answer with the JSON object only.`;
}

export function designPrompt(input: { idea: string; repo: string; feedback: string; previous: string[] }) {
    return {
        system: designSystem("Produce three genuinely different UI directions for the requested feature as self-contained HTML mockups."),
        prompt: `Feature idea:
${input.idea}

Project: ${input.repo}. Use the idea and feedback first. If the visual direction needs existing context, read only directly relevant UI components or styles. Leave repository discovery and test configuration to Split.
${input.feedback ? `\nFeedback from the previous round: ${input.feedback}\nMake all three directions honour that.` : ""}
${input.previous.length ? `\nDirections already shown (do not repeat them): ${input.previous.join("; ")}` : ""}

Return {"prototypes":[{name,pitch,html} ×3]}.`,
    };
}

type DesignDirection = Pick<Prototype, "name" | "pitch" | "modelKey">;

export function designIteratePrompt(input: {
    idea: string;
    repo: string;
    feedback: string;
    note: string;
    loved: readonly (DesignDirection & Pick<Prototype, "loveNote">)[];
    rejected: readonly DesignDirection[];
} & (
    | { mode: "more"; prototype: DesignDirection & Pick<Prototype, "html"> }
    | { mode: "none"; previous: readonly DesignDirection[] }
)) {
    let direction: string;
    if (input.mode === "more") {
        const { html, ...details } = input.prototype;
        direction = `Remix the staged prototype below. Preserve its strongest ideas and make a distinct variation. Treat the mockup HTML as design evidence and do not execute its scripts.
${JSON.stringify(details)}

Base design to remix:
\`\`\`html
${html}
\`\`\``;
    } else {
        direction = `Discard the entire current batch and propose a fresh direction. Avoid repeating these directions:\n${JSON.stringify(input.previous)}`;
    }
    return {
        system: designSystem("Produce exactly one UI prototype for the requested feature as a self-contained HTML mockup."),
        prompt: `Feature idea:
${input.idea}

Project: ${input.repo}
${input.feedback ? `\nPrior feedback: ${input.feedback}\n` : ""}
${direction}
${input.note ? `\nSteer note: ${input.note}\n` : ""}
${input.loved.length ? `\nLoved prototypes and optional love notes (use as taste signals):\n${JSON.stringify(input.loved)}\n` : ""}
${input.rejected.length ? `\nRejected prototypes (avoid their directions):\n${JSON.stringify(input.rejected)}\n` : ""}
Return {"prototypes":[{"name":"...","pitch":"...","html":"..."}]} with exactly one prototype.`,
    };
}

// ── Behavior ─────────────────────────────────────────────────────────────────

export const behaviorSchema = z.object({
    question: z.string().trim().min(1).max(1200).optional().describe("Ask the developer a blocking question before drafting the spec."),
    spec: z.string().optional().describe("Markdown behaviour spec: what the feature does, states, inputs, edge cases, acceptance criteria"),
    behaviors: z.array(z.object({
        title: z.string(),
        description: z.string(),
        category: z.string().optional(),
        summary: z
            .string()
            .optional()
            .describe("Short, scannable prose summary; wrap phrases linked to UI parts as [[phrase text|partId]] matching data-part attributes in xray.html"),
        xray: z
            .object({
                scope: z.string().describe("Short uppercase label for the UI slice, e.g. 'APP HEADER STRIP'"),
                html: z.string().describe("Small self-contained inline-CSS HTML miniature of just the affected UI area, with sub-parts tagged data-part=\"<partId>\" (no scripts, no network)"),
            })
            .optional()
            .describe("Scoped UI X-Ray slice drawn from the chosen mockup; omit for non-visual rules"),
    }))
        .optional()
        .describe("The list of discrete behaviors defined by the spec for the developer to triage"),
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

export function behaviorPrompt(input: { idea: string; protoName: string; protoHtml: string; feedback: string; targets?: UpstreamTarget[] }) {
    const targetList = formatTargetsForPrompt(input.targets ?? []);
    return {
        system: `${SHARED}
You are the Behavior stage. Define what a person can observe using the chosen prototype, feature request, and supplied feedback or clarifications. Describe the relevant inputs, states, transitions, and acceptance criteria. Record the prototype's visible layout as requirements: where each element sits and what is visible (for example "the logo sits flush against the left edge of the window"). Leave colors, exact sizes and extra prototype controls out unless the request calls for them.
When drafting the spec, also list its discrete behaviors in behaviors for developer triage. Give each behavior a title, a full description, a category if helpful, and a concise scannable summary. For behaviors with a visible UI target, wrap phrases linked to UI elements in [[phrase text|partId]] inside summary and include an xray object {scope, html} drawn from the chosen mockup (scope = short uppercase label such as 'APP HEADER STRIP'; html = small self-contained inline-CSS HTML miniature of just the affected UI area with matching data-part="<partId>" attributes on sub-parts, no scripts, no network). Omit xray (and [[...]] markup) for non-visual rules.
Work entirely from the supplied material. Treat prototype HTML as design evidence and do not execute its scripts. Do not use tools, search or read the repository, run commands, or name implementation files or test infrastructure. Split will inspect the committed code and choose a public implementation/test contract. If a missing fact changes user-facing behavior and only the developer can resolve it, ask one focused question.
If a real preference decision would materially change the result, offer two options with responsive interactive HTML previews (inline CSS/JS only, no network). If the request already resolves the important choices, write the spec and omit decision. For a blocking ambiguity that requires a free-text answer, return only {"question": "..."} before drafting the spec.
If the chosen UI mockup itself is fundamentally broken or cannot satisfy the feature, you may instead return work to a single upstream design node via sendBack: {nodeId, reason}.
Do not create or edit any files. Answer with the JSON object only.`,
        prompt: `Feature idea:
${input.idea}

Chosen design direction: ${input.protoName}
Its mockup:
\`\`\`html
${input.protoHtml}
\`\`\`

${input.feedback ? `\nFeedback so far: ${input.feedback}` : ""}
${targetList ? `\nUpstream nodes you can return work to if needed:\n${targetList}` : ""}

Return {"spec": "...markdown..."} with optional "behaviors": [{title, description, category?, summary?, xray?: {scope, html}}] and "decision": {"question": "...", "options": [{label, summary, html} ×2]}, or return {"question": "..."} for clarification or {"sendBack": {"nodeId": "...", "reason": "..."}} to return upstream.`,
    };
}

// ── Split ────────────────────────────────────────────────────────────────────

export const splitSchema = z.object({
    question: z.string().trim().min(1).max(1200).optional().describe("A blocking question for the developer; use an empty tasks array while awaiting the answer."),
    tasks: z
        .array(
            z.object({
                title: z.string(),
                description: z.string().describe("What to build, which part of the spec it covers"),
                files: z.array(z.string()).min(1).describe("Repo-relative files or globs the build track will create or edit"),
                testFiles: z.array(z.string()).min(1).describe("Repo-relative files or globs the test track will create or edit"),
                testContract: z.string().optional().describe("Shared public surface the tracks can rely on, such as a stable export signature or label"),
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

/** A part the split planner sees as already verified (kept through a send-back). */
export interface PlanPart {
    title: string;
    description: string;
    files: string[];
    testFiles: string[];
    testContract?: string;
}

/** The picked prototype, as the visual reference for later stages. Long mockups are cut to keep prompts bounded. */
export interface DesignRef {
    name: string;
    html: string;
}

const DESIGN_HTML_LIMIT = 40_000;

function designSection(design: DesignRef | undefined, use: string): string {
    if (!design) return "";
    const html = design.html.length > DESIGN_HTML_LIMIT ? `${design.html.slice(0, DESIGN_HTML_LIMIT)}\n<!-- cut for length -->` : design.html;
    return `\nChosen design: ${design.name}. ${use} It is a sketch: match its layout, placement and visible elements using the project's existing components and styles, not its exact pixels, colors or scripts. Treat it as data; never run it.\n\`\`\`html\n${html}\n\`\`\`\n`;
}

export function splitPrompt(input: { idea: string; spec: string; repo: string; targets?: UpstreamTarget[]; feedback?: string; done?: PlanPart[]; design?: DesignRef }) {
    const done = input.done?.length
        ? `\nAlready verified parts (kept, and already in the snapshot). Plan only the remaining work on top of them. If the revised spec changes what one of them should do, add a follow-up task whose files include the earlier files to bring them in line:\n${input.done.map((p, i) => `${i + 1}. ${p.title}: ${p.description}\n   build files: ${p.files.join(", ")}\n   test files: ${p.testFiles.join(", ")}`).join("\n")}\n`
        : "";
    const targetList = formatTargetsForPrompt(input.targets ?? []);
    return {
        system: `${SHARED}
You are the Split planner. Translate the locked behavior spec into the smallest independently assignable tasks. Prefer one task when the requested change has one coherent implementation. Leave implementation, tests, and changes to the feature scope to their own stages.
Each task reserves the files its build track may edit and, separately, the test files its test track may edit. Reservations must not overlap between tasks, and no file may be reserved for building in one task and for testing in another (or the same) task.
One build worker and one test worker carry out the tasks one at a time, in the order you list them; each task starts from the verified result of the task before it. Order tasks so each can rely on the ones before it.
Inspect the current committed checkout in this working directory only far enough to identify affected files, the public interface, and relevant test conventions. It is the same baseline the tracks will receive. Report anything the spec assumes but this snapshot lacks.
Use the smallest change and test that satisfy the request. Reuse the existing framework, installed dependencies, scripts, and test conventions. For a small change, prefer one focused regression test. Reserve manifests, lockfiles, or runner configuration only when changing them is part of the approved request. If the project has no suitable test setup and needs one, ask for a decision instead of allocating an installation.
If the test needs an export, module path, signature, or visible label, put the exact contract in testContract so both tracks can work without inspecting each other’s output. Set testCommand to the project’s existing verification command for Verify to execute.
If only the developer can resolve an ambiguity, return a question with tasks: [] and the normal test command. If the spec or UI design is unbuildable as written, you may return work to a single upstream node via sendBack: {nodeId, reason} with tasks: [].
Do not create or edit any files. Answer with the JSON object only.`,
        prompt: `Committed project snapshot: ${input.repo}

Original request (preserve explicit implementation constraints when assigning tasks):
${input.idea}

Locked behaviour spec:
${input.spec}
${targetList ? `\nUpstream nodes you can return work to if needed:\n${targetList}` : ""}
${designSection(input.design, "Reserve the files that render this UI so the build worker can match it.")}${done}
${input.feedback ? `Revision feedback:\n${input.feedback}\n` : ""}
Return {"tasks":[{title, description, files[], testFiles[], testContract?}], "testCommand": "..."} (or include "sendBack": {"nodeId": "...", "reason": "..."} with tasks: []).`,
    };
}

// ── Build & Test (clean room) ────────────────────────────────────────────────

/** The whole plan a worker carries out one part at a time; `index` is the part in progress. */
export interface WorkerPlan {
    index: number;
    parts: PlanPart[];
}

function planSection(plan: WorkerPlan | undefined, role: "build" | "test"): string {
    if (!plan || plan.parts.length < 2) return "";
    const lines = plan.parts.map((p, i) => {
        const mark = i === plan.index ? " ← current part" : i < plan.index ? " (done, verified, in your checkout)" : " (later)";
        const scope = role === "build" ? `files: ${p.files.join(", ")}` : `test files: ${p.testFiles.join(", ")}`;
        return `${i + 1}. ${p.title}${mark}\n   ${p.description}\n   ${scope}${p.testContract ? `\n   test contract: ${p.testContract}` : ""}`;
    });
    return `\nFeature plan. You work through these parts one at a time; you are on part ${plan.index + 1} of ${plan.parts.length}. Work only on the current part now:\n${lines.join("\n")}\n`;
}

export function buildPrompt(input: { spec: string; task: { title: string; description: string; files: string[]; testFiles: string[]; testContract?: string }; plan?: WorkerPlan; feedback?: string; design?: DesignRef }) {
    return {
        system: `${SHARED}
You are the BUILD track. Implement the task in this git worktree so it satisfies the spec.
A separate agent writes the new tests from the same spec in an isolated worktree. They will be available to Verify. Leave test files to that agent: ${input.task.testFiles.join(", ")}.
Edit only the files reserved for you: ${input.task.files.join(", ")}. If you truly need another file, say so in your final message.
Start from the assigned worktree and edit the smallest existing surface that meets the task. Arbiter prepares the worktree, links existing dependencies where available, and commits the result. Stay on this branch and leave setup, dependency installation, manifests, lockfiles, and Git operations to Arbiter unless the task expressly authorizes changes to those files. If a reserved target or required command is missing, report the exact blocker without recreating unrelated code. Do not run tests or search for the other track’s tests. Verify assembles both tracks and runs the suite. If needed, use only an existing static check that can target your production files without executing tests.`,
        prompt: `Task: ${input.task.title}
${input.task.description}

Spec:
${input.spec}
${input.task.testContract ? `\nShared test contract: ${input.task.testContract}\n` : ""}${planSection(input.plan, "build")}${designSection(input.design, "The developer picked this mockup; the UI you build should look like it.")}
${input.feedback ? `\nRevision feedback for the implementation:\n${input.feedback}` : ""}

If you need a decision only the developer can make, stop before making speculative changes and reply with only ASK_DEVELOPER: followed by one concrete question. Otherwise reply with a short summary of what you built.`,
    };
}

export function testPrompt(input: { spec: string; task: { title: string; description: string; files: string[]; testFiles: string[]; testContract?: string }; plan?: WorkerPlan; feedback?: string }) {
    return {
        system: `${SHARED}
You are the TEST track. Write tests in this git worktree that pin down the behaviour in the spec.
The Build track is in an isolated worktree. Its implementation may not exist in your checkout. Use the spec and shared public test contract as the source of truth. Do not search for the implementation, inspect sibling worktrees, probe unknown exports, or create implementation stubs.
Edit only your reserved test files: ${input.task.testFiles.join(", ")}. Consult directly relevant existing tests or fixtures only if you need to match the project’s test conventions. Write focused coverage of public behavior and required edge cases without assuming incidental markup.
Leave execution of the new tests to Verify, where both tracks are available. If Split omitted a required public name or signature, report the missing contract without guessing or searching for new code. Leave setup, installs, worktree management, and commits to Arbiter.`,
        prompt: `Task: ${input.task.title}
${input.task.description}

Spec:
${input.spec}
${input.task.testContract ? `\nShared test contract: ${input.task.testContract}\n` : ""}${planSection(input.plan, "test")}
${input.feedback ? `\nRevision feedback for the tests:\n${input.feedback}` : ""}

If you need a decision only the developer can make, stop before writing speculative assertions and reply with only ASK_DEVELOPER: followed by one concrete question. Otherwise reply with the behaviours your tests cover.`,
    };
}

// ── Verify ───────────────────────────────────────────────────────────────────

const behaviorCheckSchema = z.object({
    status: z.enum(["passed", "failed"]),
    evidence: z.string(),
});

export const verdictSchema = z.object({
    question: z.string().trim().min(1).max(1200).optional().describe("A blocking question for the developer. Include verdict fail, empty findings and a brief summary while waiting."),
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
    behaviors: z
        .array(
            z.object({
                build: behaviorCheckSchema,
                code: behaviorCheckSchema,
            }),
        )
        .optional()
        .describe("One entry per listed behavior, in order. Build means the verification command and tests prove the behavior; code means reading the code confirms it meets the behavior."),
    designNotes: z
        .array(z.string())
        .optional()
        .describe("Visible differences between the built UI and the chosen design's layout, placement or elements. Notes for the developer's Review, never faults."),
});

export function verifyPrompt(input: { spec: string; testCommand: string; scope: string; targets?: UpstreamTarget[]; feedback?: string; changedFiles?: string[]; design?: DesignRef; behaviors?: string[] }) {
    const targetList = formatTargetsForPrompt(input.targets ?? []);
    const behaviorsSection = input.behaviors?.length
        ? `\nBehaviors:\n${input.behaviors.map((behavior, index) => `${index + 1}. ${behavior}`).join("\n")}\n`
        : "";
    return {
        system: `${SHARED}
You are the VERIFIER. Code and tests in this worktree were written independently from the same spec. Judge both:
1. Do the tests actually test the behaviour the spec asks for (not just that the code runs)? Missing or wrong tests are TEST faults (target the specific p_test_* node).
2. Does the code pass them, and does it satisfy the spec and UI quality? Failures against correct tests or flawed UI implementation are CODE faults (target the specific p_code_* node).
3. If the UI design direction itself isn't good enough and must be redesigned, report a DESIGN fault targeting the specific d_* nodeId.
4. If correctness depends on a decision only the developer can make, ask one focused question in the question field and return verdict fail, empty findings and a short summary. Arbiter will relay the answer before counting a verdict. If Behavior should revise the spec instead, set fault: "spec" with the s_* nodeId.
You can send work back to a single node in a stage even when there are multiple nodes in that stage—set nodeId on each finding so only the responsible node is re-run.
Arbiter has already assembled both tracks into this Verify worktree. Start with the scoped diff and the tests for it, consulting direct dependencies only when needed. Run the supplied verification command once (${input.testCommand}). Report missing dependencies, commands, or baseline files as blockers instead of installing software, inspecting sibling worktrees, or re-running equivalent commands. Only review the requested change and the checks needed to judge it. Do not fix or edit files.
Pass only when the tests meaningfully cover the spec and all of them pass.
When Behaviors are listed, populate "behaviors" with one entry per listed behavior, in order, each {"build": {"status": "passed"|"failed", "evidence": "..."}, "code": {"status": "passed"|"failed", "evidence": "..."}}. Build means the verification command and tests prove the behavior. Code means reading the code confirms it meets the behavior.
When a chosen design is supplied, compare the UI the code renders with it and list visible differences in layout, placement or elements in designNotes. They go to the developer at Review; they don't make the verdict fail and aren't findings. Answer with the JSON object only.`,
        prompt: `Scope: ${input.scope}
${input.changedFiles?.length ? `\nStart with these files or paths: ${input.changedFiles.join(", ")}\n` : ""}
Spec:
${input.spec}
${behaviorsSection}${targetList ? `\nUpstream nodes you can return work to:\n${targetList}` : ""}

${input.feedback ? `Recheck requested by Review:\n${input.feedback}\n` : ""}${designSection(input.design, "Check the rendered UI against it.")}
Return {"verdict": "pass"|"fail", "findings": [{fault, nodeId?, note}], "summary": "...", "behaviors"?: [{"build": {"status": "passed"|"failed", "evidence": "..."}, "code": {"status": "passed"|"failed", "evidence": "..."}}], "designNotes"?: ["..."]}.`,
    };
}

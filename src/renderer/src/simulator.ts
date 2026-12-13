import { DEFAULT_META_MODELS, type ModalView, type Prototype, type StageKey, type ViewState } from "#shared/contract.ts";
import { validateFlowDraft } from "#shared/custom-flow-validate.ts";
import type { FlowDraft, FlowEditSource } from "#shared/custom-flows.ts";
import { flowCanvasStages } from "#shared/flows.ts";
import { MAIN_FLOW_DRAFT, MAIN_FLOW_ID } from "#shared/main-flow.ts";
import { DEFAULT_STAGE_CONFIGS, DEFAULT_TRACKS, MODELS } from "#shared/models.ts";
import type { SessionBridge } from "./App.tsx";
import { MAIN_FLOW_STAGES } from "./main-flow-canvas.ts";

export const positions = MAIN_FLOW_STAGES.slice(0, -1).map(({ key, title }, i) => ({
    key, label: title + " → " + MAIN_FLOW_STAGES[i + 1]!.title,
}));

function suggest(after: string) {
    const index = positions.findIndex(p => p.key === after);
    if (index < 0) throw new Error("Choose a position before Review.");
    const stages = [...MAIN_FLOW_DRAFT.stages];
    const previous = stages[index - 1];
    stages.splice(index, 0, {
        kind: "agent", id: "accessibility", title: "Accessibility", role: "Accessibility reviewer",
        inputs: previous ? [{ kind: "stage", stageId: previous.id }] : [{ kind: "request" }],
        instructions: "Check keyboard navigation, focus order and accessible names.", output: "Findings and recommended fixes",
    });
    return {
        reason: "The last run missed a keyboard regression. Add an accessibility review here?",
        draft: validateFlowDraft({ ...MAIN_FLOW_DRAFT, stages }),
    };
}

function preview(accent: string, label: string, running = false) {
    return `<!doctype html><style>
    body{font:15px system-ui;background:#fbfaf6;color:#222b39;padding:20px}
    button{background:${accent};color:white;border:none;border-radius:20px;padding:9px 16px;cursor:pointer}
    section{border-top:1px solid #ddd;padding:14px 0;display:flex;align-items:center;justify-content:space-between}
    </style><h2>Reading list</h2><section>Designing for focus
    <button aria-pressed="false" ${running ? `onclick="const pinned=this.getAttribute('aria-pressed')==='true';this.setAttribute('aria-pressed',!pinned);this.textContent=pinned?'Pin':'Unpin';"` : ""}>${label}</button></section>
    <section>The shape of a good question</section>`;
}

const prototypes: Prototype[] = [
    { name: "Quiet shelf", pitch: "A single action beside each article.", modelKey: "Opus", html: preview("#245b55", "Pin") },
    { name: "Favorites", pitch: "Mark favorites with a star.", modelKey: "Sonnet", html: preview("#71408a", "☆ Star") },
    { name: "Quick access", pitch: "Spell out where the article goes.", modelKey: "Hydrogen", html: preview("#344784", "Keep at top") },
].map((option, i) => ({ ...option, id: String(i), tag: "ABC".charAt(i) }));
const concept = prototypes[0]!;
const requirements = [
    { tag: "R1", text: "Show Pin next to an unpinned article and Unpin when pinned." },
    { tag: "R2", text: "Expose the current state to screen readers with aria-pressed." },
];

export const cards = {
    "Final Review": {
        kind: "review", title: "Pin articles in the reading list",
        request: "Let me pin or unpin a reading list article without opening it. Make the control accessible from the keyboard and announce its state.",
        requirements, durations: [{ label: "design", ms: 93000 }, { label: "build", ms: 245000 }, { label: "total", ms: 398000 }],
        protoName: concept.name, protoHtml: concept.html, designer: concept.modelKey, specModel: "Hydrogen",
        verifier: "Opus", iteration: 2, branch: "arbiter/reading-list/feature-r2",
        summary: "Added a native toggle button. Both state transitions and keyboard activation passed in Chromium.",
        suggestions: ["Add a filter for pinned articles."], chips: ["12 tests passed", "Keyboard verified"],
        passed: false, merged: "", reflection: null,
        diff: {
            files: [{ path: "src/Article.tsx", status: "M", additions: 3, deletions: 1 }],
            patch: `diff --git a/src/Article.tsx b/src/Article.tsx
--- a/src/Article.tsx
+++ b/src/Article.tsx
@@ -8,3 +8,5 @@
   <li>{title}
-    <span>{pinned && "Pinned"}</span>
+    <button aria-pressed={pinned} onClick={togglePin}>
+      {pinned ? "Unpin" : "Pin"}
+    </button>
   </li>`, truncated: false,
        },
        preview: { status: "running", detected: true, command: "npm run dev -- --port {port}",
            liveUrl: "data:text/html;charset=utf-8," + encodeURIComponent(preview("#245b55", "Pin", true)) },
    },
    Design: { kind: "design", prototypes, modelCount: prototypes.length, revisionFeedback: "" },
    Behavior: { kind: "behaviorAnswers", protoName: concept.name, specModel: "Hydrogen",
        items: requirements.map(({ tag, text }, i) => ({ id: tag, title: i ? "Accessible state" : "Pin toggle", description: text })) },
    "Verify failure": { kind: "verifyFailed", title: "Verify found a regression",
        findings: "Article.test.tsx · Keyboard activation changes the label to Unpin, but aria-pressed remains false. Expected true after Space.",
        targets: ["parallel", "spec", "design"], suggested: { target: "parallel", nodes: [], label: "Fix the toggle and rerun tests" } },
} satisfies Record<string, ModalView>;

export type Scenario = { card: keyof typeof cards } | { after: string; reset?: boolean };

// Only the orchestrator responses are simulated. The app owns the canvas, editor and all decisions.
export function createSession(scenario: Scenario, notify: () => void) {
    let draft: FlowDraft = MAIN_FLOW_DRAFT;
    let suggestion: FlowEditSource["suggestion"] = "after" in scenario && !scenario.reset ? suggest(scenario.after) : undefined;
    let version = 0;
    let message = "Local session";
    let selected = concept;
    let request = cards["Final Review"].request;
    const tracks = { build: [DEFAULT_TRACKS.build], test: [DEFAULT_TRACKS.test] };
    let view: ViewState = {
        selectedFlowId: MAIN_FLOW_ID, flows: [], featureId: null, stage: "idea", status: "Ready for an idea",
        iteration: 1, moving: false, modal: null, stageConfigs: DEFAULT_STAGE_CONFIGS, workerModels: tracks,
        workerCandidates: tracks, models: [...MODELS], disabledProviders: [], designModels: [], parallelNodes: [],
        workflowSteps: [], verify: { tasks: [], rounds: [] }, lit: ["idea"], permission: null, specGap: null,
        agentRuns: [], metaModels: DEFAULT_META_MODELS,
    };

    let pools: Record<string, string[]> = { ...DEFAULT_STAGE_CONFIGS, "build:build": tracks.build, "build:test": tracks.test, accessibility: ["Sonnet"] };
    function project() {
        const stages = flowCanvasStages(draft.stages, pools);
        const current = stages.findIndex(s => s.id === view.stage);
        const passed = view.modal?.kind === "review" && view.modal.passed;
        const completedIds = stages.slice(0, Math.max(0, current + (passed ? 1 : 0))).map(s => s.id);
        view = {
            ...view, flows: [{ id: MAIN_FLOW_ID, label: draft.name, description: draft.description, stages,
                stageModelPools: pools, suggested: Boolean(suggestion) }],
            flowGraph: { key: MAIN_FLOW_ID, title: draft.name, stages, completedIds,
                ...(current >= 0 && !passed ? { currentId: view.stage, currentState: "waiting" } : {}) },
            lit: ["idea", ...completedIds, ...(current >= 0 ? [view.stage] : [])],
        };
    }

    function show(card?: keyof typeof cards) {
        const stage: StageKey = card === "Design" ? "design" : card === "Behavior" ? "spec"
            : card === "Verify failure" ? "verify" : card ? "review" : "idea";
        const modal: ModalView = card === "Final Review"
            ? { ...cards[card], request, protoHtml: selected.html, protoName: selected.name, designer: selected.modelKey }
            : card === "Behavior" ? { ...cards[card], protoName: selected.name }
            : card ? cards[card] : { kind: "idea", prompt: "", project: "Reading list" };
        view = { ...view, stage, status: card ?? "Ready for an idea", modal, featureId: card ? "reading-list" : null };
        project();
    }
    show("card" in scenario ? scenario.card : undefined);

    const bridge: SessionBridge = {
        listRuns: async () => [],
        flowConverse: async () => { throw new Error("Agent calls are disabled during simulation. Edit the draft directly."); },
        flowEditSource: async () => ({ flowId: MAIN_FLOW_ID, draft, suggestion }),
        async flowSave(input, flowId) {
            if (flowId !== MAIN_FLOW_ID) throw new Error("Only UI Build is available in this session.");
            draft = validateFlowDraft(input);
            suggestion = undefined;
            project();
            message = "Saved locally";
            notify();
            return { flowId, versionId: String(++version), draft };
        },
        async act(action) {
            message = "Local session";
            switch (action.type) {
                case "customFlow.dismissSuggestion":
                    suggestion = undefined;
                    project();
                    break;
                case "start": request = action.prompt; show("Design"); break;
                case "pickPrototype":
                    selected = prototypes.find(p => p.id === action.id) ?? concept;
                    show("Behavior");
                    break;
                case "submitBehaviorAnswers": show("Final Review"); break;
                case "sendBack":
                    view = { ...view, iteration: view.iteration + 1 };
                    show(action.target === "spec" ? "Behavior" : action.target === "design" ? "Design" : "Final Review");
                    message = "Simulated revision";
                    break;
                case "pass":
                    if (view.modal?.kind === "review") {
                        view = { ...view, status: "Passed locally", modal: { ...view.modal, passed: true, merged: "Simulation only" } };
                        project();
                    }
                    break;
                case "reflect":
                    if (view.modal?.kind === "review") view = { ...view, modal: { ...view.modal, reflection: action.choice === null ? "none" : "saved" } };
                    break;
                case "reset": show(); break;
                case "setStageModels": {
                    const key = action.stageId;
                    pools = { ...pools, [key]: action.models };
                    if (key === "design" || key === "spec" || key === "verify") {
                        view = { ...view, stageConfigs: { ...view.stageConfigs, [key]: action.models } };
                    } else if (key === "build:build" || key === "build:test") {
                        const workers = { ...view.workerModels, [key.slice(6)]: action.models };
                        view = { ...view, workerModels: workers, workerCandidates: workers };
                    }
                    project();
                    break;
                }
                case "setArenaSize": view = { ...view, designModelLimit: action.size }; break;
                case "setEffortConfig": view = { ...view, effortConfig: action.config }; break;
                case "setMetaModels": view = { ...view, metaModels: { ...view.metaModels, ...action.configs } }; break;
                default: message = action.type + " unavailable locally";
            }
            notify();
        },
    };
    return { scenario, bridge, get view() { return view; }, get message() { return message; } };
}

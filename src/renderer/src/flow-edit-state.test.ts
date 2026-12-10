import { describe, expect, it } from "vitest";
import {
    EMPTY_TARGETS_TEXT,
    FLOW_EDIT_INTENTS,
    acceptDiff,
    canSend,
    closeSplit,
    createFlowEditState,
    durationSegments,
    findNode,
    forkBranch,
    openSplit,
    saveFlow,
    sendSuggestion,
    setIntent,
    setMode,
    setNote,
    setSplitValue,
    submitSplit,
    toggleTag,
    untag,
    type FlowEditNode,
} from "./flow-edit-state.ts";

function agent(id: string, title: string, overrides: Partial<FlowEditNode> = {}): FlowEditNode {
    return {
        id,
        title,
        kind: "agent",
        subtitle: "Build Agent",
        durationMs: 890_000,
        splits: [],
        proposed: false,
        bottleneck: false,
        ...overrides,
    };
}

function stages(): FlowEditNode[][] {
    return [
        [agent("plan", "Plan")],
        [agent("build", "Build", { splits: ["Check types"], bottleneck: true }), agent("test", "Test")],
        [agent("hold", "Clarify requirements", { kind: "user", subtitle: "User clarification", durationMs: null })],
    ];
}

describe("flow edit targeting and composition", () => {
    it("initializes the suggestion workspace with the supplied graph and status", () => {
        const columns = stages();
        const state = createFlowEditState(columns, "Run #48");

        expect(state).toEqual({
            columns,
            selected: [],
            intent: "Make parallel ∥",
            note: "",
            mode: "suggest",
            status: "Run #48",
            split: null,
            removal: [],
            history: [],
            removalMessage: "",
        });
        expect(findNode(state, "test")).toEqual(columns[1]![1]!);
        expect(findNode(state, "missing")).toBeUndefined();
        expect(EMPTY_TARGETS_TEXT).toBe(
            "No nodes tagged yet — click any node on the canvas or add a parallel branch.",
        );
    });

    it("toggles cards independently, including hold nodes, and can dismiss the final target", () => {
        const initial = createFlowEditState(stages());
        const tagged = toggleTag(initial, "test");
        const both = toggleTag(tagged, "hold");
        const holdOnly = toggleTag(both, "test");
        const cleared = untag(holdOnly, "hold");

        expect(initial.selected).toEqual([]);
        expect(tagged.selected).toEqual(["test"]);
        expect(both.selected).toHaveLength(2);
        expect(both.selected).toEqual(expect.arrayContaining(["test", "hold"]));
        expect(holdOnly.selected).toEqual(["hold"]);
        expect(cleared.selected).toEqual([]);
        expect(cleared.columns).toEqual(initial.columns);
    });

    it("offers all four intents in display order and selects one at a time", () => {
        expect(FLOW_EDIT_INTENTS).toEqual([
            "Make parallel ∥",
            "Run tasks at same time",
            "Reorder dependency",
            "Insert user hold",
        ]);

        let state = createFlowEditState(stages());
        for (const intent of [...FLOW_EDIT_INTENTS.slice(1), FLOW_EDIT_INTENTS[0]!]) {
            const next = setIntent(state, intent);
            expect(next).not.toBe(state);
            expect(next.intent).toBe(intent);
            state = next;
        }
    });

    it("allows submission with a tag, a nonblank note, or an untagged proposal", () => {
        const initial = createFlowEditState(stages());
        const blank = setNote(initial, " \t\n ");
        const noted = setNote(initial, "  Review dependencies  ");
        const forked = forkBranch(initial, 0);
        const untagged = untag(forked, forked.selected[0]!);

        expect(canSend(initial)).toBe(false);
        expect(canSend(blank)).toBe(false);
        expect(canSend(setIntent(blank, "Insert user hold"))).toBe(false);
        expect(canSend(toggleTag(blank, "hold"))).toBe(true);
        expect(noted.note).toBe("  Review dependencies  ");
        expect(canSend(noted)).toBe(true);
        expect(initial.note).toBe("");
        expect(untagged.selected).toEqual([]);
        expect(canSend(untagged)).toBe(true);
    });
});

describe("parallel proposals and diff mode", () => {
    it.each([0, 1])("forks wire %i into its downstream column and tags the new node", (wireIndex) => {
        const before = toggleTag(createFlowEditState(stages()), "plan");
        const next = forkBranch(before, wireIndex);
        const downstream = wireIndex + 1;
        const branch = next.columns[downstream]!.at(-1);

        expect(branch).toMatchObject({
            kind: "agent",
            proposed: true,
            subtitle: "Proposed ∥ branch",
            durationMs: expect.any(Number),
        });
        expect(next.columns).toEqual(
            stages().map((column, index) => index === downstream ? [...column, branch] : column),
        );
        expect(next.selected).toHaveLength(2);
        expect(next.selected).toEqual(expect.arrayContaining(["plan", branch?.id]));
        expect(findNode(next, branch!.id)).toEqual(branch);
        expect(findNode(before, branch!.id)).toBeUndefined();
        expect(before.columns).toEqual(stages());
        expect(before.selected).toEqual(["plan"]);
    });

    it("creates a proposal and enters diff mode on a note-free tagged submission", () => {
        const tagged = toggleTag(createFlowEditState(stages()), "build");
        const submitted = sendSuggestion(tagged);

        expect(submitted.mode).toBe("diff");
        expect(submitted.columns.flat().filter((node) => node.proposed)).toHaveLength(1);
        expect(tagged.mode).toBe("suggest");
        expect(tagged.columns).toEqual(stages());
    });

    it("keeps an existing proposal when submitting with no tags or note", () => {
        const forked = forkBranch(createFlowEditState(stages()), 0);
        const untagged = untag(forked, forked.selected[0]!);
        const submitted = sendSuggestion(untagged);

        expect(submitted.mode).toBe("diff");
        expect(submitted.columns).toEqual(untagged.columns);
    });

    it("switches preview modes without committing a proposal", () => {
        const suggested = forkBranch(createFlowEditState(stages()), 0);
        const compared = setMode(suggested, "diff");
        const returned = setMode(compared, "suggest");

        expect(suggested.mode).toBe("suggest");
        expect(compared.mode).toBe("diff");
        expect(returned.mode).toBe("suggest");
        expect(returned.columns).toEqual(suggested.columns);
    });

    it("commits all parallel proposals in place and confirms the draft update", () => {
        const initial = createFlowEditState(stages(), "Run #48");
        const firstFork = forkBranch(initial, 0);
        const secondFork = forkBranch(firstFork, 0);
        const compared = setMode(forkBranch(secondFork, 1), "diff");
        const proposals = compared.columns.flat().filter((node) => node.proposed);
        expect(proposals).toHaveLength(3);
        expect(new Set(proposals.map((node) => node.id)).size).toBe(3);

        const accepted = acceptDiff(compared);

        expect(accepted.mode).toBe("suggest");
        expect(accepted.status.trim()).not.toBe("");
        expect(accepted.status).not.toBe(compared.status);
        expect(accepted.columns).toEqual(compared.columns.map((column) => column.map((node) =>
            node.proposed ? { ...node, proposed: false, subtitle: "Added ∥ agent" } : node,
        )));
        expect(compared.mode).toBe("diff");
        expect(compared.columns.flat().filter((node) => node.proposed)).toHaveLength(3);
        expect(findNode(compared, firstFork.selected[0]!)?.subtitle).toBe("Proposed ∥ branch");
    });

    it("reports a saved confirmation while preserving the graph", () => {
        const draft = acceptDiff(setMode(forkBranch(createFlowEditState(stages()), 0), "diff"));
        const saved = saveFlow(draft);

        expect(saved.status).toMatch(/\bsaved\b/i);
        expect(saved.status).not.toBe(draft.status);
        expect(saved.columns).toEqual(draft.columns);
    });
});

describe("concurrent tasks", () => {
    it.each(["", " \t  "])("keeps the modal open and reports an error for %j", (name) => {
        const initial = createFlowEditState(stages());
        const opened = openSplit(initial, "build");
        const invalid = submitSplit(setSplitValue(opened, name));

        expect(opened.split).toEqual({ nodeId: "build", value: "", error: null });
        expect(invalid.split).toMatchObject({
            nodeId: "build",
            error: "Enter a task name to add it to this stage.",
        });
        expect(invalid.columns).toEqual(stages());
    });

    it("appends the trimmed task to the chosen stage and closes the modal", () => {
        const initial = createFlowEditState(stages());
        const opened = openSplit(initial, "build");
        const typed = setSplitValue(opened, "  Run unit tests  ");
        const submitted = submitSplit(typed);

        expect(submitted.split).toBeNull();
        expect(findNode(submitted, "build")?.splits).toEqual(["Check types", "Run unit tests"]);
        expect(findNode(submitted, "test")?.splits).toEqual([]);
        expect(opened.split?.value).toBe("");
        expect(typed.split?.value).toBe("  Run unit tests  ");
        expect(initial.columns).toEqual(stages());
    });

    it("discards typed text on dismissal and clears validation on reopening", () => {
        const opened = openSplit(createFlowEditState(stages()), "build");
        const invalid = submitSplit(opened);
        const typed = setSplitValue(invalid, "Do not add this");
        const closed = closeSplit(typed);

        expect(closed.split).toBeNull();
        expect(closed.columns).toEqual(stages());
        expect(openSplit(closed, "test").split).toEqual({ nodeId: "test", value: "", error: null });
    });

    it("does not open a split modal for a user hold", () => {
        const initial = createFlowEditState(stages());

        expect(openSplit(initial, "hold")).toEqual(initial);
    });
});

describe("duration segments", () => {
    it.each([
        [42_000, ["42s"]],
        [60_000, ["1m", "00s"]],
        [848_000, ["14m", "08s"]],
        [3_599_000, ["59m", "59s"]],
        [3_600_000, ["1h", "0m", "00s"]],
        [4_328_000, ["1h", "12m", "08s"]],
    ] as const)("formats %i ms into separate unit segments", (ms, expected) => {
        expect(durationSegments(ms)).toEqual(expected);
    });
});

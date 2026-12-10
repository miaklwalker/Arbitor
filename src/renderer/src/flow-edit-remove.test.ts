import { describe, expect, it } from "vitest";
import {
    acceptDiff,
    clearRemoval,
    createFlowEditState,
    findNode,
    forkBranch,
    isRemovable,
    openSplit,
    removalBarText,
    removeSelected,
    sendSuggestion,
    setSplitValue,
    taskKey,
    toggleRemoval,
    toggleTag,
    undoRemoval,
    type FlowEditNode,
    type FlowEditState,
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

function added(id: string, title: string, overrides: Partial<FlowEditNode> = {}): FlowEditNode {
    return agent(id, title, { subtitle: "Added ∥ agent", added: true, ...overrides });
}

/** Original, added and proposed nodes, with one stage that consists only of an added node. */
function stages(): FlowEditNode[][] {
    return [
        [agent("plan", "Plan", { splits: ["Draft notes"] })],
        [
            agent("build", "Build", { splits: ["Check types", "Lint", "Format"] }),
            added("docs", "Docs", { splits: ["Spell check"] }),
        ],
        [added("audit", "Audit")],
        [agent("ship", "Ship"), added("scan", "Scan", { proposed: true })],
    ];
}

// An untouched state is only required to behave as empty, not to hold particular empty values.
function removalOf(state: FlowEditState): string[] {
    return state.removal ?? [];
}

function historyOf(state: FlowEditState): FlowEditNode[][][] {
    return state.history ?? [];
}

function select(state: FlowEditState, ...keys: string[]): FlowEditState {
    return keys.reduce(toggleRemoval, state);
}

function ids(state: FlowEditState): string[][] {
    return state.columns.map((column) => column.map((node) => node.id));
}

describe("removal model basics", () => {
    it("starts with nothing selected, no history and no message", () => {
        const state = createFlowEditState(stages());

        expect(removalOf(state)).toHaveLength(0);
        expect(removalBarText(state)).toBe("Nothing selected");

        for (const next of [removeSelected(state), undoRemoval(state)]) {
            expect(next.columns).toEqual(stages());
            expect(historyOf(next)).toHaveLength(0);
            expect(removalBarText(next)).toBe("Nothing selected");
        }
    });

    it("addresses a nested task by node id and index", () => {
        expect(taskKey("build", 0)).toBe("build::task:0");
        expect(taskKey("docs", 12)).toBe("docs::task:12");
    });

    it("treats only added or proposed nodes as removable", () => {
        expect(isRemovable(agent("a", "A"))).toBe(false);
        expect(isRemovable(agent("a", "A", { added: false }))).toBe(false);
        expect(isRemovable(agent("a", "A", { added: true }))).toBe(true);
        expect(isRemovable(agent("a", "A", { proposed: true }))).toBe(true);
    });
});

describe("marking added nodes", () => {
    const originals = (): FlowEditNode[][] => [[agent("plan", "Plan")], [agent("build", "Build")]];

    function newNodes(state: FlowEditState): FlowEditNode[] {
        return state.columns.flat().filter((node) => node.id !== "plan" && node.id !== "build");
    }

    it("marks a forked branch as added and proposed", () => {
        const forked = forkBranch(createFlowEditState(originals()), 0);

        expect(newNodes(forked)).toHaveLength(1);
        expect(newNodes(forked)[0]).toMatchObject({ added: true, proposed: true });
        expect(isRemovable(findNode(forked, "plan")!)).toBe(false);
        expect(isRemovable(findNode(forked, "build")!)).toBe(false);
    });

    it("marks the proposal created by sending a suggestion as added", () => {
        const sent = sendSuggestion(toggleTag(createFlowEditState(originals()), "build"));

        expect(newNodes(sent)).toHaveLength(1);
        expect(newNodes(sent)[0]).toMatchObject({ added: true, proposed: true });
    });

    it("keeps accepted branches added, relabelled and removable", () => {
        const accepted = acceptDiff(forkBranch(createFlowEditState(originals()), 0));
        const [branch] = newNodes(accepted);

        expect(branch).toMatchObject({ added: true, proposed: false, subtitle: "Added ∥ agent" });
        expect(findNode(accepted, "build")).toEqual(agent("build", "Build"));

        const removed = removeSelected(toggleRemoval(accepted, branch!.id));
        expect(removed.columns).toEqual(originals());
    });
});

describe("selecting items for removal", () => {
    it("toggles several added items independently without touching the flow or composer targets", () => {
        const tagged = toggleTag(createFlowEditState(stages()), "plan");
        const three = select(tagged, "docs", "scan", taskKey("build", 1));

        expect(three.removal).toHaveLength(3);
        expect(three.removal).toEqual(expect.arrayContaining(["docs", "scan", "build::task:1"]));
        expect(removalBarText(three)).toBe("3 selected");
        expect(three.selected).toEqual(["plan"]);
        expect(three.columns).toEqual(stages());
        expect(historyOf(three)).toHaveLength(0);

        const two = toggleRemoval(three, "scan");
        expect(two.removal).toHaveLength(2);
        expect(two.removal).toEqual(expect.arrayContaining(["docs", "build::task:1"]));

        const none = select(two, "docs", taskKey("build", 1));
        expect(none.removal).toEqual([]);
        expect(removalBarText(none)).toBe("Nothing selected");
        expect(removalOf(tagged)).toHaveLength(0);
    });

    it("does not add items to the removal selection when they are tagged for the composer", () => {
        const tagged = toggleTag(createFlowEditState(stages()), "docs");

        expect(removalOf(tagged)).toHaveLength(0);
    });

    it("guards an original node with a message when nothing is selected", () => {
        const state = toggleRemoval(createFlowEditState(stages()), "build");

        expect(removalOf(state)).toHaveLength(0);
        expect(state.removalMessage).toBe("Build is part of the original flow and stays");
        expect(removalBarText(state)).toBe("Build is part of the original flow and stays");
        expect(state.columns).toEqual(stages());
    });

    it("preserves the current selection when an original node is clicked", () => {
        const state = toggleRemoval(select(createFlowEditState(stages()), "docs"), "build");

        expect(state.removal).toEqual(["docs"]);
        expect(removalBarText(state)).toBe("1 selected");
    });

    it("selects a task inside an original node without selecting or guarding the node", () => {
        const guarded = toggleRemoval(createFlowEditState(stages()), "plan");
        const state = toggleRemoval(guarded, taskKey("plan", 0));

        expect(state.removal).toEqual(["plan::task:0"]);
        expect(state.removalMessage).toBe("");
        expect(removalBarText(state)).toBe("1 selected");
    });

    it("clears a previous feedback message when an added item is toggled", () => {
        const guarded = toggleRemoval(createFlowEditState(stages()), "plan");
        const selected = toggleRemoval(guarded, "docs");
        const deselected = toggleRemoval(selected, "docs");

        expect(selected.removalMessage).toBe("");
        expect(deselected.removalMessage).toBe("");
        expect(removalBarText(deselected)).toBe("Nothing selected");
    });
});

describe("removing the selection", () => {
    it("does nothing to the flow or history when nothing is selected", () => {
        const state = createFlowEditState(stages());
        const next = removeSelected(state);

        expect(next.columns).toEqual(stages());
        expect(historyOf(next)).toHaveLength(0);
        expect(removalOf(next)).toHaveLength(0);
    });

    it("removes an added node with its tasks and records one snapshot", () => {
        const selected = select(createFlowEditState(stages()), "docs");
        const next = removeSelected(selected);

        expect(ids(next)).toEqual([["plan"], ["build"], ["audit"], ["ship", "scan"]]);
        expect(next.removal).toEqual([]);
        expect(next.history).toEqual([stages()]);
        expect(next.removalMessage).toBe("Removed 1");
        expect(removalBarText(next)).toBe("Removed 1");
        expect(selected.columns).toEqual(stages());
        expect(historyOf(selected)).toHaveLength(0);
    });

    it("drops a stage column left empty so its neighbours become adjacent", () => {
        const next = removeSelected(select(createFlowEditState(stages()), "audit"));

        expect(ids(next)).toEqual([["plan"], ["build", "docs"], ["ship", "scan"]]);
    });

    it("removes a proposed branch", () => {
        const next = removeSelected(select(createFlowEditState(stages()), "scan"));

        expect(ids(next)).toEqual([["plan"], ["build", "docs"], ["audit"], ["ship"]]);
    });

    it("removes exactly the selected tasks even when several share one node", () => {
        const state = select(createFlowEditState(stages()), taskKey("build", 0), taskKey("build", 2));
        const next = removeSelected(state);

        expect(findNode(next, "build")?.splits).toEqual(["Lint"]);
        expect(findNode(next, "plan")?.splits).toEqual(["Draft notes"]);
        expect(ids(next)).toEqual(ids(state));
        expect(next.removalMessage).toBe("Removed 2");
    });

    it("keeps an original stage whose only task is removed", () => {
        const next = removeSelected(select(createFlowEditState(stages()), taskKey("plan", 0)));

        expect(findNode(next, "plan")?.splits).toEqual([]);
        expect(ids(next)).toEqual(ids(createFlowEditState(stages())));
    });

    it("removes a parent once when both it and its task are selected, and restores both", () => {
        const state = select(createFlowEditState(stages()), taskKey("docs", 0), "docs");
        const removed = removeSelected(state);

        expect(findNode(removed, "docs")).toBeUndefined();
        expect(ids(removed)).toEqual([["plan"], ["build"], ["audit"], ["ship", "scan"]]);
        expect(removed.removalMessage).toBe("Removed 2");
        expect(removed.history).toHaveLength(1);
        expect(undoRemoval(removed).columns).toEqual(stages());
    });

    it("removes a mixed batch across columns and restores it with one undo", () => {
        const state = select(
            createFlowEditState(stages()),
            "audit",
            "scan",
            taskKey("plan", 0),
            taskKey("build", 1),
        );
        const removed = removeSelected(state);

        expect(ids(removed)).toEqual([["plan"], ["build", "docs"], ["ship"]]);
        expect(findNode(removed, "plan")?.splits).toEqual([]);
        expect(findNode(removed, "build")?.splits).toEqual(["Check types", "Format"]);
        expect(removed.removalMessage).toBe("Removed 4");

        const restored = undoRemoval(removed);
        expect(restored.columns).toEqual(stages());
        expect(restored.history).toEqual([]);
    });

    it("drops removed nodes from the composer targets and keeps the rest", () => {
        const tagged = toggleTag(toggleTag(createFlowEditState(stages()), "docs"), "plan");
        const next = removeSelected(select(tagged, "docs"));

        expect(next.selected).toEqual(["plan"]);
    });

    it("closes the split dialog when its node is removed", () => {
        const opened = openSplit(createFlowEditState(stages()), "docs");
        const next = removeSelected(select(opened, "docs"));

        expect(next.split).toBeNull();
    });

    it("leaves the split dialog open when its node survives", () => {
        const opened = setSplitValue(openSplit(createFlowEditState(stages()), "build"), "Typing");
        const next = removeSelected(select(opened, "docs"));

        expect(next.split).toEqual(opened.split);
    });
});

describe("undoing removals", () => {
    it("does nothing when there is no history", () => {
        const state = select(createFlowEditState(stages()), "docs");
        const next = undoRemoval(state);

        expect(next.columns).toEqual(stages());
        expect(historyOf(next)).toHaveLength(0);
        expect(next.removal).toEqual(["docs"]);
    });

    it("restores the batch to its position, clears any selection and says Restored", () => {
        const removed = removeSelected(select(createFlowEditState(stages()), "audit"));
        const reselected = select(removed, "docs");
        const restored = undoRemoval(reselected);

        expect(restored.columns).toEqual(stages());
        expect(restored.removal).toEqual([]);
        expect(restored.history).toEqual([]);
        expect(restored.removalMessage).toBe("Restored");
        expect(removalBarText(restored)).toBe("Restored");
    });

    it("walks back one removal batch at a time, last first", () => {
        const first = removeSelected(select(createFlowEditState(stages()), taskKey("build", 0)));
        const second = removeSelected(select(first, "audit"));
        const third = removeSelected(select(second, taskKey("build", 0), "scan"));

        expect(third.history).toHaveLength(3);
        expect(findNode(third, "build")?.splits).toEqual(["Format"]);

        const backOne = undoRemoval(third);
        expect(backOne.columns).toEqual(second.columns);
        expect(backOne.history).toHaveLength(2);

        const backTwo = undoRemoval(backOne);
        expect(backTwo.columns).toEqual(first.columns);

        const backThree = undoRemoval(backTwo);
        expect(backThree.columns).toEqual(stages());
        expect(backThree.history).toEqual([]);
    });
});

describe("clearing the removal selection", () => {
    it("drops every selected item without altering the flow or history", () => {
        const removed = removeSelected(select(createFlowEditState(stages()), "audit"));
        const selected = select(removed, "docs", "scan");
        const cleared = clearRemoval(selected);

        expect(cleared.removal).toEqual([]);
        expect(cleared.removalMessage).toBe("");
        expect(removalBarText(cleared)).toBe("Nothing selected");
        expect(cleared.columns).toEqual(removed.columns);
        expect(cleared.history).toEqual(removed.history);
    });

    it("dismisses a lingering feedback message", () => {
        const guarded = toggleRemoval(createFlowEditState(stages()), "plan");

        expect(removalBarText(clearRemoval(guarded))).toBe("Nothing selected");
    });
});

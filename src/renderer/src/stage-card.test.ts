import { describe, expect, it } from "vitest";
import type { ViewState } from "#shared/contract.ts";
import { MODELS, PROVIDER_LABELS } from "#shared/models.ts";
import { addModel, cutCountFromPointer, effectiveContestants, pinModel, removeModel, stageCard, stepContestants } from "./stage-card.ts";

const FOOTER = "Routing ranks the pool each run and skips disabled or spent models. Changes apply to the next run.";

const models = [
    { key: "Opus", provider: "claude-code" },
    { key: "Hydrogen", provider: "antigravity" },
    { key: "Sonnet", provider: "claude-code" },
    { key: "GPT-6.2 Sol", provider: "openai" },
] satisfies ViewState["models"];

const mainPools = {
    design: ["Opus", "Hydrogen", "Sonnet"],
    spec: ["Opus", "Hydrogen"],
    "build:build": ["Opus", "Sonnet"],
    "build:test": ["Hydrogen", "GPT-6.2 Sol"],
    verify: ["Opus"],
    audience: ["Opus", "Sonnet"],
};

const base = {
    models, workflowSteps: [], designModelLimit: null, selectedFlowId: "custom:notes",
    flows: [{ id: "feature-ui", label: "UI Build", description: "", stageModelPools: mainPools }],
} as unknown as ViewState;

/** A definition flow on the canvas, with one stage of every kind. */
const custom = {
    ...base,
    flowId: "custom:notes",
    flows: [
        ...base.flows,
        {
            id: "custom:notes", label: "Notes", description: "",
            stageModelPools: {
                ideas: ["Opus", "Hydrogen", "Sonnet"], draft: ["Opus", "Hydrogen"], "work:first": ["Opus", "Sonnet"],
                "work:second": ["Hydrogen", "GPT-6.2 Sol"], proof: ["Sonnet"],
            },
        },
    ],
    flowGraph: {
        key: "r", title: "Notes", completedIds: [],
        stages: [
            { id: "custom-flow:ideas", title: "Ideas", kind: "arena", contestants: 2, detail: "Two models compete." },
            { id: "custom-flow:draft", title: "Draft", kind: "agent" },
            { id: "custom-flow:work", title: "Work", kind: "split", lanes: [{ id: "first", title: "First" }, { id: "second", title: "Second" }] },
            { id: "custom-flow:proof", title: "Proof", kind: "check" },
            { id: "custom-flow:pick", title: "Pick", kind: "user" },
        ],
    },
} as unknown as ViewState;

const ranking = (rows: ReadonlyArray<{ model: string; winRate: number }>) => rows.map(({ model, winRate }) => [model, winRate]);

describe("stageCard", () => {
    it.each([
        ["design", "Design", "Arena", ["Contestants"]],
        ["spec", "Behavior", "Agent", ["Candidates"]],
        ["parallel", "Build & Test", "Split", ["Build models", "Test models"]],
        ["verify", "Verify", "Check", ["Verifier"]],
        ["review", "Review", "You answer", []],
    ])("describes the built-in %s stage", (column, title, kind, labels) => {
        const card = stageCard(base, column)!;
        expect(card).toMatchObject({ title, kind });
        expect(card.pools.map(({ label }) => label)).toEqual(labels);
        expect(card.description).toBeTruthy();
        expect(card.takes).toBeTruthy();
        expect(card.handsOn).toBeTruthy();
        expect(card.footer).toBe(labels.length ? FOOTER : undefined);
        expect(Boolean(card.arena)).toBe(kind === "Arena");
    });

    it.each([
        ["ideas", "Ideas", "Arena", ["Contestants"]],
        ["draft", "Draft", "Agent", ["Candidates"]],
        ["work", "Work", "Split", ["First models", "Second models"]],
        ["proof", "Proof", "Check", ["Verifier"]],
        ["pick", "Pick", "You answer", []],
    ])("describes the flow stage %s by the same rules", (id, title, kind, labels) => {
        const card = stageCard(custom, `custom-flow:${id}`)!;
        expect(card).toMatchObject({ title, kind });
        expect(card.pools.map(({ label }) => label)).toEqual(labels);
        expect(card.description).toBeTruthy();
        expect(card.takes).toBeTruthy();
        expect(card.handsOn).toBeTruthy();
        expect(card.footer).toBe(labels.length ? FOOTER : undefined);
        expect(Boolean(card.arena)).toBe(kind === "Arena");
    });

    it("names a flow stage's handoff after its neighbours, or generically", () => {
        const card = stageCard(custom, "custom-flow:draft")!;
        expect(card.takes).toMatch(/Ideas|previous stage/i);
        expect(card.handsOn).toMatch(/Work|next stage/i);
    });

    it("uses a flow stage's own detail as its brief", () => {
        expect(stageCard(custom, "custom-flow:ideas")!.description).toBe("Two models compete.");
    });

    it("has no card for a stage the canvas doesn't have", () => {
        expect(stageCard(custom, "custom-flow:missing")).toBeNull();
    });
});

describe("stage card ranked lanes", () => {
    it("ranks the pool and the models outside it by the stage's win rates", () => {
        const view = { ...base, routeWeights: { design: { Opus: 0.514, Hydrogen: 0.906, Sonnet: 0.7, "GPT-6.2 Sol": 0.8 } } } as ViewState;
        const [pool] = stageCard(view, "design")!.pools;
        expect(ranking(pool!.rows)).toEqual([["Hydrogen", 91], ["Sonnet", 70], ["Opus", 51]]);
        expect(ranking(pool!.add)).toEqual([["GPT-6.2 Sol", 80]]);
        expect([...pool!.models].sort()).toEqual([...mainPools.design].sort());
    });

    it("sorts the add strip too, with a neutral rate for a model with no weight", () => {
        const view = { ...base, routeWeights: { spec: { Opus: 0.9, Sonnet: 0.4, "GPT-6.2 Sol": 0.8 } } } as ViewState;
        const [pool] = stageCard(view, "spec")!.pools;
        expect(ranking(pool!.rows)).toEqual([["Opus", 90], ["Hydrogen", 67]]);
        expect(ranking(pool!.add)).toEqual([["GPT-6.2 Sol", 80], ["Sonnet", 40]]);
    });

    it("reads every model as neutral before routing has learned anything", () => {
        const [pool] = stageCard(base, "design")!.pools;
        expect(pool!.rows.map(({ winRate }) => winRate)).toEqual([67, 67, 67]);
        expect(pool!.add).toEqual([expect.objectContaining({ model: "GPT-6.2 Sol", winRate: 67 })]);
    });

    it("leaves the add strip empty when every model is in the pool", () => {
        const view = { ...base, flows: [{ ...base.flows[0]!, stageModelPools: { design: MODELS.map(({ key }) => key) } }], models: MODELS.map(({ key, provider }) => ({ key, provider })) } as ViewState;
        expect(stageCard(view, "design")!.pools[0]!.add).toEqual([]);
    });

    it("gives each row its model's provider", () => {
        for (const row of stageCard(base, "design")!.pools[0]!.rows) {
            const { provider } = models.find(({ key }) => key === row.model)!;
            expect([provider, PROVIDER_LABELS[provider]]).toContain(row.provider);
        }
    });

    it("ranks each Build & Test lane by its own route", () => {
        const view = { ...base, routeWeights: {
            build: { Opus: 0.5, Sonnet: 0.8 }, test: { Hydrogen: 0.3, "GPT-6.2 Sol": 0.9 },
        } } as unknown as ViewState;
        const [build, tests] = stageCard(view, "parallel")!.pools;
        expect(ranking(build!.rows)).toEqual([["Sonnet", 80], ["Opus", 50]]);
        expect(ranking(tests!.rows)).toEqual([["GPT-6.2 Sol", 90], ["Hydrogen", 30]]);
    });

    it("ranks flow stages and their split lanes by their canvas node routes", () => {
        const view = { ...custom, routeWeights: {
            "custom-flow:draft": { Opus: 0.2, Hydrogen: 0.6 },
            "custom-flow:work:first": { Opus: 0.4, Sonnet: 0.95 },
            "custom-flow:work:second": { Hydrogen: 0.85, "GPT-6.2 Sol": 0.1 },
        } } as ViewState;
        expect(ranking(stageCard(view, "custom-flow:draft")!.pools[0]!.rows)).toEqual([["Hydrogen", 60], ["Opus", 20]]);
        const [first, second] = stageCard(view, "custom-flow:work")!.pools;
        expect(ranking(first!.rows)).toEqual([["Sonnet", 95], ["Opus", 40]]);
        expect(ranking(second!.rows)).toEqual([["Hydrogen", 85], ["GPT-6.2 Sol", 10]]);
    });

    it("ranks a stage added to UI Build by its node route and saves to UI Build", () => {
        const view = {
            ...base,
            mainFlowGraph: { key: "f", title: "UI Build", completedIds: [], stages: [{ id: "custom-flow:audience", title: "Audience", kind: "agent" }] },
            routeWeights: { "custom-flow:audience": { Opus: 0.3, Sonnet: 0.75 } },
        } as unknown as ViewState;
        const [pool] = stageCard(view, "custom-flow:audience")!.pools;
        expect(ranking(pool!.rows)).toEqual([["Sonnet", 75], ["Opus", 30]]);
        expect(pool!.set(["Opus"])).toEqual({ type: "setStageModels", flowId: "feature-ui", stageId: "audience", models: ["Opus"] });
    });

    it("saves each lane's pool under its existing key", () => {
        const saved = (view: ViewState, column: string) => stageCard(view, column)!.pools.map(({ set }) => set(["Opus"]));
        const action = (flowId: string, stageId: string) => ({ type: "setStageModels", flowId, stageId, models: ["Opus"] });
        expect(saved(base, "design")).toEqual([action("feature-ui", "design")]);
        expect(saved(base, "parallel")).toEqual([action("feature-ui", "build:build"), action("feature-ui", "build:test")]);
        expect(saved(custom, "custom-flow:ideas")).toEqual([action("custom:notes", "ideas")]);
        expect(saved(custom, "custom-flow:work")).toEqual([action("custom:notes", "work:first"), action("custom:notes", "work:second")]);
    });
});

describe("stage card arena contestants", () => {
    it("runs Design's whole pool when no size is stored", () => {
        const { arena } = stageCard(base, "design")!;
        expect(arena).toMatchObject({ count: 3, whole: true, min: 1 });
        expect(arena!.set(null)).toEqual({ type: "setArenaSize", flowId: "feature-ui", stageId: "design", size: null });
        expect(arena!.set(2)).toEqual({ type: "setArenaSize", flowId: "feature-ui", stageId: "design", size: 2 });
    });

    it("keeps Design's stored count, clamped to its pool", () => {
        expect(stageCard({ ...base, designModelLimit: 2 }, "design")!.arena).toMatchObject({ count: 2, whole: false });
        expect(stageCard({ ...base, designModelLimit: 4 }, "design")!.arena).toMatchObject({ count: 3, whole: false });
    });

    it("gives a flow arena a minimum of two and no whole-pool mode", () => {
        const { arena } = stageCard(custom, "custom-flow:ideas")!;
        expect(arena).toMatchObject({ count: 2, whole: false, min: 2 });
        expect(arena!.set(3)).toEqual({ type: "setArenaSize", flowId: "custom:notes", stageId: "ideas", size: 3 });
    });
});

describe("stage card pool helpers", () => {
    it("adds a model to the pool", () => {
        const next = addModel(["Opus"], "Sonnet");
        expect(next).toHaveLength(2);
        expect(next).toEqual(expect.arrayContaining(["Opus", "Sonnet"]));
    });

    it("removes a model but never the last one", () => {
        expect(removeModel(["Opus", "Sonnet"], "Opus")).toEqual(["Sonnet"]);
        expect(removeModel(["Opus"], "Opus")).toEqual(["Opus"]);
    });

    it("pins the pool to one model, which leaves one contestant", () => {
        expect(pinModel("Sonnet")).toEqual(["Sonnet"]);
        expect(effectiveContestants(3, false, pinModel("Sonnet").length)).toBe(1);
    });

    it("resolves the effective contestant count", () => {
        expect(effectiveContestants(2, false, 4)).toBe(2);
        expect(effectiveContestants(2, true, 4)).toBe(4);
        expect(effectiveContestants(null, false, 4)).toBe(4);
        expect(effectiveContestants(9, false, 3)).toBe(3);
        expect(effectiveContestants(0, false, 3)).toBe(1);
        expect(effectiveContestants(1, false, 4, 2)).toBe(2);
    });

    it("steps the count within the minimum and the pool size", () => {
        expect(stepContestants(2, 1, 4)).toBe(3);
        expect(stepContestants(2, -1, 4)).toBe(1);
        expect(stepContestants(1, -1, 4)).toBe(1);
        expect(stepContestants(4, 1, 4)).toBe(4);
        expect(stepContestants(2, -1, 4, 2)).toBe(2);
    });

    it("counts the rows whose midpoint the cut line has passed", () => {
        const midpoints = [10, 30, 50, 70];
        expect(cutCountFromPointer(midpoints, 11)).toBe(1);
        expect(cutCountFromPointer(midpoints, 29)).toBe(1);
        expect(cutCountFromPointer(midpoints, 31)).toBe(2);
        expect(cutCountFromPointer(midpoints, 55)).toBe(3);
        expect(cutCountFromPointer(midpoints, 500)).toBe(4);
        expect(cutCountFromPointer(midpoints, 0)).toBe(1);
        expect(cutCountFromPointer(midpoints, 0, 2)).toBe(2);
    });
});

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModalView } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";
import {
    extractRequirements,
    reviewDurations,
    type ReviewDuration,
    type ReviewRequirement,
} from "./review-brief.ts";

describe("extractRequirements", () => {
    it("returns [] for undefined, empty input, or specs without matching headings", () => {
        expect(extractRequirements(undefined)).toEqual([]);
        expect(extractRequirements("")).toEqual([]);
        expect(extractRequirements("   \n\t  ")).toEqual([]);
        expect(
            extractRequirements(`
# Feature Spec

## Overview
Just a prose summary with no acceptance criteria or requirements heading.

- Unrelated bullet outside matching headings
`),
        ).toEqual([]);
    });

    it("returns [] when an Acceptance Criteria heading has no list items", () => {
        const spec = `
## Acceptance Criteria
Prose only, without any numbered or bulleted items.

## Notes
- Not under Acceptance Criteria
`;
        expect(extractRequirements(spec)).toEqual([]);
    });

    it("extracts numbered items under Acceptance Criteria, tags them R1..Rn, and strips numbering and markdown emphasis", () => {
        const spec = `
# Final Review — Three-Beat Triptych

## Overview
Three-column comparison.

## Acceptance Criteria
1. **Beat 1** shows the prompt
2. Renders *inline* diff summary with __segmented__ _duration_ pills
10. Preserves Send back behavior without requiring notes

## Behavior triage
### Important (must implement)
- Three-beat triptych comparison layout
`;
        const items: ReviewRequirement[] = extractRequirements(spec);
        expect(items).toEqual([
            { tag: "R1", text: "Beat 1 shows the prompt" },
            { tag: "R2", text: "Renders inline diff summary with segmented duration pills" },
            { tag: "R3", text: "Preserves Send back behavior without requiring notes" },
        ]);
    });

    it("supports any heading level and case-insensitive matching, including bulleted lists", () => {
        const spec = `
#### acceptance criteria
- **Left column** displays the original request
* *Right column* shows the live preview
`;
        expect(extractRequirements(spec)).toEqual([
            { tag: "R1", text: "Left column displays the original request" },
            { tag: "R2", text: "Right column shows the live preview" },
        ]);
    });

    it("falls back to a Requirements heading when Acceptance Criteria is absent", () => {
        const spec = `
### requirements
1. **Header** displays the feature title
- Footer allows **Pass** or *Send back*
`;
        expect(extractRequirements(spec)).toEqual([
            { tag: "R1", text: "Header displays the feature title" },
            { tag: "R2", text: "Footer allows Pass or Send back" },
        ]);
    });

    it("prefers Acceptance Criteria over Requirements when both are present", () => {
        const spec = `
## Requirements
1. Older general requirement

## Acceptance Criteria
1. **Pinned** criterion wins
`;
        expect(extractRequirements(spec)).toEqual([
            { tag: "R1", text: "Pinned criterion wins" },
        ]);
    });
});

describe("reviewDurations", () => {
    it("always includes total even when there are no runs", () => {
        const empty: ReviewDuration[] = reviewDurations([]);
        expect(empty).toEqual([{ label: "total", ms: 0 }]);
    });

    it("sums design, combines parallel and build into build, and sums all stages into total in order", () => {
        const durations = reviewDurations([
            { stage: "verify", activeMs: 15_000 },
            { stage: "build", activeMs: 20_000 },
            { stage: "design", activeMs: 12_000 },
            { stage: "parallel", activeMs: 40_000 },
            { stage: "spec", activeMs: 8_000 },
            { stage: "design", activeMs: 3_000 },
        ]);
        expect(durations).toEqual([
            { label: "design", ms: 15_000 },
            { label: "build", ms: 60_000 },
            { label: "total", ms: 98_000 },
        ]);
    });

    it("treats null activeMs as 0 and omits design or build when their sum is 0", () => {
        expect(
            reviewDurations([
                { stage: "design", activeMs: null },
                { stage: "parallel", activeMs: 25_000 },
                { stage: "build", activeMs: null },
            ]),
        ).toEqual([
            { label: "build", ms: 25_000 },
            { label: "total", ms: 25_000 },
        ]);

        expect(
            reviewDurations([
                { stage: "design", activeMs: 9_000 },
                { stage: "spec", activeMs: 4_000 },
                { stage: "build", activeMs: 0 },
            ]),
        ).toEqual([
            { label: "design", ms: 9_000 },
            { label: "total", ms: 13_000 },
        ]);

        expect(
            reviewDurations([
                { stage: "design", activeMs: null },
                { stage: "parallel", activeMs: 0 },
            ]),
        ).toEqual([{ label: "total", ms: 0 }]);
    });
});

describe("showReview brief fields", () => {
    let root = "";
    let db: Db;

    beforeEach(async () => {
        root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-review-brief-")));
        db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
        const now = Date.now();
        db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
        db.insert(t.projects).values({ id: "p1", path: root, name: "repo", baseBranch: "main", overrides: null }).run();
        db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    });

    afterEach(async () => {
        if (root) await rm(root, { recursive: true, force: true });
    });

    function makeOrchestrator(): Orchestrator {
        return new Orchestrator({
            db,
            runtime: { run: async () => { throw new Error("unexpected runtime call"); } } as unknown as AgentRuntime,
            broker: new PermissionBroker(() => {}, () => {}),
            hub: new RunHub(() => {}),
            emitState: () => {},
            emitFlow: () => {},
            pickProject: async () => root,
            scratchRoot: path.join(root, "scratch"),
            log: () => {},
        });
    }

    function insertReviewFeature(opts: {
        id: string;
        idea: string;
        spec?: string;
        specModel?: string;
    }) {
        db.insert(t.features).values({
            id: opts.id,
            projectId: "p1",
            idea: opts.idea,
            status: "waiting",
            stage: "review",
            iteration: 2,
            branch: `arbiter/${opts.id}`,
            checkpoint: {
                id: opts.id,
                projectId: "p1",
                repo: root,
                baseBranch: "main",
                idea: opts.idea,
                iteration: 2,
                stage: "review",
                step: "waiting",
                designModels: ["Hydrogen"],
                prototypes: [
                    {
                        id: "proto-1",
                        modelKey: "Hydrogen",
                        name: "Triptych",
                        pitch: "Three columns",
                        html: "<div>preview</div>",
                    },
                ],
                pickedProtoId: "proto-1",
                revisionFeedback: "",
                ...(opts.spec !== undefined ? { spec: opts.spec } : {}),
                ...(opts.specModel !== undefined ? { specModel: opts.specModel } : {}),
                tasks: [],
                verifier: "Opus",
                featureBranch: `arbiter/${opts.id}`,
                lit: [],
            },
        }).run();
    }

    it("populates title, verbatim request, extracted requirements, feature-scoped durations, and specModel on the review modal", async () => {
        const idea = "Add a three-beat final review card\n\nKeep the verbatim prompt visible alongside requirements and duration pills.";
        const spec = `
## Acceptance Criteria
1. **Beat 1** shows the verbatim request
2. Top bar shows *segmented* duration pills
`;
        insertReviewFeature({
            id: "f-cur",
            idea,
            spec,
            specModel: "Hydrogen",
        });
        db.insert(t.features).values({
            id: "f-other",
            projectId: "p1",
            idea: "Other merged feature",
            status: "merged",
            stage: "review",
        }).run();

        db.insert(t.stageRuns).values([
            { id: "r1", featureId: "f-cur", stage: "design", role: "design:Hydrogen", modelKey: "Hydrogen", threadId: "t1", status: "done", activeMs: 18_000 },
            { id: "r2", featureId: "f-cur", stage: "spec", role: "behavior", modelKey: "Hydrogen", threadId: "t2", status: "done", activeMs: 7_000 },
            { id: "r3", featureId: "f-cur", stage: "parallel", role: "build:1", modelKey: "Sonnet", threadId: "t3", status: "done", activeMs: 42_000 },
            { id: "r4", featureId: "f-cur", stage: "verify", role: "verify:feature", modelKey: "Opus", threadId: "t4", status: "done", activeMs: null },
            // Must not leak into f-cur's durations:
            { id: "r5", featureId: "f-other", stage: "design", role: "design:Sonnet", modelKey: "Sonnet", threadId: "t5", status: "done", activeMs: 99_000 },
        ]).run();

        const orch = makeOrchestrator();
        await orch.init();
        await Promise.resolve();

        const modal: ModalView | null = orch.view().modal;
        expect(modal?.kind).toBe("review");
        if (modal?.kind !== "review") throw new Error(`Expected review modal, got ${modal?.kind}`);

        expect(modal.title).toBe("Add a three-beat final review card");
        expect(modal.request).toBe(idea);
        expect(modal.specModel).toBe("Hydrogen");
        expect(modal.requirements).toEqual([
            { tag: "R1", text: "Beat 1 shows the verbatim request" },
            { tag: "R2", text: "Top bar shows segmented duration pills" },
        ]);
        expect(modal.durations).toEqual([
            { label: "design", ms: 18_000 },
            { label: "build", ms: 42_000 },
            { label: "total", ms: 67_000 },
        ]);
    });

    it("trims a long first-line title to about 80 characters and handles missing spec, specModel, and stage runs", async () => {
        const longFirstLine =
            "Refactor the entire review modal layout so every requirement item maps cleanly across prototype and end UI stages without horizontal overflow";
        const idea = `${longFirstLine}\nSecond line should not appear in title.`;

        insertReviewFeature({
            id: "f-long",
            idea,
        });

        const orch = makeOrchestrator();
        await orch.init();
        await Promise.resolve();

        const modal = orch.view().modal;
        expect(modal?.kind).toBe("review");
        if (modal?.kind !== "review") throw new Error(`Expected review modal, got ${modal?.kind}`);

        expect(modal.request).toBe(idea);
        expect(modal.title.length).toBeGreaterThanOrEqual(40);
        expect(modal.title.length).toBeLessThanOrEqual(83);
        expect(modal.title).not.toContain("Second line");
        expect(longFirstLine.startsWith(modal.title.replace(/(?:…|\.\.\.)$/, ""))).toBe(true);
        expect(modal.requirements).toEqual([]);
        expect(modal.durations).toEqual([{ label: "total", ms: 0 }]);
        expect(modal.specModel).toBeUndefined();
    });
});

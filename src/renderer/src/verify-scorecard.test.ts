import { describe, expect, it } from "vitest";
import type { VerifyRound, VerifyState, VerifyTaskState } from "#shared/contract.ts";
import { overallState, verifyScorecard, type CheckState } from "./verify-scorecard.ts";

const behaviorTexts = ["Save changes", "Edit name", "Cancel edits", "Change email", "Reset password", "Close account"] as const;
const spec = {
    title: "Account settings",
    text: "# Account settings\n\nUsers can manage their account.",
    behaviors: [...behaviorTexts],
};

const task: VerifyTaskState = {
    taskId: "settings",
    title: "Account settings",
    status: "done",
    round: 1,
    maxRounds: 3,
    fixing: [],
};

const round: VerifyRound = {
    taskId: task.taskId,
    taskTitle: task.title,
    round: 1,
    verifier: "Verifier",
    verdict: "pass",
    summary: "Verification finished",
    findings: [],
    at: 100,
};

function results(build: "passed" | "failed", code: "passed" | "failed", behavior: string) {
    return {
        build: { status: build, evidence: `Build evidence for ${behavior}` },
        code: { status: code, evidence: `Code evidence for ${behavior}` },
    };
}

describe("overallState", () => {
    const cases: Array<[CheckState, CheckState, CheckState]> = [
        ["waiting", "waiting", "waiting"],
        ["waiting", "checking", "checking"],
        ["waiting", "passed", "waiting"],
        ["waiting", "failed", "failed"],
        ["checking", "checking", "checking"],
        ["checking", "passed", "checking"],
        ["checking", "failed", "failed"],
        ["passed", "passed", "passed"],
        ["passed", "failed", "failed"],
        ["failed", "failed", "failed"],
    ];

    it.each(cases)("combines %s and %s as %s in either column order", (build, code, expected) => {
        expect(overallState(build, code)).toBe(expected);
        expect(overallState(code, build)).toBe(expected);
    });
});

describe("verifyScorecard", () => {
    it("returns null when the verify state or its spec is absent", () => {
        expect(verifyScorecard(undefined)).toBeNull();
        expect(verifyScorecard({ tasks: [task], rounds: [round] })).toBeNull();
    });

    it("shows an empty score and no segments when the spec has no behaviors", () => {
        expect(verifyScorecard({ spec: { ...spec, behaviors: [] }, tasks: [], rounds: [] })).toMatchObject({
            rows: [],
            segments: [],
            total: 0,
            passed: 0,
            buildPassed: 0,
            codePassed: 0,
            scoreLabel: "No behaviors to verify",
            buildLabel: "Build 0/0",
            codeLabel: "Code 0/0",
        });
    });

    it("uses the newest timestamp with results and keeps evidence and segments in spec order", () => {
        const behaviors = spec.behaviors.map((behavior, index) =>
            results(index === 1 ? "failed" : "passed", index === 4 ? "failed" : "passed", behavior),
        );
        const verify: VerifyState = {
            spec,
            tasks: [{ ...task, status: "failed", round: 3 }],
            rounds: [
                { ...round, round: 2, at: 200, verdict: "fail", behaviors },
                { ...round, behaviors: spec.behaviors.map((behavior) => results("passed", "passed", behavior)) },
                { ...round, round: 3, at: 300, verdict: "fail" },
            ],
        };

        expect(verifyScorecard(verify)).toMatchObject({
            title: spec.title,
            specText: spec.text,
            total: 6,
            passed: 4,
            buildPassed: 5,
            codePassed: 5,
            scoreLabel: "4 of 6 passed",
            buildLabel: "Build 5/6",
            codeLabel: "Code 5/6",
            outcome: "Sent back for fixes: 2 behaviors failed",
            segments: ["passed", "failed", "passed", "passed", "failed", "passed"],
            rows: behaviors.map(({ build, code }, index) => ({
                text: spec.behaviors[index],
                build: build.status,
                code: code.status,
                overall: index === 1 || index === 4 ? "failed" : "passed",
                buildEvidence: build.evidence,
                codeEvidence: code.evidence,
            })),
        });
    });

    it("leaves missing results waiting when no task is verifying", () => {
        const verify: VerifyState = {
            spec,
            tasks: [{ ...task, status: "running" }],
            rounds: [{ ...round, behaviors: [results("passed", "passed", behaviorTexts[0])] }],
        };

        const scorecard = verifyScorecard(verify);
        expect(scorecard).toMatchObject({
            scoreLabel: "1 of 6 passed",
            buildLabel: "Build 1/6",
            codeLabel: "Code 1/6",
            segments: ["passed", "waiting", "waiting", "waiting", "waiting", "waiting"],
        });
        expect(scorecard?.rows.slice(1)).toMatchObject(
            spec.behaviors.slice(1).map((text) => ({ text, build: "waiting", code: "waiting", overall: "waiting" })),
        );
    });

    it("shows first-round checking for every behavior before results arrive", () => {
        expect(verifyScorecard({ spec, tasks: [{ ...task, status: "verifying" }], rounds: [] })).toMatchObject({
            round: 1,
            maxRounds: 3,
            outcome: "Checking 6 behaviors",
            scoreLabel: "0 of 6 passed",
            buildLabel: "Build 0/6",
            codeLabel: "Code 0/6",
            segments: Array(6).fill("checking"),
            rows: spec.behaviors.map((text) => ({ text, build: "checking", code: "checking", overall: "checking" })),
        });
    });

    it("carries forward each passed check and re-checks failed or missing checks", () => {
        const behaviors = [
            results("passed", "passed", behaviorTexts[0]),
            results("passed", "failed", behaviorTexts[1]),
            results("failed", "passed", behaviorTexts[2]),
            results("failed", "failed", behaviorTexts[3]),
        ] as const;
        const verify: VerifyState = {
            spec,
            tasks: [{ ...task, status: "verifying", round: 2 }],
            rounds: [{ ...round, verdict: "fail", behaviors: [...behaviors] }],
        };

        expect(verifyScorecard(verify)).toMatchObject({
            round: 2,
            maxRounds: 3,
            outcome: "Re-checking 5 behaviors",
            scoreLabel: "1 of 6 passed",
            buildLabel: "Build 2/6",
            codeLabel: "Code 2/6",
            segments: ["passed", "checking", "checking", "checking", "checking", "checking"],
            rows: [
                { build: "passed", code: "passed", overall: "passed" },
                { build: "passed", code: "checking", overall: "checking", buildEvidence: behaviors[1].build.evidence },
                { build: "checking", code: "passed", overall: "checking", codeEvidence: behaviors[2].code.evidence },
                { build: "checking", code: "checking", overall: "checking" },
                { build: "checking", code: "checking", overall: "checking" },
                { build: "checking", code: "checking", overall: "checking" },
            ],
        });
    });

    it("shows the all-passed outcome when the completed round passes every check", () => {
        const behaviors = spec.behaviors.map((behavior) => results("passed", "passed", behavior));
        expect(verifyScorecard({ spec, tasks: [task], rounds: [{ ...round, behaviors }] })).toMatchObject({
            outcome: "All behaviors passed",
            scoreLabel: "6 of 6 passed",
            buildLabel: "Build 6/6",
            codeLabel: "Code 6/6",
            segments: Array(6).fill("passed"),
            rows: spec.behaviors.map((text) => ({ text, build: "passed", code: "passed", overall: "passed" })),
        });
    });
});

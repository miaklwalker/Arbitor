import { describe, expect, it } from "vitest";
import type { AccountStatus, OnboardingView } from "#shared/contract.ts";
import { DEFAULT_STAGE_CONFIGS } from "#shared/models.ts";
import { CALIBRATION_QUESTIONS } from "../../main/onboarding/onboarding.ts";
import { backdropPeeks, onboardingKey, primaryAction } from "./onboarding-keys.ts";

const account = (state: AccountStatus["state"]): AccountStatus[] => [
    { provider: "claude-code", label: "Claude Code", state, models: state === "connected" ? ["Opus", "Sonnet"] : [] },
    { provider: "antigravity", label: "Antigravity", state, models: state === "connected" ? ["Carbon", "Neon"] : [] },
];
const view = (over: Partial<OnboardingView>): OnboardingView => ({
    kind: "onboarding",
    step: "connect",
    accounts: account("connected"),
    scan: { kind: "idle" },
    stageConfigs: DEFAULT_STAGE_CONFIGS,
    verifyBlocked: false,
    calibration: { index: 0, total: 4, question: CALIBRATION_QUESTIONS[0] ?? null, picks: {}, skipped: false },
    ...over,
});
const free = { onButton: false, modifier: false };

describe("onboarding keyboard (§6, §5.4, §10.12)", () => {
    it("swallows Escape on every step", () => {
        for (const step of ["connect", "scan", "propose", "calibrate", "ready"] as const) expect(onboardingKey(view({ step }), "Escape", free)).toBe("swallow");
    });

    it("Enter runs the enabled primary button", () => {
        expect(onboardingKey(view({ step: "connect" }), "Enter", free)).toEqual({ type: "onboarding.continue" });
        expect(onboardingKey(view({ step: "scan" }), "Enter", free)).toEqual({ type: "onboarding.continue" });
        expect(onboardingKey(view({ step: "propose" }), "Enter", free)).toEqual({ type: "onboarding.continue" });
        expect(onboardingKey(view({ step: "ready" }), "Enter", free)).toEqual({ type: "onboarding.finish" });
    });

    it("Enter does nothing when the primary button is disabled", () => {
        expect(onboardingKey(view({ step: "connect", accounts: account("detecting") }), "Enter", free)).toBeNull();
        expect(onboardingKey(view({ step: "connect", accounts: account("missing") }), "Enter", free)).toBeNull();
        expect(onboardingKey(view({ step: "scan", scan: { kind: "scanning", path: "/r" } }), "Enter", free)).toBeNull();
        expect(onboardingKey(view({ step: "propose", verifyBlocked: true }), "Enter", free)).toBeNull();
        expect(primaryAction(view({ step: "calibrate" }))).toBeNull();
    });

    it("Enter on another focused button is left to that button", () => {
        expect(onboardingKey(view({ step: "ready" }), "Enter", { onButton: true, modifier: false })).toBeNull();
    });

    it("A/1 and B/2 pick the current question only on calibrate", () => {
        const q = CALIBRATION_QUESTIONS[0]!;
        for (const [key, choice] of [["a", "a"], ["A", "a"], ["1", "a"], ["b", "b"], ["B", "b"], ["2", "b"]] as const) {
            expect(onboardingKey(view({ step: "calibrate" }), key, free)).toEqual({ type: "onboarding.pick", questionId: q.id, choice });
        }
        expect(onboardingKey(view({ step: "propose" }), "a", free)).toBeNull();
        expect(onboardingKey(view({ step: "calibrate", calibration: { index: 4, total: 4, question: null, picks: {}, skipped: false } }), "a", free)).toBeNull();
        expect(onboardingKey(view({ step: "calibrate" }), "a", { onButton: false, modifier: true })).toBeNull();
        expect(onboardingKey(view({ step: "calibrate" }), "c", free)).toBeNull();
    });
});

describe("backdrop (§6)", () => {
    it("never peeks during onboarding", () => {
        expect(backdropPeeks({ moving: false, modal: { kind: "onboarding" } }, false)).toBe(false);
        expect(backdropPeeks({ moving: false, modal: { kind: "idea" } }, false)).toBe(true);
        expect(backdropPeeks({ moving: true, modal: null }, false)).toBe(false);
    });
});

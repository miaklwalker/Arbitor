import type { Action, OnboardingView } from "#shared/contract.ts";

/** The step's primary button (Continue / Looks right / Describe a feature), if it has one. */
export function primaryAction(modal: OnboardingView): { enabled: boolean; action: Action } | null {
    const detecting = modal.accounts.some((a) => a.state === "detecting");
    const connected = modal.accounts.some((a) => a.state === "connected");
    switch (modal.step) {
        case "connect":
            return { enabled: !detecting && connected, action: { type: "onboarding.continue" } };
        case "scan":
            return { enabled: modal.scan.kind !== "scanning", action: { type: "onboarding.continue" } };
        case "propose":
            return { enabled: !modal.verifyBlocked, action: { type: "onboarding.continue" } };
        case "ready":
            return { enabled: true, action: { type: "onboarding.finish" } };
        default:
            return null;
    }
}

/**
 * §6 keyboard rules: Escape does nothing (swallowed), Enter runs the enabled
 * primary button unless focus is on another button, A/1 and B/2 pick on calibrate.
 * Returns the action to send, "swallow" to only prevent the default, or null.
 */
export function onboardingKey(modal: OnboardingView, key: string, opts: { onButton: boolean; modifier: boolean }): Action | "swallow" | null {
    if (opts.modifier) return null;
    if (key === "Escape") return "swallow";
    if (key === "Enter") {
        if (opts.onButton) return null;
        const p = primaryAction(modal);
        return p?.enabled ? p.action : null;
    }
    const q = modal.calibration.question;
    if (modal.step !== "calibrate" || !q) return null;
    const k = key.toLowerCase();
    const choice = k === "a" || k === "1" ? "a" : k === "b" || k === "2" ? "b" : null;
    return choice ? { type: "onboarding.pick", questionId: q.id, choice } : null;
}

/** Whether a backdrop click may peek at the canvas: never during onboarding or while work moves (prompts aside). */
export function backdropPeeks(view: { moving: boolean; modal: { kind: string } | null }, interrupt: boolean): boolean {
    if (interrupt) return true;
    return !view.moving && view.modal?.kind !== "onboarding";
}

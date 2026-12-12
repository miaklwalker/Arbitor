import type { VerifyRound, VerifyState } from "#shared/contract.ts";

export type CheckState = "waiting" | "checking" | "passed" | "failed";

export interface ScorecardRow {
    text: string;
    build: CheckState;
    code: CheckState;
    overall: CheckState;
    buildEvidence?: string;
    codeEvidence?: string;
}

export interface Scorecard {
    title: string;
    specText: string;
    rows: ScorecardRow[];
    total: number;
    passed: number;
    buildPassed: number;
    codePassed: number;
    scoreLabel: string;
    buildLabel: string;
    codeLabel: string;
    outcome: string;
    round: number;
    maxRounds: number;
    segments: CheckState[];
}

/** Combine Build and Code check states into a single behavior state. */
export function overallState(build: CheckState, code: CheckState): CheckState {
    if (build === "failed" || code === "failed") return "failed";
    if (build === "passed" && code === "passed") return "passed";
    if (build === "checking" || code === "checking") return "checking";
    return "waiting";
}

function newestRound(rounds: VerifyRound[], requireBehaviors: boolean): VerifyRound | undefined {
    let best: VerifyRound | undefined;
    for (const r of rounds) {
        if (requireBehaviors && !r.behaviors) continue;
        if (!best || r.at >= best.at) best = r;
    }
    return best;
}

/** Derive the Verify Scorecard view model from the current VerifyState. */
export function verifyScorecard(verify: VerifyState | undefined): Scorecard | null {
    if (!verify?.spec) return null;

    const { title, text: specText, behaviors } = verify.spec;
    const latestWithBehaviors = newestRound(verify.rounds, true);
    const latestAny = newestRound(verify.rounds, false);
    const inProgress = verify.tasks.some((t) => t.status === "verifying");

    const rows: ScorecardRow[] = behaviors.map((text, index) => {
        const entry = latestWithBehaviors?.behaviors?.[index];
        let build: CheckState;
        let code: CheckState;
        let buildEvidence: string | undefined;
        let codeEvidence: string | undefined;

        if (inProgress) {
            if (entry?.build.status === "passed") {
                build = "passed";
                buildEvidence = entry.build.evidence;
            } else {
                build = "checking";
            }
            if (entry?.code.status === "passed") {
                code = "passed";
                codeEvidence = entry.code.evidence;
            } else {
                code = "checking";
            }
        } else {
            if (entry?.build) {
                build = entry.build.status;
                buildEvidence = entry.build.evidence;
            } else {
                build = "waiting";
            }
            if (entry?.code) {
                code = entry.code.status;
                codeEvidence = entry.code.evidence;
            } else {
                code = "waiting";
            }
        }

        const overall = overallState(build, code);
        return {
            text,
            build,
            code,
            overall,
            ...(buildEvidence !== undefined ? { buildEvidence } : {}),
            ...(codeEvidence !== undefined ? { codeEvidence } : {}),
        };
    });

    const total = rows.length;
    const passed = rows.filter((r) => r.overall === "passed").length;
    const buildPassed = rows.filter((r) => r.build === "passed").length;
    const codePassed = rows.filter((r) => r.code === "passed").length;

    const round = Math.max(0, ...verify.tasks.map((t) => t.round), ...verify.rounds.map((r) => r.round));
    const taskMaxRounds = verify.tasks.reduce((max, t) => Math.max(max, t.maxRounds), 0);
    const maxRounds = taskMaxRounds > 0 ? taskMaxRounds : 3;

    const scoreLabel = total === 0 ? "No behaviors to verify" : `${passed} of ${total} passed`;
    const buildLabel = `Build ${buildPassed}/${total}`;
    const codeLabel = `Code ${codePassed}/${total}`;
    const segments: CheckState[] = total === 0 ? [] : rows.map((r) => r.overall);

    let outcome = "";
    if (inProgress) {
        const checkingCount = rows.filter((r) => r.overall === "checking").length;
        const afterRound1 = round > 1 || verify.rounds.length > 0;
        outcome = afterRound1 ? `Re-checking ${checkingCount} behaviors` : `Checking ${checkingCount} behaviors`;
    } else if (total > 0 && passed === total) {
        outcome = "All behaviors passed";
    } else {
        const failedCount = rows.filter((r) => r.overall === "failed").length;
        if (failedCount > 0 || latestAny?.verdict === "fail") {
            outcome = `Sent back for fixes: ${failedCount} behaviors failed`;
        } else if (total > 0) {
            outcome = "Waiting to verify";
        } else if (latestAny?.verdict === "pass") {
            outcome = "All behaviors passed";
        }
    }

    return {
        title,
        specText,
        rows,
        total,
        passed,
        buildPassed,
        codePassed,
        scoreLabel,
        buildLabel,
        codeLabel,
        outcome,
        round,
        maxRounds,
        segments,
    };
}

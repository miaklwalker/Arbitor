import type { VerifyState } from "#shared/contract.ts";

/** Track nodes the verifier sent back that are fixing right now. */
export function fixingNodeIds(verify: VerifyState | undefined): string[] {
    return (verify?.tasks ?? []).flatMap((task) => task.fixing.map((track) => `p_${track}_${task.taskId}`));
}

/** The quiet line under the Verify node: where the loop stands. */
export function verifyLabel(verify: VerifyState | undefined): string | null {
    const tasks = (verify?.tasks ?? []).filter((t) => t.round > 0);
    if (tasks.length === 0) return null;
    const max = tasks[0]?.maxRounds ?? 3;
    const fixing = tasks.filter((t) => t.fixing.length > 0);
    if (fixing.length) return `sent back · round ${Math.max(...fixing.map((t) => t.round))}/${max}`;
    const verifying = tasks.filter((t) => t.status === "verifying");
    if (verifying.length) return `round ${Math.max(...verifying.map((t) => t.round))}/${max}`;
    if (tasks.every((t) => t.status === "done")) return "passed";
    return null;
}

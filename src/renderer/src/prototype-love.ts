import type { Prototype } from "#shared/contract.ts";

type DesignSteer = { mode: "more"; protoName: string } | { mode: "none" };

export const designIdleStatus = "Love as many as you like. It doesn't select anything.";

export function designSteerStatus(steer: DesignSteer, round: number, modelCount: number): string {
    return steer.mode === "more"
        ? `Ready to send "${steer.protoName}" to all ${modelCount} models.`
        : `Ready to discard Round ${round} and request ${modelCount} fresh prototypes.`;
}

export function designStatusLine({ prototypes, hiddenIds, pickedId }: {
    prototypes: { id: string; name: string; loved?: boolean }[];
    hiddenIds: string[];
    pickedId?: string;
}): string {
    const loved = prototypes.filter((prototype) => prototype.loved);
    const picked = prototypes.find(({ id }) => id === pickedId);
    if (picked) {
        const otherNames = loved.filter(({ id }) => id !== picked.id).map(({ name }) => name);
        return `Building from ${picked.name}.` +
            (otherNames.length ? ` Also loved, not used to build: ${otherNames.join(", ")}.` : "");
    }
    const hidden = prototypes.filter(({ id }) => hiddenIds.includes(id));
    if (hidden.length) {
        return `Hidden: ${hidden.map(({ name, loved }) => loved ? `${name} (still loved ♥)` : name).join(", ")}`;
    }
    return loved.length
        ? `${loved.length} loved. Nothing selected yet.`
        : designIdleStatus;
}

export function shouldToggleLove(event: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    targetIsTextField: boolean;
}, hoveredId: string | null, hiddenIds: string[]): boolean {
    return (event.key === "l" || event.key === "L") &&
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.targetIsTextField &&
        hoveredId !== null && !hiddenIds.includes(hoveredId);
}

/** Batch count label for the filmstrip drawer header. */
export function roundBatchLabel(count: number): string {
    return count === 1 ? "1 batch" : `${count} batches`;
}

/** Design Arena header label for the currently viewed round. */
export function roundHeading(round: number, live: boolean): string {
    return `DESIGN ARENA · ROUND ${round} (${live ? "LIVE" : "ARCHIVED"})`;
}

/** Visual state of a candidate's filmstrip tile; loved wins over source. */
export function tileState(p: Prototype, sourceIds: readonly string[] | undefined): "loved" | "source" | "plain" {
    if (p.loved) return "loved";
    if (sourceIds?.includes(p.id)) return "source";
    return "plain";
}

/** Title and subtitle copy for the Design Arena action dock. */
export function arenaDock(input: {
    viewedRound: number;
    liveRound: number;
    modelCount: number;
    staged?: { name: string; round: number };
}): { title: string; subtitle: string } {
    if (input.staged) {
        return {
            title: `Remix "${input.staged.name}" (Round ${input.staged.round}) across ${input.modelCount} models`,
            subtitle: `Adds Round ${input.liveRound + 1} to the top of the filmstrip (note is optional)`,
        };
    }
    if (input.viewedRound === input.liveRound) {
        return {
            title: `Want another round across all ${input.modelCount} models?`,
            subtitle: `Click "More like this" above, or reject all ${input.modelCount} below.`,
        };
    }
    return {
        title: `Viewing Round ${input.viewedRound} · Pin any card to compare against Round ${input.liveRound}`,
        subtitle: "Earlier rounds stay archived in the filmstrip rail.",
    };
}

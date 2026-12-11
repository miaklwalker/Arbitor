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

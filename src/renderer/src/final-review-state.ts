import { formatDuration } from "./run-duration.ts";

/** Which requirement is being traced across the final review's previews. */
export interface Spotlight {
    pinned: string | null;
    hovered: string | null;
}

export const NO_SPOTLIGHT: Spotlight = { pinned: null, hovered: null };

export type SpotlightEvent = { type: "hover"; tag: string } | { type: "leave" } | { type: "click"; tag: string };

export function spotlightReducer(state: Spotlight, event: SpotlightEvent): Spotlight {
    switch (event.type) {
        case "hover":
            return { ...state, hovered: event.tag };
        case "leave":
            return { ...state, hovered: null };
        case "click":
            // Unpinning clears the highlight even though the pointer is still on the item.
            return state.pinned === event.tag ? NO_SPOTLIGHT : { ...state, pinned: event.tag };
    }
}

export function activeTag(state: Spotlight): string | null {
    return state.pinned ?? state.hovered;
}

/** What one press of Esc closes: the preview dialog sits above the feedback composer. */
export function escapeTarget(state: { previewOpen: boolean; composerOpen: boolean }): "preview" | "composer" | null {
    if (state.previewOpen) return "preview";
    return state.composerOpen ? "composer" : null;
}

export function durationPills(durations: ReadonlyArray<{ label: string; ms: number }>): { label: string; value: string }[] {
    return durations.map(({ label, ms }) => ({ label, value: formatDuration(ms) }));
}

export function diffSummary(files: ReadonlyArray<{ additions: number; deletions: number }>): string {
    if (files.length === 0) return "No file changes";
    const added = files.reduce((sum, file) => sum + file.additions, 0);
    const removed = files.reduce((sum, file) => sum + file.deletions, 0);
    return `${files.length} file${files.length === 1 ? "" : "s"} changed (+${added} −${removed})`;
}

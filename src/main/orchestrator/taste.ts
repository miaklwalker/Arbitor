export interface TasteContext {
    projectId: string;
    workTypes: readonly string[];
}

export type TasteScope =
    | { kind: "global" }
    | { kind: "project"; projectId: string }
    | { kind: "work-type"; workType: string };

export interface TasteEvidence {
    id: string;
    stage: string;
    kind: string;
    data: unknown;
}

export interface TasteNoteDraft {
    scope: TasteScope;
    text: string;
    evidenceIds: string[];
}

export interface TasteStore {
    /** Return applicable guidance in specificity order, bounded for prompt use. */
    list(context: TasteContext): string[];
    /** Save notes atomically and make retries for the same batch idempotent. */
    save(batchId: string, notes: readonly TasteNoteDraft[]): void;
}

export interface ReviewTasteInput {
    idea: string;
    spec: string;
    summary: string;
    diff: string;
    notes: readonly string[];
}

export function withTasteGuidance(system: string, notes: readonly string[]): string {
    if (notes.length === 0) return system;
    return `${system}

Developer preferences inferred from past choices:
${notes.map((note) => `- ${note}`).join("\n")}
Use these as guidance when consistent with the current request, locked behavior, and safety constraints. Keep them out of user-facing outputs.`;
}

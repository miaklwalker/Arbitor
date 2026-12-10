export const FLOWS = [
    { id: "feature-ui", label: "UI Build", description: "Design, implement, test, and review a feature." },
    { id: "plan-flesh-out", label: "Plan", description: "Turn an idea into a reviewable implementation plan." },
] as const;

export function flowDefinition(id: string | null) {
    return FLOWS.find((flow) => flow.id === (id ?? "feature-ui"));
}

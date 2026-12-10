/**
 * Which canvas node an agent run belongs to, from its orchestrator role.
 * Node ids match the canvas: d_/s_/v_ + lowercase model key, p_code_/p_test_ + task id.
 * The split planner has no node of its own; it shows under every Build & Test node.
 */
export function nodeForRole(role: string, modelKey: string): string {
    const [kind, arg] = role.split(":");
    const model = modelKey.toLowerCase();
    switch (kind) {
        case "design":
            return `d_${(arg ?? modelKey).toLowerCase()}`;
        case "plan":
        case "custom-flow":
            return role;
        case "behavior":
            return `s_${model}`;
        case "split":
            return SPLIT_NODE;
        case "build":
            return `p_code_${arg}`;
        case "test":
            return `p_test_${arg}`;
        case "verify":
            return `v_${model}`;
        case "workflow-advisory":
            return arg ? workflowNodeId(role.slice(kind.length + 1)) : kind;
        default:
            return kind ?? role;
    }
}

export function workflowNodeId(stepId: string): string {
    return `workflow:${stepId}`;
}

export const SPLIT_NODE = "p_split";

/** The node ids whose runs the inspector shows for a clicked node. */
export function nodesToShow(nodeId: string): string[] {
    return nodeId.startsWith("p_") ? [SPLIT_NODE, nodeId] : [nodeId];
}

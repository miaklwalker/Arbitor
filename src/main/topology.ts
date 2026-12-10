import type { FlowEvent, ViewState } from "#shared/contract.ts";
import type { Db } from "./db/client.ts";
import * as t from "./db/schema.ts";

/**
 * Records how each feature's network evolved: a snapshot whenever its topology
 * changes (stage, models, task nodes, lit path) and every flow (light, return,
 * reset), all timestamped. Enough to fast-forward replay every run later.
 */
export class TopologyRecorder {
    private last = new Map<string, string>();

    constructor(private readonly db: Db) {}

    state(view: ViewState): void {
        if (!view.featureId) return;
        const snapshot = {
            stage: view.stage,
            ...(view.flowGraph ? { flowGraph: view.flowGraph } : {}),
            iteration: view.iteration,
            stageConfigs: view.stageConfigs,
            designModels: view.designModels,
            ...(view.designWinnerNodeId ? { designWinnerNodeId: view.designWinnerNodeId } : {}),
            parallelNodes: view.parallelNodes,
            workerCandidates: view.workerCandidates,
            workflowSteps: view.workflowSteps,
            lit: view.lit,
            status: view.status,
            runs: view.agentRuns.filter((r) => r.active).map((r) => r.label),
        };
        const key = JSON.stringify(snapshot);
        if (this.last.get(view.featureId) === key) return;
        this.last.set(view.featureId, key);
        this.write(view.featureId, "snapshot", snapshot);
    }

    flow(featureId: string | null, event: FlowEvent): void {
        if (featureId) this.write(featureId, "flow", event);
    }

    private write(featureId: string, kind: "snapshot" | "flow", data: unknown): void {
        this.db.insert(t.topologyEvents).values({ id: crypto.randomUUID(), featureId, kind, data }).run();
    }
}

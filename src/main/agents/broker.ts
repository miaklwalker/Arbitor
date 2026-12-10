import { randomUUID } from "node:crypto";
import type { PermissionPrompt } from "#shared/contract.ts";

/**
 * The one place agent permission requests meet you. Both runtimes funnel here:
 * ACP sessions wait on the returned promise; Claude Code runs resume with the
 * answer. Prompts queue, so two agents asking at once get two pop-ups in turn.
 * A grant is remembered for the rest of the feature, so the same command
 * doesn't ask twice.
 */
interface Pending {
    prompt: PermissionPrompt;
    featureId: string;
    key: string;
    resolve: (allow: boolean) => void;
}

export interface PermissionRecord {
    featureId: string;
    agent: string;
    key: string;
    title: string;
    allow: boolean;
}

export class PermissionBroker {
    private readonly queue: Pending[] = [];
    private readonly remembered = new Map<string, Map<string, boolean>>();
    /** Time each agent run (by its label) has spent waiting on you, so speed isn't blamed on the model. */
    private readonly waits = new Map<string, number>();

    constructor(
        private readonly onChange: () => void,
        private readonly record: (r: PermissionRecord) => void,
        private readonly approvedCommand?: (request: { featureId: string; key: string; title: string }) => boolean,
    ) {}

    request(input: { featureId: string; agent: string; key: string; title: string; detail?: string; nodeId?: string }): Promise<boolean> {
        const known = this.remembered.get(input.featureId)?.get(input.key);
        if (known !== undefined) return Promise.resolve(known);
        if (this.approvedCommand?.(input)) return Promise.resolve(true);
        const asked = Date.now();
        return new Promise<boolean>((settle) => {
            const resolve = (allow: boolean) => {
                this.waits.set(input.agent, (this.waits.get(input.agent) ?? 0) + (Date.now() - asked));
                settle(allow);
            };
            this.queue.push({
                prompt: {
                    id: randomUUID(),
                    agent: input.agent,
                    title: input.title,
                    ...(input.detail ? { detail: input.detail } : {}),
                    ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}),
                },
                featureId: input.featureId,
                key: input.key,
                resolve,
            });
            if (this.queue.length === 1) this.onChange();
        });
    }

    /** Total milliseconds the run labelled `agent` has waited on permission prompts. */
    waitedMs(agent: string): number {
        return this.waits.get(agent) ?? 0;
    }

    current(): PermissionPrompt | null {
        return this.queue[0]?.prompt ?? null;
    }

    answer(id: string, allow: boolean): void {
        const index = this.queue.findIndex((p) => p.prompt.id === id);
        if (index < 0) return;
        const [item] = this.queue.splice(index, 1);
        if (!item) return;
        const forFeature = this.remembered.get(item.featureId) ?? new Map<string, boolean>();
        forFeature.set(item.key, allow);
        this.remembered.set(item.featureId, forFeature);
        this.record({ featureId: item.featureId, agent: item.prompt.agent, key: item.key, title: item.prompt.title, allow });
        // Settle any queued duplicates of the same action.
        for (let i = this.queue.length - 1; i >= 0; i--) {
            const other = this.queue[i];
            if (other && other.featureId === item.featureId && other.key === item.key) {
                this.queue.splice(i, 1);
                other.resolve(allow);
            }
        }
        item.resolve(allow);
        this.onChange();
    }

    /** Denies everything pending for a feature (it was reset or abandoned). */
    cancelFeature(featureId: string): void {
        for (let i = this.queue.length - 1; i >= 0; i--) {
            const p = this.queue[i];
            if (p?.featureId === featureId) {
                this.queue.splice(i, 1);
                p.resolve(false);
            }
        }
        this.remembered.delete(featureId);
        this.onChange();
    }
}

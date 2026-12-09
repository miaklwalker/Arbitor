import { QuotaError } from "../agents/runtime.ts";

/** Injectable time source, so wake-ups can be tested without waiting. */
export interface Clock {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return handle;
    },
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Every route for a step is out of usage; `resumeAt` is when the earliest one is back. */
export class QuotaPauseError extends QuotaError {
    constructor(
        modelKey: string,
        message: string,
        readonly resumeAt: number,
        /** The routes that were tried, so a wake-up can check them again. */
        readonly routes: readonly string[],
    ) {
        super(modelKey, message);
    }
}

/** What survives a restart: why the feature paused and when to look again. */
export interface QuotaPause {
    featureId: string;
    reason: "quota";
    resumeAt: number;
    routes: string[];
}

// Longest delay a timer accepts (about 24.8 days); longer waits re-arm.
const MAX_DELAY = 2 ** 31 - 1;

/** One auto-resume timer. Scheduling again replaces it, so wake-ups never stack. */
export class QuotaWake {
    private handle: unknown;
    private scheduled: { featureId: string; resumeAt: number } | null = null;

    constructor(
        private readonly clock: Clock,
        private readonly onWake: (featureId: string) => void,
    ) {}

    schedule(featureId: string, resumeAt: number): void {
        this.cancel();
        this.scheduled = { featureId, resumeAt };
        this.arm();
    }

    /** Returns what was pending, if anything. */
    cancel(): { featureId: string; resumeAt: number } | null {
        const was = this.scheduled;
        if (this.handle !== undefined) this.clock.clearTimeout(this.handle);
        this.handle = undefined;
        this.scheduled = null;
        return was;
    }

    pending(): { featureId: string; resumeAt: number } | null {
        return this.scheduled;
    }

    private arm(): void {
        const job = this.scheduled;
        if (!job) return;
        const remaining = Math.max(0, job.resumeAt - this.clock.now());
        this.handle = this.clock.setTimeout(() => {
            this.handle = undefined;
            if (this.scheduled !== job) return;
            if (remaining >= MAX_DELAY && this.clock.now() < job.resumeAt) return this.arm();
            this.scheduled = null;
            this.onWake(job.featureId);
        }, Math.min(remaining, MAX_DELAY));
    }
}

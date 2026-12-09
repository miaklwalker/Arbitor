import type { Clock } from "./quota-wake.ts";

/** Manual clock: nothing fires until `advance` moves time past a timer. */
export function fakeClock(start = 1_000_000): Clock & { advance(ms: number): void; timers(): number } {
    let now = start;
    let nextId = 1;
    const timers = new Map<number, { at: number; fn: () => void }>();
    return {
        now: () => now,
        setTimeout: (fn, ms) => {
            const id = nextId++;
            timers.set(id, { at: now + ms, fn });
            return id;
        },
        clearTimeout: (handle) => void timers.delete(handle as number),
        timers: () => timers.size,
        advance(ms) {
            now += ms;
            for (const [id, timer] of [...timers]) {
                if (timer.at > now) continue;
                timers.delete(id);
                timer.fn();
            }
        },
    };
}

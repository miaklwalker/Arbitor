import { describe, expect, it, vi } from "vitest";
import { fakeClock } from "./fake-clock.ts";
import { QuotaWake } from "./quota-wake.ts";

describe("QuotaWake", () => {
    it("wakes once the reset time arrives", () => {
        const clock = fakeClock();
        const wake = vi.fn();
        const timer = new QuotaWake(clock, wake);
        timer.schedule("f1", clock.now() + 60_000);
        clock.advance(59_999);
        expect(wake).not.toHaveBeenCalled();
        clock.advance(1);
        expect(wake).toHaveBeenCalledExactlyOnceWith("f1");
        expect(timer.pending()).toBeNull();
    });

    it("keeps one timer when scheduled again", () => {
        const clock = fakeClock();
        const wake = vi.fn();
        const timer = new QuotaWake(clock, wake);
        timer.schedule("f1", clock.now() + 60_000);
        timer.schedule("f1", clock.now() + 120_000);
        expect(clock.timers()).toBe(1);
        clock.advance(120_000);
        expect(wake).toHaveBeenCalledTimes(1);
    });

    it("does nothing after cancel", () => {
        const clock = fakeClock();
        const wake = vi.fn();
        const timer = new QuotaWake(clock, wake);
        timer.schedule("f1", clock.now() + 1000);
        expect(timer.cancel()).toEqual({ featureId: "f1", resumeAt: clock.now() + 1000 });
        clock.advance(5000);
        expect(wake).not.toHaveBeenCalled();
        expect(timer.cancel()).toBeNull();
    });

    it("wakes right away for a reset already in the past", () => {
        const clock = fakeClock();
        const wake = vi.fn();
        new QuotaWake(clock, wake).schedule("f1", clock.now() - 5000);
        clock.advance(0);
        expect(wake).toHaveBeenCalledWith("f1");
    });

    it("re-arms for waits longer than a timer allows", () => {
        const clock = fakeClock();
        const wake = vi.fn();
        const timer = new QuotaWake(clock, wake);
        const weeks = 30 * 24 * 3600 * 1000;
        timer.schedule("f1", clock.now() + weeks);
        clock.advance(2 ** 31 - 1);
        expect(wake).not.toHaveBeenCalled();
        expect(timer.pending()).not.toBeNull();
        clock.advance(weeks - (2 ** 31 - 1));
        expect(wake).toHaveBeenCalledTimes(1);
    });
});

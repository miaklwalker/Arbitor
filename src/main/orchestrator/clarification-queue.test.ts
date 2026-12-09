import { describe, expect, it, vi } from "vitest";
import { ClarificationQueue } from "./clarification-queue.ts";

describe("ClarificationQueue", () => {
    it("shows one question at a time and answers in order", async () => {
        const changed = vi.fn();
        const queue = new ClarificationQueue(changed);
        const first = queue.ask("first?");
        const second = queue.ask("second?");
        expect(queue.size).toBe(2);
        expect(queue.current()?.question).toBe("first?");
        expect(changed).toHaveBeenCalledTimes(1);

        const firstId = queue.current()!.id;
        expect(queue.answer(firstId, "one")).toBe(true);
        await expect(first).resolves.toBe("one");
        expect(queue.current()?.question).toBe("second?");

        queue.answer(queue.current()!.id, "two");
        await expect(second).resolves.toBe("two");
        expect(queue.current()).toBeNull();
    });

    it("ignores stale, queued and unknown ids", async () => {
        const queue = new ClarificationQueue();
        const first = queue.ask("first?");
        const second = queue.ask("second?");
        const firstId = queue.current()!.id;
        expect(queue.answer("nope", "x")).toBe(false);
        queue.answer(firstId, "one");
        await first;
        // The answered id is stale now, and must not answer the question that took its place.
        expect(queue.answer(firstId, "late")).toBe(false);
        expect(queue.current()?.question).toBe("second?");
        const pending = vi.fn();
        void second.then(pending);
        await Promise.resolve();
        expect(pending).not.toHaveBeenCalled();
    });

    it("releases every pending question on drain", async () => {
        const queue = new ClarificationQueue();
        const answers = Promise.all([queue.ask("a?"), queue.ask("b?"), queue.ask("c?")]);
        queue.drain();
        await expect(answers).resolves.toEqual(["", "", ""]);
        expect(queue.current()).toBeNull();
    });

    it("withdraws only the aborted task's question and keeps the rest", async () => {
        const changed = vi.fn();
        const queue = new ClarificationQueue(changed);
        const a = new AbortController();
        const b = new AbortController();
        const first = queue.ask("a?", a.signal);
        const second = queue.ask("b?", b.signal);
        const third = queue.ask("c?");
        changed.mockClear();

        b.abort();
        await expect(second).resolves.toBe("");
        expect(queue.size).toBe(2);
        expect(changed).not.toHaveBeenCalled();

        a.abort();
        await expect(first).resolves.toBe("");
        expect(queue.current()?.question).toBe("c?");
        expect(changed).toHaveBeenCalledTimes(1);

        queue.answer(queue.current()!.id, "three");
        await expect(third).resolves.toBe("three");
    });

    it("resolves at once for a signal that is already aborted", async () => {
        const queue = new ClarificationQueue();
        const aborted = new AbortController();
        aborted.abort();
        await expect(queue.ask("x?", aborted.signal)).resolves.toBe("");
        expect(queue.size).toBe(0);
    });
});

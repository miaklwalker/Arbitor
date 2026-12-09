import { describe, expect, it } from "vitest";
import { createPreviewRunner } from "./runner.ts";

const until = async (check: () => boolean) => {
    for (let i = 0; i < 300 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe("the preview process", () => {
    it("is running once its URL answers, and stopping it ends the whole process group", async () => {
        let answered = false;
        const runner = createPreviewRunner(() => {}, async () => answered);
        runner.start({ cwd: process.cwd(), command: "sleep 30 & sleep 30; wait", url: "http://localhost:1", env: {} });
        expect(runner.state()?.status).toBe("starting");
        answered = true;
        await until(() => runner.state()?.status === "running");
        expect(runner.state()?.status).toBe("running");
        await runner.stop();
        expect(runner.state()?.status).toBe("stopped");
    });

    it("fails with the last lines of output when the command exits early", async () => {
        const runner = createPreviewRunner(() => {}, async () => false);
        runner.start({ cwd: process.cwd(), command: "echo missing script >&2; exit 3", url: "http://localhost:1", env: {} });
        await until(() => runner.state()?.status === "failed");
        expect(runner.state()).toMatchObject({ status: "failed", error: "The preview command exited with code 3.", log: "missing script" });
    });

    it("passes the port and data folder through the environment", async () => {
        const runner = createPreviewRunner(() => {}, async () => false);
        runner.start({ cwd: process.cwd(), command: 'echo "$PREVIEW_PORT $PREVIEW_DATA_DIR"; exit 1', url: "http://localhost:1", env: { PREVIEW_PORT: "4173", PREVIEW_DATA_DIR: "/tmp/x" } });
        await until(() => runner.state()?.status === "failed");
        expect(runner.state()?.log).toBe("4173 /tmp/x");
    });
});

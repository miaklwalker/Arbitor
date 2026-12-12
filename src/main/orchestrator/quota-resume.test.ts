import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { QuotaError } from "../agents/runtime.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { commitAll, git } from "../workspace/git.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";
import { fakeClock } from "./fake-clock.ts";

async function harness() {
    const repo = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-quota-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    const clock = fakeClock(Date.now());
    const state = { exhausted: true, calls: 0 };
    const runtime = {
        async run({ role }: { role: string }) {
            state.calls++;
            if (state.exhausted) throw new QuotaError(role, "You're out of usage. Resets in 10m.");
            const data = role.startsWith("design:")
                ? { prototypes: [{ name: "Compact", pitch: "Short", html: "<p>Compact</p>" }] }
                : role === "workTypes" ? { workTypes: [] } : undefined;
            return { data, sessionId: role, threadId: role, usage: { inputTokens: 1, outputTokens: 1 } };
        },
    } as unknown as OrchestratorDeps["runtime"];
    const deps: OrchestratorDeps = {
        db, runtime, clock,
        broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
        emitState: () => {}, emitFlow: () => {}, pickProject: async () => repo,
        scratchRoot: path.join(repo, ".git", "scratch"), log: () => {},
    };
    await git(repo, ["init", "-b", "main"]);
    await writeFile(path.join(repo, "README.md"), "# Sample\n");
    await commitAll(repo, "Initial commit");
    db.insert(t.projects).values({ id: "project", name: "Fixture", path: repo, baseBranch: "main" }).run();
    db.insert(t.settings).values([
        { key: "currentProject", value: "project" },
        { key: "onboarding.completedAt", value: 1 },
    ]).run();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    return { repo, db, clock, state, deps, settle, cleanup: () => rm(repo, { recursive: true, force: true }) };
}

const pauseRow = (db: ReturnType<typeof openDb>) => db.select().from(t.settings).all().find((row) => row.key === "quotaPause")?.value as { resumeAt: number } | undefined;

it("resumes by itself once every route's usage window resets", async () => {
    const h = await harness();
    try {
        const app = new Orchestrator(h.deps);
        await app.act({ type: "start", prompt: "Add a feature" });
        const modal = app.view().modal;
        expect(modal?.kind).toBe("error");
        expect(modal?.kind === "error" && modal.message).toContain("resumes automatically");
        expect(pauseRow(h.db)?.resumeAt).toBeGreaterThanOrEqual(h.clock.now() + 10 * 60_000);

        h.state.exhausted = false;
        h.clock.advance(9 * 60_000);
        await h.settle();
        expect(app.view().modal?.kind).toBe("error");

        h.clock.advance(60_000);
        await h.settle();
        expect(app.view().modal?.kind).toBe("design");
        expect(pauseRow(h.db)).toBeUndefined();
    } finally {
        await h.cleanup();
    }
});

it("restores the timer after a restart", async () => {
    const h = await harness();
    try {
        const before = new Orchestrator(h.deps);
        await before.act({ type: "start", prompt: "Add a feature" });
        before.dispose();
        const restarted = new Orchestrator(h.deps);
        await restarted.init();
        expect(restarted.view().modal?.kind === "error" && restarted.view().modal).toMatchObject({ message: expect.stringContaining("resumes automatically") });

        h.state.exhausted = false;
        h.clock.advance(10 * 60_000);
        await h.settle();
        expect(restarted.view().modal?.kind).toBe("design");
    } finally {
        await h.cleanup();
    }
});

it("Stop cancels the automatic resume; Retry stays available", async () => {
    const h = await harness();
    try {
        const app = new Orchestrator(h.deps);
        await app.act({ type: "start", prompt: "Add a feature" });
        await app.act({ type: "stop" });
        expect(pauseRow(h.db)).toBeUndefined();
        const modal = app.view().modal;
        expect(modal).toMatchObject({ kind: "error", canRetry: true });

        h.state.exhausted = false;
        h.clock.advance(60 * 60_000);
        await h.settle();
        expect(app.view().modal?.kind).toBe("error");

        await app.act({ type: "retry" });
        expect(app.view().modal?.kind).toBe("design");
    } finally {
        await h.cleanup();
    }
});

it("dispose and a replacement idea both clear the timer", async () => {
    const h = await harness();
    try {
        const app = new Orchestrator(h.deps);
        await app.act({ type: "start", prompt: "Add a feature" });
        app.dispose();
        h.state.exhausted = false;
        const calls = h.state.calls;
        h.clock.advance(60 * 60_000);
        await h.settle();
        expect(h.state.calls).toBe(calls);

        const next = new Orchestrator(h.deps);
        h.state.exhausted = true;
        await next.init();
        await next.act({ type: "reset" });
        expect(pauseRow(h.db)).toBeUndefined();
    } finally {
        await h.cleanup();
    }
});

it("leaves a disabled provider for the user instead of waiting on the clock", async () => {
    const h = await harness();
    try {
        const app = new Orchestrator(h.deps);
        await app.act({ type: "setProviderEnabled", provider: "claude-code", enabled: false });
        await app.act({ type: "setProviderEnabled", provider: "antigravity", enabled: false });
        await app.act({ type: "setProviderEnabled", provider: "openai", enabled: false });
        await app.act({ type: "setProviderEnabled", provider: "muse", enabled: false });
        await app.act({ type: "start", prompt: "Add a feature" });
        const modal = app.view().modal;
        expect(modal?.kind === "error" && modal.message).toContain("disabled");
        expect(pauseRow(h.db)).toBeUndefined();
    } finally {
        await h.cleanup();
    }
});

it("does not auto-resume for unrelated errors", async () => {
    const h = await harness();
    try {
        const app = new Orchestrator({ ...h.deps, runtime: { run: async () => { throw new Error("boom"); } } as unknown as OrchestratorDeps["runtime"] });
        await app.act({ type: "start", prompt: "Add a feature" });
        expect(app.view().modal).toMatchObject({ kind: "error", message: expect.stringContaining("boom") });
        expect(pauseRow(h.db)).toBeUndefined();
        expect(h.clock.timers()).toBe(0);
    } finally {
        await h.cleanup();
    }
});

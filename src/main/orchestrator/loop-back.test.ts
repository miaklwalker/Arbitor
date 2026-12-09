import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { FlowEvent } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import { openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { commitAll, git } from "../workspace/git.ts";
import { Orchestrator, type OrchestratorDeps } from "./orchestrator.ts";

it("routes feedback across stages and runs another revision in the same feature", async () => {
    const repo = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-loop-back-")));
    const db = openDb(":memory:", path.resolve("drizzle"));
    const calls: Array<{ role: string; prompt: string }> = [];
    const flows: FlowEvent[] = [];
    let failSpec = true;

    const runtime = {
        async run({ role, prompt, cwd }: { role: string; prompt: string; cwd: string }) {
            calls.push({ role, prompt });
            let data: unknown;
            if (role.startsWith("design:")) {
                data = { prototypes: [{ name: "Compact", pitch: "Short", html: "<p>Compact</p>" }] };
            } else if (role === "behavior") {
                data = { spec: "A feature spec.", decision: { question: "Choose a rule", options: [{ label: "First", summary: "First rule", html: "" }] } };
            } else if (role === "split") {
                data = { tasks: [{ title: "Main task", description: "Build it", files: ["feature.txt"], testFiles: ["feature.test.txt"] }], testCommand: "npm test" };
            } else if (role.startsWith("build:")) {
                await writeFile(path.join(cwd, "feature.txt"), "implementation\n");
            } else if (role.startsWith("test:")) {
                await writeFile(path.join(cwd, "feature.test.txt"), "tests\n");
            } else if (failSpec) {
                data = { verdict: "fail", findings: [{ fault: "spec", note: "Specify the empty state." }], summary: "Ambiguous spec." };
            } else {
                data = { verdict: "pass", findings: [], summary: "Verified." };
            }
            return { data, sessionId: role };
        },
    } as unknown as OrchestratorDeps["runtime"];

    const deps: OrchestratorDeps = {
        db, runtime, broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
        emitState: () => {}, emitFlow: (event) => flows.push(event), pickProject: async () => repo,
        scratchRoot: path.join(repo, ".git", "scratch"), log: () => {},
    };
    try {
        await git(repo, ["init", "-b", "main"]);
        await writeFile(path.join(repo, "README.md"), "# Sample\n");
        await commitAll(repo, "Initial commit");
        const arbiter = new Orchestrator(deps);

        await arbiter.act({ type: "setProviderEnabled", provider: "claude-code", enabled: false });
        await arbiter.act({ type: "start", prompt: "Add a feature" });
        expect(calls.map(({ role }) => role)).toEqual(["design:Hydrogen"]);
        expect(arbiter.view().disabledProviders).toEqual(["claude-code"]);
        await arbiter.act({ type: "setProviderEnabled", provider: "claude-code", enabled: true });
        async function pickPrototype() {
            const modal = arbiter.view().modal;
            if (modal?.kind !== "design") throw new Error(JSON.stringify(modal));
            await arbiter.act({ type: "pickPrototype", id: modal.prototypes[0]!.id });
        }
        async function sendBack(app: Orchestrator, target: "design" | "spec" | "parallel" | "verify", text: string) {
            await app.act({ type: "sendBack", target, chips: [], text });
        }

        await pickPrototype();
        await sendBack(arbiter, "design", "Use a compact layout");
        expect(arbiter.view().modal?.kind).toBe("design");
        expect(calls.at(-1)?.prompt).toContain("Use a compact layout");
        await pickPrototype();
        await arbiter.act({ type: "lockBehavior", optionId: "opt0" });
        expect(arbiter.view().modal?.kind).toBe("verifyFailed");

        const reopened = new Orchestrator(deps);
        await reopened.init();
        expect(reopened.view().modal?.kind).toBe("verifyFailed");
        failSpec = false;
        await sendBack(reopened, "spec", "Show an empty-state label");
        expect(reopened.view().modal?.kind).toBe("spec");
        expect(calls.at(-1)?.prompt).toContain("Specify the empty state.");
        expect(calls.at(-1)?.prompt).toContain("Show an empty-state label");
        await reopened.act({ type: "lockBehavior", optionId: "opt0" });
        expect(reopened.view().modal?.kind).toBe("review");

        await sendBack(reopened, "parallel", "Cover the empty-state label");
        expect(reopened.view().modal?.kind).toBe("review");
        expect(calls.filter(({ role }) => role.startsWith("test:")).at(-1)?.prompt).toContain("Cover the empty-state label");

        const builds = calls.filter(({ role }) => role.startsWith("build:")).length;
        await reopened.act({ type: "setProviderEnabled", provider: "claude-code", enabled: false });
        await sendBack(reopened, "verify", "Recheck the empty-state label");
        expect(reopened.view().modal).toMatchObject({ kind: "error", message: expect.stringContaining("Claude Code is disabled") });
        expect(calls.at(-1)?.role).not.toBe("verify:feature");
        await reopened.act({ type: "setProviderEnabled", provider: "claude-code", enabled: true });
        await reopened.act({ type: "retry" });
        expect(reopened.view().modal?.kind).toBe("review");
        expect(calls.at(-1)).toMatchObject({ role: "verify:feature", prompt: expect.stringContaining("Recheck the empty-state label") });
        expect(calls.filter(({ role }) => role.startsWith("build:"))).toHaveLength(builds);
        expect(db.select().from(t.features).all()).toHaveLength(1);
        expect(db.select().from(t.tasks).all()).toHaveLength(3);
        expect(flows).toContainEqual(expect.objectContaining({ kind: "sendBack", rewindTo: "spec" }));
    } finally {
        db.$client.close();
        await rm(repo, { recursive: true, force: true });
    }
});

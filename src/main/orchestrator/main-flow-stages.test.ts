import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FlowEvent } from "#shared/contract.ts";
import { PermissionBroker } from "../agents/broker.ts";
import { RunHub } from "../agents/run-hub.ts";
import type { AgentCall, AgentResult, AgentRuntime } from "../agents/runtime.ts";
import { type Db, openDb } from "../db/client.ts";
import * as t from "../db/schema.ts";
import { Orchestrator } from "./orchestrator.ts";

let root = "";
let db: Db;

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "arbiter-main-flow-")));
    const repo = path.join(root, "repo");
    await mkdir(repo, { recursive: true });
    const git = (args: string[]) => execFileSync("git", args, { cwd: repo });
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@localhost"]);
    await writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "echo ok" } }));
    git(["add", "-A"]);
    git(["commit", "-m", "init"]);
    db = openDb(path.join(root, "arbiter.db"), path.resolve(import.meta.dirname, "../../../drizzle"));
    const now = Date.now();
    db.insert(t.settings).values({ key: "onboarding.completedAt", value: now, updatedAt: now }).run();
    db.insert(t.projects).values({ id: "p1", path: repo, name: "repo", baseBranch: "main", overrides: null }).run();
    db.insert(t.settings).values({ key: "currentProject", value: "p1", updatedAt: now }).run();
    db.insert(t.settings).values({ key: "stageConfigs", value: { design: ["Hydrogen"], spec: ["Hydrogen"], verify: ["Opus"] }, updatedAt: now }).run();
});
afterEach(async () => {
    db?.$client.close();
    if (root) await rm(root, { recursive: true, force: true });
});

const result = (data: unknown): AgentResult<any> => ({ data, text: "", sessionId: undefined, threadId: "t", usage: { inputTokens: 1, outputTokens: 1 } });

it("runs a stage added before Design first and gives what it wrote to the design arena", async () => {
    const calls: AgentCall<any>[] = [];
    const flows: FlowEvent[] = [];
    const orch = new Orchestrator({
        db, runtime: { run: async (call: AgentCall<any>) => {
            calls.push(call);
            if (call.role === "work-type") return result({ workTypes: ["ui"] });
            if (call.role === "custom-flow:audience") return result({ markdown: "Audience: night-shift nurses on tablets." });
            if (call.role.startsWith("design:")) {
                return result({ prototypes: [1, 2, 3].map((i) => ({ name: `Option ${i}`, pitch: "A layout", html: "<div></div>" })) });
            }
            throw new Error(`Unexpected role: ${call.role}`);
        } } as unknown as AgentRuntime,
        broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
        emitState: () => {}, emitFlow: (event) => flows.push(event),
        pickProject: async () => { throw new Error("unused"); },
        scratchRoot: path.join(root, "scratch"), log: () => {},
    });
    await orch.init();
    const main = orch.flowEditSource("feature-ui").draft!;
    const audience = { kind: "agent" as const, id: "audience", title: "Audience", role: "Researcher", instructions: "Say who will use this.", output: "Audience notes", inputs: [{ kind: "request" as const }] };
    orch.saveFlowVersion({ ...main, stages: [audience, ...main.stages] }, "feature-ui");

    await orch.act({ type: "start", prompt: "A shift handover screen" });

    const roles = calls.map(({ role }) => role).filter((role) => role !== "work-type");
    expect(roles[0]).toBe("custom-flow:audience");
    const design = calls.find(({ role }) => role.startsWith("design:"))!;
    expect(design.prompt).toContain("night-shift nurses");
    expect(orch.view().modal?.kind).toBe("design");
    // The canvas draws the added stage as done, before Design.
    const graph = orch.view().flowGraph!;
    expect(graph.stages.map(({ title }) => title).slice(0, 2)).toEqual(["Audience", "Design"]);
    expect(graph.completedIds).toContain("custom-flow:audience");
    // Work flows idea → Audience → Design on the canvas.
    const lit = flows.flatMap((event) => event.kind === "light" ? event.pairs : []);
    expect(lit).toContainEqual({ from: "idea", to: "custom-flow:audience" });
    expect(lit.some(({ from, to }) => from === "custom-flow:audience" && to.startsWith("d_"))).toBe(true);
});

it("lets the Architect suggest evolving UI Build after a run, and refuses a suggestion that breaks its code stages", async () => {
    let reply: unknown;
    const orch = new Orchestrator({
        db, enableEvolution: true,
        runtime: { run: async (call: AgentCall<any>) => {
            if (call.role !== "flow-architect") throw new Error(`Unexpected role: ${call.role}`);
            expect(call.system).toContain("builtin");
            return result(reply);
        } } as unknown as AgentRuntime,
        broker: new PermissionBroker(() => {}, () => {}), hub: new RunHub(() => {}),
        emitState: () => {}, emitFlow: () => {},
        pickProject: async () => { throw new Error("unused"); },
        scratchRoot: path.join(root, "scratch"), log: () => {},
    });
    await orch.init();
    const main = orch.flowEditSource("feature-ui").draft!;
    const suggest = (orch as unknown as { suggestFlowRevision(f: unknown, flowId: string, run: unknown): Promise<void> }).suggestFlowRevision.bind(orch);
    const f = { projectId: "p1", workTypes: [] };

    // Dropping Verify is not a UI Build flow: nothing is offered.
    reply = { change: true, reason: "Skip verify.", draft: { ...main, stages: main.stages.filter(({ id }) => id !== "verify") } };
    await suggest(f, "feature-ui", {});
    expect(orch.flowEditSource("feature-ui").suggestion).toBeUndefined();

    // A component review is proposed against the current version, then explicitly saved.
    const copy = { kind: "agent", id: "copy", title: "Component copy", role: "Editor", instructions: "Check component wording.", output: "Findings", inputs: [{ kind: "stage", stageId: "build" }] };
    reply = { change: true, reason: "You corrected the button labels twice.", draft: { ...main, stages: [...main.stages.slice(0, 3), copy, ...main.stages.slice(3)] } };
    await suggest(f, "feature-ui", { request: "Rewrite button labels" });
    const source = orch.flowEditSource("feature-ui");
    expect(source.draft).toEqual(main);
    expect(source.suggestion?.draft.stages[3]).toEqual(copy);
    orch.saveFlowVersion(source.suggestion!.draft, "feature-ui");
    expect(orch.flowEditSource("feature-ui").suggestion).toBeUndefined();
    expect(orch.flowEditSource("feature-ui").draft?.stages[3]).toEqual(copy);
    orch.saveFlowVersion(main, "feature-ui");

    // An arena of user-story drafts before Design is offered for the next edit.
    const stories = { kind: "arena" as const, id: "stories", title: "User stories", role: "Product writer", instructions: "Write the user stories.", output: "Stories", inputs: [{ kind: "request" as const }], contestants: 2, pick: "user" as const, question: "Which stories fit?" };
    reply = { change: true, reason: "You rewrote the idea three times; compare stories first.", draft: { ...main, stages: [stories, ...main.stages] } };
    await suggest(f, "feature-ui", {});
    expect(orch.flowEditSource("feature-ui").suggestion?.draft.stages.map(({ id }) => id)).toEqual(["stories", "design", "spec", "build", "verify", "review"]);
    expect(orch.view().flows.find(({ id }) => id === "feature-ui")?.suggested).toBe(true);
});

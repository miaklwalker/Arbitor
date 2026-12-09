import { useEffect, useMemo, useRef, useState } from "react";
import type { FeatureRunSummary, HistoryOverview, HistoryWindow, ReplayEvent, ReplaySnapshot, RunReplay } from "#shared/history.ts";
import { StageCanvas } from "./canvas.ts";

const quietButton = "rounded-full quiet-box px-3 py-1 disabled:opacity-40";
const muted = "text-[var(--muted-foreground)]";
const number = new Intl.NumberFormat();
const stageLabels: Record<string, string> = {
    idea: "Idea", design: "Design", spec: "Behavior", split: "Split", parallel: "Build & Test",
    build: "Build", test: "Test", verify: "Verify", review: "Review",
};

export function HistoryPanel({ close }: { close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [tab, setTab] = useState<"summaries" | "stats" | "replay">("summaries");
    const [overview, setOverview] = useState<HistoryOverview>();
    const [failed, setFailed] = useState(false);
    const [project, setProject] = useState("");
    const [days, setDays] = useState<HistoryWindow>();

    useEffect(() => { dialog.current?.showModal(); }, []);

    useEffect(() => {
        let alive = true;
        setFailed(false);
        setOverview(undefined);
        void window.arbiter.historyOverview(days).then(
            (data) => { if (alive) setOverview(data); },
            () => { if (alive) setFailed(true); },
        );
        return () => { alive = false; };
    }, [days]);

    return (
        <dialog ref={dialog} aria-labelledby="history-title" onCancel={(event) => { event.preventDefault(); close(); }} className="modal-card m-auto max-h-[88vh] w-[min(58rem,94vw)] overflow-y-auto rounded-2xl p-5 text-[var(--foreground)] backdrop:bg-black/40 sm:p-6">
            <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 id="history-title" className="font-semibold">Run history</h2>
                <button type="button" className={quietButton} onClick={close}>Close</button>
            </header>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
                <div className="flex flex-wrap gap-2" aria-label="History view">
                    <button type="button" aria-pressed={tab === "summaries"} className={`${quietButton} ${tab === "summaries" ? "selected-fill" : ""}`} onClick={() => setTab("summaries")}>Summaries</button>
                    <button type="button" aria-pressed={tab === "stats"} className={`${quietButton} ${tab === "stats" ? "selected-fill" : ""}`} onClick={() => setTab("stats")}>Model stats</button>
                    <button type="button" aria-pressed={tab === "replay"} className={`${quietButton} ${tab === "replay" ? "selected-fill" : ""}`} onClick={() => setTab("replay")}>Replay</button>
                </div>
                {tab === "stats" && <label className="flex gap-2">Period
                    <select value={days ?? ""} onChange={(event) => {
                        const value = Number(event.currentTarget.value);
                        setDays(value === 7 || value === 30 || value === 90 ? value : undefined);
                    }} className="quiet-box rounded px-2 py-1">
                        <option value="">All recorded time</option>
                        <option value="7">Last 7 days</option>
                        <option value="30">Last 30 days</option>
                        <option value="90">Last 90 days</option>
                    </select>
                </label>}
                {overview && <label className="flex gap-2">Project
                    <select value={project} onChange={(event) => setProject(event.currentTarget.value)} className="quiet-box rounded px-2 py-1">
                        <option value="">All projects</option>
                        {overview.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    </select>
                </label>}
            </div>
            {overview && tab === "summaries" && <SummaryPicker overview={overview} project={project} />}
            {overview && tab === "stats" && <ModelStats overview={overview} project={project} />}
            {overview && tab === "replay" && <ReplayPicker overview={overview} project={project} />}
            {!overview && <p className={`text-sm ${muted}`} role={failed ? "alert" : "status"}>{failed ? "Couldn’t load history." : "Loading history…"}</p>}
        </dialog>
    );
}

function SummaryPicker({ overview, project }: { overview: HistoryOverview; project: string }) {
    const [selected, setSelected] = useState("");
    const runs = overview.summaries.filter((run) => !project || run.projectId === project);
    const selectedId = runs.some(({ id }) => id === selected) ? selected
        : (runs.find(({ status }) => status === "merged") ?? runs[0])?.id;
    if (!selectedId) return <p className={muted}>No runs recorded for this project selection.</p>;

    return (
        <div className="space-y-4">
            <label className="flex flex-wrap items-center gap-2 text-xs font-mono">Feature run
                <select value={selectedId} onChange={(event) => setSelected(event.currentTarget.value)} className="min-w-0 flex-1 rounded px-2 py-1 quiet-box">
                    {runs.map(({ id, label, startedAt, status, projectId }) => <option key={id} value={id}>
                        {label} · {overview.projects.find((p) => p.id === projectId)?.name ?? "Project"} · {new Date(startedAt).toLocaleDateString()} · {status}
                    </option>)}
                </select>
            </label>
            <SummaryDetail key={selectedId} featureId={selectedId} />
        </div>
    );
}

function SummaryDetail({ featureId }: { featureId: string }) {
    const [summary, setSummary] = useState<FeatureRunSummary | null>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let alive = true;
        void window.arbiter.featureSummary(featureId).then(
            (data) => { if (alive) setSummary(data); },
            () => { if (alive) setFailed(true); },
        );
        return () => { alive = false; };
    }, [featureId]);

    if (!summary) return (
        <p role={failed ? "alert" : "status"} className={muted}>
            {failed ? "Couldn’t load the summary." : summary === null ? "This run is no longer available." : "Loading summary…"}
        </p>
    );
    return (
        <article className="space-y-4 text-sm">
            <p className={`font-mono text-xs capitalize ${muted}`}>{summary.status} · {stageLabels[summary.stage] ?? summary.stage}</p>
            {summary.branch && <p className={`break-all font-mono text-xs ${muted}`}>{summary.branch}</p>}
            <section className="space-y-1">
                <h3 className="font-medium">Original request</h3>
                <p className="whitespace-pre-wrap break-words">{summary.request}</p>
            </section>
            <section className="space-y-1">
                <h3 className="font-medium">Run summary</h3>
                <p className={`whitespace-pre-wrap break-words ${muted}`}>{summary.summary || "This run has no saved summary."}</p>
            </section>
            {summary.advisories.map(({ title, summary: report }, index) => (
                <details key={`${index}:${title}`} className="rounded-xl quiet-box px-3 py-2">
                    <summary className="cursor-pointer font-medium">{title}</summary>
                    <p className={`pt-2 whitespace-pre-wrap break-words ${muted}`}>{report}</p>
                </details>
            ))}
        </article>
    );
}

function ModelStats({ overview, project }: { overview: HistoryOverview; project: string }) {
    const [stage, setStage] = useState("");
    const [workType, setWorkType] = useState("");
    const observations = overview.modelOutcomes.filter((row) => !project || row.projectId === project);
    const recordedUsage = overview.usage.filter((row) => !project || row.projectId === project);
    const stages = [...new Set([...observations, ...recordedUsage].map((row) => row.stage))].sort();
    const workTypes = [...new Set(observations.flatMap((row) => row.workType ? [row.workType] : []))].sort();
    const selectedStage = stages.includes(stage) ? stage : "";
    const selectedType = workTypes.includes(workType) ? workType : "";

    const outcomes = new Map<string, { stage: string; modelKey: string; wins: number; losses: number }>();
    for (const row of observations) {
        if ((selectedStage && row.stage !== selectedStage) || row.workType !== (selectedType || null)) continue;
        const key = JSON.stringify([row.stage, row.modelKey]);
        const total = outcomes.get(key) ?? { stage: row.stage, modelKey: row.modelKey, wins: 0, losses: 0 };
        total.wins += row.wins;
        total.losses += row.losses;
        outcomes.set(key, total);
    }
    const fit = ({ wins, losses }: { wins: number; losses: number }) => wins / (wins + losses);
    const ranked = [...outcomes.values()].sort((a, b) =>
        a.stage.localeCompare(b.stage) || fit(b) - fit(a) || (b.wins + b.losses) - (a.wins + a.losses) || a.modelKey.localeCompare(b.modelKey),
    );

    const usage = new Map<string, { stage: string; modelKey: string; runs: number; inputTokens: number; outputTokens: number }>();
    for (const row of recordedUsage) {
        if (selectedStage && row.stage !== selectedStage) continue;
        const key = JSON.stringify([row.stage, row.modelKey]);
        const total = usage.get(key) ?? { stage: row.stage, modelKey: row.modelKey, runs: 0, inputTokens: 0, outputTokens: 0 };
        total.runs += row.runs;
        total.inputTokens += row.inputTokens;
        total.outputTokens += row.outputTokens;
        usage.set(key, total);
    }
    const faults = new Map<string, number>();
    for (const row of overview.findings) {
        if (!project || row.projectId === project) faults.set(row.fault, (faults.get(row.fault) ?? 0) + row.count);
    }

    return (
        <div className="space-y-5 text-xs">
            <div className="flex flex-wrap gap-3 font-mono">
                <label className="flex gap-2">Stage
                    <select value={selectedStage} onChange={(event) => setStage(event.currentTarget.value)} className="quiet-box rounded px-2">
                        <option value="">All stages</option>
                        {stages.map((key) => <option key={key} value={key}>{stageLabels[key] ?? key}</option>)}
                    </select>
                </label>
                <label className="flex gap-2">Work type
                    <select value={selectedType} onChange={(event) => setWorkType(event.currentTarget.value)} className="quiet-box rounded px-2">
                        <option value="">All work types</option>
                        {workTypes.map((key) => <option key={key} value={key}>{key}</option>)}
                    </select>
                </label>
            </div>
            <section className="space-y-2">
                <h3 className="font-medium">Model fit by stage</h3>
                <p className={muted}>Share of recorded outcomes with positive feedback, including picks, verification and acceptance. Sample counts show how much evidence each model has.</p>
                {overview.outcomesTruncated && <p className={muted}>Showing the most recent {number.format(20_000)} routing observations.</p>}
                {ranked.length ? <HistoryTable headings={["Stage", "Model", "Positive", "Negative", "Samples", "Positive share"]} rows={ranked.map((row) => [
                    stageLabels[row.stage] ?? row.stage, row.modelKey, number.format(row.wins), number.format(row.losses), number.format(row.wins + row.losses), `${Math.round(fit(row) * 100)}%`,
                ])} /> : <p className={muted}>No routing outcomes match these filters.</p>}
            </section>
            <section className="space-y-2">
                <h3 className="font-medium">Recorded handoff usage</h3>
                <p className={muted}>Completed handoffs with usage records. Totals include all work types.</p>
                {usage.size > 0 ? <HistoryTable headings={["Stage", "Model", "Runs", "Input tokens", "Output tokens"]} rows={[...usage.values()].map((row) => [
                    stageLabels[row.stage] ?? row.stage, row.modelKey, number.format(row.runs), number.format(row.inputTokens), number.format(row.outputTokens),
                ])} /> : <p className={muted}>No handoff usage matches these filters.</p>}
            </section>
            <section className="space-y-2">
                <h3 className="font-medium">Correctness verifier findings</h3>
                {faults.size > 0 ? <HistoryTable headings={["Finding type", "Count"]} rows={[...faults].map(([fault, count]) => [fault, number.format(count)])} />
                    : <p className={muted}>No findings for this project selection.</p>}
            </section>
        </div>
    );
}

function HistoryTable({ headings, rows }: { headings: string[]; rows: string[][] }) {
    return <div className="overflow-x-auto rounded-xl quiet-box">
        <table className="w-full text-left font-mono">
            <thead><tr>{headings.map((heading) => <th key={heading} scope="col" className={`px-3 py-2 font-medium ${muted}`}>{heading}</th>)}</tr></thead>
            <tbody>{rows.map((row) => <tr key={JSON.stringify(row)} className="hairline-t">
                {row.map((cell, index) => <td key={headings[index]} className="px-3 py-2 tabular-nums">{cell}</td>)}
            </tr>)}</tbody>
        </table>
    </div>;
}

function ReplayPicker({ overview, project }: { overview: HistoryOverview; project: string }) {
    const [selected, setSelected] = useState("");
    const replays = overview.replays.filter((run) => !project || run.projectId === project);
    const selectedId = replays.some(({ id }) => id === selected) ? selected : replays[0]?.id ?? "";
    return <div className="space-y-3 text-xs">
        {selectedId ? <>
            <label className="flex flex-wrap items-center gap-2 font-mono">Recorded feature
                <select value={selectedId} onChange={(event) => setSelected(event.currentTarget.value)} className="min-w-0 flex-1 rounded px-2 py-1 quiet-box">
                    {replays.map(({ id, label, startedAt, status, projectId }) => <option key={id} value={id}>
                        {label} · {overview.projects.find((p) => p.id === projectId)?.name ?? "Project"} · {new Date(startedAt).toLocaleDateString()} · {status}
                    </option>)}
                </select>
            </label>
            <ReplayPlayer key={selectedId} featureId={selectedId} />
        </> : <p className={muted}>No recorded runs for this project selection.</p>}
    </div>;
}

interface ReplayFrame { event: ReplayEvent; snapshot: ReplaySnapshot }

function ReplayPlayer({ featureId }: { featureId: string }) {
    const [replay, setReplay] = useState<RunReplay>();
    const [failed, setFailed] = useState(false);
    const [index, setIndex] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const canvas = useRef<HTMLCanvasElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const stageCanvas = useRef<StageCanvas>(null);
    const latest = useRef<ReplaySnapshot>(null);
    const previous = useRef(-1);

    useEffect(() => {
        let alive = true;
        void window.arbiter.runReplay(featureId).then(
            (data) => { if (alive) setReplay(data); },
            () => { if (alive) setFailed(true); },
        );
        return () => { alive = false; };
    }, [featureId]);

    const frames = useMemo(() => {
        let snapshot: ReplaySnapshot | undefined;
        const list: ReplayFrame[] = [];
        for (const event of replay?.events ?? []) {
            if (event.kind === "snapshot") snapshot = event.data;
            if (snapshot) list.push({ event, snapshot });
        }
        return list;
    }, [replay]);
    const frame = frames[index];
    const ready = frames.length > 0;
    latest.current = frame?.snapshot ?? null;

    useEffect(() => {
        if (!ready || !canvas.current || !host.current) return;
        const instance = new StageCanvas(canvas.current, host.current, () => ({
            stage: latest.current?.stage ?? "idea", designModels: latest.current?.designModels ?? [],
            editingStageKey: null, selectedNodeId: null, activeNodeIds: [], waitingNodeIds: [], verifyLabel: null,
        }), () => {}, () => {});
        stageCanvas.current = instance;
        return () => { instance.destroy(); stageCanvas.current = null; previous.current = -1; };
    }, [ready]);

    useEffect(() => {
        const instance = stageCanvas.current;
        if (!instance || !frame) return;
        const { event, snapshot } = frame;
        const adjacent = index === previous.current + 1;
        previous.current = index;
        if (!adjacent || event.kind === "snapshot" || event.data.kind === "reset") {
            instance.reset();
            instance.buildGraph(snapshot.stageConfigs, snapshot.parallelNodes, event.kind === "flow" && event.data.kind === "reset" ? ["idea"] : snapshot.lit, snapshot.workflowSteps, snapshot.workerCandidates);
        }
        if (!adjacent || event.kind !== "flow") return;
        const movement = event.data;
        if (movement.kind === "light") instance.sendLight(movement.pairs, null, Math.max(90, (movement.duration ?? 880) / speed));
        if (movement.kind === "return") instance.returnToDesign(snapshot.designModels, () => {});
        if (movement.kind === "sendBack") instance.sendBack(movement.from, movement.to, movement.rewindTo);
    }, [frame, index, speed]);

    useEffect(() => {
        if (!playing || !frame) return;
        const next = frames[index + 1];
        if (!next) { setPlaying(false); return; }
        const movement = frame.event.kind === "flow" ? frame.event.data : undefined;
        const minimum = movement?.kind === "light" ? (movement.duration ?? 880) : 280;
        const wait = Math.max(80, Math.min(1200, Math.max(minimum, next.event.at - frame.event.at) / speed));
        const timer = setTimeout(() => setIndex((current) => current + 1), wait);
        return () => clearTimeout(timer);
    }, [playing, frame, frames, index, speed]);

    if (!replay) return <p className={muted} role={failed ? "alert" : "status"}>{failed ? "Couldn’t load this replay." : "Loading replay…"}</p>;
    if (!frame) return <p className={muted}>No usable snapshots were recorded for this run.</p>;

    const showPlaying = () => {
        if (playing) setPlaying(false);
        else {
            if (index === frames.length - 1) setIndex(0);
            setPlaying(true);
        }
    };
    return <div className="space-y-3">
        <div ref={host} className="h-64 w-full overflow-hidden rounded-xl quiet-box">
            <canvas ref={canvas} className="block h-full w-full pointer-events-none" aria-label="Recorded stage canvas" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
            <div className="flex gap-2">
                <button type="button" onClick={showPlaying} disabled={frames.length < 2} className={quietButton}>{playing ? "Pause" : "Play"}</button>
                <button type="button" onClick={() => setSpeed((current) => current === 1 ? 4 : 1)} aria-pressed={speed > 1} className={quietButton}>
                    {speed > 1 ? "Fast-forward on · 4×" : "Fast-forward · 4×"}
                </button>
            </div>
            <span className={muted}>Round {frame.snapshot.iteration} · {stageLabels[frame.snapshot.stage]} · {index + 1}/{frames.length}</span>
        </div>
        <label className="flex items-center gap-2 font-mono">
            Timeline <input type="range" min={0} max={frames.length - 1} value={index} onChange={(event) => {
                setPlaying(false);
                previous.current = -1;
                setIndex(event.currentTarget.valueAsNumber);
            }} className="flex-1" />
        </label>
        <p className={muted}>{frame.snapshot.status}</p>
        {frame.snapshot.runs.length > 0 && <p className={muted}>{frame.snapshot.runs.join(" · ")}</p>}
        {replay.truncated && <p className={muted}>This recording is longer than the replay limit. Showing the first 4,000 events.</p>}
    </div>;
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FeatureHistoryEntry, FeatureRunSummary, HistoryOverview, HistoryWindow, ReplaySnapshot, RunReplay } from "#shared/history.ts";
import { StageCanvas } from "./canvas.ts";
import { formatDuration } from "./run-duration.ts";
import { buildReelFrames, reelProgress, reelStageLabels, reelTotalMs, runMeta, scrubIndex, stageSegments, type StageSegment } from "./run-reel.ts";

const quietButton = "rounded-full quiet-box px-3 py-1 disabled:opacity-40";
const muted = "text-[var(--muted-foreground)]";
const number = new Intl.NumberFormat();
const stageLabels: Record<string, string> = {
    ...reelStageLabels, split: "Split", build: "Build", test: "Test",
};

export function HistoryPanel({ close }: { close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [tab, setTab] = useState<"runs" | "stats">("runs");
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
                    <button type="button" aria-pressed={tab === "runs"} className={`${quietButton} ${tab === "runs" ? "selected-fill" : ""}`} onClick={() => setTab("runs")}>Runs</button>
                    <button type="button" aria-pressed={tab === "stats"} className={`${quietButton} ${tab === "stats" ? "selected-fill" : ""}`} onClick={() => setTab("stats")}>Model stats</button>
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
            {overview && tab === "runs" && <RunList overview={overview} project={project} />}
            {overview && tab === "stats" && <ModelStats overview={overview} project={project} />}
            {!overview && <p className={`text-sm ${muted}`} role={failed ? "alert" : "status"}>{failed ? "Couldn’t load history." : "Loading history…"}</p>}
        </dialog>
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

function RunList({ overview, project }: { overview: HistoryOverview; project: string }) {
    const runs = overview.replays.filter((run) => !project || run.projectId === project);
    if (!runs.length) return <p className={`text-sm ${muted}`}>No recorded runs for this project selection.</p>;

    return <div className="space-y-5">
        {runs.map((run) => <RunReelCard key={run.id} run={run} />)}
    </div>;
}

interface ReelPosition {
    index: number;
    elapsed: number;
    completed: boolean;
}

const startPosition: ReelPosition = { index: 0, elapsed: 0, completed: false };

function RunReelCard({ run }: { run: FeatureHistoryEntry }) {
    const [replay, setReplay] = useState<RunReplay>();
    const [summary, setSummary] = useState<FeatureRunSummary | null>();
    const [failed, setFailed] = useState(false);
    const [position, setPosition] = useState(startPosition);
    const [seekRevision, setSeekRevision] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [frozen, setFrozen] = useState(false);
    const [speed, setSpeed] = useState(1);
    const canvas = useRef<HTMLCanvasElement>(null);
    const still = useRef<HTMLCanvasElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const stageCanvas = useRef<StageCanvas>(null);
    const latest = useRef<{ snapshot: ReplaySnapshot | undefined; playing: boolean; speed: number }>(null);
    const previous = useRef(-1);
    const cursor = useRef(startPosition);
    const spent = useRef(0);

    useEffect(() => {
        let alive = true;
        void window.arbiter.runReplay(run.id).then(
            (data) => { if (alive) setReplay(data); },
            () => { if (alive) setFailed(true); },
        );
        void window.arbiter.featureSummary(run.id).then(
            (data) => { if (alive) setSummary(data); },
            () => { if (alive) setSummary(null); },
        );
        return () => { alive = false; };
    }, [run.id]);

    const frames = useMemo(() => buildReelFrames(replay?.events ?? []), [replay]);
    const segments = useMemo(() => stageSegments(frames), [frames]);
    const total = reelTotalMs(frames);
    const { index, elapsed, completed } = position;
    const frame = frames[index];
    const showCanvas = frames.length > 0 && !completed;
    latest.current = { snapshot: frame?.snapshot, playing, speed };

    useEffect(() => {
        if (!showCanvas || !canvas.current || !host.current) return;
        const instance = new StageCanvas(canvas.current, host.current, () => {
            const snapshot = latest.current?.snapshot;
            const held = snapshot && /\b(awaiting|waiting|paused|clarification|permission)\b/i.test(snapshot.status);
            const workflowIds = snapshot?.workflowSteps?.filter((step) => step.status === "active").map((step) => step.id) ?? [];
            return {
                stage: snapshot?.stage ?? "idea", designModels: snapshot?.designModels ?? [],
                editingStageKey: null, selectedNodeId: null, activeNodeIds: [], verifyLabel: null,
                waitingNodeIds: held ? [...snapshot.lit, ...workflowIds] : latest.current?.playing ? [] : workflowIds,
            };
        }, () => {}, () => {});
        stageCanvas.current = instance;
        return () => { instance.destroy(); stageCanvas.current = null; previous.current = -1; };
    }, [showCanvas]);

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
        if (movement.kind === "light") instance.sendLight(movement.pairs, null, Math.max(90, (movement.duration ?? 880) / (latest.current?.speed ?? 1)));
        if (movement.kind === "return") instance.returnToDesign(snapshot.designModels, () => {});
        if (movement.kind === "sendBack") instance.sendBack(movement.from, movement.to, movement.rewindTo);
    }, [frame, index, seekRevision, showCanvas]);

    useEffect(() => {
        const first = frames[0];
        if (!playing || !first) return;

        let animation = 0;
        let lastTick = performance.now();
        const tick = (now: number) => {
            const current = cursor.current;
            const source = frames[current.index];
            if (!source) return;
            const next = frames[current.index + 1];
            const movement = source.event.kind === "flow" ? source.event.data : undefined;
            const minimum = movement?.kind === "light" ? movement.duration ?? 880 : 280;
            const gap = next ? next.event.at - source.event.at : 0;
            // Compress long gaps for viewing while retaining their recorded timeline offsets.
            const hold = Math.min(1200, Math.max(minimum, gap));
            const advance = Math.max(0, now - lastTick) * speed;
            const fraction = Math.min(1, advance / Math.max(1, hold - spent.current));
            const target = Math.max(current.elapsed, next ? next.event.at - first.event.at : total);
            lastTick = now;

            const updated = fraction === 1
                ? { index: next ? current.index + 1 : current.index, elapsed: target, completed: !next }
                : { ...current, elapsed: current.elapsed + (target - current.elapsed) * fraction };
            spent.current = fraction === 1 ? 0 : spent.current + advance;
            cursor.current = updated;
            setPosition(updated);
            if (updated.completed) setPlaying(false);
            else animation = requestAnimationFrame(tick);
        };
        animation = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(animation);
    }, [frames, playing, speed, total]);

    useLayoutEffect(() => {
        if (!frozen || !canvas.current || !still.current) return;
        still.current.width = canvas.current.width;
        still.current.height = canvas.current.height;
        still.current.getContext("2d")?.drawImage(canvas.current, 0, 0);
    }, [frozen]);

    const seek = (next: ReelPosition) => {
        previous.current = -1;
        spent.current = 0;
        cursor.current = next;
        setPosition(next);
        setSeekRevision((current) => current + 1);
    };
    const toggle = () => {
        if (!frame) return;
        if (completed) seek(startPosition);
        setFrozen(playing);
        setPlaying(!playing);
    };
    const scrub = (segment: StageSegment) => {
        setFrozen(false);
        setPlaying(false);
        seek({ index: scrubIndex(frames, segment), elapsed: (segment.startMs + segment.endMs) / 2, completed: false });
    };

    const { fills, active } = reelProgress(segments, elapsed);
    const headline = summary?.summary.trim() || run.label;
    const stage = summary?.stage ?? segments.at(-1)?.stage;
    const status = !stage && (run.status === "failed" || run.status === "abandoned") ? "stopped" : run.status;
    const metadata = runMeta(status, stage ?? "", run.startedAt, Date.now());
    const control = completed ? "↻ Replay" : playing ? "❚❚ Pause" : "▶ Play";

    return <article className="min-w-0 space-y-4 rounded-2xl quiet-box p-4 sm:p-5">
        <div ref={host} className="relative grid h-56 w-full min-w-0 place-items-center overflow-hidden rounded-xl quiet-box sm:h-64">
            {showCanvas && <canvas ref={canvas} className={`absolute inset-0 block h-full w-full pointer-events-none ${frozen ? "invisible" : ""}`} role="img" aria-label="Recorded stage canvas" />}
            {frozen && <canvas ref={still} className="absolute inset-0 block h-full w-full pointer-events-none" role="img" aria-label="Paused recorded stage canvas" />}
            {frame && <button type="button" onClick={toggle} aria-label={completed ? "Replay run" : playing ? "Pause replay" : "Play replay"} className="absolute inset-0 z-10 rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-4" />}
            {completed ? <div className="w-full max-w-lg space-y-2 px-5 text-center">
                <p className={`font-mono text-xs ${muted}`}>You got</p>
                <p className="line-clamp-3 wrap-anywhere text-sm font-medium">{summary?.summary.trim() || "No saved outcome summary."}</p>
                <span className="inline-block rounded-full subtle-fill px-3 py-1 text-xs">{run.status === "merged" ? "Merged" : "Not merged"}</span>
            </div> : frame ? (
                !playing && position === startPosition
                    ? <span className="pointer-events-none z-10 rounded-full selected-fill px-4 py-2 text-sm font-semibold">▶ Play</span>
                    : <span className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-[var(--card)] px-3 py-1 font-mono text-xs">{reelStageLabels[frame.snapshot.stage]}</span>
            ) : <p className={`px-3 text-center text-sm ${muted}`} role={failed ? "alert" : "status"}>
                {failed ? "Couldn’t load this replay." : replay ? "No usable snapshots were recorded for this run." : "Loading replay…"}
            </p>}
        </div>
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-[1_1_14rem] space-y-1">
                <p className={`truncate font-mono text-xs ${muted}`}>{metadata}</p>
                <h3 className="truncate text-base font-semibold" title={headline}>{headline}</h3>
                <p className={`truncate text-sm ${muted}`} title={summary?.request || run.label}>{run.label}</p>
            </div>
            <div className="sm:text-right">
                <p className="font-mono text-sm font-semibold tabular-nums">{frame ? formatDuration(total) : "—"}</p>
                <p className={`text-xs ${muted}`}>start to finish</p>
            </div>
        </header>
        {segments.length > 0 && <div className="flex flex-wrap gap-2" aria-label="Replay stages">
            {segments.map((segment, segmentIndex) => (
                <button key={segment.startIndex} type="button" onClick={() => scrub(segment)}
                    aria-current={active === segmentIndex ? "step" : undefined}
                    className={`relative flex max-w-full flex-wrap items-baseline gap-x-2 overflow-hidden rounded-full px-3 pt-1.5 pb-2 text-xs quiet-box ${active === segmentIndex ? "selected-fill" : ""}`}>
                    <span className="font-medium">{segment.label}</span>
                    <span className="font-mono tabular-nums opacity-75">{formatDuration(segment.endMs - segment.startMs)}</span>
                    <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-current opacity-60"
                        style={{ width: `${(completed ? 1 : fills[segmentIndex] ?? 0) * 100}%` }} />
                </button>
            ))}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
            <div className="flex gap-2">
                <button type="button" onClick={toggle} disabled={!frame} className={`${quietButton} selected-fill font-semibold`}>{control}</button>
                <button type="button" onClick={() => setSpeed((current) => current === 1 ? 4 : 1)} aria-pressed={speed === 4} className={quietButton}>{speed}×</button>
            </div>
            {elapsed > 0 && <span className={`tabular-nums ${muted}`}>at {formatDuration(elapsed)}</span>}
        </div>
        {replay?.truncated && <p className={`text-xs ${muted}`}>Showing the first 4,000 recorded events.</p>}
    </article>;
}

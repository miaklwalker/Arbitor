import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { META_ROLE_LABELS } from "#shared/contract.ts";
import type { FeatureHistoryEntry, FeatureRunSummary, HistoryOverview, HistoryWindow, ModelOutcomeStats, RunReplay } from "#shared/history.ts";
import { formatTokens, highlightParts, matchesQuery, sharePercent, sumBy } from "./history-studio.ts";
import { formatDuration } from "./run-duration.ts";
import { buildReelFrames, reelStageLabels, reelTotalMs, runMeta, stageSegments } from "./run-reel.ts";

const muted = "text-[var(--muted-foreground)]";
const pill = "rounded-full quiet-box px-3 py-1 disabled:opacity-40";
const field = "w-full min-w-0 rounded-lg quiet-box px-2.5 py-1.5 font-mono text-xs";
const railTitle = `text-[11px] uppercase tracking-[0.08em] ${muted}`;
const number = new Intl.NumberFormat();
const stageLabels: Record<string, string> = { ...reelStageLabels, split: "Split", build: "Build", test: "Test" };
const stageOrder = ["idea", "design", "spec", "split", "parallel", "test", "build", "verify", "review"];
const pipeline = Object.entries(reelStageLabels).map(([id, title]) => ({ id, title }));
const periods: { label: string; days: HistoryWindow | undefined }[] = [
    { label: "All", days: undefined }, { label: "90d", days: 90 }, { label: "30d", days: 30 }, { label: "7d", days: 7 },
];
const playStepMs = 900;

type View = "usage" | "runs" | "fit";
type Summaries = Record<string, FeatureRunSummary | null>;

const tokensOf = (row: { inputTokens: number; outputTokens: number }) => row.inputTokens + row.outputTokens;
const totalOf = <T,>(rows: readonly T[], value: (row: T) => number) => rows.reduce((sum, row) => sum + value(row), 0);

export function HistoryPanel({
    close,
    query: controlledQuery,
    setQuery: setControlledQuery,
    initialView = "usage",
    initialDays = 30,
    focusRunId = null,
}: {
    close: () => void;
    query?: string;
    setQuery?: (query: string) => void;
    initialView?: View;
    initialDays?: HistoryWindow | undefined;
    focusRunId?: string | null;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [view, setView] = useState<View>(initialView);
    const [overview, setOverview] = useState<HistoryOverview>();
    const [failed, setFailed] = useState(false);
    const [days, setDays] = useState<HistoryWindow | undefined>(initialDays);
    const [project, setProject] = useState("");
    const [localQuery, setLocalQuery] = useState("");
    const query = controlledQuery ?? localQuery;
    const setQuery = setControlledQuery ?? setLocalQuery;
    const [focusedRunId, setFocusedRunId] = useState<string | null>(focusRunId);
    const [stageChip, setStageChip] = useState("");
    const [workChip, setWorkChip] = useState("");
    const [summaries, setSummaries] = useState<Summaries>({});
    const requested = useRef(new Set<string>());
    const scrolledFocusRef = useRef<string | null>(null);

    useEffect(() => { dialog.current?.showModal(); }, []);

    useEffect(() => {
        let alive = true;
        setFailed(false);
        void window.arbiter.historyOverview(days).then(
            (data) => { if (alive) setOverview(data); },
            () => {
                if (!alive) return;
                setOverview(undefined);
                setFailed(true);
            },
        );
        return () => { alive = false; };
    }, [days]);

    // Run titles come from each run's saved summary, which search needs before a card is shown.
    useEffect(() => {
        const ids = [
            ...(focusedRunId ? [focusedRunId] : []),
            ...(overview?.replays.map(({ id }) => id) ?? []),
        ];
        for (const id of ids) {
            if (requested.current.has(id)) continue;
            requested.current.add(id);
            const save = (summary: FeatureRunSummary | null) => setSummaries((current) => ({ ...current, [id]: summary }));
            void window.arbiter.featureSummary(id).then(save, () => save(null));
        }
    }, [overview, focusedRunId]);

    useEffect(() => {
        if (!focusedRunId || view !== "runs" || !overview || scrolledFocusRef.current === focusedRunId) return;
        const target = [...(dialog.current?.querySelectorAll<HTMLElement>("[data-feature-id]") ?? [])]
            .find((element) => element.dataset.featureId === focusedRunId);
        if (target) {
            target.scrollIntoView?.({ block: "nearest" });
            scrolledFocusRef.current = focusedRunId;
        }
    }, [focusedRunId, view, overview]);

    const names = new Map(overview?.projects.map(({ id, name }) => [id, name]));
    const nameOf = (id: string) => names.get(id) ?? id;
    const inProject = (row: { projectId: string }) => !project || row.projectId === project;

    // Usage
    const stageRows = overview?.usage.filter(inProject) ?? [];
    const backgroundRows = overview?.backgroundUsage.filter(inProject) ?? [];
    const stageTokens = totalOf(stageRows, tokensOf);
    const backgroundTokens = totalOf(backgroundRows, tokensOf);
    const allTokens = stageTokens + backgroundTokens;

    // Runs
    const since = days === undefined ? 0 : Date.now() - days * 86_400_000;
    const replayList = overview?.replays ?? [];
    const focusedSummaryRun = focusedRunId && !replayList.some((run) => run.id === focusedRunId)
        ? overview?.summaries.find((run) => run.id === focusedRunId)
        : undefined;
    const candidateRuns = focusedSummaryRun ? [focusedSummaryRun, ...replayList] : replayList;
    const runs = candidateRuns.filter((run) =>
        (focusedRunId !== null && run.id === focusedRunId)
        || (inProject(run) && run.startedAt >= since && matchesQuery(
            [run.label, summaries[run.id]?.summary, summaries[run.id]?.request, nameOf(run.projectId), run.status], query,
        )),
    );

    // Fit & findings
    const observations = overview?.modelOutcomes.filter(inProject) ?? [];
    const workTypes = [...new Set(observations.flatMap((row) => row.workType ? [row.workType] : []))].sort();
    const selectedType = workTypes.includes(workChip) ? workChip : "";
    const fits = fitRows(observations.filter((row) => matchesQuery(
        [stageLabels[row.stage] ?? row.stage, row.workType, row.modelKey, nameOf(row.projectId)], query,
    )), selectedType);
    const faults = (overview?.findings ?? []).filter((row) => inProject(row) && matchesQuery([row.fault, nameOf(row.projectId)], query))
        .sort((a, b) => b.count - a.count || a.fault.localeCompare(b.fault));

    const views: { key: View; label: string; badge: string }[] = [
        { key: "usage", label: "Usage & Spend", badge: formatTokens(allTokens) },
        { key: "runs", label: "Run Replays", badge: String(runs.length) },
        { key: "fit", label: "Fit & Findings", badge: String(fits.length + faults.length) },
    ];
    const context = `${days === undefined ? "All recorded time" : `Last ${days} days`} · ${project ? nameOf(project) : "All projects"}`;

    return (
        <dialog ref={dialog} aria-label="History studio"
            onCancel={(event) => { event.preventDefault(); close(); }}
            // Esc closes straight away, even when the search box would otherwise just clear itself.
            onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                close();
            }}
            className="history-studio modal-card rounded-2xl text-[var(--foreground)] backdrop:bg-black/40">
            <div className="history-grid">
                <aside className="history-rail">
                    <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                            <h2 className={railTitle}>History Views</h2>
                            <button type="button" className={`${pill} font-mono text-xs`} onClick={close}>Close</button>
                        </div>
                        <nav className="history-views" aria-label="History views">
                            {views.map(({ key, label, badge }) => (
                                <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
                                    className={`flex items-center justify-between gap-2 rounded-[10px] border px-2.5 py-2 text-left text-[13px] ${view === key ? "border-[var(--border)] subtle-fill font-medium" : `border-transparent hover:text-[var(--foreground)] ${muted}`}`}>
                                    <span>{label}</span>
                                    <span className={`rounded-full subtle-fill px-2 font-mono text-[11px] tabular-nums ${muted}`}>{overview ? badge : "—"}</span>
                                </button>
                            ))}
                        </nav>
                    </div>
                    <label className="block space-y-2">
                        <span className={railTitle}>Search</span>
                        <input type="search" value={query} onChange={(event) => { setFocusedRunId(null); setQuery(event.currentTarget.value); }} placeholder="Filter anything..." className={field} />
                    </label>
                    <div className="space-y-2">
                        <p className={railTitle}>Period</p>
                        <div className="grid grid-cols-4 gap-1 font-mono text-[11px]" role="group" aria-label="Period">
                            {periods.map((period) => (
                                <button key={period.label} type="button" aria-pressed={days === period.days} onClick={() => setDays(period.days)}
                                    className={`rounded-md quiet-box py-1 ${days === period.days ? "selected-fill font-semibold" : muted}`}>{period.label}</button>
                            ))}
                        </div>
                    </div>
                    <label className="block space-y-2">
                        <span className={railTitle}>Project</span>
                        <select value={project} onChange={(event) => setProject(event.currentTarget.value)} className={field}>
                            <option value="">All projects</option>
                            {overview?.projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                        </select>
                    </label>
                    <div className="history-share rounded-xl quiet-box p-3 text-xs">
                        <div className="flex justify-between gap-2">
                            <span className={muted}>Background share</span>
                            <strong className="font-mono tabular-nums">{sharePercent(backgroundTokens, allTokens)}%</strong>
                        </div>
                        <SplitBar stage={stageTokens} background={backgroundTokens} scale={allTokens} className="my-2 h-1.5" />
                        <p className={`font-mono text-[11px] ${muted}`}>{formatTokens(stageTokens)} stage · {formatTokens(backgroundTokens)} bg</p>
                    </div>
                </aside>

                <main className="history-main">
                    {!overview ? <p className={`text-sm ${muted}`} role={failed ? "alert" : "status"}>{failed ? "Couldn’t load history." : "Loading history…"}</p>
                        : view === "usage" ? <>
                            <PaneHeader title="Overall & Background Usage"><span className={`font-mono text-xs ${muted}`}>{context}</span></PaneHeader>
                            <UsageView stageRows={stageRows} backgroundRows={backgroundRows} nameOf={nameOf} query={query} stageChip={stageChip} setStageChip={setStageChip} />
                        </> : view === "runs" ? <>
                            <PaneHeader title="Run Replays"><span className={`font-mono text-xs ${muted}`}>{runs.length} recorded runs</span></PaneHeader>
                            {runs.length ? <div className="space-y-4">
                                {runs.map((run) => <RunCard key={run.id} run={run} summary={summaries[run.id]} project={nameOf(run.projectId)} query={query} />)}
                            </div> : <Quiet>No recorded runs match this selection.</Quiet>}
                        </> : <>
                            <PaneHeader title="Model Fit & Verifier Findings">
                                <Chips label="Work type" all="All work types" options={workTypes.map((key) => [key, key])} selected={selectedType} select={setWorkChip} />
                            </PaneHeader>
                            <div className="space-y-4">
                                <Section title="Model fit by stage" aside={<span className={`font-mono text-[11px] ${muted}`}>{fits.length} records</span>}>
                                    {overview.outcomesTruncated && <p className={`px-4 pt-3 text-xs ${muted}`}>Showing the most recent {number.format(20_000)} routing observations.</p>}
                                    {fits.length ? <Table headings={["Stage", "Work type", "Model", "Positive", "Negative", "Samples", "Share"]} rows={fits.map((row) => ({
                                        key: JSON.stringify([row.stage, row.workType, row.modelKey]),
                                        cells: [
                                            <Hi text={stageLabels[row.stage] ?? row.stage} query={query} />,
                                            <Hi text={row.workType ?? "Untagged"} query={query} />,
                                            <ModelTag><Hi text={row.modelKey} query={query} /></ModelTag>,
                                            number.format(row.wins), number.format(row.losses), number.format(row.wins + row.losses),
                                            `${sharePercent(row.wins, row.wins + row.losses)}%`,
                                        ],
                                    }))} /> : <Quiet inset>No routing outcomes match these filters.</Quiet>}
                                </Section>
                                <Section title="Correctness verifier findings" aside={<span className={`font-mono text-[11px] ${muted}`}>{faults.length} types</span>}>
                                    {faults.length ? <Table headings={["Finding type", "Project", "Count"]} rows={faults.map((row) => ({
                                        key: JSON.stringify([row.projectId, row.fault]),
                                        cells: [<Hi text={row.fault} query={query} />, <Hi text={nameOf(row.projectId)} query={query} />, number.format(row.count)],
                                    }))} /> : <Quiet inset>No verifier findings match these filters.</Quiet>}
                                </Section>
                            </div>
                        </>}
                </main>
            </div>
        </dialog>
    );
}

/**
 * One row per stage, work type and model. With no work type chosen, outcomes that
 * carry no tag are listed as their own row so they don't drop out of the table.
 */
function fitRows(observations: ModelOutcomeStats[], workType: string): ModelOutcomeStats[] {
    const rows = sumBy(observations, (row) => JSON.stringify([row.stage, row.modelKey, row.workType]), ["wins", "losses"]);
    const shown = rows.filter((row) => workType ? row.workType === workType : row.workType !== null);
    if (!workType) {
        for (const all of rows.filter((row) => row.workType === null)) {
            const tagged = shown.filter((row) => row.stage === all.stage && row.modelKey === all.modelKey);
            const wins = Math.max(0, all.wins - totalOf(tagged, (row) => row.wins));
            const losses = Math.max(0, all.losses - totalOf(tagged, (row) => row.losses));
            if (wins + losses > 0) shown.push({ ...all, wins, losses });
        }
    }
    const share = (row: ModelOutcomeStats) => row.wins / (row.wins + row.losses);
    return shown.sort((a, b) => stageOrder.indexOf(a.stage) - stageOrder.indexOf(b.stage)
        || (a.workType ?? "").localeCompare(b.workType ?? "") || share(b) - share(a) || a.modelKey.localeCompare(b.modelKey));
}

function UsageView({ stageRows, backgroundRows, nameOf, query, stageChip, setStageChip }: {
    stageRows: HistoryOverview["usage"];
    backgroundRows: HistoryOverview["backgroundUsage"];
    nameOf: (id: string) => string;
    query: string;
    stageChip: string;
    setStageChip: (stage: string) => void;
}) {
    const everything = [...stageRows, ...backgroundRows];
    const stageTokens = totalOf(stageRows, tokensOf);
    const backgroundTokens = totalOf(backgroundRows, tokensOf);
    const allTokens = stageTokens + backgroundTokens;
    const backgroundShare = sharePercent(backgroundTokens, allTokens);

    const models = sumBy(
        [
            ...stageRows.map((row) => ({ model: row.modelKey, stage: tokensOf(row), background: 0 })),
            ...backgroundRows.map((row) => ({ model: row.modelKey, stage: 0, background: tokensOf(row) })),
        ],
        (row) => row.model, ["stage", "background"],
    ).sort((a, b) => b.stage + b.background - (a.stage + a.background) || a.model.localeCompare(b.model));
    const largest = models[0] ? models[0].stage + models[0].background : 0;

    const background = sumBy(
        backgroundRows.filter((row) => matchesQuery([META_ROLE_LABELS[row.role] ?? row.role, row.modelKey, nameOf(row.projectId)], query)),
        (row) => JSON.stringify([row.role, row.modelKey, row.auto]), ["runs", "inputTokens", "outputTokens"],
    ).sort((a, b) => tokensOf(b) - tokensOf(a));
    const roles = new Set(background.map((row) => row.role)).size;

    const stages = [...new Set(stageRows.map((row) => row.stage))].sort((a, b) => stageOrder.indexOf(a) - stageOrder.indexOf(b));
    const selectedStage = stages.includes(stageChip) ? stageChip : "";
    const handoffs = sumBy(
        stageRows.filter((row) => (!selectedStage || row.stage === selectedStage)
            && matchesQuery([stageLabels[row.stage] ?? row.stage, row.modelKey, nameOf(row.projectId)], query)),
        (row) => JSON.stringify([row.stage, row.modelKey]), ["runs", "inputTokens", "outputTokens"],
    ).sort((a, b) => stageOrder.indexOf(a.stage) - stageOrder.indexOf(b.stage) || tokensOf(b) - tokensOf(a));

    const stats: [string, string][] = [
        ["Stage handoffs", `${formatTokens(stageTokens)} (${sharePercent(stageTokens, allTokens)}%)`],
        ["Background model jobs", `${formatTokens(backgroundTokens)} (${backgroundShare}%)`],
        ["Input / Output split", `${formatTokens(totalOf(everything, (row) => row.inputTokens))} / ${formatTokens(totalOf(everything, (row) => row.outputTokens))}`],
    ];

    return <div className="space-y-4">
        <div className="history-hero">
            <section className="min-w-0 rounded-xl quiet-box p-4">
                <div className="mb-3 flex justify-between gap-2 text-xs">
                    <h4 className="font-semibold">Overall usage</h4>
                    <span className={`font-mono ${muted}`}>{number.format(totalOf(everything, (row) => row.runs))} calls</span>
                </div>
                <p className="mb-1.5 font-mono text-2xl font-semibold tabular-nums">{formatTokens(allTokens)} <span className={`text-xs font-normal ${muted}`}>tokens</span></p>
                <dl className="text-xs">
                    {stats.map(([label, value]) => <div key={label} className="hairline-t flex justify-between gap-2 py-1.5">
                        <dt>{label}</dt><dd className="font-mono tabular-nums">{value}</dd>
                    </div>)}
                </dl>
            </section>
            <section className="min-w-0 rounded-xl quiet-box p-4">
                <div className="mb-3 flex justify-between gap-2 text-xs">
                    <h4 className="font-semibold">Combined usage by model</h4>
                    <span className={`font-mono ${muted}`}>Stage + BG</span>
                </div>
                {models.length ? <ul className="space-y-2.5 text-xs">
                    {models.map((row) => <li key={row.model}>
                        <div className="mb-1 flex flex-wrap justify-between gap-x-2">
                            <span><Hi text={row.model} query={query} /></span>
                            <span className={`font-mono tabular-nums ${muted}`}>{formatTokens(row.stage + row.background)} ({formatTokens(row.stage)} + {formatTokens(row.background)})</span>
                        </div>
                        <SplitBar stage={row.stage} background={row.background} scale={largest} className="h-[7px]" />
                    </li>)}
                </ul> : <Quiet>No model usage for this selection.</Quiet>}
            </section>
        </div>

        <Section title="Background model usage" aside={<span className={`font-mono text-[11px] ${muted}`}>{roles} roles · {formatTokens(backgroundTokens)}</span>}>
            {background.length ? <Table headings={["Role", "Model", "Runs", "Input", "Output", "Share"]} rows={background.map((row) => ({
                key: JSON.stringify([row.role, row.modelKey, row.auto]),
                cells: [
                    <Hi text={META_ROLE_LABELS[row.role] ?? row.role} query={query} />,
                    <ModelTag auto={row.auto}>{row.auto && "auto · "}<Hi text={row.modelKey} query={query} /></ModelTag>,
                    number.format(row.runs), number.format(row.inputTokens), number.format(row.outputTokens),
                    `${sharePercent(tokensOf(row), backgroundTokens)}%`,
                ],
            }))} /> : <Quiet inset>No background model usage matches these filters.</Quiet>}
        </Section>

        <Section title="Stage handoff usage" aside={<Chips label="Stage" all="All stages" options={stages.map((key) => [key, stageLabels[key] ?? key])} selected={selectedStage} select={setStageChip} />}>
            {handoffs.length ? <Table headings={["Stage", "Model", "Runs", "Input", "Output", "Total"]} rows={handoffs.map((row) => ({
                key: JSON.stringify([row.stage, row.modelKey]),
                cells: [
                    <Hi text={stageLabels[row.stage] ?? row.stage} query={query} />,
                    <ModelTag><Hi text={row.modelKey} query={query} /></ModelTag>,
                    number.format(row.runs), number.format(row.inputTokens), number.format(row.outputTokens), formatTokens(tokensOf(row)),
                ],
            }))} /> : <Quiet inset>No handoff usage matches these filters.</Quiet>}
        </Section>
    </div>;
}

function Hi({ text, query }: { text: string; query: string }) {
    return <>{highlightParts(text, query).map((part, index) => part.match
        ? <mark key={index} className="rounded-sm bg-amber-300/25 text-inherit">{part.text}</mark>
        : <Fragment key={index}>{part.text}</Fragment>)}</>;
}

function Quiet({ children, inset = false }: { children: ReactNode; inset?: boolean }) {
    return <p className={`text-[13px] ${muted} ${inset ? "px-4 py-3" : ""}`}>{children}</p>;
}

function PaneHeader({ title, children }: { title: string; children: ReactNode }) {
    return <header className="hairline-b mb-4 flex flex-wrap items-baseline justify-between gap-2 pb-3">
        <h3 className="text-[17px] font-semibold">{title}</h3>
        {children}
    </header>;
}

function Section({ title, aside, children }: { title: string; aside: ReactNode; children: ReactNode }) {
    return <section className="min-w-0 overflow-hidden rounded-xl quiet-box">
        <div className="hairline-b flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <h4 className="text-[13px] font-semibold">{title}</h4>
            {aside}
        </div>
        {children}
    </section>;
}

function Chips({ label, all, options, selected, select }: {
    label: string;
    all: string;
    options: [key: string, label: string][];
    selected: string;
    select: (key: string) => void;
}) {
    return <div className="flex flex-wrap gap-1.5 font-mono text-[11px]" role="group" aria-label={label}>
        {[["", all] as const, ...options].map(([key, text]) => (
            <button key={key} type="button" aria-pressed={selected === key} onClick={() => select(key)}
                className={`rounded-full quiet-box px-2.5 py-0.5 ${selected === key ? "selected-fill font-semibold" : muted}`}>{text}</button>
        ))}
    </div>;
}

function ModelTag({ auto = false, children }: { auto?: boolean; children: ReactNode }) {
    return <span className={`rounded-full border px-2 py-0.5 text-[11px] ${auto ? "border-sky-400/50 text-sky-300" : "border-[var(--border)]"}`}>{children}</span>;
}

function Table({ headings, rows }: { headings: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
    return <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-left font-mono text-xs">
            <thead><tr>{headings.map((heading) => <th key={heading} scope="col" className={`px-3.5 py-2 font-medium ${muted}`}>{heading}</th>)}</tr></thead>
            <tbody>{rows.map((row) => <tr key={row.key} className="hairline-t">
                {row.cells.map((cell, index) => <td key={headings[index]} className="px-3.5 py-2 tabular-nums">{cell}</td>)}
            </tr>)}</tbody>
        </table>
    </div>;
}

/** Stage and background tokens as two segments of `scale`; empty when there is nothing to compare. */
function SplitBar({ stage, background, scale, className }: { stage: number; background: number; scale: number; className: string }) {
    const width = (part: number) => ({ width: `${scale > 0 ? (part / scale) * 100 : 0}%` });
    return <div aria-hidden="true" className={`flex overflow-hidden rounded-full bg-[var(--border)]/75 ${className}`}>
        <div className="bg-[var(--foreground)]" style={width(stage)} />
        <div className="bg-sky-400" style={width(background)} />
    </div>;
}

function RunCard({ run, summary, project, query }: {
    run: FeatureHistoryEntry;
    summary: FeatureRunSummary | null | undefined;
    project: string;
    query: string;
}) {
    const [replay, setReplay] = useState<RunReplay>();
    const [failed, setFailed] = useState(false);
    const [position, setPosition] = useState({ index: 0, done: false });
    const [playing, setPlaying] = useState(false);

    useEffect(() => {
        let alive = true;
        void window.arbiter.runReplay(run.id).then(
            (data) => { if (alive) setReplay(data); },
            () => { if (alive) setFailed(true); },
        );
        return () => { alive = false; };
    }, [run.id]);

    const frames = useMemo(() => buildReelFrames(replay?.events ?? []), [replay]);
    const segments = useMemo(() => stageSegments(frames), [frames]);
    const { index, done } = position;

    useEffect(() => {
        if (!playing) return;
        const timer = setTimeout(() => {
            if (index + 1 < segments.length) {
                setPosition({ index: index + 1, done: false });
            } else {
                setPosition({ index, done: true });
                setPlaying(false);
            }
        }, playStepMs);
        return () => clearTimeout(timer);
    }, [playing, index, segments.length]);

    const toggle = () => {
        if (done) setPosition({ index: 0, done: false });
        setPlaying(!playing);
    };
    const scrub = (next: number) => {
        setPlaying(false);
        setPosition({ index: next, done: false });
    };

    const current = segments[index]?.stage;
    const passed = new Set(segments.slice(0, index).map((segment) => segment.stage));
    const stage = summary?.stage ?? segments.at(-1)?.stage;
    const recordedFlow = frames.at(-1)?.snapshot.flowGraph;
    const stageName = recordedFlow ? segments.at(-1)?.label : stage ? stageLabels[stage] ?? stage : undefined;
    const stages = recordedFlow ? [{ id: "idea", title: "Idea" }, ...recordedFlow.stages] : pipeline;
    const when = runMeta(run.status, stage ?? "", run.startedAt, Date.now()).split(" · ").at(-1);
    const markdown = summary?.customMarkdown ?? summary?.planMarkdown;
    const title = summary?.customMarkdown ? run.label : summary?.planMarkdown ? "Implementation plan" : summary?.summary.trim() || run.label;
    const request = summary?.request || run.label;

    return <article data-feature-id={run.id} className="min-w-0 space-y-3.5 rounded-2xl quiet-box p-4 sm:p-5">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-[1_1_14rem] space-y-1">
                <p className={`truncate font-mono text-[11px] ${muted}`}>
                    <Hi text={project} query={query} /> · <Hi text={run.status} query={query} />{stageName && ` · ${stageName}`} · {when}
                </p>
                <h4 className="line-clamp-2 wrap-anywhere text-[15px] font-semibold" title={title}><Hi text={title} query={query} /></h4>
                <p className={`line-clamp-2 wrap-anywhere text-[13px] ${muted}`} title={request}><Hi text={run.label} query={query} /></p>
            </div>
            <div className="sm:text-right">
                <p className="font-mono text-sm font-semibold tabular-nums">{frames.length ? formatDuration(reelTotalMs(frames)) : "—"}</p>
                <p className={`text-[11px] ${muted}`}>start to finish</p>
            </div>
        </header>
        <div className="grid min-h-20 place-items-center rounded-xl quiet-box px-3.5 py-4">
            {!segments.length ? <p className={`text-center text-[13px] ${muted}`} role={failed ? "alert" : "status"}>
                {failed ? "Couldn’t load this replay." : replay ? "No usable snapshots were recorded for this run." : "Loading replay…"}
            </p> : done ? <div className="max-w-lg space-y-1.5 text-center">
                <p className={`font-mono text-[11px] ${muted}`}>You got</p>
                <p className="line-clamp-3 wrap-anywhere text-[13px]">{summary?.summary.trim() ? <Hi text={summary.summary.trim()} query={query} /> : "No saved outcome summary."}</p>
                <span className="inline-block rounded-full subtle-fill px-3 py-1 text-[11px]">{markdown && run.status === "ready" ? "Result saved" : run.status === "merged" ? "Merged" : "Not merged"}</span>
            </div> : <ol className="flex flex-wrap items-center justify-center gap-1.5 font-mono text-[11px]" aria-label="Stage progression">
                {stages.map(({ id, title: stageTitle }, position) => <li key={id} className="flex items-center gap-1.5">
                    {position > 0 && <span aria-hidden="true" className={muted}>→</span>}
                    <span aria-current={current === id ? "step" : undefined}
                        className={`rounded-full border px-2.5 py-1 ${current === id ? "selected-fill font-semibold" : passed.has(id) ? "border-[var(--foreground)]/45" : `border-[var(--border)] ${muted}`}`}>
                        {stageTitle}
                    </span>
                </li>)}
            </ol>}
        </div>
        {segments.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Replay stages">
            {segments.map((segment, segmentIndex) => {
                const active = !done && segmentIndex === index;
                return <button key={segment.startIndex} type="button" onClick={() => scrub(segmentIndex)} aria-current={active ? "step" : undefined}
                    className={`flex items-baseline gap-2 rounded-full quiet-box px-3 py-1 text-[11px] ${active ? "selected-fill" : ""}`}>
                    <span className="font-medium">{segment.label}</span>
                    <span className="font-mono tabular-nums opacity-75">{formatDuration(segment.endMs - segment.startMs)}</span>
                </button>;
            })}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
            <button type="button" onClick={toggle} disabled={!segments.length} className={`${pill} selected-fill font-semibold`}>
                {done ? "↻ Replay" : playing ? "❚❚ Pause" : "▶ Play"}
            </button>
            <span className={`tabular-nums ${muted}`}>Stage {formatTokens(run.stageTokens)} · Background {formatTokens(run.backgroundTokens)}</span>
        </div>
        {markdown && <details className="rounded-xl subtle-fill px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium">{summary?.customMarkdown ? "Read result" : "Read plan"}</summary>
            <pre className="mt-2 whitespace-pre-wrap wrap-anywhere font-mono text-xs">{markdown}</pre>
        </details>}
        {replay?.truncated && <p className={`text-xs ${muted}`}>Showing the first 4,000 recorded events.</p>}
    </article>;
}

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { META_ROLE_LABELS } from "#shared/contract.ts";
import type { FeatureHistoryEntry, FeatureRunSummary, HistoryOverview, HistoryWindow, ModelOutcomeStats, ReplaySnapshot, RunReplay } from "#shared/history.ts";
import { StageCanvas } from "./canvas.ts";
import { returnColumns, runCanvasFlow } from "./main-flow-canvas.ts";
import { formatTokens, highlightParts, matchesQuery, sharePercent, sumBy } from "./history-studio.ts";
import { formatDuration } from "./run-duration.ts";
import { buildReelFrames, reelProgress, reelStageLabels, reelTotalMs, runMeta, scrubIndex, stageSegments, type StageSegment } from "./run-reel.ts";

const muted = "text-[var(--muted-foreground)]";
const pill = "rounded-full quiet-box px-3 py-1 disabled:opacity-40";
const field = "w-full min-w-0 rounded-lg quiet-box px-2.5 py-1.5 font-mono text-xs";
const railTitle = `text-[11px] uppercase tracking-[0.08em] ${muted}`;
const number = new Intl.NumberFormat();
const stageLabels: Record<string, string> = { ...reelStageLabels, split: "Split", build: "Build", test: "Test", plan: "Plan", "custom-flow": "Custom flows" };
const stageOrder = ["idea", "design", "spec", "split", "parallel", "test", "build", "verify", "review", "plan", "custom-flow"];
const periods: { label: string; days: HistoryWindow | undefined }[] = [
    { label: "All", days: undefined }, { label: "90d", days: 90 }, { label: "30d", days: 30 }, { label: "7d", days: 7 },
];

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
    const tasteTests = (overview?.tasteTests ?? []).filter((row) => inProject(row) && matchesQuery([row.label, nameOf(row.projectId)], query));
    const graded = tasteTests.flatMap(({ agreement }) => agreement === null ? [] : [agreement]);

    const views: { key: View; label: string; badge: string }[] = [
        { key: "usage", label: "Usage", badge: formatTokens(allTokens) },
        { key: "runs", label: "Run Replays", badge: String(runs.length) },
        { key: "fit", label: "Fit & Findings", badge: String(fits.length + faults.length + tasteTests.length) },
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
                                <Section title="Taste Tests: how well Arbitor knows your taste" aside={<span className={`font-mono text-[11px] ${muted}`}>
                                    {graded.length ? `${percentOf(graded.reduce((sum, value) => sum + value, 0) / graded.length)} mean agreement` : `${tasteTests.length} tests`}
                                </span>}>
                                    {tasteTests.length ? <Table headings={["Run", "Project", "Agreement", "Coverage", "Calibration", "Rating", "Branch"]} rows={tasteTests.map((row) => ({
                                        key: row.featureId,
                                        cells: [
                                            <Hi text={row.label} query={query} />, <Hi text={nameOf(row.projectId)} query={query} />,
                                            percentOf(row.agreement), percentOf(row.coverage), percentOf(row.calibration),
                                            row.overall === null ? "—" : `${row.overall}/5`, row.status === "kept" ? "kept" : "discarded",
                                        ],
                                    }))} /> : <Quiet inset>No Taste Tests in this selection. Start one from the intent card.</Quiet>}
                                </Section>
                            </div>
                        </>}
                </main>
            </div>
        </dialog>
    );
}

function percentOf(value: number | null): string {
    return value === null ? "—" : `${Math.round(value * 100)}%`;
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

interface ReelPosition { index: number; elapsed: number; completed: boolean }
const startPosition: ReelPosition = { index: 0, elapsed: 0, completed: false };

function RunCard({ run, summary, project, query }: {
    run: FeatureHistoryEntry;
    summary: FeatureRunSummary | null | undefined;
    project: string;
    query: string;
}) {
    const [replay, setReplay] = useState<RunReplay>();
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
        return () => { alive = false; };
    }, [run.id]);

    const frames = useMemo(() => buildReelFrames(replay?.events ?? []), [replay]);
    const segments = useMemo(() => stageSegments(frames), [frames]);
    const total = reelTotalMs(frames);
    const { index, elapsed, completed } = position;
    const frame = frames[index];
    const showCanvas = frames.length > 0 && !completed;
    latest.current = { snapshot: frame?.snapshot, playing, speed };

    // The same network the live canvas draws, driven by the recorded snapshots and light movements.
    useEffect(() => {
        if (!showCanvas || !canvas.current || !host.current) return;
        const instance = new StageCanvas(canvas.current, host.current, () => {
            const snapshot = latest.current?.snapshot;
            const held = snapshot && /\b(awaiting|waiting|paused|clarification|permission)\b/i.test(snapshot.status);
            const workflowIds = snapshot?.workflowSteps?.filter((step) => step.status === "active").map((step) => step.id) ?? [];
            return {
                editingStageKey: null, selectedNodeId: null, activeNodeIds: [],
                waitingNodeIds: held ? [...snapshot.lit, ...workflowIds] : latest.current?.playing ? [] : workflowIds,
            };
        }, () => {});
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
            const lit = event.kind === "flow" && event.data.kind === "reset" ? ["idea"] : snapshot.lit;
            instance.setFlow(runCanvasFlow(snapshot, lit, snapshot.flowGraph));
        }
        if (!adjacent || event.kind !== "flow") return;
        const movement = event.data;
        if (movement.kind === "light") instance.sendLight(movement.pairs, null, Math.max(90, (movement.duration ?? 880) / (latest.current?.speed ?? 1)));
        if (movement.kind === "return") {
            const { from, to } = returnColumns(movement);
            instance.returnTo(from, to, () => {});
        }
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
            // Compress long gaps for viewing while keeping their recorded timeline offsets.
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
    const stage = summary?.stage ?? segments.at(-1)?.stage;
    const recordedFlow = frames.at(-1)?.snapshot.flowGraph;
    const stageName = recordedFlow ? segments.at(-1)?.label : stage ? stageLabels[stage] ?? stage : undefined;
    const when = runMeta(run.status, stage ?? "", run.startedAt, Date.now()).split(" · ").at(-1);
    const markdown = summary?.resultMarkdown;
    const title = markdown ? run.label : summary?.summary.trim() || run.label;
    const request = summary?.request || run.label;
    const current = frame ? segments[active ?? 0]?.label : undefined;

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
                <p className="font-mono text-sm font-semibold tabular-nums">{frames.length ? formatDuration(total) : "—"}</p>
                <p className={`text-[11px] ${muted}`}>start to finish</p>
            </div>
        </header>
        <div ref={host} className="relative grid h-56 w-full min-w-0 place-items-center overflow-hidden rounded-xl quiet-box sm:h-64">
            {showCanvas && <canvas ref={canvas} className={`absolute inset-0 block h-full w-full pointer-events-none ${frozen ? "invisible" : ""}`} role="img" aria-label="Recorded stage canvas" />}
            {frozen && <canvas ref={still} className="absolute inset-0 block h-full w-full pointer-events-none" role="img" aria-label="Paused recorded stage canvas" />}
            {frame && <button type="button" onClick={toggle} aria-label={completed ? "Replay run" : playing ? "Pause replay" : "Play replay"} className="absolute inset-0 z-10 rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-4" />}
            {completed ? <div className="w-full max-w-lg space-y-1.5 px-5 text-center">
                <p className={`font-mono text-[11px] ${muted}`}>You got</p>
                <p className="line-clamp-3 wrap-anywhere text-[13px]">{summary?.summary.trim() ? <Hi text={summary.summary.trim()} query={query} /> : "No saved outcome summary."}</p>
                <span className="inline-block rounded-full subtle-fill px-3 py-1 text-[11px]">{markdown && run.status === "ready" ? "Result saved" : run.status === "merged" ? "Merged" : "Not merged"}</span>
            </div> : frame ? (
                !playing && position === startPosition
                    ? <span className="pointer-events-none z-10 rounded-full selected-fill px-4 py-2 text-sm font-semibold">▶ Play</span>
                    : current && <span className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-[var(--card)] px-3 py-1 font-mono text-xs">{current}</span>
            ) : <p className={`px-3 text-center text-[13px] ${muted}`} role={failed ? "alert" : "status"}>
                {failed ? "Couldn’t load this replay." : replay ? "No usable snapshots were recorded for this run." : "Loading replay…"}
            </p>}
        </div>
        {segments.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Replay stages">
            {segments.map((segment, segmentIndex) => (
                <button key={segment.startIndex} type="button" onClick={() => scrub(segment)}
                    aria-current={!completed && active === segmentIndex ? "step" : undefined}
                    className={`relative flex max-w-full flex-wrap items-baseline gap-x-2 overflow-hidden rounded-full px-3 pt-1 pb-1.5 text-[11px] quiet-box ${!completed && active === segmentIndex ? "selected-fill" : ""}`}>
                    <span className="font-medium">{segment.label}</span>
                    <span className="font-mono tabular-nums opacity-75">{formatDuration(segment.endMs - segment.startMs)}</span>
                    <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-current opacity-60"
                        style={{ width: `${(completed ? 1 : fills[segmentIndex] ?? 0) * 100}%` }} />
                </button>
            ))}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
            <div className="flex items-center gap-2">
                <button type="button" onClick={toggle} disabled={!frame} className={`${pill} selected-fill font-semibold`}>
                    {completed ? "↻ Replay" : playing ? "❚❚ Pause" : "▶ Play"}
                </button>
                <button type="button" onClick={() => setSpeed((value) => value === 1 ? 4 : 1)} aria-pressed={speed === 4} className={pill}>{speed}×</button>
                {elapsed > 0 && <span className={`tabular-nums ${muted}`}>at {formatDuration(elapsed)}</span>}
            </div>
            <span className={`tabular-nums ${muted}`}>Stage {formatTokens(run.stageTokens)} · Background {formatTokens(run.backgroundTokens)}</span>
        </div>
        {markdown && <details className="rounded-xl subtle-fill px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium">Read result</summary>
            <pre className="mt-2 whitespace-pre-wrap wrap-anywhere font-mono text-xs">{markdown}</pre>
        </details>}
        {replay?.truncated && <p className={`text-xs ${muted}`}>Showing the first 4,000 recorded events.</p>}
    </article>;
}

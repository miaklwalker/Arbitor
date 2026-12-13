import { useRef, useState } from "react";
import type { Action, ViewState } from "#shared/contract.ts";
import {
    DEFAULT_EFFORT_CONFIG, EFFORT_LABELS, EFFORT_LEVELS, EFFORT_PCT,
    type EffortConfig, type EffortLevel, type EffortPresetId, type EffortStageId,
} from "#shared/effort.ts";
import {
    applyPresetToStages, buildEffortStages, computeEffortSummary, cycleStageInConfig,
    setAllLanesInConfig, setSingleLaneInConfig,
} from "./canvas-effort-state.ts";

const PRESETS: { id: EffortPresetId; label: string }[] = [
    { id: "draft", label: "Draft Sprint" },
    { id: "balanced", label: "Balanced" },
    { id: "hardened", label: "Hardened Verify" },
];

function EffortSegments({ label, effort, floor, onChange }: {
    label: string;
    effort: EffortLevel | null;
    floor: EffortLevel;
    onChange: (level: EffortLevel) => void;
}) {
    return (
        <div className="effort-segments" role="group" aria-label={label}>
            {EFFORT_LEVELS.map((level, index) => (
                <button key={level} type="button" aria-pressed={effort === level}
                    disabled={index < EFFORT_LEVELS.indexOf(floor)} onClick={() => onChange(level)}>
                    {EFFORT_LABELS[level]}
                </button>
            ))}
        </div>
    );
}

export function CanvasEffortView({ view, act, close }: {
    view: ViewState;
    act: (action: Action) => void | Promise<unknown>;
    close: () => void;
}) {
    const [config, setConfig] = useState(() => view.effortConfig ?? DEFAULT_EFFORT_CONFIG);
    const [selectedStage, setSelectedStage] = useState<EffortStageId>("build");
    const [status, setStatus] = useState<"saved" | "saving" | "error">("saved");
    const [applying, setApplying] = useState(false);
    const saveAttempt = useRef(0);
    const stages = buildEffortStages(view, config);
    const selected = stages.find(({ id }) => id === selectedStage)!;
    const summary = computeEffortSummary(stages);
    const bulkLabel = `SET ALL LANES IN ${selected.title.toUpperCase()}`;

    const save = async (next: EffortConfig) => {
        const attempt = ++saveAttempt.current;
        setConfig(next);
        setStatus("saving");
        try {
            await act({ type: "setEffortConfig", config: next });
            if (attempt === saveAttempt.current) setStatus("saved");
            return true;
        } catch {
            if (attempt === saveAttempt.current) setStatus("error");
            return false;
        }
    };
    const apply = async () => {
        setApplying(true);
        if (await save(config)) close();
        else setApplying(false);
    };

    return (
        <section className="effort-workspace dot-field" aria-label="Canvas Effort">
            <div className="effort-workspace-panes" inert={applying}>
                <main className="effort-canvas">
                    <div className="effort-toolbar">
                        <div>
                            <h1>Stage Topology &amp; Per-Node Effort</h1>
                            <p>Click a stage signal pill to cycle effort, or select a column to tune individual lanes.</p>
                        </div>
                        <div className="effort-presets" role="group" aria-label="Effort presets">
                            {PRESETS.map(({ id, label }) => (
                                <button key={id} type="button" className="quiet-box" aria-pressed={config.preset === id}
                                    onClick={() => void save(applyPresetToStages(config, id, view))}>{label}</button>
                            ))}
                        </div>
                    </div>
                    <section className="effort-board" aria-label="Pipeline stages">
                        {stages.map((stage) => {
                            const isSelected = stage.id === selectedStage;
                            const percentage = EFFORT_PCT[stage.aggregate];
                            const label = EFFORT_LABELS[stage.aggregate] + (stage.mixed ? " (mixed)" : "");
                            return (
                                <article key={stage.id} className="effort-stage" data-selected={isSelected}>
                                    <div className="effort-stage-heading">
                                        <button type="button" aria-pressed={isSelected}
                                            onClick={() => setSelectedStage(stage.id)}>{stage.title}</button>
                                        <span>{stage.kind}</span>
                                    </div>
                                    <button type="button" className="effort-signal quiet-box" data-effort={stage.aggregate}
                                        aria-label={`${stage.title} effort: ${label}. Cycle effort`}
                                        title="Click to cycle stage effort" onClick={() => {
                                            setSelectedStage(stage.id);
                                            void save(cycleStageInConfig(config, stage.id, view));
                                        }}>
                                        <span>{label}</span>
                                        <span className="effort-meter" aria-hidden="true">
                                            {EFFORT_LEVELS.map((level, index) => <i key={level} data-lit={index < percentage / 25} />)}
                                        </span>
                                    </button>
                                    <div className="effort-progress" role="progressbar" aria-label={`${stage.title} effort`}
                                        aria-valuenow={percentage}>
                                        <span style={{ width: `${percentage}%` }} />
                                    </div>
                                    <div className="effort-column-lanes">
                                        {stage.lanes.map((lane) => (
                                            <button key={lane.key} type="button" className="effort-node quiet-box"
                                                onClick={() => setSelectedStage(stage.id)}>
                                                <span><strong>{lane.model}</strong><small>{lane.provider}</small></span>
                                                <span className="effort-badge" data-effort={lane.effort}>{EFFORT_LABELS[lane.effort]}</span>
                                            </button>
                                        ))}
                                    </div>
                                </article>
                            );
                        })}
                    </section>
                </main>
                <aside className="effort-inspector" aria-label="Stage effort inspector">
                    <header>
                        <div className="effort-eyebrow">Selected Stage</div>
                        <h2>{selected.title} <span>· {selected.kind}</span></h2>
                        <p>{selected.description}</p>
                    </header>
                    {selected.floor !== "low" && (
                        <p className="effort-floor">Safety floor: <strong>{EFFORT_LABELS[selected.floor]}</strong> minimum enforced for verification.</p>
                    )}
                    <section className="effort-inspector-group">
                        <h3 className="effort-eyebrow">{bulkLabel}</h3>
                        <EffortSegments label={bulkLabel} effort={selected.mixed ? null : selected.aggregate} floor={selected.floor}
                            onChange={(level) => void save(setAllLanesInConfig(config, selected.id, level, view))} />
                    </section>
                    <section className="effort-inspector-group">
                        <h3 className="effort-eyebrow">MODEL LANES · WIN RATE &amp; EFFORT</h3>
                        {selected.lanes.map((lane) => (
                            <div className="effort-inspector-lane" key={lane.key}>
                                <div className="effort-lane-heading">
                                    <span><strong>{lane.model}</strong><small>{lane.provider}</small></span>
                                    <div className="effort-win">
                                        <div className="effort-progress" role="progressbar" aria-label={`${lane.model} win rate`}
                                            aria-valuenow={lane.winRate}>
                                            <span style={{ width: `${lane.winRate}%` }} />
                                        </div>
                                        <span>{lane.winRate}%</span>
                                    </div>
                                </div>
                                <EffortSegments label={`${lane.model} ${lane.provider} effort`} effort={lane.effort} floor={selected.floor}
                                    onChange={(level) => void save(setSingleLaneInConfig(config, selected.id, lane.key, level))} />
                            </div>
                        ))}
                    </section>
                </aside>
            </div>
            <footer className="effort-footer">
                <p className="effort-summary">
                    <span>Estimated weight: {summary.multiplier.toFixed(2)}× baseline</span>
                    <span>{summary.highCount}/{summary.totalLanes} lanes at High/Max</span>
                    <span>Est. {summary.durationLabel}</span>
                </p>
                <div className="effort-footer-actions">
                    <span role="status" className="effort-save-status" data-status={status}>
                        {status === "saved" ? <><span aria-hidden="true">● </span>Saved to Default Feature Flow</>
                            : status === "saving" ? "Saving to Default Feature Flow…" : "Could not save effort settings"}
                    </span>
                    <button type="button" className="selected-fill" disabled={applying} onClick={() => void apply()}>
                        Apply to next run
                    </button>
                </div>
            </footer>
        </section>
    );
}

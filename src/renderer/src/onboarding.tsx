import { useEffect, useRef, useState } from "react";
import type { AccountStatus, Action, OnboardingView, StageKey } from "#shared/contract.ts";
import { DEFAULT_TRACKS, MODELS } from "#shared/models.ts";
import { ModelGroups, STAGE_DESCRIPTIONS } from "./stage-details.tsx";
import { onboardingKey } from "./onboarding-keys.ts";

/** The quiet onboarding card (PLAN §9): connect → scan → propose → calibrate → ready, in the v16 modal. */

type Act = (action: Action) => void;

const DOT_STEPS = ["connect", "scan", "propose", "calibrate"] as const;
const STAGES = [
    { key: "idea", name: "Idea" },
    { key: "design", name: "Design" },
    { key: "spec", name: "Behavior" },
    { key: "parallel", name: "Build & Test", locked: true },
    { key: "verify", name: "Verify", locked: true },
    { key: "review", name: "Review" },
] as const;
const LOCKED_LINE = "Locked stage. Models can change; the stage stays.";
const muted = "text-[var(--muted-foreground)]";

function availableOf(accounts: AccountStatus[]): string[] {
    return accounts.filter((account) => account.state === "connected").flatMap((account) => account.models);
}

function Dots({ step }: { step: OnboardingView["step"] }) {
    const at = step === "ready" ? DOT_STEPS.length : DOT_STEPS.indexOf(step);
    return (
        <div className="flex items-center gap-1.5" role="img" aria-label={`step ${Math.min(at + 1, 4)} of 4`}>
            {DOT_STEPS.map((s, i) => (
                <span key={s} data-lit={i <= at && (step === "ready" || i <= at) ? "true" : "false"} className={`w-1.5 h-1.5 rounded-full ${i <= at ? "bg-[var(--foreground)]" : "bg-[var(--foreground)] opacity-20"}`} />
            ))}
        </div>
    );
}

function Header({ title, subtitle, step }: { title: string; subtitle: string; step: OnboardingView["step"] }) {
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between">
                <h2 className="text-base font-medium">{title}</h2>
                <Dots step={step} />
            </div>
            <p className={`text-xs ${muted}`}>{subtitle}</p>
        </div>
    );
}

function Primary({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
    return (
        <button type="button" data-primary="true" disabled={disabled} onClick={onClick} className="px-5 py-2 rounded-full selected-fill text-xs font-mono font-medium disabled:opacity-35 disabled:cursor-not-allowed">
            {label}
        </button>
    );
}

function Quiet({ label, onClick }: { label: string; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick} className={`text-xs font-mono ${muted} hover:text-[var(--foreground)] transition`}>
            {label}
        </button>
    );
}

export function calibrationSummary(modal: OnboardingView): string {
    const n = Object.keys(modal.calibration.picks).length;
    if (n >= modal.calibration.total) return "done";
    if (n === 0 && modal.calibration.skipped) return "skipped";
    return `${n} of ${modal.calibration.total}`;
}

export function OnboardingCard({ modal, act }: { modal: OnboardingView; act: Act }) {
    const { step } = modal;
    const [selected, setSelected] = useState<StageKey>("design");
    const root = useRef<HTMLDivElement>(null);

    const detecting = modal.accounts.some((a) => a.state === "detecting");
    const connected = modal.accounts.filter((a) => a.state === "connected");
    const noneFound = !detecting && connected.length === 0;
    const latest = useRef({ modal, act });
    latest.current = { modal, act };
    // §6: Escape does nothing; Enter is the primary button; A/1 and B/2 pick.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (root.current?.closest("[inert]")) return;
            const { modal: m, act: a } = latest.current;
            const result = onboardingKey(m, e.key, { onButton: Boolean((e.target as HTMLElement | null)?.closest?.("button")), modifier: e.metaKey || e.ctrlKey || e.altKey });
            if (result === null) return;
            e.preventDefault();
            if (result !== "swallow") a(result);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    return (
        <div ref={root} className="space-y-5">
            {step === "connect" ? <Connect modal={modal} act={act} detecting={detecting} noneFound={noneFound} /> : null}
            {step === "scan" ? <Scan modal={modal} act={act} /> : null}
            {step === "propose" ? <Propose modal={modal} act={act} selected={selected} setSelected={setSelected} /> : null}
            {step === "calibrate" ? <Calibrate modal={modal} act={act} /> : null}
            {step === "ready" ? <Ready modal={modal} act={act} /> : null}
        </div>
    );
}

function Connect({ modal, act, detecting, noneFound }: { modal: OnboardingView; act: Act; detecting: boolean; noneFound: boolean }) {
    const count = availableOf(modal.accounts).length;
    return (
        <>
            <Header title="Connecting your accounts" subtitle="Found from the CLIs signed in on this Mac." step="connect" />
            <div className="space-y-2 text-xs font-mono">
                {modal.accounts.map((a) => (
                    <div key={a.provider} className="flex items-center justify-between rounded-xl px-4 py-3 quiet-box">
                        <span>{a.label}</span>
                        {a.state === "detecting" ? <span className={`${muted} animate-pulse`}>detecting…</span> : null}
                        {a.state === "connected" ? <span>● {a.models.join(" · ")}</span> : null}
                        {a.state === "missing" ? (
                            <span className={muted} title={a.reason}>
                                not found
                            </span>
                        ) : null}
                    </div>
                ))}
            </div>
            <div className="flex items-center justify-between text-xs font-mono pt-1">
                <span className={muted}>{detecting ? "looking…" : noneFound ? "No accounts found" : `${count} models available`}</span>
                {noneFound ? (
                    <button type="button" data-primary="true" onClick={() => act({ type: "onboarding.retryDetect" })} className="px-5 py-2 rounded-full selected-fill font-medium">
                        Retry
                    </button>
                ) : (
                    <Primary label="Continue" disabled={detecting || count === 0} onClick={() => act({ type: "onboarding.continue" })} />
                )}
            </div>
        </>
    );
}

function Scan({ modal, act }: { modal: OnboardingView; act: Act }) {
    const { scan } = modal;
    const path = scan.kind === "idle" ? null : scan.path;
    return (
        <>
            <Header title="Point it at a repo" subtitle="Optional. Arbitor reads the stack and house style." step="scan" />
            <div className="flex items-center justify-between gap-3 rounded-xl px-4 py-3 quiet-box text-xs font-mono">
                <span className={`truncate ${path ? "" : muted}`} title={path ?? undefined}>
                    {path ?? "No repo chosen"}
                </span>
                <button
                    type="button"
                    onClick={() => act(scan.kind === "done" ? { type: "onboarding.scan" } : { type: "onboarding.chooseRepo" })}
                    className={`shrink-0 ${muted} hover:text-[var(--foreground)] transition`}
                >
                    {scan.kind === "done" ? "rescan" : "Choose…"}
                </button>
            </div>
            {scan.kind === "scanning" ? <p className={`text-xs font-mono ${muted} animate-pulse`}>reading package.json, tsconfig, styles…</p> : null}
            {scan.kind === "done" ? (
                scan.chips.length ? (
                    <div className="flex flex-wrap gap-1.5 text-xs font-mono">
                        {scan.chips.map((c) => (
                            <span key={c} className="px-2.5 py-1 rounded-full quiet-box">
                                {c}
                            </span>
                        ))}
                    </div>
                ) : (
                    <p className={`text-xs ${muted}`}>Nothing recognised. Arbitor will learn the style as it goes.</p>
                )
            ) : null}
            {scan.kind === "error" ? <p className="text-xs">{scan.message}</p> : null}
            <div className="flex items-center justify-between pt-1">
                <Quiet label="Skip" onClick={() => act({ type: "onboarding.skipScan" })} />
                <Primary label="Continue" disabled={scan.kind === "scanning"} onClick={() => act({ type: "onboarding.continue" })} />
            </div>
        </>
    );
}

function Propose({ modal, act, selected, setSelected }: { modal: OnboardingView; act: Act; selected: StageKey; setSelected: (stage: StageKey) => void }) {
    const available = availableOf(modal.accounts);
    const modelChoices = [
        ...MODELS.filter((model) => model.provider !== "openai"),
        ...modal.accounts.filter((account) => account.provider === "openai")
            .flatMap(({ provider, models }) => models.map((key) => ({ key, provider }))),
    ];
    return (
        <>
            <Header title="Your starting workflow" subtitle="Choose a stage to see what it does and select its models." step="propose" />
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono">
                {STAGES.map((s, i) => (
                    <span key={s.key} className="flex items-center gap-1.5">
                        {i > 0 ? <span className={muted}>→</span> : null}
                        <button type="button" onClick={() => setSelected(s.key)} className={`px-3 py-1 rounded-full quiet-box ${selected === s.key ? "selected-fill font-medium" : ""}`}>
                            {s.name}
                            {"locked" in s ? <span aria-label="locked"> 🔒︎</span> : null}
                        </button>
                    </span>
                ))}
            </div>
            <div className="rounded-xl px-4 py-3 quiet-box text-xs font-mono space-y-2.5 min-h-[72px]">
                <p className={muted}>{STAGE_DESCRIPTIONS[selected]}</p>
                {selected === "parallel" ? (
                    <>
                        <p>
                            build {DEFAULT_TRACKS.build} · test {DEFAULT_TRACKS.test} · split {DEFAULT_TRACKS.split}
                        </p>
                        <p className={muted}>{LOCKED_LINE}</p>
                    </>
                ) : null}
                {selected === "design" || selected === "spec" || selected === "verify" ? (
                    <>
                        <ModelGroups models={modelChoices}>
                            {(keys) => (
                                <div className="flex flex-wrap gap-1.5">
                                    {keys.map((key) => {
                                        const inPool = modal.stageConfigs[selected].includes(key);
                                        const off = !available.includes(key);
                                        return (
                                            <button
                                                key={key}
                                                type="button"
                                                aria-pressed={inPool}
                                                disabled={off}
                                                title={off ? "account not connected" : undefined}
                                                onClick={() => act({ type: "onboarding.toggleModel", stage: selected, model: key })}
                                                className={`px-3 py-1 rounded-full quiet-box ${inPool ? "selected-fill font-medium sel" : ""} ${off ? "opacity-35 cursor-not-allowed" : ""}`}
                                            >
                                                {key}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </ModelGroups>
                        {selected === "verify" ? <p className={muted}>{LOCKED_LINE}</p> : null}
                    </>
                ) : null}
            </div>
            <div className="flex items-center justify-between text-xs font-mono pt-1">
                <span className={muted}>{modal.verifyBlocked ? "Verify needs an Opus-class model. Connect Claude Code." : "workflow v1"}</span>
                <Primary label="Looks right" disabled={modal.verifyBlocked} onClick={() => act({ type: "onboarding.continue" })} />
            </div>
            {modal.verifyBlocked ? (
                <div className="flex">
                    <Quiet label="Restart" onClick={() => act({ type: "onboarding.restart" })} />
                </div>
            ) : null}
        </>
    );
}

function Calibrate({ modal, act }: { modal: OnboardingView; act: Act }) {
    const { question, index, total } = modal.calibration;
    if (!question) return null;
    const pick = (choice: "a" | "b") => act({ type: "onboarding.pick", questionId: question.id, choice });
    return (
        <>
            <Header title={question.prompt} subtitle={`Quick pick ${index + 1} of ${total}. Go with your gut.`} step="calibrate" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {(["a", "b"] as const).map((c) => (
                    <button key={c} type="button" onClick={() => pick(c)} className="rounded-xl p-4 quiet-box text-left space-y-2 hover:bg-[var(--foreground)] hover:text-[var(--background)] transition">
                        <div className="font-mono text-sm">{c.toUpperCase()}</div>
                        <div>{question[c]}</div>
                    </button>
                ))}
            </div>
            <div className="flex items-center justify-between text-xs font-mono pt-1">
                <Quiet label="Skip the rest" onClick={() => act({ type: "onboarding.skipCalibration" })} />
                <span className={muted}>seeds routing priors</span>
            </div>
        </>
    );
}

function Ready({ modal, act }: { modal: OnboardingView; act: Act }) {
    const connected = modal.accounts.filter((a) => a.state === "connected").length;
    const rows: Array<[string, string]> = [
        ["accounts", `${connected} · ${availableOf(modal.accounts).length} models`],
        ["project", modal.scan.kind === "done" ? modal.scan.name : "none"],
        ["workflow", "v1 · 6 stages"],
        ["calibration", calibrationSummary(modal)],
    ];
    return (
        <>
            <Header title="Ready" subtitle="From here Arbitor learns from what you pick. At most one suggestion per run." step="ready" />
            <div className="rounded-xl px-4 py-3 quiet-box text-xs font-mono space-y-1.5">
                {rows.map(([label, value]) => (
                    <div key={label} className="flex justify-between">
                        <span className={muted}>{label}</span>
                        <span>{value}</span>
                    </div>
                ))}
            </div>
            {modal.error ? <p className="text-xs">{modal.error}</p> : null}
            <div className="flex items-center justify-between pt-1">
                <Quiet label="Restart" onClick={() => act({ type: "onboarding.restart" })} />
                <Primary label="Describe a feature" onClick={() => act({ type: "onboarding.finish" })} />
            </div>
        </>
    );
}

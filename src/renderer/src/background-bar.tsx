import { AUTO_META_MODEL, type Action, META_ROLE_LABELS, META_ROLES, type MetaModelConfigs, type MetaRoleKey, type ViewState } from "#shared/contract.ts";
import { PROVIDER_LABELS, type Provider } from "#shared/models.ts";
import type { BackgroundJob } from "./background-runs.ts";

/** Model options grouped by provider; a provider switched off this session is marked. */
function ModelOptions({ models, disabled }: { models: ViewState["models"]; disabled: readonly Provider[] }) {
    return (
        <>
            {Object.entries(PROVIDER_LABELS).map(([provider, label]) => {
                const keys = models.filter((m) => m.provider === provider).map((m) => m.key);
                if (!keys.length) return null;
                const off = disabled.includes(provider as Provider);
                return (
                    <optgroup key={provider} label={off ? `${label} (off this session)` : label}>
                        {keys.map((key) => <option key={key} value={key}>{key}</option>)}
                    </optgroup>
                );
            })}
        </>
    );
}

/** Pick the model for each background job, or one model for all of them. */
export function BackgroundModels({ view, act, close }: { view: ViewState; act: (a: Action) => void; close: () => void }) {
    const { metaModels, models, disabledProviders } = view;
    const set = (configs: Partial<MetaModelConfigs>) => act({ type: "setMetaModels", configs });
    const shared = META_ROLES.every((role) => metaModels[role] === metaModels.workType) ? metaModels.workType : "";
    return (
        <section
            aria-label="Background models"
            className="fixed bottom-16 left-1/2 -translate-x-1/2 z-30 w-[min(26rem,calc(100vw-2rem))] modal-card rounded-2xl px-4 py-3 text-xs font-mono space-y-3"
        >
            <div className="flex items-center justify-between">
                <span className="font-medium">Background models</span>
                <button type="button" onClick={close} className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">close</button>
            </div>
            <p className="text-[var(--muted-foreground)]">Jobs that run beside the stages. If a model's provider is off or rate-limited, the job falls back to Opus, then other models.</p>
            <label className="flex items-center justify-between gap-3">
                <span>Apply to all</span>
                <select
                    value={shared}
                    onChange={(e) => {
                        const key = e.currentTarget.value;
                        if (key) set(Object.fromEntries(META_ROLES.map((role) => [role, key])) as Partial<MetaModelConfigs>);
                    }}
                    className="rounded-md quiet-box px-2 py-1"
                >
                    <option value="">mixed</option>
                    <ModelOptions models={models} disabled={disabledProviders} />
                </select>
            </label>
            <div className="space-y-1.5 border-t border-[var(--border)] pt-3">
                {META_ROLES.map((role: MetaRoleKey) => (
                    <label key={role} className="flex items-center justify-between gap-3">
                        <span>{META_ROLE_LABELS[role]}</span>
                        <select value={metaModels[role]} onChange={(e) => set({ [role]: e.currentTarget.value })} className="rounded-md quiet-box px-2 py-1">
                            {role === "tasteReview" ? <option value={AUTO_META_MODEL}>auto (top Behavior model)</option> : null}
                            <ModelOptions models={models} disabled={disabledProviders} />
                        </select>
                    </label>
                ))}
            </div>
        </section>
    );
}

/**
 * Bottom-center pill: background jobs running now, each with its model and
 * elapsed time (click to inspect), and the way into Background models.
 */
export function BackgroundBar({ jobs, open, openModels }: {
    jobs: readonly BackgroundJob[];
    open: (job: BackgroundJob) => void;
    openModels: () => void;
}) {
    return (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 flex max-w-[calc(100vw-2rem)] items-center gap-1 rounded-full modal-card px-2 py-1 text-[11px] font-mono backdrop-blur">
            {jobs.map((job) => (
                <button
                    key={job.runId}
                    type="button"
                    onClick={() => open(job)}
                    className="flex items-center gap-1.5 rounded-full px-2.5 py-0.5 hover:bg-[var(--border)]/50"
                    title="Open this run"
                >
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--foreground)] animate-pulse" aria-hidden="true" />
                    <span>{job.name}</span>
                    <span className="text-[var(--muted-foreground)]">{job.model} · {job.elapsed}</span>
                </button>
            ))}
            <button
                type="button"
                onClick={openModels}
                className="rounded-full px-2.5 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                aria-label="Background models"
            >
                {jobs.length ? "models" : "Background models"}
            </button>
        </div>
    );
}

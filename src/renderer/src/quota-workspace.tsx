import { useEffect, useState } from 'react';
import { PROVIDER_LABELS, type Provider } from '#shared/models.ts';
import type { ProviderQuota, QuotaWindow } from '#shared/quota.ts';

type Sample = { time: number; short: QuotaWindow | null; weekly: QuotaWindow | null };
type Preferences = { provider: Provider; short: boolean; weekly: boolean; sublimits: boolean; span: 'window' | '24h' | '7d' };
const defaults: Preferences = { provider: 'openai', short: true, weekly: true, sublimits: true, span: 'window' };
function load<T>(key: string, fallback: T): T { try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } }
const color = (n: number) => n >= 85 ? '#ef7777' : n >= 70 ? '#e9b45f' : '#61d6a3';
function duration(ms: number): string { const m = Math.max(0, Math.ceil(ms / 60000)); return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h` : `${Math.floor(m / 60)}h ${m % 60}m`; }

function WindowCard({ title, value, history, span, now }: { title: string; value: QuotaWindow | null; history: Sample[]; span: Preferences['span']; now: number }) {
    if (!value) return <section className="rounded-xl border border-[var(--border)] p-5"><h3>{title}</h3><p className="mt-6 text-sm text-[var(--muted-foreground)]">No {title.toLowerCase()} data reported.</p></section>;
    const expired = value.resetsAt !== null && value.resetsAt <= now;
    const start = value.resetsAt && value.durationMinutes ? value.resetsAt - value.durationMinutes * 60000 : null;
    const elapsed = start && value.resetsAt ? Math.max(0, Math.min(1, (now - start) / (value.resetsAt - start))) : null;
    const projected = elapsed !== null && elapsed >= .05 && !expired ? value.used / elapsed : null;
    const begin = span === 'window' ? start : now - (span === '24h' ? 86400000 : 604800000);
    const points = history.filter(s => begin !== null && s.time >= begin && s.time <= now).map(s => ({ time: s.time, value: title === 'Weekly' ? s.weekly : s.short })).filter((s): s is { time: number; value: QuotaWindow } => s.value !== null);
    const end = span === 'window' ? (value.resetsAt ?? now) : now;
    const width = begin !== null && end > begin ? end - begin : 1;
    const path = points.map((p, i) => `${i ? 'L' : 'M'}${Math.max(0, Math.min(100, (p.time - (begin ?? now)) / width * 100))},${100 - p.value.used}`).join(' ');
    const nowX = begin === null ? 0 : Math.max(0, Math.min(100, (now - begin) / width * 100));
    return <section className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-5 min-w-0">
        <div className="flex justify-between gap-3 text-sm"><h3 className="font-semibold">{title}</h3><span className="text-[var(--muted-foreground)]">{value.resetsAt ? expired ? 'Awaiting fresh data' : `resets in ${duration(value.resetsAt - now)}` : 'Reset unknown'}</span></div>
        {expired ? <p className="mt-6 text-sm">Awaiting fresh data after reset.</p> : <><div className="mt-5 text-3xl font-semibold" style={{ color: color(value.used) }}>{Math.round(value.used)}%</div><p className="text-xs text-[var(--muted-foreground)]">used · {Math.round(100 - value.used)}% left</p><div className="relative mt-4 h-2 rounded bg-white/10"><div className="h-full rounded" style={{ width: `${value.used}%`, background: color(value.used) }}/>{elapsed !== null && <i className="absolute top-[-3px] h-4 border-l border-white" style={{ left: `${elapsed * 100}%` }} />}</div></>}
        <svg className="mt-5 h-32 w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label={`${title} recorded usage chart`}><line x1="0" x2="100" y1="0" y2="0" stroke="#777" strokeDasharray="2 2"/><line x1={nowX} x2={nowX} y1="0" y2="100" stroke="#777" strokeDasharray="2 2"/>{path && <path d={path} fill="none" stroke={color(value.used)} strokeWidth="2" vectorEffect="non-scaling-stroke"/>}{span === 'window' && projected !== null && <line x1={nowX} y1={100-value.used} x2="100" y2={Math.max(0, 100-projected)} stroke={color(value.used)} strokeWidth="2" strokeDasharray="4 3" vectorEffect="non-scaling-stroke"/>}</svg>
        <div className="flex justify-between text-xs text-[var(--muted-foreground)]"><span>{span === 'window' ? 'Window start' : span + ' ago'}</span><span>Now</span><span>{span === 'window' ? 'Reset' : ''}</span></div>
        <p className="mt-4 text-xs text-[var(--muted-foreground)]">{expired ? 'The previous window has ended.' : value.used >= 100 ? 'Limit reached.' : projected === null ? 'Too early or insufficient timing data to project.' : projected < 85 ? `Projected ${Math.round(projected)}% used · ${Math.round(100-projected)}% spare at reset.` : projected <= 100 ? `Projected ${Math.round(projected)}% · tight until reset.` : `Limit may be reached about ${duration((value.resetsAt! - now) * (1 - (100-value.used)/(projected-value.used)))} before reset.`}</p>
    </section>;
}

export function QuotaWorkspace({ providers, close, open }: { providers: Provider[]; close: () => void; open: boolean }) {
    const [prefs, setPrefs] = useState<Preferences>(() => ({ ...defaults, ...load('arbiter.quota.preferences', defaults) }));
    const [data, setData] = useState<Partial<Record<Provider, ProviderQuota>>>({});
    const [histories, setHistories] = useState<Partial<Record<Provider, Sample[]>>>(() => load('arbiter.quota.histories', {}));
    const [loading, setLoading] = useState(false);
    const [now, setNow] = useState(Date.now());
    const [refresh, setRefresh] = useState(0);
    useEffect(() => { localStorage.setItem('arbiter.quota.preferences', JSON.stringify(prefs)); }, [prefs]);
    useEffect(() => { const id = setInterval(() => { setNow(Date.now()); setRefresh(v => v + 1); }, 300000); return () => clearInterval(id); }, []);
    useEffect(() => { if (!open) return; const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }; window.addEventListener('keydown', onKey, true); return () => window.removeEventListener('keydown', onKey, true); }, [close, open]);
    const active = providers.includes(prefs.provider) ? prefs.provider : providers[0];
    useEffect(() => {
        if (!open || (active !== 'openai' && active !== 'claude-code')) return;
        let live = true; setLoading(true);
        window.arbiter.readQuota(active).then(result => {
            if (!live) return;
            setData(previous => ({ ...previous, [active]: result.error && previous[active]?.updatedAt ? { ...previous[active]!, error: result.error } : result }));
            if (!result.error && result.updatedAt) setHistories(previous => {
                const next = { ...previous, [active]: [...(previous[active] ?? []), { time: result.updatedAt!, short: result.short, weekly: result.weekly }].filter(s => s.time >= Date.now() - 7 * 86400000) };
                localStorage.setItem('arbiter.quota.histories', JSON.stringify(next)); return next;
            });
        }).catch(() => { if (live) setData(previous => ({ ...previous, [active]: previous[active] ? { ...previous[active]!, error: 'Refresh failed.' } : { provider: active, short: null, weekly: null, plan: null, updatedAt: null, error: 'Refresh failed.' } })); }).finally(() => { if (live) setLoading(false); });
        return () => { live = false; };
    }, [refresh, active, open]);
    const set = (change: Partial<Preferences>) => setPrefs(v => ({ ...v, ...change }));
    const current = active ? data[active] : null;
    const history = active ? histories[active] ?? [] : [];
    return <main hidden={!open} className="absolute inset-0 z-[30] flex overflow-hidden bg-[var(--background)] text-[var(--foreground)]" style={{ display: open ? undefined : "none" }} aria-label="Usage and quota workspace">
        <aside className="w-56 shrink-0 overflow-y-auto border-r border-[var(--border)] p-4 text-xs max-sm:w-36"><h2 className="uppercase tracking-widest text-[var(--muted-foreground)]">Providers</h2>{providers.map(provider => <button key={provider} onClick={() => set({ provider })} aria-pressed={active === provider} className={`mt-2 flex w-full justify-between rounded-lg p-2 text-left ${active === provider ? 'bg-white/10' : ''}`}><span>{PROVIDER_LABELS[provider]}</span><span>{data[provider] && [data[provider]?.short, data[provider]?.weekly].some(v => v && (!v.resetsAt || v.resetsAt > now)) ? `${Math.round(Math.max(...[data[provider]?.short, data[provider]?.weekly].filter((v): v is QuotaWindow => !!v && (!v.resetsAt || v.resetsAt > now)).map(v => v.used)))}%` : '—'}</span></button>)}
            <h2 className="mt-7 uppercase tracking-widest text-[var(--muted-foreground)]">Windows</h2>{([['short', '5-hour / daily'], ['weekly', 'Weekly'], ['sublimits', 'Model sub-limits']] as const).map(([key, label]) => <label key={key} className="mt-3 flex gap-2"><input type="checkbox" checked={prefs[key]} onChange={e => set({ [key]: e.target.checked })}/>{label}</label>)}
            <h2 className="mt-7 uppercase tracking-widest text-[var(--muted-foreground)]">Chart span</h2><div className="mt-2 flex flex-wrap gap-1">{(['window', '24h', '7d'] as const).map(span => <button key={span} aria-pressed={prefs.span === span} onClick={() => set({ span })} className={`rounded px-2 py-1 ${prefs.span === span ? 'bg-white/20' : 'bg-white/5'}`}>{span === 'window' ? 'Window' : span}</button>)}</div></aside>
        <div className="flex-1 overflow-y-auto p-6"><div className="mb-6 flex flex-wrap justify-between gap-3"><div><h1 className="text-xl font-semibold">{active ? PROVIDER_LABELS[active] : 'Usage & quota'}</h1>{current?.plan && <p className="text-sm text-[var(--muted-foreground)]">{current.plan}</p>}</div><div className="text-right text-xs text-[var(--muted-foreground)]">{loading ? 'Refreshing…' : current?.updatedAt ? `Updated ${duration(now-current.updatedAt)} ago${current.error ? ' · stale' : ''}` : 'No reading'} <button className="ml-2 underline" onClick={() => setRefresh(v => v + 1)}>Retry</button><button className="ml-4 underline" onClick={close}>Close</button></div></div>
        {!active ? <p>No providers configured. Add a provider in Models.</p> : active === 'antigravity' ? <p className="text-sm text-[var(--muted-foreground)]">Quota data is not reported by this provider through the current integration.</p> : !current && loading ? <p role="status">Loading quota…</p> : current?.error && !current.updatedAt ? <p className="text-sm">Quota unavailable: {current.error}</p> : <>{current?.error && <p className="mb-4 text-amber-300">Refresh failed. Showing the last reading. {current.error}</p>}<div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">{prefs.short && <WindowCard title="Short window" value={current?.short ?? null} history={history} span={prefs.span} now={now}/>} {prefs.weekly && <WindowCard title="Weekly" value={current?.weekly ?? null} history={history} span={prefs.span} now={now}/>}</div>{prefs.sublimits && current?.sublimits?.length ? <section className="mt-5 rounded-xl border border-[var(--border)] p-5"><h2 className="mb-3 font-semibold">Model sub-limits</h2>{current.sublimits.map(({ name, window }) => <div key={name} className="mt-3"><div className="flex justify-between text-sm"><span className="capitalize">{name}</span><span>{window.resetsAt && window.resetsAt <= now ? 'Awaiting fresh data' : `${Math.round(window.used)}% used`}{window.resetsAt && window.resetsAt > now ? ` · resets in ${duration(window.resetsAt-now)}` : ''}</span></div><div className="mt-2 h-2 rounded bg-white/10"><div className="h-full rounded" style={{ width: `${window.used}%`, background: color(window.used) }}/></div></div>)}</section> : null}</>}
        </div></main>;
}

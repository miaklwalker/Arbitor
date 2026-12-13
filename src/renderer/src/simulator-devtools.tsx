import { aiDevtoolsPlugin } from "@tanstack/react-ai-devtools";
import { TanStackDevtools, type TanStackDevtoolsReactPlugin } from "@tanstack/react-devtools";
import { useCallback, useMemo, useReducer, useState } from "react";
import { App } from "./App.tsx";
import { cards, positions, createSession, type Scenario } from "./simulator.ts";

type Launch = (scenario: Scenario | null) => void;

const control = { padding: "6px 12px", border: "1px solid currentColor", borderRadius: 6, cursor: "pointer" };

function Controls({ launch }: { launch: Launch }) {
    const [after, setAfter] = useState("parallel");
    return <div onKeyDown={event => event.stopPropagation()} style={{ padding: 16, display: "grid", gap: 14, font: "14px system-ui", color: "inherit" }}>
        <strong>Arbiter Simulator · local only</strong>
        <div>
            <label>Suggest Accessibility{" "}
                <select style={control} value={after} onChange={e => setAfter(e.target.value)}>
                    {positions.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
                </select>
            </label>{" "}
            <button style={control} onClick={() => launch({ after })}>Suggest stage</button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {(Object.keys(cards) as (keyof typeof cards)[]).map(card =>
                <button style={control} key={card} onClick={() => launch({ card })}>{card}</button>)}
        </div>
        <div>Collapse Devtools and use Accept & save or Review changes on the main canvas. Live runs continue in the background.</div>
        <div><button style={control} onClick={() => launch(null)}>Exit to live UI</button></div>
    </div>;
}

export default function Devtools() {
    const [, refresh] = useReducer(n => n + 1, 0);
    const [session, setSession] = useState<ReturnType<typeof createSession> | null>(null);
    const launch: Launch = useCallback(scenario => setSession(scenario ? createSession(scenario, refresh) : null), []);
    const plugins = useMemo<TanStackDevtoolsReactPlugin[]>(() => [
        aiDevtoolsPlugin(),
        { id: "arbiter-simulator", name: "Arbiter Simulator", render: <Controls launch={launch} /> },
    ], [launch]);
    const scenario = session?.scenario;
    return <>
        <App session={session} />
        {session && scenario && <div className="fixed bottom-2 left-2 z-[100] flex items-center gap-3 rounded-xl border bg-[var(--background)] px-3 py-2 text-xs">
            <strong>Simulator</strong>
            <span role="status">{session.message}</span>
            <button onClick={() => launch("card" in scenario ? scenario : { after: scenario.after })}>Replay</button>
            {"after" in scenario && <button onClick={() => launch({ after: scenario.after, reset: true })}>Reset canvas</button>}
            <button onClick={() => launch(null)}>Exit to live UI</button>
        </div>}
        <TanStackDevtools plugins={plugins} eventBusConfig={{ connectToServerBus: true }} />
    </>;
}

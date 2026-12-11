import { contextBridge, ipcRenderer } from "electron";
import { type ArbiterBridge, IPC } from "#shared/contract.ts";

let subCounter = 0;

const bridge: ArbiterBridge = {
    getState: () => ipcRenderer.invoke(IPC.getState),
    readQuota: (provider) => ipcRenderer.invoke(IPC.readQuota, provider),
    act: (action) => ipcRenderer.invoke(IPC.act, action),
    onState(listener) {
        const handler = (_e: unknown, state: Parameters<typeof listener>[0]) => listener(state);
        ipcRenderer.on(IPC.state, handler);
        return () => ipcRenderer.removeListener(IPC.state, handler);
    },
    onFlow(listener) {
        const handler = (_e: unknown, event: Parameters<typeof listener>[0]) => listener(event);
        ipcRenderer.on(IPC.flow, handler);
        return () => ipcRenderer.removeListener(IPC.flow, handler);
    },
    listRuns: (nodeId, featureId) => ipcRenderer.invoke(IPC.listRuns, nodeId, featureId),
    flowPropose: (request) => ipcRenderer.invoke(IPC.flowPropose, request),
    flowApprove: (draft) => ipcRenderer.invoke(IPC.flowApprove, draft),
    flowEditSource: (flowId) => ipcRenderer.invoke(IPC.flowEditSource, flowId),
    flowConverse: (turn) => ipcRenderer.invoke(IPC.flowConverse, turn),
    flowSave: (draft, flowId) => ipcRenderer.invoke(IPC.flowSave, draft, flowId),
    historyOverview: (days) => ipcRenderer.invoke(IPC.historyOverview, days),
    featureSummary: (featureId) => ipcRenderer.invoke(IPC.featureSummary, featureId),
    runReplay: (featureId) => ipcRenderer.invoke(IPC.runReplay, featureId),
    lovedOverview: () => ipcRenderer.invoke(IPC.lovedOverview),
    joinRun(runId, onChunk, onEnd) {
        const sub = `s${++subCounter}`;
        const chunkHandler = (_e: unknown, msg: { sub: string; chunk: unknown }) => {
            if (msg.sub === sub) onChunk(msg.chunk);
        };
        const endHandler = (_e: unknown, msg: { sub: string }) => {
            if (msg.sub !== sub) return;
            cleanup();
            onEnd();
        };
        const cleanup = () => {
            ipcRenderer.removeListener(IPC.chunk, chunkHandler);
            ipcRenderer.removeListener(IPC.end, endHandler);
        };
        ipcRenderer.on(IPC.chunk, chunkHandler);
        ipcRenderer.on(IPC.end, endHandler);
        ipcRenderer.send(IPC.join, { sub, runId });
        return () => {
            cleanup();
            ipcRenderer.send(IPC.leave, { sub });
        };
    },
    hydrateThread: (threadId) => ipcRenderer.invoke(IPC.hydrate, threadId),
};

contextBridge.exposeInMainWorld("arbiter", bridge);

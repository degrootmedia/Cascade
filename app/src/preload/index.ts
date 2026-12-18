import { contextBridge, ipcRenderer, webUtils } from "electron";
import { ipcContract, type CascadeApi, type ChatEvent, type ApprovalRequestIpc, type ApprovalDecisionIpc, type VerificationRequestIpc, type ProductionEvent, type SessionTasks, type SessionGoal, type DetachedCanvasContext, type CanvasBusySnapshot } from "../shared/ipc.js";

/**
 * Build `window.cascade` mechanically from the shared channel contract
 * (shared/ipc.ts) instead of hand-listing every method. Adding a channel is
 * one line in ipcContract — this adapter and the main-process handlers follow
 * automatically. The `on*` subscriptions are wired by hand because they take
 * callbacks and unsubscribe functions, not request payloads.
 */
function buildApi(): CascadeApi {
  const api: Record<string, unknown> = {};
  for (const [channel, spec] of Object.entries(ipcContract)) {
    api[spec.method] =
      spec.kind === "invoke"
        ? (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)
        : (...args: unknown[]) => ipcRenderer.send(channel, ...args);
  }

  api.onAgentEvent = (cb: (e: ChatEvent) => void) => {
    const listener = (_e: unknown, ev: ChatEvent) => cb(ev);
    ipcRenderer.on("agent:event", listener);
    return () => ipcRenderer.removeListener("agent:event", listener);
  };
  api.onApprovalRequest = (cb: (req: ApprovalRequestIpc) => void) => {
    const listener = (_e: unknown, req: ApprovalRequestIpc) => cb(req);
    ipcRenderer.on("approval:request", listener);
    return () => ipcRenderer.removeListener("approval:request", listener);
  };
  api.onApprovalCancel = (cb: (id: number) => void) => {
    const listener = (_e: unknown, id: number) => cb(id);
    ipcRenderer.on("approval:cancel", listener);
    return () => ipcRenderer.removeListener("approval:cancel", listener);
  };
  api.onVerificationRequest = (cb: (req: VerificationRequestIpc) => void) => {
    const listener = (_e: unknown, req: VerificationRequestIpc) => cb(req);
    ipcRenderer.on("verification:request", listener);
    return () => ipcRenderer.removeListener("verification:request", listener);
  };
  api.onVerificationCancel = (cb: (id: number) => void) => {
    const listener = (_e: unknown, id: number) => cb(id);
    ipcRenderer.on("verification:cancel", listener);
    return () => ipcRenderer.removeListener("verification:cancel", listener);
  };
  api.onMentionAdded = (cb: (e: { sessionId: string; dataUrl: string; filename: string }) => void) => {
    const listener = (_e: unknown, e: { sessionId: string; dataUrl: string; filename: string }) => cb(e);
    ipcRenderer.on("mention:added", listener);
    return () => ipcRenderer.removeListener("mention:added", listener);
  };
  api.onTodosChanged = (cb: (e: { sessionId: string; tasks: SessionTasks }) => void) => {
    const listener = (_e: unknown, e: { sessionId: string; tasks: SessionTasks }) => cb(e);
    ipcRenderer.on("todos:changed", listener);
    return () => ipcRenderer.removeListener("todos:changed", listener);
  };
  api.onGoalChanged = (cb: (e: { sessionId: string; goal: SessionGoal }) => void) => {
    const listener = (_e: unknown, e: { sessionId: string; goal: SessionGoal }) => cb(e);
    ipcRenderer.on("goals:changed", listener);
    return () => ipcRenderer.removeListener("goals:changed", listener);
  };
  api.onWorkspaceChanged = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("workspace:changed", listener);
    return () => ipcRenderer.removeListener("workspace:changed", listener);
  };
  api.onUndoRequest = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("menu:undo", listener);
    return () => ipcRenderer.removeListener("menu:undo", listener);
  };
  api.onRedoRequest = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("menu:redo", listener);
    return () => ipcRenderer.removeListener("menu:redo", listener);
  };
  api.onOpenSettings = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("menu:openSettings", listener);
    return () => ipcRenderer.removeListener("menu:openSettings", listener);
  };
  api.onZoomChanged = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("zoom:changed", listener);
    return () => ipcRenderer.removeListener("zoom:changed", listener);
  };
  api.onSessionRenamed = (cb: (e: { id: string; title: string }) => void) => {
    const listener = (_e: unknown, ev: { id: string; title: string }) => cb(ev);
    ipcRenderer.on("session:renamed", listener);
    return () => ipcRenderer.removeListener("session:renamed", listener);
  };
  api.onAgentSwitched = (cb: (e: { sessionId: string; agentId: string | null; frame: import("../shared/ipc.js").DisplayItem }) => void) => {
    const listener = (_e: unknown, ev: { sessionId: string; agentId: string | null; frame: import("../shared/ipc.js").DisplayItem }) => cb(ev);
    ipcRenderer.on("agents:switched", listener);
    return () => ipcRenderer.removeListener("agents:switched", listener);
  };
  api.onProductionEvent = (cb: (e: ProductionEvent) => void) => {
    const listener = (_e: unknown, ev: ProductionEvent) => cb(ev);
    ipcRenderer.on("production:event", listener);
    return () => ipcRenderer.removeListener("production:event", listener);
  };
  api.onBoardExternalUpdate = (cb: (e: { productionId: string; jpegRel: string; originalRel: string }) => void) => {
    const listener = (_e: unknown, ev: { productionId: string; jpegRel: string; originalRel: string }) => cb(ev);
    ipcRenderer.on("board:externalUpdate", listener);
    return () => ipcRenderer.removeListener("board:externalUpdate", listener);
  };
  api.onReferencesExternalUpdate = (cb: (e: import("../shared/ipc.js").ReferencesExternalUpdate) => void) => {
    const listener = (_e: unknown, ev: import("../shared/ipc.js").ReferencesExternalUpdate) => cb(ev);
    ipcRenderer.on("references:externalUpdate", listener);
    return () => ipcRenderer.removeListener("references:externalUpdate", listener);
  };

  // Detached canvas window (Spec 03). The detached renderer receives its
  // context + the main window's frame selection; the main window hears when it
  // closes so any "open in window" state resets.
  api.onCanvasContext = (cb: (ctx: DetachedCanvasContext) => void) => {
    const listener = (_e: unknown, ctx: DetachedCanvasContext) => cb(ctx);
    ipcRenderer.on("canvas:context", listener);
    return () => ipcRenderer.removeListener("canvas:context", listener);
  };
  api.onCanvasSelectionChanged = (cb: (e: { frameId: string | null }) => void) => {
    const listener = (_e: unknown, e: { frameId: string | null }) => cb(e);
    ipcRenderer.on("canvas:selectionChanged", listener);
    return () => ipcRenderer.removeListener("canvas:selectionChanged", listener);
  };
  api.onCanvasBusy = (cb: (snapshot: CanvasBusySnapshot) => void) => {
    const listener = (_e: unknown, snapshot: CanvasBusySnapshot) => cb(snapshot);
    ipcRenderer.on("canvas:busyChanged", listener);
    return () => ipcRenderer.removeListener("canvas:busyChanged", listener);
  };
  api.onHistoryChanged = (cb: (e: { productionId: string } & import("../shared/ipc.js").ProductionHistoryState) => void) => {
    const listener = (_e: unknown, ev: { productionId: string } & import("../shared/ipc.js").ProductionHistoryState) => cb(ev);
    ipcRenderer.on("production:historyChanged", listener);
    return () => ipcRenderer.removeListener("production:historyChanged", listener);
  };
  api.onProductionChanged = (cb: (productionId: string) => void) => {
    const listener = (_e: unknown, productionId: string) => cb(productionId);
    ipcRenderer.on("production:changed", listener);
    return () => ipcRenderer.removeListener("production:changed", listener);
  };
  api.onJobsChanged = (cb: (snapshot: import("../shared/ipc.js").JobSnapshot) => void) => {
    const listener = (_e: unknown, snapshot: import("../shared/ipc.js").JobSnapshot) => cb(snapshot);
    ipcRenderer.on("production:jobsChanged", listener);
    return () => ipcRenderer.removeListener("production:jobsChanged", listener);
  };
  api.onSuiteChanged = (cb: (e: import("../shared/ipc.js").SuiteChanged) => void) => {
    const listener = (_e: unknown, e: import("../shared/ipc.js").SuiteChanged) => cb(e);
    ipcRenderer.on("suite:changed", listener);
    return () => ipcRenderer.removeListener("suite:changed", listener);
  };
  api.onGenerationsChanged = (cb: (snapshot: import("../shared/ipc.js").GenerationSnapshot) => void) => {
    const listener = (_e: unknown, snapshot: import("../shared/ipc.js").GenerationSnapshot) => cb(snapshot);
    ipcRenderer.on("production:generationsChanged", listener);
    return () => ipcRenderer.removeListener("production:generationsChanged", listener);
  };
  api.onModelsChanged = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("media:modelsChanged", listener);
    return () => ipcRenderer.removeListener("media:modelsChanged", listener);
  };
  api.onDetachedClosed = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("window:detachedClosed", listener);
    return () => ipcRenderer.removeListener("window:detachedClosed", listener);
  };

  // Voice model download progress (local Whisper, first use).
  api.onVoiceProgress = (cb: (e: import("../shared/ipc.js").VoiceProgressIpc) => void) => {
    const listener = (_e: unknown, e: import("../shared/ipc.js").VoiceProgressIpc) => cb(e);
    ipcRenderer.on("voice:progress", listener);
    return () => ipcRenderer.removeListener("voice:progress", listener);
  };
  // Mograph Suite: agent progress, spec changes, export progress.
  api.onMographEvent = (cb: (e: import("../shared/mograph/types.js").MographEventIpc) => void) => {
    const listener = (_e: unknown, e: import("../shared/mograph/types.js").MographEventIpc) => cb(e);
    ipcRenderer.on("mograph:event", listener);
    return () => ipcRenderer.removeListener("mograph:event", listener);
  };
  // 3D Suite (beta): agent progress, the gallery's models, costs.
  api.onModel3dEvent = (cb: (e: import("../shared/model3d.js").Model3dEvent) => void) => {
    const listener = (_e: unknown, e: import("../shared/model3d.js").Model3dEvent) => cb(e);
    ipcRenderer.on("model3d:event", listener);
    return () => ipcRenderer.removeListener("model3d:event", listener);
  };
  // Settings → Accounts: a sign-in line changed (checked, signing in, signed in or out).
  api.onAccountsChanged = (cb: (rows: import("../shared/accounts.js").AccountRow[]) => void) => {
    const listener = (_e: unknown, rows: import("../shared/accounts.js").AccountRow[]) => cb(rows);
    ipcRenderer.on("accounts:changed", listener);
    return () => ipcRenderer.removeListener("accounts:changed", listener);
  };
  // Refinement loops: a loop's document after each step, its progress lines, the learned constraints.
  api.onRefineEvent = (cb: (e: import("../shared/refine/types.js").RefineEvent) => void) => {
    const listener = (_e: unknown, e: import("../shared/refine/types.js").RefineEvent) => cb(e);
    ipcRenderer.on("refine:event", listener);
    return () => ipcRenderer.removeListener("refine:event", listener);
  };
  // Only the preload can tell where a dropped file is on disk; main gets the paths.
  api.addMographAssetFiles = (id: string, files: File[]) => ipcRenderer.invoke("mograph:addAssetFiles", id, files.map((f) => webUtils.getPathForFile(f)));
  api.onUpdateReady = (cb: (version: string) => void) => {
    const listener = (_e: unknown, version: string) => cb(version);
    ipcRenderer.on("update:ready", listener);
    return () => ipcRenderer.removeListener("update:ready", listener);
  };
  api.onTeamChanged = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("team:changed", listener);
    return () => ipcRenderer.removeListener("team:changed", listener);
  };
  // The contract↔CascadeApi drift guard in shared/ipc.ts guarantees every
  // method this object carries is a real CascadeApi member, so the cast is
  // safe by construction.
  return api as unknown as CascadeApi;
}

contextBridge.exposeInMainWorld("cascade", buildApi());
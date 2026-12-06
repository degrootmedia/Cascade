/**
 * 3D Assistant (beta): main-process wiring. What the surface needs from the rest of the app comes in through
 * `Model3dHostDeps`; what it gives back is its IPC handlers and its hooks (reset the agent, busy, serve the working
 * folder's files, follow the MCP servers, stop).
 *
 * The 3D servers are the tab's own processes (servers.ts): the servers ticked "3D" in Settings, started for the tab
 * when it is first used, apart from Chat's. "New chat" empties their scenes.
 *
 * It never reads or writes chats, productions, Mograph projects or the node graph.
 */
import { shell } from "electron";
import type { ApprovalDecision, ApprovalRequest } from "@core";
import { validPictures, type Model3dEvent, type Model3dView } from "../../shared/model3d.js";
import type { ListRates } from "../../shared/usage.js";
import { createModel3dServers } from "./servers.js";
import { createModel3dSession } from "./session.js";
import { createModel3dStore } from "./store.js";

type Handle = (channel: string, listener: (event: unknown, ...args: any[]) => unknown) => void;

export interface Model3dHostDeps {
  handle: Handle;
  on: Handle;
  /** Send to the app window (never throws). */
  send(channel: string, payload: unknown): void;
  /** `<userData>/model3d`. */
  root: string;
  provider: Parameters<typeof createModel3dSession>[0]["provider"];
  modelHasVision(model: string): boolean;
  modelRates(model: string): ListRates | null;
  requestApproval(req: ApprovalRequest): Promise<ApprovalDecision>;
  /** Deny the approvals still waiting, as Chat's Stop does, so a stopped request cannot act on one. */
  releaseApprovals(): void;
  /** `<userData>/mcp.json`: the tab starts its own processes of the servers ticked "3D" in it. */
  mcpConfigPath: string;
  /** The servers ticked "3D" (Settings > MCP servers). */
  selectedServers(): readonly string[];
  /** The 3D skill's body, or null when the file is missing. */
  skill(): string | null;
  missingKeyMessage(): string;
  log(line: string): void;
}

/** The host the working folder's files are served under: `cascade-media://model3d/<file>`. */
export const MODEL3D_MEDIA_HOST = "model3d";

const friendly = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return /abort/i.test(m) ? "Stopped." : `The 3D Assistant ran into a problem: ${m}`;
};

export function registerModel3d(deps: Model3dHostDeps): { resetAgent(): void; assistantBusy(): boolean; mediaFolderForHost(host: string): string | null; serversChanged(): void; dispose(): void } {
  const store = createModel3dStore(deps.root);
  const emit = (event: Model3dEvent): void => deps.send("model3d:event", event);
  const servers = createModel3dServers({
    configPath: deps.mcpConfigPath,
    selected: deps.selectedServers,
    // Started again or stopped: empty scenes, and the agent's tools of before are gone (a running request ends on them).
    reset: () => {
      session.reset();
      session.forgetScenes();
    },
    changed: () => emit({ type: "servers", servers: servers.servers() }),
    log: deps.log,
  });
  const session = createModel3dSession({
    store,
    provider: deps.provider,
    modelHasVision: deps.modelHasVision,
    modelRates: deps.modelRates,
    requestApproval: deps.requestApproval,
    // Inside the 3D tab "On demand" does not apply: the tab exists for these tools.
    mcpTools: () => ({ tools: servers.tools(), lazy: {} }),
    ready: () => servers.ready(),
    skill: deps.skill,
    emit,
    missingKeyMessage: deps.missingKeyMessage,
    friendlyError: friendly,
    log: deps.log,
  });

  const view = (): Model3dView => {
    const s = store.load();
    return { display: s.display, costs: s.costs, busy: session.isBusy(), work: store.workDir(), mediaBase: `cascade-media://${MODEL3D_MEDIA_HOST}/`, models: session.models(), servers: servers.servers() };
  };

  deps.handle("model3d:open", () => {
    // The tab is in use: start its servers (in the background; the page hears when they are up).
    void servers.ready();
    return view();
  });
  deps.handle("model3d:send", (_e, text: unknown, attachments?: unknown) => {
    const pictures = validPictures(attachments);
    if (typeof text !== "string" || !pictures || (!text.trim() && !pictures.length)) return false;
    if (session.isBusy()) return false;
    // The request runs on; its progress and result arrive as events.
    void session.send(text.trim() || "Use the attached pictures as reference.", pictures).catch((err) => deps.log(`[model3d] send failed: ${err instanceof Error ? err.message : String(err)}`));
    return true;
  });
  const stop = (): void => {
    session.stop();
    deps.releaseApprovals();
  };
  deps.on("model3d:stop", stop);
  deps.handle("model3d:clear", async () => {
    session.clear();
    // A new chat starts on an empty scene. The scenes are the tab's own, so nothing of Chat's is touched; a scene that
    // could not be emptied keeps its script, which still says what is in it.
    session.forgetScenes(await servers.resetScenes());
    return view();
  });
  deps.handle("model3d:reveal", (_e, name: unknown) => {
    const abs = store.fileInWork(typeof name === "string" ? name : "");
    if (!abs) return false;
    shell.showItemInFolder(abs);
    return true;
  });
  deps.handle("model3d:openFolder", async () => !(await shell.openPath(store.workDir())));

  return {
    resetAgent: () => session.reset(),
    // The window is closing: a running request stops instead of spending on without anyone to approve or see it, and
    // the tab's servers stop (they start again when the tab is next used).
    dispose: () => {
      if (session.isBusy()) stop();
      void servers.shutdown();
    },
    assistantBusy: () => session.isBusy(),
    mediaFolderForHost: (host: string) => (host === MODEL3D_MEDIA_HOST ? store.workDir() : null),
    // The MCP servers file was saved or reloaded, or a "3D" switch changed. The tab's servers start again only if a
    // ticked server's entry or the ticks changed (then `reset` above runs); Chat's reloads never restart them.
    serversChanged: () => {
      void servers.sync();
      emit({ type: "servers", servers: servers.servers() });
    },
  };
}

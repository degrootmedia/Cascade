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
import { MODEL3D_MODES, validPictures, type Model3dEvent, type Model3dMode, type Model3dModel, type Model3dView } from "../../shared/model3d.js";
import type { ListRates } from "../../shared/usage.js";
import { createModel3dServers } from "./servers.js";
import { BUSY, createModel3dSession, type Model3dRunRequest, type Model3dRunResult } from "./session.js";
import { createModel3dStore } from "./store.js";
import { createTripoConnection } from "./tripo-connection.js";
import { createTripoTools } from "./tripo-tools.js";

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
  /**
   * `signal`: the asking request's Stop. Once it stops, this approval is denied and its card withdrawn (this one, no
   * other surface's), so a stopped request cannot act on it.
   */
  requestApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
  /** `<userData>/mcp.json`: the tab starts its own processes of the servers ticked "3D" in it. */
  mcpConfigPath: string;
  /** The servers ticked "3D" (Settings > MCP servers). */
  selectedServers(): readonly string[];
  /** The 3D skill's body for a mode (forma: the Forma skill; tripo: the Tripo skill), or null when the file is missing. */
  skill(mode?: Model3dMode): string | null;
  /** Forma or Tripo, as saved in the settings. */
  mode(): Model3dMode;
  setMode(mode: Model3dMode): void;
  /** Tripo Studio's MCP server and where its sign-in is kept; `url` and `openUrl` are for a stand-in. */
  tripo: { authDir: string; url?: string; openUrl?: (url: string) => void; callbackPort?: number };
  /** Add a file to a Mograph project's assets (the Mograph tab's own import: checked, packed, drawn with three.js). */
  addToMograph(projectId: string, abs: string): Promise<string>;
  missingKeyMessage(): string;
  log(line: string): void;
}

/** The host the working folder's files are served under: `cascade-media://model3d/<file>`. */
export const MODEL3D_MEDIA_HOST = "model3d";

const friendly = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return /abort/i.test(m) ? "Stopped." : `The 3D Assistant ran into a problem: ${m}`;
};

/** What the 3D Assistant gives the rest of the app. */
export interface Model3dHost {
  resetAgent(): void;
  assistantBusy(): boolean;
  mediaFolderForHost(host: string): string | null;
  serversChanged(): void;
  dispose(): void;
  /** Another surface asks the 3D Assistant for a model (the Mograph Assistant's model3d_make). Never throws. */
  runFor(req: Model3dRunRequest): Promise<Model3dRunResult>;
  /** The gallery, newest first. */
  models(): Model3dModel[];
  /** A file of the gallery by its bare name, as an absolute path, or null. */
  fileInWork(name: string): string | null;
  /** The tab's toggle, and whether Tripo Studio is signed in (connected or about to be). */
  status(): { mode: Model3dMode; tripo: boolean };
}

export function registerModel3d(deps: Model3dHostDeps): Model3dHost {
  const store = createModel3dStore(deps.root);
  const emit = (event: Model3dEvent): void => deps.send("model3d:event", event);
  const tripo = createTripoConnection({
    authDir: deps.tripo.authDir,
    ...(deps.tripo.url ? { url: deps.tripo.url } : {}),
    ...(deps.tripo.openUrl ? { openUrl: deps.tripo.openUrl } : {}),
    ...(deps.tripo.callbackPort ? { callbackPort: deps.tripo.callbackPort } : {}),
    // Connected, signed in or out: the agent's tools change with it (a running request ends on the tools it has).
    changed: () => {
      session.reset();
      emit({ type: "tripo", tripo: tripo.state() });
    },
    log: deps.log,
  });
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
    // A run for the Mograph Assistant builds on an empty scene of its own, as "New chat" empties the tab's.
    resetScenes: () => servers.resetScenes(),
    // Tripo mode never starts the Forma servers; Tripo connects only when signed in (never a browser).
    ready: async (mode) => {
      if (mode === "tripo") await tripo.ensure();
      else await Promise.all([servers.ready(), tripo.ensure()]);
    },
    mode: deps.mode,
    tripoTools: (ctx) => (tripo.state().state === "connected" ? createTripoTools({ conn: tripo, ...ctx, log: deps.log }) : {}),
    skill: deps.skill,
    emit,
    missingKeyMessage: deps.missingKeyMessage,
    friendlyError: friendly,
    log: deps.log,
  });

  const view = (): Model3dView => {
    const s = store.load();
    return { display: s.display, costs: s.costs, busy: session.isBusy(), work: store.workDir(), mediaBase: `cascade-media://${MODEL3D_MEDIA_HOST}/`, models: session.models(), servers: servers.servers(), mode: deps.mode(), tripo: tripo.state(), external: session.external() };
  };

  deps.handle("model3d:open", () => {
    // The tab is in use: start its servers and connect Tripo if signed in (in the background; the page hears when they
    // are up). Neither opens a browser.
    void servers.ready();
    void tripo.ensure();
    return view();
  });
  deps.handle("model3d:setMode", (_e, mode: unknown) => {
    if (!(MODEL3D_MODES as readonly unknown[]).includes(mode)) return view();
    if (mode !== deps.mode()) {
      deps.setMode(mode as Model3dMode);
      // The next message is built for the new mode (its instructions and tools); a running request finishes as it is.
      session.reset();
    }
    return view();
  });
  deps.handle("model3d:tripoSignIn", async () => {
    try {
      await tripo.signIn();
    } catch {
      /* the state says why */
    }
    return tripo.state();
  });
  deps.on("model3d:tripoCancelSignIn", () => tripo.cancelSignIn());
  deps.handle("model3d:tripoSignOut", async () => {
    if (session.isBusy()) throw new Error(BUSY);
    await tripo.signOut();
    return tripo.state();
  });
  deps.handle("model3d:toMograph", async (_e, projectId: unknown, name: unknown) => {
    const abs = store.fileInWork(typeof name === "string" ? name : "");
    if (typeof projectId !== "string" || !projectId) return { ok: false, error: "Pick a Mograph project." };
    if (!abs || !/\.(glb|gltf)$/i.test(abs)) return { ok: false, error: "Only a .glb or .gltf model of the gallery can be added to a Mograph project." };
    try {
      return { ok: true, rel: await deps.addToMograph(projectId, abs) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  deps.handle("model3d:send", (_e, text: unknown, attachments?: unknown) => {
    const pictures = validPictures(attachments);
    if (typeof text !== "string" || !pictures || (!text.trim() && !pictures.length)) return false;
    if (session.isBusy()) return false;
    // The request runs on; its progress and result arrive as events.
    void session.send(text.trim() || "Use the attached pictures as reference.", pictures).catch((err) => deps.log(`[model3d] send failed: ${err instanceof Error ? err.message : String(err)}`));
    return true;
  });
  // The running request's Stop (the tab's own, or a run's for Mograph). Its approval card goes with it: each request
  // asks with its own Stop signal.
  const stop = (): void => session.stop();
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
      void tripo.close();
    },
    assistantBusy: () => session.isBusy(),
    runFor: (req) => session.runFor(req),
    models: () => session.models(),
    fileInWork: (name) => store.fileInWork(name),
    status: () => ({ mode: deps.mode(), tripo: ["signed-in", "connecting", "connected"].includes(tripo.state().state) }),
    mediaFolderForHost: (host: string) => (host === MODEL3D_MEDIA_HOST ? store.workDir() : null),
    // The MCP servers file was saved or reloaded, or a "3D" switch changed. The tab's servers start again only if a
    // ticked server's entry or the ticks changed (then `reset` above runs); Chat's reloads never restart them.
    serversChanged: () => {
      void servers.sync();
      emit({ type: "servers", servers: servers.servers() });
    },
  };
}

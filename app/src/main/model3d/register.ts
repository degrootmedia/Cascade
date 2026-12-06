/**
 * 3D Assistant (beta): main-process wiring. What the surface needs from the rest of the app comes in through
 * `Model3dHostDeps`; what it gives back is its IPC handlers and four hooks (reset the agent, busy, serve the
 * working folder's files, the server list for the page).
 *
 * It never reads or writes chats, productions, Mograph projects or the node graph.
 */
import { shell } from "electron";
import type { ApprovalDecision, ApprovalRequest } from "@core";
import { validPictures, type Model3dEvent, type Model3dServer, type Model3dView } from "../../shared/model3d.js";
import type { ListRates } from "../../shared/usage.js";
import type { McpToolSet } from "../mcp-tools.js";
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
  /** The tools of the servers switched on for 3D (Settings > MCP servers > "3D"). */
  mcpTools(): McpToolSet;
  /** The servers switched on for 3D, with their connection state. */
  servers(): Model3dServer[];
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

export function registerModel3d(deps: Model3dHostDeps): { resetAgent(): void; assistantBusy(): boolean; mediaFolderForHost(host: string): string | null; serversChanged(how: { restarted: boolean }): void; dispose(): void } {
  const store = createModel3dStore(deps.root);
  const emit = (event: Model3dEvent): void => deps.send("model3d:event", event);
  const session = createModel3dSession({
    store,
    provider: deps.provider,
    modelHasVision: deps.modelHasVision,
    modelRates: deps.modelRates,
    requestApproval: deps.requestApproval,
    mcpTools: deps.mcpTools,
    skill: deps.skill,
    emit,
    missingKeyMessage: deps.missingKeyMessage,
    friendlyError: friendly,
    log: deps.log,
  });

  const view = (): Model3dView => {
    const s = store.load();
    return { display: s.display, costs: s.costs, busy: session.isBusy(), work: store.workDir(), mediaBase: `cascade-media://${MODEL3D_MEDIA_HOST}/`, models: session.models(), servers: deps.servers() };
  };

  deps.handle("model3d:open", () => view());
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
  deps.handle("model3d:clear", () => {
    session.clear();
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
    // The window is closing: a running request stops instead of spending on without anyone to approve or see it.
    dispose: () => {
      if (session.isBusy()) stop();
    },
    assistantBusy: () => session.isBusy(),
    mediaFolderForHost: (host: string) => (host === MODEL3D_MEDIA_HOST ? store.workDir() : null),
    // A running request finishes on the agent it started with; the next one gets the new tools.
    // `restarted`: an MCP reload, which starts every server again with an empty scene (so the scripts start again too);
    // not when the user only ticks or unticks a server's "3D" switch.
    serversChanged: (how: { restarted: boolean }) => {
      session.reset();
      if (how.restarted) session.forgetScenes();
      emit({ type: "servers", servers: deps.servers() });
    },
  };
}

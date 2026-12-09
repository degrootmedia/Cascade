/**
 * 3D Suite's own MCP servers (beta): the servers ticked "3D Suite" in Settings > MCP servers, started a second time for
 * the suite alone, apart from Chat's connections to the same entries of mcp.json. Forma keeps one scene per process, so
 * the suite's scene holds only what the suite built: nothing leaks between Chat and the suite, a reset or undo in one never
 * touches the other, and the suite's saved scripts (script.ts) see every change.
 *
 * They start when the suite is first used (opened, or its first message), not with the app. They start again only when
 * what they would start changes (a ticked server's entry in mcp.json, or which servers are ticked) or one of them
 * failed to start; any other edit of the MCP servers leaves the suite's scenes alone. Starting again empties every
 * scene, which `reset` reports.
 */
import type { Model3dServer } from "../../shared/model3d.js";
import { McpManager } from "../mcp.js";
import { blenderServers, mcpToolPrefix } from "../mcp-tools.js";
import { formaServers } from "./script.js";

export interface Model3dServersDeps {
  /** `<userData>/mcp.json`, the file Chat's servers come from too. */
  configPath: string;
  /** The servers ticked "3D Suite", asked each time. */
  selected(): readonly string[];
  /** The servers stopped or started again: every scene is empty, and the tools of before no longer work. */
  reset(): void;
  /** Their state changed (starting, connected, failed): the page's list of servers. */
  changed(): void;
  /**
   * Waited for before the servers start (never rejects): Cascade fetching the Forma it names, after an update of
   * Cascade. A Forma started meanwhile would run on files that are being replaced.
   */
  before?(): Promise<void>;
  log?(line: string): void;
}

export function createModel3dServers(deps: Model3dServersDeps) {
  const ticked = (): string[] => [...new Set(deps.selected())];
  const manager = new McpManager(deps.configPath, { only: ticked });
  /** What was started (see `signature`); null while stopped. */
  let running: string | null = null;
  let starting = false;
  /** Starts and stops one at a time, in order. */
  let queue: Promise<void> = Promise.resolve();
  /** Counts the stops: a start that a stop overtook shuts its servers again. */
  let stops = 0;

  const entries = (): Record<string, unknown> | null => {
    try {
      return (JSON.parse(manager.readConfigText()) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {};
    } catch {
      return null;
    }
  };
  /** What starting now would start: the ticked servers and their entries. */
  const signature = (): string => {
    const all = entries();
    return all ? JSON.stringify([...ticked()].sort().map((name) => [name, all[name] ?? null])) : `invalid ${manager.readConfigText()}`;
  };
  const failed = (): boolean => manager.getStatuses().some((s) => s.status === "error");

  /** Start the servers, or start them again if what they would start changed or one failed; else nothing. */
  function bringUp(): Promise<void> {
    queue = queue
      .then(async () => {
        const wanted = signature();
        if (running === wanted && !failed()) return;
        const stop = stops;
        starting = true;
        deps.changed();
        try {
          await deps.before?.();
          await manager.reload();
        } finally {
          starting = false;
        }
        if (stop !== stops) {
          // Stopped while starting (the window closed): do not leave the processes behind.
          await manager.shutdown();
          return;
        }
        running = wanted;
        for (const s of manager.getStatuses()) if (s.status === "error") deps.log?.(`[model3d] 3D server ${s.name} did not start: ${s.error ?? "error"}`);
        deps.reset();
        deps.changed();
      })
      .catch((e) => deps.log?.(`[model3d] the 3D servers did not start: ${e instanceof Error ? e.message : String(e)}`));
    return queue;
  }

  return {
    /** Started and current once this resolves (never rejects; a server that failed says so in `servers()`). */
    ready: (): Promise<void> => bringUp(),
    /** The config or the ticks changed: running servers follow; stopped ones start as they are when next needed. */
    // (A start still waiting in the queue reads the config when it runs; one already starting is checked again after.)
    sync: (): Promise<void> => (running === null && !starting ? queue : bringUp()),
    /** The running servers' tools, by their MCP names (`forma__eval`, ...). */
    tools: () => (running === null || starting ? {} : manager.getTools()),
    /** The ticked servers, for the page: connected, starting (no error yet) or failed. */
    servers(): Model3dServer[] {
      const statuses = running === null || starting ? [] : manager.getStatuses();
      const config = statuses.find((s) => s.name === "(config)");
      const all = entries();
      // What each server is, by its tools (a Blender server lets the page offer a loop of the open scene).
      const tools = running === null || starting ? {} : manager.getTools();
      const forma = new Set(formaServers(tools));
      const blender = new Set(blenderServers(tools));
      const kindOf = (name: string): Model3dServer["kind"] => (forma.has(mcpToolPrefix(name)) ? "forma" : blender.has(mcpToolPrefix(name)) ? "blender" : undefined);
      return ticked().map((name) => {
        const s = statuses.find((x) => x.name === name);
        const kind = s?.status === "connected" ? kindOf(name) : undefined;
        if (s) {
          const why = s.error ?? (s.status === "signed-out" ? "signed out: sign in from Settings → Models & Providers → Accounts" : s.status);
          return { name, connected: s.status === "connected", toolCount: s.toolCount, ...(s.status !== "connected" ? { error: why } : {}), ...(kind ? { kind } : {}) };
        }
        if (config) return { name, connected: false, toolCount: 0, error: config.error ?? "the MCP servers file cannot be read" };
        if (all && !(name in all)) return { name, connected: false, toolCount: 0, error: "not in the MCP servers list" };
        return { name, connected: false, toolCount: 0 };
      });
    },
    /**
     * Empty the scene of each running Forma server ("New chat"): the suite's own processes, so nothing of Chat's is
     * touched. Gives the servers (tool prefixes) whose scene is now empty.
     */
    async resetScenes(): Promise<string[]> {
      await queue;
      if (running === null) return [];
      const tools = manager.getTools();
      const emptied: string[] = [];
      for (const server of formaServers(tools)) {
        try {
          const out = await tools[`${server}__tx`].run({ action: "reset" }, "");
          const text = typeof out === "string" ? out : out.text;
          if (text.startsWith("ERROR:")) deps.log?.(`[model3d] ${server} could not empty its scene: ${text}`);
          else emptied.push(server);
        } catch (e) {
          deps.log?.(`[model3d] ${server} could not empty its scene: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return emptied;
    },
    /** Stop the processes (the window closed, the app quits). They start again when the suite is next used. */
    async shutdown(): Promise<void> {
      stops += 1;
      const was = running;
      running = null;
      await manager.shutdown();
      if (was !== null) deps.reset();
      deps.changed();
    },
  };
}

export type Model3dServers = ReturnType<typeof createModel3dServers>;

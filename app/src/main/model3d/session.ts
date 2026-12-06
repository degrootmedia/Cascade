/**
 * The 3D Assistant's agent (beta): one conversation, its own instructions (the 3D skill), and only the tools of the
 * MCP servers the user lets it use (Settings > MCP servers > "3D"; Forma first), run as processes of the tab's own
 * (servers.ts). It shares nothing with the Chat or Mograph agents except the provider layer: model, key and endpoint
 * come from the same Settings.
 *
 * Every file a tool writes goes to the working folder (`paths.ts` rewrites and confines the paths), the gallery is
 * told after each tool call, and after every request the cost line says what it cost. A model a Forma server writes
 * gets its script beside it (`script.ts`), which the agent can read back to change the model later. Pictures the user
 * attaches are references for the model and stay in the conversation; the tools' previews do not.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { APP_CONTEXT_MARK, Agent, TOOL_IMAGES_TEXT, restoreUserMessages, stopMessages, type AgentEvent, type AgentTool, type ApprovalDecision, type ApprovalRequest, type Attachment, type ChatMessage } from "@core";
import type { AgentEventIpc, DisplayItem } from "../../shared/ipc.js";
import { applyEvent, clearStreaming } from "../../shared/chat-events.js";
import { model3dCostLine, type Model3dCost, type Model3dEvent, type Model3dModel } from "../../shared/model3d.js";
import { addUsage, emptyTally, estimateUsd, promptTokens, type ListRates, type UsageTally } from "../../shared/usage.js";
import { mcpGroups, type McpToolSet } from "../mcp-tools.js";
import { PATH_KEYS, confineArgs } from "./paths.js";
import { createSceneScript, formaServers, scriptText, type SceneScript } from "./script.js";
import type { Model3dStore } from "./store.js";

export interface Model3dSessionDeps {
  store: Model3dStore;
  provider(): { id: string; apiKey: string | null; model: string; baseUrl: string; helperModel: string; maxIterations: number; promptCache?: { ttl: "1h" | "5m" } | false; compactAtTokens?: number };
  modelHasVision(model: string): boolean;
  modelRates?(model: string): ListRates | null;
  requestApproval(req: ApprovalRequest): Promise<ApprovalDecision>;
  /** The tools of the servers switched on for 3D. "On demand" does not apply here: both halves are attached. */
  mcpTools(): McpToolSet;
  /** Resolves when the 3D servers are started and current (the tab's own, servers.ts); absent: they always are. */
  ready?(): Promise<void>;
  /** The 3D skill's body (its instructions), or null when the file is missing. */
  skill(): string | null;
  emit(event: Model3dEvent): void;
  missingKeyMessage(): string;
  friendlyError(e: unknown): string;
  log?(line: string): void;
}

export const BUSY = "The 3D Assistant is still working on the last request.";

/** What the user is told, without a model call, when no 3D tools are switched on. */
export const NO_TOOLS =
  'The 3D Assistant has no 3D tools yet. Open Settings > MCP servers, add Forma (command: node, argument: the path to forma-3d\'s bin/forma-mcp.mjs; or npx -y -p forma-3d forma-3d-mcp) and tick "3D" next to it.';

const ROLE = `You are the 3D Assistant inside Cascade, a desktop app for film, storyboard and motion-graphics production. You build 3D models (props, set pieces, product mock-ups) with the 3D modeling tools the user gave you, so they can serve as storyboard references, start frames and 3D assets.`;

/**
 * The opening of the agent's instructions. `servers`: the tool prefixes of the 3D servers; `work`: the working folder.
 * The folder is fixed for the app's profile, so the prompt stays the same between requests (it opens the cached part).
 */
export function surfaceIntro(servers: readonly string[], work: string): string {
  return `${ROLE}

Your tools are those of these MCP servers: ${servers.join(", ")}. A tool's name starts with its server's name and two underscores (${servers[0]}__...), and the user approves each call. You cannot write files or run code otherwise.

Files: every file a tool writes goes in the 3D working folder, ${work}. In the "out", "path" and "paths" arguments (Forma's), a bare file name such as "valve.glb" is saved there and a path outside the folder is refused; for a file argument of any other name, give its full path inside the folder. The user sees the folder as a gallery beside this chat: files that share a name are one model, so give a model and its preview the same name ("metro-valve.glb" and "metro-valve.png"). Use short lowercase names with hyphens. Never overwrite an earlier model unless the user asks you to change that model; for a variant use a new name ("metro-valve-v2").

Finish every model with a .glb and a .png preview of it, then say in two or three sentences what you made, its size in metres, and anything you could not do.`;
}

/** An MCP tool whose pictures (its previews) reach the model as well as the chat. Core sends them only to a model that can see. */
function seeing(tool: AgentTool): AgentTool {
  return {
    ...tool,
    run: async (args, ws) => {
      const out = await tool.run(args, ws);
      if (typeof out === "string") return out;
      const pictures = (out.images ?? []).filter((src) => src.startsWith("data:image/"));
      return pictures.length ? { ...out, modelImages: [...(out.modelImages ?? []), ...pictures] } : out;
    },
  };
}

/**
 * A 3D tool as this surface gives it: its file paths made absolute inside the working folder (in the approval the
 * user sees too), a path outside refused before anyone is asked, and the gallery told after each call.
 */
export function confinedTool(tool: AgentTool, work: string, after: () => void): AgentTool {
  const fix = (args: Record<string, unknown>) => confineArgs(work, args);
  return {
    ...tool,
    refuse: (args, ws) => {
      const r = fix(args);
      return r.ok ? (tool.refuse?.(r.args, ws) ?? null) : r.error;
    },
    // What the user approves: the rewritten paths, first (MCP cuts its detail at 2,000 characters; a script comes before "out").
    ...(tool.describe ? { describe: (args: Record<string, unknown>, ws: string) => tool.describe!(pathsFirst((fix(args) as { args?: Record<string, unknown> }).args ?? args), ws) } : {}),
    run: async (args, ws) => {
      const r = fix(args);
      // refuse() runs first; this is for a caller that skips it.
      if (!r.ok) return `ERROR: ${r.error}`;
      try {
        return await tool.run(r.args, ws);
      } finally {
        after();
      }
    },
  };
}

/** The same arguments with the file paths first, for the approval prompt. */
export function pathsFirst(args: Record<string, unknown>): Record<string, unknown> {
  const first = Object.fromEntries(PATH_KEYS.filter((k) => k in args).map((k) => [k, args[k]]));
  return { ...first, ...args };
}

/**
 * Previews must not pile up in the saved history: keep the words, drop the pixels. The pictures the user attached are
 * the brief (references for the model), so they stay; the tools' pictures come in core's own user turn, which opens
 * with TOOL_IMAGES_TEXT.
 */
export function stripImages(history: ChatMessage[]): ChatMessage[] {
  return history.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const first = m.content.find((p) => (p as { type?: string }).type === "text") as { text?: string } | undefined;
    if (m.role === "user" && first?.text !== TOOL_IMAGES_TEXT) return m;
    const parts = m.content.filter((p) => (p as { type?: string }).type !== "image_url");
    const dropped = m.content.length - parts.length;
    return dropped ? { ...m, content: [...parts, { type: "text" as const, text: `[${dropped} preview picture${dropped === 1 ? "" : "s"} shown earlier, not kept]` }] } : m;
  }) as ChatMessage[];
}

/** The files a model can be: writing one of these also writes its script. */
const MODEL_EXTENSIONS = new Set(["glb", "gltf", "stl", "obj", "3mf", "step", "blend"]);

/** The paths a call writes (after confineArgs, absolute in the working folder). */
function writtenPaths(args: Record<string, unknown>): string[] {
  return PATH_KEYS.flatMap((k) => {
    const v = args[k];
    return typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  });
}

/**
 * A Forma tool that keeps the scene's script: evals and tx calls are recorded, and each model file a call writes
 * gets `<name>.forma` beside it with the script as it is now.
 */
export function scripted(tool: AgentTool, op: string, script: SceneScript, log?: (line: string) => void): AgentTool {
  return {
    ...tool,
    run: async (args, ws) => {
      const out = await tool.run(args, ws);
      const text = typeof out === "string" ? out : out.text;
      const ok = !text.startsWith("ERROR:");
      if (op === "eval" && typeof args.code === "string") script.evaluated(args.code, ok, text);
      if (op === "tx") script.transacted(String(args.action ?? ""), typeof args.tag === "string" ? args.tag : "default", ok);
      if (ok && (op === "eval" || op === "export")) {
        const written = writtenPaths(args);
        const models = written.filter((p) => MODEL_EXTENSIONS.has(path.extname(p).slice(1).toLowerCase()));
        for (const model of models) {
          const stem = path.basename(model, path.extname(model));
          if (!script.blocks().length) {
            log?.(`[model3d] no script for ${path.basename(model)}: the app did not see how this scene was built`);
            continue;
          }
          const files = written.filter((p) => path.dirname(p) === path.dirname(model) && path.basename(p, path.extname(p)) === stem).map((p) => path.basename(p));
          try {
            const text = scriptText({ stem, files, blocks: script.blocks(), unsure: script.unsure(), partial: args.scene !== true, at: new Date() });
            fs.writeFileSync(path.join(path.dirname(model), `${stem}.forma`), text);
          } catch (e) {
            log?.(`[model3d] could not save ${stem}.forma: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      return out;
    },
  };
}

/** The app's own tool: a saved script, read back so a model can be rebuilt and changed in a later chat. */
export function readScriptTool(store: Model3dStore): AgentTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "model3d_read_script",
        description:
          "Read the Forma-Pipe script the app saved beside a model in the gallery (<name>.forma): every evaluation that built it, in order. Use it to change a model that is no longer in Forma's scene (after a new chat, a restart, or work on another model): tx reset, evaluate the whole script in one eval, then make the change and export under the same name.",
        parameters: {
          type: "object",
          properties: { name: { type: "string", description: 'The model\'s name in the gallery, e.g. "metro-valve" (or "metro-valve.forma").' } },
          required: ["name"],
          additionalProperties: false,
        },
      },
    },
    requiresApproval: false,
    run: async (args) => {
      const raw = String(args.name ?? "").trim();
      const ext = path.extname(raw).slice(1).toLowerCase();
      const stem = ext === "forma" || MODEL_EXTENSIONS.has(ext) || ext === "png" ? raw.slice(0, -(ext.length + 1)) : raw;
      const file = store.fileInWork(`${stem}.forma`);
      if (!file) return `ERROR: there is no saved script "${stem}.forma" in the gallery. A model made before scripts were saved, or one whose scene the app did not see being built, has none.`;
      return fs.readFileSync(file, "utf8");
    },
  };
}

export function costOf(t: UsageTally, toolCalls: number, provider: string, model: string, rates?: ListRates | null): Model3dCost {
  const estimate = estimateUsd(t, rates);
  return {
    at: new Date().toISOString(),
    provider,
    model,
    modelCalls: t.calls,
    inputTokens: promptTokens(t),
    outputTokens: t.output,
    cachedTokens: t.cacheRead,
    ...(t.cacheWrite ? { cacheWriteTokens: t.cacheWrite } : {}),
    ...(t.hasCost ? { costUsd: Math.round(t.costUsd * 1e6) / 1e6 } : estimate !== null ? { costUsd: Math.round(estimate * 1e6) / 1e6, estimated: true } : {}),
    ...(t.credits > 0 ? { credits: t.credits } : {}),
    toolCalls,
  };
}

/**
 * What the model is told with each message: the gallery as it is now (it changes between messages), and what each
 * Forma scene holds. The scenes are the tab's own (servers.ts), so the app knows: `evaluations` counts the evals that
 * built what is in it now.
 */
export function sessionState(models: readonly Model3dModel[], scenes: ReadonlyArray<{ server: string; evaluations: number }> = []): string {
  const list = models.slice(0, 30).map((m) => `${m.stem} (${m.files.map((f) => f.ext).join(", ")})`);
  const scene = ({ server, evaluations }: { server: string; evaluations: number }): string =>
    evaluations
      ? `The 3D scene of ${server} holds what ${evaluations} evaluation${evaluations === 1 ? "" : "s"} in this chat built.`
      : `The 3D scene of ${server} is empty: to change a model of the gallery, rebuild it from its script first.`;
  return [APP_CONTEXT_MARK, models.length ? `Models in the gallery, newest first: ${list.join("; ")}${models.length > 30 ? `; and ${models.length - 30} older` : ""}.` : "The gallery is empty.", ...scenes.map(scene)].join("\n");
}

export function createModel3dSession(deps: Model3dSessionDeps) {
  const { store } = deps;
  let agent: Agent | null = null;
  let busy = false;
  /** Settings changed while a request was running: build a new agent once it has finished. */
  let stale = false;
  /** Stop was pressed during this request. */
  let stopped = false;
  let usage: UsageTally = emptyTally();
  let toolCalls = 0;
  /** Each Forma server's scene script. It outlives the agent (the server keeps its scene); a server restart clears it. */
  const scripts = new Map<string, SceneScript>();
  const scriptOf = (server: string): SceneScript => scripts.get(server) ?? scripts.set(server, createSceneScript()).get(server)!;

  const models = (): Model3dModel[] => store.models();
  const emitModels = (): void => deps.emit({ type: "models", models: models() });

  function ensureAgent(servers: string[], tools: Record<string, AgentTool>): Agent {
    if (agent) return agent;
    const prov = deps.provider();
    if (!prov.apiKey) throw new Error("NO_API_KEY");
    const skill = deps.skill();
    if (!skill) throw new Error("The 3D skill file is missing from this installation.");
    const work = store.workDir();
    const vision = deps.modelHasVision(prov.model);
    const log = (line: string): void => deps.log?.(line);
    const formas = formaServers(tools);
    const extraTools: Record<string, AgentTool> = Object.fromEntries(
      Object.entries(tools).map(([name, tool]) => {
        const [server, op] = [name.slice(0, name.indexOf("__")), name.slice(name.indexOf("__") + 2)];
        const forma = formas.includes(server);
        // Inner to outer: the script sees the rewritten paths; the gallery is told after the script is written.
        return [name, seeing(confinedTool(forma ? scripted(tool, op, scriptOf(server), log) : tool, work, emitModels))];
      })
    );
    extraTools.model3d_read_script = readScriptTool(store);
    const next: Agent = new Agent({
      apiKey: prov.apiKey,
      model: prov.model,
      baseUrl: prov.baseUrl,
      helperModel: prov.helperModel,
      maxIterations: Math.min(prov.maxIterations, 40),
      promptCache: prov.promptCache ?? false,
      compactAtTokens: prov.compactAtTokens,
      visionEnabled: vision,
      surface: { systemPrompt: `${surfaceIntro(servers, work)}\n\n${skill}` },
      // Where core saves the pictures a tool returns (cascade-images/): beside the working folder, not in it.
      workspaceRoot: store.root,
      extraTools,
      requestApproval: (req) => deps.requestApproval(req),
      onEvent: (ev: AgentEvent) => {
        if (agent !== next) return;
        if (ev.type === "turn-done" || ev.type === "usage") addUsage(usage, ev.usage);
        if (ev.type === "tool-start") toolCalls += 1;
        const s = store.load();
        s.display = applyEvent(s.display, ev as AgentEventIpc);
        // Streaming text comes in many small pieces: write the file at the events that end a step. A failed write is
        // logged, not thrown: core is between a tool call and its result here, and the request saves again at its end.
        if (ev.type !== "text-delta") {
          try {
            store.save(s);
          } catch (e) {
            deps.log?.(`[model3d] could not save the conversation: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        deps.emit({ type: "agent", event: ev as AgentEventIpc });
      },
      log: (line) => deps.log?.(`[model3d] ${line}`),
    });
    const s = store.load();
    const said = s.display.flatMap((d) => (d.kind === "user" ? [d.text] : [])).slice(0, -1);
    next.loadHistory(restoreUserMessages(s.history as ChatMessage[], said));
    agent = next;
    return next;
  }

  async function send(text: string, attachments: Attachment[] = []): Promise<void> {
    if (busy) throw new Error(BUSY);
    // Claimed before anything waits: the tab's servers may still be starting, and no second message may slip in.
    busy = true;
    stopped = false;
    deps.emit({ type: "busy", busy: true });
    const idle = (): void => {
      busy = false;
      deps.emit({ type: "busy", busy: false });
    };
    let set: McpToolSet;
    const s = store.load();
    try {
      s.display = [...clearStreaming(s.display), { kind: "user", text, ...(attachments.length ? { attachments } : {}) } satisfies DisplayItem];
      store.save(s);
      await deps.ready?.();
      set = deps.mcpTools();
    } catch (e) {
      idle();
      throw e;
    }
    // The servers (or the settings) changed while this request waited for them: nothing has run on the agent yet, so
    // it is built again now, with the tools of the servers as they are.
    if (stale) {
      agent = null;
      stale = false;
    }
    if (stopped) {
      s.display = [...s.display, { kind: "notice", text: "Stopped." }];
      store.save(s);
      deps.emit({ type: "notice", text: "Stopped." });
      idle();
      return;
    }
    const tools = { ...set.tools, ...set.lazy };
    const servers = mcpGroups({ tools, lazy: {} });
    if (!servers.length) {
      // Nothing to model with: say so without spending a model call.
      s.display = [...s.display, { kind: "notice", text: NO_TOOLS }];
      store.save(s);
      deps.emit({ type: "notice", text: NO_TOOLS });
      idle();
      return;
    }
    usage = emptyTally();
    toolCalls = 0;
    const prov = deps.provider();
    let used: Agent | null = null;
    try {
      used = ensureAgent(servers, tools);
      const scenes = formaServers(tools).map((server) => ({ server, evaluations: scriptOf(server).blocks().length }));
      const request = used.send(`${text}\n\n${sessionState(models(), scenes)}`, attachments.length ? attachments : undefined);
      // The message is in the history now: save it as unfinished, so it is not lost if the app closes meanwhile.
      const started = used.getHistory();
      const p = store.load();
      p.history = stripImages([...started, ...stopMessages(started)]);
      store.save(p);
      await request;
    } catch (err) {
      const message = err instanceof Error && err.message === "NO_API_KEY" ? deps.missingKeyMessage() : deps.friendlyError(err);
      const p = store.load();
      p.display = [...clearStreaming(p.display), { kind: "notice", text: message }];
      store.save(p);
      deps.emit({ type: "agent", event: { type: "error", message } });
    } finally {
      try {
        const p = store.load();
        if (used) p.history = stripImages(used.getHistory());
        p.display = clearStreaming(p.display);
        const cost = usage.calls > 0 ? costOf(usage, toolCalls, prov.id, prov.model, deps.modelRates?.(prov.model)) : null;
        if (cost) {
          store.addCost(p, cost);
          // An ordinary message, not a notice: notices read as errors.
          p.display = [...p.display, { kind: "assistant", text: `Generation cost: ${model3dCostLine(cost)}` }];
          deps.log?.(`[model3d] request cost: ${model3dCostLine(cost)}`);
        }
        store.save(p);
        // Told after the save: the page reads the conversation again when the request ends.
        if (cost) deps.emit({ type: "cost", cost });
        emitModels();
      } finally {
        if (stale) {
          agent = null;
          stale = false;
        }
        busy = false;
        deps.emit({ type: "busy", busy: false });
      }
    }
  }

  return {
    isBusy: (): boolean => busy,
    send,
    models,
    stop(): void {
      // Before the agent runs (the servers still starting), the request ends when they are up, without a model call.
      if (busy) stopped = true;
      agent?.stop();
    },
    /** A new conversation. The files stay. */
    clear(): void {
      if (busy) throw new Error(BUSY);
      agent = null;
      store.save({ display: [], history: [], costs: store.load().costs });
    },
    /**
     * These servers' scenes are empty (all of them when none are named: the servers stopped or started again), so
     * their scripts start again: the same objects, which a live agent's tools hold.
     */
    forgetScenes(servers?: readonly string[]): void {
      for (const [server, script] of scripts) if (!servers || servers.includes(server)) script.forget();
    },
    /** Forget the live agent (model, key, skills or the 3D servers changed). The conversation is on disk. */
    reset(): void {
      if (busy) stale = true;
      else agent = null;
    },
  };
}

export type Model3dSession = ReturnType<typeof createModel3dSession>;

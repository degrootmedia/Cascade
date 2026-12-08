/**
 * 3D Suite's agent (beta): one conversation, its own instructions (the 3D skill), and only the tools of the
 * MCP servers the user lets it use (Settings > MCP servers > "3D Suite"; Forma first), run as processes of the suite's own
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
import { MODEL3D_PICTURES, model3dCostLine, originWords, type Model3dCost, type Model3dEvent, type Model3dExternal, type Model3dMade, type Model3dMode, type Model3dModel, type Model3dOrigin, type Model3dOwner } from "../../shared/model3d.js";
import { addUsage, emptyTally, estimateUsd, promptTokens, type ListRates, type UsageTally } from "../../shared/usage.js";
import { mcpGroups, type McpToolSet } from "../mcp-tools.js";
import { PATH_KEYS, confineArgs } from "./paths.js";
import { createSceneScript, formaServers, scriptText, type SceneScript } from "./script.js";
import type { Model3dStore } from "./store.js";

/** One production's 3D gallery and conversation, with the production's name (for the bar other productions show). */
export interface Model3dGallery {
  productionId: string;
  name: string;
  store: Model3dStore;
}

export interface Model3dSessionDeps {
  /** A production's gallery (made once per production by the caller). Throws, with a sentence, when it is gone. */
  gallery(productionId: string): Model3dGallery;
  /** A Tripo job was started for a production (it spends the user's Tripo Studio credits): its expenses row. */
  tripoJob?(productionId: string, label: string): void;
  provider(): { id: string; apiKey: string | null; model: string; baseUrl: string; helperModel: string; maxIterations: number; promptCache?: { ttl: "1h" | "5m" } | false; compactAtTokens?: number };
  modelHasVision(model: string): boolean;
  modelRates?(model: string): ListRates | null;
  /** `signal`: the asking request's Stop. Once it stops, this approval is denied (this one, not any other surface's). */
  requestApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
  /** The tools of the servers switched on for 3D. "On demand" does not apply here: both halves are attached. */
  mcpTools(): McpToolSet;
  /**
   * Empty the scene of each running Forma server of the suite; the servers whose scene is now empty. A run for another
   * surface builds on an empty scene of its own (absent: the run shares the suite's scene).
   */
  resetScenes?(): Promise<readonly string[]>;
  /**
   * Resolves when what this mode uses is started and current: in Forma mode the suite's own 3D servers (servers.ts) and
   * Tripo when signed in; in Tripo mode Tripo only. Absent: they always are.
   */
  ready?(mode: Model3dMode): Promise<void>;
  /** The 3D skill's body for a mode (its instructions), or null when the file is missing. */
  skill(mode?: Model3dMode): string | null;
  /** Forma or Tripo (the suite's toggle). Absent: Forma. */
  mode?(): Model3dMode;
  /** The app's Tripo tools (all of Tripo's, in both modes: tripo-tools.ts), empty when Tripo is not connected. */
  tripoTools?(ctx: Model3dTripoToolContext): Record<string, AgentTool>;
  /**
   * The production references a message tags (`@[Logo]`): what the agent is told of them, and the pictures a seeing
   * model is shown. Nothing is copied: a Tripo tool reads a tagged picture where it is (`referencePicture`).
   */
  tagged?(productionId: string, text: string, vision: boolean): { note: string; pictures: Attachment[] };
  /** A picture of a production's references by its file's bare name, or null. */
  referencePicture?(productionId: string, name: string): string | null;
  emit(event: Model3dEvent): void;
  missingKeyMessage(): string;
  friendlyError(e: unknown): string;
  log?(line: string): void;
}

/** What the Tripo tools get from the session. */
export interface Model3dTripoToolContext {
  /** The working folder (the gallery). */
  work: string;
  /** The pictures the person attached to messages in this chat, saved for the tools (by name). */
  references: string;
  /** A picture of the production's references by its file's bare name (a message's `@[Logo]`), read where it is. */
  referencePicture?(name: string): string | null;
  /** The gallery changed. */
  emitModels(): void;
  /**
   * A Tripo job was started (it spends the person's Studio credits): counted on the request's cost line, once per task
   * (a job picked up again with the same idempotency key is the same task, and is not counted again).
   */
  jobStarted(taskId: string, label?: string): void;
  /**
   * The running request's Stop: aborted when the person presses Stop, so a tool waiting for a Tripo job stops waiting.
   * A function, not a signal: the agent keeps its tools from one request to the next, and each request has its own.
   */
  signal(): AbortSignal;
  /** A line on what a long job is doing ("Tripo: texture model job running"), for whoever waits on it. */
  progress?(line: string): void;
  /** A Tripo job saved `stem` in the gallery (`op`: Tripo's operation, "text_to_model"): the gallery's record of it. */
  made?(stem: string, op: string): void;
}

/** A request of another surface for 3D Suite (Mograph Suite's model3d_make). */
export interface Model3dRunRequest {
  /** The production the asker belongs to: the run works on its gallery. */
  productionId: string;
  /** What to make or change, in the asker's words. */
  brief: string;
  /** The gallery name to save it under ("treasure-chest"). */
  name?: string;
  /** Who builds it; absent: 3D Suite's toggle. */
  engine?: Model3dMode;
  /** Pictures to model from or to match: absolute paths of the asker's files. */
  pictures?: string[];
  /** The video that asks (the gallery's record, the suite's bar). */
  from: Model3dOrigin;
  /** The asker's Stop. */
  signal?: AbortSignal;
  /** What the run is doing now, for the asker's status line. */
  progress?(line: string): void;
}

export interface Model3dRunResult {
  ok: boolean;
  /** 3D Suite's last words, or why it did not run. */
  text: string;
  /** The gallery's models the run made or changed, newest first. */
  models: Model3dModel[];
  /** The gallery's files it wrote (new or changed), by name: a model whose .glb is not among them was only given a picture. */
  fresh: string[];
  /** 3D Suite's model calls: the asker's cost line counts them. */
  usage: UsageTally;
  toolCalls: number;
  tripoJobs: number;
  /** The provider's model that did the work. */
  model: string;
}

export const BUSY = "3D Suite is still working on the last request.";

/** The asker's status line while 3D Suite finishes a request of its own. */
export const WAITING = "Waiting for 3D Suite to finish the request it is working on";

/** What a run is told, without a model call, when Tripo is asked for but not signed in. */
export const NO_TRIPO_FOR = 'Tripo Studio is not signed in: the user signs in with the "Sign in to Tripo" button above the gallery in this production\'s 3D Suite. Without it, ask for Forma (engine "forma"), which builds shapes locally.';

/** A picture larger than this is not shown to the model (providers take about 5 MB per picture, in base64). */
const MAX_SHOWN_BYTES = 3_500_000;

/** A tool call as the suite's bar and the asker's status line say it: "Tripo: text to model", "forma: eval". */
export function toolWords(name: string): string {
  if (name.startsWith("tripo_")) return `Tripo: ${name.slice("tripo_".length).replace(/_/g, " ")}`;
  const cut = name.indexOf("__");
  if (cut > 0) return `${name.slice(0, cut)}: ${name.slice(cut + 2).replace(/_/g, " ")}`;
  return name.replace(/_/g, " ");
}

/** What 3D Suite's agent is told for a run: who asks, that nobody can answer, the request and its terms. */
export function runMessage(req: Pick<Model3dRunRequest, "brief" | "name" | "engine" | "from">, tripoSignedIn: boolean, pictures: readonly string[]): string {
  const engine = req.engine === "tripo" ? " Make it with Tripo Studio." : req.engine === "forma" ? ` Build the shape with Forma${tripoSignedIn ? " (texture it with Tripo, as usual)" : ""}.` : "";
  const name = req.name ? ` Save it in the gallery as "${req.name}".` : "";
  const seen = pictures.length ? ` The pictures for it are saved for the Tripo tools as: ${pictures.join(", ")}.` : "";
  return `This request comes from Mograph Suite, for the motion-graphics video "${req.from.projectName}": the user is not in this chat and cannot answer, so ask nothing; decide sensibly and say what you decided. Mograph Suite puts the finished .glb into the video.${engine}${name}${seen}

Request: ${req.brief}`;
}

/** What the user is told, without a model call, in Tripo mode while Tripo is not signed in. */
export const NO_TRIPO = "Tripo makes the models in this mode: sign in to Tripo first (the button above the gallery), or switch to Forma.";

/** What the user is told, without a model call, when no 3D tools are switched on. */
export const NO_TOOLS =
  '3D Suite has no 3D tools yet. Open Settings > MCP servers, add Forma (command: node, argument: the path to forma-3d\'s bin/forma-mcp.mjs; or npx -y -p forma-3d forma-3d-mcp) and tick "3D Suite" next to it.';

const ROLE = `You are the 3D Suite assistant inside Cascade, a desktop app for film, storyboard and motion-graphics production. You build 3D models (props, set pieces, product mock-ups) with the 3D modeling tools the user gave you, so they can serve as storyboard references, start frames and 3D assets.`;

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

/** What Tripo Studio does, in one line (both modes say it the same way). */
const TRIPO_CAN = "it makes models from words, pictures or views, textures them, adds PBR materials, remeshes them or makes low-poly versions, splits them into parts, rigs and animates them, draws views and upscales pictures, and exports other formats";

/**
 * Forma mode's word on Tripo, after the intro (2026-12-06: it used to say only that Tripo paints textures, and the agent
 * told a user who asked Tripo for a model that it could not). The toggle picks who builds a new shape when the user does
 * not say; naming Tripo wins.
 */
export function formaTripo(connected: boolean): string {
  return connected
    ? `Tripo Studio: the user is signed in to Tripo, so you also have Tripo Studio's tools (names starting with tripo_; the Tripo instructions below say which does what): ${TRIPO_CAN}. Each Tripo job spends the user's Tripo Studio credits and asks the user first. Who builds a new shape: Forma, unless the user names Tripo ("use Tripo to...") or asks for what Forma cannot do well (an organic or character shape, a model from a picture, rigging or animation); then Tripo makes it (tripo_text_to_model, tripo_image_to_model). When a Forma model is finished, texture it with tripo_texture_model unless the user asked for an untextured model: the textured copy is saved beside it as "<name>-textured", at the Forma model's size. Tripo jobs take minutes. Tripo does not report what a job costs: never state a credit figure.`
    : `Tripo Studio: the user has not signed in to Tripo here, so you cannot use it now (${TRIPO_CAN}). Deliver untextured Forma models; when the user asks for Tripo or a texture, say that it needs the "Sign in to Tripo" button above the gallery.`;
}

/** The opening of the agent's instructions in Tripo mode. `work`: the working folder. */
export function tripoIntro(work: string): string {
  return `${ROLE}

In this mode Tripo Studio does the modelling: your tools are Tripo Studio's (names starting with tripo_): ${TRIPO_CAN}; and they read the lists of the user's Tripo account. Each job spends the user's Tripo Studio credits (the same credits as Tripo's web app) and asks the user first; reading is free. You cannot write files or run code otherwise. Forma is off in this mode: for a shape that needs exact dimensions or mechanical precision, tell the user that the toggle above the chat switches to Forma.

Files: the tools save what they make in the 3D working folder, ${work}, which the user sees as a gallery beside this chat: a model is "<name>.glb" with its preview picture. Use short lowercase names with hyphens. Never reuse the name of an earlier model unless the user asks you to replace it; for a variant use a new name ("treasure-chest-v2").

Finish with what was asked in the gallery, then say in two or three sentences what you made and anything you could not do. Tripo does not report what a job costs: never state a credit figure.`;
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
export function scripted(tool: AgentTool, op: string, script: SceneScript, log?: (line: string) => void, made?: (stem: string) => void): AgentTool {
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
          made?.(stem);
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
 * Forma scene holds. The scenes are the suite's own (servers.ts), so the app knows: `evaluations` counts the evals that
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
  /** The chat agent, for the production it was built for (its history is that production's conversation). */
  let agent: Agent | null = null;
  let agentFor: string | null = null;
  /** The production whose request holds the 3D Suite now (its chat or a run for its Mograph video), or null. */
  let owner: Model3dGallery | null = null;
  /** The production whose chat built what the Forma scenes hold now (null: nobody's, or they are empty). */
  let sceneOf: string | null = null;
  let busy = false;
  /** Settings changed while a request was running: build a new agent once it has finished. */
  let stale = false;
  /** Stop was pressed during this request. */
  let stopped = false;
  let usage: UsageTally = emptyTally();
  let toolCalls = 0;
  /** Tripo jobs this request started, and every Tripo task counted while the app runs (a job picked up later is not new). */
  let tripoJobs = 0;
  const countedTasks = new Set<string>();
  /** This request's Stop, for the Tripo tools' waits. */
  let aborter = new AbortController();
  /** The mode the live agent was built for: a message in another mode builds a new one. */
  let agentMode: Model3dMode = "forma";
  const modeNow = (): Model3dMode => deps.mode?.() ?? "forma";
  /** Each Forma server's scene script. It outlives the agent (the server keeps its scene); a server restart clears it. */
  const scripts = new Map<string, SceneScript>();
  const scriptOf = (server: string): SceneScript => scripts.get(server) ?? scripts.set(server, createSceneScript()).get(server)!;
  /**
   * These servers' scenes are empty (all of them when none are named: the servers stopped or started again), so
   * their scripts start again: the same objects, which a live agent's tools hold.
   */
  function forgetScenes(servers?: readonly string[]): void {
    for (const [server, script] of scripts) if (!servers || servers.includes(server)) script.forget();
  }
  /** Empty the suite's Forma scenes and forget what built them. Never throws: a scene not emptied keeps its script. */
  async function emptyScenes(): Promise<void> {
    try {
      forgetScenes(await deps.resetScenes!());
      sceneOf = null;
    } catch (e) {
      deps.log?.(`[model3d] could not empty the scenes: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const models = (g: Model3dGallery): Model3dModel[] => g.store.models();
  const emitModels = (g: Model3dGallery): void => deps.emit({ type: "models", productionId: g.productionId, models: models(g) });
  /** A run for another surface (Mograph Suite), while it runs: the suite shows it, and it holds the suite. */
  let external: Model3dExternal | null = null;
  /** The agent of the request that is running (the suite's own or a run's): what Stop stops. */
  let running: Agent | null = null;
  /** Runs waiting for the suite to be free. */
  const waiters: Array<() => void> = [];
  const setExternal = (next: Model3dExternal | null): void => {
    external = next;
    deps.emit({ type: "external", external: next });
  };
  /** The suite is free again: say so, and let the next waiting run in. */
  function release(): void {
    // Settings changed while the request ran: the next one builds the agent again.
    if (stale) {
      agent = null;
      stale = false;
    }
    busy = false;
    running = null;
    owner = null;
    deps.emit({ type: "busy", busy: false, owner: null });
    waiters.shift()?.();
  }

  /** The gallery's record of a model (who made it, where it was asked for). Never fails a tool. */
  const note = (g: Model3dGallery, stem: string, made: Omit<Model3dMade, "at">): void => {
    try {
      g.store.record(stem, made);
    } catch (e) {
      deps.log?.(`[model3d] could not keep the gallery's record of ${stem}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /**
   * Tripo's tools for a request on a production's gallery: its jobs counted once each (and in the production's
   * expenses), its Stop, its records (`origin`: a Mograph video).
   */
  function tripoFor(g: Model3dGallery, origin?: Model3dOrigin, progress?: (line: string) => void): Record<string, AgentTool> {
    return (
      deps.tripoTools?.({
        work: g.store.workDir(),
        references: g.store.pictures,
        ...(deps.referencePicture ? { referencePicture: (name: string) => deps.referencePicture!(g.productionId, name) } : {}),
        emitModels: () => emitModels(g),
        jobStarted: (taskId, label) => {
          if (countedTasks.has(taskId)) return;
          countedTasks.add(taskId);
          tripoJobs += 1;
          deps.tripoJob?.(g.productionId, label ?? "job");
        },
        signal: () => aborter.signal,
        made: (stem, op) => note(g, stem, { by: "tripo", op, ...(origin ? { for: origin } : {}) }),
        ...(progress ? { progress } : {}),
      }) ?? {}
    );
  }

  /** The chat agent for a production's conversation: the live one when it was built for this production and mode. */
  function ensureAgent(g: Model3dGallery, mode: Model3dMode, servers: string[], tools: Record<string, AgentTool>, tripo: Record<string, AgentTool>): Agent {
    if (agent && agentMode === mode && agentFor === g.productionId) return agent;
    const next = buildAgent(g, mode, servers, tools, tripo, (ev, self) => {
      if (agent !== self) return;
      if (ev.type === "turn-done" || ev.type === "usage") addUsage(usage, ev.usage);
      if (ev.type === "tool-start") toolCalls += 1;
      const s = g.store.load();
      s.display = applyEvent(s.display, ev as AgentEventIpc);
      // Streaming text comes in many small pieces: write the file at the events that end a step. A failed write is
      // logged, not thrown: core is between a tool call and its result here, and the request saves again at its end.
      if (ev.type !== "text-delta") {
        try {
          g.store.save(s);
        } catch (e) {
          deps.log?.(`[model3d] could not save the conversation: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      deps.emit({ type: "agent", productionId: g.productionId, event: ev as AgentEventIpc });
    });
    const s = g.store.load();
    const said = s.display.flatMap((d) => (d.kind === "user" ? [d.text] : [])).slice(0, -1);
    next.loadHistory(restoreUserMessages(s.history as ChatMessage[], said));
    agent = next;
    agentMode = mode;
    agentFor = g.productionId;
    return next;
  }

  /**
   * An agent for a mode with these tools; `onEvent` hears it. `origin`: whose request (for the gallery's records).
   * `firstForma`: awaited before each Forma call runs (a run takes the scene for itself at its first one).
   */
  function buildAgent(g: Model3dGallery, mode: Model3dMode, servers: string[], tools: Record<string, AgentTool>, tripo: Record<string, AgentTool>, onEvent: (ev: AgentEvent, self: Agent) => void, origin?: Model3dOrigin, firstForma?: () => Promise<void>): Agent {
    const prov = deps.provider();
    if (!prov.apiKey) throw new Error("NO_API_KEY");
    const skill = deps.skill(mode);
    if (!skill) throw new Error(`The 3D skill file for ${mode === "tripo" ? "Tripo" : "Forma"} is missing from this installation.`);
    const work = g.store.workDir();
    const vision = deps.modelHasVision(prov.model);
    const log = (line: string): void => deps.log?.(line);
    const formas = formaServers(tools);
    const extraTools: Record<string, AgentTool> = Object.fromEntries(
      Object.entries(tools).map(([name, tool]) => {
        const [server, op] = [name.slice(0, name.indexOf("__")), name.slice(name.indexOf("__") + 2)];
        const forma = formas.includes(server);
        // Inner to outer: the script sees the rewritten paths; the gallery is told after the script is written.
        const made = (stem: string): void => note(g, stem, { by: "forma", ...(origin ? { for: origin } : {}) });
        // Innermost: the scene is the run's (emptied, its script forgotten) before the call and its script entry.
        const own: AgentTool =
          forma && firstForma
            ? {
                ...tool,
                run: async (args, ws) => {
                  await firstForma();
                  return tool.run(args, ws);
                },
              }
            : tool;
        return [name, seeing(confinedTool(forma ? scripted(own, op, scriptOf(server), log, made) : tool, work, () => emitModels(g)))];
      })
    );
    if (mode === "forma") extraTools.model3d_read_script = readScriptTool(g.store);
    // The app's own Tripo tools save into the gallery themselves; their previews reach a model that can see.
    for (const [name, tool] of Object.entries(tripo)) extraTools[name] = seeing(tool);
    const connected = Object.keys(tripo).length > 0;
    const intro = mode === "tripo" ? tripoIntro(work) : `${surfaceIntro(servers, work)}\n\n${formaTripo(connected)}`;
    // Forma mode with Tripo's tools: the Tripo instructions come with them (Tripo mode's own skill is that file).
    const tripoSkill = mode === "forma" && connected ? deps.skill("tripo") : null;
    const next: Agent = new Agent({
      apiKey: prov.apiKey,
      model: prov.model,
      baseUrl: prov.baseUrl,
      helperModel: prov.helperModel,
      maxIterations: Math.min(prov.maxIterations, 40),
      promptCache: prov.promptCache ?? false,
      compactAtTokens: prov.compactAtTokens,
      visionEnabled: vision,
      surface: { systemPrompt: `${intro}\n\n${skill}${tripoSkill ? `\n\n${tripoSkill}` : ""}` },
      // Where core saves the pictures a tool returns (cascade-images/): app data, not the production's folder.
      workspaceRoot: g.store.scratch,
      extraTools,
      // With the running request's Stop (each request has its own): Stop denies the approval it waits on, and no other.
      requestApproval: (req) => deps.requestApproval(req, aborter.signal),
      onEvent: (ev: AgentEvent) => onEvent(ev, next),
      log: (line) => deps.log?.(`[model3d] ${line}`),
    });
    return next;
  }

  /** The person's pictures of this message, saved where the Tripo tools read them: their names, in order. */
  function keepReferences(g: Model3dGallery, attachments: Attachment[]): string[] {
    const references = g.store.pictures;
    const names: string[] = [];
    for (const [i, a] of attachments.entries()) {
      const m = /^data:image\/(png|jpeg|webp|gif);base64,(.*)$/s.exec(a.dataUrl);
      if (!m) continue;
      const name = `reference-${Date.now()}-${i + 1}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
      try {
        fs.mkdirSync(references, { recursive: true });
        fs.writeFileSync(path.join(references, name), Buffer.from(m[2], "base64"));
        names.push(name);
      } catch (e) {
        deps.log?.(`[model3d] could not keep a reference picture: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return names;
  }

  /** Take the 3D Suite for a production's request: busy, not stopped, and told (every production's suite hears whose). */
  function claim(g: Model3dGallery): void {
    busy = true;
    stopped = false;
    owner = g;
    deps.emit({ type: "busy", busy: true, owner: { productionId: g.productionId, productionName: g.name } });
  }

  /**
   * Wait until the suite is free (the person's request or another run ends), then take it. False: `signal` stopped the
   * wait first; the suite is not taken.
   */
  async function claimWhenFree(g: Model3dGallery, signal?: AbortSignal): Promise<boolean> {
    while (busy && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          signal?.removeEventListener("abort", gone);
          resolve();
        };
        const gone = (): void => {
          const i = waiters.indexOf(wake);
          if (i >= 0) waiters.splice(i, 1);
          resolve();
        };
        waiters.push(wake);
        signal?.addEventListener("abort", gone, { once: true });
      });
    }
    if (signal?.aborted) {
      // Woken, then stopped: the next one waiting gets the free suite instead.
      if (!busy) waiters.shift()?.();
      return false;
    }
    claim(g);
    return true;
  }

  /** A message of a production's 3D Suite chat. */
  /** The person's request; it tells how it ended (its error, or that it was stopped) for Generations. */
  async function send(productionId: string, text: string, attachments: Attachment[] = []): Promise<{ error: string | null; stopped: boolean }> {
    if (busy) throw new Error(BUSY);
    const g = deps.gallery(productionId);
    const store = g.store;
    // Claimed before anything waits: the servers may still be starting, and no second message may slip in.
    claim(g);
    const idle = release;
    let set: McpToolSet;
    const s = store.load();
    // The mode of this message, read once: the toggle is locked while a request runs.
    const mode = modeNow();
    try {
      s.display = [...clearStreaming(s.display), { kind: "user", text, ...(attachments.length ? { attachments } : {}) } satisfies DisplayItem];
      store.save(s);
      await deps.ready?.(mode);
      // Tripo mode models with Tripo alone: the Forma servers are left out (and never started for it).
      set = mode === "tripo" ? { tools: {}, lazy: {} } : deps.mcpTools();
    } catch (e) {
      idle();
      throw e;
    }
    // The Forma scenes hold what another production's chat built: they are emptied, so this production never builds
    // on (or is told of) another one's scene.
    if (mode === "forma" && sceneOf !== null && sceneOf !== productionId && deps.resetScenes) await emptyScenes();
    // The servers (or the settings) changed while this request waited for them: nothing has run on the agent yet, so
    // it is built again now, with the tools of the servers as they are.
    if (stale) {
      agent = null;
      stale = false;
    }
    if (stopped) {
      s.display = [...s.display, { kind: "notice", text: "Stopped." }];
      store.save(s);
      deps.emit({ type: "notice", productionId, text: "Stopped." });
      idle();
      return { error: null, stopped: true };
    }
    const tools = { ...set.tools, ...set.lazy };
    const servers = mcpGroups({ tools, lazy: {} });
    // A new Stop for this request. The Tripo tools ask for the current one: a live agent keeps the tools it was built with.
    aborter = new AbortController();
    const tripo = tripoFor(g);
    const nothing = mode === "tripo" ? (Object.keys(tripo).length ? null : NO_TRIPO) : servers.length ? null : NO_TOOLS;
    if (nothing) {
      // Nothing to model with: say so without spending a model call.
      s.display = [...s.display, { kind: "notice", text: nothing }];
      store.save(s);
      deps.emit({ type: "notice", productionId, text: nothing });
      idle();
      return { error: nothing, stopped: false };
    }
    usage = emptyTally();
    toolCalls = 0;
    tripoJobs = 0;
    const prov = deps.provider();
    const stop = aborter;
    let used: Agent | null = null;
    let failed: string | null = null;
    try {
      used = ensureAgent(g, mode, servers, tools, tripo);
      running = used;
      if (mode === "forma") sceneOf = productionId;
      const scenes = mode === "forma" ? formaServers(tools).map((server) => ({ server, evaluations: scriptOf(server).blocks().length })) : [];
      // The Tripo tools take the person's pictures by name (a picture to model from, a texture reference).
      const kept = Object.keys(tripo).length && attachments.length ? keepReferences(g, attachments) : [];
      const pictures = kept.length ? `\nThe pictures attached to this message are saved for the Tripo tools as: ${kept.join(", ")}.` : "";
      const tagged = deps.tagged?.(productionId, text, deps.modelHasVision(prov.model)) ?? { note: "", pictures: [] };
      const shown = [...attachments, ...tagged.pictures];
      const request = used.send(`${text}${tagged.note ? `\n\n${tagged.note}` : ""}\n\n${sessionState(models(g), scenes)}${pictures}`, shown.length ? shown : undefined);
      // The message is in the history now: save it as unfinished, so it is not lost if the app closes meanwhile.
      const started = used.getHistory();
      const p = store.load();
      p.history = stripImages([...started, ...stopMessages(started)]);
      store.save(p);
      await request;
    } catch (err) {
      const message = err instanceof Error && err.message === "NO_API_KEY" ? deps.missingKeyMessage() : deps.friendlyError(err);
      failed = message;
      const p = store.load();
      p.display = [...clearStreaming(p.display), { kind: "notice", text: message }];
      store.save(p);
      deps.emit({ type: "agent", productionId, event: { type: "error", message } });
    } finally {
      try {
        const p = store.load();
        if (used) p.history = stripImages(used.getHistory());
        p.display = clearStreaming(p.display);
        const base = usage.calls > 0 ? costOf(usage, toolCalls, prov.id, prov.model, deps.modelRates?.(prov.model)) : null;
        // Tripo's jobs are paid in the person's Studio credits: counted beside the model's price, never added to it.
        const cost = base && tripoJobs > 0 ? { ...base, tripoJobs } : base;
        if (cost) {
          // Shown once, in the status line under the composer (not in the conversation too).
          store.addCost(p, cost);
          deps.log?.(`[model3d] request cost: ${model3dCostLine(cost)}`);
        }
        store.save(p);
        // Told after the save: the page reads the conversation again when the request ends.
        if (cost) deps.emit({ type: "cost", productionId, cost });
        emitModels(g);
      } finally {
        release();
      }
    }
    return { error: stop.signal.aborted ? null : failed, stopped: stop.signal.aborted };
  }

  /** The suite's Stop: the request that is running, the person's or a run's. */
  function stop(): void {
    // Before the agent runs (the servers still starting), the request ends when they are up, without a model call.
    if (busy) stopped = true;
    aborter.abort();
    (running ?? agent)?.stop();
  }

  /** The asker's pictures, copied where the Tripo tools read them; their names, and the ones a seeing model is shown. */
  function keepPictures(g: Model3dGallery, files: readonly string[], vision: boolean): { names: string[]; attachments: Attachment[] } {
    const references = g.store.pictures;
    const names: string[] = [];
    const attachments: Attachment[] = [];
    for (const [i, file] of files.entries()) {
      const ext = path.extname(file).slice(1).toLowerCase();
      const mime = MODEL3D_PICTURES[ext];
      if (!mime) continue;
      try {
        const bytes = fs.readFileSync(file);
        const name = `reference-${Date.now()}-${i + 1}.${ext === "jpeg" ? "jpg" : ext}`;
        fs.mkdirSync(references, { recursive: true });
        fs.writeFileSync(path.join(references, name), bytes);
        names.push(name);
        // A picture past what a provider takes whole is still the tools' (by name); the model is told it, not shown it.
        if (vision && bytes.length <= MAX_SHOWN_BYTES) attachments.push({ dataUrl: `data:${mime};base64,${bytes.toString("base64")}`, name: path.basename(file), mime });
      } catch (e) {
        deps.log?.(`[model3d] could not keep a picture for the run: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { names, attachments };
  }

  /**
   * A request of another surface (Mograph Suite), worked on by 3D Suite's agent with the suite's mode (or the
   * engine asked for), skills, tools and gallery, in a context of its own: the suite's conversation neither sees it nor
   * keeps it. It waits for the suite to be free, holds the suite while it runs (the suite shows a bar for it, with Stop), and
   * every model it makes is recorded as made for `from`. Never throws: what went wrong is in the result's text.
   */
  async function runFor(req: Model3dRunRequest): Promise<Model3dRunResult> {
    const prov = deps.provider();
    const tally = emptyTally();
    let calls = 0;
    let jobs = 0;
    const done = (ok: boolean, text: string, made: Model3dModel[] = [], fresh: string[] = []): Model3dRunResult => ({ ok, text, models: made, fresh, usage: tally, toolCalls: calls, tripoJobs: jobs, model: prov.model });
    let g: Model3dGallery;
    try {
      g = deps.gallery(req.productionId);
    } catch (e) {
      return done(false, e instanceof Error ? e.message : String(e));
    }
    const store = g.store;
    if (busy) req.progress?.(WAITING);
    if (!(await claimWhenFree(g, req.signal))) return done(false, "Stopped before 3D Suite started.");
    const mode = req.engine ?? modeNow();
    const from = originWords(req.from);
    const started = Date.now();
    const say = (line: string): void => {
      setExternal({ from, mode, line, started });
      req.progress?.(line);
    };
    say("Starting");
    aborter = new AbortController();
    // The asker's Stop is the suite's Stop for this run.
    const onAbort = (): void => stop();
    req.signal?.addEventListener("abort", onAbort, { once: true });
    tripoJobs = 0;
    const before = new Map(store.files().map((f) => [f.name, f.mtimeMs]));
    let finalText = "";
    let error = "";
    // The suite's Forma scene is not the run's to build on (its script would go into the run's models' scripts): at the
    // run's first Forma call the scenes are emptied, and after the run again, so the suite's next message starts on an
    // empty scene and is told so. A run that never calls Forma leaves the suite's scene as it is.
    let taken: Promise<void> | null = null;
    const takeScene = deps.resetScenes ? (): Promise<void> => (taken ??= emptyScenes()) : undefined;
    try {
      await deps.ready?.(mode);
      if (stopped) return done(false, "Stopped before 3D Suite started.");
      const set = mode === "tripo" ? { tools: {}, lazy: {} } : deps.mcpTools();
      const tools = { ...set.tools, ...set.lazy };
      const servers = mcpGroups({ tools, lazy: {} });
      const tripo = tripoFor(g, req.from, say);
      const signedIn = Object.keys(tripo).length > 0;
      const nothing = mode === "tripo" ? (signedIn ? null : NO_TRIPO_FOR) : servers.length ? null : NO_TOOLS;
      if (nothing) return done(false, nothing);
      const run = buildAgent(
        g,
        mode,
        servers,
        tools,
        tripo,
        (ev) => {
          if (ev.type === "turn-done" || ev.type === "usage") addUsage(tally, ev.usage);
          if (ev.type === "tool-start") {
            calls += 1;
            say(toolWords(ev.call.name));
          }
          if (ev.type === "agent-done") finalText = ev.finalText;
          if (ev.type === "error") error = ev.message;
        },
        req.from,
        takeScene
      );
      running = run;
      // The scene the run builds on: empty (it is emptied at the run's first Forma call), or the suite's when it cannot be.
      const scenes = mode === "forma" ? formaServers(tools).map((server) => ({ server, evaluations: takeScene ? 0 : scriptOf(server).blocks().length })) : [];
      const kept = req.pictures?.length ? keepPictures(g, req.pictures, deps.modelHasVision(prov.model)) : { names: [], attachments: [] };
      const asked = runMessage(req, signedIn, kept.names);
      await run.send(`${asked}\n\n${sessionState(models(g), scenes)}`, kept.attachments.length ? kept.attachments : undefined);
    } catch (e) {
      error = e instanceof Error && e.message === "NO_API_KEY" ? deps.missingKeyMessage() : deps.friendlyError(e);
    } finally {
      jobs = tripoJobs;
      req.signal?.removeEventListener("abort", onAbort);
      // Still holding the suite: the run's scene is emptied before the suite's next message can build on it.
      if (taken) {
        await taken;
        await emptyScenes();
      }
      setExternal(null);
      emitModels(g);
      release();
    }
    const fresh = new Set(store.files().flatMap((f) => (before.has(f.name) && before.get(f.name)! >= f.mtimeMs ? [] : [f.name])));
    const made = models(g).filter((m) => m.files.some((f) => fresh.has(f.name)));
    if (error) return done(false, made.length ? `${error} (before it stopped, it saved ${made.map((m) => m.stem).join(", ")} in the gallery)` : error, made, [...fresh]);
    return done(true, finalText || "3D Suite finished without a word.", made, [...fresh]);
  }

  return {
    isBusy: (): boolean => busy,
    /** The production whose request holds the 3D Suite now, or null. */
    owner: (): Model3dOwner | null => (owner ? { productionId: owner.productionId, productionName: owner.name } : null),
    /** The production whose chat built what the Forma scenes hold, or null. */
    sceneOf: (): string | null => sceneOf,
    send,
    runFor,
    /** The request of another surface running now, or null (for the page's first view). */
    external: (): Model3dExternal | null => external,
    /** A production's gallery, newest first. */
    models: (productionId: string): Model3dModel[] => models(deps.gallery(productionId)),
    stop,
    /** A new conversation for a production. The files stay. */
    clear(productionId: string): void {
      if (busy) throw new Error(BUSY);
      const { store } = deps.gallery(productionId);
      if (agentFor === productionId) agent = null;
      store.save({ display: [], history: [], costs: store.load().costs });
    },
    /** These servers' scenes are empty now (all when none are named): their scripts start again, and the scenes are nobody's. */
    forgetScenes(servers?: readonly string[]): void {
      forgetScenes(servers);
      if (!servers) sceneOf = null;
    },
    /** Forget the live agent (model, key, skills or the 3D servers changed). The conversation is on disk. */
    reset(): void {
      if (busy) stale = true;
      else agent = null;
    },
  };
}

export type Model3dSession = ReturnType<typeof createModel3dSession>;

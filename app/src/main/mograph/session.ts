/**
 * The Mograph Assistant's agent: one `Agent` per open project, with its own
 * instructions (the mograph skill), its own tools and its own event stream. It
 * shares nothing with the Chat agents except the provider layer: the model,
 * key and endpoint come from the same Settings the model picker writes.
 *
 * After every request it reports what the request cost (tokens, and dollars
 * when the provider prices them) together with the fix passes used.
 */
import { APP_CONTEXT_MARK, Agent, TOOL_IMAGES_TEXT, restoreUserMessages, stopMessages, type AgentEvent, type AgentTool, type ApprovalDecision, type ApprovalRequest, type Attachment, type ChatMessage, type SkillMeta, type Usage } from "@core";
import type { AgentEventIpc, DisplayItem } from "../../shared/ipc.js";
import { applyEvent, clearStreaming } from "../../shared/chat-events.js";
import type { RenderReport } from "../../shared/mograph/check.js";
import { describeSpec, type MographSpec } from "../../shared/mograph/spec.js";
import { approvalMessage, approvalScope, boardToBuild, describeStoryboard, needsStoryboard, shotPrints, skillsReadIn, type MographStoryboard, type StoryboardApproval } from "../../shared/mograph/storyboard.js";
import { MAX_FIX_PASSES, imageCost, tripoCost, type GenerationCost, type MographAsset, type MographEvent } from "../../shared/mograph/types.js";
import { madeByWords, type Model3dMode, type Model3dModel } from "../../shared/model3d.js";
import { addUsage as addToTally, emptyTally, estimateUsd, promptTokens, sumTallies, type UsageTally } from "../../shared/usage.js";
import { lazyGroupNotes, mcpGroups, type McpToolSet } from "../mcp-tools.js";
import type { Model3dRunRequest, Model3dRunResult } from "../model3d/session.js";
import * as store from "./store.js";
import { fixPassesUsed, makeMographTools, newGenerationState, type GenerationState, type ImageRequest, type MadeImage, type Model3dToolHost, type MographToolHost } from "./tools.js";

export interface MographSessionDeps {
  provider(): { id: string; apiKey: string | null; model: string; baseUrl: string; helperModel: string; maxIterations: number; promptCache?: { ttl: "1h" | "5m" } | false; compactAtTokens?: number };
  modelHasVision(model: string): boolean;
  modelRates?(model: string): { input: number | null; output: number } | null;
  /** `signal`: the project's Stop for the request that asks; once it stops, this approval is denied (no other project's). */
  requestApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision>;
  /** The tools of the MCP servers the user lets this assistant use, split by "On demand" as Chat's are. */
  mcpTools?(): McpToolSet;
  /** Add a file from the project's working folder to its assets, as a drag-in does; the assets it added. */
  importFile?(projectId: string, file: string): Promise<MographAsset[]>;
  /**
   * The production references a message tags (`@[Logo]`), brought into the video: what the agent is told of them, and
   * the pictures a seeing model is shown. Never throws.
   */
  tagged?(projectId: string, text: string, vision: boolean): Promise<{ note: string; pictures: Attachment[] }>;
  emit(projectId: string, event: MographEvent): void;
  /** The mograph skill: its instructions, how it is listed, and the tool that loads its reference files. */
  skill(): { instructions: string; metas: SkillMeta[]; readTool: AgentTool | null };
  listAssets(projectId: string): MographAsset[];
  renderCheck(projectId: string, spec: MographSpec, wantImages: boolean): Promise<{ report: RenderReport; images: string[] }>;
  captureUrl?: (projectId: string, args: Parameters<NonNullable<MographToolHost["captureUrl"]>>[0]) => Promise<MographAsset>;
  captureScreen?: (projectId: string, name: string) => Promise<MographAsset>;
  viewAsset?: (projectId: string, rel: string, atMs: number, longEdge?: number) => Promise<{ dataUrl: string; scale: number } | null>;
  /** The user's art generator: what it is called, whether it can be used right now, and making images with it. */
  art?: { status(): { name: string; ready: boolean }; generate(projectId: string, requests: ImageRequest[], model: string | undefined, stop: AbortSignal): Promise<MadeImage[]> };
  missingKeyMessage(): string;
  /** Called with a failure to make a friendly sentence of it. */
  friendlyError(e: unknown): string;
  /** The app log: what each request sends the model, and what compaction did (counts, never text). */
  log?(line: string): void;
  /** The 3D Assistant, once it is registered (null before): model3d_make and mograph_add_model. Absent: no 3D tools. */
  model3d?(): Model3dLink | null;
  /** Add a model file to a project's assets, as a drop on the Assets tab does: the asset's path. */
  addModelFile?(projectId: string, abs: string): Promise<string>;
}

/** The 3D Assistant as the Mograph Assistant reaches it (main/model3d/register.ts). */
export interface Model3dLink {
  runFor(req: Model3dRunRequest): Promise<Model3dRunResult>;
  /** A production's gallery, newest first. */
  models(productionId: string): Model3dModel[];
  /** A file of a production's gallery by its bare name, as an absolute path, or null. */
  fileInWork(productionId: string, name: string): string | null;
  /** The 3D tab's toggle, and whether Tripo Studio is signed in there. */
  status(): { mode: Model3dMode; tripo: boolean };
}

/**
 * What the agent is told about the 3D Assistant with each message: who builds by default, whether Tripo can be used,
 * and the gallery's newest models (for mograph_add_model).
 */
export function model3dState(status: { mode: Model3dMode; tripo: boolean }, gallery: readonly Model3dModel[], projectId: string): string {
  const who =
    status.mode === "tripo"
      ? `the 3D tab's toggle is on Tripo, so Tripo Studio makes it${status.tripo ? "" : ", but Tripo Studio is not signed in (the 3D tab's \"Sign in to Tripo\" button): ask for engine \"forma\" or tell the user"}`
      : `the 3D tab's toggle is on Forma, so Forma builds new shapes; ${status.tripo ? "Tripo Studio is signed in (textures, rigging, animation, or a model the user asks Tripo for)" : "Tripo Studio is not signed in, so no textures, rigging or Tripo models (the 3D tab's \"Sign in to Tripo\" button)"}`;
  const models = gallery.filter((m) => m.files.some((f) => f.ext === "glb")).slice(0, 12);
  const list = models.map((m) => `${m.stem}${m.made ? ` (${madeByWords(m.made)}${m.made.for?.projectId === projectId ? ", made for this project" : ""})` : ""}`);
  return `3D Assistant (model3d_make): ${who}. 3D gallery (mograph_add_model), newest first: ${list.length ? list.join(", ") : "empty"}.`;
}

/**
 * The surface skills folder as the Mograph agent gets it: the mograph skill's body is its instructions, and every
 * other skill there (the motion skills) is listed in its system prompt. Its read_skill reads the whole folder.
 */
export function surfaceSkill(
  dir: string,
  io: { loadSkillBody(dir: string): string | null; loadSkills(dir: string): SkillMeta[]; makeReadSkillTool(dir: string): AgentTool },
): ReturnType<MographSessionDeps["skill"]> {
  const body = io.loadSkillBody(dir);
  if (!body) throw new Error("The Mograph skill file is missing from this installation.");
  return { instructions: body, metas: io.loadSkills(dir).filter((s) => s.namespace !== undefined || s.name !== "mograph"), readTool: io.makeReadSkillTool(dir) };
}

const ASK_EVERY_TIME = new Set(["mograph_capture_url", "mograph_capture_screen"]);

/** Approve, reorder and discard wait for the request to end: the agent may be proposing a new revision. */
export const BOARD_BUSY = "The assistant is working on this video. Try again when it has finished.";

/** What the page is told after the storyboard changed, or whether the project needs one. */
export const storyboardEvent = (p: store.MographProject): MographEvent => ({ type: "storyboard", storyboard: p.storyboard ?? null, storyboardNeeded: needsStoryboard(p) });

interface Live {
  agent: Agent | null;
  gen: GenerationState;
  busy: boolean;
  /** Settings changed while a request was running: build a new agent once it has finished. */
  stale?: boolean;
  /** The Stop button, for the request that is running: the core agent does not interrupt a tool. */
  stop: AbortController;
  usage: UsageTally;
  /** The project's working folder, when the agent has tools of MCP servers (they save files there). */
  work?: string;
  /** What the 3D Assistant is doing for this request (the status row), for a project opened meanwhile. */
  progress?: string | null;
}

const SURFACE_ROLE = `You are the Mograph Assistant inside Cascade, a desktop app. You make motion-graphics and software demo videos by writing a timeline spec: a JSON document that the app renders to HTML, lets an artist fine-tune in a visual timeline editor, and records to video.`;

const SURFACE_INTRO = `${SURFACE_ROLE}

You work only through the mograph_* tools. You cannot write files or run code, and you never output JavaScript: all motion is keyframes in the spec. Always call a tool to change the video; do not paste a spec into the chat instead.`;

/**
 * The opening of the agent's instructions. With no MCP server it is the same as it always was (it opens the cached
 * part of every request); with some, it says what their tools are for and how what they make reaches the video.
 * `servers`: by their tools' prefix; `onRequest`: those the user must name first ("On demand").
 */
export function surfaceIntro(servers: readonly string[], onRequest: readonly string[] = []): string {
  if (!servers.length) return SURFACE_INTRO;
  const named = servers.map((s) => (onRequest.includes(s) ? `${s} (only once the user asks for it by name)` : s)).join(", ");
  return `${SURFACE_ROLE}

You change the video only through the mograph_* tools. You have no tool of your own that writes files or runs code, and you never output JavaScript: all motion is keyframes in the spec. Always call a tool to change the video; do not paste a spec into the chat instead.

The user has also given you the tools of these MCP servers: ${named}. A tool's name starts with its server's name and two underscores (${servers[0]}__...), and each call asks the user first. They work in other programs, not on the video. A file one of them makes reaches the video only through the project's working folder (its path comes with each message): have the program save the file there, then add it to the project's assets with mograph_import_file. A 3D model goes in as glTF binary (.glb) without Draco or Meshopt compression; a picture as .png or .jpg. Pictures a tool returns are saved in the working folder too.`;
}

/** An MCP tool whose pictures (a view of the scene built in Blender) reach the model as well as the chat. Core sends them only to a model that can see. */
function seeing(tools: Record<string, AgentTool>): Record<string, AgentTool> {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      {
        ...tool,
        run: async (args, ws) => {
          const out = await tool.run(args, ws);
          if (typeof out === "string") return out;
          // Saved pictures come as data URLs; addresses found in the text are only for the chat.
          const pictures = (out.images ?? []).filter((src) => src.startsWith("data:image/"));
          return pictures.length ? { ...out, modelImages: [...(out.modelImages ?? []), ...pictures] } : out;
        },
      } satisfies AgentTool,
    ])
  );
}


/** Images must not pile up in the saved history: keep the words, drop the pixels. */
export function stripImages(history: ChatMessage[]): ChatMessage[] {
  return history.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const parts = m.content.filter((p) => (p as { type?: string }).type !== "image_url");
    const dropped = m.content.length - parts.length;
    // The tools' pictures (render screenshots) come back in a message of their own; the person's carry the pictures its tags named.
    const first = m.content.find((p) => (p as { type?: string }).type === "text") as { text?: string } | undefined;
    const what = first?.text === TOOL_IMAGES_TEXT ? "render screenshot" : "tagged picture";
    return dropped ? { ...m, content: [...parts, { type: "text" as const, text: `[${dropped} ${what}${dropped === 1 ? "" : "s"} shown earlier, not kept]` }] } : m;
  }) as ChatMessage[];
}

/** Add one model call's usage to the running total for a request (the shared tally, as Chat's readout). */
export function addUsage(total: UsageTally, usage: Usage): void {
  addToTally(total, usage);
}

export function costOf(total: UsageTally, gen: GenerationState, provider: string, model: string, rates?: { input: number | null; output: number } | null, artGenerator = "the art generator"): GenerationCost {
  // No charge reported: price the tokens from the model's listed rates and say it is an estimate.
  const estimate = estimateUsd(total, rates);
  return {
    at: new Date().toISOString(),
    provider,
    model,
    modelCalls: total.calls,
    inputTokens: promptTokens(total),
    outputTokens: total.output,
    cachedTokens: total.cacheRead,
    ...(total.cacheWrite ? { cacheWriteTokens: total.cacheWrite } : {}),
    ...(total.hasCost ? { costUsd: Math.round(total.costUsd * 1e6) / 1e6 } : estimate !== null ? { costUsd: Math.round(estimate * 1e6) / 1e6, estimated: true } : {}),
    ...(total.credits > 0 ? { credits: total.credits } : {}),
    ...(gen.imagesMade > 0 ? { images: { count: gen.imagesMade, by: artGenerator, ...(gen.imagesPriced === gen.imagesMade ? { credits: gen.imageCredits } : {}) } } : {}),
    ...(gen.tripoJobs > 0 ? { tripoJobs: gen.tripoJobs } : {}),
    fixPasses: fixPassesUsed(gen),
    issuesLeft: gen.lastIssues.length,
  };
}

/** One line a person can read: what the request cost. */
export function formatCost(c: GenerationCost): string {
  const n = (v: number) => v.toLocaleString("en-US");
  const usd = c.costUsd !== undefined ? `$${c.costUsd < 0.01 ? c.costUsd.toFixed(4) : c.costUsd.toFixed(2)}` : null;
  const money = usd ? (c.estimated ? `about ${usd} (estimated from list prices)` : usd) : c.credits ? `${n(c.credits)} credits` : "price not reported by this provider";
  const fromCache = [c.cachedTokens ? `${n(c.cachedTokens)} from cache` : "", c.cacheWriteTokens ? `${n(c.cacheWriteTokens)} written to cache` : ""].filter(Boolean);
  const cached = fromCache.length ? ` (${fromCache.join(", ")})` : "";
  return `${money}${imageCost(c)}${tripoCost(c)} · ${n(c.inputTokens)} tokens in${cached}, ${n(c.outputTokens)} out · ${c.modelCalls} model call${c.modelCalls === 1 ? "" : "s"} · ${c.fixPasses} of ${MAX_FIX_PASSES} fix passes · ${c.model}`;
}

export function createMographSessions(deps: MographSessionDeps) {
  const live = new Map<string, Live>();
  const entry = (id: string): Live => live.get(id) ?? live.set(id, { agent: null, gen: newGenerationState(), busy: false, stop: new AbortController(), usage: emptyTally() }).get(id)!;

  /**
   * The 3D Assistant for this project's agent. A request runs with the request's Stop, its steps on the status line,
   * and what it cost (model calls, Tripo jobs) counted in this request's cost line.
   */
  function model3dHost(projectId: string): Model3dToolHost {
    const link = (): Model3dLink => {
      const l = deps.model3d?.();
      if (!l) throw new Error("The 3D Assistant is not ready yet.");
      return l;
    };
    const say = (text: string | null): void => {
      entry(projectId).progress = text;
      deps.emit(projectId, { type: "progress", text });
    };
    return {
      make: async (req) => {
        const e = entry(projectId);
        try {
          const r = await link().runFor({
            ...req,
            // The video's production: the model lands in its gallery.
            productionId: store.loadProject(projectId).productionId,
            pictures: req.pictures?.flatMap((rel) => store.assetAbs(projectId, rel) ?? []),
            from: { projectId, projectName: store.loadProject(projectId).title },
            signal: e.stop.signal,
            progress: (line) => say(`3D Assistant · ${line}`),
          });
          e.usage = sumTallies(e.usage, r.usage);
          e.gen.tripoJobs += r.tripoJobs;
          return r;
        } finally {
          say(null);
        }
      },
      gallery: () => deps.model3d?.()?.models(store.loadProject(projectId).productionId) ?? [],
      add: async (stem) => {
        const abs = link().fileInWork(store.loadProject(projectId).productionId, `${stem}.glb`);
        if (!abs) throw new Error(`${stem}.glb is not in this production's 3D Suite gallery.`);
        if (!deps.addModelFile) throw new Error("Models cannot be added to this project here.");
        const rel = await deps.addModelFile(projectId, abs);
        const asset = deps.listAssets(projectId).find((a) => a.rel === rel);
        if (!asset) throw new Error(`${stem}.glb was not added to the project.`);
        return asset;
      },
    };
  }

  /** `work`: the project's working folder, when the agent has tools of MCP servers (then it can import from it). */
  function toolHost(projectId: string, work?: string): MographToolHost {
    return {
      ...(deps.model3d ? { model3d: model3dHost(projectId) } : {}),
      ...(work && deps.importFile ? { importFile: (file: string) => deps.importFile!(projectId, file) } : {}),
      getSpec: () => store.loadProject(projectId).spec,
      commitSpec: (spec, label) => {
        const p = store.commitSpec(store.loadProject(projectId), spec, "agent", label);
        deps.emit(projectId, { type: "spec", rev: p.rev, spec: p.spec, source: "agent", versions: store.versionMetas(p) });
      },
      listAssets: () => deps.listAssets(projectId),
      renderCheck: (spec, wantImages) => deps.renderCheck(projectId, spec, wantImages),
      onCheck: (pass, issues) => deps.emit(projectId, { type: "check", pass, maxFixPasses: MAX_FIX_PASSES, issues }),
      ...(deps.viewAsset ? { viewAsset: (rel: string, atMs: number, longEdge?: number) => deps.viewAsset!(projectId, rel, atMs, longEdge) } : {}),
      ...(deps.art
        ? {
            generateImages: (requests: ImageRequest[], model?: string) => deps.art!.generate(projectId, requests, model, entry(projectId).stop.signal),
            assetUrl: (rel: string) => `${store.assetBaseFor(projectId)}${encodeURIComponent(rel)}`,
            mayShare: async (files: string[]) => {
              const { name } = deps.art!.status();
              const what = files.length === 1 ? "this file" : `these ${files.length} files`;
              return (await deps.requestApproval({ tool: "mograph_generate_images", summary: `Send ${what} of yours to ${name}, as an example for new images`, detail: files.join("\n") }, entry(projectId).stop.signal)) !== "deny";
            },
          }
        : {}),
      ...(deps.captureUrl ? { captureUrl: (args) => deps.captureUrl!(projectId, args).then((a) => (deps.emit(projectId, { type: "assets", assets: deps.listAssets(projectId) }), a)) } : {}),
      ...(deps.captureScreen ? { captureScreen: (name) => deps.captureScreen!(projectId, name).then((a) => (deps.emit(projectId, { type: "assets", assets: deps.listAssets(projectId) }), a)) } : {}),
      storyboard: {
        get: () => store.loadProject(projectId).storyboard ?? null,
        needs: () => needsStoryboard(store.loadProject(projectId)),
        // From the saved chat: every request's read_skill cards, kept across restarts (each card is saved as its result arrives).
        skillsRead: () => skillsReadIn(store.loadProject(projectId).display),
        // Saved and shown at once; the request then ends and the user approves it in the Storyboard tab.
        propose: (draft) => {
          const p = store.loadProject(projectId);
          const board = store.proposeStoryboard(p, draft, "agent");
          deps.emit(projectId, storyboardEvent(p));
          return board;
        },
        // A write that builds to the approved board is being saved: the video is built to no board until one passes.
        building: () => {
          const p = store.loadProject(projectId);
          if (!p.storyboard?.built) return;
          store.clearBuilt(p);
          deps.emit(projectId, storyboardEvent(p));
        },
        // A write passed the board checks: from now on a change is measured against the board.
        built: (board) => {
          const p = store.loadProject(projectId);
          if (!p.storyboard) return;
          const was = p.storyboard.built;
          store.markBuilt(p, board);
          if (p.storyboard.built !== was) deps.emit(projectId, storyboardEvent(p));
        },
      },
    };
  }

  function ensureAgent(projectId: string, e: Live): Agent {
    if (e.agent) return e.agent;
    const prov = deps.provider();
    if (!prov.apiKey) throw new Error("NO_API_KEY");
    const skill = deps.skill();
    const vision = deps.modelHasVision(prov.model);
    // The user's MCP servers switched on for this assistant (Settings > MCP servers): their tools save files in the
    // project's working folder, and only mograph_import_file brings one into the video.
    const mcp = deps.mcpTools?.() ?? { tools: {}, lazy: {} };
    const servers = mcpGroups(mcp);
    e.work = servers.length ? store.workDir(projectId) : undefined;
    const extraTools: Record<string, AgentTool> = makeMographTools(toolHost(projectId, e.work), () => e.gen, { vision });
    if (skill.readTool) extraTools.read_skill = skill.readTool;
    Object.assign(extraTools, seeing(mcp.tools));
    const lazyTools = seeing(mcp.lazy);
    const agent: Agent = new Agent({
      apiKey: prov.apiKey,
      model: prov.model,
      baseUrl: prov.baseUrl,
      helperModel: prov.helperModel,
      maxIterations: Math.min(prov.maxIterations, 60),
      // The skill's instructions open every request: cached for an hour, they cost a tenth on each later one.
      promptCache: prov.promptCache ?? false,
      compactAtTokens: prov.compactAtTokens,
      visionEnabled: vision,
      surface: { systemPrompt: `${surfaceIntro(servers, mcpGroups({ tools: {}, lazy: mcp.lazy }))}\n\n${skill.instructions}` },
      skills: skill.metas,
      // Where an MCP tool saves what it returns (pictures): the working folder. No other tool reads it.
      ...(e.work ? { workspaceRoot: e.work } : {}),
      extraTools,
      ...(Object.keys(lazyTools).length ? { lazyTools, lazyGroupNotes: lazyGroupNotes(lazyTools) } : {}),
      // A capture is approved one at a time. A grant "for the session" is by tool
      // name, so it would let the model open any further address (or take any
      // further screenshot) without the user seeing which.
      requestApproval: async (req) => {
        // With this request's Stop (a new one each request): Stop denies the approval it waits on, no other project's.
        const decision = await deps.requestApproval(req, entry(projectId).stop.signal);
        return ASK_EVERY_TIME.has(req.tool) && decision !== "deny" ? "allow" : decision;
      },
      onEvent: (ev: AgentEvent) => {
        if (e.agent !== agent) return;
        // Every call counts: the agent's own and the one that writes compaction notes.
        if (ev.type === "turn-done" || ev.type === "usage") addUsage(e.usage, ev.usage);
        const project = store.loadProject(projectId);
        project.display = applyEvent(project.display, ev as AgentEventIpc);
        // Streaming text arrives in many small pieces: keep those in memory
        // (the store's cache) and write the file at the events that end a step.
        if (ev.type !== "text-delta") store.saveProject(project);
        deps.emit(projectId, { type: "agent", event: ev as AgentEventIpc });
      },
      log: (line) => deps.log?.(`[mograph ${projectId}] ${line}`),
    });
    const project = store.loadProject(projectId);
    // A history compacted before 2026-12-04 lost the user's earlier messages (the brief among them): the chat
    // still has them. (The last message in the chat is the one being sent.)
    const said = project.display.flatMap((d) => (d.kind === "user" ? [d.text] : [])).slice(0, -1);
    const history = restoreUserMessages(project.history as ChatMessage[], said);
    if (history !== project.history) deps.log?.(`[mograph ${projectId}] gave the history back the user's messages an earlier compaction removed`);
    agent.loadHistory(history);
    e.agent = agent;
    return agent;
  }

  /** What the model is told about the project with each message (it changes between messages). */
  function projectState(projectId: string): string {
    const p = store.loadProject(projectId);
    const last = p.versions[p.versions.length - 1];
    const edited = !!last && JSON.stringify(last.spec) !== JSON.stringify(p.spec);
    const all = deps.listAssets(projectId);
    const assets = all.filter((a) => a.kind === "image");
    const clips = all.filter((a) => a.kind === "video");
    const models = all.filter((a) => a.kind === "model");
    const lotties = all.filter((a) => a.kind === "lottie");
    const art = deps.art?.status();
    const m3 = deps.model3d?.();
    return [
      // Core knows this line: compaction keeps it with the newest message only, where it is current.
      APP_CONTEXT_MARK,
      `Current spec: ${describeSpec(p.spec).replace(/\n/g, "; ")}`,
      p.versions.length === 0 ? "No video has been generated in this project yet (the spec is a starter title card)." : edited ? "The artist has edited the spec since your last version: call mograph_get_spec before changing it, and keep their edits." : "The spec is your last version, unchanged.",
      ...describeStoryboard(p.storyboard ?? null, needsStoryboard(p)),
      assets.length ? `Image assets: ${assets.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}`).join(", ")}` : "Image assets: none.",
      ...(clips.length ? [`Video assets: ${clips.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}${a.durationMs ? ` ${a.durationMs} ms` : ""}`).join(", ")}`] : []),
      ...(models.length ? [`3D model assets: ${models.map((a) => a.rel).join(", ")}`] : []),
      ...(lotties.length ? [`Lottie animation assets: ${lotties.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}${a.durationMs ? ` ${a.durationMs} ms` : ""}`).join(", ")}`] : []),
      ...(live.get(projectId)?.work ? [`Working folder (for files from other programs, added with mograph_import_file): ${live.get(projectId)!.work}`] : []),
      ...(art ? [art.ready ? `Art generator: ${art.name}, ready to make images. Photos and other scene pictures that are missing: make them yourself, do not ask the user for them.` : `Art generator: ${art.name} is not connected, so no images can be generated.`] : []),
      ...(p.imageJobs.length ? [`Images still being made (they will appear in the assets by themselves): ${p.imageJobs.map((j) => j.name).join(", ")}`] : []),
      ...(m3 ? [model3dState(m3.status(), m3.models(p.productionId), projectId)] : []),
    ].join("\n");
  }

  /**
   * One request to the agent. A request that has an approved change still to
   * build (from Approve, Build it or the chat alike) keeps the shots the change
   * leaves alone as they are at its start, so a write that alters them is
   * reported. With the video built to no board, everything is built and
   * nothing is held.
   */
  async function send(projectId: string, text: string): Promise<void> {
    const e = entry(projectId);
    if (e.busy) throw new Error("The Mograph Assistant is still working on the last request.");
    const project = store.loadProject(projectId);
    const userItem: DisplayItem = { kind: "user", text };
    project.display = [...clearStreaming(project.display), userItem];
    store.saveProject(project);
    e.busy = true;
    e.gen = newGenerationState();
    const scope = boardToBuild(project.storyboard) ? approvalScope(project.storyboard) : undefined;
    if (scope) e.gen.scope = { shots: scope, prints: shotPrints(project.spec, scope) };
    e.stop = new AbortController();
    e.usage = emptyTally();
    deps.emit(projectId, { type: "busy", busy: true });
    const prov = deps.provider();
    let agent: Agent | null = null;
    try {
      agent = ensureAgent(projectId, e);
      // The references the message tags are in the video's assets before the agent hears of them (and of the assets).
      const tagged = deps.tagged ? await deps.tagged(projectId, text, deps.modelHasVision(prov.model)) : { note: "", pictures: [] };
      const request = agent.send(`${text}${tagged.note ? `\n\n${tagged.note}` : ""}\n\n${projectState(projectId)}`, tagged.pictures.length ? tagged.pictures : undefined);
      // The message is in the history now: save it, so it is not lost if the app closes during the request. Saved
      // as unfinished (replaced when the request ends), so that is how it reads if the app does close.
      const p = store.loadProject(projectId);
      const started = agent.getHistory();
      p.history = stripImages([...started, ...stopMessages(started)]);
      store.saveProject(p);
      await request;
    } catch (err) {
      const message = err instanceof Error && err.message === "NO_API_KEY" ? deps.missingKeyMessage() : deps.friendlyError(err);
      const p = store.loadProject(projectId);
      p.display = [...clearStreaming(p.display), { kind: "notice", text: message }];
      store.saveProject(p);
      deps.emit(projectId, { type: "agent", event: { type: "error", message } });
    } finally {
      try {
        const p = store.loadProject(projectId);
        if (agent) p.history = stripImages(agent.getHistory());
        p.display = clearStreaming(p.display);
        if (e.usage.calls > 0) {
          const cost = costOf(e.usage, e.gen, prov.id, prov.model, deps.modelRates?.(prov.model), deps.art?.status().name);
          store.addCost(p, cost);
          // An ordinary message, not a notice: notices are styled as errors.
          p.display = [...p.display, { kind: "assistant", text: `Generation cost: ${formatCost(cost)}` }];
          store.saveProject(p);
          deps.emit(projectId, { type: "cost", cost });
        } else {
          store.saveProject(p);
        }
      } finally {
        // Whatever happened above (a file that could not be written), the
        // project must not stay locked as "busy" until the app restarts.
        if (e.stale) {
          e.agent = null;
          e.stale = false;
        }
        e.busy = false;
        deps.emit(projectId, { type: "busy", busy: false });
      }
    }
  }

  /** The project, when no request is running on it. */
  function idle(projectId: string): store.MographProject {
    if (live.get(projectId)?.busy) throw new Error(BOARD_BUSY);
    return store.loadProject(projectId);
  }

  return {
    isBusy: (projectId: string): boolean => live.get(projectId)?.busy === true,
    anyBusy: (): boolean => [...live.values()].some((e) => e.busy),
    /** The status row's line while the 3D Assistant works for this project's request (null: none). */
    progress: (projectId: string): string | null => live.get(projectId)?.progress ?? null,
    send,

    /**
     * The user pressed Approve on revision `rev`. The app writes the message
     * (from the board as it was before this approval) and sends it as the
     * user's, which starts the build request. Never a tool approval: the
     * proposing request has ended, so nothing waits in between.
     */
    approveStoryboard(projectId: string, rev: number): StoryboardApproval {
      const p = idle(projectId);
      const was = p.storyboard;
      const sent = was ? approvalMessage(was) : "";
      const storyboard = store.approveStoryboard(p, rev);
      deps.emit(projectId, storyboardEvent(p));
      // (The request keeps the shots a change does not touch as they are: see send.)
      void send(projectId, sent).catch((err) => deps.log?.(`[mograph ${projectId}] approval send failed: ${err instanceof Error ? err.message : String(err)}`));
      return { storyboard, sent };
    },

    /** The artist's new order for the shots of revision `rev`: one new revision, no model call. */
    reorderStoryboard(projectId: string, rev: number, order: readonly string[]): MographStoryboard {
      const p = idle(projectId);
      const storyboard = store.reorderStoryboard(p, rev, order);
      deps.emit(projectId, storyboardEvent(p));
      return storyboard;
    },

    /** Back to the approved storyboard: the change that waits for approval is dropped. */
    discardStoryboardChange(projectId: string): MographStoryboard {
      const p = idle(projectId);
      const storyboard = store.discardStoryboardChange(p);
      deps.emit(projectId, storyboardEvent(p));
      return storyboard;
    },

    stop(projectId: string): void {
      live.get(projectId)?.agent?.stop();
      live.get(projectId)?.stop.abort();
    },

    /** Forget every live agent (model, provider, key or skills changed). Histories are on disk. */
    resetAll(): void {
      for (const e of live.values()) {
        // A running request finishes on the agent it started with; the next one gets a new agent.
        if (e.busy) e.stale = true;
        else e.agent = null;
      }
    },

    forget(projectId: string): void {
      live.get(projectId)?.agent?.stop();
      live.delete(projectId);
    },
  };
}

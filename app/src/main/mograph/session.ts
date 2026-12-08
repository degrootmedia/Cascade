/**
 * Mograph Suite's agent: one `Agent` per open video, with its own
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
import { MAX_FIX_PASSES, type GenerationCost, type MographAsset, type MographEvent } from "../../shared/mograph/types.js";
import { madeByWords, type Model3dMode, type Model3dModel } from "../../shared/model3d.js";
import type { ProductionBrand } from "../../shared/look.js";
import { addUsage as addToTally, emptyTally, estimateUsd, promptTokens, sumTallies, type UsageTally } from "../../shared/usage.js";
import { lazyGroupNotes, mcpGroups, type McpToolSet } from "../mcp-tools.js";
import type { Model3dRunRequest, Model3dRunResult } from "../model3d/session.js";
import { goalForReviser } from "../refine/goal.js";
import * as store from "./store.js";
import { brandState } from "./brand.js";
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
  /** The production's brand (Design's palette, font and styles), told with each message while the video uses it. */
  brand?(productionId: string): ProductionBrand | null;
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
  /** 3D Suite, once it is registered (null before): model3d_make and mograph_add_model. Absent: no 3D tools. */
  model3d?(): Model3dLink | null;
  /** Add a model file to a project's assets, as a drop on the Assets tab does: the asset's path. */
  addModelFile?(projectId: string, abs: string): Promise<string>;
  /** Ask the page to open the refinement loop's setup for a video, pre-filled (never starts one). Absent: no such tool. */
  openRefinement?(projectId: string, o: { brief: string; maxPasses?: number }): void;
}

/**
 * One revision request of a refinement loop (main/refine/backends/mograph.ts): the video's own agent and tools, on
 * the loop's working copy of the spec, never on the video's saved spec.
 */
export interface RefineSendRequest {
  /** The correction request, as the loop wrote it. */
  message: string;
  /** The loop's goal pictures (absolute files): attached when the model can see, and named in the message. */
  pictures?: Array<{ name: string; file: string }>;
  /** The loop's working copy: the tools read and write it. */
  draft: { get(): MographSpec; set(spec: MographSpec, label: string): void };
  /** Shots (folders) that passed and must come out exactly as they are: the request's scope (GenerationState.scope). */
  keep: readonly string[];
  /** The loop's tool gate: every tool the reviser gets goes through it (it counts, refuses and asks on its own cards). */
  wrap(tools: Record<string, AgentTool>): Record<string, AgentTool>;
  /** Each model call's usage, as billed, once (failed calls the provider billed too). */
  onUsage(usage: Usage, model: string): void;
  progress(line: string): void;
  signal: AbortSignal;
}

/** Why a video cannot be changed while a refinement loop holds it. */
export const REFINE_HOLDS = "A refinement loop is working on this video. Stop it in Generations, or wait until it has finished.";
/** The status row's line while a loop holds a video. */
const REFINE_PROGRESS = "A refinement loop is working on a copy of this video.";
/** What the reviser is told besides the request: where its writes go, and what it may not do. */
const REFINE_NOTE = `This request comes from a refinement loop the user started. The spec tools read and write the loop's working copy of the video: the video the user sees changes only when they accept the loop's result. Correct only what the request lists. The storyboard cannot be changed here, and nothing is exported.`;

/** 3D Suite as Mograph Suite reaches it (main/model3d/register.ts). */
export interface Model3dLink {
  runFor(req: Model3dRunRequest): Promise<Model3dRunResult>;
  /** A production's gallery, newest first. */
  models(productionId: string): Model3dModel[];
  /** A file of a production's gallery by its bare name, as an absolute path, or null. */
  fileInWork(productionId: string, name: string): string | null;
  /** 3D Suite's toggle, and whether Tripo Studio is signed in there. */
  status(): { mode: Model3dMode; tripo: boolean };
}

/**
 * What the agent is told about 3D Suite with each message: who builds by default, whether Tripo can be used,
 * and the gallery's newest models (for mograph_add_model).
 */
export function model3dState(status: { mode: Model3dMode; tripo: boolean }, gallery: readonly Model3dModel[], projectId: string): string {
  const who =
    status.mode === "tripo"
      ? `3D Suite's toggle is on Tripo, so Tripo Studio makes it${status.tripo ? "" : ", but Tripo Studio is not signed in (3D Suite's \"Sign in to Tripo\" button): ask for engine \"forma\" or tell the user"}`
      : `3D Suite's toggle is on Forma, so Forma builds new shapes; ${status.tripo ? "Tripo Studio is signed in (textures, rigging, animation, or a model the user asks Tripo for)" : "Tripo Studio is not signed in, so no textures, rigging or Tripo models (3D Suite's \"Sign in to Tripo\" button)"}`;
  const models = gallery.filter((m) => m.files.some((f) => f.ext === "glb")).slice(0, 12);
  const list = models.map((m) => `${m.stem}${m.made ? ` (${madeByWords(m.made)}${m.made.for?.projectId === projectId ? ", made for this video" : ""})` : ""}`);
  return `3D Suite (model3d_make): ${who}. 3D gallery (mograph_add_model), newest first: ${list.length ? list.join(", ") : "empty"}.`;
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
  /** What 3D Suite is doing for this request (the status row), for a video opened meanwhile. */
  progress?: string | null;
  /** A refinement loop holds the video: it counts as busy (no request, no artist save) until the loop lets it go. */
  held?: boolean;
}

const SURFACE_ROLE = `You are the Mograph Suite assistant inside Cascade, a desktop app. You make motion-graphics and software demo videos by writing a timeline spec: a JSON document that the app renders to HTML, lets an artist fine-tune in a visual timeline editor, and records to video.`;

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

The user has also given you the tools of these MCP servers: ${named}. A tool's name starts with its server's name and two underscores (${servers[0]}__...), and each call asks the user first. They work in other programs, not on the video. A file one of them makes reaches the video only through the video's working folder (its path comes with each message): have the program save the file there, then add it to the video's assets with mograph_import_file. A 3D model goes in as glTF binary (.glb) without Draco or Meshopt compression; a picture as .png or .jpg. Pictures a tool returns are saved in the working folder too.`;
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

export function createMographSessions(deps: MographSessionDeps) {
  const live = new Map<string, Live>();
  const entry = (id: string): Live => live.get(id) ?? live.set(id, { agent: null, gen: newGenerationState(), busy: false, stop: new AbortController(), usage: emptyTally() }).get(id)!;

  /**
   * 3D Suite for this video's agent. A request runs with the request's Stop, its steps on the status line,
   * and what it cost (model calls, Tripo jobs) counted in this request's cost line.
   */
  function model3dHost(projectId: string): Model3dToolHost {
    const link = (): Model3dLink => {
      const l = deps.model3d?.();
      if (!l) throw new Error("3D Suite is not ready yet.");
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
            progress: (line) => say(`3D Suite · ${line}`),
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
        if (!deps.addModelFile) throw new Error("Models cannot be added to this video here.");
        const rel = await deps.addModelFile(projectId, abs);
        const asset = deps.listAssets(projectId).find((a) => a.rel === rel);
        if (!asset) throw new Error(`${stem}.glb was not added to the video.`);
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
      ...(deps.openRefinement ? { openRefinement: (o: { brief: string; maxPasses?: number }) => deps.openRefinement!(projectId, o) } : {}),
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

  /**
   * The tools' host for a refinement loop's revision: the loop's working copy instead of the saved spec, the video's
   * assets and renderer, the storyboard read only. No capture of a web page or the screen, no 3D Suite and no files
   * from other programs: a correction works with what the video has. A renderer failure is marked as one, so the
   * loop counts it as the renderer's and not the tool's.
   */
  function draftHost(projectId: string, req: RefineSendRequest): MographToolHost {
    const renderer = (e: unknown): Error => Object.assign(new Error(e instanceof Error ? e.message : String(e)), { refineFailure: "renderer" as const });
    return {
      getSpec: () => req.draft.get(),
      commitSpec: (spec, label) => {
        // After a Stop the loop puts its best back: a tool that finishes later must not write over it.
        if (req.signal.aborted) throw new Error("The refinement loop has stopped: nothing more is saved to its working copy.");
        req.draft.set(spec, label);
        req.progress(`Saved to the loop's working copy (${label.toLowerCase()}).`);
      },
      listAssets: () => deps.listAssets(projectId),
      renderCheck: (spec, wantImages) =>
        deps.renderCheck(projectId, spec, wantImages).catch((e: unknown) => {
          throw renderer(e);
        }),
      onCheck: (_pass, issues) => req.progress(issues.length ? `The render check found ${issues.length} problem${issues.length === 1 ? "" : "s"}.` : "The render check passed."),
      ...(deps.viewAsset ? { viewAsset: (rel: string, atMs: number, longEdge?: number) => deps.viewAsset!(projectId, rel, atMs, longEdge) } : {}),
      ...(deps.art
        ? {
            generateImages: (requests: ImageRequest[], model?: string) => deps.art!.generate(projectId, requests, model, req.signal),
            assetUrl: (rel: string) => `${store.assetBaseFor(projectId)}${encodeURIComponent(rel)}`,
            mayShare: async (files: string[]) => {
              const { name } = deps.art!.status();
              const what = files.length === 1 ? "this file" : `these ${files.length} files`;
              return (await deps.requestApproval({ tool: "mograph_generate_images", summary: `Send ${what} of yours to ${name}, as an example for new images`, detail: files.join("\n") }, req.signal)) !== "deny";
            },
          }
        : {}),
      storyboard: {
        get: () => store.loadProject(projectId).storyboard ?? null,
        // The loop works on a video that exists: no "storyboard first" gate.
        needs: () => false,
        skillsRead: () => skillsReadIn(store.loadProject(projectId).display),
        propose: () => {
          throw new Error("The storyboard cannot be changed during a refinement loop.");
        },
      },
    };
  }

  /** What the reviser is doing, in words, from the tool it called. */
  const REVISER_STEPS: Record<string, string> = {
    mograph_get_spec: "Reading the working copy",
    mograph_list_assets: "Looking at the assets",
    mograph_view_asset: "Looking at an asset",
    mograph_set_spec: "Rewriting the working copy",
    mograph_patch_spec: "Changing the working copy",
    mograph_build_explainer: "Rebuilding the working copy",
    mograph_render_check: "Checking the render",
    mograph_generate_images: "Making images",
  };

  /**
   * One revision of a refinement loop: a new agent (no chat history: the request says everything) with the video's
   * instructions and its tools on the loop's working copy, every tool through the loop's gate. The shots that passed are
   * the request's scope, so a write that changes them is reported to the agent as it is for an approved storyboard
   * change. Usage goes to the loop's meter, never to the video's cost line. A Stop (the loop's signal) ends it and
   * throws: a stopped revision has no result.
   */
  async function refineSend(projectId: string, req: RefineSendRequest): Promise<{ ok: boolean; text: string }> {
    if (!live.get(projectId)?.held) throw new Error("No refinement loop holds this video.");
    req.signal.throwIfAborted();
    const prov = deps.provider();
    if (!prov.apiKey) throw new Error(deps.missingKeyMessage());
    const vision = deps.modelHasVision(prov.model);
    const skill = deps.skill();
    const gen = newGenerationState();
    if (req.keep.length) gen.scope = { shots: [...req.keep], prints: shotPrints(req.draft.get(), req.keep) };
    const own = makeMographTools(draftHost(projectId, req), () => gen, { vision });
    // The board is the user's: a loop corrects the video to it and never proposes another.
    delete own.mograph_propose_storyboard;
    const tools = req.wrap(own);
    let final = "";
    let failed: string | null = null;
    const agent = new Agent({
      apiKey: prov.apiKey,
      model: prov.model,
      baseUrl: prov.baseUrl,
      helperModel: prov.helperModel,
      maxIterations: Math.min(prov.maxIterations, 60),
      promptCache: prov.promptCache ?? false,
      compactAtTokens: prov.compactAtTokens,
      visionEnabled: vision,
      surface: { systemPrompt: `${surfaceIntro([])}\n\n${skill.instructions}\n\n${REFINE_NOTE}` },
      extraTools: tools,
      // Every tool is the gate's, which asks on the loop's own cards: nothing is left for the agent to ask about.
      requestApproval: async () => "deny",
      onEvent: (ev: AgentEvent) => {
        if (ev.type === "turn-done") req.onUsage(ev.usage, ev.model ?? prov.model);
        else if (ev.type === "usage") req.onUsage(ev.usage, ev.model);
        else if (ev.type === "tool-start") req.progress(`${REVISER_STEPS[ev.call.name] ?? `Running ${ev.call.name}`}.`);
        else if (ev.type === "agent-done") final = ev.finalText;
        else if (ev.type === "error") failed = ev.message;
      },
      log: (line) => deps.log?.(`[mograph ${projectId} refine] ${line}`),
    });
    // core's Stop ends the model call, not a tool under way (a render check): the loop's Stop returns now, and the
    // working copy refuses any later write (draftHost).
    let onAbort = (): void => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = (): void => {
        agent.stop();
        reject(req.signal.reason instanceof Error ? req.signal.reason : new Error("Stopped."));
      };
      if (req.signal.aborted) onAbort();
      else req.signal.addEventListener("abort", onAbort, { once: true });
    });
    // The loop's goal pictures go with every revision: shown to a model that can see, named to one that cannot.
    const goal = goalForReviser(req.pictures ?? [], vision);
    const sent = agent.send(`${req.message}${goal.line ? `\n\n${goal.line}` : ""}\n\n${projectState(projectId, req.draft.get())}`, goal.attachments.length ? goal.attachments : undefined);
    sent.catch(() => {});
    aborted.catch(() => {});
    try {
      await Promise.race([sent, aborted]);
    } finally {
      req.signal.removeEventListener("abort", onAbort);
    }
    if (req.signal.aborted) throw req.signal.reason instanceof Error ? req.signal.reason : new Error("Stopped.");
    return failed !== null ? { ok: false, text: failed } : { ok: true, text: final };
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

  /**
   * What the model is told about the project with each message (it changes between messages). `draft`: a refinement
   * loop's working copy, which its tools read and write instead of the saved spec.
   */
  function projectState(projectId: string, draft?: MographSpec): string {
    const p = store.loadProject(projectId);
    const last = p.versions[p.versions.length - 1];
    const edited = !!last && JSON.stringify(last.spec) !== JSON.stringify(p.spec);
    const all = deps.listAssets(projectId);
    const assets = all.filter((a) => a.kind === "image");
    const clips = all.filter((a) => a.kind === "video");
    const models = all.filter((a) => a.kind === "model");
    const lotties = all.filter((a) => a.kind === "lottie");
    const art = deps.art?.status();
    const m3 = draft ? null : deps.model3d?.();
    return [
      // Core knows this line: compaction keeps it with the newest message only, where it is current.
      APP_CONTEXT_MARK,
      `Current spec: ${describeSpec(draft ?? p.spec).replace(/\n/g, "; ")}`,
      draft
        ? "The spec tools read and write the refinement loop's working copy: call mograph_get_spec before changing it."
        : p.versions.length === 0
          ? "No version of this video has been generated yet (the spec is a starter title card)."
          : edited
            ? "The artist has edited the spec since your last version: call mograph_get_spec before changing it, and keep their edits."
            : "The spec is your last version, unchanged.",
      ...describeStoryboard(p.storyboard ?? null, draft ? false : needsStoryboard(p)),
      ...brandState(deps.brand?.(p.productionId) ?? null, !p.brandOff),
      assets.length ? `Image assets: ${assets.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}`).join(", ")}` : "Image assets: none.",
      ...(clips.length ? [`Video assets: ${clips.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}${a.durationMs ? ` ${a.durationMs} ms` : ""}`).join(", ")}`] : []),
      ...(models.length ? [`3D model assets: ${models.map((a) => a.rel).join(", ")}`] : []),
      ...(lotties.length ? [`Lottie animation assets: ${lotties.map((a) => `${a.rel}${a.width ? ` ${a.width}x${a.height}` : ""}${a.durationMs ? ` ${a.durationMs} ms` : ""}`).join(", ")}`] : []),
      ...(!draft && live.get(projectId)?.work ? [`Working folder (for files from other programs, added with mograph_import_file): ${live.get(projectId)!.work}`] : []),
      ...(art
        ? [
            !art.ready
              ? `Art generator: ${art.name} is not connected, so no images can be generated.`
              : draft
                ? `Art generator: ${art.name}. Each image it makes is a paid job: make one only where the request asks for a new picture, and never in place of a screenshot.`
                : `Art generator: ${art.name}, ready to make images. Photos and other scene pictures that are missing: make them yourself, do not ask the user for them.`,
          ]
        : []),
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
  /** A request on the video; it tells how it ended (its error, or that it was stopped) for Generations. */
  async function send(projectId: string, text: string): Promise<{ error: string | null; stopped: boolean }> {
    const e = entry(projectId);
    if (e.busy) throw new Error("Mograph Suite is still working on the last request.");
    if (e.held) throw new Error(REFINE_HOLDS);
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
    const stop = e.stop;
    let agent: Agent | null = null;
    let failed: string | null = null;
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
      failed = message;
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
          // Shown once, in the status line under the composer (not in the conversation too).
          store.addCost(p, cost);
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
    return { error: stop.signal.aborted ? null : failed, stopped: stop.signal.aborted };
  }

  /** The project, when no request is running on it and no refinement loop holds it. */
  function idle(projectId: string): store.MographProject {
    if (live.get(projectId)?.busy) throw new Error(BOARD_BUSY);
    if (live.get(projectId)?.held) throw new Error(REFINE_HOLDS);
    return store.loadProject(projectId);
  }

  /**
   * A refinement loop takes the video: until the returned release runs, the video counts as busy (no request, no
   * artist save, no storyboard change), and its status row says why. Refused while a request runs or another loop
   * holds it. Release is safe to call more than once.
   */
  function hold(projectId: string): () => void {
    const e = entry(projectId);
    if (e.busy) throw new Error("Mograph Suite is working on this video. Try again when it has finished.");
    if (e.held) throw new Error("Another refinement loop is working on this video.");
    e.held = true;
    e.progress = REFINE_PROGRESS;
    deps.emit(projectId, { type: "busy", busy: true });
    deps.emit(projectId, { type: "progress", text: REFINE_PROGRESS });
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const now = live.get(projectId);
      if (!now?.held) return;
      now.held = false;
      now.progress = null;
      deps.emit(projectId, { type: "progress", text: null });
      deps.emit(projectId, { type: "busy", busy: false });
    };
  }

  /**
   * A refinement loop's accepted result, saved the way the agent's writes are: a new version, so Revert goes back.
   * Only while the loop holds the video (no request can run then).
   */
  function commitRefined(projectId: string, spec: MographSpec, label: string): store.MographProject {
    const e = live.get(projectId);
    if (e?.busy) throw new Error("Mograph Suite is working on this video. Try again when it has finished.");
    const p = store.loadProject(projectId);
    const needed = needsStoryboard(p);
    store.commitSpec(p, spec, "agent", label);
    deps.emit(projectId, { type: "spec", rev: p.rev, spec: p.spec, source: "agent", versions: store.versionMetas(p) });
    if (needsStoryboard(p) !== needed) deps.emit(projectId, storyboardEvent(p));
    return p;
  }

  return {
    isBusy: (projectId: string): boolean => live.get(projectId)?.busy === true || live.get(projectId)?.held === true,
    anyBusy: (): boolean => [...live.values()].some((e) => e.busy || e.held === true),
    /** A refinement loop holds the video (it is busy for that reason, not a request). */
    held: (projectId: string): boolean => live.get(projectId)?.held === true,
    /** The status row's line while 3D Suite works for this video's request, or a refinement loop holds it (null: none). */
    progress: (projectId: string): string | null => live.get(projectId)?.progress ?? null,
    send,
    hold,
    refineSend,
    commitRefined,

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

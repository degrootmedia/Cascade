/** Mograph Suite: the documents and events that cross between main and the renderer. */
import type { AgentEventIpc, DisplayItem } from "../ipc.js";
import { tripoJobsWords } from "../model3d.js";
import type { MographSpec } from "./spec.js";
import type { MographStoryboard } from "./storyboard.js";

export interface MographMeta {
  id: string;
  title: string;
  updatedAt: string;
}

export interface MographVersionMeta {
  id: string;
  at: string;
  label: string;
  /** Who made it: the agent, the artist (a saved checkpoint), or a revert. */
  source: "agent" | "artist" | "revert";
}

export interface MographVersion extends MographVersionMeta {
  spec: MographSpec;
}

/** What one request to the agent cost: shown after each generation. */
export interface GenerationCost {
  at: string;
  provider: string;
  model: string;
  /** Calls made to the model for this request. */
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens served from the provider's prompt cache, when it reports them. */
  cachedTokens: number;
  /** Input tokens written to the prompt cache (part of `inputTokens`), when there were any. */
  cacheWriteTokens?: number;
  /** In USD, when the provider's prices are known; otherwise absent. */
  costUsd?: number;
  /** True when `costUsd` was worked out from list prices instead of reported by the provider. */
  estimated?: boolean;
  /** Provider credits, for providers that bill in credits. */
  credits?: number;
  /** Pictures made for this request, the art generator that bills for them and, when it says, the price in its credits (not part of the costs above). */
  images?: { count: number; by: string; credits?: number };
  /** Tripo Studio jobs 3D Suite ran for this request (model3d_make): paid in the user's Tripo Studio credits. */
  tripoJobs?: number;
  /** Spec writes after the first one (0 to 3). */
  fixPasses: number;
  /** Problems the last render check still reported. */
  issuesLeft: number;
}

/** The pictures' part of a cost line: " · 2 images, 24 credits billed by OpenArt". */
export function imageCost({ images }: GenerationCost): string {
  if (!images) return "";
  const credits = images.credits === undefined ? "" : `, ${images.credits.toLocaleString("en-US")} credit${images.credits === 1 ? "" : "s"}`;
  return ` · ${images.count} image${images.count === 1 ? "" : "s"}${credits} billed by ${images.by}`;
}

/** The Tripo jobs' part of a cost line, in 3D Suite's words: " · 1 Tripo job (Tripo Studio credits)". */
export function tripoCost({ tripoJobs }: GenerationCost): string {
  return tripoJobs ? ` · ${tripoJobsWords(tripoJobs)}` : "";
}

/** A file of the production a video can use, as the Assets tab's "From this production" lists it. */
export interface ProductionMediaItem {
  /** What asks for it ("ref:<id>", "model:<stem>", "image:<entry id>"). */
  key: string;
  group: "references" | "models" | "images";
  name: string;
  kind: "image" | "video" | "model";
  /** Its picture, as the production's media host serves it (null: none). */
  thumb: string | null;
}

export interface MographAsset {
  /** Path as a spec refers to it, e.g. "assets/dashboard.png". */
  rel: string;
  name: string;
  bytes: number;
  /** When the file was last written. A file replaced under the same name (a new voiceover take) has a new one. */
  mtimeMs?: number;
  kind: "image" | "video" | "audio" | "model" | "lottie";
  width?: number;
  height?: number;
  /** Videos and Lottie animations: how long one run of the file is. */
  durationMs?: number;
  hasAudio?: boolean;
  /** 3D models only: the names of the animations in the file. */
  animations?: string[];
  /** Images the art generator made: what was asked for. */
  prompt?: string;
  /** A copy of a production's file (a reference a message tagged, or one dragged in from the Assets tab): which one,
   *  and its content hash (one copy per file). */
  fromRef?: MographAssetSource;
}

export interface MographAssetSource {
  /** Where it came from in the production: a reference's id ("r1"), "model:<stem>" or "image:<entry id>", and its name. */
  id: string;
  name: string;
  /** SHA-256 of the file, hex. */
  hash: string;
}

export interface MographExport {
  file: string;
  at: string;
  bytes: number;
  durationMs: number;
  hasAudio: boolean;
  /** How long the export took, from the first frame to the finished file (exports made before this was recorded have none). */
  renderMs?: number;
  /** Of that, the time spent drawing and capturing the frames. */
  framesMs?: number;
  /** Set on a draft: no bloom, half the particles. */
  quality?: "draft";
}

/** A project as the renderer sees it (the model's own message history stays in main). */
export interface MographProjectView {
  id: string;
  title: string;
  updatedAt: string;
  /** Bumped on every saved change to the spec; an edit names the rev it was made against. */
  rev: number;
  spec: MographSpec;
  versions: MographVersionMeta[];
  display: DisplayItem[];
  costs: GenerationCost[];
  exports: MographExport[];
  assets: MographAsset[];
  /** Base URL assets are served from: `${assetBase}${encodeURIComponent(rel)}`. */
  assetBase: string;
  /** The assistant is working on this project right now (the editor is read-only until it finishes). */
  busy: boolean;
  /** What 3D Suite is doing for the running request ("3D Suite · Tripo: rig model job running"); absent or null: nothing. */
  progress?: string | null;
  /** The shot list the user approves before the agent writes a spec (null: none yet). */
  storyboard: MographStoryboard | null;
  /** The agent may write no spec or picture until a storyboard is approved (a new project; see needsStoryboard). */
  storyboardNeeded: boolean;
  /** "Use production brand": the agent is told the production's palette, font and styles (on by default). */
  useBrand: boolean;
}

export type MographEvent =
  | { type: "agent"; event: AgentEventIpc }
  | { type: "busy"; busy: boolean }
  | { type: "spec"; rev: number; spec: MographSpec; source: "agent" | "artist" | "revert"; versions: MographVersionMeta[] }
  | { type: "check"; pass: number; maxFixPasses: number; issues: string[] }
  | { type: "cost"; cost: GenerationCost }
  | { type: "assets"; assets: MographAsset[] }
  /** A video being converted for this project, by file name; null when there is none left. */
  | { type: "importing"; name: string | null }
  /** What a long tool is doing now (3D Suite making a model); null when it is done. */
  | { type: "progress"; text: string | null }
  /** The storyboard changed (proposed, approved, reordered or a change discarded). */
  | { type: "storyboard"; storyboard: MographStoryboard | null; storyboardNeeded: boolean }
  | { type: "export"; phase: "frames" | "encode" | "done" | "error" | "cancelled"; done?: number; total?: number; export?: MographExport; message?: string };

export interface MographEventIpc {
  projectId: string;
  event: MographEvent;
}

export interface TtsStatus {
  hasKey: boolean;
  /** Last four characters of the saved key, for recognition. */
  keyHint: string | null;
}

export interface TtsVoice {
  id: string;
  name: string;
}

export const MAX_FIX_PASSES = 3;

/** What a request cost, in full: the money, the tokens, the model calls and fix passes, the model. */
export function formatCost(c: GenerationCost): string {
  const n = (v: number) => v.toLocaleString("en-US");
  const usd = c.costUsd !== undefined ? `$${c.costUsd < 0.01 ? c.costUsd.toFixed(4) : c.costUsd.toFixed(2)}` : null;
  const money = usd ? (c.estimated ? `about ${usd} (estimated from list prices)` : usd) : c.credits ? `${n(c.credits)} credits` : "price not reported by this provider";
  const fromCache = [c.cachedTokens ? `${n(c.cachedTokens)} from cache` : "", c.cacheWriteTokens ? `${n(c.cacheWriteTokens)} written to cache` : ""].filter(Boolean);
  const cached = fromCache.length ? ` (${fromCache.join(", ")})` : "";
  return `${money}${imageCost(c)}${tripoCost(c)} · ${n(c.inputTokens)} tokens in${cached}, ${n(c.outputTokens)} out · ${c.modelCalls} model call${c.modelCalls === 1 ? "" : "s"} · ${c.fixPasses} of ${MAX_FIX_PASSES} fix passes · ${c.model}`;
}

/** The answer to an artist's save: accepted, or refused with the spec that is current. */
export type MographSaveResult = { ok: true; rev: number } | { ok: false; error: string; rev: number; spec: MographSpec };

export interface VoiceoverOutcome {
  project: MographProjectView;
  /** Characters sent to the voice service (what it bills by). */
  characters: number;
  /** Timing problems in plain words, e.g. one line still speaking when the next starts. */
  warnings: string[];
}

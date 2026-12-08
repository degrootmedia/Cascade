/**
 * 3D Suite (beta): the surface for 3D modeling tools (Forma first). Types the main process, the preload and
 * the page share, and the pure helpers behind the gallery and the cost line.
 *
 * Every file a 3D tool writes lands in one working folder, the production's `3d` folder (MODEL3D_DIR). The gallery
 * shows that folder's files grouped by name: `valve.glb`, `valve.png` and `valve.svg` are one model, `valve`.
 */
import type { AgentEventIpc, DisplayItem } from "./ipc.js";
import { formatUsd } from "./usage.js";

/** The gallery's folder in the production folder: a model's files are `3d/<name>` of the production. */
export const MODEL3D_DIR = "3d";

/** One file in the working folder. */
export interface Model3dFile {
  name: string;
  /** Lower case, without the dot: "glb", "png". */
  ext: string;
  bytes: number;
  mtimeMs: number;
}

/**
 * Who made a model of the gallery and where it was asked for (`<userData>/model3d/gallery.json`, 2026-12-06). Models
 * made before have no record; one with a `.forma` script beside it reads as Forma's.
 */
export interface Model3dMade {
  by: "forma" | "tripo";
  /** Tripo's operation: "text_to_model", "texture_model"... */
  op?: string;
  /** Asked for by Mograph Suite for this video (its name when it asked). Absent: in 3D Suite itself. */
  for?: Model3dOrigin;
  /** When (ISO); absent for a model read as Forma's by its script. */
  at?: string;
}

/** A Mograph video that asked 3D Suite for a model. */
export interface Model3dOrigin {
  projectId: string;
  projectName: string;
}

/** Where a request came from, as the gallery and the suite's bar say it: "Mograph Suite · Product launch". */
export function originWords(o: Model3dOrigin): string {
  return `Mograph Suite · ${o.projectName}`;
}

/** The pictures another surface may hand 3D Suite (what Tripo's uploads take), by extension, with their type. */
export const MODEL3D_PICTURES: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

/** The production whose request holds the 3D Suite (one request at a time, for every production). */
export interface Model3dOwner {
  productionId: string;
  productionName: string;
}

/** A request of another surface that 3D Suite is working on (the suite shows a bar for it, with Stop). */
export interface Model3dExternal {
  /** "Mograph Suite · Product launch". */
  from: string;
  mode: Model3dMode;
  /** What it is doing now: "Tripo: text to model job running". */
  line: string;
  /** When it started (ms since the epoch). */
  started: number;
}

/** Files that share a name: a model, its preview and its other exports. */
export interface Model3dModel {
  stem: string;
  files: Model3dFile[];
  /** The file name of its picture (a .png, else a .webp: Tripo's), if it has one. */
  preview: string | null;
  /** The newest file's time: the gallery shows the newest model first. */
  mtimeMs: number;
  made?: Model3dMade;
}

/** A gallery record's words: "Tripo (text to model)", "Forma". */
export function madeByWords(m: Model3dMade): string {
  return m.by === "tripo" ? `Tripo${m.op ? ` (${m.op.replace(/_/g, " ")})` : ""}` : "Forma";
}

/** What one request cost, as the provider reported it. */
export interface Model3dCost {
  at: string;
  provider: string;
  model: string;
  modelCalls: number;
  /** Every input token: sent fresh, read from the prompt cache and written to it. */
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  /** The price is worked out from the model's list prices, not reported by the provider. */
  estimated?: boolean;
  credits?: number;
  /** Calls the agent made to the 3D tools in this request. */
  toolCalls: number;
  /**
   * Tripo Studio jobs this request started (making, importing, texturing a model). Each spends the person's Studio
   * credits; Tripo's MCP server does not say how many (probed 2026-12-06), so the count is what the line can show.
   */
  tripoJobs?: number;
}

/** A server the user lets 3D Suite use (Settings > MCP servers > "3D Suite"), as it is right now. */
export interface Model3dServer {
  name: string;
  connected: boolean;
  toolCount: number;
  /** Why it is not connected, when the MCP manager knows (absent while it is still starting). */
  error?: string;
}

/**
 * Who builds a new shape when the request does not say (naming an engine wins): "forma" builds it in Forma (local),
 * with all of Tripo Studio's tools beside it when signed in (texturing, rigging, a model Tripo is asked for); "tripo"
 * does everything with Tripo Studio, Forma off. Saved in the settings.
 */
export type Model3dMode = "forma" | "tripo";
export const MODEL3D_MODES: readonly Model3dMode[] = ["forma", "tripo"];

/** 3D Suite's Tripo Studio connection, for the page. */
export type Model3dTripo =
  | { state: "signed-out"; message?: string }
  | { state: "signed-in" }
  /** `url`: Tripo's sign-in page, once the browser was sent there. */
  | { state: "signing-in"; url?: string }
  | { state: "connecting" }
  | { state: "connected"; tools: string[] }
  | { state: "error"; message: string };

export interface Model3dView {
  display: DisplayItem[];
  costs: Model3dCost[];
  busy: boolean;
  /** The working folder, as an absolute path. */
  work: string;
  /** Where the page loads the folder's files from: `cascade-media://model3d/`. */
  mediaBase: string;
  models: Model3dModel[];
  servers: Model3dServer[];
  mode: Model3dMode;
  tripo: Model3dTripo;
  /** A Mograph Suite request that 3D Suite is working on now, or null. */
  external: Model3dExternal | null;
  /** The production whose request holds the 3D Suite now, or null: another production's means this one waits. */
  owner: Model3dOwner | null;
}

export type Model3dEvent =
  /** Tripo signed in or out, connected, or failed. */
  | { type: "tripo"; tripo: Model3dTripo }
  /** A request of Mograph Suite started, moved on, or ended (null). */
  | { type: "external"; external: Model3dExternal | null }
  /** Of one production's chat (its suite alone shows it). */
  | { type: "agent"; productionId: string; event: AgentEventIpc }
  /** The 3D Suite was taken by a production's request (`owner`), or is free again. */
  | { type: "busy"; busy: boolean; owner: Model3dOwner | null }
  /** One production's gallery changed. */
  | { type: "models"; productionId: string; models: Model3dModel[] }
  | { type: "cost"; productionId: string; cost: Model3dCost }
  | { type: "notice"; productionId: string; text: string }
  /** The 3D servers connected, failed, or the switch changed. */
  | { type: "servers"; servers: Model3dServer[] };

/** The file types a 3D tool writes that the gallery shows. */
/** `forma`: the model's script, saved by the app beside it (main/model3d/script.ts). */
// .webp: Tripo's previews (Tripo delivers them so, and Electron cannot convert them to .png). .jpg: a picture Tripo
// made (an upscale). .fbx, .usdz: Tripo's exports for other programs.
export const MODEL3D_EXTENSIONS = ["glb", "gltf", "png", "webp", "svg", "stl", "step", "3mf", "obj", "blend", "forma", "jpg", "fbx", "usdz"] as const;

/** The model files 3D Suite's viewer shows in 3D (three.js reads them), in the order a model's file is picked. */
export const MODEL3D_VIEWABLE = ["glb", "gltf", "obj", "stl"] as const;
export type Model3dViewable = (typeof MODEL3D_VIEWABLE)[number];

/** Pictures attached to one message, at most; the renderer shrinks each to this many pixels on its long side. */
export const MODEL3D_MAX_PICTURES = 6;
export const MODEL3D_PICTURE_EDGE = 1568;
/** The picture types every vision model takes. */
export const MODEL3D_PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** The pictures of a message as the renderer sends them, checked: null when any is not an acceptable picture. */
export function validPictures(value: unknown): Array<{ dataUrl: string; name: string; mime: string }> | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MODEL3D_MAX_PICTURES) return null;
  const out: Array<{ dataUrl: string; name: string; mime: string }> = [];
  for (const v of value) {
    const a = v as { dataUrl?: unknown; name?: unknown; mime?: unknown };
    if (typeof a?.dataUrl !== "string" || typeof a.name !== "string" || typeof a.mime !== "string") return null;
    if (!(MODEL3D_PICTURE_TYPES as readonly string[]).includes(a.mime)) return null;
    if (!a.dataUrl.startsWith(`data:${a.mime};base64,`) || a.dataUrl.length > 12_000_000) return null;
    out.push({ dataUrl: a.dataUrl, name: a.name.slice(0, 200), mime: a.mime });
  }
  return out;
}
/** The order a model's files are listed in: the model, its picture, then the rest. */
const ORDER = new Map<string, number>(MODEL3D_EXTENSIONS.map((e, i) => [e, i]));

/** A model's sheet of all four views: `valve-views.png` belongs to `valve` (its picture stays `valve.png`). */
const VIEWS_SUFFIX = "-views";
/** Tripo's views of one object, one picture each: `fox-front.png` ... `fox-back.png` are one item, `fox`. */
const VIEW_PICTURES = ["front", "left", "right", "back"] as const;
const PICTURES = new Set(["png", "webp", "jpg"]);

/**
 * Group the working folder's files into models, newest first. Files of other types are left out. `records`: the
 * gallery's records by name (who made each model, where it was asked for).
 */
export function groupModels(files: readonly Model3dFile[], records: Readonly<Record<string, Model3dMade>> = {}): Model3dModel[] {
  const by = new Map<string, Model3dFile[]>();
  for (const f of files) {
    if (!ORDER.has(f.ext)) continue;
    const stem = f.name.slice(0, f.name.length - f.ext.length - 1);
    if (!stem) continue;
    by.set(stem, [...(by.get(stem) ?? []), f]);
  }
  // A views sheet joins its model when there is one; alone, it is a model of its own.
  const sheets = new Set<string>();
  for (const [stem, list] of [...by.entries()]) {
    const owner = stem.endsWith(VIEWS_SUFFIX) ? stem.slice(0, -VIEWS_SUFFIX.length) : null;
    if (!owner || !by.has(owner)) continue;
    for (const f of list) sheets.add(f.name);
    by.set(owner, [...by.get(owner)!, ...list]);
    by.delete(stem);
  }
  // Tripo's view pictures join their object (made yet or not), unless a model of their own name has them as its preview.
  const views = new Map<string, number>();
  for (const [stem, list] of [...by.entries()]) {
    const view = VIEW_PICTURES.findIndex((v) => stem.endsWith(`-${v}`));
    if (view < 0 || !list.every((f) => PICTURES.has(f.ext))) continue;
    const owner = stem.slice(0, -VIEW_PICTURES[view].length - 1);
    if (!owner) continue;
    for (const f of list) views.set(f.name, view);
    by.set(owner, [...(by.get(owner) ?? []), ...list]);
    by.delete(stem);
  }
  const rank = (f: Model3dFile): number => (sheets.has(f.name) ? 100 : views.has(f.name) ? 200 + views.get(f.name)! : 0) + (ORDER.get(f.ext) ?? 99);
  return [...by.entries()]
    .map(([stem, list]) => {
      const sorted = [...list].sort((a, b) => rank(a) - rank(b));
      // By rank: its own .png, .webp or .jpg, then a views sheet, then its front view.
      const picture = sorted.find((f) => PICTURES.has(f.ext));
      const made = records[stem] ?? (list.some((f) => f.ext === "forma") ? { by: "forma" as const } : undefined);
      return { stem, files: sorted, preview: picture?.name ?? null, mtimeMs: Math.max(...sorted.map((f) => f.mtimeMs)), ...(made ? { made } : {}) };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.stem.localeCompare(b.stem));
}

/**
 * Why a name cannot be a model's, or null. The model's files are named after it (`<name>.glb`, `<name>.png`...), so it
 * is a file name Windows takes, and it does not end as another model's pictures do (`-views`, `-front`...).
 */
export function modelNameError(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "A name is required.";
  if (name.length > 80) return "Keep the name to 80 characters.";
  if (/[<>:"/\|?*\u0000-\u001f]/.test(name)) return 'A name can\'t contain < > : " / \ | ? or *: the model\'s files are named after it.';
  if (name.startsWith(".") || name.endsWith(".")) return "A name can't start or end with a dot.";
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) return "Windows keeps that name for itself.";
  if (new RegExp(`-(${[VIEWS_SUFFIX.slice(1), ...VIEW_PICTURES].join("|")})$`, "i").test(name)) return "A name can't end in -views, -front, -left, -right or -back: the gallery reads those as another model's pictures.";
  return null;
}

/** A file size as a person reads it: "8.3 KB", "1.2 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const n = (v: number): string => v.toLocaleString("en-US");

/** The Tripo jobs of a request, as every cost line says them (3D Suite's and Mograph Suite's): "2 Tripo jobs (Tripo Studio credits)". */
export function tripoJobsWords(jobs: number): string {
  return `${n(jobs)} Tripo job${jobs === 1 ? "" : "s"} (Tripo Studio credits)`;
}

/** One line: what a request cost. "$0.0412 · 12,840 tokens in (9,912 from cache), 618 out · 3 model calls · 2 tool calls · claude-…". */
/** What a request cost, short: "$0.04", "about $0.02 (estimated from list prices) · 1 Tripo job (Tripo Studio credits)". */
export function model3dCostMoney(c: Model3dCost): string {
  const money = c.costUsd !== undefined ? (c.estimated ? `about ${formatUsd(c.costUsd)} (estimated from list prices)` : formatUsd(c.costUsd)) : c.credits ? `${n(c.credits)} credits` : "price not reported by this provider";
  return `${money}${c.tripoJobs ? ` · ${tripoJobsWords(c.tripoJobs)}` : ""}`;
}

export function model3dCostLine(c: Model3dCost): string {
  const money = c.costUsd !== undefined ? (c.estimated ? `about ${formatUsd(c.costUsd)} (estimated from list prices)` : formatUsd(c.costUsd)) : c.credits ? `${n(c.credits)} credits` : "price not reported by this provider";
  const cache = [c.cachedTokens ? `${n(c.cachedTokens)} from cache` : "", c.cacheWriteTokens ? `${n(c.cacheWriteTokens)} written to cache` : ""].filter(Boolean);
  const calls = (k: number, word: string) => `${n(k)} ${word}${k === 1 ? "" : "s"}`;
  const tripo = c.tripoJobs ? ` · ${tripoJobsWords(c.tripoJobs)}` : "";
  return `${money} · ${n(c.inputTokens)} tokens in${cache.length ? ` (${cache.join(", ")})` : ""}, ${n(c.outputTokens)} out · ${calls(c.modelCalls, "model call")} · ${calls(c.toolCalls, "tool call")}${tripo} · ${c.model}`;
}

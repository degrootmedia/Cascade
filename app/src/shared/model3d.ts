/**
 * The 3D Assistant (beta): the surface for 3D modeling tools (Forma first). Types the main process, the preload and
 * the page share, and the pure helpers behind the gallery and the cost line.
 *
 * Every file a 3D tool writes lands in one working folder (`<userData>/model3d/work/`). The gallery shows that
 * folder's files grouped by name: `valve.glb`, `valve.png` and `valve.svg` are one model, `valve`.
 */
import type { AgentEventIpc, DisplayItem } from "./ipc.js";
import { formatUsd } from "./usage.js";

/** One file in the working folder. */
export interface Model3dFile {
  name: string;
  /** Lower case, without the dot: "glb", "png". */
  ext: string;
  bytes: number;
  mtimeMs: number;
}

/** Files that share a name: a model, its preview and its other exports. */
export interface Model3dModel {
  stem: string;
  files: Model3dFile[];
  /** The file name of its picture (a .png), if it has one. */
  preview: string | null;
  /** The newest file's time: the gallery shows the newest model first. */
  mtimeMs: number;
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
}

/** A server the user lets the 3D Assistant use (Settings > MCP servers > "3D"), as it is right now. */
export interface Model3dServer {
  name: string;
  connected: boolean;
  toolCount: number;
  /** Why it is not connected, when the MCP manager knows (absent while it is still starting). */
  error?: string;
}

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
}

export type Model3dEvent =
  | { type: "agent"; event: AgentEventIpc }
  | { type: "busy"; busy: boolean }
  | { type: "models"; models: Model3dModel[] }
  | { type: "cost"; cost: Model3dCost }
  | { type: "notice"; text: string }
  /** The 3D servers connected, failed, or the switch changed. */
  | { type: "servers"; servers: Model3dServer[] };

/** The file types a 3D tool writes that the gallery shows. */
/** `forma`: the model's script, saved by the app beside it (main/model3d/script.ts). */
export const MODEL3D_EXTENSIONS = ["glb", "gltf", "png", "svg", "stl", "step", "3mf", "obj", "blend", "forma"] as const;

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

/** Group the working folder's files into models, newest first. Files of other types are left out. */
export function groupModels(files: readonly Model3dFile[]): Model3dModel[] {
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
  const rank = (f: Model3dFile): number => (sheets.has(f.name) ? 100 : 0) + (ORDER.get(f.ext) ?? 99);
  return [...by.entries()]
    .map(([stem, list]) => {
      const sorted = [...list].sort((a, b) => rank(a) - rank(b));
      return { stem, files: sorted, preview: sorted.find((f) => f.ext === "png")?.name ?? null, mtimeMs: Math.max(...sorted.map((f) => f.mtimeMs)) };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.stem.localeCompare(b.stem));
}

/** A file size as a person reads it: "8.3 KB", "1.2 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const n = (v: number): string => v.toLocaleString("en-US");

/** One line: what a request cost. "$0.0412 · 12,840 tokens in (9,912 from cache), 618 out · 3 model calls · 2 tool calls · claude-…". */
export function model3dCostLine(c: Model3dCost): string {
  const money = c.costUsd !== undefined ? (c.estimated ? `about ${formatUsd(c.costUsd)} (estimated from list prices)` : formatUsd(c.costUsd)) : c.credits ? `${n(c.credits)} credits` : "price not reported by this provider";
  const cache = [c.cachedTokens ? `${n(c.cachedTokens)} from cache` : "", c.cacheWriteTokens ? `${n(c.cacheWriteTokens)} written to cache` : ""].filter(Boolean);
  const calls = (k: number, word: string) => `${n(k)} ${word}${k === 1 ? "" : "s"}`;
  return `${money} · ${n(c.inputTokens)} tokens in${cache.length ? ` (${cache.join(", ")})` : ""}, ${n(c.outputTokens)} out · ${calls(c.modelCalls, "model call")} · ${calls(c.toolCalls, "tool call")} · ${c.model}`;
}

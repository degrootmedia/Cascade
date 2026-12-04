/**
 * Mograph projects on disk. One JSON document per project under
 * userData/mographs/ (the shared document store: atomic writes, archive), and
 * one folder per project beside it for files:
 *
 *   userData/mographs/<id>.json        spec, versions, transcript, costs
 *   userData/mographs/<id>/assets/     screenshots, video clips, 3D models, voiceover audio
 *   userData/mographs/<id>/thumbs/     pictures of the 3D models, for the Assets tab
 *   userData/mographs/<id>/out/        exported videos
 *
 * Nothing here knows about productions, sessions or the node graph.
 */
import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { replaceFile } from "../replace-file.js";
import { createStore } from "../store.js";
import type { ImageJob } from "./image-maker.js";
import { sizedSvg } from "./svg-size.js";
import type { DisplayItem } from "../../shared/ipc.js";
import { loadSpec, starterSpec, type MographSpec } from "../../shared/mograph/spec.js";
import type { GenerationCost, MographAsset, MographExport, MographMeta, MographVersion, MographVersionMeta } from "../../shared/mograph/types.js";

export interface MographProject {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  rev: number;
  spec: MographSpec;
  versions: MographVersion[];
  /** The transcript as shown. */
  display: DisplayItem[];
  /** The model's message history (images stripped). */
  history: unknown[];
  costs: GenerationCost[];
  exports: MographExport[];
  /** Generated images that are paid for and not in the assets yet (image-maker.ts). */
  imageJobs: ImageJob[];
  /** A stored spec from a newer app that this one could not read, kept as it was. */
  unreadableSpec?: unknown;
}

const MAX_VERSIONS = 40;
const MAX_COSTS = 100;
const ID_RE = /^[a-z0-9]+-[a-z0-9]+$/;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;
const AUDIO_EXT = /\.(mp3|wav|m4a)$/i;
/** Imported videos are MP4 (clip-import.ts) and 3D models GLB (model-import.ts). What is known about one sits beside it in `<name>.json`. */
const VIDEO_EXT = /\.mp4$/i;
const MODEL_EXT = /\.glb$/i;
/** A Lottie animation keeps its JSON under a name of its own, so it is never taken for the notes beside another file. */
const LOTTIE_EXT = /\.lottie\.json$/i;

function normalize(p: MographProject): MographProject {
  const loaded = loadSpec(p.spec);
  return {
    id: p.id,
    title: typeof p.title === "string" && p.title.trim() ? p.title : "Untitled",
    createdAt: p.createdAt ?? new Date().toISOString(),
    updatedAt: p.updatedAt ?? new Date().toISOString(),
    rev: Number.isInteger(p.rev) ? p.rev : 0,
    // A spec this app cannot read (made by a newer version) is kept aside
    // untouched and the project opens on a starter spec instead of failing.
    spec: loaded.ok ? loaded.spec : starterSpec(p.title),
    ...(loaded.ok ? (p.unreadableSpec !== undefined ? { unreadableSpec: p.unreadableSpec } : {}) : { unreadableSpec: p.unreadableSpec ?? p.spec }),
    versions: Array.isArray(p.versions) ? p.versions : [],
    display: Array.isArray(p.display) ? p.display : [],
    history: Array.isArray(p.history) ? p.history : [],
    costs: Array.isArray(p.costs) ? p.costs : [],
    exports: Array.isArray(p.exports) ? p.exports : [],
    imageJobs: Array.isArray(p.imageJobs) ? p.imageJobs : [],
  };
}

const store = createStore<MographProject>({
  dirName: "mographs",
  idOf: (p) => p.id,
  sortKey: (p) => p.updatedAt,
  decode: normalize,
  sideFiles: {
    remove: (id, dir) => fs.rmSync(path.join(dir, id), { recursive: true, force: true }),
    archive: (id, archiveDir, dir) => {
      const from = path.join(dir, id);
      if (fs.existsSync(from)) replaceFile(from, path.join(archiveDir, id));
    },
  },
});

export const isMographId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);

function must(id: string): MographProject {
  const p = isMographId(id) ? store.load(id) : null;
  if (!p) throw new Error("That Mograph project no longer exists.");
  return p;
}

export function projectDir(id: string): string {
  if (!isMographId(id)) throw new Error("Invalid Mograph project id.");
  return path.join(app.getPath("userData"), "mographs", id);
}
export const assetsDir = (id: string): string => path.join(projectDir(id), "assets");
export const outDir = (id: string): string => path.join(projectDir(id), "out");

/** Host name a project's files are served under (`cascade-media://mograph-<id>/…`). */
export const MEDIA_HOST_PREFIX = "mograph-";
export const assetBaseFor = (id: string): string => `cascade-media://${MEDIA_HOST_PREFIX}${id}/`;

/** The folder a `cascade-media://mograph-<id>/` request may read from, or null. */
export function mediaFolderForHost(host: string): string | null {
  if (!host.startsWith(MEDIA_HOST_PREFIX)) return null;
  const id = host.slice(MEDIA_HOST_PREFIX.length);
  if (!isMographId(id)) return null;
  const dir = projectDir(id);
  return fs.existsSync(dir) ? dir : null;
}

export function listProjects(): MographMeta[] {
  return store.list().map((p) => ({ id: p.id, title: p.title, updatedAt: p.updatedAt }));
}

export function createProject(title?: string): MographProject {
  const now = new Date().toISOString();
  const name = title?.trim() || "Untitled";
  const p: MographProject = { id: store.newId(), title: name, createdAt: now, updatedAt: now, rev: 0, spec: starterSpec(name), versions: [], display: [], history: [], costs: [], exports: [], imageJobs: [] };
  fs.mkdirSync(assetsDir(p.id), { recursive: true });
  store.save(p);
  return p;
}

export const loadProject = (id: string): MographProject => must(id);

export function saveProject(p: MographProject): MographProject {
  p.updatedAt = new Date().toISOString();
  store.save(p);
  return p;
}

export function renameProject(id: string, title: string): MographProject {
  const p = must(id);
  const name = title.trim().slice(0, 120);
  if (!name) return p;
  p.title = name;
  p.spec = { ...p.spec, meta: { ...p.spec.meta, title: name } };
  p.rev += 1;
  return saveProject(p);
}

export function removeProject(id: string): boolean {
  return isMographId(id) ? store.archive(id) : false;
}

export const versionMetas = (p: MographProject): MographVersionMeta[] => p.versions.map(({ id, at, label, source }) => ({ id, at, label, source }));

/** Record a spec as a version (newest last, oldest dropped past the cap). */
export function pushVersion(p: MographProject, spec: MographSpec, source: MographVersion["source"], label: string): MographVersion {
  const v: MographVersion = { id: store.newId(), at: new Date().toISOString(), label, source, spec: structuredClone(spec) };
  p.versions = [...p.versions, v].slice(-MAX_VERSIONS);
  return v;
}

/**
 * Make `spec` the project's current spec. A spec the agent writes always
 * becomes a version, and if the artist changed things since the last version
 * those edits are saved as a version first, so nothing the artist did is lost
 * to a regeneration.
 */
export function commitSpec(p: MographProject, spec: MographSpec, source: MographVersion["source"], label: string): MographProject {
  if (source === "agent" || source === "revert") {
    const last = p.versions[p.versions.length - 1];
    if (!last || JSON.stringify(last.spec) !== JSON.stringify(p.spec)) pushVersion(p, p.spec, "artist", !last ? "Starting point" : source === "revert" ? "Before going back" : "Before the agent's change");
    p.spec = structuredClone(spec);
    pushVersion(p, spec, source, label);
  } else {
    p.spec = structuredClone(spec);
  }
  // One name, not two: the project is called what its video is called (a
  // rename sets both; a generation that names the video names the project).
  const name = spec.meta.title.trim().slice(0, 120);
  if (name) p.title = name;
  p.rev += 1;
  return saveProject(p);
}

export function addCost(p: MographProject, cost: GenerationCost): void {
  p.costs = [...p.costs, cost].slice(-MAX_COSTS);
}

// ---- files -----------------------------------------------------------------

/** A file name a spec can refer to: plain characters only, never a path. */
export function safeAssetName(name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9 _.()-]/g, "_").replace(/^\.+/, "");
  return base || "file";
}

/** A name nothing in the project's assets has yet (the folder is created when needed). */
function freeAssetName(id: string, name: string): string {
  const dir = assetsDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const safe = safeAssetName(name);
  const ext = LOTTIE_EXT.exec(safe)?.[0] ?? path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length) || "file";
  let candidate = safe;
  for (let n = 2; fs.existsSync(path.join(dir, candidate)); n++) candidate = `${stem} (${n})${ext}`;
  fs.rmSync(path.join(dir, `${candidate}.json`), { force: true }); // about a file that was deleted outside Cascade
  return candidate;
}

/** What is known about a video, a 3D model or a generated image that the file itself does not say. */
type FileInfo = Pick<MographAsset, "width" | "height" | "durationMs" | "hasAudio" | "animations" | "prompt">;

/** Copy bytes into the project's assets under a free name; returns the spec path ("assets/x.png"). */
export function writeAsset(id: string, name: string, bytes: Buffer, info?: FileInfo): string {
  const free = freeAssetName(id, name);
  const abs = path.join(assetsDir(id), free);
  if (info) fs.writeFileSync(`${abs}.json`, JSON.stringify(info));
  fs.writeFileSync(abs, bytes);
  return `assets/${free}`;
}

/** Put an imported video, 3D model or Lottie animation in the project's assets: its own name with `ext`, and what is known about it beside it. */
export async function addImported(id: string, sourceName: string, ext: ".mp4" | ".glb" | ".lottie.json", file: { abs: string } | { bytes: Buffer }, info: FileInfo): Promise<string> {
  const free = freeAssetName(id, `${safeAssetName(sourceName).replace(/(\.lottie)?\.[A-Za-z0-9]+$/i, "") || "file"}${ext}`);
  const abs = path.join(assetsDir(id), free);
  fs.writeFileSync(`${abs}.json`, JSON.stringify(info));
  if ("abs" in file) await fs.promises.copyFile(file.abs, abs);
  else await fs.promises.writeFile(abs, file.bytes);
  return `assets/${free}`;
}

function fileInfo(abs: string): FileInfo {
  try {
    const { width, height, durationMs, hasAudio, animations, prompt } = JSON.parse(fs.readFileSync(`${abs}.json`, "utf8")) as FileInfo;
    return { width, height, durationMs, hasAudio, animations, prompt };
  } catch {
    return {};
  }
}

const thumbAbs = (id: string, name: string): string => path.join(projectDir(id), "thumbs", `${name}.png`);

/** Keep a picture of an asset that has none of its own (served as "thumbs/<name>.png"). */
export function writeThumb(id: string, rel: string, png: Buffer): void {
  const abs = thumbAbs(id, path.basename(rel));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, png);
}

export function importAssetFile(id: string, sourcePath: string): string {
  if (!IMAGE_EXT.test(sourcePath)) throw new Error("Only image files (png, jpg, webp, gif, svg) can be added as assets.");
  const bytes = fs.readFileSync(sourcePath);
  return writeAsset(id, path.basename(sourcePath), /\.svg$/i.test(sourcePath) ? sizedSvg(bytes) : bytes);
}

export function listAssets(id: string, sizeOf?: (abs: string) => { width: number; height: number } | null): MographAsset[] {
  const dir = assetsDir(id);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: MographAsset[] = [];
  for (const name of names.sort()) {
    const kind = IMAGE_EXT.test(name) ? "image" : VIDEO_EXT.test(name) ? "video" : MODEL_EXT.test(name) ? "model" : AUDIO_EXT.test(name) ? "audio" : LOTTIE_EXT.test(name) ? "lottie" : null;
    if (!kind) continue;
    const abs = path.join(dir, name);
    let bytes = 0;
    let mtimeMs = 0;
    try {
      const st = fs.statSync(abs);
      bytes = st.size;
      mtimeMs = Math.round(st.mtimeMs);
    } catch {
      continue;
    }
    const size = kind === "image" ? (sizeOf?.(abs) ?? null) : null;
    out.push({ rel: `assets/${name}`, name, bytes, mtimeMs, kind, ...fileInfo(abs), ...(size ? { width: size.width, height: size.height } : {}) });
  }
  return out;
}

/** Absolute path of an asset a spec names, or null when it is not a file in this project's assets. */
export function assetAbs(id: string, rel: string): string | null {
  const name = rel.startsWith("assets/") ? rel.slice("assets/".length) : null;
  if (!name || name !== safeAssetName(name)) return null;
  const abs = path.join(assetsDir(id), name);
  return fs.existsSync(abs) ? abs : null;
}

export function deleteAsset(id: string, rel: string): boolean {
  const abs = assetAbs(id, rel);
  if (!abs) return false;
  fs.rmSync(abs, { force: true });
  fs.rmSync(`${abs}.json`, { force: true });
  if (MODEL_EXT.test(abs) || LOTTIE_EXT.test(abs)) fs.rmSync(thumbAbs(id, path.basename(abs)), { force: true });
  return true;
}

export function addExport(p: MographProject, e: MographExport): void {
  p.exports = [...p.exports, e].slice(-30);
}

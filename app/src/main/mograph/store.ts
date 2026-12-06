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
import { STORYBOARD_LIMITS, builtToApproved, currentRevision, loadStoryboard, reorderShots, sameDraft, sameVideo, toDraft, validateStoryboard, type MographStoryboard, type StoryboardDraft, type StoryboardRevision } from "../../shared/mograph/storyboard.js";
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
  /** The shot list the user approves before the agent writes a spec. Never part of the spec. */
  storyboard?: MographStoryboard;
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
  const storyboard = loadStoryboard(p.storyboard);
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
    ...(storyboard ? { storyboard } : {}),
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

/**
 * The project's working folder (created when asked for): where the tools of the user's MCP servers save files for it
 * (Blender's exports, the pictures a tool returns), and the only place `mograph_import_file` takes a file from.
 */
export function workDir(id: string): string {
  const dir = path.join(projectDir(id), "work");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * The absolute path of a file in the project's working folder (`file` relative to it, or absolute). Throws, with a
 * sentence for the model, for anything else: a missing file, a folder, or a path that leads out of the folder (also
 * through a link), so the assistant can bring in no other file of the user's.
 */
export function workFile(id: string, file: string): string {
  const dir = fs.realpathSync(workDir(id));
  let abs: string;
  try {
    abs = fs.realpathSync(path.resolve(dir, file));
  } catch {
    throw new Error(`there is no file "${file}" in the working folder (${dir}).`);
  }
  const inside = path.relative(dir, abs);
  if (!inside || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw new Error(`only files in the working folder (${dir}) can be added, and "${file}" is not in it.`);
  if (!fs.statSync(abs).isFile()) throw new Error(`"${inside}" is a folder, not a file.`);
  return abs;
}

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

// ---- storyboard -------------------------------------------------------------
// None of these touch the spec, its rev or its versions: until the user
// approves a board, nothing the agent proposes can change the video.

const STALE_BOARD = "The storyboard changed. Look at the new one first.";

function boardOf(p: MographProject): MographStoryboard {
  if (!p.storyboard) throw new Error("There is no storyboard yet.");
  return p.storyboard;
}

/**
 * Add `draft` as the newest revision. A board with an approved copy is then
 * changed until it is approved again or the change is discarded; `approve`
 * makes the new revision the approved one at once, and so does a revision
 * that asks the same of the video as the approved one (moved away and back,
 * or only a new note): there is nothing in it to approve. What the video was
 * built to is kept.
 */
function addRevision(p: MographProject, draft: StoryboardDraft, by: StoryboardRevision["by"], approve = false): MographStoryboard {
  // Checked again here, so what is saved always loads back.
  const checked = validateStoryboard(draft);
  if (!checked.draft) throw new Error(checked.errors[0]);
  const before = p.storyboard?.revisions ?? [];
  const rev: StoryboardRevision = { ...checked.draft, rev: (before.at(-1)?.rev ?? 0) + 1, at: new Date().toISOString(), by };
  const was = p.storyboard?.approved;
  const agreed = approve || (!!was && sameVideo(rev, was));
  const approved = agreed ? structuredClone(rev) : was;
  p.storyboard = { status: agreed ? "approved" : approved ? "changed" : "proposed", revisions: [...before, rev].slice(-STORYBOARD_LIMITS.maxRevisions), ...(approved ? { approved } : {}), ...builtPart(p.storyboard) };
  saveProject(p);
  return p.storyboard;
}

/** What a board says the video was built to, to carry over to a new copy of the board. */
const builtPart = (b: MographStoryboard | undefined): Pick<MographStoryboard, "built" | "builtVersion"> => (b?.built ? { built: b.built, ...(b.builtVersion ? { builtVersion: b.builtVersion } : {}) } : {});

/** The board without what it says the video was built to. */
function withoutBuilt(b: MographStoryboard): MographStoryboard {
  const { built: _built, builtVersion: _version, ...rest } = b;
  return rest;
}

/** The agent's proposal (or the artist's own board) as a new revision that waits for approval. */
export function proposeStoryboard(p: MographProject, draft: StoryboardDraft, by: StoryboardRevision["by"]): MographStoryboard {
  return addRevision(p, draft, by);
}

/**
 * The user approved revision `rev`, the current one. An approved board the
 * video was not built to (its build stopped or failed) can be approved again,
 * which builds it again.
 */
export function approveStoryboard(p: MographProject, rev: number): MographStoryboard {
  const b = boardOf(p);
  const cur = currentRevision(b);
  if (cur.rev !== rev) throw new Error(STALE_BOARD);
  if (b.status === "approved" && builtToApproved(b)) throw new Error("Nothing to approve.");
  p.storyboard = { ...b, status: "approved", approved: structuredClone(cur) };
  saveProject(p);
  return p.storyboard;
}

/**
 * The agent's last write passed the board checks of `board`. When the approved board asks the same of the video
 * (it may have a newer number, or a note of its own), the video is built to it, and the next change is measured
 * against it. Another board changes nothing.
 */
export function markBuilt(p: MographProject, board: StoryboardDraft): MographStoryboard {
  const b = boardOf(p);
  if (!b.approved || b.status !== "approved" || !sameVideo(b.approved, board)) return b;
  // That write is the newest version the agent saved (it saves one with each write, and writes one at a time).
  const version = [...p.versions].reverse().find((v) => v.source === "agent")?.id;
  p.storyboard = { ...withoutBuilt(b), built: structuredClone(b.approved), ...(version ? { builtVersion: version } : {}) };
  saveProject(p);
  return p.storyboard;
}

/** A write that builds the video to an approved board is being saved: until one passes the board checks, the video is built to no board. */
export function clearBuilt(p: MographProject): MographStoryboard {
  const b = boardOf(p);
  if (!b.built) return b;
  p.storyboard = withoutBuilt(b);
  saveProject(p);
  return p.storyboard;
}

/**
 * Go back to version `versionId`: its picture becomes the spec, saved as a version, with the voiceover the project
 * has now (one the old version names may be gone). A version from before the write that built the video to its
 * board is not built to it: the record goes, and the board is built again whole. The build or a later version
 * keeps it (while the record stands, every later version came from that build).
 */
export function revertSpec(p: MographProject, versionId: string): MographProject {
  const v = p.versions.find((x) => x.id === versionId);
  if (!v) throw new Error("That version no longer exists.");
  const spec: MographSpec = { ...structuredClone(v.spec) };
  if (p.spec.voiceover) spec.voiceover = p.spec.voiceover;
  else delete spec.voiceover;
  const b = p.storyboard;
  // (A build whose version has dropped off the list is older than every version left.)
  const build = b?.builtVersion ? p.versions.findIndex((x) => x.id === b.builtVersion) : -1;
  if (b?.built && build >= 0 && p.versions.indexOf(v) < build) p.storyboard = withoutBuilt(b);
  return commitSpec(p, spec, "revert", `Back to "${v.label}"`);
}

/** The artist put the shots of revision `rev` in a new order: one new revision, re-timed from 0. The same order changes nothing. */
export function reorderStoryboard(p: MographProject, rev: number, order: readonly string[]): MographStoryboard {
  const b = boardOf(p);
  const cur = currentRevision(b);
  if (cur.rev !== rev) throw new Error(STALE_BOARD);
  const { draft } = reorderShots(toDraft(cur), order);
  return sameDraft(draft, cur) ? b : addRevision(p, draft, "artist");
}

/** Drop the change that waits for approval: the approved board becomes the current revision again, and the approved one under its new number. */
export function discardStoryboardChange(p: MographProject): MographStoryboard {
  const b = boardOf(p);
  if (b.status !== "changed" || !b.approved) throw new Error("There is no change to discard.");
  return addRevision(p, toDraft(b.approved), "artist", true);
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

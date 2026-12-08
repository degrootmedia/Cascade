/**
 * Mograph Suite's videos on disk. Each video belongs to one production. Its document is in app data, like the
 * production's own (the shared document store: atomic writes, archive); every file is in the production's folder:
 *
 *   userData/mograph-videos/<id>.json        spec, versions, transcript, costs, its production and folder name
 *   <production>/mograph/<Video name>/assets/   screenshots, video clips, 3D models, voiceover audio
 *   <production>/mograph/<Video name>/thumbs/   pictures of the 3D models, for the Assets tab
 *   <production>/mograph/<Video name>/work/     what the user's MCP servers save for it
 *   <production>/out/mograph/                   exported videos and frames
 *
 * The folder takes the video's name (`syncFolder`, only while nothing uses it). The production's folder comes from
 * `setProductions` (main wires productions.ts in; a test, a folder of its own). Mograph Suite's projects of
 * before (userData/mographs/) are left as they are and not listed.
 *
 * Nothing here knows about sessions or the node graph.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createStore } from "../store.js";
import type { ImageJob } from "./image-maker.js";
import { sizedSvg } from "./svg-size.js";
import type { DisplayItem } from "../../shared/ipc.js";
import { loadSpec, starterSpec, type MographSpec } from "../../shared/mograph/spec.js";
import { STORYBOARD_LIMITS, builtToApproved, currentRevision, loadStoryboard, reorderShots, sameDraft, sameVideo, toDraft, validateStoryboard, type MographStoryboard, type StoryboardDraft, type StoryboardRevision } from "../../shared/mograph/storyboard.js";
import type { GenerationCost, MographAsset, MographExport, MographMeta, MographVersion, MographVersionMeta } from "../../shared/mograph/types.js";

export interface MographProject {
  id: string;
  /** The production the video belongs to. */
  productionId: string;
  /** Its folder's name in `<production>/mograph/`. */
  folder: string;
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
  /** "Use production brand" turned off for this video (on by default). */
  brandOff?: true;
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
  const title = typeof p.title === "string" && p.title.trim() ? p.title : "Untitled";
  return {
    id: p.id,
    productionId: typeof p.productionId === "string" ? p.productionId : "",
    folder: typeof p.folder === "string" && p.folder && p.folder === folderName(p.folder) ? p.folder : folderName(title),
    title,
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
    ...(p.brandOff === true ? { brandOff: true as const } : {}),
  };
}

/** The app-data folder of the video documents. */
export const VIDEOS_DIR = "mograph-videos";

// Files live in the production's folder, so archive and remove move only the document.
const store = createStore<MographProject>({
  dirName: VIDEOS_DIR,
  idOf: (p) => p.id,
  sortKey: (p) => p.updatedAt,
  decode: normalize,
});

/** What the store needs to know of a production: its name and folder, or null when it is gone. */
export type ProductionLookup = (productionId: string) => { name: string; folder: string } | null;
let productionOf: ProductionLookup = () => null;
/** Where the productions are (main: productions.ts; a test: folders of its own). */
export function setProductions(lookup: ProductionLookup): void {
  productionOf = lookup;
}

/** The folder of the production a video belongs to. Throws, with a sentence, when the production is gone. */
function productionRoot(productionId: string): string {
  const folder = productionId ? productionOf(productionId)?.folder : null;
  if (!folder) throw new Error("This video's production is gone, so its files cannot be found.");
  return folder;
}

/** The production a video belongs to (its id, name and folder), or null. */
export function productionFor(id: string): { id: string; name: string; folder: string } | null {
  const p = isMographId(id) ? store.load(id) : null;
  const prod = p?.productionId ? productionOf(p.productionId) : null;
  return p && prod ? { id: p.productionId, ...prod } : null;
}

/**
 * What a video's exports and frames are named after in the production's shared `out/mograph`: its folder's name, which
 * is the video's own in the production (two videos can share a title; their folders are "Intro" and "Intro (2)").
 */
export function fileStem(p: { folder: string; title: string }): string {
  return p.folder || folderName(p.title);
}

/** Names Windows keeps for devices: never a folder's. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/**
 * A video's folder name from its title: what Windows refuses in a name becomes "_", with no dot or space at either
 * end. Accents and other scripts stay (the folder is never part of a link: media is served by the video's id).
 */
export function folderName(title: string): string {
  const base = title
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, 80)
    .replace(/^[. ]+|[. ]+$/g, "");
  if (!base) return "Video";
  return RESERVED.test(base) ? `${base} video` : base;
}

/** A folder in `<production>/mograph/` for `title` that no other video of the production has and nothing on disk is. */
function freeFolder(productionId: string, title: string, self?: MographProject): string {
  const root = path.join(productionRoot(productionId), "mograph");
  const taken = new Set(store.list().flatMap((v) => (v.productionId === productionId && v.id !== self?.id ? [v.folder.toLowerCase()] : [])));
  const base = folderName(title);
  // Windows names are case-blind: the video's own folder under another case is not "taken".
  const free = (name: string): boolean => !taken.has(name.toLowerCase()) && (name.toLowerCase() === self?.folder.toLowerCase() || !fs.existsSync(path.join(root, name)));
  let name = base;
  for (let n = 2; !free(name); n++) name = `${base} (${n})`;
  return name;
}

export const isMographId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);

function must(id: string): MographProject {
  const p = isMographId(id) ? store.load(id) : null;
  if (!p) throw new Error("That Mograph video no longer exists.");
  return p;
}

/** The video's folder: `<production>/mograph/<Video name>`. */
export function projectDir(id: string): string {
  if (!isMographId(id)) throw new Error("Invalid Mograph video id.");
  const p = must(id);
  return path.join(productionRoot(p.productionId), "mograph", p.folder);
}
export const assetsDir = (id: string): string => path.join(projectDir(id), "assets");
/** Exports and frames: the production's `out/mograph/`, beside its other outputs. */
export const outDir = (id: string): string => path.join(productionRoot(must(id).productionId), "out", "mograph");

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
  try {
    const dir = projectDir(id);
    return fs.existsSync(dir) ? dir : null;
  } catch {
    return null; // the video or its production is gone
  }
}

/** The videos of one production, newest first. */
export function listProjects(productionId: string): MographMeta[] {
  return store.list().flatMap((p) => (p.productionId === productionId ? [{ id: p.id, title: p.title, updatedAt: p.updatedAt }] : []));
}

/** A new video in a production, in a folder named after it. Throws when the production is gone. */
export function createProject(productionId: string, title?: string): MographProject {
  const now = new Date().toISOString();
  const name = title?.trim().slice(0, 120) || "Untitled";
  const p: MographProject = { id: store.newId(), productionId, folder: freeFolder(productionId, name), title: name, createdAt: now, updatedAt: now, rev: 0, spec: starterSpec(name), versions: [], display: [], history: [], costs: [], exports: [], imageJobs: [] };
  store.save(p);
  fs.mkdirSync(assetsDir(p.id), { recursive: true });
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

/** Mograph Suite's "Use production brand" for one video. (Not a change to the video: its place in the list stays.) */
export function setUseBrand(id: string, on: boolean): MographProject {
  const p = must(id);
  if (on) delete p.brandOff;
  else p.brandOff = true;
  store.save(p);
  return p;
}

/** Whether a folder is named after a title: the title itself, or the title with a number ("Title (2)"). */
const namedAfter = (folder: string, want: string): boolean => folder === want || (folder.startsWith(`${want} (`) && /^ \(\d+\)$/.test(folder.slice(want.length)));

/**
 * Give the video's folder its title's name, when it has another ("Title (2)" counts as the title's). Call it only
 * while nothing reads or writes the folder (the caller knows). When Windows refuses (a file in use), the folder keeps
 * its name and nothing else changes; the next call tries again.
 */
export function syncFolder(id: string): MographProject {
  const p = must(id);
  const want = folderName(p.title);
  if (namedAfter(p.folder, want)) return p;
  let next: string;
  try {
    next = freeFolder(p.productionId, p.title, p);
    const root = path.join(productionRoot(p.productionId), "mograph");
    const from = path.join(root, p.folder);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(root, next));
  } catch {
    return p;
  }
  return saveProject({ ...p, folder: next });
}

/** Delete a video: its document goes to the archive; its files stay in the production's folder. */
export function removeProject(id: string): boolean {
  return isMographId(id) ? store.archive(id) : false;
}

/** A production was archived or deleted: its videos' documents go the same way (their files are in its folder). */
export function removeProductionVideos(productionId: string, mode: "archive" | "delete"): string[] {
  const ids = store.list().flatMap((p) => (p.productionId === productionId ? [p.id] : []));
  for (const id of ids) {
    if (mode === "archive") store.archive(id);
    else store.remove(id);
  }
  return ids;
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
type FileInfo = Pick<MographAsset, "width" | "height" | "durationMs" | "hasAudio" | "animations" | "prompt" | "fromRef">;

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
    const { width, height, durationMs, hasAudio, animations, prompt, fromRef } = JSON.parse(fs.readFileSync(`${abs}.json`, "utf8")) as FileInfo;
    return { width, height, durationMs, hasAudio, animations, prompt, ...(fromRef && typeof fromRef.hash === "string" ? { fromRef } : {}) };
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

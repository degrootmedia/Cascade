/**
 * The production's own files a Mograph video can use (tasks/todo.md, B2, "From this production"): a reference's picture
 * or video, a model of 3D Suite's gallery, a picture Image Suite made. The Assets tab lists them; one dragged onto the
 * stage or the timeline (or tagged in a message, as `@[Name]`) is copied into the video's assets once per file: a copy
 * made before, found by the file's hash, is used again. Its sidecar says where it came from.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { MographAsset, MographAssetSource, ProductionMediaItem } from "../../shared/mograph/types.js";
import { titleFrom } from "../../shared/mograph/title.js";
import type { Model3dModel } from "../../shared/model3d.js";
import type { TaggableRef } from "../reference-tags.js";
import * as store from "./store.js";
import { sizedSvg } from "./svg-size.js";

/** A file of the production that can go into a video. `id` names where it came from ("r1", "model:chest", "image:…"). */
export interface ProductionFile {
  id: string;
  name: string;
  kind: "image" | "video" | "model";
  file: string;
}

const MAX_ASSET_BYTES = 30 * 1024 * 1024;
const IMAGE_FILE = /\.(png|jpe?g|webp|gif|svg)$/i;
/** How many of Image Suite's results the Assets tab lists, newest first. */
const MAX_IMAGE_RESULTS = 60;

export async function fileHash(abs: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(abs)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export interface BringFileDeps {
  /** A video's assets as the Assets tab lists them. */
  assets(id: string): MographAsset[];
  /** Convert a video file into the video's assets as a drop on the Assets tab does (an .mp4), `fromRef` beside it: its path. */
  importVideo(id: string, name: string, file: string, fromRef: MographAssetSource): Promise<string>;
  /** Import a model as a drop does (packed into one .glb, its picture drawn), `fromRef` beside it: its path. */
  importModel(id: string, name: string, file: string, fromRef: MographAssetSource): Promise<string>;
}

/** `(video, file) =>` the file in the video's assets: the copy made before (same content), or a new one under its name. */
export function createBringFile(deps: BringFileDeps) {
  return async function bringFile(id: string, f: ProductionFile): Promise<{ asset: MographAsset; made: boolean }> {
    const hash = await fileHash(f.file);
    const have = deps.assets(id).find((a) => a.fromRef?.hash === hash);
    if (have) return { asset: have, made: false };
    const fromRef = { id: f.id, name: f.name, hash };
    let rel: string;
    if (f.kind === "video") rel = await deps.importVideo(id, f.name, f.file, fromRef);
    else if (f.kind === "model") rel = await deps.importModel(id, f.name, f.file, fromRef);
    else {
      if (!IMAGE_FILE.test(f.file)) throw new Error("only png, jpg, webp, gif and svg pictures can be added");
      if (fs.statSync(f.file).size > MAX_ASSET_BYTES) throw new Error("the picture is larger than 30 MB");
      const bytes = fs.readFileSync(f.file);
      rel = store.writeAsset(id, `${f.name}${path.extname(f.file).toLowerCase()}`, /\.svg$/i.test(f.file) ? sizedSvg(bytes) : bytes, { fromRef });
    }
    const asset = deps.assets(id).find((a) => a.rel === rel);
    if (!asset) throw new Error("the copy was not found afterwards");
    return { asset, made: true };
  };
}

/** One of Image Suite's results: its picture on disk and the words it was made from. */
export interface ImageResult {
  id: string;
  prompt: string;
  file: string;
}

export interface ProductionFilesDeps {
  /** The production's folder (null when it is gone). */
  folder(productionId: string): string | null;
  references(productionId: string): TaggableRef[];
  /** 3D Suite's gallery, newest first, and a file of it by its bare name. */
  models(productionId: string): Model3dModel[];
  modelFile(productionId: string, name: string): string | null;
  /** Image Suite's results, newest first. */
  imageResults(productionId: string): ImageResult[];
}

const isFile = (abs: string | null): abs is string => {
  try {
    return !!abs && fs.statSync(abs).isFile();
  } catch {
    return false;
  }
};

/** The production's files a video can use, each with what the Assets tab shows of it, newest results first
 *  (`imageLimit` of Image Suite's: the Assets tab's list stops at 60; finding one by its key looks at them all). */
export function listProductionFiles(deps: ProductionFilesDeps, productionId: string, imageLimit = MAX_IMAGE_RESULTS): Array<ProductionMediaItem & { source: ProductionFile }> {
  const folder = deps.folder(productionId);
  if (!folder) return [];
  /** A file of the production, as its media host serves it (null outside its folder). */
  const served = (abs: string | null): string | null => {
    if (!abs) return null;
    const rel = path.relative(folder, abs);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? `cascade-media://${productionId}/${encodeURIComponent(rel.split(path.sep).join("/"))}` : null;
  };
  const out: Array<ProductionMediaItem & { source: ProductionFile }> = [];
  for (const ref of deps.references(productionId)) {
    // (Mograph Suite cannot use audio.)
    const file = ref.kind === "video" ? ref.media : ref.kind === "image" ? ref.picture : null;
    if (!isFile(file)) continue;
    const kind = ref.kind === "video" ? "video" : "image";
    out.push({ key: `ref:${ref.id}`, group: "references", name: ref.name, kind, thumb: served(ref.picture), source: { id: ref.id, name: ref.name, kind, file } });
  }
  for (const m of deps.models(productionId)) {
    const glb = m.files.find((f) => f.ext === "glb");
    const file = glb ? deps.modelFile(productionId, glb.name) : null;
    if (!isFile(file)) continue;
    out.push({ key: `model:${m.stem}`, group: "models", name: m.stem, kind: "model", thumb: served(m.preview ? deps.modelFile(productionId, m.preview) : null), source: { id: `model:${m.stem}`, name: m.stem, kind: "model", file } });
  }
  for (const r of deps.imageResults(productionId).slice(0, imageLimit)) {
    if (!isFile(r.file) || !IMAGE_FILE.test(r.file)) continue;
    const name = titleFrom(r.prompt) || path.basename(r.file, path.extname(r.file));
    out.push({ key: `image:${r.id}`, group: "images", name, kind: "image", thumb: served(r.file), source: { id: `image:${r.id}`, name, kind: "image", file: r.file } });
  }
  return out;
}

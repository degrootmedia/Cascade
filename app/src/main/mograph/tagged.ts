/**
 * Mograph Suite's `@[Name]` tags: the production references a message tags, brought into the video before the agent
 * hears of them. A picture or a video is copied into the video's assets once per file (a copy made before, found by
 * the file's hash, is used again; its sidecar says which reference it came from), so the timeline can use it. A style
 * reference, an audio reference and a reference without a file stay names.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Attachment } from "@core";
import { refTagMatches } from "../../shared/prompt-grammar.js";
import type { MographAsset, MographAssetSource, MographEvent } from "../../shared/mograph/types.js";
import { tagsIn, type TaggableRef } from "../reference-tags.js";
import * as store from "./store.js";
import { sizedSvg } from "./svg-size.js";

export interface TaggedImportDeps {
  /** A production's references (none when it is gone). */
  references(productionId: string): TaggableRef[];
  /** A video's assets as the Assets tab lists them (with their pictures' sizes). */
  assets(id: string): MographAsset[];
  /** Convert a video file into the video's assets as a drop on the Assets tab does (an .mp4), `fromRef` beside it: its path. */
  importVideo(id: string, ref: TaggableRef, file: string, fromRef: MographAssetSource): Promise<string>;
  emit(id: string, event: MographEvent): void;
  log(line: string): void;
}

const MAX_ASSET_BYTES = 30 * 1024 * 1024;
/** A tagged picture larger than this is still copied and named to the model, not shown to it. */
const MAX_SHOWN_BYTES = 3.5 * 1024 * 1024;
const SHOWN_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

async function fileHash(abs: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(abs)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** How the agent is told of an asset a tag brought: "assets/Logo.png (a picture, 1200 x 800)". */
function assetWords(a: MographAsset): string {
  const size = a.width && a.height ? `, ${a.width} x ${a.height}` : "";
  const length = a.durationMs ? `, ${(a.durationMs / 1000).toFixed(1)} s${a.hasAudio ? " with sound" : ""}` : "";
  return `${a.rel} (${a.kind === "video" ? "a video" : "a picture"}${size}${length})`;
}

const IMAGE_FILE = /\.(png|jpe?g|webp|gif|svg)$/i;

/**
 * The tag import of a message: `(video, text, vision) => what the agent is told of each tag, and the pictures a seeing
 * model is shown`.
 */
export function createTaggedImport(deps: TaggedImportDeps): (id: string, text: string, vision: boolean) => Promise<{ note: string; pictures: Attachment[] }> {
  /**
   * The production references a message tags, brought into the video: a picture or a video is copied into its assets
   * (once per file: a copy made before, found by the file's hash, is used again), so the timeline can use it. What the
   * agent is told of each tag, and the pictures a seeing model is shown. A style reference, an audio reference and a
   * reference without a file stay names. Never throws: a copy that fails is said in the note.
   */
  return async function bringTagged(id: string, text: string, vision: boolean): Promise<{ note: string; pictures: Attachment[] }> {
    if (!refTagMatches(text).length) return { note: "", pictures: [] };
    let refs: TaggableRef[] = [];
    try {
      refs = deps.references(store.loadProject(id).productionId);
    } catch (e) {
      deps.log(`[mograph] could not read the production's references: ${e instanceof Error ? e.message : String(e)}`);
    }
    const lines: string[] = [];
    const pictures: Attachment[] = [];
    let added = false;
    for (const { tag, ref } of tagsIn(text, refs)) {
      if (!ref) {
        lines.push(`${tag} is not one of this production's references.`);
        continue;
      }
      const named = ref.name.toLowerCase() === tag.slice(2, -1).toLowerCase() ? "" : ` (the production's "${ref.name}")`;
      if (ref.styleTagged) {
        lines.push(`${tag}${named} is a style reference: follow its look. It is not a file of this video.`);
        continue;
      }
      if (ref.kind === "audio") {
        lines.push(`${tag}${named} is an audio reference. Mograph Suite can't use audio yet, so it is only a name here.`);
        continue;
      }
      const file = ref.kind === "video" ? ref.media : ref.picture;
      if (!file) {
        lines.push(`${tag}${named} has no ${ref.kind === "video" ? "video" : "picture"} file yet, so it is only a name here.`);
        continue;
      }
      try {
        const { asset, made } = await assetFromRef(id, ref, file);
        added ||= made;
        lines.push(`${tag}${named} is ${assetWords(asset)}, from the production's references.`);
        const mime = SHOWN_TYPES[path.extname(file).toLowerCase()];
        if (vision && ref.kind === "image" && mime && asset.bytes <= MAX_SHOWN_BYTES) {
          const abs = store.assetAbs(id, asset.rel);
          if (abs) pictures.push({ dataUrl: `data:${mime};base64,${fs.readFileSync(abs).toString("base64")}`, name: asset.name, mime });
        }
      } catch (e) {
        lines.push(`${tag}${named} could not be added to this video's assets: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (added) deps.emit(id, { type: "assets", assets: deps.assets(id) });
    return { note: `The production references this message tags:\n${lines.map((l) => `- ${l}`).join("\n")}`, pictures };
  };

  /** A reference's file in the video's assets: the copy made before (same content), or a new one under its name. */
  async function assetFromRef(id: string, ref: TaggableRef, file: string): Promise<{ asset: MographAsset; made: boolean }> {
    const hash = await fileHash(file);
    const have = deps.assets(id).find((a) => a.fromRef?.hash === hash);
    if (have) return { asset: have, made: false };
    const fromRef = { id: ref.id, name: ref.name, hash };
    let rel: string;
    if (ref.kind === "video") {
      rel = await deps.importVideo(id, ref, file, fromRef);
    } else {
      if (!IMAGE_FILE.test(file)) throw new Error("only png, jpg, webp, gif and svg pictures can be added");
      if (fs.statSync(file).size > MAX_ASSET_BYTES) throw new Error("the picture is larger than 30 MB");
      const bytes = fs.readFileSync(file);
      rel = store.writeAsset(id, `${ref.name}${path.extname(file).toLowerCase()}`, /\.svg$/i.test(file) ? sizedSvg(bytes) : bytes, { fromRef });
    }
    const asset = deps.assets(id).find((a) => a.rel === rel);
    if (!asset) throw new Error("the copy was not found afterwards");
    return { asset, made: true };
  }
}

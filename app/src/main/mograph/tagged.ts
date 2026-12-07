/**
 * Mograph Suite's `@[Name]` tags: the production references a message tags, brought into the video before the agent
 * hears of them. A picture or a video is copied into the video's assets once per file (a copy made before, found by
 * the file's hash, is used again; its sidecar says which reference it came from), so the timeline can use it. A style
 * reference, an audio reference and a reference without a file stay names.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Attachment } from "@core";
import { refTagMatches } from "../../shared/prompt-grammar.js";
import type { MographAsset, MographEvent } from "../../shared/mograph/types.js";
import { tagsIn, type TaggableRef } from "../reference-tags.js";
import type { ProductionFile } from "./production-files.js";
import * as store from "./store.js";

export interface TaggedImportDeps {
  /** A production's references (none when it is gone). */
  references(productionId: string): TaggableRef[];
  /** A video's assets as the Assets tab lists them (with their pictures' sizes). */
  assets(id: string): MographAsset[];
  /** A production file in the video's assets: the copy made before (same content), or a new one (production-files.ts). */
  bringFile(id: string, f: ProductionFile): Promise<{ asset: MographAsset; made: boolean }>;
  emit(id: string, event: MographEvent): void;
  log(line: string): void;
}

/** A tagged picture larger than this is still copied and named to the model, not shown to it. */
const MAX_SHOWN_BYTES = 3.5 * 1024 * 1024;
const SHOWN_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

/** How the agent is told of an asset a tag brought: "assets/Logo.png (a picture, 1200 x 800)". */
function assetWords(a: MographAsset): string {
  const size = a.width && a.height ? `, ${a.width} x ${a.height}` : "";
  const length = a.durationMs ? `, ${(a.durationMs / 1000).toFixed(1)} s${a.hasAudio ? " with sound" : ""}` : "";
  return `${a.rel} (${a.kind === "video" ? "a video" : "a picture"}${size}${length})`;
}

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
        const { asset, made } = await deps.bringFile(id, { id: ref.id, name: ref.name, kind: ref.kind === "video" ? "video" : "image", file });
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
}

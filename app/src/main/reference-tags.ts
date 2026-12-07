/**
 * A production's references as the suites' assistants (Mograph Suite, 3D Suite) take them from an `@[Name]` tag in a
 * message: which reference a tag names (by name or alias, as in image prompts), what kind it is, and its files on disk.
 * A style-tagged reference stays a name, as it does in image prompts: a look to follow, never a file to use.
 */
import * as path from "node:path";
import * as fs from "node:fs";
import type { Production } from "../shared/ipc.js";
import { isStyleTaggedReference } from "../shared/magic-refs.js";
import { refTagMatches } from "../shared/prompt-grammar.js";
import { buildRefNameIndex, refLookupKey } from "../shared/ref-names.js";
import { assetPath } from "./pipeline.js";

export interface TaggableRef {
  id: string;
  name: string;
  aliases?: string[];
  kind: "image" | "video" | "audio";
  /** A style reference: its name is used, never its files. */
  styleTagged: boolean;
  /** The reference's picture (an image reference's file, a video's still), when it is on disk. */
  picture: string | null;
  /** A video or audio reference's own file, when it is on disk. */
  media: string | null;
}

/** One reference tagged in a message (each once, in the order of the message), or a tag no reference answers to. */
export interface TagHit {
  /** The tag as written: `@[Logo]`. */
  tag: string;
  ref: TaggableRef | null;
}

/** A file of the production by its relative path, when it is on disk inside the production's folder. */
function fileOf(p: Production, rel: string | undefined): string | null {
  if (!rel) return null;
  try {
    const abs = assetPath(p, rel);
    return fs.statSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

/** Every reference a tag can name: characters, products, then the other references (as the @ menu lists them). */
export function taggableRefs(p: Production): TaggableRef[] {
  const catName = new Map((p.referenceCategories ?? []).map((c) => [c.id, c.name]));
  const catKind = new Map((p.referenceCategories ?? []).map((c) => [c.id, c.kind]));
  const plain = (r: { id: string; name: string; aliases?: string[]; imagePath?: string }): TaggableRef => ({
    id: r.id,
    name: r.name,
    ...(r.aliases?.length ? { aliases: r.aliases } : {}),
    kind: "image",
    styleTagged: false,
    picture: fileOf(p, r.imagePath),
    media: null,
  });
  return [
    ...p.characters.map(plain),
    ...p.products.map(plain),
    ...(p.references ?? []).map(
      (r): TaggableRef => ({
        ...plain(r),
        kind: r.media ?? "image",
        styleTagged: isStyleTaggedReference(r, r.categoryId ? (catName.get(r.categoryId) ?? "") : "", r.categoryId ? catKind.get(r.categoryId) : undefined),
        media: r.media ? fileOf(p, r.mediaPath) : null,
      })
    ),
  ].filter((r) => r.name);
}

/** The references `text` tags, each once, in order; a tag no reference answers to comes back with `ref: null`. */
export function tagsIn(text: string, refs: readonly TaggableRef[]): TagHit[] {
  const index = buildRefNameIndex(refs);
  const seen = new Set<string>();
  const out: TagHit[] = [];
  for (const { tag, name } of refTagMatches(text)) {
    const ref = index.get(refLookupKey(name)) ?? null;
    const key = ref ? `ref:${ref.id}` : `name:${refLookupKey(name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tag, ref });
  }
  return out;
}

/** A picture a tag in this production can name, by its file's bare name (the 3D Suite's Tripo tools take pictures so). */
export function referencePictureNamed(refs: readonly TaggableRef[], name: string): string | null {
  if (!name || name !== path.basename(name)) return null;
  const want = name.toLowerCase();
  for (const r of refs) if (!r.styleTagged && r.picture && path.basename(r.picture).toLowerCase() === want) return r.picture;
  return null;
}

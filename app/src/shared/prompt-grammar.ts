/**
 * Cascade's shared text-serialization grammar.
 *
 * The prompt text is a protocol: `@[Name]` reference tags, `Style:` /
 * `Brand identity:` paragraphs, loose JSON extracted from model/MCP prose, and
 * the media helpers (data URLs, image/video URLs) that code across main and
 * renderer must agree on. This module is the one home for those grammars —
 * anything re-parsing them by hand is a duplication to consolidate here. It is
 * environment-agnostic (no Electron, no Buffer) so main, renderer, and tests
 * all import the same code.
 */
import { refLookupKey } from "./ref-names.js";

// ---- reference tags: @[Name] ----------------------------------------------

/** One `@[Name]` occurrence in a prompt (in document order). */
export interface RefTagMatch {
  /** The full tag text, e.g. `@[Gandalf]`. */
  tag: string;
  /** The name between the brackets. */
  name: string;
  /** Character offset of the tag in the source text. */
  index: number;
}

/** All `@[Name]` occurrences in order. */
export function refTagMatches(text: string): RefTagMatch[] {
  return Array.from(text.matchAll(/@\[([^\]]+)\]/g)).map((m) => ({
    tag: m[0],
    name: m[1],
    index: m.index ?? 0,
  }));
}

/** The names cited by `@[Name]` tags, in document order. */
export function refTagNames(text: string): string[] {
  return refTagMatches(text).map((m) => m.name);
}

/** Escape a literal string for use inside a RegExp. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive pattern matching one exact `@[Name]` tag. */
export function refTagPattern(name: string): RegExp {
  return new RegExp(`@\\[${escapeRegExp(name)}\\]`, "gi");
}

/** True when the text already cites this reference. */
export function hasRefTag(text: string, name: string): boolean {
  return refTagPattern(name).test(text);
}

/** Append an `@[Name]` tag beneath the content paragraphs — before the
 *  generated `Brand identity:` section when one is present, so tags never
 *  land after the brand. Idempotent (case-insensitive). */
export function addRefTag(text: string, name: string): string {
  const tag = `@[${name}]`;
  if (hasRefTag(text, name)) return text;
  const brand = BRAND_PARA_HEAD_RE.exec(text);
  if (brand) {
    const start = brand.index + (brand[0].startsWith("\n\n") ? 2 : 0);
    const before = text.slice(0, start).trimEnd();
    const after = text.slice(start);
    return before ? `${before}\n\n${tag}\n\n${after}` : `${tag}\n\n${after}`;
  }
  const base = text.trimEnd();
  return base ? `${base}\n\n${tag}` : tag;
}

/** Remove every occurrence of one `@[Name]` tag and tidy leftover blank lines. */
export function removeRefTag(text: string, name: string): string {
  return text.replace(refTagPattern(name), "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Rename every `@[oldName]` tag to `@[newName]`, preserving each tag's
 *  position. Matching is case-insensitive (like every other tag helper), and
 *  equal names (modulo case) are a no-op so a rename can't churn the text. */
export function renameRefTag(text: string, oldName: string, newName: string): string {
  if (oldName.trim().toLowerCase() === newName.trim().toLowerCase()) return text;
  return text.replace(refTagPattern(oldName), () => `@[${newName}]`);
}

/**
 * Rename several tags at once: `renames` maps each old name, as a tag finds
 * it (`refLookupKey`), to its new one. Every tag is looked at once and
 * replaced by what its own name maps to, so names that trade places ("A" →
 * "B" while "B" → "A") each end up right: renaming one after the other would
 * fold them into one. A tag is matched the way it is resolved, so one written
 * loosely ("@[ hero ]") follows the reference it meant.
 */
export function renameRefTags(text: string, renames: ReadonlyMap<string, string>): string {
  if (!renames.size || !text.includes("@[")) return text;
  return text.replace(/@\[([^\]]+)\]/g, (tag, name: string) => {
    const to = renames.get(refLookupKey(name));
    return to === undefined ? tag : `@[${to}]`;
  });
}

/** Name of the pinned tag standing for a node's wired source input. */
export const SOURCE_TAG_NAME = "source";

/**
 * Make the text's source tag state match `connected`: connected → exactly one
 * `@[source]`, always the first thing in the prompt (hand-deleted or dragged
 * elsewhere is repaired); disconnected → every `@[source]` removed.
 * Idempotent: already-correct text is returned unchanged.
 */
export function enforceSourceTag(text: string, connected: boolean): string {
  const tag = `@[${SOURCE_TAG_NAME}]`;
  if (!connected) return hasRefTag(text, SOURCE_TAG_NAME) ? removeRefTag(text, SOURCE_TAG_NAME) : text;
  const matches = refTagMatches(text).filter((m) => m.name.toLowerCase() === SOURCE_TAG_NAME);
  if (matches.length === 1 && text.trimStart().startsWith(tag) && text.indexOf(matches[0].tag) === text.length - text.trimStart().length) return text;
  const rest = removeRefTag(text, SOURCE_TAG_NAME);
  return rest ? `${tag}\n\n${rest}` : tag;
}

/** The submitted wording a prompt's `@[source]` tag becomes. Edit and video
 *  submissions upload the source first, so it is reference image 1; other
 *  references cite their own submitted positions from 2 on. */
export const SOURCE_TAG_WORDING = "reference image 1";

/** Replace every `@[source]` (case-insensitive, like every tag helper) with
 *  `SOURCE_TAG_WORDING`, inline where the user put it. Only for a submission
 *  that uploads a source first (image edits, and every video submit through
 *  `citeSourceTag`), and only after reference resolution, so a saved
 *  reference that happens to be named "source" is still cited as itself. */
export function replaceSourceTag(text: string): string {
  return text.replace(refTagPattern(SOURCE_TAG_NAME), () => SOURCE_TAG_WORDING);
}

/** Strip every `@[Name]` tag (used to compare the non-tag text of two prompts). */
export function stripRefTags(text: string): string {
  return text.replace(/@\[[^\]]+\]/g, "");
}

/** True when two prompt texts differ only by `@[Name]` tags (add, remove,
 *  replace, or reorder) — the surrounding prose is identical modulo
 *  whitespace. Graph-side connect/disconnect mutations are exactly this shape,
 *  so a focused content editor can accept them without moving the caret off
 *  the user's unsaved typing, while genuine prose edits stay deferred. */
export function isTagOnlyDiff(a: string, b: string): boolean {
  if (a === b) return true;
  const norm = (s: string) => stripRefTags(s).replace(/\s+/g, " ").trim();
  return norm(a) === norm(b);
}

/**
 * Make the text cite exactly the known references in `wantedNames`
 * (case-insensitive) — the text half of the node view's connection↔tag
 * sync. A chip's spot in the prose belongs to that chip: a wanted tag stays
 * exactly where it is, an unwanted known tag is taken out in place (the
 * chips after it never move up into its words), a repeated tag keeps its
 * first spot, and a wanted name the text does not cite yet appends (before
 * a trailing Brand paragraph, like `addRefTag`). The order of
 * `wantedNames` only orders those appends: it never rewrites which chip
 * stands where. Tags naming no known reference are prose and are left
 * untouched, as is all non-tag text.
 *
 * `replace` (old name → new name) is an explicit swap, a connection dropped
 * onto a place another chip held: the new name is written into the old
 * chip's spot, and the new name's own earlier tag (if it had one) goes, so
 * it is cited once. Only that one chip changes.
 */
export function syncRefTags(
  text: string,
  wantedNames: readonly string[],
  knownNames: Iterable<string>,
  replace?: ReadonlyMap<string, string>
): string {
  const lc = (s: string) => s.toLowerCase();
  const known = new Set([...knownNames].map(lc));
  const wanted: string[] = [];
  const wantedLc = new Set<string>();
  for (const name of wantedNames) {
    if (!name || wantedLc.has(lc(name))) continue;
    wantedLc.add(lc(name));
    wanted.push(name);
    known.add(lc(name));
  }
  const matches = refTagMatches(text);
  const cited = new Set(matches.map((m) => lc(m.name)));
  // A swap applies only when the old chip is in the text, the new name is
  // wanted, and the old name is not.
  const swapTo = new Map<string, string>();
  for (const [from, to] of replace ?? []) {
    if (cited.has(lc(from)) && wantedLc.has(lc(to)) && !wantedLc.has(lc(from))) swapTo.set(lc(from), to);
  }
  const movedIn = new Set([...swapTo.values()].map(lc));
  let out = "";
  let cursor = 0;
  const emitted = new Set<string>();
  for (const m of matches) {
    out += text.slice(cursor, m.index);
    cursor = m.index + m.tag.length;
    const name = lc(m.name);
    const to = swapTo.get(name);
    if (to !== undefined) {
      if (!emitted.has(lc(to))) { out += `@[${to}]`; emitted.add(lc(to)); }
      continue;
    }
    if (!known.has(name)) { out += m.tag; continue; }
    if (!wantedLc.has(name) || movedIn.has(name) || emitted.has(name)) continue;
    out += m.tag;
    emitted.add(name);
  }
  out += text.slice(cursor);
  const missing = wanted.filter((n) => !emitted.has(lc(n)));
  if (out === text && missing.length === 0) return text;
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  for (const name of missing) out = addRefTag(out, name);
  return out;
}

/** Replace the `@[Name]` tag at occurrence `index` with a different reference
 *  name, preserving its position in the prompt. Used when a connection is
 *  dropped onto an occupied socket: the incoming reference takes the slot the
 *  old one held instead of appending. An out-of-range index appends instead.
 *  The incoming name is kept only once — any other occurrence of it is dropped
 *  so a reference is never cited twice. */
export function replaceRefTagAt(text: string, index: number, name: string): string {
  const matches = refTagMatches(text);
  if (index < 0 || index >= matches.length) return addRefTag(text, name);
  let out = "";
  let cursor = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    out += text.slice(cursor, m.index);
    cursor = m.index + m.tag.length;
    if (i === index) out += `@[${name}]`;
    else if (m.name.toLowerCase() !== name.toLowerCase()) out += m.tag;
  }
  out += text.slice(cursor);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

// ---- Style / Brand identity paragraphs ------------------------------------
//
// LEGACY / EXTERNAL TEXT ONLY (master plan step 05). These parsers read the
// serialized wire format — used by the one-time graph migration
// (materialize.ts), the manifest/EDL export, and to normalize stored legacy
// text. They must never DECIDE wiring: attachment is a graph edge
// (shared/graph/render.ts isStyleAttached/isBrandAttached). Do not add new
// call sites that derive live state from a stored prompt.

/** The whole `Brand identity:` paragraph (leading or following a blank line). */
export const BRAND_PARA_RE = /(?:^|\n\n)Brand identity: [\s\S]*?(?=\n\n|$)/;
/** Head anchor of a `Brand identity:` paragraph (for placement checks). */
export const BRAND_PARA_HEAD_RE = /(?:^|\n\n)Brand identity: /;
/** The whole `Style:` paragraph. */
export const STYLE_PARA_RE = /(?:^|\n\n)Style:[\s\S]*?(?=\n\n|$)/;

/** True when the text carries a `Brand identity:` paragraph. */
export function hasBrandParagraph(text: string): boolean {
  return BRAND_PARA_HEAD_RE.test(text);
}

/** Remove the `Brand identity:` paragraph and tidy leftover blank lines. */
export function stripBrandParagraph(text: string): string {
  return text.replace(BRAND_PARA_RE, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Append a `Brand identity:` paragraph — idempotent: never adds a second one
 *  when the text already carries one (the existing clause is left untouched,
 *  so a manual prompt keeps its own wording). */
export function insertBrandParagraph(text: string, clause: string): string {
  if (!clause || hasBrandParagraph(text)) return text;
  const base = text.trimEnd();
  return base ? `${base}\n\nBrand identity: ${clause}` : `Brand identity: ${clause}`;
}

/** Remove the `Style:` paragraph and tidy leftover blank lines. */
export function stripStyleParagraph(text: string): string {
  return text.replace(STYLE_PARA_RE, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Insert (or replace) the leading `Style:` paragraph. */
export function addStyleParagraph(text: string, styleText: string): string {
  if (!styleText) return text;
  const para = `Style: ${styleText}`;
  const rest = text.replace(STYLE_PARA_RE, "").trim();
  return rest ? `${para}\n\n${rest}` : para;
}

/** Alias for stripStyleParagraph (paragraph-scoped Style section). */
export const removeStyleParagraph = stripStyleParagraph;

/** Split a prompt into its Style / content / Brand paragraphs. The first
 *  `Style:` and `Brand identity:` paragraphs become the boxes; everything
 *  else (including @[tag] paragraphs) is content. */
export interface PromptBoxes {
  style: string;
  content: string;
  brand: string;
}

export function parsePromptBoxes(prompt: string): PromptBoxes {
  const boxes: PromptBoxes = { style: "", content: "", brand: "" };
  // Pull out the first Style / Brand paragraph but leave the remaining text
  // byte-for-byte intact — the content box is the user's own prompt, so its
  // paragraph structure and indentation must survive the decompose/compose
  // round trip. (A per-paragraph trim here used to flatten pasted text.)
  let rest = prompt;
  const style = STYLE_PARA_RE.exec(rest);
  if (style) {
    boxes.style = style[0].replace(/^(\n\n)?Style:[ \t]*/, "").trim();
    rest = rest.slice(0, style.index) + rest.slice(style.index + style[0].length);
  }
  const brand = BRAND_PARA_RE.exec(rest);
  if (brand) {
    boxes.brand = brand[0].replace(/^(\n\n)?Brand identity:[ \t]*/, "").trim();
    rest = rest.slice(0, brand.index) + rest.slice(brand.index + brand[0].length);
  }
  boxes.content = rest.replace(/^\n+|\n+$/g, "");
  return boxes;
}

/** Rebuild the prompt from the three boxes (style → content → brand). */
export function composePromptBoxes(b: PromptBoxes): string {
  const paras: string[] = [];
  const style = b.style.replace(/\n\s*\n/g, "\n").trim();
  if (style) paras.push(`Style: ${style}`);
  const content = b.content.replace(/^\n+|\n+$/g, "");
  if (content.trim()) paras.push(content);
  if (b.brand.trim()) paras.push(`Brand identity: ${b.brand.replace(/\n\s*\n/g, "\n").trimEnd()}`);
  return paras.join("\n\n");
}

/** The obsolete "Reference images by id" alias clause appended to legacy prompts. */
const REFERENCE_CLAUSE_RE = /(?:\n+|^)Reference images by id[^\n]*(?:\n*)$/;

/** Remove the obsolete reference-alias clause from a stored or edited prompt. */
export function stripReferenceClause(prompt: string): string {
  return prompt.replace(REFERENCE_CLAUSE_RE, "").trim();
}

// ---- loose JSON from model/MCP prose --------------------------------------

/** Strip code fences and stray prose around a model/MCP reply. */
function looseJsonBody(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

/** Extract a JSON object from prose; null when none can be parsed. */
export function parseJsonLooseObject(text: string): Record<string, unknown> | null {
  const t = looseJsonBody(text);
  try {
    const j = JSON.parse(t);
    if (j && typeof j === "object" && !Array.isArray(j)) return j as Record<string, unknown>;
  } catch { /* fall through to bracket extraction */ }
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const j = JSON.parse(t.slice(start, end + 1));
    if (j && typeof j === "object" && !Array.isArray(j)) return j as Record<string, unknown>;
  } catch { /* not JSON after all */ }
  return null;
}

/** Extract a JSON array from prose; null when none can be parsed. */
export function parseJsonLooseArray(text: string): unknown[] | null {
  const t = looseJsonBody(text);
  try {
    const j = JSON.parse(t);
    if (Array.isArray(j)) return j;
  } catch { /* fall through to bracket extraction */ }
  const start = t.indexOf("[");
  const end = t.lastIndexOf("]");
  if (start === -1 || end <= start) return null;
  try {
    const j = JSON.parse(t.slice(start, end + 1));
    if (Array.isArray(j)) return j;
  } catch { /* not JSON after all */ }
  return null;
}

// ---- media helpers ----------------------------------------------------------

/** Decode a `data:<mime>;base64,<payload>` URL into raw bytes (chunked so
 *  multi-MB base64 never hits a single-string decode limit). Env-agnostic:
 *  uses the global `atob`, no Buffer. Null when the URL isn't a valid data URL. */
export function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) return null;
  const header = dataUrl.slice(0, comma);
  if (!header.includes(";base64")) return null;
  try {
    const clean = dataUrl.slice(comma + 1).replace(/\s/g, "");
    const chunkSize = 32768; // multiple of 4 so chunk padding stays valid
    const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    const totalLen = Math.ceil((clean.length * 3) / 4) - padding;
    const bytes = new Uint8Array(totalLen);
    let offset = 0;
    for (let i = 0; i < clean.length; i += chunkSize) {
      const slice = clean.slice(i, i + chunkSize);
      const bin = atob(slice);
      for (let j = 0; j < bin.length; j++) bytes[offset++] = bin.charCodeAt(j);
    }
    return offset === bytes.length ? bytes : bytes.slice(0, offset);
  } catch {
    return null;
  }
}

/** A URL pointing at a raster image (png/jpeg/webp/gif), global for matchAll. */
export const IMAGE_URL_RX = /https:\/\/[^\s"')\]}>]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s"')\]}>]*)?/gi;
/** A URL pointing at a video file (mp4/webm/mov/m4v). */
export const VIDEO_URL_RX = /https:\/\/[^\s"')\]}>]+\.(?:mp4|webm|mov|m4v)(?:\?[^\s"')\]}>]*)?/i;
/** File-extension match for image URIs (from a content item, not a URL scan). */
export const IMAGE_URI_EXT_RX = /\.(?:png|jpe?g|webp)(?:\?|$)/i;
/** File-extension match for video URIs. */
export const VIDEO_URI_EXT_RX = /\.(?:mp4|webm|mov|m4v)(?:\?|$)/i;
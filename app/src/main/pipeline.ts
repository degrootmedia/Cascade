/**
 * Pipeline orchestration — guided, fixed steps (NOT a free-form agent loop).
 * Step 1: script text -> scenes/shots JSON via one bounded LLM call ->
 * normalized two-column markdown + Production state.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
// Soft dependency: JPEG conversion needs Electron's nativeImage, but this
// module must also load outside Electron (vitest). Files still save without
// it — only the JPEG conversion falls back to the original bytes.
let nativeImage: typeof import("electron").nativeImage | undefined;
void import("electron")
  .then((m) => {
    nativeImage = m.nativeImage;
  })
  .catch(() => {});
import { ChatClient } from "@core";
import { syncOutputEdge, videoNodeCanvasId, videoEdgeId, editVideoEdgeId } from "../shared/graph/connect.js";
import {
  addRefTag,
  dataUrlToBytes,
  escapeRegExp,
  parseJsonLooseArray,
  parseJsonLooseObject,
  parsePromptBoxes,
  refTagMatches,
  refTagNames,
  refTagPattern,
  removeRefTag,
  replaceSourceTag,
  renameRefTag,
  renameRefTags,
  stripBrandParagraph,
  stripReferenceClause,
  stripStyleParagraph,
} from "../shared/prompt-grammar.js";
import { isTweenGenKeyframe, isVideoEditFamilyMode, parseEditNodeKeyframe, TWEEN_KEY_EDITGEN, editNodeKeyframe, sequenceSelectedTake, recordSequenceVideoGen } from "../shared/ipc.js";
import { findGeneration, generationInUse, generationInUseMessage, removeGeneration } from "../shared/generations.js";
import { animaticTakeUse, clipMediaPath } from "../shared/animatic-takes.js";
import { draftExpiresAt, sizeName, takeDraft } from "../shared/draft.js";
import type { SequenceGraphData, SequencePromptSlot, TakeCredits, TakeDraft } from "../shared/ipc.js";
import { styleFrameForShot, withLookClause, ensureLookSeed, brandClauseText } from "../shared/look.js";
import { CHARACTER_SHEET_TEMPLATE, EDIT_IMAGE_TEMPLATE, renderPromptTemplate } from "../shared/prompt-templates.js";
import { isBrandAttached, promptRefsFor, renderPromptText, renderShotPrompt, stripSharedSections, styleEdgePresent } from "../shared/graph/render.js";
import { videoNodesFor } from "../shared/graph/materialize.js";
import { resolveSelectedOutput, resolveShotDisplay } from "../shared/selected-output.js";
import { buildRefNameIndex, canonicalRefName, collisionFreeRefName, copiesThatFollow, legacyDupBase, planReferenceRenames, refAliasConflict, refLookupKey, referenceNameError, sanitizeAliases, sanitizeReferenceName, type PlannedRename } from "../shared/ref-names.js";
import type { ReferenceCategory, ReferenceSaveOptions } from "../shared/ipc/production.js";
import { cleanReferenceCategoryName, findReferenceCategoryByName, referenceCategoryNameError } from "../shared/ref-categories.js";
import { createMediaService, type MediaService } from "./media.js";
import type { Production, ProductionScene, ProductionShot, GraphGenItem, GraphEditNode, GraphVideoNode, GraphSource, 
GenParams, TweenBlock, ProductionStyle, CustomRef, UpscaleData, PendingImageGen, PendingVideoGen, PendingVideoTarget, ReceiptSink, JobReceipts, ShotSequence, BoardRepairReport, BoardRelinkProposal, BoardPipeRestore } from "../shared/ipc.js";
import * as shotter from "./shotter.js";
import { extractVideoStillFrame, videoStillName } from "./video-still.js";
import { queueVideoFilePostProcess } from "./video-faststart.js";
import { prewarmMediaThumbnail } from "./thumbnails.js";
import type { VideoStillDeps } from "./video-still.js";
import { ref720pName, transcodeVideoFileTo720p } from "./video-ref.js";
import type { VideoRef720Deps } from "./video-ref.js";
import { createGenerationQueue } from "./providers/generation-queue.js";
import { extractScriptText, isGoogleDocUrl } from "./scripting.js";
import type { CharacterSheet, CharacterSheetView, MagicBible, MagicBibleShotPlan, ProductRef, SuggestedReference } from "../shared/ipc.js";
import { canonicalizeMagicPromptTags, computeUnresolvedMagicRefs, isMagicCitablePurpose, magicCastNeeds, magicCastReviewCount, magicRefRoster, styleTaggedRefIds, type MagicRefRosterEntry } from "../shared/magic-refs.js";

/** Cap on script text sent to the model (chars). ~20k tokens — safe for all chat models. */
const MAX_SCRIPT_CHARS = 80_000;

export type EmitFn = (message: string, level?: "info" | "error" | "done") => void;

/** Scene/shot JSON the model is asked for (unchecked — normalized after parse). */
interface RawScene {
  title?: unknown;
  shots?: Array<{ audio?: unknown; visual?: unknown }>;
}

interface RawCharacter {
  name?: unknown;
  key?: unknown;
}

function systemMessage(): { role: "system"; content: string } {
  return {
    role: "system",
    content:
      "You are a precise script breakdown assistant for an animation pipeline. " +
      "You reply with JSON only — no prose, no markdown fences.",
  };
}

/** Worked example shipped inside the breakdown prompt so smaller models can
 *  copy the block-pairing behavior instead of inferring it from rules alone. */
const BREAKDOWN_EXAMPLE = `EXAMPLE — a script in alternating VO/visual blocks, and its correct breakdown:

Script excerpt:
"VO: Every mile tells a story. The road tests you — your focus, your patience, your rig.
VISUAL: A semi rolls down a two-lane highway at dawn. The driver's hands stay steady on the wheel as the truck takes a curve.
VO: That's why every seat we build starts with one question.
VISUAL: Close on the seat cushion as the driver settles in. The cab rocks gently over a bump; the driver stays level."

Correct breakdown:
{ "scenes": [ { "title": "Opening", "shots": [
  { "audio": "Every mile tells a story.", "visual": "A semi rolls down a two-lane highway at dawn." },
  { "audio": "The road tests you — your focus, your patience, your rig.", "visual": "The driver's hands stay steady on the wheel as the truck takes a curve." },
  { "audio": "That's why every seat we build starts with one question.", "visual": "Close on the seat cushion as the driver settles in. The cab rocks gently over a bump; the driver stays level." }
] } ], "characters": [], "products": [] }

Note how the third shot keeps the whole VO sentence and takes both visual beats, because its block has one VO sentence and a two-beat visual — the pairing is resolved inside the block instead of drifting.`;

export function breakdownPrompt(scriptText: string, missingLines: string[] = []): { role: "user"; content: string } {
  return {
    role: "user",
    content:
      "Break this script into an animation shot list.\n\n" +
      "Rules:\n" +
      "- FIRST, segment by the script's own structure. Split the script into blocks using its scene headings, blank-line paragraph breaks, and any explicit labels (VO:, AUDIO:, VISUAL:, VIDEO:, SFX:). When the script labels its audio and visuals explicitly, those labels are authoritative — follow them exactly and only infer where labels are missing.\n" +
      "- A SCENE is a location/time change or a major beat (use the script's own scene headings when present; otherwise group paragraphs sensibly).\n" +
      "- A SHOT is the smallest Audio/Visual unit. Default: one shot per VO sentence (or per dialogue line), paired with the visual that plays under it.\n" +
      "- PAIR WITHIN BLOCKS, AND RE-SYNC AT EVERY BLOCK BOUNDARY. A visual belongs to the VO block it sits in (the VO immediately before or after it, per the script's layout). Work through a block's VO sentences and visual beats in order, pairing them in sequence. If a block's counts don't match, resolve the mismatch INSIDE that block (merge beats or split a long sentence at a clause boundary) — never let a pairing drift into the next block. One early mismatch must not shift every later pairing.\n" +
      "- SEMANTIC CHECK: a shot's visual must show what that shot's VO is talking about at that moment. If the next visual in sequence plainly belongs to a different VO line, re-pair within the block before moving on.\n" +
      "- TIMING SANITY: spoken VO runs about 2.5 words per second. If a visual describes a long multi-action sequence but its block has several VO sentences, spread the visual beats across those sentences in order instead of loading one shot.\n" +
      "- COVERAGE AND ORDER: use every sentence of the script exactly once, in its original order. Nothing dropped, nothing invented, nothing reordered. A visual passage with no VO becomes a shot with \"\" audio (add (SFX: …) only when the script implies sound). Keep the author's exact wording in \"audio\", including who is speaking when the script names a speaker.\n" +
      "- Keep the author's wording for dialogue; describe the visual concretely (subject, framing, action). If the script gives action description, use it for \"visual\".\n" +

      "- Do NOT number shots — numbers are assigned by the pipeline.\n" +
      "- List every named CHARACTER that appears (\"key\": a one-line visual descriptor from the script, \"\" if none given).\n" +
      "- List any named PRODUCTS (branded items, packaging, hero objects) that must look consistent.\n" +
      "- BEFORE REPLYING, self-check: walk the script top to bottom and confirm every sentence appears exactly once across your \"audio\" and \"visual\" fields, in order, and that each shot's visual matches its audio. Fix any mismatch you find, then reply with the JSON only.\n\n" +
      'Reply with exactly this JSON shape:\n' +
      '{\n  "scenes": [\n    { "title": "Scene heading or short name", "shots": [ { "audio": "…", "visual": "…" } ] }\n  ],\n' +
      '  "characters": [ { "name": "…", "key": "…" } ],\n' +
      '  "products": [ "Product name" ]\n}\n\n' +
      BREAKDOWN_EXAMPLE +
      "\n\n" +
      "SCRIPT:\n" +
      scriptText +
      (missingLines.length
        ? "\n\nCOVERAGE FIX REQUIRED: A previous attempt at this breakdown DROPPED the following script lines. " +
          'Your breakdown MUST include every one of them, word for word, in a shot\'s "audio" or "visual", in script order:\n' +
          missingLines.map((line) => `- ${line}`).join("\n")
        : ""),
  };
}

/** Parse the model's reply as JSON, tolerating fences and stray prose around it. */
export function parseBreakdownJson(raw: string): { scenes: RawScene[]; characters?: RawCharacter[]; products?: unknown[] } {
  const parsed = parseJsonLooseObject(raw);
  if (!parsed || !Array.isArray(parsed.scenes)) throw new Error("Model reply contained no JSON object");
  return parsed as { scenes: RawScene[]; characters?: RawCharacter[]; products?: unknown[] };
}

/** Coerce unchecked model JSON into typed scenes with fresh ids and global 100-grid numbers. */
export function normalizeScenes(raw: { scenes: RawScene[] }): ProductionScene[] {
  const scenes: ProductionScene[] = [];
  let shotNumber = shotter.FIRST_NUMBER;
  let sceneNum = 1;
  for (const rs of raw.scenes ?? []) {
    const shots: ProductionShot[] = [];
    for (const rshot of rs.shots ?? []) {
      const audio = typeof rshot?.audio === "string" ? rshot.audio.trim() : "";
      const visual = typeof rshot?.visual === "string" ? rshot.visual.trim() : "";
      if (!audio && !visual) continue; // skip empty noise rows
      shots.push(shotter.newShot(shotNumber, audio, visual));
      shotNumber = shotter.nextNumber(shotNumber);
    }
    if (!shots.length) continue; // scene with no shots = parsing noise
    scenes.push({
      number: sceneNum++,
      title: typeof rs.title === "string" && rs.title.trim() ? rs.title.trim() : `Scene ${sceneNum}`,
      shots,
    });
  }
  return scenes;
}

/** A block label at the start of a line (`VO:`, `VISUAL:`, …) — structure
 *  markup, not script content, so coverage matching ignores it. */
const SCRIPT_BLOCK_LABEL = /^\s*(?:VO|V\.O\.|AUDIO|VISUAL|VIDEO|SFX|SOUND)\s*:\s*/i;

/**
 * Split a source script into its sentences for the coverage check. Block
 * labels and scene-heading lines (INT./EXT./SCENE n) are dropped, and only
 * punctuated sentences of 3+ words count — headings, speaker cues, and
 * fragments would otherwise flood the warning with false positives. The
 * prompt asks the model for the author's exact wording, so a real sentence
 * missing from every shot's audio/visual is a dropped line, not a paraphrase
 * to excuse.
 */
export function splitScriptSentences(scriptText: string): string[] {
  const cleaned = (scriptText ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:INT\.|EXT\.|INT\/EXT\.?|SCENE\s+\d+\b)/i.test(line))
    .map((line) => line.replace(SCRIPT_BLOCK_LABEL, ""))
    .join(" ");
  const sentences: string[] = [];
  for (const match of cleaned.match(/[^.!?…]+[.!?…]+["'”’")\]]*/g) ?? []) {
    const sentence = match.replace(/\s+/g, " ").trim().replace(SCRIPT_BLOCK_LABEL, "");
    if (normalizeForCoverage(sentence).split(" ").filter(Boolean).length >= 3) sentences.push(sentence);
  }
  return sentences;
}

/** Comparison form for coverage: case, punctuation, dashes, curly quotes,
 *  and apostrophes all normalized away so trivial typographic drift in the
 *  model's reply never reads as a dropped line. */
function normalizeForCoverage(text: string): string {
  return (text ?? "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface BreakdownCoverage {
  /** Every countable sentence in the source script, in script order. */
  sentences: string[];
  /** Sentences (deduped, author's wording) found in no shot's audio/visual. */
  missing: string[];
}

/**
 * Deterministic coverage check (Item 3): every script sentence must appear
 * in some shot's audio or visual, matched tolerantly via
 * normalizeForCoverage. All shots are joined into one haystack in order, so
 * a long sentence split across consecutive shots at a clause boundary still
 * counts as covered. Warning-only — ingest never blocks on this.
 */
export function checkBreakdownCoverage(scriptText: string, scenes: ProductionScene[]): BreakdownCoverage {
  const sentences = splitScriptSentences(scriptText);
  const haystack =
    " " +
    normalizeForCoverage(scenes.flatMap((s) => s.shots).map((shot) => `${shot.audio} ${shot.visual}`).join(" ")) +
    " ";
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const sentence of sentences) {
    const needle = normalizeForCoverage(sentence);
    if (!needle || seen.has(needle)) continue;
    seen.add(needle);
    if (!haystack.includes(` ${needle} `)) missing.push(sentence);
  }
  return { sentences, missing };
}

/** Merge freshly extracted character names with any already on the production
 *  (matched case-insensitively by name) so re-ingesting never drops artwork. */
export function mergeCharacters(raw: RawCharacter[] | undefined, existing: CharacterSheet[]): CharacterSheet[] {
  const out: CharacterSheet[] = [];
  for (const rc of raw ?? []) {
    const name = typeof rc?.name === "string" ? rc.name.trim() : "";
    if (!name) continue;
    if (out.some((c) => c.name.toLowerCase() === name.toLowerCase())) continue;
    const prev = existing.find((c) => c.name.toLowerCase() === name.toLowerCase());
    out.push({
      id: prev?.id ?? `char-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: prev?.name ?? name,
      key: typeof rc?.key === "string" && rc.key.trim() ? rc.key.trim() : prev?.key ?? "",
      artwork: prev?.artwork,
    });
  }
  // Keep any existing characters the model didn't mention (user may have added them).
  for (const c of existing) {
    if (!out.some((o) => o.id === c.id)) out.push(c);
  }
  return out;
}

/** Same merge for product names. */
export function mergeProducts(raw: unknown[] | undefined, existing: ProductRef[]): ProductRef[] {
  const out: ProductRef[] = [];
  for (const rp of raw ?? []) {
    const name = typeof rp === "string" ? rp.trim() : typeof (rp as { name?: unknown })?.name === "string" ? ((rp as { name: string }).name).trim() : "";
    if (!name) continue;
    if (out.some((p) => p.name.toLowerCase() === name.toLowerCase())) continue;
    const prev = existing.find((p) => p.name.toLowerCase() === name.toLowerCase());
    out.push({
      id: prev?.id ?? `prod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: prev?.name ?? name,
      artwork: prev?.artwork,
    });
  }
  for (const p of existing) {
    if (!out.some((o) => o.id === p.id)) out.push(p);
  }
  return out;
}

/** Convert model discoveries into suggestions; they are not active references until approved. */
export function suggestedReferences(rawCharacters: RawCharacter[] | undefined, rawProducts: unknown[] | undefined): SuggestedReference[] {
  const out: SuggestedReference[] = [];
  const add = (name: string, kind: SuggestedReference["kind"], key?: string) => {
    if (!name || out.some((r) => r.name.toLowerCase() === name.toLowerCase())) return;
    out.push({ id: `${kind === "character" ? "suggest-char" : "suggest-prod"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, name, kind, key: key || undefined });
  };
  for (const c of rawCharacters ?? []) {
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (name) add(name, "character", typeof c.key === "string" ? c.key.trim() : undefined);
  }
  for (const p of rawProducts ?? []) {
    const name = typeof p === "string" ? p.trim() : typeof (p as { name?: unknown })?.name === "string" ? String((p as { name: string }).name).trim() : "";
    if (name) add(name, "product");
  }
  return out;
}

/** Two-column A/V markdown, one table per scene (the human-readable artifact). */export function scriptMarkdown(name: string, scenes: ProductionScene[]): string {
  const lines: string[] = [`# ${name} — Shot Breakdown`, ""];
  for (const scene of scenes) {
    lines.push(`## Scene ${scene.number} — ${scene.title}`, "");
    lines.push("| Shot | Audio | Visual |", "|------|-------|--------|");
    for (const shot of scene.shots) {
      const a = shot.audio.replace(/\|/g, "\\|").replace(/\n/g, " ");
      const v = shot.visual.replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${shot.number} | ${a} | ${v} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** Inverse of `scriptMarkdown`: parse a written shot-breakdown artifact back
 *  into scenes/shots, preserving each shot's original 4-digit number (fresh
 *  ids — the old document's ids are unrecoverable). The folder-import recovery
 *  path uses this so an existing production folder rebuilds its breakdown
 *  deterministically, without a model call. Tolerant by design: unknown lines,
 *  duplicate/invalid shot numbers, and scenes with no readable rows are
 *  skipped; the `animaticMarkdown` duration-column table also parses (columns
 *  are located by header name). `name` is the H1 production title when the
 *  `# … — Shot Breakdown` heading is present. */
export function parseScriptMarkdown(md: string): { name?: string; scenes: ProductionScene[] } {
  const scenes: ProductionScene[] = [];
  const seenNumbers = new Set<string>();
  let name: string | undefined;
  let current: ProductionScene | null = null;
  let audioCol = 1;
  let visualCol = 2;
  const ensureScene = (): ProductionScene => {
    if (!current) {
      current = { number: scenes.length + 1, title: `Scene ${scenes.length + 1}`, shots: [] };
      scenes.push(current);
    }
    return current;
  };
  for (const rawLine of (md ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const h1 = /^#\s+(.+?)\s+—\s+Shot Breakdown\s*$/.exec(line);
    if (h1) {
      if (!name) name = h1[1].trim() || undefined;
      continue;
    }
    const h2 = /^##\s+Scene\s+\d+\s*[—-]\s*(.*)$/.exec(line);
    if (h2) {
      current = { number: scenes.length + 1, title: h2[1].trim() || `Scene ${scenes.length + 1}`, shots: [] };
      scenes.push(current);
      continue;
    }
    if (!line.startsWith("|")) continue;
    // Split on unescaped pipes (the writers escape literal pipes as `\|`).
    const cells = line
      .replace(/\\\|/g, "\u0000")
      .split("|")
      .slice(1, -1)
      .map((c) => c.replace(/\u0000/g, "|").trim());
    if (cells.length < 3) continue;
    if (cells[0].toLowerCase() === "shot") {
      const a = cells.findIndex((c) => c.toLowerCase() === "audio");
      const v = cells.findIndex((c) => c.toLowerCase() === "visual");
      if (a > 0) audioCol = a;
      if (v > 0) visualCol = v;
      continue;
    }
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue; // separator row
    const number = cells[0];
    if (!shotter.isValidNumber(number) || seenNumbers.has(number)) continue;
    seenNumbers.add(number);
    ensureScene().shots.push(shotter.newShot(number, cells[audioCol] ?? "", cells[visualCol] ?? ""));
  }
  const kept = scenes.filter((s) => s.shots.length);
  kept.forEach((s, i) => { s.number = i + 1; });
  return { name, scenes: kept };
}

/** Absolute path of a production asset that lives inside its folder. Realpath-verified so symlinks cannot escape. */
/** Absolute path of a production asset inside `folder` (folder-only:
 *  no production document load — the media-serving hot path uses this). */
export function assetPathInFolder(folder: string, rel: string): string {
  return assetPathWithFolder(folder, rel);
}

function assetPathWithFolder(folder: string, rel: string): string {
  if (typeof rel !== "string" || rel.trim() === "" || rel.includes("\0")) {
    throw new Error(`Refusing to touch outside the production folder: ${rel}`);
  }
  const abs = path.resolve(folder, rel);
  const root = path.resolve(folder);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`Refusing to touch outside the production folder: ${rel}`);
  }
  // Realpath containment: a symlink inside the folder pointing at /etc, ~/.ssh
  // etc. must not pass. Verify the deepest existing ancestor; creation paths
  // (non-existent targets) are still validated.
  try {
    let cur = abs;
    const tail: string[] = [];
    for (;;) {
      try {
        const resolved = path.join(fs.realpathSync(cur), ...tail.reverse());
        const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
        if (resolved !== realRoot && !resolved.startsWith(realRoot + path.sep)) {
          throw new Error(`Refusing to touch outside the production folder: ${rel}`);
        }
        break;
      } catch (e: unknown) {
        if ((e as Error)?.message?.startsWith("Refusing to touch")) throw e;
        if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
        const parent = path.dirname(cur);
        if (parent === cur) throw new Error(`Refusing to touch outside the production folder: ${rel}`);
        tail.push(path.basename(cur));
        cur = parent;
      }
    }
  } catch (e: unknown) {
    if ((e as Error)?.message?.startsWith("Refusing to touch")) throw e;
    // Still fail closed, but name the real cause: an I/O error (EPERM from a
    // sync client such as Dropbox briefly holding a fresh file) is not an
    // escape, and calling it one hides what actually went wrong.
    throw new Error(`Couldn't verify ${rel} is inside the production folder: ${(e as Error)?.message ?? String(e)}`);
  }
  return abs;
}

/** Absolute path of a production asset that lives inside its folder. Realpath-verified so symlinks cannot escape. */
export function assetPath(p: Production, rel: string): string {
  return assetPathWithFolder(p.meta.folder, rel);
}

/** Async boundary validator for pipeline asset paths entering main. */
export async function validateAssetPath(p: Production, rel: string): Promise<string> {
  if (typeof rel !== "string" || rel.trim() === "") {
    throw new Error("assetPath is required.");
  }
  return assetPath(p, rel);
}

/**
 * The one media file service (architecture hardening, brief recommendation
 * 1): every registration, adoption, move, and deletion of production media
 * rides through here, keeping the production's media registry in lockstep
 * with the files on disk. `assetPath` (above) is the realpath-verified
 * workspace resolver — a function declaration, so it hoists.
 */
export const mediaFiles: MediaService = createMediaService({ resolveAbs: assetPath });

/**
 * Move an audio asset into <dir>/archive instead of deleting it, so replaces
 * and regenerations never destroy the previous take. Handles name collisions
 * in the archive by appending a numeric suffix. No-op when the file is
 * missing. `rel` uses forward slashes (e.g. "voiceover/voiceover.mp3").
 */
export function archiveAsset(p: Production, rel: string): void {
  if (!rel) return;
  const src = assetPath(p, rel);
  if (!fs.existsSync(src)) return;
  const slash = rel.lastIndexOf("/");
  const dir = slash >= 0 ? rel.slice(0, slash) : "";
  const archiveDir = dir ? `${dir}/archive` : "archive";
  fs.mkdirSync(assetPath(p, archiveDir), { recursive: true });
  const base = rel.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const name = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let dest = `${archiveDir}/${base}`;
  let i = 1;
  while (fs.existsSync(assetPath(p, dest))) {
    dest = `${archiveDir}/${name} (${i})${ext}`;
    i++;
  }
  try {
    fs.renameSync(src, assetPath(p, dest));
  } catch {
    // Fall back to copy+unlink if a straight rename isn't possible.
    try {
      fs.copyFileSync(src, assetPath(p, dest));
      fs.unlinkSync(src);
    } catch { /* leave it in place rather than destroy it */ }
  }
}

/**
 * Step 2 helper — one bounded LLM call that rewrites the user's style notes
 * into a tighter master visual-style prompt. Returns the refined text only;
 * the caller decides whether to keep it.
 */
export async function refineStylePrompt(
  style: string,
  scriptExcerpt: string,
  apiKey: string,
  model: string,
  baseUrl?: string
): Promise<string> {
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      {
        role: "system",
        content:
          "You polish visual style prompts for an image/animation generation pipeline. " +
          "Reply with the refined prompt only — no quotes, no explanation, no markdown.",
      },
      {
        role: "user",
        content:
          "Refine this rough visual style description into a clear, concrete master style prompt " +
          "suitable for prefixing every image-generation request in an animated production. " +
          "Keep the user's intent and named styles/artists; add useful specifics (medium, palette, " +
          "lighting, line treatment) only where the user was vague. AT MOST 3 SENTENCES.\n\n" +
          "STYLE NOTES:\n" + style +
          (scriptExcerpt ? "\n\nSCRIPT EXCERPT (for tone only — do not describe scenes):\n" + scriptExcerpt : ""),
      },
    ],
    600
  );
  const refined = text.trim().replace(/^["']|["']$/g, "");
  if (!refined) throw new Error("The style refinement came back empty.");
  return refined;
}

/**
 * Step 2 character builder — one bounded LLM call that polishes the user's
 * rough character description into a concrete visual description (appearance,
 * build, outfit, distinguishing features) suitable as the subject of a
 * character-sheet generation. Only the description is refined — the always-on
 * sheet framing (full body + face inset, neutral on gray) is added later by
 * characterSheetPrompt(), so this must not emit any of that structure.
 */
export async function refineCharacterDescription(
  description: string,
  scriptExcerpt: string,
  apiKey: string,
  model: string,
  baseUrl?: string
): Promise<string> {
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      {
        role: "system",
        content:
          "You polish character descriptions for an image/animation generation pipeline. " +
          "Reply with the refined description only — no quotes, no explanation, no markdown.",
      },
      {
        role: "user",
        content:
          "Refine this rough character description into a clear, concrete visual description " +
          "for a character reference sheet. Keep the user's intent; add useful specifics " +
          "(build, age, skin/hair/eye details, outfit, distinguishing features, materials) " +
          "only where the user was vague. Do NOT mention a full body shot, face closeup, pose, " +
          "expression, lighting, background, or image layout — the pipeline adds that framing " +
          "itself. AT MOST 2 SENTENCES.\n\n" +
          "CHARACTER DESCRIPTION:\n" + description +
          (scriptExcerpt ? "\n\nSCRIPT EXCERPT (for tone only — do not describe scenes):\n" + scriptExcerpt : ""),
      },
    ],
    600
  );
  const refined = text.trim().replace(/^["']|["']$/g, "");
  if (!refined) throw new Error("The character description refinement came back empty.");
  return refined;
}

/**
 * Step 2 helper — one bounded LLM call that fans the user's rough style notes
 * out into up to 5 distinct named visual styles (a short name + a self-contained
 * generation prompt each). The renderer numbers them 1..N and persists them as
 * the production's `styles` set, which drives the per-shot style picker in Step 3.
 */
export async function generateStyleSet(
  notes: string,
  scriptExcerpt: string,
  apiKey: string,
  model: string,
  maxStyles = 5,
  baseUrl?: string
): Promise<{ name: string; prompt: string }[]> {
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      {
        role: "system",
        content:
          "You are a visual style director for an animation pipeline. Reply with JSON only — a single array, no markdown fences, no prose.",
      },
      {
        role: "user",
        content:
          `Turn the rough style notes below into ${maxStyles === 1 ? "1 style" : `up to ${maxStyles} distinct styles`} for one animated production. ` +
          "Each style must be a genuinely different look (different medium, palette, rendering, line treatment) so a director can assign " +
          "different scenes to different looks.\n\n" +
          'For each style return exactly: { "name": a short intuitive label (2–4 words), "prompt": a self-contained generation prompt (AT MOST 3 sentences) }.\n' +
          "Aim for the number of styles that genuinely fit the notes (2–5); never pad to the max with near-identical looks. " +
          "Keep each prompt concrete (medium, palette, lighting, texture) and usable standalone as a style prefix.\n\n" +
          'Reply with JSON only, an array: [ { "name": "...", "prompt": "..." } ]\n\n' +
          "STYLE NOTES:\n" + notes +
          (scriptExcerpt ? "\n\nSCRIPT EXCERPT (for tone only — do not describe scenes):\n" + scriptExcerpt : ""),
      },
    ],
    2000
  );
  // Parse a top-level JSON array (tolerate fences / trailing prose).
  const arr = parseJsonLooseArray(text);
  if (!arr) throw new Error("Style generation returned no JSON array.");
  const out: { name: string; prompt: string }[] = [];
  for (const item of arr.slice(0, maxStyles)) {
    const o = (item ?? {}) as Record<string, unknown>;
    const name = String(o.name ?? "").trim();
    const prompt = String(o.prompt ?? "").trim();
    if (!name || !prompt) continue;
    out.push({ name: name.slice(0, 60), prompt: prompt.slice(0, 600) });
  }
  if (!out.length) throw new Error("Style generation came back empty — try clearer notes.");
  return out;
}

/**
 * Step 2 helper — one bounded multimodal LLM call that looks at a reference
 * image and distills its look into a single named style ({ name, prompt }).
 * The caller must verify the active model supports image input first.
 */
export async function stylePromptFromImage(
  imageDataUrl: string,
  scriptExcerpt: string,
  apiKey: string,
  model: string,
  baseUrl?: string
): Promise<{ name: string; prompt: string }> {
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      {
        role: "system",
        content:
          "You are a visual style director for an animation pipeline. Reply with JSON only — no markdown fences, no prose.",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "Analyze the attached image's visual style and turn it into one generation style for an animated production.\n" +
              'Return exactly: { "name": a short intuitive label for the look (2–4 words), "prompt": a self-contained style prompt }.\n' +
              "Describe only the style (medium, palette, lighting, line/texture, rendering treatment) — never the specific subject or scene contents. " +
              "The prompt must be AT MOST 3 sentences and usable standalone as a style prefix for image generation.\n\n" +
              (scriptExcerpt
                ? "SCRIPT EXCERPT (for tone only — do not describe scenes):\n" + scriptExcerpt + "\n\n"
                : "") +
              "IMAGE:",
          },
          { type: "image_url", image_url: { url: imageDataUrl } },
        ],
      },
    ],
    700
  );
  const parsed = parseJsonLooseObject(text);
  const name = String(parsed?.name ?? "").trim();
  const prompt = String(parsed?.prompt ?? "").trim();
  if (!prompt) throw new Error("Style generation from image came back empty — try a different image.");
  return {
    name: (name || "From image").slice(0, 60),
    prompt: prompt.slice(0, 600),
  };
}

/**
 * Draft a reference's one-line "what this shows" card from its image
 * (vision). Used for Magic casting/explanations only — never prompt text.
 * Sets `visualSummary` on the reference when empty and returns the
 * production. Throws when the reference has no readable image or the
 * model returns nothing usable (the UI falls back to manual entry).
 */
/** Vision-draft a reference's one-line card into `p` (in memory only). The
 *  caller must not persist the result until the user has reviewed the draft
 *  in the card editor — see the `production:describeReference` handler. */
export async function describeReference(
  p: Production,
  refId: string,
  apiKey: string,
  model: string,
  emit: EmitFn,
  baseUrl?: string,
): Promise<Production> {
  const ref = (p.references ?? []).find((r) => r.id === refId);
  if (!ref) throw new Error("Reference not found.");
  if (ref.visualSummary?.trim()) return p;
  const imageDataUrl = refArtworkDataUrl(p, ref);
  if (!imageDataUrl) throw new Error("This reference has no image to describe yet.");
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      { role: "system", content: "You catalog reference images for an animation pipeline. Reply with JSON only — no markdown fences, no prose." },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "Look at the attached production reference image and catalog it.\n" +
              'Return exactly: { "summary": one line (max 20 words) saying what the image SHOWS — the subject/set and its form, e.g. "Grey 3D blockout of a drawer interior, top-down" or "Red paperclip character, three-quarter view". No style words beyond form. }',
          },
          { type: "image_url", image_url: { url: imageDataUrl } },
        ],
      },
    ],
    300
  );
  const parsed = parseJsonLooseObject(text);
  const summary = String(parsed?.summary ?? "").trim().slice(0, 300);
  if (!summary) throw new Error("The model could not describe this reference — write the card manually.");
  p.references = (p.references ?? []).map((r) => (r.id === refId ? { ...r, visualSummary: summary } : r));
  emit(`Reference card drafted for ${ref.name}: ${summary}`);
  return p;
}

/**
 * Magic Prompt — content-only generation for the full storyboard.
 * The style system stays separate (Style:/Brand paragraphs are not included).
 * Generation parameters (prompt template, rules) live in the magic-prompt
 * skill md file so cascade devs can update them without code changes.
 */
let cachedMagicSkill: string | null | undefined;
export function loadMagicSkillText(): string | null {
  if (cachedMagicSkill !== undefined) return cachedMagicSkill;
  const candidates: string[] = [];
  try {
    // When bundled, __dirname is app/out/main
    const base = typeof __dirname !== "undefined" ? __dirname : process.cwd();
    candidates.push(path.join(base, "magic-prompt.md"));
    candidates.push(path.join(base, "..", "skills", "magic-prompt.md"));
    candidates.push(path.join(base, "..", "..", "skills", "magic-prompt.md"));
    candidates.push(path.join(base, "..", "..", "app", "skills", "magic-prompt.md"));
    candidates.push(path.join(process.cwd(), "skills", "magic-prompt.md"));
    candidates.push(path.join(process.cwd(), "app", "skills", "magic-prompt.md"));
    candidates.push(path.join(process.cwd(), "app", "src", "main", "magic-prompt.md"));
  } catch {}
  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) {
        const t = fs.readFileSync(cand, "utf8");
        if (t.trim()) { cachedMagicSkill = t; return t; }
      }
    } catch {}
  }
  cachedMagicSkill = null;
  return null;
}
export function clearMagicSkillCache(): void { cachedMagicSkill = undefined; }

export function stripMagicLeakage(text: string): string {
  let t = text.trim();
  // Model sometimes leaks Style:/Brand paragraphs despite instructions — strip them
  t = stripStyleParagraph(t);
  t = stripBrandParagraph(t);
  // Also strip stray prefixes like "Content:" or quoted wrappers
  t = t.replace(/^\s*Content:\s*/i, "");
  t = t.replace(/^["']|["']$/g, "");
  return t.trim();
}

/**
 * Canonical key for matching a model-returned shot number to a shot: the
 * numeric value with leading zeros dropped ("0100", "100", and "Shot 0100"
 * all key as "100"). Pure string/number munging so regeneration matching is
 * unit-testable without an LLM call. Returns "" when there are no digits.
 */
export function magicShotNumberKey(raw: unknown): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return "";
  return String(parseInt(digits, 10));
}

/**
 * Magic Prompt Story Bible — the whole-script analysis pass.
 *
 * One bounded call reads the ENTIRE breakdown + reference roster and plans
 * the storyboard as a single story (synopsis, canonical entities, recorded
 * assumptions, per-shot purpose + must-cite references). The per-scene
 * writing pass is then grounded in this bible, so shots agree on who/what
 * things are and which references appear — while each shot's own script
 * visual stays authoritative for what that shot depicts (see the builder
 * below). The bible is persisted on the production (main-owned) and as a
 * human-readable artifact, so assumptions are visible and per-shot
 * regeneration can reuse it without re-deriving the story.
 */

function capStr(raw: unknown, max: number): string {
  return typeof raw === "string" ? raw.trim().slice(0, max) : "";
}

function strList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    const s = capStr(v, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** The roster as the model-facing lines every Magic pass shares: canonical
 *  citable name, purpose, descriptor, aliases, and whether an image exists.
 *  Non-citable refs (style/layout/inspiration) are named only so the model
 *  knows they exist and must never be cast or cited as subjects. */
function magicRosterLines(p: Production): { citeLines: string; styleOnlyNames: string[] } {
  const roster = magicRefRoster(p);
  const lines: string[] = [];
  const styleOnlyNames: string[] = [];
  for (const e of roster) {
    if (!isMagicCitablePurpose(e.purpose)) { styleOnlyNames.push(`${e.name} (${e.purpose})`); continue; }
    const bits: string[] = [e.purpose === "environment" ? "environment" : e.kind];
    if (e.descriptor) bits.push(e.descriptor);
    if (e.category) bits.push(`category: ${e.category}`);
    if (e.aliases.length) bits.push(`also called: ${e.aliases.join(", ")}`);
    bits.push(e.hasArtwork ? "reference image attached" : "no reference image yet");
    lines.push(`- @[${e.name}] (${bits.join("; ")})`);
  }
  return { citeLines: lines.length ? lines.join("\n") : "(none)", styleOnlyNames };
}

/** Hash of everything the bible was derived from; a script edit or roster
 *  change flips it, marking the stored bible stale. Pure. */
export function magicBibleInputHash(p: Production): string {
  const payload = {
    // Schema epoch: bump when the bible contract changes so stored bibles
    // built under the old contract are rebuilt instead of silently reused.
    v: 3,
    scenes: (p.scenes ?? []).map((sc) => ({
      n: sc.number,
      t: sc.title,
      shots: sc.shots.map((s) => [s.number, s.audio, s.visual]),
    })),
    roster: magicRefRoster(p).map((e) => [e.kind, e.name, e.descriptor, e.aliases, e.hasArtwork, e.styleOnly, e.purpose]),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

export function isMagicBibleStale(p: Production): boolean {
  return !p.magicBible || p.magicBible.inputHash !== magicBibleInputHash(p);
}

/** The bible shot plan for one shot number (numeric-value keyed), if any. */
function shotPlanFor(bible: MagicBible | null | undefined, shotNumber: string): MagicBibleShotPlan | undefined {
  if (!bible) return undefined;
  const key = magicShotNumberKey(shotNumber);
  return bible.shotPlans.find((sp) => magicShotNumberKey(sp.number) === key);
}

/** Pure builder for the Story Bible request — the whole breakdown (via the
 *  same `scriptMarkdown` artifact the user sees) + the rich roster. The
 *  stale magic prose is never sent (parrot safeguard). */
export function buildMagicBibleMessages(p: Production, skillText: string | null): MagicPromptMessages {
  const { citeLines, styleOnlyNames } = magicRosterLines(p);
  const styleNames = (p.styles ?? []).map((s) => s.name).filter(Boolean);
  const systemContent =
    "You are a storyboard director analyzing a full script breakdown for an animation pipeline. " +
    "Reply with JSON only — no prose, no markdown fences. You plan CONTENT only — never style language." +
    (skillText ? "\n\nSKILL:\n" + skillText.slice(0, 12000) : "");
  const userContent =
    "Build the STORY BIBLE for this production. Read the WHOLE breakdown first and understand the story as one flow — who is who, where things happen, what is established early and paid off late — then plan every shot as part of that single story.\n\n" +
    "Rules:\n" +
    "- \"worldPremise\": ONE sentence naming the world every frame lives in — scale, place, and what the surroundings are made of (e.g. \"A miniature city inside a household junk drawer, its streets and buildings improvised from drawer contents at paperclip scale\"). Every shot prompt will restate it, because the image model sees one prompt at a time with no memory. Each scene also gets a compressed \"settingAnchor\" in the same spirit.\n" +
    "- Entities: every character, product, location, and recurring prop. Give each ONE canonical visual descriptor (identifying features only — no comparisons to other characters). BIND every entity to the roster reference(s) that depict it in \"refNames\": the roster is the user's actual cast and sets, often with generic or numbered names (\"Main Character\" = the protagonist, \"Environment 02\" = a set, \"Villain 1/2/3\" = the villain group). Judge by name words, category, descriptor, aliases, and story role. A group entity binds ALL its depicting refs. Leaving a visible character or location unbound when a plausible roster entry exists is an ERROR — its reference image will never upload. Omit \"refNames\" ONLY when nothing in the roster could depict the entity.\n" +
    "- Shot plans: one per shot number. \"purpose\" = what the shot does in the story (establish, reveal, reaction, payoff…). \"framing\" should progress with rhythm across cuts, not repeat the same size. \"present\" lists the bible entity names visible (ALWAYS including the shot's location entity). \"mustCite\" lists canonical reference names (without brackets) for every bound entity present — including the LOCATION/environment reference in every shot where surroundings are visible (nearly all). Only roster names, never invented ones.\n" +
    "- Where the script is silent (exact location dressing, who else is in frame, time of day), make a sensible choice and record it in \"assumptions\" so every shot can agree with it.\n" +
    "- CONTENT ONLY in descriptors: no medium/palette/rendering style words.\n" +
    (styleOnlyNames.length ? `- Never cite these style-only references (style context only — they are never uploaded): ${styleOnlyNames.join(", ")}.\n` : "") +
    "\nFULL SCRIPT BREAKDOWN:\n" + scriptMarkdown(p.meta.name, p.scenes).slice(0, 60000) +
    "\nREFERENCES AVAILABLE (cite exactly as @[Name]):\n" + citeLines +
    (styleNames.length ? `\n\nPRODUCTION STYLES (tone context only — do not describe them): ${styleNames.join(", ")}` : "") +
    "\n\nReply with JSON only:\n" +
    "{\n" +
    '  "synopsis": "2-4 sentence story summary",\n' +
    '  "worldPremise": "one-sentence world/setting premise every frame restates",\n' +
    '  "assumptions": ["choice made where the script was silent", ...],\n' +
    '  "scenes": [ { "number": 1, "title": "...", "location": "...", "timeOfDay": "...", "beat": "what happens/changes", "settingAnchor": "compressed standalone setting sentence" } ],\n' +
    '  "entities": [ { "name": "script name", "kind": "character|product|location|prop|other", "descriptor": "canonical visual descriptor", "refNames": ["roster names depicting it"], "bindReason": "short why (name/category/role)", "aliases": ["other script names"] } ],\n' +
    '  "shotPlans": [ { "number": "0100", "purpose": "...", "framing": "wide/medium/closeup + angle", "present": ["entity names"], "mustCite": ["roster names"] } ]\n' +
    "}";
  return { systemContent, userContent };
}

/** Words in a name/descriptor for binding scoring (camelCase-aware, with
 *  light plural stemming so heroes/paperclips/villains match hero/paperclip/villain). */
function bibleTokens(text: string): string[] {
  return (text ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3)
    .map((t) => (t.endsWith("oes") ? t.slice(0, -2) : t.endsWith("sses") || t.endsWith("xes") || t.endsWith("ches") ? t.slice(0, -2) : t.endsWith("s") ? t.slice(0, -1) : t));
}

const ANTAGONIST_TOKENS = new Set(["gang", "villain", "villains", "menacing", "threat", "enemy", "hostile", "evil"]);
const LOCATION_TOKENS = new Set(["environment", "location", "set", "background", "backdrop", "interior", "exterior"]);

/**
 * Deterministic fallback binding for an entity the model left unbound.
 * Roster names in the wild are generic/numbered ("Environment 02",
 * "Villain 1/2/3") with no descriptors, so token overlap alone is weak —
 * category and role words carry the signal. Deliberately conservative for
 * single entities (a wrong character sheet is worse than none); groups may
 * bind several clearly-matching refs. Returns canonical roster names.
 */
function fallbackBindEntity(
  entity: { name: string; kind: string; descriptor: string; aliases?: string[] },
  citable: MagicRefRosterEntry[]
): { names: string[]; reason: string } {
  const nameTokens = new Set([...bibleTokens(entity.name), ...(entity.aliases ?? []).flatMap(bibleTokens)]);
  const textTokens = new Set([...nameTokens, ...bibleTokens(entity.descriptor)]);
  const isGroup = /\b(gang|team|group|squad|heroes|villains)\b/i.test(entity.name) || /^a (team|gang|group) of/i.test(entity.descriptor);
  const isAntagonist = [...textTokens].some((t) => ANTAGONIST_TOKENS.has(t));
  const scored = citable.map((e) => {
    let score = 0;
    for (const t of bibleTokens(e.name)) {
      if (nameTokens.has(t)) score += 3;
      else if (textTokens.has(t)) score += 2;
    }
    for (const a of e.aliases) for (const t of bibleTokens(a)) if (textTokens.has(t)) score += 2;
    const catTokens = bibleTokens(e.category ?? "");
    for (const t of catTokens) if (textTokens.has(t)) score += 2;
    const rosterText = new Set([...bibleTokens(e.name), ...catTokens, ...e.aliases.flatMap(bibleTokens)]);
    if (entity.kind === "location" && [...rosterText].some((t) => LOCATION_TOKENS.has(t))) score += 6;
    if (entity.kind === "location" && catTokens.includes("archive")) score -= 3;
    if (isAntagonist && [...rosterText].some((t) => ANTAGONIST_TOKENS.has(t))) score += 5;
    // Size antonyms are a strong negative signal ("little paperclip" must
    // never bind "Large Paperclip Hero" on token overlap alone).
    const refNameTokens = new Set(bibleTokens(e.name));
    const SMALL = ["little", "small", "tiny", "mini"];
    const LARGE = ["large", "big", "giant", "huge", "oversized"];
    if (SMALL.some((t) => textTokens.has(t)) && LARGE.some((t) => refNameTokens.has(t))) score -= 6;
    if (LARGE.some((t) => textTokens.has(t)) && SMALL.some((t) => refNameTokens.has(t))) score -= 6;
    return { name: e.name, score };
  }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  const reason = entity.kind === "location"
    ? "Matched an environment reference by name/category"
    : isAntagonist
      ? "Matched villain references by role/category"
      : "Matched by name/category";
  if (!scored.length) return { names: [], reason };
  if (isGroup) return { names: scored.filter((s) => s.score >= Math.max(4, scored[0].score - 2)).slice(0, 4).map((s) => s.name), reason };
  const [top, second] = scored;
  return { names: top.score >= 6 && top.score > (second?.score ?? 0) ? [top.name] : [], reason };
}

/** A group entity (gang/team/heroes) may depict through several refs. */
export function isGroupBibleEntity(e: { name: string; descriptor?: string }): boolean {
  return /\b(gang|team|group|squad|heroes|villains)\b/i.test(e.name) || /^a (team|gang|group) of/i.test(e.descriptor ?? "");
}

/** Max reference citations a planned shot may carry into generation. */
export const MAGIC_CITATION_BUDGET = 5;

/**
 * Derive each shot plan's mustCite deterministically with citation
 * discipline (the model's own list both under- and over-cites in practice):
 * characters/products first (primary ref each; groups up to 2), then
 * EXACTLY ONE environment ref (the first bound location present — the
 * immediate set wins over a container/world entity, which is only cited
 * when it is the sole location), then props (primary each). Model-listed
 * extras are kept only when they aren't a second environment. Budget-capped.
 * Mutates the plans; shared by the parser and user-decision reapplication.
 */
export function deriveMagicMustCite(
  p: Production,
  entities: MagicBible["entities"],
  bibleScenes: MagicBible["scenes"],
  shotPlans: MagicBibleShotPlan[],
): void {
  const entityByKey = new Map<string, MagicBible["entities"][number]>();
  for (const e of entities) {
    entityByKey.set(refLookupKey(e.name), e);
    for (const a of e.aliases ?? []) if (!entityByKey.has(refLookupKey(a))) entityByKey.set(refLookupKey(a), e);
  }
  const bound = (e: MagicBible["entities"][number]): string[] => e.refNames?.length ? e.refNames : e.refName ? [e.refName] : [];
  const boundLocations = entities.filter((e) => e.kind === "location" && bound(e).length > 0);
  const locationRefKeys = new Set(boundLocations.flatMap((e) => bound(e).map((n) => refLookupKey(n))));
  const shotSceneNumber = new Map<string, number>();
  for (const sc of p.scenes ?? []) for (const s of sc.shots) shotSceneNumber.set(magicShotNumberKey(s.number), sc.number);
  for (const plan of shotPlans) {
    const present = (plan.present ?? []).map((n) => entityByKey.get(refLookupKey(n))).filter((e): e is MagicBible["entities"][number] => Boolean(e));
    if (present.length && present.every((e) => e.kind === "other")) { plan.mustCite = []; continue; }
    const derived: string[] = [];
    const add = (names: string[]): void => { for (const n of names) if (!derived.includes(n)) derived.push(n); };
    for (const e of present) {
      // A user's explicit multi-map wins over the primary-only discipline
      // (they chose several refs for this subject in Cast & Sets).
      if (e.kind === "character" || e.kind === "product") add(e.boundBy === "user" ? bound(e) : bound(e).slice(0, isGroupBibleEntity(e) ? 2 : 1));
    }
    let env = present.find((e) => e.kind === "location" && bound(e).length > 0);
    if (!env && boundLocations.length) {
      const sceneNum = shotSceneNumber.get(magicShotNumberKey(plan.number));
      const bs = bibleScenes.find((x) => x.number === sceneNum);
      const sceneTokens = new Set([...bibleTokens(bs?.location ?? ""), ...bibleTokens(bs?.title ?? "")]);
      env = boundLocations.find((e) => [...bibleTokens(e.name), ...(e.aliases ?? []).flatMap(bibleTokens)].some((t) => sceneTokens.has(t)))
        ?? (boundLocations.length === 1 ? boundLocations[0] : undefined);
    }
    if (env) add(env.boundBy === "user" ? bound(env).slice(0, 2) : bound(env).slice(0, 1));
    for (const e of present) if (e.kind === "prop") add(e.boundBy === "user" ? bound(e) : bound(e).slice(0, 1));
    // Model-listed extras survive only while still bound to some entity —
    // otherwise a later text-only/unmap decision could never un-cite them.
    const boundNames = new Set(entities.flatMap((e) => bound(e).map((n) => refLookupKey(n))));
    for (const n of plan.mustCite) if (!locationRefKeys.has(refLookupKey(n)) && boundNames.has(refLookupKey(n))) add([n]);
    plan.mustCite = derived.slice(0, MAGIC_CITATION_BUDGET);
  }
}

/** The normalized bible body (hash/stamps are added by the generator). */
export type ParsedMagicBible = Omit<MagicBible, "version" | "inputHash" | "generatedAt" | "model">;

/**
 * Normalize a bible reply against the production. Trust boundaries:
 * `refName`/`mustCite` survive only when they resolve to the roster (by name
 * or alias → canonicalized); shot plans for unknown numbers drop; every
 * string is capped. Returns null when the reply carries nothing usable.
 */
export function parseMagicBibleReply(text: string, p: Production): ParsedMagicBible | null {
  const parsed = parseJsonLooseObject(text) as Record<string, unknown> | null;
  if (!parsed) return null;
  const roster = magicRefRoster(p);
  const citable = roster.filter((e) => isMagicCitablePurpose(e.purpose));
  const canonical = (raw: unknown): string | undefined => {
    const name = capStr(raw, 120);
    return name ? canonicalRefName(citable, name) : undefined;
  };
  const shotNumbers = new Map(
    (p.scenes ?? []).flatMap((sc) => sc.shots).map((s) => [magicShotNumberKey(s.number), s.number])
  );
  const sceneNumbers = new Set((p.scenes ?? []).map((sc) => sc.number));

  const scenes: MagicBible["scenes"] = [];
  for (const raw of Array.isArray(parsed.scenes) ? parsed.scenes : []) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const number = Number(o.number);
    if (!Number.isFinite(number) || !sceneNumbers.has(number)) continue;
    scenes.push({
      number,
      title: capStr(o.title, 120) || `Scene ${number}`,
      location: capStr(o.location, 160) || undefined,
      timeOfDay: capStr(o.timeOfDay, 80) || undefined,
      beat: capStr(o.beat, 400),
      settingAnchor: capStr(o.settingAnchor, 300) || undefined,
    });
  }
  const kinds = new Set(["character", "product", "location", "prop", "other"]);
  const rawEntities: { name: string; kind: MagicBible["entities"][number]["kind"]; descriptor: string; aliases: string[]; refNames: string[]; bindReason: string }[] = [];
  for (const raw of Array.isArray(parsed.entities) ? parsed.entities : []) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const name = capStr(o.name, 120);
    if (!name) continue;
    const refNames: string[] = [];
    for (const m of [...(Array.isArray(o.refNames) ? o.refNames : []), o.refName]) {
      const c = canonical(m);
      if (c && !refNames.includes(c)) refNames.push(c);
    }
    rawEntities.push({
      name,
      kind: (kinds.has(String(o.kind)) ? String(o.kind) : "other") as MagicBible["entities"][number]["kind"],
      descriptor: capStr(o.descriptor, 300),
      aliases: strList(o.aliases, 8, 80),
      refNames,
      bindReason: capStr(o.bindReason, 160),
    });
    if (rawEntities.length >= 60) break;
  }
  // Fallback binding never steals a ref the model already bound elsewhere
  // (Thumb Tacks belong to the thumbtacks, not the villain gang's category).
  const decisions = new Map<string, NonNullable<Production["magicRefDecisions"]>[string]>();
  for (const [k, d] of Object.entries(p.magicRefDecisions ?? {})) {
    if (d) { decisions.set(refLookupKey(k), d); decisions.set(refLookupKey(d.entityName), d); }
  }
  const rosterById = new Map(roster.map((e) => [e.id, e.name]));
  const claimed = new Set(rawEntities.flatMap((e) => e.refNames.map((n) => refLookupKey(n))));
  for (const d of decisions.values()) for (const id of d.refIds) { const n = rosterById.get(id); if (n) claimed.add(refLookupKey(n)); }
  const fallbackPool = citable.filter((e) => !claimed.has(refLookupKey(e.name)));
  const entities: MagicBible["entities"] = rawEntities.map((e) => {
    const decision = decisions.get(refLookupKey(e.name)) ?? e.aliases.map((a) => decisions.get(refLookupKey(a))).find(Boolean);
    if (decision) {
      const refNames = decision.textOnly ? [] : decision.refIds.map((id) => rosterById.get(id)).filter((n): n is string => Boolean(n));
      return {
        name: e.name, kind: e.kind, descriptor: e.descriptor,
        ...(refNames.length ? { refName: refNames[0], refNames } : {}),
        boundBy: "user" as const, confidence: "high" as const,
        bindReason: decision.textOnly ? "You marked this text-only" : "You mapped this in Cast & Sets",
        ...(decision.confirmed !== undefined ? { confirmed: decision.confirmed } : {}),
        ...(e.aliases.length ? { aliases: e.aliases } : {}),
      };
    }
    if (e.refNames.length) {
      return {
        name: e.name, kind: e.kind, descriptor: e.descriptor,
        refName: e.refNames[0], refNames: e.refNames,
        boundBy: "model" as const, confidence: (e.refNames.length > 1 ? "medium" : "high") as "medium" | "high",
        bindReason: e.bindReason || "Matched by the model from name, category, and story role",
        ...(e.aliases.length ? { aliases: e.aliases } : {}),
      };
    }
    const fb = fallbackBindEntity(e, fallbackPool);
    return {
      name: e.name, kind: e.kind, descriptor: e.descriptor,
      ...(fb.names.length ? { refName: fb.names[0], refNames: fb.names, boundBy: "auto" as const, confidence: "medium" as const, bindReason: fb.reason } : {}),
      ...(e.aliases.length ? { aliases: e.aliases } : {}),
    };
  });
  const shotPlans: MagicBibleShotPlan[] = [];
  const seenPlans = new Set<string>();
  for (const raw of Array.isArray(parsed.shotPlans) ? parsed.shotPlans : []) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const number = shotNumbers.get(magicShotNumberKey(o.number));
    if (!number || seenPlans.has(number)) continue;
    seenPlans.add(number);
    const mustCite: string[] = [];
    for (const m of Array.isArray(o.mustCite) ? o.mustCite : []) {
      const c = canonical(m);
      if (c && !mustCite.includes(c)) mustCite.push(c);
    }
    shotPlans.push({
      number,
      purpose: capStr(o.purpose, 300),
      framing: capStr(o.framing, 140) || undefined,
      present: strList(o.present, 10, 100),
      mustCite,
    });
  }
  // Protagonist bind: a roster entry literally named for the lead role
  // ("Main Character", "Protagonist", "Lead") binds the one unbound
  // character entity present in the most shot plans — presence frequency is
  // the deterministic signature of a lead, where name tokens say nothing.
  {
    const claimedNow = new Set(entities.flatMap((e) => (e.refNames ?? []).map((n) => refLookupKey(n))));
    const leadRefs = citable.filter((e) =>
      !claimedNow.has(refLookupKey(e.name)) &&
      bibleTokens(e.name).some((t) => t === "main" || t === "protagonist" || t === "lead"));
    if (leadRefs.length === 1 && shotPlans.length >= 4) {
      const counts = new Map<string, number>();
      for (const plan of shotPlans) for (const name of plan.present ?? []) counts.set(refLookupKey(name), (counts.get(refLookupKey(name)) ?? 0) + 1);
      let lead: MagicBible["entities"][number] | undefined;
      let leadCount = 0;
      for (const e of entities) {
        if (e.kind !== "character" || e.refNames?.length || e.boundBy === "user") continue;
        const c = Math.max(counts.get(refLookupKey(e.name)) ?? 0, ...(e.aliases ?? []).map((a) => counts.get(refLookupKey(a)) ?? 0));
        if (c > leadCount) { lead = e; leadCount = c; }
      }
      if (lead && leadCount >= Math.ceil(shotPlans.length * 0.4)) {
        lead.refName = leadRefs[0].name;
        lead.refNames = [leadRefs[0].name];
        lead.boundBy = "auto";
        lead.confidence = "medium";
        lead.bindReason = "Most-present character; roster has a lead-named reference";
      }
    }
  }
  deriveMagicMustCite(p, entities, scenes, shotPlans);
  const synopsis = capStr(parsed.synopsis, 1200);
  if (!synopsis && !scenes.length && !entities.length && !shotPlans.length) return null;
  const worldPremise = capStr(parsed.worldPremise, 400) || undefined;
  return { synopsis, worldPremise, assumptions: strList(parsed.assumptions, 20, 300), scenes, entities, shotPlans };
}

/**
 * Record + apply a Cast & Sets decision: persists it (so bible regeneration
 * reapplies it before any model binding), updates the live bible entity and
 * re-derives shot citations, and best-effort saves the entity name as an
 * alias on each mapped reference so future tags resolve either way.
 */
export function applyMagicRefDecision(
  p: Production,
  entityName: string,
  decision: { refIds?: string[]; textOnly?: boolean; pendingCreate?: boolean; confirmed?: boolean },
  emit: EmitFn,
): Production {
  const cleanName = sanitizeReferenceName(entityName ?? "");
  if (!cleanName) throw new Error("The cast/set name is empty.");
  const roster = magicRefRoster(p);
  const byId = new Map(roster.map((e) => [e.id, e]));
  const refIds = [...new Set(decision.refIds ?? [])].filter((id) => byId.has(id));
  if ((decision.refIds?.length ?? 0) > 0 && !refIds.length && !decision.textOnly) throw new Error("Reference not found.");
  const key = refLookupKey(cleanName);
  p.magicRefDecisions = {
    ...(p.magicRefDecisions ?? {}),
    [key]: {
      entityName: cleanName,
      refIds: decision.textOnly ? [] : refIds,
      ...(decision.textOnly ? { textOnly: true } : {}),
      // Mapping edits are NOT confirmation: only an explicit "Looks right"
      // (confirmed: true) moves the row to Ready.
      confirmed: decision.confirmed === true,
      ...(decision.pendingCreate && !refIds.length && !decision.textOnly ? { pendingCreate: true } : {}),
      updatedAt: new Date().toISOString(),
    },
  };
  // Best-effort alias: entity name answers to each mapped ref (conflicts skip).
  if (refIds.length && !decision.textOnly) {
    const pools = [p.characters ?? [], p.products ?? [], p.references ?? []] as { id: string; name: string; aliases?: string[] }[][];
    const all = pools.flat();
    for (const id of refIds) {
      const target = all.find((e) => e.id === id);
      if (!target || refLookupKey(target.name) === key) continue;
      if (refAliasConflict(all, id, cleanName)) continue;
      target.aliases = sanitizeAliases([...(target.aliases ?? []), cleanName], target.name);
    }
  }
  const bible = p.magicBible;
  if (bible) {
    const entity = bible.entities.find((e) => refLookupKey(e.name) === key || (e.aliases ?? []).some((a) => refLookupKey(a) === key));
    if (entity) {
      const refNames = decision.textOnly ? [] : refIds.map((id) => byId.get(id)!.name);
      entity.refName = refNames[0];
      entity.refNames = refNames.length ? refNames : undefined;
      entity.boundBy = "user";
      entity.confidence = "high";
      entity.confirmed = decision.confirmed === true;
      entity.bindReason = decision.textOnly ? "You marked this text-only" : refNames.length ? "You mapped this in Cast & Sets" : entity.bindReason;
      if (!refNames.length && !decision.textOnly) { entity.boundBy = undefined; entity.confidence = undefined; entity.confirmed = undefined; }
      deriveMagicMustCite(p, bible.entities, bible.scenes, bible.shotPlans);
    }
  }
  emit(decision.textOnly
    ? `Cast & Sets: ${cleanName} marked text-only (no reference).`
    : refIds.length
      ? `Cast & Sets: ${cleanName} → ${refIds.map((id) => `@[${byId.get(id)!.name}]`).join(", ")}.`
      : `Cast & Sets: ${cleanName} marked to create later.`);
  return p;
}

/**
 * Cast & Sets "Write prompts (… text only where unmapped)": every entry the
 * user left with no reference is recorded as text only — the same decision
 * the row's own "Text only" button saves — so the review shows it, the badge
 * stops counting it, and a Story Bible rebuild reapplies it. Entries with a
 * decision or a reference (an unconfirmed model guess too) are left alone.
 * Returns the names marked.
 */
export function markUnmappedCastTextOnly(p: Production, emit: EmitFn): string[] {
  const names = magicCastNeeds(p).filter((n) => n.status === "unmapped").map((n) => n.entityName);
  for (const name of names) applyMagicRefDecision(p, name, { textOnly: true }, emit);
  return names;
}

/** Human-readable bible artifact (`out/magic-bible.md`) — assumptions first,
 *  so the user can spot a wrong fill-in before it propagates to frames. */
export function magicBibleMarkdown(p: Production): string {
  const b = p.magicBible;
  if (!b) return "";
  const lines: string[] = [`# ${p.meta.name} — Magic Prompt Story Bible`, "", `Generated ${b.generatedAt}${b.model ? ` (model: ${b.model})` : ""}.`, "", "## Synopsis", "", b.synopsis || "(none)", ""];
  if (b.worldPremise) lines.push("## World premise (restated in every prompt)", "", b.worldPremise, "");
  if (b.assumptions.length) lines.push("## Assumptions (script was silent — check these)", "", ...b.assumptions.map((a) => `- ${a}`), "");
  if (b.entities.length) {
    lines.push("## Entities", "", "| Name | Kind | Reference | Descriptor |", "|---|---|---|---|");
    for (const e of b.entities) lines.push(`| ${e.name} | ${e.kind} | ${(e.refNames?.length ? e.refNames : e.refName ? [e.refName] : []).map((n) => `@[${n}]`).join(", ") || "— (unbound: no reference image will upload)"} | ${e.descriptor} |`);
    lines.push("");
  }
  for (const sc of b.scenes) {
    lines.push(`## Scene ${sc.number} — ${sc.title}${sc.location ? ` (${sc.location}${sc.timeOfDay ? `, ${sc.timeOfDay}` : ""})` : ""}`, "", sc.beat, "");
  }
  if (b.shotPlans.length) {
    lines.push("## Shot plans", "", "| Shot | Purpose | Framing | Must cite |", "|---|---|---|---|");
    for (const sp of b.shotPlans) lines.push(`| ${sp.number} | ${sp.purpose} | ${sp.framing ?? ""} | ${sp.mustCite.map((n) => `@[${n}]`).join(", ")} |`);
    lines.push("");
  }
  return lines.join("\n");
}

/** One bounded call: build + store the Story Bible (and its artifact). */
export async function generateMagicBible(
  p: Production,
  apiKey: string,
  model: string,
  emit: EmitFn,
  baseUrl?: string,
  skillText?: string | null
): Promise<MagicBible> {
  emit(`Magic Prompt: reading the full script to build the Story Bible (model: ${model})…`);
  const { systemContent, userContent } = buildMagicBibleMessages(p, skillText ?? loadMagicSkillText());
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      { role: "system", content: systemContent },
      { role: "user", content: userContent },
    ],
    8000
  );
  const parsed = parseMagicBibleReply(text, p);
  if (!parsed) throw new Error("The Story Bible came back unusable — the model reply had no story plan.");
  const bible: MagicBible = {
    version: 1,
    ...parsed,
    inputHash: magicBibleInputHash(p),
    generatedAt: new Date().toISOString(),
    model,
  };
  p.magicBible = bible;
  try {
    const mdPath = assetPath(p, `${p.assets.outDir}/magic-bible.md`);
    fs.mkdirSync(path.dirname(mdPath), { recursive: true });
    fs.writeFileSync(mdPath, magicBibleMarkdown(p), "utf8");
  } catch { /* the artifact is best-effort; the stored bible is the source of truth */ }
  emit(
    `Magic Prompt: Story Bible ready — ${bible.entities.length} entit${bible.entities.length === 1 ? "y" : "ies"}, ${bible.shotPlans.length} shot plan(s)` +
    `${bible.assumptions.length ? `, ${bible.assumptions.length} recorded assumption(s) (see ${p.assets.outDir}/magic-bible.md)` : ""}.`
  );
  const unbound = bible.entities.filter((e) => !(e.refNames?.length || e.refName));
  if (unbound.length) {
    emit(`Magic Prompt: ${unbound.length} script entit${unbound.length === 1 ? "y has" : "ies have"} no matching reference (${unbound.slice(0, 6).map((e) => e.name).join(", ")}${unbound.length > 6 ? ", …" : ""}) — those subjects get text only, no reference image. Add a reference or an alias in Design to bind them.`, "info");
  }
  return bible;
}

/** Hard reference constraints for one shot, from user wiring (not the model):
 *  explicit `refIds` + custom refs toggled onto the shot MUST be cited;
 *  `refExcluded` entries must NOT. Canonical roster names. */
function shotHardRefs(p: Production, shot: ProductionShot): { mustCite: string[]; mustNotCite: string[] } {
  const roster = magicRefRoster(p);
  const byId = new Map(roster.map((e) => [e.id, e.name]));
  const mustCite = new Set<string>();
  for (const id of shot.refIds ?? []) { const n = byId.get(id); if (n) mustCite.add(n); }
  for (const r of p.references ?? []) if ((r.shotIds ?? []).includes(shot.id)) mustCite.add(r.name);
  const mustNotCite = new Set<string>();
  for (const id of shot.refExcluded ?? []) { const n = byId.get(id); if (n) mustNotCite.add(n); }
  for (const n of mustNotCite) mustCite.delete(n);
  return { mustCite: [...mustCite], mustNotCite: [...mustNotCite] };
}

/** The two message bodies sent to the model for Magic Prompt generation. */
export interface MagicPromptMessages {
  systemContent: string;
  userContent: string;
}

/** Extra story context a Magic writing call may carry beyond its target
 *  shots: the bible, the owning scene, and flanking shots as continuity. */
export interface MagicPromptBuildOptions {
  bible?: MagicBible | null;
  scene?: ProductionScene | null;
  contextBefore?: ProductionShot[];
  contextAfter?: ProductionShot[];
}

function magicContextLine(s: ProductionShot): string {
  const audio = s.audio.trim() ? s.audio.trim().slice(0, 160) : "(no dialogue)";
  const visual = s.visual.trim() ? s.visual.trim().slice(0, 260) : "(no visual direction)";
  return `${s.number} | audio: ${audio} | visual: ${visual}`;
}

/** Distilled bible block for a writing call: synopsis + assumptions + the
 *  canonical entity descriptors + this scene's beat. Bounded. */
function magicBibleContext(bible: MagicBible, scene?: ProductionScene | null): string {
  const lines: string[] = [`Synopsis: ${bible.synopsis}`];
  if (bible.worldPremise) lines.push(`World premise (RESTATED in every prompt, compressed): ${bible.worldPremise}`);
  if (bible.assumptions.length) lines.push(`Assumptions (keep every shot consistent with these): ${bible.assumptions.join(" ")}`);
  if (bible.entities.length) {
    lines.push("Canonical entities (reuse these descriptors verbatim):");
    for (const e of bible.entities) {
      lines.push(`- ${e.name}${(e.refNames?.length ? e.refNames : e.refName ? [e.refName] : []).length ? ` = ${(e.refNames?.length ? e.refNames : [e.refName!]).map((n) => `@[${n}]`).join(" + ")}` : ""} (${e.kind})${e.descriptor ? `: ${e.descriptor}` : ""}${e.aliases?.length ? ` [also: ${e.aliases.join(", ")}]` : ""}`);
    }
  }
  const bs = scene ? bible.scenes.find((x) => x.number === scene.number) : undefined;
  if (bs) lines.push(`This scene: ${bs.title}${bs.location ? ` — ${bs.location}` : ""}${bs.timeOfDay ? `, ${bs.timeOfDay}` : ""}. Beat: ${bs.beat}${bs.settingAnchor ? ` Setting anchor (restate, compressed): ${bs.settingAnchor}` : ""}`);
  return lines.join("\n").slice(0, 6000);
}

/**
 * Pure builder for the Magic Prompt model request — no LLM, no IO, so the
 * grounding is unit-testable.
 *
 * Story-aware, with the hard-won safeguards intact:
 *  - The pre-existing draft's PROSE is never sent (the 0400 "constellation"
 *    parrot). Only its reference TAG NAMES survive, as hints.
 *  - Each target shot's script audio/visual is AUTHORITATIVE for what that
 *    shot depicts. The Story Bible + flanking shots are CONTEXT ONLY: they
 *    fix who/what things are, continuity, and framing rhythm — their beats
 *    must never be depicted in the target shot.
 *  - Citations come only from the roster, in canonical `@[Name]` form;
 *    user-wired must-cite / must-not-cite constraints are hard rules.
 */
export function buildMagicPromptMessages(
  p: Production,
  shots: ProductionShot[],
  skillText: string | null,
  opts: MagicPromptBuildOptions = {},
): MagicPromptMessages {
  const bible = opts.bible ?? null;
  const shotLines = shots.map((s) => {
    const boxes = parsePromptBoxes(effectivePrompt(p, s));
    const curContent = boxes.content.trim() || s.visual.trim() || "";
    const draftTags = Array.from(new Set(refTagNames(curContent))).map((n) => `@[${n}]`).join(" ");
    const audio = s.audio.trim() ? s.audio.trim().slice(0, 300) : "(no dialogue)";
    const visual = s.visual.trim() ? s.visual.trim().slice(0, 600) : "(no visual direction)";
    const plan = shotPlanFor(bible, s.number);
    const hard = shotHardRefs(p, s);
    const mustCite = [...new Set([...(plan?.mustCite ?? []), ...hard.mustCite])].filter((n) => !hard.mustNotCite.includes(n));
    const planBits = [
      plan?.purpose ? `story purpose: ${plan.purpose}` : "",
      plan?.framing ? `planned framing: ${plan.framing}` : "",
      plan?.present?.length ? `present: ${plan.present.join(", ")}` : "",
      mustCite.length ? `MUST cite: ${mustCite.map((n) => `@[${n}]`).join(", ")}` : "",
      hard.mustNotCite.length ? `MUST NOT cite: ${hard.mustNotCite.map((n) => `@[${n}]`).join(", ")}` : "",
    ].filter(Boolean).join(" | ");
    return `${s.number} | script audio: ${audio} | script visual (AUTHORITATIVE): ${visual}${planBits ? ` | plan: ${planBits}` : ""} | reference tags previously cited for this shot (keep only those that belong in THIS shot's frame): ${draftTags || "(none)"}`;
  }).join("\n");

  const { citeLines, styleOnlyNames } = magicRosterLines(p);

  // The skill file is the maintainer-editable instruction source; send it in
  // full (bounded) — a truncated prefix once silently dropped its rules.
  const skillPrefix = skillText ? skillText.slice(0, 12000) : "";
  const systemContent = skillPrefix
    ? "You are a cinematic storyboard prompt engineer. Reply with JSON only — no prose, no markdown fences. Follow the MAGIC PROMPT skill instructions. Content prompts only — never style language.\n\nSKILL:\n" + skillPrefix
    : "You are a cinematic storyboard prompt engineer for an animation pipeline. Reply with JSON only — no prose, no markdown fences. You write CONTENT prompts only — never style language.";

  const single = shots.length === 1;
  const sections: string[] = [
    `You are a storyboard image-prompt generator. Produce CONTENT-ONLY prompt${single ? "" : "s"} for the shot${single ? "" : "s"} below, as one continuous visual story.\n`,
    "Rules:\n" +
    "- CONTENT ONLY: Describe subject, framing, action, camera (wide/medium/closeup), composition, key props and characters, setting, time of day, mood conveyed by content.\n" +
    "- NEVER include style words: no medium, palette, lighting style, line treatment, rendering, brush, painterly, photorealistic, 3D, anime, etc. The style system will handle that.\n" +
    "- Keep each prompt to 1-3 sentences, concrete and visual, suitable to append after a \"Style:\" paragraph.\n" +
    "- Depict ONLY each target shot's own beat, grounded in its AUTHORITATIVE script audio/visual. Use the STORY BIBLE and CONTEXT shots for continuity — who is present, where we are, canonical descriptions, framing progression across cuts — but never depict a context shot's beat, subject, or action in a target shot.\n" +
    "- STANDALONE PROMPTS: each prompt is sent ALONE to an image model that has never seen the script, this bible, or any other shot. Every prompt must therefore restate, in compressed form, (1) the world premise (scale + what the world is made of), (2) where we are and what the immediate surroundings are made of, and (3) who is visible with their identifying descriptor — before/with the action. Never write a bare 'street', 'alley', or 'city' without saying what it is in this world.\n" +
    "- Tell the story across the shots: maintain character presence, location, props, screen direction, and action continuity from shot to shot; reuse the bible's canonical descriptors (identifying features only — drop comparisons to characters who are not in this frame); follow each shot's plan (purpose + framing) when given.\n" +
    "- Include ALL elements needed in the frame: foreground/background elements, character count and placement, key objects, and any text-implied visuals (e.g. SFX sources).\n" +
    "- References: cite ONLY roster references, in their canonical @[Name] form, exactly when that subject is visible in the frame. Cite each reference AT MOST ONCE, inline where its subject first appears in the sentence — never as a list of tags at the end, and never use a tag as a place/setting noun (write the setting in words, with the environment tag attached once). Honour every MUST cite / MUST NOT cite on the shot line. Never invent a @[Name] that is not in the roster — describe unreferenced subjects as plain nouns.\n" +
    "- Carry over a previously cited @[Name] tag only when that reference actually appears in THIS shot's frame; otherwise omit it.\n" +
    "- Do NOT invent dialogue or off-screen elements. If audio is provided, use it only to infer what should be visible (speaker, mouth, context) — don't quote it.\n",
  ];
  if (bible) sections.push("STORY BIBLE (continuity ground truth):\n" + magicBibleContext(bible, opts.scene) + "\n");
  if (opts.scene) sections.push(`SCENE ${opts.scene.number} — ${opts.scene.title}\n`);
  if (opts.contextBefore?.length) sections.push("CONTEXT ONLY — previous shots (continuity; do NOT depict their beats):\n" + opts.contextBefore.map(magicContextLine).join("\n") + "\n");
  sections.push((single ? "SHOT TO WRITE:\n" : "SHOTS TO WRITE (in order):\n") + shotLines + "\n");
  if (opts.contextAfter?.length) sections.push("CONTEXT ONLY — following shots (continuity; do NOT depict their beats):\n" + opts.contextAfter.map(magicContextLine).join("\n") + "\n");
  sections.push(
    "REFERENCES AVAILABLE (cite exactly as @[Name]):\n" + citeLines +
    (styleOnlyNames.length ? `\n(Style-only, never cite in content: ${styleOnlyNames.join(", ")})` : "") + "\n\n" +
    (single
      ? 'Reply with JSON only: { "prompts": [ { "number": "0100", "prompt": "..." } ] }'
      : 'Reply with JSON only: { "prompts": [ { "number": "0100", "prompt": "..." }, ... ] }\nOne entry per shot to write, keyed by its exact shot number.')
  );
  return { systemContent, userContent: sections.join("\n") };
}

/** Shots per writing call within one scene (output-token bound). */
const MAGIC_SCENE_CHUNK = 8;

/** The standalone setting sentence for a shot: the scene's anchor, else
 *  the world premise. (A raw location name is not an anchor — appending
 *  "Setting: open valley" would be noise, not context.) */
function magicSettingAnchor(bible: MagicBible | null | undefined, scene?: ProductionScene | null): string {
  if (!bible) return "";
  const bs = scene ? bible.scenes.find((x) => x.number === scene.number) : undefined;
  return (bs?.settingAnchor || bible.worldPremise || "").trim();
}

/** Guarantee the setting anchor is actually IN the prompt text: the image
 *  model never sees the bible, so context that stayed in the plan is lost.
 *  Appends `Setting: …` only when the prompt barely echoes the anchor. */
function ensureSettingAnchor(prompt: string, anchor: string): string {
  if (!anchor) return prompt;
  const terms = [...new Set(bibleTokens(anchor).filter((t) => t.length >= 5))].slice(0, 8);
  const lower = prompt.toLowerCase();
  const hits = terms.filter((t) => lower.includes(t)).length;
  if (hits >= 2) return prompt;
  const sentence = anchor.endsWith(".") ? anchor : `${anchor}.`;
  return `${prompt} Setting: ${sentence}`;
}

/** Post-process one generated prompt before it is stored: rewrite alias
 *  tags to canonical form, strip user-excluded references, then apply the
 *  deterministic backstops the model keeps missing in practice — append
 *  any planned must-cite tags it omitted (environment included) and ensure
 *  the standalone setting anchor is present. Unknown tags stay visible in
 *  the text (Cast & Sets + alias matching resolve them). */
function finalizeMagicPrompt(
  p: Production,
  shot: ProductionShot,
  roster: MagicRefRosterEntry[],
  prompt: string,
  bible?: MagicBible | null,
  scene?: ProductionScene | null,
): string {
  let out = canonicalizeMagicPromptTags(roster, prompt).text;
  const hard = shotHardRefs(p, shot);
  for (const name of hard.mustNotCite) out = removeRefTag(out, name);
  const plan = shotPlanFor(bible, shot.number);
  const wanted = [...new Set([...(plan?.mustCite ?? []), ...hard.mustCite])].filter((n) => !hard.mustNotCite.includes(n));
  if (wanted.length) {
    const cited = new Set(refTagNames(out).map((n) => refLookupKey(n)));
    for (const name of wanted) if (!cited.has(refLookupKey(name))) out = addRefTag(out, name);
  }
  // One citation per reference: later repeats become the plain name.
  const seenTags = new Set<string>();
  out = out.replace(/@\[([^\]]+)\]/g, (tag, name: string) => {
    const key = refLookupKey(name);
    if (seenTags.has(key)) return name;
    seenTags.add(key);
    return tag;
  });
  out = ensureSettingAnchor(out, magicSettingAnchor(bible, scene));
  return capMagicPromptText(out, 900);
}

/**
 * Generate CONTENT-ONLY prompts as one continuous story:
 *  - Bulk: a Story Bible pass over the whole script (built or refreshed
 *    when missing/stale), then one writing call per scene chunk grounded
 *    in that bible. A scene whose reply matches nothing falls back to
 *    per-shot calls; a shot the model skipped keeps its previous text.
 *  - Per-shot (`shotIds`): reuses the stored bible (never rebuilds it) with
 *    the shot's scene + neighbours as continuity context.
 * Regenerating is a merge; untouched entries are preserved. A shot whose
 * writing fails keeps its previous text and is named in the log.
 * `unmappedTextOnly` (bulk only): Cast & Sets' Write — first records every
 * unmapped, undecided entry as text only (see markUnmappedCastTextOnly).
 */
export async function generateMagicPrompts(
  p: Production,
  apiKey: string,
  model: string,
  emit: EmitFn,
  baseUrl?: string,
  shotIds?: string[],
  opts?: { bibleOnly?: boolean; unmappedTextOnly?: boolean },
): Promise<Production> {
  const allShots = p.scenes.flatMap((s) => s.shots);
  if (!allShots.length) throw new Error("No shots yet — ingest a script on the Script page first.");
  const byId = new Map(allShots.map((s) => [s.id, s]));
  const flatIndex = new Map(allShots.map((s, i) => [s.id, i]));
  const sceneOf = new Map<string, ProductionScene>();
  for (const sc of p.scenes) for (const s of sc.shots) sceneOf.set(s.id, sc);
  let targets: ProductionShot[];
  if (shotIds && shotIds.length) {
    targets = [];
    for (const id of shotIds) {
      const shot = byId.get(id);
      if (!shot) throw new Error("Shot not found.");
      if (!targets.some((t) => t.id === id)) targets.push(shot);
    }
  } else {
    targets = allShots;
  }
  const perShotMode = Boolean(shotIds && shotIds.length);

  const skillText = loadMagicSkillText();
  const roster = magicRefRoster(p);
  const next: Record<string, string> = { ...(p.magicPrompts ?? {}) };
  let replaced = 0;
  const failedShots: string[] = [];

  const keepOnFailure = (shot: ProductionShot): void => {
    failedShots.push(shot.number);
    if (!next[shot.id]?.trim()) next[shot.id] = (shot.visual.trim() || "Establishing frame for this moment.").slice(0, 600);
  };
  const neighbours = (shot: ProductionShot): { before: ProductionShot[]; after: ProductionShot[] } => {
    const i = flatIndex.get(shot.id) ?? 0;
    return {
      before: i > 0 ? [allShots[i - 1]] : [],
      after: i < allShots.length - 1 ? [allShots[i + 1]] : [],
    };
  };

  if (perShotMode) {
    const bible = p.magicBible ?? null;
    if (bible && isMagicBibleStale(p)) {
      emit("Magic Prompt: the Story Bible is out of date for this script — regenerate all Magic Prompts to refresh it. Using it as continuity context for now.", "info");
    }
    for (const shot of targets) {
      const { before, after } = neighbours(shot);
      try {
        const prompt = await generateOneMagicPrompt(p, shot, skillText, apiKey, model, baseUrl, {
          bible, scene: sceneOf.get(shot.id) ?? null, contextBefore: before, contextAfter: after,
        });
        if (prompt) {
          next[shot.id] = finalizeMagicPrompt(p, shot, roster, prompt, bible, sceneOf.get(shot.id) ?? null);
          replaced++;
        } else {
          keepOnFailure(shot);
          emit(`Magic Prompt: the model returned no usable prompt for shot ${shot.number} — kept the previous text.`, "info");
        }
      } catch (e) {
        keepOnFailure(shot);
        emit(`Magic Prompt: shot ${shot.number} failed — ${e instanceof Error ? e.message : String(e)} — kept the previous text.`, "error");
      }
    }
  } else {
    // On the bible the user reviewed, before any refresh (which reapplies decisions).
    if (opts?.unmappedTextOnly && !opts.bibleOnly) markUnmappedCastTextOnly(p, emit);
    let bible: MagicBible | null = p.magicBible ?? null;
    if (!bible || isMagicBibleStale(p)) {
      try {
        bible = await generateMagicBible(p, apiKey, model, emit, baseUrl, skillText);
      } catch (e) {
        if (opts?.bibleOnly) throw e;
        bible = null;
        emit(`Magic Prompt: Story Bible failed (${e instanceof Error ? e.message : String(e)}) — continuing scene-by-scene without it.`, "error");
      }
    }
    if (opts?.bibleOnly) {
      const n = magicCastReviewCount(p);
      emit(`Magic Prompt: Story Bible ready — ${n} cast/set decision${n === 1 ? "" : "s"} to review before prompts are written.`, "done");
      return p;
    }
    const targetIds = new Set(targets.map((t) => t.id));
    for (const scene of p.scenes) {
      const sceneTargets = scene.shots.filter((s) => targetIds.has(s.id));
      for (let c = 0; c < sceneTargets.length; c += MAGIC_SCENE_CHUNK) {
        const chunk = sceneTargets.slice(c, c + MAGIC_SCENE_CHUNK);
        emit(`Magic Prompt: scene ${scene.number} (${scene.title}) — shot${chunk.length === 1 ? "" : "s"} ${chunk.map((s) => s.number).join(", ")}…`);
        let applied: MagicApplyResult | null = null;
        try {
          applied = await generateSceneMagicPrompts(p, scene, chunk, skillText, apiKey, model, baseUrl, bible, {
            before: c > 0 ? [sceneTargets[c - 1]] : neighbours(chunk[0]).before,
            after: c + chunk.length < sceneTargets.length ? [sceneTargets[c + chunk.length]] : neighbours(chunk[chunk.length - 1]).after,
          });
        } catch (e) {
          emit(`Magic Prompt: scene ${scene.number} call failed (${e instanceof Error ? e.message : String(e)}) — retrying shot by shot.`, "error");
        }
        if (applied && applied.matched > 0) {
          const skipped = new Set(applied.skipped.map((n) => magicShotNumberKey(n)));
          for (const shot of chunk) {
            if (skipped.has(magicShotNumberKey(shot.number))) {
              keepOnFailure(shot);
              emit(`Magic Prompt: no prompt returned for shot ${shot.number} — kept the previous text.`, "info");
            } else {
              next[shot.id] = finalizeMagicPrompt(p, shot, roster, applied.generated[shot.id], bible, scene);
              replaced++;
            }
          }
        } else {
          // Scene call produced nothing usable: per-shot fallback keeps the
          // run alive (and is the anti-bleed path for a bad scene reply).
          for (const shot of chunk) {
            const { before, after } = neighbours(shot);
            try {
              const prompt = await generateOneMagicPrompt(p, shot, skillText, apiKey, model, baseUrl, {
                bible, scene, contextBefore: before, contextAfter: after,
              });
              if (prompt) {
                next[shot.id] = finalizeMagicPrompt(p, shot, roster, prompt, bible, scene);
                replaced++;
              } else {
                keepOnFailure(shot);
                emit(`Magic Prompt: the model returned no usable prompt for shot ${shot.number} — kept the previous text.`, "info");
              }
            } catch (e) {
              keepOnFailure(shot);
              emit(`Magic Prompt: shot ${shot.number} failed — ${e instanceof Error ? e.message : String(e)} — kept the previous text.`, "error");
            }
          }
        }
      }
    }
    // Validation summary: unmatched citations go to the reconciliation
    // queue; missing must-cites are surfaced, never silently "fixed".
    const unresolved = computeUnresolvedMagicRefs({ ...p, magicPrompts: next });
    for (const u of unresolved.slice(0, 10)) {
      emit(`Magic Prompt: @[${u.citedName}] (shots ${u.shotNumbers.join(", ")}) matches no reference — map it in Cast & Sets or add the name as an alias on your reference in Design.`, "info");
    }
    if (bible) {
      const missing: string[] = [];
      for (const sp of bible.shotPlans) {
        const shot = allShots.find((s) => magicShotNumberKey(s.number) === magicShotNumberKey(sp.number));
        if (!shot || !next[shot.id]) continue;
        const cited = new Set(refTagNames(next[shot.id]).map((n) => refLookupKey(n)));
        for (const name of sp.mustCite) if (!cited.has(refLookupKey(name))) missing.push(`${sp.number}: @[${name}]`);
      }
      if (missing.length) emit(`Magic Prompt: ${missing.length} planned reference(s) not cited (${missing.slice(0, 5).join("; ")}${missing.length > 5 ? "; …" : ""}) — check those frames before generating.`, "info");
    }
  }

  if (!replaced) throw new Error("Magic Prompt generation produced no replies — check the API key and try again.");
  p.magicPrompts = next;
  p.magicEnabled = true;
  const failed = failedShots.length;
  if (failed) {
    // Not a success: say which shots kept their old text, and how to retry.
    emit(`Magic Prompt wrote ${replaced} of ${targets.length} prompt(s) — ${failed} not written, kept their previous text (shot${failed === 1 ? "" : "s"} ${failedShots.join(", ")}). Regenerate ${failed === 1 ? "that frame's prompt" : "those frames' prompts"}, or Regenerate all magic prompts, to try again.`, "error");
  } else {
    emit(targets.length === 1
      ? `Magic Prompt: shot ${targets[0].number} updated.`
      : `Magic Prompt updated ${replaced} of ${targets.length} prompt(s) — enabled.`, "done");
  }
  return p;
}

/** One bounded writing call for a scene chunk; reply folded number-keyed. */
async function generateSceneMagicPrompts(
  p: Production,
  scene: ProductionScene,
  shots: ProductionShot[],
  skillText: string | null,
  apiKey: string,
  model: string,
  baseUrl: string | undefined,
  bible: MagicBible | null,
  flank: { before: ProductionShot[]; after: ProductionShot[] },
): Promise<MagicApplyResult> {
  const { systemContent, userContent } = buildMagicPromptMessages(p, shots, skillText, {
    bible, scene, contextBefore: flank.before, contextAfter: flank.after,
  });
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      { role: "system", content: systemContent },
      { role: "user", content: userContent },
    ],
    Math.min(8000, 1200 + shots.length * 450)
  );
  const arr = parseMagicPromptsReply(text);
  if (!arr || !arr.length) return { generated: {}, matched: 0, skipped: shots.map((s) => s.number) };
  return applyMagicModelReply(shots, arr);
}

/** Extract the prompt array from a Magic Prompt model reply, tolerating the
 *  usual loose-JSON shapes. Pure so the parse surface is testable. */
export function parseMagicPromptsReply(text: string): unknown[] | null {
  const parsed = parseJsonLooseObject(text);
  const rawPrompts = (parsed?.prompts ?? parsed?.shots ?? parsed?.data) as unknown;
  if (Array.isArray(rawPrompts)) return rawPrompts;
  if (Array.isArray(parsed)) return parsed as unknown[];
  const loose = parseJsonLooseArray(text);
  return loose ?? null;
}

/** One bounded call for a single shot. Returns null when the reply carries no
 *  usable prompt for that shot's number. */
async function generateOneMagicPrompt(
  p: Production,
  shot: ProductionShot,
  skillText: string | null,
  apiKey: string,
  model: string,
  baseUrl?: string,
  opts: MagicPromptBuildOptions = {},
): Promise<string | null> {
  const { systemContent, userContent } = buildMagicPromptMessages(p, [shot], skillText, opts);
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      { role: "system", content: systemContent },
      { role: "user", content: userContent },
    ],
    4000
  );
  const arr = parseMagicPromptsReply(text);
  if (!arr || !arr.length) return null;
  const { generated, matched } = applyMagicModelReply([shot], arr);
  return matched ? generated[shot.id] ?? null : null;
}

/** Result of folding one Magic Prompt model reply into per-shot content. */
export interface MagicApplyResult {
  /** Shot id → content prompt, complete for every shot (gaps filled). */
  generated: Record<string, string>;
  /** Entries matched to a shot by number (excludes gap fills). */
  matched: number;
  /** Shot numbers the model reply had nothing usable for (gap-filled). */
  skipped: string[];
}

/**
 * Pure fold of a Magic Prompt model reply onto shots — no LLM, no IO, so
 * regeneration matching is unit-testable. Matching is strictly number-keyed
 * (exact, zero-padded, then numeric value, so "100" or "Shot 0100" still find
 * shot 0100) and never positional: a partial reply mapped by order would
 * write prompts into the wrong shots. Gaps fill from the shot's script
 * direction (`visual`) — never from the stale magic content being replaced,
 * which previously let a skipped shot keep its old text through every
 * regeneration.
 */
/** Cap a magic prompt without severing a sentence or an `@[Name]` tag
 *  (the old hard slice stored prompts ending mid-word/mid-tag). */
export function capMagicPromptText(text: string, max = 600): string {
  const t = text.trim();
  if (t.length <= max) return t;
  let cut = t.slice(0, max);
  const lastSentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastSentence >= max * 0.5) cut = cut.slice(0, lastSentence + 1);
  else {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  }
  const openTag = cut.lastIndexOf("@[");
  if (openTag >= 0 && !cut.slice(openTag).includes("]")) cut = cut.slice(0, openTag).trimEnd();
  return cut.trim();
}

export function applyMagicModelReply(shots: ProductionShot[], arr: unknown[]): MagicApplyResult {
  const byNumber = new Map(shots.map((s) => [s.number, s]));
  const byNumberLoose = new Map(shots.map((s) => [s.number.padStart(4, "0"), s]));
  const byNumericValue = new Map(shots.map((s) => [magicShotNumberKey(s.number), s]));
  const generated: Record<string, string> = {};
  const seen = new Set<string>();
  let matched = 0;
  for (const item of arr) {
    const o = (item ?? {}) as Record<string, unknown>;
    const rawNum = String(o.number ?? o.shot ?? o.id ?? "").trim();
    const num = rawNum.padStart(4, "0");
    const key = magicShotNumberKey(rawNum);
    const shot = byNumber.get(num) ?? byNumberLoose.get(num) ?? byNumber.get(rawNum)
      ?? (key ? byNumericValue.get(key) : undefined);
    if (!shot || seen.has(shot.id)) continue;
    let prompt = String(o.prompt ?? o.content ?? o.text ?? "").trim();
    if (!prompt) continue;
    prompt = capMagicPromptText(stripMagicLeakage(prompt));
    if (!prompt) continue;
    generated[shot.id] = prompt;
    seen.add(shot.id);
    matched++;
  }
  const skipped: string[] = [];
  for (const s of shots) {
    if (!generated[s.id]) {
      skipped.push(s.number);
      generated[s.id] = (s.visual.trim() || "Establishing frame for this moment.").slice(0, 600);
    }
  }
  return { generated, matched, skipped };
}

/**
 * Step 3 helper — build the image-generation prompt for one shot's board:
 * master style first, then consistency keys for any character named in the
 * shot, then user-added per-shot references, then the shot's own visual.
 * The global brand palette + font (Step 2) is appended to every frame.
 */
/** Stable portable token for the Nth reference of a shot (0-based). The
 *  in-app generators resolve it to "name (reference image N)" — positional
 *  binding, probed live on both vendors — while exported prompts keep the
 *  literal token next to the listed reference files. */
export function refToken(index: number): string {
  return `@image${index + 1}`;
}

/**
 * Map each artwork-bearing reference of a shot to its portable token, in the
 * SAME order the generator uploads them (shotReferences filtered to artwork).
 * Prompt text can then say "Reference @image2 …" and both paths agree on
 * which image that means.
 */
export function refTokens(p: Production, shot: ProductionShot): Map<string, string> {
  const map = new Map<string, string>();
  // The style frame (when the shot's style owns one) always occupies @image1 —
  // content refs shift by one so @imageN tokens stay positional with uploads.
  const offset = styleFrameForShot(p, shot) ? 1 : 0;
  shotReferences(p, shot)
    .filter((r) => r.artwork)
    .forEach((r, i) => {
      const token = refToken(i + offset);
      map.set(r.name, token);
      // Alias tags (`@[MainCharacter]` for `@[Hero]`) resolve to the same slot.
      for (const a of sanitizeAliases(r.aliases, r.name)) map.set(a, token);
    });
  return map;
}

/** Convert human-friendly @[name] tags to stable per-shot transport tokens. */
export function resolveReferenceTags(p: Production, shot: ProductionShot, prompt: string): string {
  let resolved = prompt;
  for (const [name, token] of refTokens(p, shot)) {
    resolved = resolved.replace(new RegExp(`@\\[${escapeRegExp(name)}\\]`, "gi"), token);
  }
  return resolved;
}

/**
 * Resolve a shot's style override to its generation text. The dropdown stores
 * the ProductionStyle id; older productions may still carry raw prompt text,
 * so fall back to matching by id, then name, then treating it as literal text.
 */
export function resolveShotStyle(p: Production, shot: ProductionShot): string {
  const s = shot.style?.trim();
  if (!s) return "";
  const byId = p.styles?.find((st) => st.id === s);
  if (byId) return byId.prompt.trim();
  const byName = p.styles?.find((st) => st.name === s);
  if (byName) return byName.prompt.trim();
  return s;
}

/** The Style text a shot's prompt should carry: its per-shot override, else the
 *  master style — unless the user explicitly picked "None" (styleNone), which
 *  suppresses the paragraph entirely (the master fallback must not sneak back). */
export function effectiveShotStyle(p: Production, shot: ProductionShot): string {
  if (shot.styleNone) return "";
  const s = resolveShotStyle(p, shot);
  if (s) return s;
  return (p.styles?.[0]?.prompt ?? "").trim() || (p.visualStyle ?? "").trim();
}

export function boardPrompt(p: Production, shot: ProductionShot): string {
  // Paragraph 1 — STYLE. A per-shot style tag overrides the master style: it
  // lets a production mix render languages (e.g. some shots "3D Motion
  // Graphics", others "Photorealistic") without the two bleeding together.
  // With no override, the Step 2 master style is used for every frame (with a
  // legacy free-text visualStyle fallback for older productions).
  const paras: string[] = [];
  const style = effectiveShotStyle(p, shot);
  // No auto-appended period — style texts usually end with their own, and
  // adding another produced "render..". Used verbatim, matching the
  // renderer's style paragraph composer.
  // A detached style (stored graph, no style edge) suppresses the paragraph —
  // the edge is the plug now. Graph-less shots keep the legacy always-on.
  if (style && (!shot.graph || styleEdgePresent(shot.graph, "composer"))) paras.push(`Style: ${style}`);
  // Paragraph 2 — CONSISTENCY: global brand look, character keys for any
  // character named in the shot, and per-shot references (custom refs and
  // explicitly attached character/product refs). Artwork-bearing refs are
   // cited by a human-friendly tag (@[name]) so each direction is bound
   // to one specific image — transport resolves the tag to an @imageN token,
   // which each provider's citePrompt anchors to the submitted position;
   // exports keep the literal token next to a numbered reference list.
  const consistency: string[] = [];
  const brand = isBrandAttached(shot, "composer", "") ? brandPrompt(p) : "";
  if (brand) consistency.push(`Brand identity: ${brand}`);
  const haystack = `${shot.audio} ${shot.visual}`.toLowerCase();
  const excludedIds = new Set(shot.refExcluded ?? []);
  for (const c of p.characters) {
    if (c.key && c.name && !excludedIds.has(c.id) && haystack.includes(c.name.toLowerCase())) consistency.push(`${c.name}: ${c.key}.`);
  }
  if (consistency.length) paras.push(consistency.join("\n"));
  // Paragraph 3 — ACTION: the shot's own visual description.
  paras.push(shot.visual.trim() || "Establishing frame for this moment.");
  // Keep prompts bounded — very long prompts dilute the style tokens.
  return paras.join("\n\n").slice(0, 2000);
}

/** The global brand clause (palette + font) appended to every board prompt. */
export function brandPrompt(p: Production): string {
  return brandClauseText(p.brand);
}

/** The always-on framing for the Step 2 character builder. The user's
 *  description is the subject; this language guarantees the sheet structure —
 *  a full body shot (front, or front + back) with an inset closeup of the
 *  character's face — always rendered in a neutral pose and expression under
 *  neutral lighting on a plain gray background, with no text overlays. */
export function characterSheetPrompt(
  description: string,
  view: CharacterSheetView = "front",
  template: string = CHARACTER_SHEET_TEMPLATE
): string {
  const desc = description.trim();
  const views = view === "front-back"
    ? "Full body front view and full body back view"
    : "Full body front view";
  return renderPromptTemplate(template, { description: desc, views });
}

/** Find (or create, by name) a reference category. Pure production mutation —
 *  file IO is the caller's job. Returns the category id used. */
export function ensureReferenceCategory(p: Production, categoryName: string): string {
  let categoryId = (p.referenceCategories ?? []).find((c) => c.name.trim().toLowerCase() === categoryName.toLowerCase())?.id;
  if (!categoryId) {
    categoryId = `cat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    p.referenceCategories = [...(p.referenceCategories ?? []), { id: categoryId, name: categoryName }];
  }
  return categoryId;
}

/** The save-reference popup's "New category": add a category the user typed,
 *  or hand back the one already carrying that name (any letter case) so a
 *  second copy is never made. The stored name is trimmed; an empty or
 *  over-long name throws. Pure production mutation — callers save. */
export function createReferenceCategory(p: Production, rawName: unknown): { category: ReferenceCategory; existed: boolean } {
  const err = referenceCategoryNameError(typeof rawName === "string" ? rawName : "");
  if (err) throw new Error(err);
  const name = cleanReferenceCategoryName(rawName as string);
  const existing = findReferenceCategoryByName(p.referenceCategories ?? [], name);
  if (existing) return { category: existing, existed: true };
  const id = ensureReferenceCategory(p, name);
  return { category: (p.referenceCategories ?? []).find((c) => c.id === id)!, existed: false };
}

/** Mirror a generated character sheet into the references panel: ensure a
 *  "Characters" category exists and upsert a CustomRef named after the
 *  character into it, pointing at the same on-disk file as the CharacterSheet
 *  (so the sheet is manageable in the reference grid and citable as @[name]).
 *  Pure production mutation — file IO is the caller's job. Returns the
 *  category id used. */
export function upsertCharacterSheetRef(p: Production, name: string, rel: string, categoryName = "Characters"): string {
  const categoryId = ensureReferenceCategory(p, categoryName);
  const ref = (p.references ?? []).find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (ref) {
    ref.imagePath = rel;
    ref.artwork = undefined;
    ref.categoryId = categoryId;
  } else {
    p.references = [...(p.references ?? []), {
      id: `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      imagePath: rel,
      categoryId,
      shotIds: [],
    }];
  }
  return categoryId;
}

/**
 * The prompt actually used to generate/export a shot's board: a user override
 * set in Step 3 wins; otherwise the auto-derived boardPrompt applies.
 * When Magic Prompt is enabled, its alternate content store takes precedence
 * (still wrapped with Style/Brand paragraphs so style system remains separate).
 */
export function effectivePrompt(p: Production, shot: ProductionShot): string {
  if (p.magicEnabled && p.magicPrompts?.[shot.id]?.trim()) {
    const content = stripMagicLeakage(p.magicPrompts[shot.id].trim());
    const paras: string[] = [];
    const style = effectiveShotStyle(p, shot);
    // A detached style (stored graph, no style edge) suppresses the paragraph.
    if (style && (!shot.graph || styleEdgePresent(shot.graph, "composer"))) paras.push(`Style: ${style}`);
    const consistency: string[] = [];
    const brand = isBrandAttached(shot, "composer", "") ? brandPrompt(p) : "";
    if (brand) consistency.push(`Brand identity: ${brand}`);
    const haystack = `${shot.audio} ${shot.visual}`.toLowerCase();
    const excludedIds = new Set(shot.refExcluded ?? []);
    for (const c of p.characters) {
      if (c.key && c.name && !excludedIds.has(c.id) && haystack.includes(c.name.toLowerCase())) consistency.push(`${c.name}: ${c.key}.`);
    }
    if (consistency.length) paras.push(consistency.join("\n"));
    paras.push(content || "Establishing frame for this moment.");
    const base = paras.join("\n\n").slice(0, 2000);
    // Respect the brand plug (explicit false detaches even magic content).
    if (!isBrandAttached(shot, "composer", "")) return stripBrandParagraph(base);
    return base;
  }
  if (shot.prompt?.trim()) {
    // Manual prompts store content only; shared sections and reference tags
    // render from the stored graph (edges), so this and the preview are the
    // same projection. Legacy (graph-less) shots keep tag-driven output.
    return renderShotPrompt(p, shot, "composer");
  }
  return boardPrompt(p, shot);
}

/** Return the raw content-only text that effectivePrompt will use for this shot (without Style/Brand wrappers). */
export function effectivePromptContent(p: Production, shot: ProductionShot): string {
  if (p.magicEnabled && p.magicPrompts?.[shot.id]?.trim()) return stripMagicLeakage(p.magicPrompts[shot.id].trim());
  if (shot.prompt?.trim()) return parsePromptBoxes(shot.prompt).content.trim() || shot.prompt.trim();
  return shot.visual.trim() || "Establishing frame for this moment.";
}

/**
 * The prompt the active provider ultimately receives for a shot. Human tags
 * are converted to portable tokens here; the provider's citePrompt anchors
 * each token to the submitted reference position before calling MCP.
 */
export function openArtPrompt(p: Production, shot: ProductionShot, lookClause?: string): string {
  const base = resolveReferenceTags(p, shot, stripReferenceClause(effectivePrompt(p, shot)));
  // The look anchor: one verbatim LOOK clause first on every shot whose style
  // owns a frame — cited as a look, never as a subject.
  return styleFrameForShot(p, shot) ? withLookClause(base, lookClause) : base;
}

/**
 * The prompt a video submit sends for a shot. The stored motion text is
 * content-only; the shared Style (and a plugged Brand) sections are re-rendered
 * from the shot's style system — the same `renderPromptText`/`promptRefsFor`
 * pair the renderer uses at submit time — so a clip carries the same look as
 * its frame. The Style section is force-attached whenever the shot resolves a
 * style (a per-shot pick or the master), because a video prompt node with no
 * stored `Style:` line and no style edge has no legacy signal to inherit and
 * would otherwise silently drop the production look. `@[Name]` reference tags
 * in the motion text are left intact for the provider to anchor/upload.
 */
export function composeVideoPrompt(p: Production, shot: ProductionShot, motion: string): string {
  const content = stripSharedSections(motion ?? "").trim();
  const refs = promptRefsFor(p, shot, "videoprompt");
  const styleText = effectiveShotStyle(p, shot);
  return renderPromptText(content, {
    styleAttached: refs.styleAttached || !!styleText,
    styleText: styleText || refs.styleText,
    brandAttached: refs.brandAttached,
    brand: refs.brand,
  });
}

/** Workspace-relative styles dir for style frames (look plates). */
export const STYLES_DIR = "styles";

/** Relative path for one style's frame file (collision-safe per style id). */
export function styleFrameRelPath(styleId: string, ext = "png"): string {
  const safe = String(styleId || "style").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || "style";
  return `${STYLES_DIR}/${safe}.${ext}`;
}

/** Style-frame artwork as an uploadable data URL (on-disk imagePath). */
export function styleFrameDataUrl(p: Production, style: ProductionStyle): string | undefined {
  if (!style.imagePath?.trim()) return undefined;
  try {
    const buf = fs.readFileSync(assetPath(p, style.imagePath.trim()));
    const ext = path.extname(style.imagePath).slice(1).toLowerCase() || "png";
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/png";
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return undefined;
  }
}

/**
 * Persist a style-frame data URL to styles/ and return its workspace-relative
 * path. Mirrors the referencesDir persist flow (extension from MIME,
 * collision-handled) so frames survive as files, never inline JSON.
 */
export function writeStyleFrame(p: Production, styleId: string, dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  if (comma === -1 || !dataUrl.startsWith("data:image/")) throw new Error("Not a data-URL image.");
  const mime = dataUrl.slice(5, comma).split(";")[0];
  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "png";
  const buf = Buffer.from(dataUrl.slice(comma + 1), "base64");
  if (!buf.length) throw new Error("The image is empty.");
  fs.mkdirSync(assetPath(p, STYLES_DIR), { recursive: true });
  let rel = styleFrameRelPath(styleId, ext);
  let i = 2;
  while (fs.existsSync(assetPath(p, rel))) {
    const safe = String(styleId || "style").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || "style";
    rel = `${STYLES_DIR}/${safe} (${i}).${ext}`;
    i++;
  }
  fs.writeFileSync(assetPath(p, rel), buf);
  mediaFiles.register(p, rel, "image", "generated");
  return rel;
}

/** A reference resolved for a specific shot: matched character/product, or a
 *  custom reference associated to that shot. */
export interface ShotRef {
  /** Stable id of the source entry (character/product/custom reference) —
   *  used to look up per-shot prompt overrides. */
  id?: string;
  name: string;
  /** Script/model names this reference also answers to (tag resolution). */
  aliases?: string[];
  description?: string;
  artwork?: string;
}

/** MIME for a dropped reference video/audio file, by extension. */
const MEDIA_MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  flac: "audio/flac",
};

/** A dropped video/audio reference as an uploadable data URL, read from its
 *  on-disk `mediaPath`. Returns undefined for image refs (which live in
 *  `imagePath`/`artwork`) or when the media file is missing. */
export function refMediaDataUrl(p: Production, ref: { media?: "video" | "audio"; mediaPath?: string }): string | undefined {
  if (!ref.media || !ref.mediaPath) return undefined;
  try {
    const buf = fs.readFileSync(assetPath(p, ref.mediaPath));
    const ext = path.extname(ref.mediaPath).slice(1).toLowerCase();
    const mime = MEDIA_MIME_BY_EXT[ext] ?? (ref.media === "video" ? "video/mp4" : "audio/mpeg");
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch {
    return undefined;
  }
}

/** Reference artwork as an uploadable data URL: an on-disk `imagePath` is read
 *  at call time (references live in referencesDir as files), with legacy inline
 *  data URLs as the fallback. Returns undefined when no artwork is available. */
export function refArtworkDataUrl(p: Production, ref: { imagePath?: string; artwork?: string }): string | undefined {
  if (ref.imagePath) {
    try {
      const buf = fs.readFileSync(assetPath(p, ref.imagePath));
      const ext = path.extname(ref.imagePath).slice(1).toLowerCase() || "png";
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/png";
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch {
      return undefined;
    }
  }
  return ref.artwork || undefined;
}

/**
 * Work out which references a shot should use:
 *  - characters/products whose name appears in the shot's text (auto-matched);
 *  - characters/products explicitly attached via the shot's `refIds`;
 *  - custom references whose `shotIds` include this shot.
 * Deduplicated by name (first occurrence wins, so auto-matches keep their
 * position and token numbering stays stable).
 */
export function shotReferences(p: Production, shot: ProductionShot): ShotRef[] {
  const out: ShotRef[] = [];
  const push = (r: ShotRef) => {
    if (r.name && !out.some((o) => o.name.toLowerCase() === r.name.toLowerCase())) out.push(r);
  };
  // Only explicit human-friendly tags assign images to a shot. This prevents
  // script text, legacy shot toggles, or old associations from being uploaded.
  //
  // Candidates are kept LAZY: their artwork is read (and base64-encoded) only
  // when the shot actually cites the reference. Reading every reference's file
  // for every shot in a batch was a large transient memory spike — a batch of
  // shots each re-read all character sheets / plates / video refs at once.
  type Candidate = { id?: string; name: string; aliases?: string[]; read: () => string | undefined };
  const candidates: Candidate[] = [
    ...p.characters.map((c) => ({ id: c.id, name: c.name, aliases: c.aliases, read: () => refArtworkDataUrl(p, c) })),
    ...p.products.map((pr) => ({ id: pr.id, name: pr.name, aliases: pr.aliases, read: () => refArtworkDataUrl(p, pr) })),
    ...(p.references ?? []).map((r) => ({ id: r.id, name: r.name, aliases: r.aliases, read: () => refArtworkDataUrl(p, r) })),
  ];
  const materialize = (c: Candidate): ShotRef => ({ id: c.id, name: c.name, aliases: c.aliases, artwork: c.read() });
  const promptForTags = p.magicEnabled && p.magicPrompts?.[shot.id]?.trim()
    ? p.magicPrompts[shot.id]
    : shot.prompt ?? "";
  // Style-tagged references never upload: a citation stays as prompt text
  // context only, and nothing auto-attaches.
  const styleTagged = styleTaggedRefIds(p);
  const byTagName = buildRefNameIndex(candidates);
  for (const { name } of refTagMatches(promptForTags)) {
    const ref = byTagName.get(refLookupKey(name));
    if (ref && !(ref.id && styleTagged.has(ref.id))) push(materialize(ref));
  }
  return out;
}

/** Reference art actually handed to the image generator (those with artwork). */
export interface GenerationRef {
  name: string;
  dataUrl: string;
}

/** Relative path of the shot's archived original (the PNG the model returned
 *  or the file the user imported). Kept in the shot's `originals/` subfolder
 *  so a regenerate doesn't overwrite it. Never read by the renderer. */
export function boardOriginalRelPath(p: Production, shot: ProductionShot, ext = "png"): string {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  return `${p.assets.boardsDir}/${shot.number}/originals/shot-${shot.number}-${tag}.${ext}`;
}

/** Relative path of the served JPEG, grouped by shot. The renderer's
 *  boardImage/boardThumbnail IPCs read this file. */
export function boardJpegRelPath(p: Production, shot: ProductionShot): string {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  return `${p.assets.boardsDir}/${shot.number}/shot-${shot.number}-${tag}.jpg`;
}

/** Write both the archived original and the served JPEG for a frame. Returns
 *  the JPEG rel (what `shot.artwork` should point to). The original's
 *  extension is preserved (PNG for model output, original ext for imports).
 *  Both files share the same tag so the original ↔ JPEG mapping is
 *  deterministic — the external editor opens the original and the JPEG is
 *  regenerated from it when the file is edited externally. */
export function writeBoardFrame(
  p: Production,
  shot: ProductionShot,
  originalBytes: Buffer,
  originalExt: string
): { jpegRel: string; originalRel: string } {
  fs.mkdirSync(assetPath(p, `${p.assets.boardsDir}/${shot.number}`), { recursive: true });
  fs.mkdirSync(assetPath(p, `${p.assets.boardsDir}/${shot.number}/originals`), { recursive: true });
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const safeExt = (originalExt || "png").replace(/^\./, "").toLowerCase() || "png";
  const originalRel = `${p.assets.boardsDir}/${shot.number}/originals/shot-${shot.number}-${tag}.${safeExt}`;
  const jpegRel = `${p.assets.boardsDir}/${shot.number}/shot-${shot.number}-${tag}.jpg`;
  fs.writeFileSync(assetPath(p, originalRel), originalBytes);
  let jpegBytes: Buffer;
  try {
    const img = nativeImage?.createFromBuffer(originalBytes);
    jpegBytes = img && !img.isEmpty() ? img.toJPEG(90) : originalBytes;
  } catch {
    jpegBytes = originalBytes;
  }
  fs.writeFileSync(assetPath(p, jpegRel), jpegBytes);
  // Register the served frame with the media registry BEFORE it is exposed to
  // any consumer (the brief's rule: register a result before showing it).
  mediaFiles.register(p, jpegRel, "image", "generated");
  // Perf: pre-warm the graph LOD tiers in the background so the first
  // node-view paint of this take never pays the resize encode.
  prewarmMediaThumbnail(assetPath(p, jpegRel));
  return { jpegRel, originalRel };
}

/** Directory holding a shot's generated clips: `<boardsDir>/<number>/video`,
 *  beside that shot's frames. */
export function shotVideoDir(p: Production, shot: ProductionShot): string {
  return `${p.assets.boardsDir}/${shot.number}/video`;
}

/** Relative path for a freshly generated clip in the shot's `video/` folder.
 *  `variant` distinguishes edit clips (`edit`) and stitched tweens (`tween`);
 *  a random tag keeps every take. */
export function shotVideoRelPath(p: Production, shot: ProductionShot, ext = "mp4", variant?: string): string {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const mid = variant ? `-${variant}` : "";
  return `${shotVideoDir(p, shot)}/shot-${shot.number}${mid}-${tag}.${ext}`;
}

/** Write generated clip bytes into the shot's `video/` folder and return the
 *  workspace-relative path. Every provider routes its finished clip through
 *  here so the layout can't drift. */
export function writeShotVideo(
  p: Production,
  shot: ProductionShot,
  bytes: Buffer,
  ext = "mp4",
  variant?: string
): string {
  const rel = shotVideoRelPath(p, shot, ext, variant);
  fs.mkdirSync(assetPath(p, shotVideoDir(p, shot)), { recursive: true });
  fs.writeFileSync(assetPath(p, rel), bytes);
  mediaFiles.register(p, rel, "video", "generated");
  // Perf: faststart remux + poster pre-warm in the background so the first
  // node-view paint never pays a tail-seek metadata load or an ffmpeg extract.
  queueVideoFilePostProcess(assetPath(p, rel));
  return rel;
}

/** Directory holding a shot sequence's generated clips: `<outDir>/sequences/<id>`.
 *  Sequences own no board folder (their span covers several shots), so their
 *  takes live under `out/` like the other derived outputs. */
export function sequenceVideoDir(p: Production, seq: { id: string }): string {
  return `${p.assets.outDir}/sequences/${seq.id}`;
}

/** Relative path for a freshly generated clip in a sequence's folder. A random
 *  tag keeps every take. */
export function sequenceVideoRelPath(p: Production, seq: { id: string }, ext = "mp4"): string {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  return `${sequenceVideoDir(p, seq)}/sequence-${tag}.${ext}`;
}

/** Write generated clip bytes into the sequence's folder and return the
 *  workspace-relative path (the sequence counterpart of `writeShotVideo`). */
export function writeSequenceVideo(
  p: Production,
  seq: { id: string },
  bytes: Buffer,
  ext = "mp4"
): string {
  const rel = sequenceVideoRelPath(p, seq, ext);
  fs.mkdirSync(assetPath(p, sequenceVideoDir(p, seq)), { recursive: true });
  fs.writeFileSync(assetPath(p, rel), bytes);
  mediaFiles.register(p, rel, "video", "generated");
  queueVideoFilePostProcess(assetPath(p, rel));
  return rel;
}

/** Directory holding one workflow run's outputs:
 *  `<outDir>/workflows/<workflow>/<jobTag>`. Workflow results are not
 *  board frames or takes (a decompose run is a SET of layer files), so
 *  they land under `out/` like the other derived outputs, one folder
 *  per vendor job so a run's files always stay together. */
export function workflowResultDir(p: Production, workflow: string, jobId: string): string {
  const safeW = workflow.replace(/[^\w\-]+/g, "-") || "workflow";
  const tag = (jobId || "").replace(/[^\w\-]+/g, "").slice(0, 8) || Date.now().toString(36);
  return `${p.assets.outDir}/workflows/${safeW}/${tag}`;
}

/** Write every output of one workflow run into its job folder and return
 *  the workspace-relative paths, in the order the files were reported
 *  (the CLI's reply order — for decompose, the layer order). Files are
 *  named `<workflow>-##.<ext>` with a zero-padded index so the set
 *  sorts in report order. Every file registers with the media registry
 *  before it is exposed to any consumer, exactly like `writeShotVideo`. */
export function writeWorkflowResults(
  p: Production,
  workflow: string,
  jobId: string,
  kind: "image" | "video",
  files: { bytes: Buffer; ext: string }[]
): string[] {
  const dir = workflowResultDir(p, workflow, jobId);
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  const safeW = workflow.replace(/[^\w\-]+/g, "-") || "workflow";
  const width = String(Math.max(1, files.length)).length;
  const pad = Math.max(2, width);
  const rels: string[] = [];
  files.forEach((f, i) => {
    const safeExt = (/^[a-z0-9]{2,4}$/i.test(f.ext) ? f.ext : kind === "video" ? "mp4" : "png").toLowerCase();
    const rel = `${dir}/${safeW}-${String(i + 1).padStart(pad, "0")}.${safeExt}`;
    fs.writeFileSync(assetPath(p, rel), f.bytes);
    mediaFiles.register(p, rel, kind, "generated");
    if (kind === "video") queueVideoFilePostProcess(assetPath(p, rel));
    rels.push(rel);
  });
  return rels;
}

/** Move a freshly generated clip from wherever the provider landed it (a
 *  board folder) into the sequence's own folder, returning the new relative
 *  path. Providers are shot-parameterized, so a sequence generation borrows
 *  the first member shot for the vendor call — this detaches the result from
 *  that shot so a later board renumber can never orphan the sequence's takes.
 */
export function relocateClipToSequence(p: Production, seq: { id: string }, rel: string): string {
  const ext = path.extname(rel).toLowerCase().replace(/^\./, "") || "mp4";
  const dest = sequenceVideoRelPath(p, seq, ext);
  fs.mkdirSync(assetPath(p, sequenceVideoDir(p, seq)), { recursive: true });
  // The one move path: the registry entry follows the file, so the sequence's
  // take keeps resolving no matter where a later renumber relocates boards.
  const moved = mediaFiles.moveFile(p, rel, dest);
  if (!moved) throw new Error(`Couldn't move the generated clip into the sequence folder (${rel}) — the file may already be gone.`);
  return dest;
}

/** Derive the expected JPEG path for an original, or null when it isn't a
 *  board original (`boards/<shot>/originals/shot-<shot>-<tag>.<ext>`). */
export function jpegForOriginalRel(p: Production, originalRel: string): string | null {
  const esc = p.assets.boardsDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${esc}/(\\d{4})/originals/shot-\\d{4}-([^/]+)\\.[^/]+$`).exec(originalRel);
  if (!m) return null;
  const shotNumber = m[1];
  const tag = m[2];
  return `${p.assets.boardsDir}/${shotNumber}/shot-${shotNumber}-${tag}.jpg`;
}

/** Find the archived original file for a board JPEG (`boards/<shot>/shot-<shot>-<tag>.jpg`).
 *  With the post-fix layout both files share the tag, so a direct lookup works.
 *  For legacy frames that used independent tags, the scan falls back to the
 *  newest file in that shot's `originals/` directory. Returns the
 *  workspace-relative original rel or null when none exists. */
export function originalForJpegRel(p: Production, jpegRel: string): string | null {
  const esc = p.assets.boardsDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${esc}/(\\d{4})/shot-\\d{4}-([^/]+)\\.jpg$`, "i").exec(jpegRel);
  if (!m) return null;
  const shotNumber = m[1];
  const tag = m[2];
  const originalsDir = `${p.assets.boardsDir}/${shotNumber}/originals`;
  let absDir: string;
  try {
    absDir = assetPath(p, originalsDir);
  } catch {
    return null;
  }
  // Direct tag match first — the high-quality file the external editor edits.
  try {
    const files = fs.readdirSync(absDir);
    const direct = files.find((f) => f === `shot-${shotNumber}-${tag}.png` || f === `shot-${shotNumber}-${tag}.jpg` || f === `shot-${shotNumber}-${tag}.jpeg` || f === `shot-${shotNumber}-${tag}.webp` || f.startsWith(`shot-${shotNumber}-${tag}.`));
    if (direct) return `${originalsDir}/${direct}`;
    // Legacy: tags diverged — pick the newest original for that shot.
    let newest: { rel: string; mtime: number } | null = null;
    for (const f of files) {
      if (!/^shot-\d{4}-.+\.\w+$/.test(f)) continue;
      try {
        const st = fs.statSync(path.join(absDir, f));
        if (!newest || st.mtimeMs > newest.mtime) newest = { rel: `${originalsDir}/${f}`, mtime: st.mtimeMs };
      } catch {}
    }
    return newest?.rel ?? null;
  } catch {
    return null;
  }
}

/** Re-encode `originalRel` into `jpegRel` (90-quality JPEG). Returns true
 *  when the JPEG was overwritten, false when the original couldn't be read. */
export function regenerateBoardJpeg(p: Production, originalRel: string, jpegRel: string): boolean {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(assetPath(p, originalRel));
  } catch {
    return false;
  }
  let jpegBytes: Buffer;
  try {
    const img = nativeImage?.createFromBuffer(bytes);
    jpegBytes = img && !img.isEmpty() ? img.toJPEG(90) : bytes;
  } catch {
    jpegBytes = bytes;
  }
  try {
    fs.mkdirSync(path.dirname(assetPath(p, jpegRel)), { recursive: true });
    fs.writeFileSync(assetPath(p, jpegRel), jpegBytes);
    return true;
  } catch {
    return false;
  }
}

/** Point every string in the shot that names a moved file at its new path:
 *  the frame and its history, every node's takes (image, edit, upscale), the
 *  stored graph, anything else that kept the path. Exact matches only, so text
 *  that merely contains a path is left alone. Mutates in place. */
export function remapShotPaths(shot: ProductionShot, moved: ReadonlyMap<string, string>): void {
  if (!moved.size) return;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return moved.get(v) ?? v;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) v[i] = walk(v[i]);
    } else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) o[k] = walk(o[k]);
    }
    return v;
  };
  walk(shot);
}

/** Convert one legacy PNG frame to a JPEG in the shot's folder and archive the
 *  PNG to `originals/` under the same tag (so `originalForJpegRel` finds it).
 *  Returns the JPEG rel, or null when the PNG can't be read. */
function convertBoardPngToJpeg(p: Production, shot: ProductionShot, rel: string): string | null {
  const abs = assetPath(p, rel);
  let bytes: Buffer;
  try { bytes = fs.readFileSync(abs); } catch { return null; }
  const jpegRel = boardJpegRelPath(p, shot);
  const originalRel = jpegRel.replace(/\/(shot-[^/]+)\.jpg$/, "/originals/$1.png");
  fs.mkdirSync(assetPath(p, `${p.assets.boardsDir}/${shot.number}/originals`), { recursive: true });
  let jpegBytes: Buffer;
  try {
    const img = nativeImage?.createFromBuffer(bytes);
    jpegBytes = img && !img.isEmpty() ? img.toJPEG(90) : bytes;
  } catch {
    jpegBytes = bytes;
  }
  fs.writeFileSync(assetPath(p, jpegRel), jpegBytes);
  try { fs.renameSync(abs, assetPath(p, originalRel)); } catch { /* leave PNG in place; migration is best-effort */ }
  return jpegRel;
}

/** One-time migration: a legacy PNG frame (`shot.artwork` or a history entry)
 *  becomes a JPEG in the shot's folder, its PNG archived to `originals/`.
 *  Everything in the shot that named the PNG follows it (the image node's
 *  takes, an edit node's, the stored graph) and so does the media registry;
 *  otherwise the output pipe would put the moved path back on the frame. A
 *  PNG named twice is converted once. No-op when there is no readable PNG. */
export function migrateBoardArtworkToJpeg(p: Production, shot: ProductionShot): boolean {
  const moved = new Map<string, string>();
  for (const rel of [shot.artwork, ...(shot.artworkHistory ?? [])]) {
    if (!rel || !rel.toLowerCase().endsWith(".png") || moved.has(rel)) continue;
    const jpegRel = convertBoardPngToJpeg(p, shot, rel);
    if (jpegRel) moved.set(rel, jpegRel);
  }
  if (!moved.size) return false;
  remapShotPaths(shot, moved);
  mediaFiles.remapPaths(p, (rel) => moved.get(rel) ?? rel);
  return true;
}

/** One-time layout migration: storyboard frames used to live flat under
 *  `boards/` (`boards/shot-0100-<tag>.jpg` + `boards/originals/…`). They now
 *  live in a per-shot subfolder (`boards/0100/shot-0100-<tag>.jpg`,
 *  `boards/0100/originals/…`). Moves every referenced file (artwork, history,
 *  node-graph generations) plus the archived originals directory. Idempotent —
 *  already-relocated paths no longer match the flat pattern. */
export function relocateBoardLayout(p: Production, shot: ProductionShot): boolean {
  let changed = false;
  const moved = new Map<string, string>();
  const move = (rel: string): string => {
    if (!rel) return rel;
    const cached = moved.get(rel);
    if (cached) return cached;
    const flat = /^([^/]+)\/shot-(\d{4})-[^/]+\.(?:jpg|png|webp)$/i.exec(rel);
    if (!flat || flat[1] !== p.assets.boardsDir) return rel;
    const newRel = `${p.assets.boardsDir}/${flat[2]}/${path.basename(rel)}`;
    if (newRel === rel) return rel;
    try {
      const abs = assetPath(p, rel);
      if (!fs.existsSync(abs)) return rel;
      fs.mkdirSync(assetPath(p, `${p.assets.boardsDir}/${flat[2]}`), { recursive: true });
      fs.renameSync(abs, assetPath(p, newRel));
      changed = true;
      moved.set(rel, newRel);
      return newRel;
    } catch { return rel; }
  };
  for (const rel of [shot.artwork, ...(shot.artworkHistory ?? []), ...(shot.graphImageGens ?? []).map((g) => g.path)]) {
    if (rel) move(rel);
  }
  // Every holder in the shot (an edit node's take of the same file too) and
  // the media registry follow the moved files.
  if (moved.size) {
    remapShotPaths(shot, moved);
    mediaFiles.remapPaths(p, (rel) => moved.get(rel) ?? rel);
  }
  try {
    const originalsDir = assetPath(p, `${p.assets.boardsDir}/originals`);
    if (fs.existsSync(originalsDir)) {
      for (const f of fs.readdirSync(originalsDir)) {
        const m = /^shot-(\d{4})-[^/]+\.\w+$/i.exec(f);
        if (!m) continue;
        const dest = assetPath(p, `${p.assets.boardsDir}/${m[1]}/originals/${f}`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(path.join(originalsDir, f), dest);
        changed = true;
      }
    }
  } catch { /* best-effort */ }
  return changed;
}

/** Move a legacy flat clip rel (`<videosDir>/shot-<number>-...`, edit and tween
 *  variants included) into the shot's own `video/` folder. Returns the original
 *  rel when it isn't a legacy clip for this shot, so the migration is
 *  idempotent. */
function relocateVideoRel(p: Production, shot: ProductionShot, rel: string | undefined): string | undefined {
  if (!rel) return rel;
  const legacyDir = (p.assets as { videosDir?: string }).videosDir || "videos";
  const esc = legacyDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${esc}/shot-(\\d{4})-[^/]+$`).exec(rel);
  if (!m || m[1] !== shot.number) return rel;
  const newRel = `${shotVideoDir(p, shot)}/${path.basename(rel)}`;
  try {
    const abs = assetPath(p, rel);
    if (!fs.existsSync(abs)) return rel;
    fs.mkdirSync(assetPath(p, shotVideoDir(p, shot)), { recursive: true });
    fs.renameSync(abs, assetPath(p, newRel));
    return newRel;
  } catch {
    return rel;
  }
}

/** One-time layout migration: generated clips used to live flat in the
 *  production's `videos/` folder (`videos/shot-0100-<tag>.mp4`). They now live
 *  in the shot's own board folder under `video/`
 *  (`boards/0100/video/shot-0100-<tag>.mp4`), beside that shot's frames. Moves
 *  every referenced clip (videoPath, node-graph video/edit-video gens, tween
 *  block gens, stitched tween output) and rewrites the paths. Idempotent —
 *  already-relocated paths no longer match the flat pattern. */
export function relocateVideoLayout(p: Production, shot: ProductionShot): boolean {
  let changed = false;
  // Memoize old→new so a legacy path referenced by several fields (e.g.
  // `videoPath` AND a `graphVideoGens` entry, or `graphTweenOutput`) is only
  // moved once — the second lookup would otherwise see the source gone and
  // leave that field pointing at the old flat path.
  const moved = new Map<string, string>();
  const move = (rel: string | undefined): string | undefined => {
    if (!rel) return rel;
    const cached = moved.get(rel);
    if (cached) return cached;
    const next = relocateVideoRel(p, shot, rel);
    if (next !== rel && next) {
      changed = true;
      moved.set(rel, next);
    }
    return next;
  };
  if (shot.videoPath) shot.videoPath = move(shot.videoPath);
  if (shot.graphVideoGens?.length) shot.graphVideoGens = shot.graphVideoGens.map((g) => ({ ...g, path: move(g.path)! }));
  for (const node of shot.graphVideoNodes ?? []) {
    if (node.gens?.length) node.gens = node.gens.map((g) => ({ ...g, path: move(g.path)! }));
  }
  if (shot.graphTweenOutput) shot.graphTweenOutput = move(shot.graphTweenOutput);
  if (shot.graphTweenBlocks?.length) {
    shot.graphTweenBlocks = shot.graphTweenBlocks.map((b) =>
      b.gens?.length ? { ...b, gens: b.gens.map((g) => ({ ...g, path: move(g.path)! })) } : b
    );
  }
  // The media registry follows the moved clips.
  if (moved.size) mediaFiles.remapPaths(p, (rel) => moved.get(rel) ?? rel);
  return changed;
}

/** One-time migration: reference images used to be stored inline in the JSON
 *  as data URLs (`artwork`). They now live as files in referencesDir
 *  (`imagePath`), so write every legacy data-URL artwork out to disk and clear
 *  it. Runs for characters, products, and custom references. */
export function migrateReferenceArtwork(p: Production): boolean {
  let changed = false;
  const write = (ref: { name?: string; artwork?: string; imagePath?: string }): boolean => {
    if (!ref.artwork || !ref.artwork.startsWith("data:")) return false;
    if (ref.imagePath) return false;
    const comma = ref.artwork.indexOf(",");
    if (comma === -1) return false;
    let buf: Buffer;
    try { buf = Buffer.from(ref.artwork.slice(comma + 1), "base64"); } catch { return false; }
    if (!buf.length) return false;
    const mime = ref.artwork.slice(5, comma).split(";")[0];
    const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "png";
    const base = (ref.name ?? "reference").trim().replace(/\s+/g, "-").replace(/[^a-z0-9_-]+/gi, "").slice(0, 60) || "reference";
    const dir = p.assets.referencesDir;
    fs.mkdirSync(assetPath(p, dir), { recursive: true });
    let rel = `${dir}/${base}.${ext}`;
    let i = 2;
    while (fs.existsSync(assetPath(p, rel))) { rel = `${dir}/${base}-${i}.${ext}`; i++; }
    fs.writeFileSync(assetPath(p, rel), buf);
    ref.imagePath = rel;
    delete ref.artwork;
    return true;
  };
  for (const c of p.characters) if (write(c)) changed = true;
  for (const pr of p.products) if (write(pr)) changed = true;
  for (const r of p.references ?? []) if (write(r)) changed = true;
  return changed;
}

/** How many previous frames each shot keeps (the active one excluded). */
export const BOARD_HISTORY_CAP = 5;

/**
 * Make `rel` the shot's active frame, pushing the previous one into the
 * history (newest first, capped at BOARD_HISTORY_CAP, deduped).
 */
export function recordBoardArtwork(shot: ProductionShot, rel: string): void {
  if (shot.artwork || shot.artworkHistory) {
    shot.artworkHistory = [shot.artwork, ...(shot.artworkHistory ?? [])]
      .filter((v, i, a): v is string => !!v && v !== rel && a.indexOf(v) === i)
      .slice(0, BOARD_HISTORY_CAP);
  }
  shot.artwork = rel;
}

/** The edit node with `id`, else the first edit node (undefined when none). */
export function getEditNode(shot: ProductionShot, id?: string): GraphEditNode | undefined {
  const nodes = shot.graphEditNodes ?? [];
  return id ? nodes.find((n) => n.id === id) : nodes[0];
}

/** The edit node holding `rel` in its history, with the stored index. */
export function findEditGen(shot: ProductionShot, rel: string): { node: GraphEditNode; index: number } | null {
  for (const node of shot.graphEditNodes ?? []) {
    const index = node.gens?.findIndex((g) => g.path === rel) ?? -1;
    if (index >= 0) return { node, index };
  }
  return null;
}

/** The selected still of an edit node. */
export function editNodeSelection(shot: ProductionShot, id?: string): GraphGenItem | undefined {
  const node = getEditNode(shot, id);
  return node?.gens?.[node.genIndex ?? 0];
}

/** The selected still of the shot's upscale node (undefined when none). */
export function upscaleSelection(shot: ProductionShot): GraphGenItem | undefined {
  const node = shot.graphUpscale;
  return node?.gens?.[node.genIndex ?? 0];
}

/** The video node with `id`, else the first video node (undefined when none).
 *  Falls back to the legacy flat fields for a pre-migration shot. */
export function getVideoNode(shot: ProductionShot, id?: string): GraphVideoNode | undefined {
  const nodes = shot.graphVideoNodes ?? videoNodesFor(shot);
  return id ? nodes.find((n) => n.id === id) : nodes[0];
}

/** The selected clip of a video node. */
export function videoNodeSelection(shot: ProductionShot, id?: string): GraphGenItem | undefined {
  const node = getVideoNode(shot, id);
  return node?.gens?.[node.genIndex ?? 0];
}

/** Append a fresh video node, returning it. `source` is the pipe feeding it. */
export function newVideoNode(shot: ProductionShot, prompt: string, source?: GraphSource): GraphVideoNode {
  const nodes = shot.graphVideoNodes ??= [];
  let i = 0;
  while (nodes.some((n) => n.id === `vid${i}`)) i++;
  const node: GraphVideoNode = { id: `vid${i}`, prompt };
  if (source) node.source = source;
  nodes.push(node);
  return node;
}

/** Store a generated clip on the named video node (newest first), creating the
 *  node when the shot has none yet (e.g. a classic generation after every
 *  video node was removed). */
export function recordGraphVideoGen(shot: ProductionShot, nodeId: string, rel: string, prompt: string, model: string): void {
  const id = nodeId || "vid0";
  if (!shot.graphVideoNodes) shot.graphVideoNodes = videoNodesFor(shot);
  let node = shot.graphVideoNodes.find((n) => n.id === id);
  if (!node) {
    // Recreated after its node was deleted mid-flight: infer the family
    // from the id prefix so a reclaimed edit/Genjutsu take doesn't come
    // back as a generate node.
    node = { id, prompt: "", ...(id.startsWith("ev") ? { mode: "edit" as const } : id.startsWith("gm") ? { mode: "genjutsu-motion" as const } : id.startsWith("gs") ? { mode: "genjutsu-swap" as const } : {}) };
    shot.graphVideoNodes.push(node);
  }
  const item: GraphGenItem = { path: rel, prompt, model, at: new Date().toISOString() };
  node.gens = [item, ...(node.gens ?? [])].slice(0, GRAPH_HISTORY_CAP);
  node.genIndex = 0;
}

// ---- drafts: a take and the versions kept under it ---------------------------

/** A take and every version kept under it (`GraphGenItem.versions`). */
export function takeWithVersions(g: GraphGenItem): GraphGenItem[] {
  return [g, ...(g.versions ?? []).flatMap(takeWithVersions)];
}

/** Where a video take sits on a holder (a shot, or a sequence's graph): the
 *  list of a video node or an in-between block, and its place in it. Only a
 *  take of its own is found, never a version kept under another. */
function videoTakeSlot(holder: ProductionShot, rel: string): { list: GraphGenItem[]; index: number } | null {
  const lists = [
    ...(holder.graphVideoNodes ?? []).map((n) => n.gens ?? []),
    ...(holder.graphTweenBlocks ?? []).map((b) => b.gens ?? []),
  ];
  for (const list of lists) {
    const index = list.findIndex((g) => g.path === rel);
    if (index >= 0) return { list, index };
  }
  return null;
}

/**
 * Put a version of a take in the take's place, and the take under it. The
 * place itself does not change: the same slot in the same list (so the node's
 * selected take, its wiring and the output stay), the same select tag, take
 * number and media id. The registry entry of the place is re-pointed at the other
 * file, so a timeline clip that names the take by id shows the other file with
 * its position, trims and timing untouched; a clip or a shot that names it by
 * path is patched. Nothing is deleted: both files stay, each under an entry.
 *
 * It is how an upgrade lands (`landDraftFinal`) and how "Restore" works, in
 * either direction. False when `rel` is no take of its own on `holder`, or
 * `versionRel` is not one of its versions.
 */
export function swapTakeVersion(p: Production, holder: ProductionShot, rel: string, versionRel: string): boolean {
  const slot = videoTakeSlot(holder, rel);
  const main = slot?.list[slot.index];
  const version = main?.versions?.find((v) => v.path === versionRel);
  if (!slot || !main || !version || rel === versionRel) return false;
  const { versions, select, mediaId, takeNo, ...mainOwn } = main;
  const { versions: _nested, select: _select, mediaId: versionMediaId, takeNo: _versionNo, ...versionOwn } = version;
  slot.list[slot.index] = {
    ...versionOwn,
    ...(mediaId ? { mediaId } : {}),
    ...(select ? { select: true } : {}),
    ...(takeNo ? { takeNo } : {}),
    versions: [
      { ...mainOwn, ...(versionMediaId ? { mediaId: versionMediaId } : {}) },
      ...(versions ?? []).filter((v) => v !== version),
    ],
  };
  // Everything else that names either file by path now names the other.
  const swap = (r: string): string => (r === rel ? versionRel : r === versionRel ? rel : r);
  const holders: ProductionShot[] = [
    ...(p.scenes ?? []).flatMap((sc) => sc.shots ?? []),
    ...(p.shotSequences ?? []).flatMap((s) => (s.graph ? [s.graph] : [])),
  ];
  for (const h of holders) if (h.videoPath) h.videoPath = swap(h.videoPath);
  if (p.timeline?.clips?.some((c) => c.srcRel === rel || c.srcRel === versionRel)) {
    p.timeline = { ...p.timeline, clips: p.timeline.clips.map((c) => (c.srcRel && swap(c.srcRel) !== c.srcRel ? { ...c, srcRel: swap(c.srcRel) } : c)) };
  }
  mediaFiles.remapPaths(p, swap);
  // A file with no entry yet (a final that has just landed) gets one.
  mediaFiles.bootstrap(p, productionMediaRefs(p));
  return true;
}

/**
 * Land the final of a draft: it takes the draft's place (`swapTakeVersion`),
 * and the draft is kept under it as "Original 480p draft". The two name each
 * other: the final says which draft it was made from (`fromDraft`), the draft
 * says what took its place (`draft.replacedBy`). The draft's file is never
 * removed. False when the draft is no longer a take of its own on `holder`
 * (deleted meanwhile, or already upgraded): the caller then keeps the clip as
 * an ordinary take, so a paid result is never dropped.
 */
export function landDraftFinal(
  p: Production,
  holder: ProductionShot,
  draftRel: string,
  finalRel: string,
  info: { jobId?: string; resolution: string; credits?: TakeCredits; size?: { width: number; height: number } }
): boolean {
  const slot = videoTakeSlot(holder, draftRel);
  const item = slot?.list[slot.index];
  const draft = takeDraft(item);
  if (!slot || !item || !draft || draftRel === finalRel) return false;
  const at = new Date().toISOString();
  const final: GraphGenItem = {
    path: finalRel,
    prompt: item.prompt,
    model: item.model,
    at,
    ...(info.jobId ? { jobId: info.jobId } : {}),
    fromDraft: { jobId: draft.jobId, path: draftRel, resolution: info.resolution, ...(info.credits ? { credits: info.credits } : {}) },
    ...(info.size ? { size: info.size } : {}),
    // A sequence take's run record: the final was made from the same request.
    ...(item.sequence ? { sequence: item.sequence } : {}),
  };
  const { draftJobId: _legacy, ...kept } = item;
  slot.list[slot.index] = {
    ...kept,
    draft: { ...draft, replacedBy: { path: finalRel, ...(info.jobId ? { jobId: info.jobId } : {}), resolution: info.resolution, at } },
    versions: [final, ...(item.versions ?? []).filter((v) => v.path !== finalRel)],
  };
  return swapTakeVersion(p, holder, draftRel, finalRel);
}

/** The draft a provider job made, where it is now: the holder (a shot, or a
 *  sequence's graph) and the take's current file. Only a take of its own: a
 *  draft already kept under its final is not found, so it is not upgraded
 *  twice. */
export function draftByJob(p: Production, draftJobId: string): { holder: ProductionShot; rel: string } | undefined {
  const holders: ProductionShot[] = [
    ...(p.scenes ?? []).flatMap((sc) => sc.shots ?? []),
    ...(p.shotSequences ?? []).flatMap((s) => (s.graph ? [s.graph] : [])),
  ];
  for (const holder of holders) {
    const lists = [
      ...(holder.graphVideoNodes ?? []).map((n) => n.gens ?? []),
      ...(holder.graphTweenBlocks ?? []).map((b) => b.gens ?? []),
    ];
    for (const list of lists) {
      const hit = list.find((g) => takeDraft(g)?.jobId === draftJobId);
      if (hit) return { holder, rel: hit.path };
    }
  }
  return undefined;
}

/** Write what makes a take a draft (and its measured picture size) on the take
 *  that holds `rel`, wherever on the holder it was recorded. Called right
 *  after a take is recorded, by the direct path and by a fetch alike (as
 *  `setTakeJob` is). A no-op for a take that is not a draft. */
export function setTakeDraft(holder: ProductionShot, rel: string, draft: TakeDraft | undefined, size?: { width: number; height: number }): void {
  if (!rel || (!draft && !size)) return;
  for (const list of shotTakeLists(holder)) {
    for (const g of list) {
      if (g.path !== rel) continue;
      if (draft) g.draft = draft;
      if (size) g.size = size;
    }
  }
}

/** The source frame an edit node edits, resolved to a workspace-relative path:
 *  the parent edit node's selection or the image node's selection. Undefined
 *  for a reference / shot-frame source (the caller resolves those separately). */
export function editNodeSourcePath(shot: ProductionShot, node: GraphEditNode): string | undefined {
  const src = node.source;
  if (!src) return undefined;
  if (src.kind === "imagegen") return shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path;
  if (src.kind === "editgen") return editNodeSelection(shot, src.nodeId)?.path;
  return undefined;
}

/** Append a fresh edit node, returning it. `source` is the pipe feeding it. */
export function newEditNode(shot: ProductionShot, prompt: string, source?: GraphEditNode["source"]): GraphEditNode {
  const nodes = shot.graphEditNodes ??= [];
  let i = 0;
  while (nodes.some((n) => n.id === `edit${i}`)) i++;
  const node: GraphEditNode = { id: `edit${i}`, prompt };
  if (source) node.source = source;
  nodes.push(node);
  return node;
}

/** Put `node` on `shot` unless an edit node with its id is there already. A
 *  classic edit makes its node in the job's memory and stores it with the
 *  job's receipt, so a Fetch after a quit or crash mid-wait still finds the
 *  node, and a node made meanwhile can't take its id. */
export function ensureEditNode(shot: ProductionShot, node: GraphEditNode): void {
  if (!getEditNode(shot, node.id)) (shot.graphEditNodes ??= []).push({ ...node });
}

/** True when `ancestorId` is reachable from `nodeId` by following source pipes
 *  (used to reject edit→edit cycles). */
export function editNodeDependsOn(shot: ProductionShot, nodeId: string, ancestorId: string): boolean {
  const seen = new Set<string>();
  let cur = getEditNode(shot, nodeId);
  while (cur && cur.source?.kind === "editgen" && !seen.has(cur.id)) {
    if (cur.source.nodeId === ancestorId) return true;
    seen.add(cur.id);
    cur = getEditNode(shot, cur.source.nodeId);
  }
  return false;
}

/** The source pipe for a classic edit of the shot's current frame: chain from
 *  the output edit node, else the image node's frame, else the output
 *  reference. Undefined = the shot's current frame bytes (legacy still). */
export function chainSourceForEdit(shot: ProductionShot): GraphEditNode["source"] | undefined {
  if (shot.graphOutputSource === "editgen") {
    const from = getEditNode(shot, shot.graphOutputEditNodeId);
    if (from) return { kind: "editgen", nodeId: from.id };
  }
  if (shot.graphOutputSource === "imagegen") return { kind: "imagegen" };
  if (shot.graphOutputSource === "ref" && shot.graphOutputRefId) return { kind: "ref", refId: shot.graphOutputRefId };
  // The current frame resolves through the shared display (the pipe when
  // bound, the legacy mirrors otherwise): the still beside a clip is the
  // feed frame, the frozen copy the fallback. When it is an image-node take,
  // point the node's selection at it and wire image→node.
  const frame = resolveShotDisplay(shot);
  const still = frame.media === "still" ? frame.path : frame.stillPath ?? shot.artwork;
  const imageIndex = still ? shot.graphImageGens?.findIndex((g) => g.path === still) ?? -1 : -1;
  if (imageIndex >= 0) {
    shot.graphImageGenIndex = imageIndex;
    return { kind: "imagegen" };
  }
  return undefined;
}

/** Select a still by identity and route its owning node to the board output. */
export function selectBoardFrame(shot: ProductionShot, rel: string): void {
  const editHit = findEditGen(shot, rel);
  const imageIndex = shot.graphImageGens?.findIndex((g) => g.path === rel) ?? -1;
  const upIndex = shot.graphUpscale?.gens?.findIndex((g) => g.path === rel) ?? -1;
  if (!rel || (!editHit && imageIndex < 0 && upIndex < 0 && shot.artwork !== rel && !shot.artworkHistory?.includes(rel))) {
    throw new Error(`Cannot select board frame "${rel}": it is not in this shot's image/edit/upscale generations or artwork history.`);
  }
  if (editHit) {
    editHit.node.genIndex = editHit.index;
    setShotSelectedOutput(shot, { kind: "editgen", nodeId: editHit.node.id });
  } else if (upIndex >= 0 && shot.graphUpscale) {
    shot.graphUpscale.genIndex = upIndex;
    setShotSelectedOutput(shot, { kind: "upscale" });
  } else {
    if (imageIndex >= 0) {
      shot.graphImageGenIndex = imageIndex;
    } else {
      // Append legacy stills without shifting existing generations or fabricating metadata.
      const gens = shot.graphImageGens ??= [];
      gens.push({ path: rel, prompt: "", model: "", at: "" });
      shot.graphImageGenIndex = gens.length - 1;
    }
    setShotSelectedOutput(shot, { kind: "imagegen" });
  }
}

/** Board-frame original pairing: the originals-folder file sharing a
 *  board JPEG's tag, or null when `jpegRel` isn't a board JPEG path. */
function boardOriginalPrefix(p: Production, jpegRel: string): { originalsDir: string; prefix: string } | null {
  const esc = p.assets.boardsDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${esc}/(\\d{4})/shot-\\d{4}-([^/]+)\\.jpg$`, "i").exec(jpegRel);
  if (!m) return null;
  return { originalsDir: `${p.assets.boardsDir}/${m[1]}/originals`, prefix: `shot-${m[1]}-${m[2]}.` };
}

/** Undo-restore counterpart of the board-original trashing in
 *  `deleteGeneration`: when a restored document re-registers a board
 *  JPEG (and its bytes came back from the undo trash), put the archived
 *  original sharing its tag back too. No-op otherwise. */
export function restoreBoardOriginalFromTrash(p: Production, jpegRel: string): void {
  const info = boardOriginalPrefix(p, jpegRel);
  if (!info) return;
  let names: string[];
  try {
    names = fs.readdirSync(assetPath(p, undoTrashDir(p)));
  } catch {
    return;
  }
  for (const name of names) {
    if (name.endsWith(".undo.json")) continue;
    if (!name.startsWith(info.prefix) && !name.replace(/^\d+-/, "").startsWith(info.prefix)) continue;
    // Resolve the sidecar's original path; only originals of THIS frame.
    try {
      const side = JSON.parse(fs.readFileSync(assetPath(p, `${undoTrashDir(p)}/${name}.undo.json`), "utf8")) as { original?: unknown };
      if (typeof side.original === "string" && side.original.startsWith(`${info.originalsDir}/`)) {
        mediaFiles.restoreTrashedFile(p, side.original, undoTrashDir(p));
      }
    } catch { /* no sidecar — not ours to move */ }
  }
}

/** Delete a board frame's archived original when it shares the JPEG's tag.
 *  Strict (no legacy newest-file guess): a frame without a matching original
 *  leaves the originals folder alone rather than destroying another take. */
function deleteBoardOriginal(p: Production, jpegRel: string): void {
  // App-wide undo: the original goes to the undo trash alongside its
  // JPEG instead of being unlinked, so undoing the take deletion can
  // restore the pair (`restoreBoardOriginalFromTrash`).
  const esc = p.assets.boardsDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^${esc}/(\\d{4})/shot-\\d{4}-([^/]+)\\.jpg$`, "i").exec(jpegRel);
  if (!m) return;
  const originalsDir = `${p.assets.boardsDir}/${m[1]}/originals`;
  const prefix = `shot-${m[1]}-${m[2]}.`;
  let files: string[];
  try {
    files = fs.readdirSync(assetPath(p, originalsDir));
  } catch {
    return;
  }
  for (const f of files) {
    if (!f.startsWith(prefix)) continue;
    mediaFiles.trashFile(p, `${originalsDir}/${f}`, undoTrashDir(p));
  }
}

/**
 * Permanently delete one stored generation: remove its history entry, repair
 * the node's selection, and unlink the file (plus a board frame's archived
 * original). Throws when `rel` isn't a generation or is currently feeding the
 * storyboard/animatic/a pipe, so nothing else is left pointing at a missing
 * file. Callers save the production.
 */
export function deleteGeneration(p: Production, shot: ProductionShot, rel: string): void {
  const gen = findGeneration(shot, rel);
  if (!gen) throw new Error("That frame isn't a stored generation — nothing to delete.");
  const reason = generationInUse(shot, gen);
  if (reason) throw new Error(generationInUseMessage(reason));
  // The versions kept under the take (the draft under a final) go with it:
  // a file left behind would be found by Fetch and come back as a take.
  const kept = (takeAtPath(shot, rel)?.versions ?? []).flatMap(takeWithVersions).map((v) => v.path);
  // A take the animatic plays on purpose (a pinned segment) stays until
  // that segment is removed or swapped to another take.
  const pinnedUse = animaticTakeUse(p, shot, [rel, ...kept]);
  if (pinnedUse) throw new Error(generationInUseMessage(pinnedUse));
  if (!removeGeneration(shot, gen)) throw new Error("That generation's owner no longer exists.");
  for (const versionRel of kept) mediaFiles.trashFile(p, versionRel, undoTrashDir(p));
  // The one deletion path: the file moves to the undo trash (registry
  // still terminal-`deleted` at the original path) so a document undo
  // that re-registers this take restores its bytes too. The trash is
  // purged at session start, when no history can reach it any more.
  // state (dropped from the doc by the next normalize).
  mediaFiles.trashFile(p, rel, undoTrashDir(p));
  deleteBoardOriginal(p, rel);
}

/** Extensions treated as video (not image) when a saved reference is stored. */
const VIDEO_REF_EXTS = new Set([".mp4", ".mov", ".webm", ".m4v", ".mkv", ".avi"]);

/** The reference name for a "Save as reference" action nobody named: "Saved
 *  Ref", then "Saved Ref.001", "Saved Ref.002", … by the one rule for a taken
 *  name (`collisionFreeRefName`). Pure; exposed for tests. */
export function savedRefName(existingNames: Iterable<string>): string {
  return collisionFreeRefName(existingNames, "Saved Ref");
}

/** A popup-chosen category id, kept only when the production still has that
 *  category — anything else (omitted, stale, non-string) is uncategorized. */
export function validReferenceCategoryId(p: Production, categoryId: unknown): string | undefined {
  return typeof categoryId === "string" && categoryId && (p.referenceCategories ?? []).some((c) => c.id === categoryId)
    ? categoryId
    : undefined;
}

/** Resolve a save popup's name against the auto-generated default: a usable
 *  user name is sanitized and de-duplicated; an absent or unusable one keeps
 *  the default. `newId` is the not-yet-added reference's id. */
function resolveReferenceSaveName(p: Production, newId: string, asked: unknown, fallback: string): string {
  const cleaned = typeof asked === "string" ? sanitizeReferenceName(asked) : "";
  return cleaned ? uniqueReferenceName(p, newId, cleaned) : fallback;
}

/**
 * Save a stored production media file (any generated image or clip) as a new
 * reference: copy the file into referencesDir and append a CustomRef pointing
 * at the copy, so deleting the original generation later can't orphan the
 * reference. The reference is NOT tagged into any prompt — attaching it is an
 * explicit action. Returns the created reference. Callers save the production.
 */
export function saveGenerationAsReference(p: Production, rel: string, opts?: ReferenceSaveOptions): CustomRef {
  const src = assetPath(p, rel);
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
    throw new Error(`That file isn't on disk, so it can't be saved as a reference: ${rel}`);
  }
  const ext = path.extname(rel).toLowerCase() || ".png";
  const media = VIDEO_REF_EXTS.has(ext) ? "video" as const : "image" as const;
  const refId = newRefId();
  const name = resolveReferenceSaveName(p, refId, opts?.name, savedRefName((p.references ?? []).map((r) => r.name)));
  const categoryId = validReferenceCategoryId(p, opts?.categoryId);
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  let destRel = `${dir}/${name}${ext}`;
  let i = 2;
  while (fs.existsSync(assetPath(p, destRel))) {
    destRel = `${dir}/${name} (${i})${ext}`;
    i++;
  }
  fs.copyFileSync(src, assetPath(p, destRel));
  // The adopted copy registers with the media registry, so the reference
  // survives deleting the source generation and any later move re-points it.
  mediaFiles.register(p, destRel, media === "video" ? "video" : "image", "adopted");
  const ref: CustomRef = media === "video"
    ? { id: refId, name, media, mediaPath: destRel, shotIds: [], ...(categoryId ? { categoryId } : {}) }
    : { id: refId, name, imagePath: destRel, shotIds: [], ...(categoryId ? { categoryId } : {}) };
  p.references = [...(p.references ?? []), ref];
  return ref;
}

/**
 * Save the frame a video is paused on as a new image reference: extract the
 * exact `timeSec` frame via ffmpeg and store it in referencesDir as
 * `Video still.jpg` (then `Video still.001`, …), appended as a `CustomRef`. The reference
 * is NOT tagged into any prompt — attaching it is an explicit action. Returns
 * the created reference. Callers save the production.
 */
export async function saveVideoStillAsReference(
  p: Production,
  videoRel: string,
  timeSec: number,
  deps: VideoStillDeps,
  opts?: ReferenceSaveOptions,
): Promise<CustomRef> {
  const src = assetPath(p, videoRel);
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
    throw new Error(`That video isn't on disk, so no frame can be saved from it: ${videoRel}`);
  }
  const jpeg = await extractVideoStillFrame(src, timeSec, deps);
  const refId = newRefId();
  const name = resolveReferenceSaveName(p, refId, opts?.name, videoStillName((p.references ?? []).map((r) => r.name)));
  const categoryId = validReferenceCategoryId(p, opts?.categoryId);
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  let destRel = `${dir}/${name}.jpg`;
  let i = 2;
  while (fs.existsSync(assetPath(p, destRel))) {
    destRel = `${dir}/${name} (${i}).jpg`;
    i++;
  }
  fs.writeFileSync(assetPath(p, destRel), jpeg);
  const ref: CustomRef = { id: refId, name, imagePath: destRel, shotIds: [], ...(categoryId ? { categoryId } : {}) };
  p.references = [...(p.references ?? []), ref];
  return ref;
}

/**
 * Create the 720p duplicate of a video reference: transcode its file into
 * referencesDir and append a `CustomRef` named `<name>_720p` pointing at
 * the copy, so the duplicate is a first-class reference the user can reuse
 * anywhere (and deleting the original can't orphan it). Idempotent — a
 * duplicate with its file present is returned as-is, so repeated retry
 * clicks transcode once. The source's category carries over unless it is a
 * style category, and `styleOnly` never carries: a duplicate that was
 * silently style-tagged (and so never uploaded) would surprise. Returns the duplicate;
 * callers save the production. Throws (writing nothing) when the source is
 * missing/not a video or the transcode fails.
 */
export async function create720pReference(
  p: Production,
  refId: string,
  deps: VideoRef720Deps
): Promise<CustomRef> {
  const src = (p.references ?? []).find((r) => r.id === refId);
  if (!src) throw new Error("That reference no longer exists, so no 720p copy can be made.");
  if (src.media !== "video" || !src.mediaPath) {
    throw new Error(`"${src.name}" isn't a video reference, so it has no 720p copy.`);
  }
  const wantedName = ref720pName(src.name);
  const existing = (p.references ?? []).find(
    (r) => r.media === "video" && r.mediaPath && r.name.trim().toLowerCase() === wantedName.toLowerCase()
  );
  if (existing?.mediaPath && fs.existsSync(assetPath(p, existing.mediaPath))) return existing;
  const srcAbs = assetPath(p, src.mediaPath);
  if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) {
    throw new Error(`That video isn't on disk, so no 720p copy can be made: ${src.mediaPath}`);
  }
  const newId = newRefId();
  const name = uniqueReferenceName(p, newId, wantedName);
  const fileBase = `${path.parse(src.mediaPath).name}_720p`;
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  let destRel = `${dir}/${fileBase}.mp4`;
  let i = 2;
  while (fs.existsSync(assetPath(p, destRel))) {
    destRel = `${dir}/${fileBase} (${i}).mp4`;
    i++;
  }
  try {
    await transcodeVideoFileTo720p(srcAbs, assetPath(p, destRel), deps);
  } catch (e) {
    try { fs.unlinkSync(assetPath(p, destRel)); } catch { /* nothing was written */ }
    throw e;
  }
  // The transcoded copy registers with the media registry (adopted, like a
  // saved-as-reference copy) so deleting the original can't orphan it.
  mediaFiles.register(p, destRel, "video", "adopted");
  const srcCategory = src.categoryId
    ? (p.referenceCategories ?? []).find((c) => c.id === src.categoryId)
    : undefined;
  const ref: CustomRef = {
    id: newId,
    name,
    media: "video",
    mediaPath: destRel,
    shotIds: [],
    ...(src.categoryId && srcCategory?.kind !== "style" ? { categoryId: src.categoryId } : {}),
  };
  p.references = [...(p.references ?? []), ref];
  return ref;
}

/**
 * Delete one stored take from a shot sequence's video nodes (the file is
 * unlinked). The selected index clamps; an emptied take list leaves the
 * sequence's output unbound (the animatic's slate). Pure production mutation —
 * callers save.
 */
export function deleteSequenceTake(p: Production, sequenceId: string, rel: string): void {
  const seq = (p.shotSequences ?? []).find((s) => s.id === sequenceId);
  if (!seq?.graph) throw new Error("That shot sequence has no canvas takes.");
  if (!rel) return;
  let removed = false;
  // The take's file and those of the versions kept under it (the draft under a final).
  const files = new Set<string>([rel]);
  for (const node of seq.graph.graphVideoNodes ?? []) {
    const gens = node.gens ?? [];
    const gone = gens.filter((g) => g.path === rel);
    if (!gone.length) continue;
    for (const v of gone.flatMap(takeWithVersions)) files.add(v.path);
    node.gens = gens.filter((g) => g.path !== rel);
    node.genIndex = Math.min(node.genIndex ?? 0, Math.max(0, node.gens.length - 1));
    removed = true;
  }
  if (!removed) throw new Error("That take no longer exists.");
  // Only files under the sequence's own folder are ours to unlink.
  for (const file of files) {
    if (file.startsWith(sequenceVideoDir(p, seq))) {
      mediaFiles.trashFile(p, file, undoTrashDir(p)); // undo trash, not unlink — an undo restores the clip
    }
  }
}

/** A fresh reference id (same shape the other reference-creation paths use). */
export function newRefId(): string {
  return `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** The category every dissolved shot sequence's clip lands in. */
export const SHOT_SEQUENCE_CATEGORY = "Shot Sequences";

/**
 * Preserve a shot sequence's generated video as a reference before the
 * sequence goes away (explicit delete, or its last member removed for good):
 * the clip is copied into referencesDir under the "Shot Sequences" category,
 * named after the sequence, so nothing the user generated is lost with the
 * span. Returns null when the sequence never produced a clip (nothing to
 * preserve). Callers save the production.
 */
export function saveSequenceVideoAsReference(p: Production, seq: ShotSequence): CustomRef | null {
  const rel = sequenceSelectedTake(seq);
  if (!rel) return null;
  const src = assetPath(p, rel);
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return null;
  const ext = path.extname(rel).toLowerCase() || ".mp4";
  const base = (seq.name || "Shot Sequence").trim().slice(0, 80) || "Shot Sequence";
  const name = collisionFreeRefName((p.references ?? []).map((r) => r.name), base);
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  const safe = name.replace(/[\\/:*?"<>|]/g, "_");
  let destRel = `${dir}/${safe}${ext}`;
  for (let i = 2; fs.existsSync(assetPath(p, destRel)); i++) destRel = `${dir}/${safe} (${i})${ext}`;
  fs.copyFileSync(src, assetPath(p, destRel));
  const ref: CustomRef = {
    id: newRefId(),
    name,
    media: "video",
    mediaPath: destRel,
    categoryId: ensureReferenceCategory(p, SHOT_SEQUENCE_CATEGORY),
    shotIds: [...seq.shotIds],
  };
  p.references = [...(p.references ?? []), ref];
  return ref;
}

/**
 * Remove one shot sequence (the storyboard bar's delete). Its generated video
 * (if any) is preserved as a "Shot Sequences" reference first — the confirm
 * dialog warns about this. Returns the removed sequence and the saved
 * reference (null when there was no clip). Callers save the production.
 */
export function removeShotSequence(p: Production, sequenceId: string): { seq: ShotSequence; saved: CustomRef | null } {
  const seq = (p.shotSequences ?? []).find((s) => s.id === sequenceId);
  if (!seq) throw new Error("That shot sequence no longer exists.");
  const saved = saveSequenceVideoAsReference(p, seq);
  p.shotSequences = (p.shotSequences ?? []).filter((s) => s.id !== sequenceId);
  return { seq, saved };
}

/**
 * Drop permanently-removed shots from every sequence's span, dissolving any
 * sequence whose span is gone (its clip is preserved exactly like an explicit
 * delete). Returns the dissolved sequences for logging. Shots merely archived
 * to the outdated panel do NOT come through here — they stay sequence members
 * (read-side `normalizeShotSequences` counts outdated ids as live), so a
 * restore brings the sequence back whole. Callers save the production.
 */
export function removeShotsFromSequences(p: Production, shotIds: Iterable<string>): ShotSequence[] {
  const gone = new Set(shotIds);
  if (!gone.size || !(p.shotSequences ?? []).length) return [];
  const dissolved: ShotSequence[] = [];
  const kept: ShotSequence[] = [];
  for (const seq of p.shotSequences ?? []) {
    const members = seq.shotIds.filter((id) => !gone.has(id));
    if (!members.length) {
      saveSequenceVideoAsReference(p, seq);
      dissolved.push(seq);
      continue;
    }
    if (members.length === seq.shotIds.length) {
      kept.push(seq);
      continue;
    }
    kept.push({
      ...seq,
      shotIds: members,
      // Wired inputs live on the graph's video nodes; drop the removed shots.
      // The timed timeline drops a removed member's segment too.
      ...(seq.graph
        ? {
            graph: {
              ...seq.graph,
              ...(seq.graph.graphVideoNodes
                ? { graphVideoNodes: seq.graph.graphVideoNodes.map((n) => (Array.isArray(n.refIds) ? { ...n, refIds: n.refIds.filter((id) => !gone.has(id)) } : n)) }
                : {}),
              ...(seq.graph.graphSequence?.segments
                ? { graphSequence: { ...seq.graph.graphSequence, segments: seq.graph.graphSequence.segments.filter((s) => !gone.has(s.shotId)) } }
                : {}),
            },
          }
        : {}),
    });
  }
  p.shotSequences = kept;
  return dissolved;
}

/**
 * Every workspace-relative media path a shot can hold (frames, histories,
 * node-generation entries, clips). The relocation below moves each backing
 * file and rewrites exactly these fields — one list so a new path-bearing
 * field can't silently stop following its shot on reorder.
 */
export function shotMediaRefs(shot: ProductionShot): string[] {
  const refs: string[] = [];
  const push = (rel: string | undefined) => { if (typeof rel === "string" && rel) refs.push(rel); };
  push(shot.artwork);
  for (const r of shot.artworkHistory ?? []) push(r);
  for (const g of shot.graphImageGens ?? []) push(g.path);
  for (const g of shot.graphVideoGens ?? []) push(g.path);
  // A video take's versions (the draft kept under its final) are files of
  // the shot too: they move with it and keep their registry entry.
  for (const node of shot.graphVideoNodes ?? []) for (const g of node.gens ?? []) for (const t of takeWithVersions(g)) push(t.path);
  for (const g of shot.graphEditGens ?? []) push(g.path);
  for (const node of shot.graphEditNodes ?? []) for (const g of node.gens ?? []) push(g.path);
  for (const g of shot.graphUpscale?.gens ?? []) push(g.path);
  push(shot.videoPath);
  push(shot.graphTweenOutput);
  for (const b of shot.graphTweenBlocks ?? []) for (const g of b.gens ?? []) for (const t of takeWithVersions(g)) push(t.path);
  return [...new Set(refs)];
}

/**
 * Every workspace-relative media path a production references — active shots,
 * the outdated bucket, sequence canvases, style frames, references,
 * voiceover/music. The media registry bootstraps from this
 * list at load, so a new path-bearing field must land here too (or the
 * registry can't track it and the missing-media state drifts).
 */
export function productionMediaRefs(p: Production): string[] {
  const refs = new Set<string>();
  const add = (rel: string | undefined) => { if (typeof rel === "string" && rel) refs.add(rel); };
  for (const scene of p.scenes ?? []) {
    for (const shot of scene.shots ?? []) for (const rel of shotMediaRefs(shot)) refs.add(rel);
  }
  for (const shot of p.outdatedShots ?? []) for (const rel of shotMediaRefs(shot)) refs.add(rel);
  for (const seq of p.shotSequences ?? []) {
    if (seq.graph) for (const rel of shotMediaRefs(seq.graph)) refs.add(rel);
  }
  for (const style of p.styles ?? []) add(style.imagePath);
  for (const c of p.characters ?? []) add(c.imagePath);
  for (const pr of p.products ?? []) add(pr.imagePath);
  for (const r of p.references ?? []) {
    add(r.imagePath);
    add(r.mediaPath);
  }
  add(p.voiceoverPath);
  add(p.musicPath);
  // A pinned animatic segment holds its take even after the take left the
  // shot's history (the history is capped): its registry entry must stay
  // so the take's id keeps resolving when the file moves.
  for (const c of p.timeline?.clips ?? []) if (c.pinned) add(clipMediaPath(p, c));
  return [...refs];
}

/**
 * Rewrite every workspace-relative media path a shot can hold through `remap`,
 * in place. Pairs with `shotMediaRefs` (same field list) so a new path-bearing
 * field follows its shot on every relocation — renumber, and the re-ingest
 * outdated archive/restore moves.
 */
function mapShotMediaPaths(shot: ProductionShot, remap: (rel: string) => string): void {
  const one = (rel: string | undefined): string | undefined =>
    typeof rel === "string" && rel ? remap(rel) : rel;
  // A video take: its own file, the files of the versions kept under it, and
  // the paths by which a final and its draft name each other.
  const videoTake = (g: GraphGenItem): GraphGenItem => ({
    ...g,
    path: one(g.path)!,
    ...(g.versions?.length ? { versions: g.versions.map(videoTake) } : {}),
    ...(g.fromDraft ? { fromDraft: { ...g.fromDraft, path: one(g.fromDraft.path)! } } : {}),
    ...(g.draft?.replacedBy ? { draft: { ...g.draft, replacedBy: { ...g.draft.replacedBy, path: one(g.draft.replacedBy.path)! } } } : {}),
  });
  shot.artwork = one(shot.artwork);
  if (shot.artworkHistory?.length) shot.artworkHistory = shot.artworkHistory.map((r) => one(r)!);
  if (shot.graphImageGens?.length) shot.graphImageGens = shot.graphImageGens.map((g) => ({ ...g, path: one(g.path)! }));
  if (shot.graphVideoGens?.length) shot.graphVideoGens = shot.graphVideoGens.map((g) => ({ ...g, path: one(g.path)! }));
  for (const node of shot.graphVideoNodes ?? []) {
    if (node.gens?.length) node.gens = node.gens.map(videoTake);
  }
  if (shot.graphEditGens?.length) shot.graphEditGens = shot.graphEditGens.map((g) => ({ ...g, path: one(g.path)! }));
  for (const node of shot.graphEditNodes ?? []) {
    if (node.gens?.length) node.gens = node.gens.map((g) => ({ ...g, path: one(g.path)! }));
  }
  if (shot.graphUpscale?.gens?.length) {
    shot.graphUpscale.gens = shot.graphUpscale.gens.map((g) => ({ ...g, path: one(g.path)! }));
  }
  shot.videoPath = one(shot.videoPath);
  shot.graphTweenOutput = one(shot.graphTweenOutput);
  if (shot.graphTweenBlocks?.length) {
    shot.graphTweenBlocks = shot.graphTweenBlocks.map((b) =>
      b.gens?.length ? { ...b, gens: b.gens.map(videoTake) } : b
    );
  }
}

/** Orphaned board folders a renumber had to park out of its way: each
 *  `boards/<NNNN>` whose number belongs to no shot in the production was
 *  moved — bytes intact — to the number-free archive namespace. */
export interface RelocateBoardsResult {
  parkedOrphans: Array<{ from: string; to: string }>;
}

/**
 * Relocate storyboard board folders/files when shots are renumbered (e.g.
 * drag-reorder). For every shot whose number changed (old→new), move its
 * per-shot directory boards/<old> → boards/<new> (via temp, so permuted
 * numbers can't collide), rename inner filenames shot-<old>- →
 * shot-<new>-, move referenced files that live outside the numbered folders
 * individually, and patch every media path stored on the shot. Stored paths
 * whose files are missing (dangling links from an earlier failure) are left
 * untouched — a reorder must never manufacture new broken links.
 * promptOverrides (keyed by number) follows the shot as well.
 *
 * A pre-existing boards/<new> folder that belongs to a shot in the
 * production (and isn't itself moving) still refuses the reorder — those
 * are another shot's frames. A folder whose number belongs to NO shot is
 * an orphan (typically a deleted shot's leftovers): it is parked under
 * boards/outdated/orphan-<NNNN> (reported in the result, never overwritten
 * or deleted) and the reorder proceeds; orphans the renumber doesn't need
 * are left exactly where they are.
 *
 * Every filesystem mutation is journaled; on any failure the journal is
 * rolled back, the in-memory shots/media registry/prompt overrides are
 * restored to their pre-call state (numbers included), and an error is
 * thrown BEFORE the caller persists, so disk and JSON stay consistent (the
 * reorder surfaces as an error banner instead of silently cross-wiring
 * frames between shots).
 */
export function relocateBoardsForRenumber(
  p: Production,
  oldNumbers: Map<string, string>
): RelocateBoardsResult {
  const boardsDir = p.assets.boardsDir;
  // Shots that actually changed number.
  const moves: Array<{ shot: ProductionShot; oldNum: string; newNum: string }> = [];
  for (const sc of p.scenes) {
    for (const shot of sc.shots) {
      const old = oldNumbers.get(shot.id);
      if (old && old !== shot.number) moves.push({ shot, oldNum: old, newNum: shot.number });
    }
  }
  if (!moves.length) return { parkedOrphans: [] };
  // Live numbers that are NOT moving: a destination folder with one of
  // these numbers holds another shot's frames. Any other pre-existing
  // destination folder is an orphan (no shot owns its number).
  const movedIds = new Set(moves.map((m) => m.shot.id));
  const stationaryNumbers = new Set<string>();
  for (const sc of p.scenes) {
    for (const shot of sc.shots) {
      if (!movedIds.has(shot.id)) stationaryNumbers.add(shot.number);
    }
  }
  // Pre-call snapshots for the in-memory half of the rollback: a failure
  // after paths were patched (phase 4/5) must leave the production object
  // exactly as it was, not merely unsaved.
  const shotSnapshots = new Map<string, ProductionShot>();
  for (const { shot } of moves) shotSnapshots.set(shot.id, structuredClone(shot));
  const mediaSnapshot = p.media ? structuredClone(p.media) : p.media;
  const overridesSnapshot = p.promptOverrides ? { ...p.promptOverrides } : p.promptOverrides;
  const parkedOrphans: Array<{ from: string; to: string }> = [];

  const existsRel = (rel: string): boolean => {
    try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
  };
  const journal: Array<{ from: string; to: string }> = [];
  const createdDirs: string[] = [];
  const rollback = () => {
    for (let i = journal.length - 1; i >= 0; i--) {
      try { fs.renameSync(journal[i].to, journal[i].from); } catch { /* best-effort */ }
    }
    for (const d of createdDirs) {
      try { fs.rmdirSync(d); } catch { /* non-empty or gone — leave it */ }
    }
    // In-memory half: restore every moved shot (paths patched in phase 4,
    // plus the number the caller already changed) and the registries, so a
    // failed relocate leaves the production object itself unchanged.
    for (const { shot, oldNum } of moves) {
      const snap = shotSnapshots.get(shot.id);
      if (!snap) continue;
      const rec = shot as unknown as Record<string, unknown>;
      for (const key of Object.keys(rec)) delete rec[key];
      Object.assign(rec, structuredClone(snap));
      shot.number = oldNum;
    }
    p.media = mediaSnapshot;
    p.promptOverrides = overridesSnapshot;
  };
  const fail = (msg: string): never => {
    rollback();
    throw new Error(msg);
  };
  const mkdirs = (abs: string) => {
    try {
      if (!fs.existsSync(abs)) {
        fs.mkdirSync(abs, { recursive: true });
        createdDirs.push(abs);
      }
    } catch (e) {
      fail(`Shot reorder failed: cannot create folder ${abs} (${e instanceof Error ? e.message : e})`);
    }
  };
  const rename = (fromAbs: string, toAbs: string, label: string) => {
    try {
      fs.renameSync(fromAbs, toAbs);
      journal.push({ from: fromAbs, to: toAbs });
    } catch (e) {
      fail(`Shot reorder failed: cannot move ${label} (${e instanceof Error ? e.message : e})`);
    }
  };

  // Where a stored path lands after its shot moves oldNum→newNum: the numbered
  // folder prefix swaps, and a shot-<old>- filename swaps (flat files keep
  // their folder — grouping them is the layout migration's job, not reorder's).
  const relocatedRel = (rel: string, oldNum: string, newNum: string): string => {
    const dirPrefix = `${boardsDir}/${oldNum}/`;
    if (rel.startsWith(dirPrefix)) {
      return `${boardsDir}/${newNum}/` + rel.slice(dirPrefix.length).split(`shot-${oldNum}-`).join(`shot-${newNum}-`);
    }
    const slash = rel.lastIndexOf("/");
    const dir = slash >= 0 ? rel.slice(0, slash) : "";
    const base = slash >= 0 ? rel.slice(slash + 1) : rel;
    if (base.startsWith(`shot-${oldNum}-`)) {
      const newBase = `shot-${newNum}-` + base.slice(`shot-${oldNum}-`.length);
      return dir ? `${dir}/${newBase}` : newBase;
    }
    return rel;
  };

  // Snapshot which referenced files exist BEFORE touching disk, so per-file
  // moves and path patches agree on what actually moved.
  const oldExists = new Map<string, boolean>();
  for (const { shot } of moves) {
    for (const rel of shotMediaRefs(shot)) {
      if (!oldExists.has(rel)) oldExists.set(rel, existsRel(rel));
    }
  }

  // Sweep stale temp dirs from an interrupted earlier reorder (ours alone —
  // the .tmp-reorder- prefix is unique to this function).
  try {
    const boardsAbs = assetPath(p, boardsDir);
    if (fs.existsSync(boardsAbs)) {
      for (const entry of fs.readdirSync(boardsAbs)) {
        if (entry.startsWith(".tmp-reorder-")) {
          try { fs.rmSync(path.join(boardsAbs, entry), { recursive: true, force: true }); } catch { /* keep going */ }
        }
      }
    }
  } catch { /* best-effort */ }

  // Phase 1: each old dir → temp dir (permuted numbers can't collide while
  // every source folder is parked aside).
  const tempByOld = new Map<string, string>(); // oldNum → tempRel
  for (const { oldNum } of moves) {
    if (tempByOld.has(oldNum)) continue; // two shots sharing one old number (pre-broken) — move once
    const oldRel = `${boardsDir}/${oldNum}`;
    let oldAbs: string;
    try { oldAbs = assetPath(p, oldRel); } catch { continue; }
    let st: fs.Stats;
    try { st = fs.statSync(oldAbs); } catch { continue; }
    if (!st.isDirectory()) continue; // a stray file — handled per-file in phase 3
    if (!existsRel(oldRel)) continue;
    const tmpRel = `${boardsDir}/.tmp-reorder-${oldNum}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    rename(oldAbs, assetPath(p, tmpRel), `board folder ${oldRel}`);
    tempByOld.set(oldNum, tmpRel);
  }

  // Phase 2: temp → final new dir, renaming inner shot-<old>- filenames.
  // A pre-existing new dir owned by a stationary shot would mean clobbering
  // another shot's frames, so fail (rolling back) instead of deleting it.
  // A pre-existing new dir owned by NO shot is an orphan (a deleted shot's
  // leftover): park it under boards/outdated/orphan-<NNNN> — journaled, so
  // a later failure puts it back — and proceed.
  const renameInDir = (dirRel: string, oldNum: string, newNum: string) => {
    let dirAbs: string;
    try { dirAbs = assetPath(p, dirRel); } catch { return; }
    let entries: string[];
    try { entries = fs.readdirSync(dirAbs); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dirAbs, entry);
      try {
        const st = fs.statSync(full);
        if (st.isDirectory()) {
          renameInDir(`${dirRel}/${entry}`, oldNum, newNum);
        } else if (entry.includes(`shot-${oldNum}-`)) {
          const newEntry = entry.split(`shot-${oldNum}-`).join(`shot-${newNum}-`);
          rename(full, path.join(dirAbs, newEntry), `board file ${dirRel}/${entry}`);
        }
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("Shot reorder failed:")) throw e;
        // Unreadable entry — leave it; verification below reports it.
      }
    }
  };
  for (const { oldNum, newNum } of moves) {
    const tmpRel = tempByOld.get(oldNum);
    if (!tmpRel) continue;
    const newRel = `${boardsDir}/${newNum}`;
    if (existsRel(newRel)) {
      if (stationaryNumbers.has(newNum)) {
        fail(`Shot reorder failed: ${newRel} already exists and is not part of this reorder — refusing to overwrite another shot's frames.`);
      }
      // Orphaned folder (its shot was deleted): park it out of the numbered
      // namespace instead of failing or overwriting it.
      let parkRel = `${boardsDir}/outdated/orphan-${newNum}`;
      for (let i = 2; existsRel(parkRel); i++) parkRel = `${boardsDir}/outdated/orphan-${newNum}-${i}`;
      mkdirs(path.dirname(assetPath(p, parkRel)));
      rename(assetPath(p, newRel), assetPath(p, parkRel), `orphaned board folder ${newRel}`);
      parkedOrphans.push({ from: newRel, to: parkRel });
    }
    mkdirs(path.dirname(assetPath(p, newRel)));
    rename(assetPath(p, tmpRel), assetPath(p, newRel), `board folder ${tmpRel}`);
    renameInDir(newRel, oldNum, newNum);
  }

  // Phase 3: referenced files outside the numbered folders (legacy flat
  // files) move individually to their relocated paths. A file that can't be
  // moved (already broken link, external lock) keeps its stored path — the
  // reorder still goes through for everything else, and refreshBoardLinks
  // remains the repair tool. Only clobbering another shot's frames (phase 2)
  // or losing a file we did move (phase 5) fails the reorder.
  const newLanded = new Set<string>();
  for (const { shot, oldNum, newNum } of moves) {
    for (const rel of shotMediaRefs(shot)) {
      const next = relocatedRel(rel, oldNum, newNum);
      if (next === rel) continue;
      if (existsRel(next)) { newLanded.add(next); continue; }
      if (!oldExists.get(rel)) continue; // dangling link — leave the path untouched
      if (!existsRel(rel)) continue; // already moved by an earlier phase
      let newAbs: string;
      try { newAbs = assetPath(p, next); } catch { continue; }
      mkdirs(path.dirname(newAbs));
      let oldAbs: string;
      try { oldAbs = assetPath(p, rel); } catch { continue; }
      try {
        fs.renameSync(oldAbs, newAbs);
        journal.push({ from: oldAbs, to: newAbs });
        newLanded.add(next);
      } catch { /* leave the path untouched — see above */ }
    }
  }

  // Phase 4: patch stored paths exactly where files landed. Paths whose files
  // never existed stay byte-identical (still dangling, still repairable via
  // refreshBoardLinks) rather than pointing at a new non-existent location.
  const patched: string[] = [];
  const landedRel = new Map<string, string>(); // old rel → new rel, for the registry
  const patchShotPaths = (shot: ProductionShot, oldNum: string, newNum: string) => {
    const patchOne = (rel: string): string => {
      const next = relocatedRel(rel, oldNum, newNum);
      if (next === rel) return rel;
      if (newLanded.has(next) || existsRel(next)) { patched.push(next); landedRel.set(rel, next); return next; }
      return rel;
    };
    // The same field list renumber's moves touch — frames, histories, node
    // generations, clips, tween outputs (see `shotMediaRefs`).
    mapShotMediaPaths(shot, patchOne);
  };
  for (const { shot, oldNum, newNum } of moves) patchShotPaths(shot, oldNum, newNum);
  // The media registry follows the fields exactly: only paths that actually
  // landed get re-pointed (a dangling link keeps its old registry path too).
  if (landedRel.size) mediaFiles.remapPaths(p, (rel) => landedRel.get(rel) ?? rel);

  // Phase 5: verify every patched path exists on disk. A missing file here
  // means the move lost data — roll back and fail loudly instead of saving a
  // production whose frames point at nothing.
  const missing = patched.filter((rel) => !existsRel(rel));
  if (missing.length) {
    fail(`Shot reorder failed: ${missing.length} frame(s) went missing in transit (${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""}) — nothing was saved.`);
  }

  // promptOverrides is keyed by displayed number — move entries with the shot
  if (p.promptOverrides && typeof p.promptOverrides === "object") {
    const nextOverrides: Record<string, string> = {};
    const overrides = p.promptOverrides as Record<string, string>;
    // Build old→new lookup for quick mapping
    const oldToNew = new Map<string, string>();
    for (const { oldNum, newNum } of moves) oldToNew.set(oldNum, newNum);
    for (const [oldKey, val] of Object.entries(overrides)) {
      const newKey = oldToNew.get(oldKey) ?? oldKey;
      // If two old keys map to same new key (shouldn't happen with sequential), last wins — acceptable
      if (typeof val === "string" && val.trim()) nextOverrides[newKey] = val;
    }
    p.promptOverrides = nextOverrides;
  }
  return { parkedOrphans };
}

/**
 * Rehome files a generation job wrote under the shot's pre-renumber folder.
 * A long job holds its own copy of the production; when a reorder commits
 * while it runs, `writeBoardFrame`/`writeShotVideo` still write into
 * `boards/<jobNumber>/` — a folder the reorder may have since given to
 * another shot. On the job's rebase, move exactly the files THIS shot
 * references from the stale folder into `boards/<current number>/`
 * (renaming `shot-<old>-` like every other relocation) and rewrite the
 * stored paths + registry. Other files in the stale folder (another shot's
 * frames) are never touched. Returns how many files moved.
 */
export function rehomeJobFilesAfterRenumber(p: Production, shot: ProductionShot, jobNumber: string): number {
  if (!jobNumber || jobNumber === shot.number) return 0;
  const boardsDir = p.assets.boardsDir;
  const fromPrefix = `${boardsDir}/${jobNumber}/`;
  const exists = (rel: string): boolean => {
    try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
  };
  const landed = new Map<string, string>();
  for (const rel of shotMediaRefs(shot)) {
    if (!rel.startsWith(fromPrefix) || !exists(rel)) continue;
    const dest = `${boardsDir}/${shot.number}/` +
      rel.slice(fromPrefix.length).split(`shot-${jobNumber}-`).join(`shot-${shot.number}-`);
    if (dest === rel || exists(dest)) continue;
    try {
      fs.mkdirSync(path.dirname(assetPath(p, dest)), { recursive: true });
      fs.renameSync(assetPath(p, rel), assetPath(p, dest));
      landed.set(rel, dest);
    } catch { /* leave the path as-is; the repair scan can still find it */ }
  }
  if (!landed.size) return 0;
  mapShotMediaPaths(shot, (rel) => landed.get(rel) ?? rel);
  mediaFiles.remapPaths(p, (rel) => landed.get(rel) ?? rel);
  return landed.size;
}

/** Move one shot's per-shot media folder from `fromDirRel` to `toDirRel` and
 *  rewrite every stored path (see `mapShotMediaPaths`). When the number changed
 *  (`fromNumber` → `toNumber`) the inner `shot-<number>-` filenames are renamed
 *  too, mirroring `relocateBoardsForRenumber`. A missing source folder (a
 *  text-only panel that never generated) is not an error: there is nothing to
 *  move and no paths to rewrite. Refuses to clobber an existing target folder.
 *  Returns true when files were moved. */
/** The undo trash: media files a document deletion unregistered,
 *  kept (with original-path sidecars) until the session ends so an undo
 *  that re-registers them can restore the bytes. Lives under boardsDir
 *  next to the `outdated/` archive namespace. */
export function undoTrashDir(p: Production): string {
  return `${p.assets.boardsDir}/undo-trash`;
}

/** Where a permanently removed outdated panel's folder is parked so the
 *  removal stays undoable for the session (see `removeOutdatedShot`). */
export function outdatedRemovedDir(p: Production, shotId: string): string {
  return `${p.assets.boardsDir}/outdated-removed/${shotId}`;
}

export function moveShotMediaDir(
  p: Production,
  shot: ProductionShot,
  fromDirRel: string,
  toDirRel: string,
  fromNumber: string,
  toNumber: string
): boolean {
  const fromAbs = assetPath(p, fromDirRel);
  if (!fs.existsSync(fromAbs)) return false;
  const toAbs = assetPath(p, toDirRel);
  if (fs.existsSync(toAbs)) {
    throw new Error(`Boards folder ${toDirRel} already exists — refusing to overwrite it.`);
  }
  fs.mkdirSync(path.dirname(toAbs), { recursive: true });
  fs.renameSync(fromAbs, toAbs);
  // A number change must also rename the inner `shot-<number>-` files so
  // `adoptBoardFrames`/`writeBoardFrame` (which key on that prefix) still find
  // them. The archive move keeps the number, so this is a no-op there.
  if (fromNumber !== toNumber) {
    const renameIn = (absDir: string) => {
      for (const entry of fs.readdirSync(absDir)) {
        const full = path.join(absDir, entry);
        if (fs.statSync(full).isDirectory()) { renameIn(full); continue; }
        if (entry.includes(`shot-${fromNumber}-`)) {
          fs.renameSync(full, path.join(absDir, entry.split(`shot-${fromNumber}-`).join(`shot-${toNumber}-`)));
        }
      }
    };
    renameIn(toAbs);
  }
  const remap = (rel: string): string => {
    if (!rel.startsWith(`${fromDirRel}/`)) return rel;
    const rest = rel.slice(fromDirRel.length + 1);
    return `${toDirRel}/` + (fromNumber !== toNumber ? rest.split(`shot-${fromNumber}-`).join(`shot-${toNumber}-`) : rest);
  };
  mapShotMediaPaths(shot, remap);
  // The media registry follows the same remap, so registered ids keep
  // resolving after the folder (and inner filenames) moved.
  mediaFiles.remapPaths(p, remap);
  return true;
}

/**
 * Move every shot of the about-to-be-replaced breakdown into the trailing
 * outdated bucket: its board folder becomes `boards/outdated/<id>/` (so a fresh
 * shot re-using the shot number can't overwrite it), the shot is marked
 * `outdated`, and it is appended to `p.outdatedShots` for the Storyboard's
 * outdated section. Batches accumulate across repeated re-ingests.
 */
export function archiveShotsToOutdated(p: Production, shots: ProductionShot[]): number {
  if (!shots.length) return 0;
  const at = new Date().toISOString();
  for (const shot of shots) {
    moveShotMediaDir(
      p,
      shot,
      `${p.assets.boardsDir}/${shot.number}`,
      `${p.assets.boardsDir}/outdated/${shot.id}`,
      shot.number,
      shot.number
    );
    shot.outdated = true;
    shot.outdatedAt = at;
  }
  p.outdatedShots = [...(p.outdatedShots ?? []), ...shots];
  return shots.length;
}

/**
 * Restore one outdated panel into the active storyboard: assign it a fresh
 * number after the current global maximum, move its board folder back from
 * `boards/outdated/<id>/` to `boards/<number>/` (renaming the inner
 * `shot-<number>-` filenames), clear the outdated mark, and append it to the
 * last scene (creating one when no scenes remain). Returns the restored shot.
 */
export function restoreOutdatedShot(p: Production, shotId: string): ProductionShot {
  const list = p.outdatedShots ?? [];
  const idx = list.findIndex((s) => s.id === shotId);
  if (idx === -1) throw new Error("Outdated panel not found.");
  const shot = list[idx];
  const active = p.scenes.flatMap((sc) => sc.shots.map((s) => s.number)).filter(shotter.isValidNumber);
  const number = active.length
    ? shotter.nextNumber(String(Math.max(...active.map((n) => parseInt(n, 10)))).padStart(4, "0"))
    : shotter.FIRST_NUMBER;
  moveShotMediaDir(
    p,
    shot,
    `${p.assets.boardsDir}/outdated/${shot.id}`,
    `${p.assets.boardsDir}/${number}`,
    shot.number,
    number
  );
  shot.number = number;
  delete shot.outdated;
  delete shot.outdatedAt;
  list.splice(idx, 1);
  p.outdatedShots = list;
  if (!p.scenes.length) p.scenes.push({ number: 1, title: "Scene 1", shots: [shot] });
  else p.scenes[p.scenes.length - 1].shots.push(shot);
  return shot;
}

/**
 * Permanently drop one outdated panel: remove it from the bucket and park its
 * media folder under `boards/outdated-removed/<id>/` (strays go to the undo
 * trash). RECOVERABLE BY DESIGN (app-wide undo Item 3): this used to
 * `rmSync` the folder, which destroyed exactly what an undo of the removal
 * needs to restore. The parked folder is purged at session start, when no
 * history entry can reach it any more — deletion is deferred, not faked.
 * (The folder move rewrites the shot's stored paths through the shared
 * remap; the pre-removal document snapshot in history keeps the original
 * paths, and the restore moves the folder back to match them.)
 */
export function removeOutdatedShot(p: Production, shotId: string): void {
  const list = p.outdatedShots ?? [];
  const idx = list.findIndex((s) => s.id === shotId);
  if (idx === -1) throw new Error("Outdated panel not found.");
  const [shot] = list.splice(idx, 1);
  p.outdatedShots = list;
  const dirRel = `${p.assets.boardsDir}/outdated/${shot.id}`;
  try {
    const parkedRel = outdatedRemovedDir(p, shot.id);
    fs.rmSync(assetPath(p, parkedRel), { recursive: true, force: true }); // stale park from an earlier session
    moveShotMediaDir(p, shot, dirRel, parkedRel, shot.number, shot.number);
  } catch { /* folder already gone */ }
  for (const rel of shotMediaRefs(shot)) {
    if (rel.startsWith(`${dirRel}/`) || rel.startsWith(`${outdatedRemovedDir(p, shot.id)}/`)) continue; // parked with the folder
    mediaFiles.trashFile(p, rel, undoTrashDir(p));
  }
}

/**
 * Clean up a deleted shot's board folder so it cannot linger as an orphaned
 * `boards/<NNNN>` that a later renumber would trip over. Follows the
 * codebase's archive convention (`archiveShotsToOutdated`): the folder moves
 * to the number-free `boards/outdated/<shotId>/` namespace — frames stay
 * recoverable on disk, but no numbered folder is left behind. Stray
 * referenced files outside the per-shot folder (legacy flat files) move into
 * the archive folder alongside it. Best-effort and never throws: a failed
 * move leaves an orphan, which reorder now tolerates and the repair scan
 * reports. Returns the archive folder's rel path, or null when the shot had
 * nothing on disk. Callers remove the shot from the document and save.
 */
export function deleteShotBoards(p: Production, shot: ProductionShot): string | null {
  const boardsDir = p.assets.boardsDir;
  const fromRel = `${boardsDir}/${shot.number}`;
  const exists = (rel: string): boolean => {
    try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
  };
  const strays = shotMediaRefs(shot).filter((rel) => !rel.startsWith(`${fromRel}/`) && exists(rel));
  if (!exists(fromRel) && !strays.length) return null;
  let toRel = `${boardsDir}/outdated/${shot.id}`;
  for (let i = 2; exists(toRel); i++) toRel = `${boardsDir}/outdated/${shot.id}-${i}`;
  try {
    if (exists(fromRel)) {
      moveShotMediaDir(p, shot, fromRel, toRel, shot.number, shot.number);
    } else {
      fs.mkdirSync(assetPath(p, toRel), { recursive: true });
    }
  } catch {
    return null; // leave the orphan; reorder tolerates it, repair reports it
  }
  const landed = new Map<string, string>();
  for (const rel of strays) {
    const base = rel.split("/").pop() ?? rel;
    let dest = `${toRel}/${base}`;
    for (let i = 2; exists(dest); i++) dest = `${toRel}/${i}-${base}`;
    try {
      fs.renameSync(assetPath(p, rel), assetPath(p, dest));
      landed.set(rel, dest);
    } catch { /* stray stays where it is */ }
  }
  if (landed.size) {
    mapShotMediaPaths(shot, (rel) => landed.get(rel) ?? rel);
    mediaFiles.remapPaths(p, (rel) => landed.get(rel) ?? rel);
  }
  return toRel;
}

const BOARD_STILL_FILE = /\.(?:jpg|jpeg|png|webp)$/i;
const BOARD_CLIP_FILE = /\.(?:mp4|mov|webm|m4v)$/i;

/** The part of a generated file's name that is the file's own: everything
 *  after `shot-<number>-` (variant, tag, extension), lower case. A renumber
 *  renames the number and keeps this part, and the tag in it is unique to one
 *  generation (`writeBoardFrame`, `shotVideoRelPath`). Null for a name Cascade
 *  did not give. */
function boardFileTail(name: string): string | null {
  const m = /^shot-\d+-(.+)$/i.exec(name);
  return m ? m[1].toLowerCase() : null;
}

/** What Refresh Storyboard Images found. */
export interface BoardRefreshReport {
  /** Stored paths linked to their own file again (moved or renumbered). */
  relinked: number;
  /** Served JPEGs written again from their archived original (same tag). */
  rebuilt: number;
  /** Stored paths whose file is nowhere in the board folders. The path stays. */
  missing: Array<{ shotId: string; number: string; path: string }>;
  /** Takes whose file was gone and was downloaded again from the provider
   *  that made it (filled in by the caller: it needs the generation log). */
  downloaded?: number;
  /** Frame files in the shots' own folders that no shot records. Untouched. */
  unrecorded: number;
  /** True when the production changed and has to be saved. */
  changed: boolean;
}

/** Refresh Storyboard Images: link every stored path whose file is gone to
 *  that same file again, wherever it now is in the board folders.
 *
 *  A take's picture is the file that take's generation wrote. So this never
 *  makes a take, never points a take at another take's picture, and never
 *  changes a selection or the output wire (an empty `shot.artwork` is no
 *  signal either: it is empty by design whenever a node or clip feeds the
 *  output, see `shared/selected-output.ts`). A file is found again by the part
 *  of its name that is its own (`boardFileTail`), and only when no shot
 *  records the file found. A served JPEG that is gone while its archived
 *  original is still there is written again from it. Everything else is
 *  reported: the path is kept and its registry entry says `missing`, which
 *  the storyboard card and the node's take strip show. */
export function refreshBoardLinks(p: Production): BoardRefreshReport {
  const report: BoardRefreshReport = { relinked: 0, rebuilt: 0, missing: [], unrecorded: 0, changed: false };
  const boardsDir = p.assets.boardsDir;
  const isFile = (rel: string): boolean => {
    try {
      const st = fs.statSync(assetPath(p, rel));
      return st.isFile() && st.size > 0;
    } catch { return false; }
  };
  const list = (rel: string): string[] => {
    try { return fs.readdirSync(assetPath(p, rel)); } catch { return []; }
  };
  // Every frame, original and clip in the numbered board folders, by the part
  // of its name that is its own.
  const stills = new Map<string, string[]>();
  const clips = new Map<string, string[]>();
  const originals = new Map<string, string[]>();
  const originalsByTag = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, rel: string): void => {
    const at = map.get(key);
    if (at) at.push(rel); else map.set(key, [rel]);
  };
  for (const folder of list(boardsDir)) {
    if (!/^\d{4}$/.test(folder)) continue;
    const dir = `${boardsDir}/${folder}`;
    for (const f of list(dir)) {
      const tail = BOARD_STILL_FILE.test(f) ? boardFileTail(f) : null;
      if (tail) add(stills, tail, `${dir}/${f}`);
    }
    for (const f of list(`${dir}/originals`)) {
      const tail = boardFileTail(f);
      if (!tail) continue;
      add(originals, tail, `${dir}/originals/${f}`);
      add(originalsByTag, tail.replace(/\.[^.]+$/, ""), `${dir}/originals/${f}`);
    }
    for (const f of list(`${dir}/video`)) {
      const tail = BOARD_CLIP_FILE.test(f) ? boardFileTail(f) : null;
      if (tail) add(clips, tail, `${dir}/video/${f}`);
    }
  }
  // A file some shot already records is that shot's: never linked to twice.
  const recorded = new Set(productionMediaRefs(p));
  const onlyFree = (found: string[] | undefined): string | null => {
    const free = (found ?? []).filter((rel) => !recorded.has(rel) && isFile(rel));
    return free.length === 1 ? free[0] : null;
  };
  const ownFile = (rel: string): { rel: string; rebuilt: boolean } | null => {
    const slash = rel.lastIndexOf("/");
    const parent = rel.slice(0, slash);
    const tail = boardFileTail(rel.slice(slash + 1));
    if (!tail) return null;
    const place = parent.endsWith("/originals") ? originals : parent.endsWith("/video") ? clips : stills;
    const moved = onlyFree(place.get(tail));
    if (moved) return { rel: moved, rebuilt: false };
    // The served JPEG is gone, its original is not: write the JPEG again
    // beside that original, where `originalForJpegRel` looks for the pair.
    if (place !== stills || !/\.jpe?g$/.test(tail)) return null;
    const original = onlyFree(originalsByTag.get(tail.replace(/\.[^.]+$/, "")));
    if (!original) return null;
    const jpegRel = original.replace(/\/originals\/([^/]+)\.[^./]+$/, "/$1.jpg");
    if (jpegRel === original || isFile(jpegRel) || (jpegRel !== rel && recorded.has(jpegRel))) return null;
    return regenerateBoardJpeg(p, original, jpegRel) ? { rel: jpegRel, rebuilt: true } : null;
  };

  const shots = p.scenes.flatMap((sc) => sc.shots);
  const moves = new Map<string, string>();
  for (const shot of shots) {
    let moved = false;
    for (const rel of shotMediaRefs(shot)) {
      if (isFile(rel)) continue;
      let to = moves.get(rel);
      if (!to) {
        const found = ownFile(rel);
        if (found) {
          to = found.rel;
          moves.set(rel, to);
          recorded.add(to);
          if (found.rebuilt) report.rebuilt++; else report.relinked++;
        }
      }
      if (to) moved = true;
      else report.missing.push({ shotId: shot.id, number: shot.number, path: rel });
    }
    if (moved) mapShotMediaPaths(shot, (rel) => moves.get(rel) ?? rel);
  }

  const liveFolders = new Set(shots.map((s) => `${boardsDir}/${s.number}`));
  for (const found of stills.values()) {
    for (const rel of found) {
      if (!recorded.has(rel) && liveFolders.has(rel.slice(0, rel.lastIndexOf("/")))) report.unrecorded++;
    }
  }

  // The registry follows the files, then says again which paths are there.
  const before = JSON.stringify(p.media ?? []);
  if (moves.size) mediaFiles.remapPaths(p, (rel) => moves.get(rel) ?? rel);
  mediaFiles.bootstrap(p, productionMediaRefs(p));
  report.changed = moves.size > 0 || JSON.stringify(p.media ?? []) !== before;
  return report;
}

/** The activity lines for a Refresh report, in the order they are shown. */
export function boardRefreshLines(report: BoardRefreshReport): Array<{ text: string; level: "info" | "done" | "error" }> {
  const lines: Array<{ text: string; level: "info" | "done" | "error" }> = [];
  const files = (n: number): string => (n === 1 ? "1 file" : `${n} files`);
  if (report.relinked) {
    lines.push({ text: `Refresh storyboard images: ${files(report.relinked)} had moved and ${report.relinked === 1 ? "is" : "are"} linked to ${report.relinked === 1 ? "its take" : "their takes"} again.`, level: "done" });
  }
  if (report.rebuilt) {
    lines.push({ text: `Refresh storyboard images: ${report.rebuilt === 1 ? "1 picture was" : `${report.rebuilt} pictures were`} written again from ${report.rebuilt === 1 ? "its original" : "their originals"}.`, level: "done" });
  }
  if (report.downloaded) {
    lines.push({ text: `Refresh storyboard images: ${files(report.downloaded)} that ${report.downloaded === 1 ? "was" : "were"} gone ${report.downloaded === 1 ? "was" : "were"} downloaded again from the provider that made ${report.downloaded === 1 ? "it" : "them"}. Nothing was generated.`, level: "done" });
  }
  if (report.missing.length) {
    const numbers = [...new Set(report.missing.map((m) => m.number))].sort();
    lines.push({
      text: `Refresh storyboard images: ${files(report.missing.length)} could not be found (shot ${numbers.join(", ")}). ${report.missing.length === 1 ? "Its take is" : "Their takes are"} kept and marked "missing file"; no other picture was put in ${report.missing.length === 1 ? "its" : "their"} place.`,
      level: "error",
    });
  }
  if (report.unrecorded) {
    lines.push({ text: `Refresh storyboard images: ${files(report.unrecorded)} in the shot folders ${report.unrecorded === 1 ? "belongs" : "belong"} to no take and ${report.unrecorded === 1 ? "was" : "were"} left as ${report.unrecorded === 1 ? "it is" : "they are"}.`, level: "info" });
  }
  if (!lines.length) lines.push({ text: "Refresh storyboard images: every take's file is in place.", level: "info" });
  return lines;
}

/** Take in the frames found on disk for shots that record no still at all. A
 *  production registered from a folder whose JSON is gone has frames and no
 *  takes: the newest frame in each such shot's board folder becomes its image
 *  node's take and feeds the output. A shot that records any still is left
 *  alone, because its takes say which picture is whose (`refreshBoardLinks`
 *  links those). Returns the number of shots that got a frame. */
export function adoptBoardFrames(p: Production): number {
  let adopted = 0;
  const scanNewest = (shot: ProductionShot): string | undefined => {
    const dirs = [`${p.assets.boardsDir}/${shot.number}`, `${p.assets.boardsDir}/${shot.number}/originals`];
    let newest: { rel: string; mtime: number; name: string } | null = null;
    const rx = new RegExp(`^shot-${shot.number}-[^/]+\\.(?:jpg|jpeg|png|webp)$`, "i");
    for (const dir of dirs) {
      let files: string[];
      try {
        files = fs.readdirSync(assetPath(p, dir));
      } catch { continue; }
      for (const f of files) {
        if (!rx.test(f)) continue;
        try {
          const st = fs.statSync(path.join(assetPath(p, dir), f));
          if (!st.isFile()) continue;
          if (!newest || st.mtimeMs > newest.mtime || (st.mtimeMs === newest.mtime && f < newest.name)) {
            newest = { rel: `${dir}/${f}`, mtime: st.mtimeMs, name: f };
          }
        } catch { /* unreadable entry — skip */ }
      }
    }
    return newest?.rel;
  };
  for (const sc of p.scenes) {
    for (const shot of sc.shots) {
      // Any recorded still, a pipe or a clip: the shot has its own record.
      if (shotHasStillRefs(shot) || shot.graphOutputSource) continue;
      const found = scanNewest(shot);
      if (!found) continue;
      // Same order as the import path (record, then hook). The prompt is
      // empty (taken from disk, not generated) and the model says so, as
      // "import" does for imported frames.
      shot.artwork = found;
      recordGraphImageGen(shot, found, "", "refresh");
      hookImageGenToOutput(shot);
      mediaFiles.register(p, found, "image", "adopted");
      adopted++;
    }
  }
  return adopted;
}


/** The still a shot's canvas actually holds, in trust order: the stored
 *  graph's Frame Output wire, the flat output pipe, the newest on-disk
 *  generation across the image/edit/upscale histories, then the classic
 *  artwork. This is the ground truth the storyboard lost when numbers and
 *  folders drifted apart — the node tiles render these histories directly,
 *  which is why the canvas stayed intact. Null when nothing the shot
 *  references exists on disk. */
function canvasFrameTruth(
  p: Production,
  shot: ProductionShot
): { rel: string; kind: "imagegen" | "editgen" | "upscale"; nodeId?: string } | null {
  const exists = (rel: string | undefined): rel is string => {
    if (!rel) return false;
    try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
  };
  const candidates: Array<string | undefined> = [];
  // 1. The stored graph wire into the output node.
  const outEdge = (shot.graph?.edges ?? []).find((e) => e.to?.node === "output");
  const srcNode = outEdge?.from?.node;
  if (srcNode === "imagegen") candidates.push(shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path);
  else if (srcNode?.startsWith("editgen:")) candidates.push(editNodeSelection(shot, srcNode.slice("editgen:".length))?.path);
  else if (srcNode === "upscale") candidates.push(upscaleSelection(shot)?.path);
  // 2. The flat pipe's selection.
  const piped = resolveSelectedOutput(shot);
  candidates.push(piped.media === "still" ? piped.path : piped.stillPath);
  // 3. Every still generation, newest first.
  const gens = [
    ...(shot.graphImageGens ?? []),
    ...(shot.graphEditNodes ?? []).flatMap((n) => n.gens ?? []),
    ...(shot.graphUpscale?.gens ?? []),
  ].sort((x, y) => (Date.parse(y.at) || 0) - (Date.parse(x.at) || 0));
  for (const g of gens) candidates.push(g.path);
  // 4. Classic artwork + history.
  candidates.push(shot.artwork, ...(shot.artworkHistory ?? []));
  for (const rel of candidates) {
    if (!exists(rel)) continue;
    const gen = findGeneration(shot, rel);
    if (gen?.kind === "edit") return { rel, kind: "editgen", nodeId: gen.nodeId };
    if (gen?.kind === "upscale") return { rel, kind: "upscale" };
    return { rel, kind: "imagegen" };
  }
  return null;
}

/** True when the shot records any still frame (so "nothing on disk" means a
 *  lost frame, not a blank panel). */
function shotHasStillRefs(shot: ProductionShot): boolean {
  return !!(
    shot.artwork || shot.artworkHistory?.length ||
    shot.graphImageGens?.length || shot.graphUpscale?.gens?.length ||
    (shot.graphEditNodes ?? []).some((n) => n.gens?.length) ||
    shot.graphOutputSource === "imagegen" || shot.graphOutputSource === "editgen" || shot.graphOutputSource === "upscale"
  );
}

/**
 * Scan for shots whose number and board folder drifted apart (read-only —
 * the caller shows the report and applies on confirmation). For each shot,
 * the canvas truth (`canvasFrameTruth`) names the frame that really belongs
 * to it; when that frame lives under a differently-numbered `boards/<NNNN>`
 * folder, a relink is proposed (rename the folder to the shot's current
 * number — folder number equals shot number is the user-facing contract).
 * Shots whose folder is right but whose output pipe was lost get a pipe
 * restore (the automated form of the canvas disconnect/reconnect fix).
 * Orphaned numbered folders and truly missing frames are only reported.
 */
export function scanBoardRelinks(p: Production): BoardRepairReport {
  const boardsDir = p.assets.boardsDir;
  const esc = boardsDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const folderRx = new RegExp(`^${esc}/(\\d{4})/`);
  const exists = (rel: string): boolean => {
    try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
  };
  const shots = p.scenes.flatMap((sc) => sc.shots);
  const liveNumbers = new Set(shots.map((s) => s.number));
  const relinks: BoardRelinkProposal[] = [];
  const pipeRestores: BoardPipeRestore[] = [];
  const missing: BoardRepairReport["missing"] = [];
  const conflicts: BoardRepairReport["conflicts"] = [];
  const claimedFound = new Map<string, string>();
  for (const shot of shots) {
    const truth = canvasFrameTruth(p, shot);
    if (!truth) {
      if (shotHasStillRefs(shot)) missing.push({ shotId: shot.id, number: shot.number });
      continue;
    }
    const m = folderRx.exec(truth.rel);
    const foundNum = m?.[1];
    if (foundNum && foundNum !== shot.number) {
      const foundFolder = `${boardsDir}/${foundNum}`;
      const expectedFolder = `${boardsDir}/${shot.number}`;
      const claimer = claimedFound.get(foundFolder);
      const otherRefs = shots.some(
        (s) => s.id !== shot.id && s.number === foundNum &&
          shotMediaRefs(s).some((r) => r.startsWith(`${foundFolder}/`))
      );
      if (claimer && claimer !== shot.id) {
        conflicts.push({ shotId: shot.id, number: shot.number, reason: `${foundFolder} is also claimed by another shot's frames.` });
      } else if (otherRefs) {
        conflicts.push({ shotId: shot.id, number: shot.number, reason: `${foundFolder} still holds frames referenced by shot ${foundNum}.` });
      } else if (exists(expectedFolder)) {
        conflicts.push({ shotId: shot.id, number: shot.number, reason: `${expectedFolder} already exists — move or remove it before relinking.` });
      } else {
        claimedFound.set(foundFolder, shot.id);
        relinks.push({ shotId: shot.id, number: shot.number, foundFolder, expectedFolder, framePath: truth.rel });
      }
      continue;
    }
    if (resolveSelectedOutput(shot).path !== truth.rel && resolveShotDisplay(shot).path !== truth.rel) {
      pipeRestores.push({ shotId: shot.id, number: shot.number, kind: truth.kind, nodeId: truth.nodeId, framePath: truth.rel });
    }
  }
  const orphans: string[] = [];
  try {
    for (const entry of fs.readdirSync(assetPath(p, boardsDir))) {
      if (!/^\d{4}$/.test(entry) || liveNumbers.has(entry)) continue;
      const rel = `${boardsDir}/${entry}`;
      if (claimedFound.has(rel)) continue;
      try {
        if (fs.statSync(assetPath(p, rel)).isDirectory()) orphans.push(rel);
      } catch { /* unreadable entry — skip */ }
    }
  } catch { /* no boards dir yet */ }
  return { relinks, pipeRestores, missing, orphans, conflicts };
}

/**
 * Apply a repair report (re-scanned when not supplied): rename each drifted
 * folder to its shot's current number (inner `shot-<number>-` files renamed,
 * every stored path + registry entry rewritten via `moveShotMediaDir`),
 * then re-register the frame the canvas held — select its owning node's
 * take through the one write-through and record it as the shot's artwork,
 * exactly what a manual canvas disconnect/reconnect does, in bulk. Pipe
 * restores do the same without a folder move. Nothing is ever deleted;
 * per-shot failures are collected, not thrown, so one bad folder cannot
 * block the rest of the repair. Callers save the production.
 */
export function applyBoardRelinks(
  p: Production,
  report: BoardRepairReport = scanBoardRelinks(p)
): { applied: number; pipeRestored: number; failures: Array<{ shotId: string; reason: string }> } {
  const failures: Array<{ shotId: string; reason: string }> = [];
  const byId = new Map(p.scenes.flatMap((sc) => sc.shots).map((s) => [s.id, s]));
  const exists = (rel: string): boolean => {
    try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
  };
  const reregister = (shot: ProductionShot): boolean => {
    const truth = canvasFrameTruth(p, shot);
    if (!truth) return false;
    try {
      selectBoardFrame(shot, truth.rel);
    } catch {
      // Not a stored generation (disk-only frame): adopt it the way
      // adoptBoardFrames does, as the image node's newest output.
      recordGraphImageGen(shot, truth.rel, "", "repair");
      hookImageGenToOutput(shot);
    }
    recordBoardArtwork(shot, truth.rel);
    return resolveShotDisplay(shot).path === truth.rel;
  };
  let applied = 0;
  for (const relink of report.relinks) {
    const shot = byId.get(relink.shotId);
    if (!shot) { failures.push({ shotId: relink.shotId, reason: "Shot no longer exists." }); continue; }
    if (!exists(relink.foundFolder)) { failures.push({ shotId: relink.shotId, reason: `${relink.foundFolder} is no longer on disk.` }); continue; }
    if (exists(relink.expectedFolder)) { failures.push({ shotId: relink.shotId, reason: `${relink.expectedFolder} already exists.` }); continue; }
    const foundNum = relink.foundFolder.split("/").pop() ?? "";
    try {
      moveShotMediaDir(p, shot, relink.foundFolder, relink.expectedFolder, foundNum, shot.number);
    } catch (e) {
      failures.push({ shotId: relink.shotId, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (!reregister(shot)) {
      failures.push({ shotId: relink.shotId, reason: "Folder moved, but no frame could be re-registered to the shot." });
      continue;
    }
    applied++;
  }
  let pipeRestored = 0;
  for (const restore of report.pipeRestores) {
    const shot = byId.get(restore.shotId);
    if (!shot) { failures.push({ shotId: restore.shotId, reason: "Shot no longer exists." }); continue; }
    if (reregister(shot)) pipeRestored++;
    else failures.push({ shotId: restore.shotId, reason: "No frame could be re-registered to the shot." });
  }
  return { applied, pipeRestored, failures };
}

/** Adopt generated clips that reached disk but were never recorded on their
 *  shot. A provider writes
 *  the finished clip into `boards/<number>/video/` (see `writeShotVideo`)
 *  BEFORE the generating job records it, so a crash or a dropped commit in
 *  between leaves an orphan file with no node-history entry and no pending
 *  receipt to Fetch. This rescans each shot's `video/` folder and records
 *  every unregistered clip: plain takes on the (first) video node, `-edit-`
 *  takes on `ev0`, a `-tween-` stitch as `graphTweenOutput` when none is
 *  set. When the shot currently shows a clip whose file exists, recovered
 *  takes join history without moving the selection; otherwise the newest
 *  recovered take is applied as the output feed, exactly as the lost
 *  generation would have. Empty (partial-write) files are skipped.
 *  Idempotent; returns the number of clips adopted. */
export function refreshShotVideos(p: Production, onlyShotId?: string): number {
  let adopted = 0;
  const registeredPaths = (shot: ProductionShot): Set<string> => {
    const paths = new Set<string>();
    if (shot.videoPath) paths.add(shot.videoPath);
    if (shot.graphTweenOutput) paths.add(shot.graphTweenOutput);
    // A take's kept versions (the draft under a final) are recorded too: they
    // are not lost clips, and adopting one would make it a take a second time.
    const add = (g: GraphGenItem): void => { for (const v of takeWithVersions(g)) paths.add(v.path); };
    for (const g of shot.graphVideoGens ?? []) add(g);
    for (const n of shot.graphVideoNodes ?? []) for (const g of n.gens ?? []) add(g);
    for (const b of shot.graphTweenBlocks ?? []) for (const g of b.gens ?? []) add(g);
    return paths;
  };

  for (const sc of p.scenes) {
    for (const shot of sc.shots) {
      if (onlyShotId && shot.id !== onlyShotId) continue;
      const dirRel = shotVideoDir(p, shot);
      let files: string[];
      try {
        files = fs.readdirSync(assetPath(p, dirRel));
      } catch { continue; }
      const rx = new RegExp(`^shot-${shot.number}(?:-(edit|tween))?-[^/]+\\.(?:mp4|mov|webm|m4v)$`, "i");
      const known = registeredPaths(shot);
      const orphans: Array<{ rel: string; variant: "edit" | "tween" | undefined; mtime: number; name: string }> = [];
      for (const f of files) {
        const m = rx.exec(f);
        if (!m) continue;
        const rel = `${dirRel}/${f}`;
        if (known.has(rel)) continue;
        try {
          const st = fs.statSync(assetPath(p, rel));
          if (!st.isFile() || st.size <= 0) continue; // a partial write is not a clip
          orphans.push({ rel, variant: m[1]?.toLowerCase() as "edit" | "tween" | undefined, mtime: st.mtimeMs, name: f });
        } catch { /* unreadable entry — skip */ }
      }
      if (!orphans.length) continue;
      // Oldest first: recording unshifts, so the newest orphan ends selected.
      orphans.sort((a, b) => a.mtime - b.mtime || (a.name < b.name ? -1 : 1));

      // A clip already on screen (with its file present) keeps its
      // selection — recovery must not silently swap the shown take.
      const display = resolveShotDisplay(shot);
      const showingClip = display.media === "clip" && !!display.path && fs.existsSync(assetPath(p, display.path));

      const plainNodeId = getVideoNode(shot)?.id ?? "vid0";
      const hadTweenOutput = !!shot.graphTweenOutput;
      let newestApplied: { nodeId: string } | null = null;
      for (const orphan of orphans) {
        if (orphan.variant === "tween") {
          // An orphaned stitch stands in for a lost stitch commit only when
          // no stitch output is recorded; the newest one wins, counted once.
          if (hadTweenOutput) continue;
          if (!shot.graphTweenOutput) adopted++;
          shot.graphTweenOutput = orphan.rel;
          mediaFiles.register(p, orphan.rel, "video", "generated");
          continue;
        }
        const nodeId = orphan.variant === "edit" ? "ev0" : plainNodeId;
        mediaFiles.register(p, orphan.rel, "video", "generated");
        if (showingClip) {
          // Record without moving the node's selection off the shown take.
          const node = getVideoNode(shot, nodeId);
          const selectedPath = node?.gens?.[node.genIndex ?? 0]?.path;
          recordGraphVideoGen(shot, nodeId, orphan.rel, "", "refresh");
          const after = getVideoNode(shot, nodeId);
          if (after && selectedPath) {
            const at = (after.gens ?? []).findIndex((g) => g.path === selectedPath);
            if (at >= 0) after.genIndex = at;
          }
        } else {
          recordGraphVideoGen(shot, nodeId, orphan.rel, "", "refresh");
          newestApplied = { nodeId };
        }
        adopted++;
      }
      // The lost generation would have fed the output — apply the newest
      // recovered take so the storyboard and node tree show it.
      if (!showingClip && newestApplied) hookVideoGenToOutput(shot, newestApplied.nodeId);
    }
  }
  return adopted;
}

/** How many generations each node-graph generation node keeps. */
export const GRAPH_HISTORY_CAP = 20;

/** Store a generated frame on the shot's image generation node (newest
 *  first) so the node history mirrors every generation. */
export function recordGraphImageGen(shot: ProductionShot, rel: string, prompt: string, model: string): void {
  const item: GraphGenItem = { path: rel, prompt, model, at: new Date().toISOString() };
  shot.graphImageGens = [item, ...(shot.graphImageGens ?? [])].slice(0, GRAPH_HISTORY_CAP);
  shot.graphImageGenIndex = 0;
}

/** Store an upscaled frame on the shot's upscale node (newest first). */
export function recordGraphUpscaleGen(shot: ProductionShot, rel: string, model: string): void {
  const node = shot.graphUpscale ??= {};
  const item: GraphGenItem = { path: rel, prompt: "", model, at: new Date().toISOString() };
  node.gens = [item, ...(node.gens ?? [])].slice(0, GRAPH_HISTORY_CAP);
  node.genIndex = 0;
}

/** Store an AI-edited frame on the named edit node (newest first), creating
 *  the node when it vanished mid-flight (mirroring `recordGraphVideoGen`):
 *  a finished take must never be silently dropped just because its node was
 *  deleted while the job ran — the file is already on disk. */
export function recordGraphEditGen(shot: ProductionShot, nodeId: string, rel: string, prompt: string, model: string): void {
  let node = getEditNode(shot, nodeId);
  if (!node) {
    node = { id: nodeId || "edit0", prompt };
    (shot.graphEditNodes ??= []).push(node);
  }
  const item: GraphGenItem = { path: rel, prompt, model, at: new Date().toISOString() };
  node.gens = [item, ...(node.gens ?? [])].slice(0, GRAPH_HISTORY_CAP);
  node.genIndex = 0;
}

/** The edit-image prompt shared by every image-edit entry (classic dialog,
 *  node-graph edit node, suite, reference edit): no header is added — the
 *  user's text stands alone, with every `@[source]` replaced inline by
 *  "reference image 1" (callers upload the source first, token 0, so
 *  `@[name]` tags
 *  resolve from token 1). One builder so the entries can't drift. The
 *  framing text is the `editImage` prompt template (user-editable). */
export function buildEditGenPrompt(editText: string, template: string = EDIT_IMAGE_TEMPLATE): string {
  return renderPromptTemplate(template, { source: refToken(0), instructions: replaceSourceTag(editText).slice(0, 1200) });
}

/** Auto-wire an edit node's source pipe from the shot's current frame. The
 *  classic edit dialog has no manual wiring UI, so the node it is about to
 *  generate for calls this: when the output is already an edit node, chain
 *  from it; when the current frame is an image-node generation, point the
 *  image-node selection at it and wire image→node; when the output is a
 *  reference, wire that reference in. Otherwise the node falls back to the
 *  current frame bytes (legacy stills). The node-graph path wires manually. */
export function wireEditNodeToCurrentFrame(shot: ProductionShot, node?: GraphEditNode): void {
  const target = node ?? newEditNode(shot, "");
  target.source = chainSourceForEdit(shot);
}

/** Classic edits append to the chain: a new edit node whose source is whatever
 *  currently feeds the output (the previous edit node, the image node, or a
 *  reference), then become the output feed. Pass a pre-created `node` (from
 *  `newEditNode`, so the caller could resolve its source before generating);
 *  otherwise one is created here. Returns the node's id. */
/** The classic edit dialog's picks, as the edit node's own. */
function applyEditPicks(target: GraphEditNode, prompt: string, model: string, params?: GenParams, resolution?: string): void {
  target.prompt = prompt;
  // The model chosen in the classic dialog becomes this node's own pick —
  // per-node model persistence (see GraphEditNode.model).
  target.model = model;
  // Same for the dialog's advanced/variant options, so the node view shows
  // what the classic edit ran with (and re-running it from the graph agrees).
  if (params && Object.keys(params).length) target.params = { ...params };
  // Same for the dialog's resolution tier.
  if (typeof resolution === "string" && resolution.trim()) target.resolution = resolution.trim();
}

/** The node a classic edit makes, chained like `recordBoardEdit`'s, with the
 *  dialog's picks on it from the start: it is stored with the job's receipt
 *  at submit, and the job's commit keeps a stored node's own fields (taking
 *  only its takes), so picks set only on completion would be lost. */
export function newClassicEditNode(shot: ProductionShot, prompt: string, model: string, params?: GenParams, resolution?: string): GraphEditNode {
  const node = newEditNode(shot, prompt, chainSourceForEdit(shot));
  applyEditPicks(node, prompt, model, params, resolution);
  return node;
}

export function recordBoardEdit(shot: ProductionShot, rel: string, prompt: string, model: string, node?: GraphEditNode, params?: GenParams, resolution?: string): string {
  const target = node ?? newEditNode(shot, prompt, chainSourceForEdit(shot));
  applyEditPicks(target, prompt, model, params, resolution);
  recordGraphEditGen(shot, target.id, rel, prompt, model);
  shot.graphEditPrompt = prompt;
  // The fresh edit becomes the output feed through the one write-through:
  // pipe fields + artwork/videoPath mirrors derive there.
  setShotSelectedOutput(shot, { kind: "editgen", nodeId: target.id });
  // Durable frame registration (see completeEditGeneration): the edit is
  // the shot's frame in its own right, not only this node's history entry.
  recordBoardArtwork(shot, rel);
  return target.id;
}

// ---- in-betweener ----------------------------------------------------------

/** Keyframe sockets on the tween node: at least 2, at most 5. */
export const TWEEN_MIN_REFS = 2;
export const TWEEN_MAX_REFS = 5;
/** Timeline grid: keyframes snap to whole seconds, gaps are 1–15s, and the
 *  whole timeline caps at 15s. */
export const TWEEN_GRID_SEC = 1;
export const TWEEN_MIN_GAP_SEC = 1;
export const TWEEN_MAX_GAP_SEC = 15;
export const TWEEN_MAX_TOTAL_SEC = 15;

/** Snap a second value onto the tween timeline grid (whole seconds, ≥ 0). */
export function tweenSnapSec(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.round(v / TWEEN_GRID_SEC) * TWEEN_GRID_SEC);
}

/** Clamp a block gap to the allowed 1–15s range, snapped to the grid. */
export function tweenClampGap(v: number): number {
  return Math.max(TWEEN_MIN_GAP_SEC, Math.min(TWEEN_MAX_GAP_SEC, tweenSnapSec(v)));
}

/** Derive action blocks from the ordered keyframe ref ids: one block per
 *  adjacent pair. Existing prompts and per-block generation history survive
 *  re-derivation — blocks are matched by their `startRefId→endRefId` pair, so
 *  reordering keyframes keeps the right prompt on the right pair. Gaps are
 *  clamped to 1–15s and the timeline is capped at 15s total (later blocks are
 *  shortened to fit; blocks that no longer fit are dropped).
 *
 *  Timing model: the first keyframe sits at t=0; each block's duration is its
 *  outgoing gap. `gapSec` optionally supplies per-pair durations (index-aligned
 *  with the pairs); absent entries default to the previous duration or 2s. */
export function deriveTweenBlocks(
  refIds: string[],
  prev: TweenBlock[] = [],
  gapSec: number[] = []
): TweenBlock[] {
  const ids = (Array.isArray(refIds) ? refIds : []).filter((r) => typeof r === "string" && r);
  if (ids.length < TWEEN_MIN_REFS) return [];
  const byPair = new Map(prev.map((b) => [`${b.startRefId}→${b.endRefId}`, b]));
  const blocks: TweenBlock[] = [];
  let t = 0;
  for (let i = 0; i + 1 < ids.length; i++) {
    if (t >= TWEEN_MAX_TOTAL_SEC) break;
    const prevBlock = byPair.get(`${ids[i]}→${ids[i + 1]}`);
    const prevDur = prevBlock && Number.isFinite(prevBlock.durationSec) ? prevBlock.durationSec : undefined;
    const want = i < gapSec.length && Number.isFinite(gapSec[i]) ? gapSec[i] : prevDur ?? 2;
    const dur = Math.min(tweenClampGap(want), TWEEN_MAX_TOTAL_SEC - t);
    if (dur < TWEEN_MIN_GAP_SEC) break;
    blocks.push({
      id: `tw${i}`,
      startRefId: ids[i],
      endRefId: ids[i + 1],
      prompt: prevBlock?.prompt ?? "",
      startSec: t,
      durationSec: dur,
      gens: prevBlock?.gens,
      genIndex: prevBlock?.genIndex,
    });
    t += dur;
  }
  return blocks;
}

/** Store a generated clip on an action block's history (newest first). */
export function recordTweenBlockGen(block: TweenBlock, rel: string, prompt: string, model: string): void {
  const item: GraphGenItem = { path: rel, prompt, model, at: new Date().toISOString() };
  block.gens = [item, ...(block.gens ?? [])].slice(0, GRAPH_HISTORY_CAP);
  block.genIndex = 0;
}

/** The selected clip per block, in timeline order — the stitch input. Blocks
 *  whose selection is missing (no gens yet, or `genIndex` pointing at nothing)
 *  are skipped so the caller can report exactly which blocks are unready. */
export function tweenSelectedClips(blocks: TweenBlock[] = []): { blockId: string; path: string; durationSec: number }[] {
  return (Array.isArray(blocks) ? blocks : []).flatMap((b) => {
    const sel = b.gens?.[b.genIndex ?? 0];
    return sel?.path ? [{ blockId: b.id, path: sel.path, durationSec: b.durationSec }] : [];
  });
}

/** Undo a stitch: drop the continuous clip (`graphTweenOutput` + the re-encode
 *  flag) and, when the tween was piped to the output, unbind the feed so the
 *  shot falls back to its individual block clips. Returns whether anything
 *  changed and the removed output path (the caller deletes the file). The
 *  per-block clips and timeline edits are untouched — the user can retime,
 *  re-generate, and stitch again. */
export function unstitchTween(shot: ProductionShot): { changed: boolean; outputRel?: string } {
  const outputRel = shot.graphTweenOutput;
  const piped = shot.graphOutputSource === "tween";
  if (!outputRel && !piped) return { changed: false };
  if (piped) setShotSelectedOutput(shot, { kind: "unpipe" });
  delete shot.graphTweenOutput;
  delete shot.graphTweenReencoded;
  return { changed: true, outputRel };
}

/** Reconcile a shot's tween state against the production's live references:
 *  drop keyframe ids with no image (deleted refs), dedupe (a repeated id
 *  would derive duplicate pairs sharing one history), cap at TWEEN_MAX_REFS,
 *  then re-derive the blocks (prompts, timing, and history survive via the
 *  pair-key match). Generation-node keyframes
 *  (`TWEEN_KEY_IMGGEN`/`TWEEN_KEY_EDITGEN`) are kept unconditionally — they
 *  refer to nodes that can produce output at any time, so a pre-generation
 *  wiring must not be silently dropped; the generate handler reports a clear
 *  error if one resolves to nothing. Returns true when anything changed. This
 *  is the write-side guard so a stale renderer save or a deleted reference
 *  can never leave phantom blocks behind — generate/stitch call it on every
 *  run. */
export function syncTweenBlocks(p: Production, shot: ProductionShot): boolean {
  if (!shot.graphTweenRefIds?.length && !shot.graphTweenBlocks?.length && !shot.graphTweenOutput) return false;
  const before = JSON.stringify([shot.graphTweenRefIds, shot.graphTweenBlocks]);
  const live = new Set<string>();
  for (const c of p.characters ?? []) if (c.id && refArtworkDataUrl(p, c)) live.add(c.id);
  for (const pr of p.products ?? []) if (pr.id && refArtworkDataUrl(p, pr)) live.add(pr.id);
  for (const r of p.references ?? []) if (r.id && refArtworkDataUrl(p, r)) live.add(r.id);
  // Set dedupes preserving first-occurrence order (wiring order is unique by
  // construction — this only repairs already-corrupt states).
  const ids = [...new Set(
    (Array.isArray(shot.graphTweenRefIds) ? shot.graphTweenRefIds : [])
      .filter((id) => typeof id === "string" && (isTweenGenKeyframe(id) || live.has(id)))
  )].slice(0, TWEEN_MAX_REFS);
  shot.graphTweenRefIds = ids;
  shot.graphTweenBlocks = deriveTweenBlocks(ids, Array.isArray(shot.graphTweenBlocks) ? shot.graphTweenBlocks : []);
  return JSON.stringify([shot.graphTweenRefIds, shot.graphTweenBlocks]) !== before;
}

/** Build the lines of an ffmpeg concat-demuxer list file for the given clip
 *  absolute paths (one `file '<abs>'` line each). The caller writes them to a
 *  temp file and runs `ffmpeg -f concat -safe 0 -i list …`. */
export function buildTweenConcatList(absPaths: string[]): string {
  return absPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

/** Auto-hook a classic image generation into the node graph: when nothing is
 *  piped into the output yet, bind the image node as the feed and apply its
 *  newest frame so the storyboard AND the node view both show the result.
 *  When the image node is already piped, the new frame still auto-applies;
 *  a deliberate videogen/tween/ref pipe is never displaced. */
export function hookImageGenToOutput(shot: ProductionShot): void {
  // Additive only: never displace a deliberate videogen/tween/editgen/ref
  // pipe. The newest frame shows through the pipe (or the live feed's still
  // beside a clip) — the display resolves it, so no mirror backfill is needed.
  if (shot.graphOutputSource === "videogen" || shot.graphOutputSource === "tween" || shot.graphOutputSource === "editgen" || shot.graphOutputSource === "ref") {
    return;
  }
  setShotSelectedOutput(shot, { kind: "imagegen" });
}

/** Bind a classic video generation as the output feed. Generating a video is
 *  an explicit user action — the clip must stay the shot's output (the
 *  storyboard mirrors it and the animatic plays it), so it always takes over
 *  the pipe; the displaced still lives on in its node's history. */
export function hookVideoGenToOutput(shot: ProductionShot, nodeId?: string): void {
  setShotSelectedOutput(shot, { kind: "videogen", nodeId });
}
/** Where a generation was initiated. Classic storyboard actions
 *  auto-connect their result to Frame Output (through the normal
 *  selection write-through); node-view generations stay local to
 *  their node until the user wires them explicitly. Generation type
 *  never changes the rule. */
export type GenerationSurface = "classic" | "node";

/** Record a finished image generation on its node; classic surface
 *  also hooks it to the output. Node surface leaves the pipe untouched. */
export function completeImageGeneration(shot: ProductionShot, rel: string, prompt: string, model: string, surface: GenerationSurface): void {
  recordGraphImageGen(shot, rel, prompt, model);
  if (surface === "classic") hookImageGenToOutput(shot);
}

/** Record a finished video generation on its node; classic surface
 *  also binds it as the output feed. */
export function completeVideoGeneration(shot: ProductionShot, nodeId: string, rel: string, prompt: string, model: string, surface: GenerationSurface): void {
  recordGraphVideoGen(shot, nodeId, rel, prompt, model);
  if (surface === "classic") hookVideoGenToOutput(shot, nodeId);
}

/** Record a finished edit generation on its node; classic surface
 *  also makes it the output feed. Whenever the edit node feeds the output
 *  (classic, or a node-surface take on the already-wired node), the frame
 *  is ALSO recorded as the shot's artwork — the durable, node-independent
 *  frame registration an image generation gets from its flat main-owned
 *  history. An edit take held only in its node's history would vanish as
 *  the shot's frame the moment that history is lost; the artwork record
 *  (relocated on renumber like every other board path) survives it. */
export function completeEditGeneration(shot: ProductionShot, nodeId: string, rel: string, prompt: string, model: string, surface: GenerationSurface): void {
  recordGraphEditGen(shot, nodeId, rel, prompt, model);
  if (surface === "classic") setShotSelectedOutput(shot, { kind: "editgen", nodeId });
  if (shot.graphOutputSource === "editgen" && (shot.graphOutputEditNodeId ?? "edit0") === nodeId) {
    recordBoardArtwork(shot, rel);
  }
}

/** Record a finished upscale on its node; classic surface also
 *  makes it the output feed. Same durable artwork registration as the
 *  edit path whenever the upscale node feeds the output. */
export function completeUpscaleGeneration(shot: ProductionShot, rel: string, model: string, surface: GenerationSurface): void {
  recordGraphUpscaleGen(shot, rel, model);
  if (surface === "classic") setShotSelectedOutput(shot, { kind: "upscale" });
  if (shot.graphOutputSource === "upscale") recordBoardArtwork(shot, rel);
}

/**
 * Record a reclaimed pending frame (its wait outlived the generating call)
 * on the node that SUBMITTED it, tagged on `PendingImageGen.target` — an
 * edit node's frame must not surface on the image node. Camera-grid sheets
 * are excluded (the recheck handler writes the sheet itself). Legacy
 * records without a target keep their `surface` routing; a target whose
 * edit node was deleted meanwhile falls back to the image node, staying
 * node-local either way. A classic edit (the storyboard's Edit frame) lands
 * on the edit node it made and becomes the output, as it would have done on
 * completion.
 */
export function completePendingImageGeneration(shot: ProductionShot, rel: string, pending: PendingImageGen): void {
  const target = pending.target;
  if (target?.kind === "editgen") {
    if (getEditNode(shot, target.nodeId)) {
      completeEditGeneration(shot, target.nodeId, rel, pending.prompt, pending.model, pending.surface === "classic" ? "classic" : "node");
      return;
    }
    completeImageGeneration(shot, rel, pending.prompt, pending.model, "node");
    return;
  }
  if (target?.kind === "upscale") {
    completeUpscaleGeneration(shot, rel, pending.model, "node");
    return;
  }
  completeImageGeneration(shot, rel, pending.prompt, pending.model, pending.surface === "node" || target ? "node" : "classic");
}

/** Who asked for an image job: the node (`target`) and the surface it was
 *  started from. Carried on the job's receipt, in the generation log. */
export type PendingImageTag = Required<Pick<PendingImageGen, "surface" | "target">>;

/** Every take list a shot holds (a sequence's graph is shot-shaped too). */
function shotTakeLists(shot: ProductionShot): GraphGenItem[][] {
  return [
    shot.graphImageGens ?? [],
    shot.graphEditGens ?? [],
    ...(shot.graphEditNodes ?? []).map((n) => n.gens ?? []),
    shot.graphUpscale?.gens ?? [],
    shot.graphVideoGens ?? [],
    ...(shot.graphVideoNodes ?? []).map((n) => n.gens ?? []),
    ...(shot.graphTweenBlocks ?? []).map((b) => b.gens ?? []),
  ];
}

/** The take of `shot` that holds `rel`, wherever on the shot it is recorded. */
export function takeAtPath(shot: ProductionShot, rel: string): GraphGenItem | undefined {
  for (const list of shotTakeLists(shot)) {
    // Versions too: the draft kept under a final is a file that can be lost
    // and downloaded again like any other.
    const hit = list.flatMap(takeWithVersions).find((g) => g.path === rel);
    if (hit) return hit;
  }
  return undefined;
}

/** Put back the file of a take after its result was downloaded again from the
 *  provider that made it (`GenerationService.restoreTake`). The bytes are
 *  written as a new file of the shot, and every place that named the lost
 *  file names the new one: the take, the storyboard's frame, the registry.
 *  It is the same job's result under a new file name, so no take is added and
 *  no selection changes. Returns the new path. */
export function restoreTakeFile(p: Production, shot: ProductionShot, lostRel: string, media: "image" | "video", bytes: Buffer, ext: string): string {
  const rel = media === "image" ? writeBoardFrame(p, shot, bytes, ext).jpegRel : writeShotVideo(p, shot, bytes, ext);
  const remap = (r: string): string => (r === lostRel ? rel : r);
  mapShotMediaPaths(shot, remap);
  mediaFiles.remapPaths(p, remap);
  // The lost file's entry now names the new file: say again that it is there.
  mediaFiles.bootstrap(p, productionMediaRefs(p));
  return rel;
}

/** Write the provider's job id on the take that holds `rel`, wherever on the
 *  shot it was recorded. Called right after a take is recorded, by the direct
 *  path and by a fetch alike, so every take says which job made it. A no-op
 *  without a job id (a result that came back with none). */
export function setTakeJob(shot: ProductionShot, rel: string, jobId: string | undefined): void {
  if (!jobId || !rel) return;
  for (const list of shotTakeLists(shot)) {
    for (const g of list) if (g.path === rel) g.jobId = jobId;
  }
}

/** The take a provider job made, anywhere in the production (shots and
 *  sequences). It is the proof that a job's result is in Cascade: a fetch
 *  that finds one lands nothing twice. */
export function findTakeByJob(p: Production, jobId: string | undefined): GraphGenItem | undefined {
  if (!jobId) return undefined;
  const holders: ProductionShot[] = [
    ...p.scenes.flatMap((sc) => sc.shots),
    ...(p.shotSequences ?? []).flatMap((s) => (s.graph ? [s.graph] : [])),
  ];
  for (const shot of holders) {
    for (const list of shotTakeLists(shot)) {
      // Versions too: a final kept under a draft that was put back is here.
      const hit = list.flatMap(takeWithVersions).find((g) => g.jobId === jobId);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Run `record` (which puts a new take first and selects it) on a node whose
 *  selection must stay: afterwards the node's index points at the take it
 *  pointed at before. With nothing selected before, the new take stays
 *  selected, as there is nothing else to show. */
export function keepingSelection(node: { gens?: GraphGenItem[]; genIndex?: number }, record: () => void): void {
  const selected = node.gens?.[node.genIndex ?? 0]?.path;
  record();
  if (!selected) return;
  const at = (node.gens ?? []).findIndex((g) => g.path === selected);
  if (at >= 0) node.genIndex = at;
}

/**
 * Land a fetched picture on the node that asked for it. `select: true` is a
 * job nothing newer followed: it lands as a direct completion would
 * (`completePendingImageGeneration`). `select: false` joins the node's takes
 * and leaves the node's selected take, the output wire and the frame as they
 * are, because a take that selects itself while the user works changes what
 * the nodes wired after it use.
 */
export function landPendingImage(shot: ProductionShot, rel: string, pending: PendingImageGen, opts: { jobId?: string; select: boolean }): void {
  if (opts.select) {
    completePendingImageGeneration(shot, rel, pending);
  } else {
    const target = pending.target;
    const editNode = target?.kind === "editgen" ? getEditNode(shot, target.nodeId) : undefined;
    if (editNode) {
      keepingSelection(editNode, () => recordGraphEditGen(shot, editNode.id, rel, pending.prompt, pending.model));
    } else if (target?.kind === "upscale") {
      const node = (shot.graphUpscale ??= {});
      keepingSelection(node, () => recordGraphUpscaleGen(shot, rel, pending.model));
    } else {
      const selected = shot.graphImageGens?.[shot.graphImageGenIndex ?? 0]?.path;
      recordGraphImageGen(shot, rel, pending.prompt, pending.model);
      const at = selected ? (shot.graphImageGens ?? []).findIndex((g) => g.path === selected) : -1;
      if (at >= 0) shot.graphImageGenIndex = at;
    }
  }
  setTakeJob(shot, rel, opts.jobId);
}

/**
 * Land a fetched clip where its job belongs (`pending.target`): the
 * storyboard's own clip, a video or edit-video node, an in-between block, or
 * a sequence's node. An in-between block or a sequence that was removed
 * meanwhile falls back to the shot's video node, so a paid clip is never
 * dropped. Returns the clip's final path (a sequence's clip moves into the
 * sequence's folder) and the file the landing displaced, for the caller to
 * trash (the storyboard clip it replaced, the draft it finalized).
 *
 * `select: false` (something newer was asked of that node since) joins the
 * node's takes and leaves its selected take, the output wire and `videoPath`
 * as they are.
 *
 * The final of a draft (`target.replacesTake`) takes its draft's place
 * wherever the draft is, whatever `select` says: it is the same take, and its
 * place in the list does not change (`landDraftFinal`). The draft is kept
 * under it and its file is not displaced. A draft that is gone by then leaves
 * the final to land as an ordinary take.
 *
 * `draft` (from the provider) marks the clip as a draft; `size` is its
 * measured picture size; `credits` what a final took.
 */
export function landPendingVideo(
  p: Production,
  shot: ProductionShot,
  rel: string,
  pending: PendingVideoGen,
  opts: { jobId?: string; select: boolean; draft?: TakeDraft; size?: { width: number; height: number }; credits?: TakeCredits }
): { rel: string; displaced: string | null } {
  const target = pending.target;
  // The draft an upgrade replaces is found by its job, where it is now: the
  // path written down when the upgrade was sent goes stale when the shots are
  // reordered meanwhile (their files are renamed), and an upgrade added from
  // the provider's job list has no path at all.
  const found = pending.finalizesDraft ? draftByJob(p, pending.finalizesDraft) : undefined;
  const draftRel = found?.rel ?? (target && "replacesTake" in target ? target.replacesTake : undefined);
  // A receipt from before 2026-12-11 names a draft by its job id alone. (A
  // finalize of that time carried the id too: it is not a draft.)
  const draft: TakeDraft | undefined = opts.draft ?? (pending.draftJobId && !draftRel && !pending.finalizesDraft && target?.kind !== "editVideoNode"
    ? {
        provider: "higgsfield-cli",
        jobId: pending.draftJobId,
        createdAt: pending.at || new Date().toISOString(),
        expiresAt: draftExpiresAt(pending.at || new Date().toISOString()),
        ...(pending.draftSubmitted ? { submitted: pending.draftSubmitted } : {}),
      }
    : undefined);
  const credits = opts.credits ?? (pending.quotedCredits !== undefined ? { estimated: pending.quotedCredits } : undefined);
  const landFinal = (named: ProductionShot | undefined, finalRel: string): boolean => {
    const holder = found?.holder ?? named;
    return !!draftRel && !!holder && landDraftFinal(p, holder, draftRel, finalRel, {
      ...(opts.jobId ? { jobId: opts.jobId } : {}),
      resolution: pending.resolution || sizeName(opts.size) || "",
      ...(credits ? { credits } : {}),
      ...(opts.size ? { size: opts.size } : {}),
    });
  };
  if (target?.kind === "sequence") {
    const seq = (p.shotSequences ?? []).find((s) => s.id === target.sequenceId);
    if (seq) {
      const moved = relocateClipToSequence(p, seq, rel);
      if (landFinal(seq.graph, moved)) return { rel: moved, displaced: null };
      const nodeId = target.nodeId || "vid0";
      const node = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === nodeId);
      const record = (): void => recordSequenceVideoGen(seq, nodeId, moved, pending.prompt, pending.model, target.run);
      if (opts.select || !node) record();
      else keepingSelection(node, record);
      if (seq.graph) {
        setTakeJob(seq.graph, moved, opts.jobId);
        setTakeDraft(seq.graph, moved, draft, opts.size);
      }
      return { rel: moved, displaced: null };
    }
  }
  if (target?.kind === "tween") {
    syncTweenBlocks(p, shot);
    const block = (shot.graphTweenBlocks ?? []).find((b) => b.id === target.blockId);
    if (block) {
      if (landFinal(shot, rel)) return { rel, displaced: null };
      const record = (): void => recordTweenBlockGen(block, rel, pending.prompt, pending.model);
      if (opts.select) record();
      else keepingSelection(block, record);
      setTakeJob(shot, rel, opts.jobId);
      setTakeDraft(shot, rel, draft, opts.size);
      return { rel, displaced: null };
    }
  }
  if (landFinal(shot, rel)) return { rel, displaced: null };
  let displaced: string | null = null;
  const nodeTarget = target?.kind === "videoNode" ? target : undefined;
  const nodeId = target?.kind === "videoPath" ? "vid0" : target?.kind === "editVideoNode" ? "ev0" : nodeTarget?.nodeId ?? "vid0";
  if (!opts.select) {
    const node = (shot.graphVideoNodes ?? []).find((n) => n.id === nodeId);
    const record = (): void => recordGraphVideoGen(shot, nodeId, rel, pending.prompt, pending.model);
    if (node) keepingSelection(node, record);
    else record();
  } else if (target?.kind === "videoPath") {
    // The storyboard's own clip: it replaces the clip the shot had and
    // becomes the output, as the direct generation does.
    if (shot.videoPath && shot.videoPath !== rel) displaced = shot.videoPath;
    shot.videoPath = rel;
    completeVideoGeneration(shot, "vid0", rel, pending.prompt, pending.model, "classic");
  } else {
    // A node's clip stays on its node (the pipe resolves it where the node
    // feeds the output); an old flat edit-video receipt lands on `ev0`.
    completeVideoGeneration(shot, nodeId, rel, pending.prompt, pending.model, "node");
  }
  setTakeJob(shot, rel, opts.jobId);
  setTakeDraft(shot, rel, draft, opts.size);
  return { rel, displaced: displaced && displaced !== rel ? displaced : null };
}

/**
 * Copy the shot fields a finished job changed onto the freshest document
 * (the generation rebase). Changed keys copy over; keys the job DELETED
 * (present before, absent after — e.g. a cleared pending record) are
 * deleted too, or the fresh document would keep them forever. Untouched
 * keys keep their fresher on-disk values.
 */
export function applyJobShotChanges(
  prev: ProductionShot,
  next: ProductionShot,
  fresh: ProductionShot
): void {
  const p = prev as unknown as Record<string, unknown>;
  const n = next as unknown as Record<string, unknown>;
  const f = fresh as unknown as Record<string, unknown>;
  for (const key of Object.keys(n)) {
    if (JSON.stringify(p[key]) !== JSON.stringify(n[key])) f[key] = n[key];
  }
  for (const key of Object.keys(p)) {
    if (!(key in n)) delete f[key];
  }
}

/** Re-anchor a generation node's selected index after a finished job's rebase
 *  copied a changed generation array over a concurrent selection change
 *  (storyboard Make Primary / node cycling happen mid-job; the FIFO only
 *  serializes jobs, not renderer saves). When the job didn't change the array
 *  at its start snapshot but the on-disk index moved, the fresh selection was
 *  a user action — re-point the copied index at that same path in the new
 *  array. Otherwise the job's own selection stands. */
export function rebaseGenIndex(
  prevArr: GraphGenItem[] | undefined,
  prevIdx: number | undefined,
  freshArr: GraphGenItem[] | undefined,
  freshIdx: number | undefined,
  nextArr: GraphGenItem[] | undefined,
  nextIdx: number | undefined
): number | undefined {
  if (!nextArr?.length) return nextIdx;
  const arraysUnchanged = JSON.stringify(prevArr ?? []) === JSON.stringify(freshArr ?? []);
  if (!arraysUnchanged || freshIdx === prevIdx) return nextIdx;
  const path = freshArr?.[freshIdx ?? -1]?.path;
  const at = path ? nextArr.findIndex((g) => g.path === path) : -1;
  return at >= 0 ? at : nextIdx;
}

/** The node-list fields a finished generation job may land on the freshest
 *  disk state: ONLY the generation histories (gens + selection). Every other
 *  node field — prompt (including `@[ref]` tags), source wiring, reference
 *  lists, model picks — is renderer-owned, and the disk copy is fresher than
 *  the job's snapshot for all of them: the user may have rewired a node while
 *  the job ran. Node membership is three-way: a node present at job start but
 *  absent on disk was deleted mid-job (stays deleted); a node only the job
 *  has was created by the job (classic edit chain — kept whole); a node only
 *  the disk has was added mid-job (kept whole). */
export interface JobNodeMerge {
  graphEditNodes?: GraphEditNode[];
  graphVideoNodes?: GraphVideoNode[];
  graphUpscale?: UpscaleData;
  /** The image node's takes and selection, set only when the job changed
   *  them (else the disk copy stands). */
  graphImageGens?: GraphGenItem[];
  graphImageGenIndex?: number;
  /** The in-between blocks, set only when the job changed them. */
  graphTweenBlocks?: TweenBlock[];
}

type TakeList = { gens?: GraphGenItem[]; genIndex?: number };
type JobNode = TakeList & { id: string };

/**
 * One take list of a finished job, merged onto the freshest disk copy.
 * Concurrent jobs each hold a snapshot, and a late result is landed on disk
 * while another job on the same node is still waiting (`landPendingImage`,
 * `landPendingVideo`): replacing the list with this job's copy would drop
 * every take that reached disk meanwhile. Only this job's additions and
 * removals are replayed onto the fresh list. The job's selection stands when
 * the job moved it (onto a take it added, or onto an older take it picked);
 * otherwise the selection on disk does. Selections are compared by file, not
 * by position: a take landed in front shifts every position after it.
 */
export function mergeJobTakes(pn: TakeList | undefined, fn: TakeList, jn: TakeList): { gens: GraphGenItem[] | undefined; genIndex: number | undefined } {
  const freshUnchanged = JSON.stringify(pn?.gens ?? []) === JSON.stringify(fn.gens ?? []);
  if (freshUnchanged) {
    return { gens: jn.gens, genIndex: rebaseGenIndex(pn?.gens, pn?.genIndex, fn.gens, fn.genIndex, jn.gens, jn.genIndex) };
  }
  const prevPaths = new Set((pn?.gens ?? []).map((g) => g.path));
  const nextPaths = new Set((jn.gens ?? []).map((g) => g.path));
  const added = (jn.gens ?? []).filter((g) => !prevPaths.has(g.path));
  const removed = new Set([...prevPaths].filter((p) => !nextPaths.has(p)));
  const kept = (fn.gens ?? []).filter((g) => !removed.has(g.path));
  const freshPaths = new Set(kept.map((g) => g.path));
  const merged = [...added.filter((g) => !freshPaths.has(g.path)), ...kept].slice(0, GRAPH_HISTORY_CAP);
  const jobSel = jn.gens?.[jn.genIndex ?? 0]?.path;
  const prevSel = pn?.gens?.[pn.genIndex ?? 0]?.path;
  const freshSel = fn.gens?.[fn.genIndex ?? 0]?.path;
  const wantPath = jobSel && jobSel !== prevSel ? jobSel : freshSel;
  const at = wantPath ? merged.findIndex((g) => g.path === wantPath) : -1;
  return { gens: merged, genIndex: at >= 0 ? at : 0 };
}

function mergeJobNodeLists<T extends JobNode>(
  prev: T[] | undefined,
  fresh: T[] | undefined,
  next: T[] | undefined
): T[] | undefined {
  if (!fresh && !next) return undefined;
  const prevIds = new Set((prev ?? []).map((n) => n.id));
  const prevById = new Map((prev ?? []).map((n) => [n.id, n]));
  const freshById = new Map((fresh ?? []).map((n) => [n.id, n]));
  const out: T[] = [];
  const seen = new Set<string>();
  for (const jn of next ?? []) {
    if (seen.has(jn.id)) continue;
    seen.add(jn.id);
    const fn = freshById.get(jn.id);
    if (!fn) {
      if (!prevIds.has(jn.id)) out.push(jn);
      continue;
    }
    // Node histories are the job's (merged onto what reached disk meanwhile);
    // every other node field is the disk's.
    out.push({ ...fn, ...mergeJobTakes(prevById.get(jn.id), fn, jn) });
  }
  for (const fn of fresh ?? []) {
    if (seen.has(fn.id) || prevIds.has(fn.id)) continue;
    seen.add(fn.id);
    out.push(fn);
  }
  return out;
}

/** Merge a finished job's node histories onto the freshest disk shot (the
 *  commit step of `rebaseProduction`). `prev`/`next` are the job's start/end
 *  copies; `fresh` is what is on disk now. Returns only the fields that
 *  exist on either side, so callers can assign unconditionally by key. */
export function mergeJobShotNodes(
  prev: ProductionShot,
  fresh: ProductionShot,
  next: ProductionShot
): JobNodeMerge {
  const out: JobNodeMerge = {};
  const edit = mergeJobNodeLists(prev.graphEditNodes, fresh.graphEditNodes, next.graphEditNodes);
  if (edit !== undefined) out.graphEditNodes = edit;
  const video = mergeJobNodeLists(prev.graphVideoNodes, fresh.graphVideoNodes, next.graphVideoNodes);
  if (video !== undefined) out.graphVideoNodes = video;
  if (fresh.graphUpscale || next.graphUpscale) {
    if (fresh.graphUpscale && next.graphUpscale) {
      out.graphUpscale = { ...fresh.graphUpscale, ...mergeJobTakes(prev.graphUpscale, fresh.graphUpscale, next.graphUpscale) };
    } else {
      out.graphUpscale = next.graphUpscale ?? fresh.graphUpscale;
    }
  }
  // The image node keeps its takes flat on the shot, and the in-between
  // blocks keep theirs in a list the job's copy replaces whole: both get the
  // same merge, so a take that reached disk while this job waited stays.
  // A job that only moved the image node's selection is merged too: its
  // position is a position in its own copy of the list, not in the disk's.
  if (
    JSON.stringify(prev.graphImageGens ?? []) !== JSON.stringify(next.graphImageGens ?? []) ||
    prev.graphImageGenIndex !== next.graphImageGenIndex
  ) {
    const image = mergeJobTakes(
      { gens: prev.graphImageGens, genIndex: prev.graphImageGenIndex },
      { gens: fresh.graphImageGens, genIndex: fresh.graphImageGenIndex },
      { gens: next.graphImageGens, genIndex: next.graphImageGenIndex }
    );
    out.graphImageGens = image.gens;
    out.graphImageGenIndex = image.genIndex;
  }
  if (next.graphTweenBlocks && JSON.stringify(prev.graphTweenBlocks ?? []) !== JSON.stringify(next.graphTweenBlocks)) {
    const prevBlocks = new Map((prev.graphTweenBlocks ?? []).map((b) => [b.id, b]));
    const freshBlocks = new Map((fresh.graphTweenBlocks ?? []).map((b) => [b.id, b]));
    out.graphTweenBlocks = next.graphTweenBlocks.map((block) => {
      const onDisk = freshBlocks.get(block.id);
      if (!onDisk) return block;
      const takes = mergeJobTakes(prevBlocks.get(block.id), onDisk, block);
      const merged: TweenBlock = { ...block };
      if (takes.gens !== undefined) merged.gens = takes.gens;
      else delete merged.gens;
      if (takes.genIndex !== undefined) merged.genIndex = takes.genIndex;
      else delete merged.genIndex;
      return merged;
    });
  }
  return out;
}


/** A character/product/custom reference in the shape the output pipe needs. */
export interface OutputRef {
  id: string;
  imagePath?: string;
  artwork?: string;
  media?: string;
  mediaPath?: string;
}

/** Every character/product/custom reference as an output-pipe ref. */
function outputRefs(p: Production): OutputRef[] {
  return [
    ...p.characters.map((c) => ({ id: c.id, imagePath: c.imagePath, artwork: c.artwork })),
    ...p.products.map((pr) => ({ id: pr.id, imagePath: pr.imagePath, artwork: pr.artwork })),
    ...(p.references ?? []).map((r) => ({ id: r.id, imagePath: r.imagePath, artwork: r.artwork, media: r.media, mediaPath: r.mediaPath })),
  ];
}

/** Resolve a reference by id for the output pipe, or null when none matches. */
export function resolveOutputRef(p: Production, refId: string): OutputRef | null {
  return outputRefs(p).find((r) => r.id === refId) ?? null;
}

/** Resolve a reference by its on-disk image/media path, or null. Used to map
 *  an externally edited file back to the reference that owns it. */
export function resolveOutputRefByPath(p: Production, relPath: string): OutputRef | null {
  return outputRefs(p).find((r) => r.imagePath === relPath || r.mediaPath === relPath) ?? null;
}

/** Apply a reference as the shot's output. A video reference becomes
 *  `videoPath`; an image reference is copied into a fresh board frame (so the
 *  storyboard and the export have a JPEG) and becomes `artwork`. Returns the new
 *  board JPEG rel for an image, or null for a video. Throws when the reference
 *  has no usable media. Does not save — callers own persistence. */
export function applyRefToOutput(p: Production, shot: ProductionShot, ref: OutputRef): string | null {
  if (ref.media === "video" && ref.mediaPath) {
    setShotSelectedOutput(shot, { kind: "ref", refId: ref.id, media: "clip", path: ref.mediaPath });
    return null;
  }
  const bytes: Buffer | null = ref.imagePath
    ? (() => { try { return fs.readFileSync(assetPath(p, ref.imagePath!)); } catch { return null; } })()
    : ref.artwork ? (() => { const b = dataUrlToBytes(ref.artwork!); return b ? Buffer.from(b) : null; })() : null;
  if (!bytes || !bytes.length) throw new Error("This reference has no usable image — only image and video references can feed the output.");
  const { jpegRel } = writeBoardFrame(p, shot, bytes, "png");
  setShotSelectedOutput(shot, { kind: "ref", refId: ref.id, media: "still", path: jpegRel });
  return jpegRel;
}

/** Re-encode an existing board frame from `srcRel` — the reference image a
 *  ref-piped shot's output copied. Overwrites the served JPEG and its archived
 *  original in place, so an external edit to the reference follows through to
 *  the storyboard without creating a new take or a history entry. Returns true
 *  when the frame was rewritten. Does not save — callers own persistence. */
export function refreshRefCopyFromFile(p: Production, shot: ProductionShot, srcRel: string): boolean {
  const jpegRel = shot.artwork;
  if (!jpegRel) return false;
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(assetPath(p, srcRel));
  } catch {
    return false;
  }
  if (!bytes.length) return false;
  if (!regenerateBoardJpeg(p, srcRel, jpegRel)) return false;
  const originalRel = originalForJpegRel(p, jpegRel);
  if (originalRel) {
    try { fs.writeFileSync(assetPath(p, originalRel), bytes); } catch { /* original is best-effort */ }
  }
  return true;
}

/** The picture each custom reference shows, by id. Taken before an undo or
 *  redo, to see afterwards which pictures it changed. */
export function referencePictures(p: Production): Map<string, string | undefined> {
  return new Map((p.references ?? []).map((r) => [r.id, r.imagePath]));
}

/**
 * After an undo or redo: the custom references a shot pipes into its frame
 * output whose picture is another file than it was `before`. Replacing a
 * reference's picture re-makes the frame's copy in place (same board file, no
 * new take), so the document an undo restores is the same on that shot, and
 * nothing in it says the copy now shows the other picture. Each one returned
 * needs its copy re-made from the file (`refreshRefCopyFromFile`).
 *
 * A reference that was not there before is left out: deleting one unbinds its
 * pipes and keeps the frames, so the restore brings back copies that are
 * already right.
 */
export function pipedReferencePictureChanges(before: ReadonlyMap<string, string | undefined>, after: Production): Array<{ id: string; rel: string }> {
  const piped = new Set<string>();
  for (const scene of after.scenes ?? []) {
    for (const shot of scene.shots ?? []) {
      if (shot.graphOutputSource === "ref" && shot.graphOutputRefId) piped.add(shot.graphOutputRefId);
    }
  }
  const changes: Array<{ id: string; rel: string }> = [];
  for (const ref of after.references ?? []) {
    if (!piped.has(ref.id) || !ref.imagePath || !before.has(ref.id) || before.get(ref.id) === ref.imagePath) continue;
    changes.push({ id: ref.id, rel: ref.imagePath });
  }
  return changes;
}

/** LEGACY one-time migration (Phase 4): the node-graph output pipe is the
 *  source of truth for the shot's primary frame/clip — re-derive the
 *  `artwork`/`videoPath` legacy mirrors from the piped generation node's
 *  selected output. Runs only inside `migrateBoardArtwork` for old documents
 *  (so a pre-write-through project opens with correct mirrors for the legacy
 *  read paths); the merge, the job rebase, and the write-through no longer
 *  call it — live surfaces resolve the pipe through `resolveShotDisplay`
 *  instead. Resolution comes from the shared `resolveSelectedOutput` (the ONE
 *  resolver both sides read). Returns true when anything changed. */
export function syncBoardOutputToPipe(shot: ProductionShot): boolean {
  const out = resolveSelectedOutput(shot);
  switch (out.source) {
    case "imagegen":
    case "editgen":
    case "upscale": {
      if (out.path) {
        let changed = false;
        if (shot.artwork !== out.path) { recordBoardArtwork(shot, out.path); changed = true; }
        if (shot.videoPath !== undefined) { shot.videoPath = undefined; changed = true; }
        return changed;
      }
      // Node piped but empty — the storyboard frame goes blank until a
      // generation is piped back in (matches the output node's preview).
      if (shot.artwork !== undefined || shot.videoPath !== undefined) {
        shot.artwork = undefined;
        shot.videoPath = undefined;
        return true;
      }
      return false;
    }
    case "videogen": {
      if (out.path) {
        let changed = false;
        if (shot.videoPath !== out.path) { shot.videoPath = out.path; changed = true; }
        // The still mirror comes from whichever image node feeds the video
        // source (an edit node when the source pipe is one, else the image node).
        const vidNode = getVideoNode(shot, shot.graphOutputVideoNodeId);
        const imgSel = shot.graphImageGens?.[shot.graphImageGenIndex ?? 0];
        const feed = vidNode?.source?.kind === "editgen" ? editNodeSelection(shot, vidNode.source.nodeId) : imgSel;
        if (!shot.artwork && feed?.path && shot.artwork !== feed.path) { shot.artwork = feed.path; changed = true; }
        return changed;
      }
      if (shot.videoPath !== undefined) { shot.videoPath = undefined; return true; }
      return false;
    }
    case "tween": {
      // The tween feed is the stitched clip: re-derive videoPath from
      // graphTweenOutput. The storyboard still needs a frame, so backfill
      // artwork from the image node when the shot has none.
      if (out.path) {
        let changed = false;
        if (shot.videoPath !== out.path) { shot.videoPath = out.path; changed = true; }
        const imgSel = shot.graphImageGens?.[shot.graphImageGenIndex ?? 0];
        if (!shot.artwork && imgSel?.path && shot.artwork !== imgSel.path) { shot.artwork = imgSel.path; changed = true; }
        return changed;
      }
      if (shot.videoPath !== undefined) { shot.videoPath = undefined; return true; }
      return false;
    }
    default:
      return false;
  }
}

/** A selection applied through the ONE output write-through. */
export type ShotSelection =
  | { kind: "imagegen" }
  | { kind: "editgen"; nodeId: string }
  | { kind: "upscale" }
  | { kind: "videogen"; nodeId?: string }
  | { kind: "tween" }
  | { kind: "ref"; refId: string; media?: "still" | "clip"; path?: string }
  | { kind: "unpipe" };

/**
 * The single write-through for the shot's selected output: update the pipe
 * fields. The `artwork`/`videoPath` storyboard mirrors are NOT maintained
 * here anymore (Phase 4) — every surface resolves the pipe live through the
 * shared `resolveShotDisplay`, so the mirrors can't disagree with it. The two
 * exceptions: a ref-piped output's rendered frame has no node history to live
 * in, so the ref branch records it as the shot's frame (the ref take's only
 * store); and unpipe blanks the output so the display goes blank.
 */
/** Rewire the stored graph's Frame Output edge to match the flat
 *  selection fields — the storyboard and the canvas read the same
 *  selection, so a storyboard Make Primary must move the wire in node
 *  view too (and a canvas selection moves it back). No-ops without a
 *  stored graph or for selections the graph doesn't wire (sequence /
 *  camera-grid outputs keep their structural edges). */
export function syncShotGraphOutput(shot: ProductionShot): void {
  const graph = shot.graph;
  if (!graph || !graph.nodes.some((n) => n.id === "output")) return;
  let source: string | null;
  let edgeId: string | undefined;
  switch (shot.graphOutputSource) {
    case "imagegen": source = "imagegen"; edgeId = "e-img-out"; break;
    case "editgen": source = shot.graphOutputEditNodeId ? `editgen:${shot.graphOutputEditNodeId}` : null; edgeId = "e-edit-out"; break;
    case "upscale": source = "upscale"; edgeId = "e-upscale-out"; break;
    case "videogen": {
      const node = getVideoNode(shot, shot.graphOutputVideoNodeId ?? "vid0");
      source = node ? videoNodeCanvasId(node) : null;
      edgeId = node ? (isVideoEditFamilyMode(node.mode) ? editVideoEdgeId("e-editvideo-out", node.id) : videoEdgeId("e-vid-out", node.id)) : undefined;
      break;
    }
    case "editvideo": {
      const node = getVideoNode(shot, "ev0");
      source = node ? videoNodeCanvasId(node) : "editvideogen:ev0";
      edgeId = editVideoEdgeId("e-editvideo-out", "ev0");
      break;
    }
    case "tween": source = "tween"; edgeId = "e-tween-out"; break;
    case "ref": source = shot.graphOutputRefId ? `ref:${shot.graphOutputRefId}` : null; edgeId = "e-ref-out"; break;
    case undefined: source = null; break;
    default: return;
  }
  const next = syncOutputEdge(graph, source, edgeId);
  if (next !== graph) shot.graph = next;
}

export function setShotSelectedOutput(shot: ProductionShot, sel: ShotSelection): void {
  switch (sel.kind) {
    case "imagegen":
      shot.graphOutputSource = "imagegen";
      shot.graphOutputEditNodeId = undefined;
      shot.graphOutputRefId = undefined;
      break;
    case "editgen":
      shot.graphOutputSource = "editgen";
      shot.graphOutputEditNodeId = sel.nodeId;
      shot.graphOutputRefId = undefined;
      break;
    case "upscale":
      shot.graphOutputSource = "upscale";
      shot.graphOutputEditNodeId = undefined;
      shot.graphOutputRefId = undefined;
      break;
    case "videogen":
      shot.graphOutputSource = "videogen";
      shot.graphOutputRefId = undefined;
      if (sel.nodeId) shot.graphOutputVideoNodeId = sel.nodeId;
      break;
    case "tween":
      shot.graphOutputSource = "tween";
      shot.graphOutputRefId = undefined;
      break;
    case "ref": {
      // A reference's media isn't derivable from the pipe (the production owns
      // the file), so the caller resolves it and hands the resolved mirror in.
      shot.graphOutputSource = "ref";
      shot.graphOutputRefId = sel.refId;
      shot.graphOutputEditNodeId = undefined;
      if (sel.media === "clip") {
        shot.videoPath = sel.path;
        shot.artwork = undefined;
      } else if (sel.media === "still" && sel.path) {
        shot.videoPath = undefined;
        recordBoardArtwork(shot, sel.path);
      }
      break;
    }
    case "unpipe": {
      const was = shot.graphOutputSource;
      shot.graphOutputSource = undefined;
      shot.graphOutputRefId = undefined;
      // Clear exactly the mirror the unpiped kind owned so the display goes
      // blank (a video unpipe must not blank a still, and vice versa). Node
      // pipes no longer maintain mirrors, so these clears only affect the
      // ref store and legacy mirrors.
      if (was === "videogen" || was === "tween" || was === "editvideo") shot.videoPath = undefined;
      else if (was === "imagegen" || was === "editgen" || was === "upscale") shot.artwork = undefined;
      break;
    }
  }
  // An explicit node selection exists now; the classic migration must not
  // sweep the new frame into the image node's history on the next load.
  shot.graphMigrated = true;
  // The stored graph wire follows every selection write, whichever
  // surface made it.
  syncShotGraphOutput(shot);
}

/** One-time migration: MOVE the classic generations (current artwork +
 *  history, videoPath) into the node-graph generation nodes — the nodes own
 *  the generation history, and the storyboard frame comes from the output
 *  node's pipe instead (so it starts empty until something is piped in).
 *  Guarded by `graphMigrated` so it runs exactly once per shot. */
export function migrateGraphGenerations(shot: ProductionShot): boolean {
  if (shot.graphMigrated) return false;
  // Move any classic frames the node doesn't already hold (deduped by path).
  const existing = new Set((shot.graphImageGens ?? []).map((g) => g.path));
  const items = [shot.artwork, ...(shot.artworkHistory ?? [])]
    .filter((v): v is string => typeof v === "string" && v.length > 0 && !existing.has(v))
    .map((path) => ({ path, prompt: "", model: "auto", at: "" }));
  if (items.length) {
    shot.graphImageGens = [...items, ...(shot.graphImageGens ?? [])].slice(0, GRAPH_HISTORY_CAP);
    shot.graphImageGenIndex ??= 0;
  }
  if (!shot.graphVideoGens?.length && shot.videoPath) {
    shot.graphVideoGens = [{ path: shot.videoPath, prompt: "", model: "auto", at: "" }];
    shot.graphVideoGenIndex ??= 0;
  }
  // The nodes own the generations now; the storyboard frame comes from the
  // output pipe, so it starts empty until something is piped in.
  shot.artwork = undefined;
  shot.artworkHistory = undefined;
  shot.videoPath = undefined;
  shot.graphMigrated = true;
  return true;
}

/** One-time migration: fold the legacy single edit-image node's flat fields
 *  into `graphEditNodes` (as `edit0`) and rewrite the bare `"editgen"` tween
 *  sentinel to `editgen:edit0`. `graphEditPrompt` is kept as the classic
 *  popup's draft. Guarded by the presence of `graphEditNodes`. */
export function migrateEditNodes(shot: ProductionShot): boolean {
  if (shot.graphEditNodes) return false;
  const tweenHasLegacyEdit = (shot.graphTweenRefIds ?? []).some((id) => id === TWEEN_KEY_EDITGEN)
    || (shot.graphTweenBlocks ?? []).some((b) => b.startRefId === TWEEN_KEY_EDITGEN || b.endRefId === TWEEN_KEY_EDITGEN);
  const hasLegacy = !!(shot.graphEditGens?.length || shot.graphEditImageSource || shot.graphEditSourceRefId
    || shot.graphEditToVideo || (shot.graphEditPrompt ?? "").trim() || shot.graphOutputSource === "editgen" || tweenHasLegacyEdit);
  if (!hasLegacy) return false;
  const node: GraphEditNode = { id: "edit0", prompt: shot.graphEditPrompt ?? "" };
  if (shot.graphEditGens?.length) node.gens = shot.graphEditGens;
  if (shot.graphEditGenIndex !== undefined) node.genIndex = shot.graphEditGenIndex;
  if (shot.graphEditImageSource) node.source = { kind: "imagegen" };
  else if (shot.graphEditSourceRefId) node.source = { kind: "ref", refId: shot.graphEditSourceRefId };
  if (shot.graphEditStyleConnected) node.styleConnected = true;
  shot.graphEditNodes = [node];
  if (shot.graphOutputSource === "editgen") shot.graphOutputEditNodeId = "edit0";
  if (shot.graphEditToVideo) shot.graphVideoSourceEditNodeId = "edit0";
  if (shot.graphTweenRefIds?.length) {
    shot.graphTweenRefIds = shot.graphTweenRefIds.map((id) => (id === TWEEN_KEY_EDITGEN ? editNodeKeyframe("edit0") : id));
  }
  for (const b of shot.graphTweenBlocks ?? []) {
    if (b.startRefId === TWEEN_KEY_EDITGEN) b.startRefId = editNodeKeyframe("edit0");
    if (b.endRefId === TWEEN_KEY_EDITGEN) b.endRefId = editNodeKeyframe("edit0");
  }
  delete shot.graphEditGens;
  delete shot.graphEditGenIndex;
  delete shot.graphEditImageSource;
  delete shot.graphEditSourceRefId;
  delete shot.graphEditToVideo;
  delete shot.graphEditStyleConnected;
  return true;
}

/** One-time migration: fold the legacy single video-generation node's flat
 *  fields into `graphVideoNodes` (as `vid0`) and canonicalize a pre-list stored
 *  graph's bare `videogen`/`videoprompt` node ids. Guarded by the presence of
 *  `graphVideoNodes`. */
export function migrateVideoNodes(shot: ProductionShot): boolean {
  let changed = false;
  if (!shot.graphVideoNodes) {
    const hasLegacy = !!(
      shot.graphVideoGens?.length ||
      shot.graphVideoRefIds?.length ||
      shot.graphImageToVideo ||
      shot.graphEditToVideo ||
      shot.graphVideoSourceRefId ||
      (shot.graphVideoPrompt ?? "").trim() ||
      shot.graphVideoModel ||
      shot.graphVideoResolution ||
      shot.graphVideoDurationSec !== undefined ||
      shot.graphVideoParams ||
      shot.graphOutputSource === "videogen"
    );
    shot.graphVideoNodes = [];
    if (hasLegacy) {
      const node: GraphVideoNode = { id: "vid0", prompt: shot.graphVideoPrompt ?? "" };
      if (shot.graphVideoGens?.length) node.gens = shot.graphVideoGens;
      if (shot.graphVideoGenIndex !== undefined) node.genIndex = shot.graphVideoGenIndex;
      if (shot.graphVideoModel) node.model = shot.graphVideoModel;
      if (shot.graphVideoResolution) node.resolution = shot.graphVideoResolution;
      if (shot.graphVideoDurationSec !== undefined) node.durationSec = shot.graphVideoDurationSec;
      if (shot.graphVideoParams) node.params = shot.graphVideoParams;
      if (shot.graphVideoRefIds?.length) node.refIds = shot.graphVideoRefIds;
      if (shot.graphImageToVideo) node.source = { kind: "imagegen" };
      else if (shot.graphEditToVideo) node.source = { kind: "editgen", nodeId: shot.graphVideoSourceEditNodeId ?? "edit0" };
      else if (shot.graphVideoSourceRefId) node.source = { kind: "ref", refId: shot.graphVideoSourceRefId };
      if (shot.graphVideoStyleConnected) node.styleConnected = true;
      shot.graphVideoNodes = [node];
      if (shot.graphOutputSource === "videogen") shot.graphOutputVideoNodeId = "vid0";
    }
    changed = true;
    // A pre-list stored graph carries bare `videogen`/`videoprompt` node ids;
    // rewrite them to the canonical prefixed form so render-layer matching
    // stays a plain id compare.
    if (shot.graph) {
      const map = (id: string): string =>
        id === "videogen" ? "videogen:vid0" : id === "videoprompt" ? "videoprompt:vid0" : id;
      for (const n of shot.graph.nodes) n.id = map(n.id);
      for (const e of shot.graph.edges) { e.from.node = map(e.from.node); e.to.node = map(e.to.node); }
    }
  }
  // Always strip the legacy flat fields: a stale renderer save (which doesn't
  // deny them) can re-add them after the list exists.
  const legacyKeys = [
    "graphVideoGens", "graphVideoGenIndex", "graphVideoPrompt", "graphVideoModel",
    "graphVideoResolution", "graphVideoDurationSec", "graphVideoParams", "graphVideoRefIds",
    "graphImageToVideo", "graphEditToVideo", "graphVideoSourceRefId", "graphVideoSourceEditNodeId",
    "graphVideoStyleConnected",
  ] as const;
  for (const k of legacyKeys) {
    if (k in shot) { delete (shot as unknown as Record<string, unknown>)[k]; changed = true; }
  }
  return changed;
}

/** One-time migration: fold the legacy single edit-video node's flat fields
 *  into `graphVideoNodes` as an `ev0` edit-mode entry, and re-express an
 *  edit-video output pipe as a video-node output (`videogen` + `ev0`).
 *  Idempotent — a list that already holds an edit-mode entry is left alone;
 *  the flat fields are then always stripped (a stale renderer save can re-add
 *  them). */
export function migrateEditVideoNodes(shot: ProductionShot): boolean {
  const hasLegacy = !!(
    shot.graphEditVideoGens?.length ||
    (shot.graphEditVideoPrompt ?? "").trim() ||
    shot.graphEditVideoSourceRefId ||
    shot.graphVideoToEditVideo ||
    shot.graphEditVideoParams ||
    shot.graphEditVideoModel ||
    shot.graphEditVideoResolution ||
    shot.graphEditVideoRefIds?.length ||
    shot.graphEditVideoGenIndex !== undefined ||
    shot.graphOutputSource === "editvideo"
  );
  let changed = false;
  const nodes = shot.graphVideoNodes ?? [];
  if (hasLegacy && !nodes.some((n) => n.mode === "edit")) {
    const node: GraphVideoNode = { id: "ev0", mode: "edit", prompt: shot.graphEditVideoPrompt ?? "" };
    if (shot.graphEditVideoGens?.length) node.gens = shot.graphEditVideoGens;
    if (shot.graphEditVideoGenIndex !== undefined) node.genIndex = shot.graphEditVideoGenIndex;
    if (shot.graphEditVideoModel) node.model = shot.graphEditVideoModel;
    if (shot.graphEditVideoResolution) node.resolution = shot.graphEditVideoResolution;
    if (shot.graphEditVideoParams) node.params = shot.graphEditVideoParams;
    if (shot.graphEditVideoRefIds?.length) node.refIds = shot.graphEditVideoRefIds;
    if (shot.graphVideoToEditVideo) node.source = { kind: "video", nodeId: "vid0" };
    else if (shot.graphEditVideoSourceRefId) node.source = { kind: "ref", refId: shot.graphEditVideoSourceRefId };
    shot.graphVideoNodes = [...nodes, node];
    changed = true;
  }
  if (shot.graphOutputSource === "editvideo") {
    shot.graphOutputSource = "videogen";
    shot.graphOutputVideoNodeId = "ev0";
    changed = true;
  }
  const legacyKeys = [
    "graphEditVideoGens", "graphEditVideoGenIndex", "graphEditVideoPrompt", "graphEditVideoModel",
    "graphEditVideoResolution", "graphEditVideoParams", "graphEditVideoRefIds",
    "graphEditVideoSourceRefId", "graphVideoToEditVideo",
  ] as const;
  for (const k of legacyKeys) {
    if (k in shot) { delete (shot as unknown as Record<string, unknown>)[k]; changed = true; }
  }
  return changed;
}

/** Image generator injected by the caller (OpenArt MCP in production).
 *  `refs` carries the shot's reference artwork (if any) for image-input models.
 *  `shot` (when given) is the frame the picture is for (ledger scope, the
 *  shot's settings); the generator never writes to it. `onPending` (when
 *  given) receives the job's receipt the moment the vendor accepts it, and
 *  `null` when the job is spent (`ReceiptSink`): the caller keeps the receipt
 *  so a picture whose wait ran out is fetched later instead of being lost. */
export type ImageGenFn = (
  prompt: string,
  refs: GenerationRef[],
  shot?: ProductionShot,
  params?: Record<string, string | number | boolean | string[]>,
  onPending?: ReceiptSink<PendingImageGen>
) => Promise<Buffer>;

/**
 * Step 3 — generate storyboard frames. Runs the image submissions in parallel
 * (OpenArt accepts concurrent async submissions; each gets its own historyId
 * and resolves as it finishes), capped by `concurrency` to avoid 429s. Shots
 * that already have artwork are skipped unless `regenerateAll`.
 */
export async function generateBoards(
  p: Production,
  generate: ImageGenFn,
  emit: EmitFn,
  opts: {
    maxShots?: number; regenerateAll?: boolean; onlyShotId?: string; shotIds?: string[]; concurrency?: number; providerName?: string; lookClause?: string;
    /** Makes the receipts of one shot's job (asked once per job). */
    receipts?: (shot: ProductionShot) => JobReceipts<PendingImageGen>;
  } = {}
): Promise<Production> {
  const max = Math.max(1, Math.min(opts.maxShots ?? 50, 200));
  const all = p.scenes.flatMap((s) => s.shots);
  const targets = all.filter((s) =>
    opts.onlyShotId ? s.id === opts.onlyShotId
    : opts.shotIds?.length ? (opts.shotIds as string[]).includes(s.id)
    : opts.regenerateAll || !(s.artwork && s.graphImageGens?.[0]?.path)
  ).slice(0, max);
  if (!targets.length) {
    emit(opts.onlyShotId ? "That shot wasn't found." : "Nothing to generate — every shot already has a board.", "error");
    return p;
  }
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, targets.length));
  // Freeze the board-wide seed once per production — same frame + same seed +
  // frozen model/resolution is the repeatability lever after the image anchor.
  ensureLookSeed(p);
  emit(`Generating ${targets.length} storyboard frame(s)${concurrency > 1 ? ` (up to ${concurrency} in parallel)` : ""}${all.length > targets.length && !opts.onlyShotId ? ` (${all.length - targets.length} already have boards)` : ""}…`);
  fs.mkdirSync(assetPath(p, p.assets.boardsDir), { recursive: true });

  let done = 0;
  let failed = 0;
  // One shared bounded queue governs the batch (step 07 T4). Jobs are
  // independent; a per-shot failure is caught inside the job, so it never
  // cancels siblings.
  const queue = createGenerationQueue(concurrency);
  await Promise.all(targets.map((shot) => queue.run(async () => {
    emit(`Shot ${shot.number}: ${shot.visual.slice(0, 80) || "frame"}…`);
    try {
      const refs = shotReferences(p, shot)
        .filter((r) => r.artwork)
        .map((r) => ({ name: r.name, dataUrl: r.artwork! }));
      // The style frame uploads unconditionally at @image1 (a
      // production-level input, not a tag-driven content ref) so every shot
      // shares the same visual anchor; content refs shift positionally.
      const frameStyle = styleFrameForShot(p, shot);
      const frameDataUrl = frameStyle ? styleFrameDataUrl(p, frameStyle) : undefined;
      const genRefs = frameDataUrl
        ? [{ name: `Look — ${frameStyle!.name || "style"}`.slice(0, 80), dataUrl: frameDataUrl }, ...refs]
        : refs;
      const genPrompt = openArtPrompt(p, shot, opts.lookClause);
      const receipts = opts.receipts?.(shot);
      const png = receipts
        ? await receipts.run((onPending) => generate(genPrompt, genRefs, shot, undefined, onPending))
        : await generate(genPrompt, genRefs, shot, undefined);
      const { jpegRel } = writeBoardFrame(p, shot, png, "png");
      // Classic flow: hook the image node in so the new frame shows in
      // the storyboard AND the node view (never displaces a pipe).
      completeImageGeneration(shot, jpegRel, genPrompt, "auto", "classic");
      setTakeJob(shot, jpegRel, receipts?.jobId());
      done++;
    } catch (e) {
      failed++;
      emit(`Shot ${shot.number} failed: ${String(e).replace(/^Error:\s*/, "").slice(0, 160)}`, "error");
    }
  })));
  markBoardsStatus(p);
  emit(
    failed
      ? `Storyboard finished with ${done} board(s) generated, ${failed} failed — retry to fill the gaps.`
      : `Storyboard complete — ${done} storyboard frame(s) in ${p.assets.boardsDir}/.`,
    done ? "done" : "error"
  );
  if (!done && failed) throw new Error(`Every board generation failed (${failed}). Check the ${opts.providerName ?? "media provider"} connection and try again.`);
  return p;
}

/** Step 3 is "done" once every shot has a frame — either the piped output or
 *  generations waiting on its node. */
export function markBoardsStatus(p: Production): void {
  const all = p.scenes.flatMap((s) => s.shots);
  if (all.length && all.every((s) => s.artwork || s.graphImageGens?.length)) p.status[3] = "done";
}

/**
 * Step 3 fallback — write every shot's generation prompt to
 * <boards>/prompts.md so the user can produce the frames in any external
 * tool (OpenArt web UI, Midjourney, …) and drop the results back in.
 * No model call needed; prompts are deterministic.
 */
export function exportBoardPrompts(p: Production, emit: EmitFn, lookClause?: string): Production {
  const all = p.scenes.flatMap((s) => s.shots);
  if (!all.length) throw new Error("No shots yet — ingest a script on the Script page first.");
  const lines: string[] = [
    `# ${p.meta.name} — Storyboard Prompts`,
    "",
    "Generate one image per shot with the prompt below it, then save each result",
    "as **<shot number>.png** (e.g. `0100.png`) — either into this folder's",
    `\`${p.assets.boardsDir}/import/\` directory or anywhere, and use **Import frames…**`,
    "in the app to match them to shots.",
    "",
  ];
  for (const shot of all) {
    lines.push(`## Shot ${shot.number}`, "", openArtPrompt(p, shot, lookClause), "");
    const refs = shotReferences(p, shot);
    const frameStyle = styleFrameForShot(p, shot);
    const frameListed = frameStyle?.imagePath?.trim()
      ? [`@image1 — Look (${frameStyle.name || "style"} style frame)`]
      : [];
    if (refs.length || frameListed.length) {
      // Number the references @image1, @image2, … in the same order the
      // in-app generator uploads them, so "@image1" in a prompt always means
      // the same image. The style frame (when present) is @image1; content
      // refs shift by one. Attach each artwork file next to its token.
      let n = frameListed.length;
      const listed = [
        ...frameListed,
        ...refs.map((r) => {
          const art = r.artwork ? refToken(n++) : null;
          return `${art ? `${art} — ` : ""}${r.name}${art ? " (artwork attached)" : ""}`;
        }),
      ];
      lines.push(
        "",
        "Reference" + (listed.length > 1 ? "s" : "") + ": " + listed.join("; "),
        "",
      );
    }
  }
  const mdPath = assetPath(p, `${p.assets.boardsDir}/prompts.md`);
  fs.mkdirSync(path.dirname(mdPath), { recursive: true });
  fs.writeFileSync(mdPath, lines.join("\n"), "utf8");
  emit(`Wrote ${all.length} prompt(s) to ${p.assets.boardsDir}/prompts.md — generate the frames anywhere, then use "Import frames…".`, "done");
  return p;
}

/** Inverse of `exportBoardPrompts`: parse `<boards>/prompts.md` back into a
 *  per-shot prompt map (shot number → prompt text, first section wins). The
 *  trailing `Reference(s): …` listing is dropped — it describes attachments,
 *  not prompt content. Callers strip shared Style/Brand sections before
 *  storing the text as a (content-only) manual prompt. */
export function parseBoardPromptsMarkdown(md: string): Map<string, string> {
  const out = new Map<string, string>();
  let number: string | null = null;
  let body: string[] = [];
  const flush = (): void => {
    if (number && !out.has(number)) {
      const text = body.join("\n").trim();
      if (text) out.set(number, text);
    }
    number = null;
    body = [];
  };
  for (const line of (md ?? "").split(/\r?\n/)) {
    const head = /^##\s+Shot\s+(\d{4})\s*$/.exec(line.trim());
    if (head) {
      flush();
      number = head[1];
      continue;
    }
    if (number === null) continue;
    if (/^#{1,2}\s/.test(line.trim())) { flush(); continue; }
    if (/^References?:/i.test(line.trim())) { flush(); continue; }
    body.push(line);
  }
  flush();
  return out;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/**
 * Step 3 manual-import workflow. Two modes:
 *  - `shotId` given: assign the first file to that shot (per-frame import).
 *  - otherwise: match each file to a shot by the 4-digit shot number in its
 *    filename (e.g. "0100.png", "shot-0120 final.jpg"); unmatched files are
 *    reported and skipped.
 * Matching files are copied into <boards>/ as shot-NNNN.<ext> and the shot's
 * artwork path is set.
 */
export function importBoards(
  p: Production,
  files: string[],
  emit: EmitFn,
  opts: { shotId?: string } = {}
): Production {
  const all = p.scenes.flatMap((s) => s.shots);
  if (!all.length) throw new Error("No shots yet — ingest a script on the Script page first.");
  const boardsDir = assetPath(p, p.assets.boardsDir);
  fs.mkdirSync(boardsDir, { recursive: true });

  const assign = (shot: ProductionShot, file: string): boolean => {
    const ext = path.extname(file).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      emit(`Skipped ${path.basename(file)} — not a PNG/JPG/WebP image.`, "error");
      return false;
    }
    try {
      const bytes = fs.readFileSync(file);
      const { jpegRel } = writeBoardFrame(p, shot, bytes, ext.slice(1));
      recordGraphImageGen(shot, jpegRel, "", "import");
      hookImageGenToOutput(shot);
      return true;
    } catch (e) {
      emit(`Couldn't import ${path.basename(file)}: ${String(e).slice(0, 120)}`, "error");
      return false;
    }
  };

  let assigned = 0;
  if (opts.shotId) {
    const shot = all.find((s) => s.id === opts.shotId);
    if (!shot) throw new Error("Shot not found.");
    const file = files[0];
    if (!file) return p;
    if (assign(shot, file)) {
      assigned++;
      emit(`Shot ${shot.number}: imported ${path.basename(file)}.`);
    }
  } else {
    const byNumber = new Map(all.map((s) => [s.number, s]));
    for (const file of files) {
      const num = path.basename(file).match(/(\d{4})/)?.[1];
      const shot = num ? byNumber.get(num) : undefined;
      if (!shot) {
        emit(`Skipped ${path.basename(file)} — filename doesn't contain a shot number (name files like "0100.png").`, "error");
        continue;
      }
      if (assign(shot, file)) {
        assigned++;
        emit(`Shot ${shot.number}: imported ${path.basename(file)}.`);
      }
    }
  }

  markBoardsStatus(p);
  const total = all.filter((s) => s.artwork).length;
  emit(
    assigned
      ? `Imported ${assigned} frame(s) — ${total}/${all.length} shots now have boards.`
      : "Nothing was imported.",
    assigned ? "done" : "error"
  );
  return p;
}

/**
 * Step 3 panel drop-target: import one renderer-supplied image (data URL)
 * onto a single shot. Same frame write + history wiring as `importBoards`'
 * per-shot path, but the bytes arrive inline because browser File drops
 * carry no disk path for main to read.
 */
/**
 * Step 3 panel drop-target for images: save a dropped file as a reference
 * image and pipe it into the frame output — the same end state as dragging
 * the image into the node graph (reference node) and wiring it to the
 * output node (board frame). Deliberately NOT the image-generator
 * node/history path (`recordGraphImageGen`): a drop is an explicit
 * reference, not a generation. The stale clip clears, mirroring
 * `pipeRefToOutput`; the frame's generation history is untouched, so it can
 * be re-piped from the graph.
 */
export function importBoardDataUrl(
  p: Production,
  shotId: string,
  fileName: string,
  dataUrl: string,
  emit: EmitFn
): Production {
  const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
  if (!shot) throw new Error("Shot not found.");
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) throw new Error("Not a data-URL image.");
  const comma = dataUrl.indexOf(",");
  if (comma === -1) throw new Error("Not a data-URL image.");
  const mime = dataUrl.slice(5, comma).split(";")[0].toLowerCase();
  const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : null;
  if (!ext) throw new Error("Only PNG/JPG/WebP images can be imported as frames.");
  let bytes: Buffer;
  try {
    bytes = Buffer.from(dataUrl.slice(comma + 1), "base64");
  } catch {
    throw new Error("Couldn't decode the image.");
  }
  if (!bytes.length) throw new Error("The image is empty.");
  const base = path.basename(String(fileName ?? "frame")).trim() || "frame";
  const stem = (path.parse(base).name.trim() || "frame").replace(/\s+/g, " ").slice(0, 60);
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  let rel = `${dir}/${stem}.${ext}`;
  let i = 2;
  while (fs.existsSync(assetPath(p, rel))) {
    rel = `${dir}/${stem} (${i}).${ext}`;
    i++;
  }
  fs.writeFileSync(assetPath(p, rel), bytes);
  mediaFiles.register(p, rel, "image", "imported");
  const refId = `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  p.references = [...(p.references ?? []), { id: refId, name: uniqueReferenceName(p, refId, stem), imagePath: rel, shotIds: [] }];
  // Board frame from the same bytes — mirrors the image branch of
  // `applyGraphRefOutput` (reference piped to output renders the frame).
  const { jpegRel } = writeBoardFrame(p, shot, bytes, ext);
  setShotSelectedOutput(shot, { kind: "ref", refId, media: "still", path: jpegRel });
  placeRefNode(shot, refId);
  markBoardsStatus(p);
  emit(`Shot ${shot.number}: imported ${base} as a reference image piped to the output.`);
  return p;
}

/**
 * Stack a reference node in the node graph's untagged reference column so a
 * programmatically piped ref (`graphOutputSource === "ref"`) actually renders
 * as a node wired to the output. Without a `graphLayout.positions` entry the
 * `e-ref-out` edge dangles — nodes only materialize for `@[name]`-tagged
 * refs or placed ones (see NodeGraphModal's `placedRefIds`). Column metrics
 * mirror the graph's REF_X / REF_COL_TOP / REF_STEP layout.
 */
function placeRefNode(shot: ProductionShot, refId: string): void {
  const key = `ref:${refId}`;
  const positions = { ...(shot.graphLayout?.positions ?? {}) };
  let n = 0;
  for (const k of Object.keys(positions)) if (k.startsWith("ref:") && k !== key) n++;
  positions[key] = { x: 0, y: 116 + n * 128 };
  shot.graphLayout = { ...shot.graphLayout, positions };
}

/**
 * Step 3 panel drop-target for video: save a dropped clip as a reference
 * video and pipe it into the frame output — the same end state as dragging
 * the clip into the node graph (reference node) and wiring it to the output
 * node (videoPath). The stale still frame clears, mirroring
 * `pipeRefToOutput`; the frame's generation history is untouched, so it can
 * be re-piped from the graph.
 */
export function importBoardVideo(
  p: Production,
  shotId: string,
  fileName: string,
  mime: string,
  bytes: Buffer | Uint8Array | ArrayBuffer,
  emit: EmitFn
): Production {
  const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
  if (!shot) throw new Error("Shot not found.");
  if (typeof mime !== "string" || !mime.toLowerCase().startsWith("video/")) {
    throw new Error("Only video files can be dropped as clips.");
  }
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes as Uint8Array);
  if (!buf.length) throw new Error("The video is empty.");
  const base = path.basename(String(fileName || "clip")).trim() || "clip";
  const rel = freeReferencePath(p, base);
  fs.writeFileSync(assetPath(p, rel), buf);
  const name = path.parse(base).name.trim().replace(/\s+/g, " ").slice(0, 60) || "Dropped clip";
  const refId = addClipReference(p, rel, name);
  pipeClipToOutput(shot, refId, rel);
  emit(`Shot ${shot.number}: imported ${base} as a reference video piped to the output.`);
  return p;
}

/**
 * Mograph Suite's "Use in storyboard": a finished export becomes the shot's
 * clip the way a dropped clip does (a reference video piped into the frame
 * output), so Animatic plays it and Assembly takes it. The export is copied
 * into References once: using it again, on this shot or another, pipes the
 * reference the first use made (same file name and size). The reference is
 * named after the video, numbered (".001") when a reference already has that name.
 */
export function pipeVideoFileToShot(p: Production, shotId: string, src: string, name: string, emit: EmitFn): { shotNumber: string; refName: string } {
  const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
  if (!shot) throw new Error("That shot is no longer in the production.");
  const size = fs.statSync(src, { throwIfNoEntry: false });
  if (!size?.isFile()) throw new Error("That export is gone. Export the video again.");
  const base = path.basename(src);
  const sameRel = `${p.assets.referencesDir}/${base}`;
  let ref = (p.references ?? []).find(
    (r) => r.media === "video" && r.mediaPath === sameRel && fs.statSync(assetPath(p, sameRel), { throwIfNoEntry: false })?.size === size.size
  );
  if (!ref) {
    const rel = freeReferencePath(p, base);
    fs.copyFileSync(src, assetPath(p, rel));
    const refId = addClipReference(p, rel, sanitizeReferenceName(name) || "Mograph video");
    ref = (p.references ?? []).find((r) => r.id === refId)!;
  }
  pipeClipToOutput(shot, ref.id, ref.mediaPath!);
  emit(`Shot ${shot.number}: ${ref.name} from Mograph Suite, piped to the output.`);
  return { shotNumber: shot.number, refName: ref.name };
}

/**
 * A suite's "Use as frame for shot" (Image Suite, a Mograph frame, a 3D picture): a picture becomes the shot's frame the way a generated frame does (a new take
 * of the frame generator, with the prompt and model that made it, in the shot's boards folder), and the shot shows it:
 * the output is piped from the frame generator, even when the shot showed a clip or a reference before (they stay in
 * its node graph).
 */
export function pipeImageFileToShot(p: Production, shotId: string, src: string, made: { prompt: string; model: string }, emit: EmitFn): { shotNumber: string } {
  const shot = p.scenes.flatMap((s) => s.shots).find((s) => s.id === shotId);
  if (!shot) throw new Error("That shot is no longer in the production.");
  const ext = path.extname(src).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) throw new Error("Only a PNG, JPG or WebP picture can be a shot's frame.");
  if (!fs.statSync(src, { throwIfNoEntry: false })?.isFile()) throw new Error("The picture's file is gone from the production folder.");
  const { jpegRel } = writeBoardFrame(p, shot, fs.readFileSync(src), ext.slice(1));
  recordGraphImageGen(shot, jpegRel, made.prompt, made.model);
  setShotSelectedOutput(shot, { kind: "imagegen" });
  markBoardsStatus(p);
  emit(`Shot ${shot.number}: ${path.basename(src)} is its frame now.`);
  return { shotNumber: shot.number };
}

/** A free path for `base` in the production's References folder ("name (2).mp4" when taken); the folder is made. */
function freeReferencePath(p: Production, base: string): string {
  const parsed = path.parse(base);
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  let rel = `${dir}/${base}`;
  for (let i = 2; fs.existsSync(assetPath(p, rel)); i++) rel = `${dir}/${parsed.name} (${i})${parsed.ext}`;
  return rel;
}

/** Register a video written at `rel` (in References) and add it as a reference
 *  video: its id. A name another reference has is numbered (".001"). */
function addClipReference(p: Production, rel: string, name: string): string {
  mediaFiles.register(p, rel, "video", "imported");
  queueVideoFilePostProcess(assetPath(p, rel));
  const refId = newRefId();
  p.references = [...(p.references ?? []), { id: refId, name: uniqueReferenceName(p, refId, name), media: "video" as const, mediaPath: rel, shotIds: [] }];
  return refId;
}

/** The picture formats a reference card holds (what the card shows, uploads
 *  take and the references-folder rescan adopts), read from the bytes' own
 *  signature — never from the file's name or its claimed type. */
export function referenceImageKind(bytes: Buffer): "png" | "jpg" | "webp" | "gif" | null {
  const ascii = (from: number, to: number): string => bytes.subarray(from, to).toString("latin1");
  if (bytes.length >= 8 && ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (bytes.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "gif";
  return null;
}

/** A reference's name as a file name Windows accepts: no < > : " / \ | ? *
 *  or control characters, no trailing dot or space, no device name. */
export function referenceFileBase(name: string): string {
  const cleaned = String(name ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, "");
  if (!cleaned) return "reference";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned) ? `${cleaned}_` : cleaned;
}

/** The slice of Electron's `nativeImage` the picture check needs (injected so tests can fake it). */
export type ReferenceImageDecode = (bytes: Buffer) => { isEmpty(): boolean } | null;

/**
 * Put a picture on an EXISTING reference card: the empty card's import and
 * the populated card's replace. The card keeps its id, its place and every
 * other field; only `imagePath` changes (a legacy inline `artwork` goes).
 * The bytes must be a picture the card can show — PNG, JPEG, WebP or GIF by
 * their own signature, and a PNG or JPEG must decode — and the file is named
 * after the card with the characters Windows refuses taken out (a card named
 * `Night? "Kitchen"` once could never take a picture). Any failure throws a
 * message for the user before anything is written or changed. Returns the
 * new path, and the replaced one when nothing else uses it any more (the
 * caller moves it to the project Trash once the save has landed).
 *
 * `reserved` (lower-case paths) are names the new file must not take though
 * nothing is there now: pictures this project's Trash holds were known by
 * them, and an undo brings each back under its own name — two pictures of one
 * card must never share one.
 */
export function setReferenceImage(p: Production, refId: string, bytes: Buffer, decode: ReferenceImageDecode, reserved?: ReadonlySet<string>): { rel: string; replaced?: string } {
  const ref = (p.references ?? []).find((r) => r.id === refId);
  if (!ref) throw new Error("That reference card no longer exists.");
  if (ref.media === "video" || ref.media === "audio") throw new Error(`"${ref.name}" holds a ${ref.media} file, not a picture.`);
  if (!bytes.length) throw new Error("That file is empty.");
  const kind = referenceImageKind(bytes);
  if (!kind) throw new Error("That file isn't a picture Cascade can use. Pick a PNG, JPEG, WebP or GIF image.");
  if (kind === "png" || kind === "jpg") {
    let decoded = false;
    try {
      const image = decode(bytes);
      decoded = !!image && !image.isEmpty();
    } catch {
      decoded = false;
    }
    if (!decoded) throw new Error(`That ${kind === "png" ? "PNG" : "JPEG"} file is damaged and can't be shown.`);
  }
  const dir = p.assets.referencesDir;
  fs.mkdirSync(assetPath(p, dir), { recursive: true });
  const base = referenceFileBase(ref.name);
  let rel = `${dir}/${base}.${kind}`;
  for (let i = 2; fs.existsSync(assetPath(p, rel)) || reserved?.has(rel.toLowerCase()); i++) rel = `${dir}/${base} (${i}).${kind}`;
  // Only a file that is there BEFORE the new one is written was replaced. A
  // card whose stored file is missing (`DSC_0001.JPG`) can be given its new
  // picture under that very name in other case, and on a disk that ignores
  // case the old path then leads to the new picture: that is not the old one.
  const previous = ref.imagePath && fs.existsSync(assetPath(p, ref.imagePath)) ? ref.imagePath : undefined;
  fs.writeFileSync(assetPath(p, rel), bytes);
  p.references = (p.references ?? []).map((r) => {
    if (r.id !== refId) return r;
    const { artwork: _legacyInline, ...rest } = r;
    return { ...rest, imagePath: rel };
  });
  const replaced = previous && previous !== rel && !productionMediaRefs(p).includes(previous) ? previous : undefined;
  return replaced ? { rel, replaced } : { rel };
}

/** Pipe a reference video into the shot's output, its node placed in the graph. */
function pipeClipToOutput(shot: ProductionShot, refId: string, rel: string): void {
  setShotSelectedOutput(shot, { kind: "ref", refId, media: "clip", path: rel });
  placeRefNode(shot, refId);
}

/** Every document whose prompts and wiring can cite a reference: the shots,
 *  then each shot sequence's canvas (`seq.graph`, the same shape). */
function promptHolders(p: Production): ProductionShot[] {
  return [
    ...p.scenes.flatMap((s) => s.shots),
    ...(p.shotSequences ?? []).flatMap((s) => (s.graph ? [s.graph] : [])),
  ];
}

/** A sequence canvas's own prompt stores: its timeline rows and the parked
 *  prompt mode (Magic / Scene References). `text` maps every prompt; with
 *  `dropRefId` the parked mode's wire and plain id for that reference go too
 *  (a parked wire would otherwise re-create the node when its mode shows). */
function mapSequencePrompts(gs: SequenceGraphData, text: (t: string) => string, dropRefId?: string): SequenceGraphData {
  const slot = (s: SequencePromptSlot | undefined): SequencePromptSlot | undefined => {
    if (!s) return s;
    const refIds = dropRefId ? s.refIds?.filter((id) => id !== dropRefId) : s.refIds;
    const { refIds: _old, ...rest } = s;
    return {
      ...rest,
      prompt: typeof s.prompt === "string" ? text(s.prompt) : s.prompt,
      // The deleted reference's place is left empty ("") so the chips
      // after it keep their places when the mode shows again.
      wires: dropRefId ? (s.wires ?? []).map((w) => (w === `ref:${dropRefId}` ? "" : w)) : s.wires,
      ...(refIds?.length ? { refIds } : {}),
    };
  };
  return {
    ...gs,
    ...(gs.segments ? { segments: gs.segments.map((seg) => (typeof seg.prompt === "string" ? { ...seg, prompt: text(seg.prompt) } : seg)) } : {}),
    ...(gs.parked ? { parked: { ...(gs.parked.scenes ? { scenes: slot(gs.parked.scenes) } : {}), ...(gs.parked.magic ? { magic: slot(gs.parked.magic) } : {}) } } : {}),
  };
}

/**
 * Step 2 Design-page delete: remove a custom reference entirely — JSON entry,
 * on-disk files, and every node + connection it had across all shots and
 * shot sequences (a sequence's timeline rows and parked prompt mode too). The
 * output pipe unbinds (a piped clip pointed at the deleted file and can't
 * survive; a piped still moves into frame history so it stops showing but
 * stays recoverable), video
 * and edit-video sources fall back, extra ref inputs / tween keyframes drop
 * (blocks re-derive with histories surviving the pair match), edit-node
 * sources clear, per-shot attach lists filter, `@[name]` tags strip from
 * every prompt store, and the canvas placement is forgotten so no dangling
 * node or `e-ref-out` edge renders. The write-side `syncTweenBlocks` guard
 * runs as belt-and-braces.
 */
export function deleteReference(p: Production, refId: string, emit: EmitFn, disposeFiles?: (ref: CustomRef) => void): Production {
  const ref = (p.references ?? []).find((r) => r.id === refId);
  if (!ref) throw new Error("Reference not found.");
  const name = ref.name;
  p.references = (p.references ?? []).filter((r) => r.id !== refId);
  // The project Trash (`reference-trash.ts`) moves the files itself and
  // passes `disposeFiles`; without it they go to the session's undo trash.
  if (disposeFiles) disposeFiles(ref);
  else for (const rel of [ref.imagePath, ref.mediaPath]) {
    if (typeof rel !== "string" || !rel) continue;
    try {
      mediaFiles.trashFile(p, rel, undoTrashDir(p)); // undo-recoverable (session trash, not unlink)
    } catch {
      /* missing file is already gone */
    }
  }
  const strip = (text: string): string => removeRefTag(text, name);
  // Shots, and each shot sequence's canvas (the same document shape).
  for (const shot of promptHolders(p)) {
    if (shot.graphSequence) shot.graphSequence = mapSequencePrompts(shot.graphSequence, strip, refId);
    if (shot.graphOutputSource === "ref" && shot.graphOutputRefId === refId) {
      shot.graphOutputSource = undefined;
      shot.graphOutputRefId = undefined;
      // Mirror unpipeOutput: the rendered output belonged to the deleted
      // node, so it can't stay active. The still moves into frame history
      // (recoverable via Make Primary, files untouched); the clip pointed
      // at the deleted file and is dropped below.
      if (shot.artwork) {
        shot.artworkHistory = [shot.artwork, ...(shot.artworkHistory ?? [])]
          .filter((v, i, a): v is string => !!v && a.indexOf(v) === i)
          .slice(0, BOARD_HISTORY_CAP);
        shot.artwork = undefined;
      }
    }
    if (typeof ref.mediaPath === "string" && ref.mediaPath && shot.videoPath === ref.mediaPath) {
      shot.videoPath = undefined;
    }
    if (shot.graphVideoSourceRefId === refId) shot.graphVideoSourceRefId = undefined;
    if (shot.graphVideoRefIds?.includes(refId)) {
      shot.graphVideoRefIds = shot.graphVideoRefIds.filter((id) => id !== refId);
    }
    if (shot.graphTweenRefIds?.includes(refId)) {
      const ids = shot.graphTweenRefIds.filter((id) => id !== refId);
      shot.graphTweenRefIds = ids;
      shot.graphTweenBlocks = deriveTweenBlocks(ids, Array.isArray(shot.graphTweenBlocks) ? shot.graphTweenBlocks : []);
    }
    if (Array.isArray(shot.graphEditNodes)) {
      shot.graphEditNodes = shot.graphEditNodes.map((n) => {
        const prompt = typeof n.prompt === "string" ? strip(n.prompt) : n.prompt;
        const source = n.source?.kind === "ref" && n.source.refId === refId ? undefined : n.source;
        return prompt !== n.prompt || source !== n.source ? { ...n, prompt, source } : n;
      });
    }
    if (Array.isArray(shot.graphVideoNodes)) {
      shot.graphVideoNodes = shot.graphVideoNodes.map((n) => {
        const prompt = typeof n.prompt === "string" ? strip(n.prompt) : n.prompt;
        const source = n.source?.kind === "ref" && n.source.refId === refId ? undefined : n.source;
        const refIds = n.refIds?.includes(refId) ? n.refIds.filter((id) => id !== refId) : n.refIds;
        return prompt !== n.prompt || source !== n.source || refIds !== n.refIds ? { ...n, prompt, source, refIds } : n;
      });
    }
    if (shot.graphEditSourceRefId === refId) shot.graphEditSourceRefId = undefined;
    if (shot.refIds?.includes(refId)) shot.refIds = shot.refIds.filter((id) => id !== refId);
    if (shot.refExcluded?.includes(refId)) shot.refExcluded = shot.refExcluded.filter((id) => id !== refId);
    if (shot.refPromptOverrides && refId in shot.refPromptOverrides) {
      const { [refId]: _drop, ...rest } = shot.refPromptOverrides;
      shot.refPromptOverrides = rest;
    }
    if (typeof shot.prompt === "string") shot.prompt = strip(shot.prompt);
    if (typeof shot.graphVideoPrompt === "string") shot.graphVideoPrompt = strip(shot.graphVideoPrompt);
    if (typeof shot.graphEditPrompt === "string") shot.graphEditPrompt = strip(shot.graphEditPrompt);
    const posKey = `ref:${refId}`;
    if (shot.graphLayout?.positions?.[posKey]) {
      const { [posKey]: _dropPos, ...rest } = shot.graphLayout.positions;
      shot.graphLayout = { ...shot.graphLayout, positions: rest };
    }
    if (shot.graphLayout?.sizes?.[posKey]) {
      const { [posKey]: _dropSize, ...rest } = shot.graphLayout.sizes;
      shot.graphLayout = { ...shot.graphLayout, sizes: rest };
    }
  }
  if (p.magicPrompts) {
    for (const [key, value] of Object.entries(p.magicPrompts)) {
      if (typeof value === "string") p.magicPrompts[key] = strip(value);
    }
  }
  for (const shot of p.scenes.flatMap((s) => s.shots)) syncTweenBlocks(p, shot);
  emit(`Deleted reference "${name}".`);
  return p;
}

/**
 * Resolve a wanted name against the production's other references: a name
 * another reference already owns is numbered ("Hero" → "Hero.001", then
 * "Hero.002", …; see `collisionFreeRefName`, the one rule main and the page
 * share) so two references can never share a name. Matching is
 * case-insensitive and ignores the reference being named (`refId`).
 */
export function uniqueReferenceName(p: Production, refId: string, base: string): string {
  return collisionFreeRefName((p.references ?? []).filter((r) => r.id !== refId).map((r) => r.name), base);
}

/**
 * Step 2 Design-page rename: change a custom reference's name and rewrite every
 * `@[oldName]` tag across the prompt stores that can cite it (composer, video,
 * edit, edit-video, each edit node, tween action blocks, magic prompts). Tag
 * resolution — and therefore every reference node and its edges — is name-based
 * (NodeGraphModal's `unionTagged`), so without the rewrite a rename would leave
 * the old tag dangling and the reference's node "missing" (disconnected).
 * Node/connection identity is id-based, so canvas placement is untouched.
 */
/** Apply a text transform across all prompt stores that can cite a
 *  reference (composer, video, edit, edit-video, edit nodes, tween blocks,
 *  magic prompts). Shared by rename, alias assignment, and dismissal. */
function mapPromptStores(p: Production, rename: (text: string) => string, shots: ProductionShot[] = promptHolders(p)): void {
  for (const shot of shots) {
    if (shot.graphSequence) shot.graphSequence = mapSequencePrompts(shot.graphSequence, rename);
    if (Array.isArray(shot.graphEditNodes)) {
      shot.graphEditNodes = shot.graphEditNodes.map((n) => {
        if (typeof n.prompt === "string" && n.prompt.includes("@[")) {
          const prompt = rename(n.prompt);
          if (prompt !== n.prompt) return { ...n, prompt };
        }
        return n;
      });
    }
    if (Array.isArray(shot.graphVideoNodes)) {
      shot.graphVideoNodes = shot.graphVideoNodes.map((n) => {
        if (typeof n.prompt === "string" && n.prompt.includes("@[")) {
          const prompt = rename(n.prompt);
          if (prompt !== n.prompt) return { ...n, prompt };
        }
        return n;
      });
    }
    if (typeof shot.prompt === "string") shot.prompt = rename(shot.prompt);
    if (typeof shot.graphVideoPrompt === "string") shot.graphVideoPrompt = rename(shot.graphVideoPrompt);
    if (typeof shot.graphEditPrompt === "string") shot.graphEditPrompt = rename(shot.graphEditPrompt);
    if (Array.isArray(shot.graphTweenBlocks)) {
      shot.graphTweenBlocks = shot.graphTweenBlocks.map((b) => {
        if (typeof b.prompt === "string" && b.prompt.includes("@[")) {
          const prompt = rename(b.prompt);
          if (prompt !== b.prompt) return { ...b, prompt };
        }
        return b;
      });
    }
  }
  if (p.magicPrompts) {
    for (const [key, value] of Object.entries(p.magicPrompts)) {
      if (typeof value === "string") p.magicPrompts[key] = rename(value);
    }
  }
}

/** The names of the project's characters and products. A tag finds one of
 *  them before a reference of the same name, so a rename never takes such a
 *  name from the reference that has it (`planReferenceRenames`, `fixed`). */
export function castNames(p: Pick<Production, "characters" | "products">): string[] {
  return [...(p.characters ?? []), ...(p.products ?? [])].map((e) => e?.name).filter((n): n is string => typeof n === "string" && !!n.trim());
}

/** Rewrite every `@[from]` tag to `@[to]` across all prompt stores. */
function rewriteRefTagEverywhere(p: Production, from: string, to: string): void {
  mapPromptStores(p, (text) => renameRefTag(text, from, to));
}

/**
 * The Design page's rename of one reference (a tile's name field, a node's):
 * the name as typed, settled by `planReferenceRenames`, the plan a bulk
 * rename uses. A name another reference of the same family holds is taken
 * from it, and that reference is numbered to make room ("Hero.001" renamed to
 * "Hero": the old "Hero" becomes "Hero.001"), as Blender does; any other name
 * in use numbers this one ("Villain" renamed to "Hero" becomes "Hero.001").
 * Both changes are one step in the document, so no two references ever share
 * a name, and everything bound by name follows (`applyReferenceRenames`).
 */
export function renameReference(p: Production, refId: string, newName: string, emit: EmitFn): Production {
  const refs = p.references ?? [];
  const ref = refs.find((r) => r.id === refId);
  if (!ref) throw new Error("Reference not found.");
  if (!newName.trim()) throw new Error("Reference name can't be empty.");
  const changed = planReferenceRenames(refs, [{ id: refId, name: newName }], { asTyped: true, fixed: castNames(p) }).filter((c) => c.from !== c.to);
  if (!changed.length) {
    // Asked for another name and kept its own: the name is a character's or a
    // product's, and the reference that has it stays with it (`castNames`).
    const asked = newName.trim();
    if (refLookupKey(asked) !== refLookupKey(ref.name)) {
      const whose = (p.characters ?? []).some((c) => refLookupKey(c.name ?? "") === refLookupKey(asked)) ? "a character" : "a product";
      const holder = refs.find((r) => r.id !== refId && refLookupKey(r.name) === refLookupKey(asked));
      emit(`Reference "${ref.name}" keeps its name: "${asked}" is the name of ${whose}, and the reference called "${holder?.name ?? asked}" stays with it.`);
    }
    return p;
  }
  applyReferenceRenames(p, changed);
  const [own, ...room] = [...changed.filter((c) => c.id === refId), ...changed.filter((c) => c.id !== refId)];
  const said = (c: PlannedRename): string => `"${c.from}" to "${c.to}"`;
  // A rename that asked for the name it has, with a twin of that name in the
  // list, only moves the twin.
  if (own?.id !== refId) emit(`Renamed reference ${said(own)}: "${own.from}" is another reference's name.`);
  else emit(`Renamed reference ${said(own)}.${room.map((c) => ` The reference that was called "${c.from}" is now "${c.to}".`).join("")}`);
  return p;
}

/**
 * Rename several references in one step, to the names `planReferenceRenames`
 * gives (the same plan the dialog previews, so what it showed is what happens). Nothing changes unless every one can
 * be renamed (each id is a reference, each name is usable). Returns what
 * changed, a reference that only made room for another included; the caller
 * saves `p` once (one undo step).
 */
export function renameReferences(p: Production, renames: ReadonlyArray<{ id: string; name: string }>, emit: EmitFn): Array<{ id: string; from: string; to: string }> {
  const refs = p.references ?? [];
  for (const r of renames) {
    const ref = refs.find((x) => x.id === r.id);
    if (!ref) throw new Error("Reference not found.");
    const problem = referenceNameError(r.name ?? "");
    if (problem) throw new Error(`"${ref.name}" can't be renamed: ${problem}`);
  }
  const changed = planReferenceRenames(refs, renames, { fixed: castNames(p) }).filter((c) => c.from !== c.to);
  if (!changed.length) return [];
  applyReferenceRenames(p, changed);
  emit(`Renamed ${changed.length} reference${changed.length === 1 ? "" : "s"}: ${changed.map((c) => `"${c.from}" → "${c.to}"`).join(", ")}.`);
  return changed.map(({ id, from, to: name }) => ({ id, from, to: name }));
}

/**
 * Give references new names, all in one step: the one place a reference's
 * name changes (a single rename, a bulk rename, the `_dup` migration). The
 * names must already be settled so that no two references end with the same
 * one (`planReferenceRenames`). Ids, order, files, categories and wiring are
 * not touched: only the name, and what is bound by it. All the `@[name]`
 * tags are rewritten together, so names that trade places stay with their own
 * reference. Each reference keeps its old name as an alias (stale or outside
 * prompts citing `@[oldName]` still find it), except where another reference
 * now goes by that name.
 */
function applyReferenceRenames(p: Production, changed: ReadonlyArray<{ id: string; from: string; to: string }>): void {
  const refs = p.references ?? [];
  const to = new Map(changed.map((c) => [c.id, c.to]));
  const namesAfter = new Set(refs.map((r) => refLookupKey(to.get(r.id) ?? r.name ?? "")));
  p.references = refs.map((r) => {
    const name = to.get(r.id);
    if (name === undefined) return r;
    const kept = namesAfter.has(refLookupKey(r.name ?? "")) ? (r.aliases ?? []) : [...(r.aliases ?? []), r.name];
    const aliases = sanitizeAliases(kept, name);
    return { ...r, name, aliases: aliases.length ? aliases : undefined };
  });
  // A tag that already finds the new name (it differs in letter case or spacing only) is left as typed, as a single rename leaves it.
  const tags = new Map(changed.filter((c) => refLookupKey(c.from) !== refLookupKey(c.to)).map((c) => [refLookupKey(c.from), c.to]));
  const retag = (text: string): string => renameRefTags(text, tags);
  // A name can pass to another reference in the same step ("Hero.001" taking
  // "Hero" from its holder, "Hero 1" and "Hero 2" trading places), and a name
  // beats an alias, so the old name kept as an alias cannot be what keeps a
  // prompt pointing at its reference: every prompt the project holds follows
  // the rename. That is the shots and sequences, the shots set aside as
  // outdated (one can be restored), the prompts stashed for a re-read of the
  // script, the style text, character and style text, and the Story Bible,
  // which binds by plain name.
  mapPromptStores(p, retag, [...promptHolders(p), ...(p.outdatedShots ?? [])]);
  if (p.promptOverrides && typeof p.promptOverrides === "object") {
    p.promptOverrides = Object.fromEntries(Object.entries(p.promptOverrides).map(([number, text]) => [number, typeof text === "string" ? retag(text) : text]));
  }
  if (typeof p.visualStyle === "string") p.visualStyle = retag(p.visualStyle);
  p.characters = (p.characters ?? []).map((c) => {
    const key = typeof c.key === "string" ? retag(c.key) : c.key;
    const description = typeof c.builder?.description === "string" ? retag(c.builder.description) : undefined;
    if (key === c.key && (description === undefined || description === c.builder?.description)) return c;
    return { ...c, key, ...(c.builder && description !== undefined ? { builder: { ...c.builder, description } } : {}) };
  });
  p.styles = (p.styles ?? []).map((s) => {
    const prompt = typeof s.prompt === "string" ? retag(s.prompt) : s.prompt;
    return prompt === s.prompt ? s : { ...s, prompt };
  });
  if (p.magicBible) {
    const named = new Map(changed.map((c) => [refLookupKey(c.from), c.to]));
    const rename = (name: string): string => (typeof name === "string" ? named.get(refLookupKey(name)) ?? name : name);
    const unique = (names: string[]): string[] => names.filter((n, i) => names.indexOf(n) === i);
    p.magicBible = {
      ...p.magicBible,
      entities: (p.magicBible.entities ?? []).map((e) => ({
        ...e,
        ...(e.refName !== undefined ? { refName: rename(e.refName) } : {}),
        ...(Array.isArray(e.refNames) ? { refNames: unique(e.refNames.map(rename)) } : {}),
      })),
      shotPlans: (p.magicBible.shotPlans ?? []).map((sp) => (Array.isArray(sp.mustCite) ? { ...sp, mustCite: unique(sp.mustCite.map(rename)) } : sp)),
    };
  }
}

/**
 * One-time upgrade of names the rule before 2026-12-17 made: "Hero_dup" and
 * "Hero_dup_dup" become what today's rule gives a second and third "Hero"
 * ("Hero.001", "Hero.002"; plain "Hero" when nothing goes by that name any
 * more). Each is a rename like any other (`applyReferenceRenames`): the
 * reference keeps its id, card, category, files and wiring, the prompts that
 * cited `@[Hero_dup]` cite the new name, and the old name stays as an alias
 * for anything outside the project that still says it. A new name is never
 * one that a reference, character or product already answers to (name or
 * alias), so the upgrade itself cannot make two names meet or move a tag to
 * another reference. Returns what was renamed.
 */
export function upgradeLegacyDupNames(p: Production): Array<{ id: string; from: string; to: string }> {
  const refs = p.references ?? [];
  const legacy = refs.filter((r) => typeof r.name === "string" && legacyDupBase(r.name) !== null);
  if (!legacy.length) return [];
  const upgrading = new Set(legacy.map((r) => r.id));
  const spoken = (pool: ReadonlyArray<{ name: string; aliases?: string[] }>): string[] => pool.flatMap((e) => [e.name, ...(e.aliases ?? [])]);
  const taken = new Set(
    [...spoken(p.characters ?? []), ...spoken(p.products ?? []), ...spoken(refs.filter((r) => !upgrading.has(r.id))), ...legacy.flatMap((r) => r.aliases ?? [])]
      .filter((n): n is string => typeof n === "string")
      .map(refLookupKey),
  );
  const changed: Array<{ id: string; from: string; to: string }> = [];
  for (const r of legacy) {
    const name = collisionFreeRefName(taken, legacyDupBase(r.name)!);
    taken.add(refLookupKey(name));
    changed.push({ id: r.id, from: r.name, to: name });
  }
  // A video's 720p copy is found by its source's name: it is renamed with it.
  changed.push(...copiesThatFollow(refs, changed, taken).map(({ id, from, to }) => ({ id, from, to })));
  applyReferenceRenames(p, changed);
  return changed;
}

/**
 * Magic Prompt reconciliation: slot the user's reference where prompts cite
 * a different (script/model) name. Saves `citedName` as an alias on the
 * chosen character/product/custom reference AND rewrites existing
 * `@[citedName]` tags to the canonical `@[Name]` everywhere, so prompts,
 * graph nodes, and future generations all speak the user's name. A name
 * another reference already owns is refused — silent mis-binding is worse
 * than an unresolved tag.
 */
export function assignReferenceAlias(p: Production, citedName: string, refId: string, emit: EmitFn): Production {
  const cited = sanitizeReferenceName(citedName ?? "");
  if (!cited) throw new Error("The cited name is empty.");
  const pools: { kind: string; entries: { id: string; name: string; aliases?: string[] }[]; apply: (next: { id: string; name: string; aliases?: string[] }[]) => void }[] = [
    { kind: "character", entries: p.characters ?? [], apply: (n) => { p.characters = n as Production["characters"]; } },
    { kind: "product", entries: p.products ?? [], apply: (n) => { p.products = n as Production["products"]; } },
    { kind: "reference", entries: p.references ?? [], apply: (n) => { p.references = n as Production["references"]; } },
  ];
  const pool = pools.find((pl) => pl.entries.some((e) => e.id === refId));
  const target = pool?.entries.find((e) => e.id === refId);
  if (!pool || !target) throw new Error("Reference not found.");
  if (refLookupKey(target.name) === refLookupKey(cited)) return p;
  const allRefs = pools.flatMap((pl) => pl.entries);
  const conflict = refAliasConflict(allRefs, refId, cited);
  if (conflict) throw new Error(`"@[${cited}]" already belongs to ${conflict} — pick a different reference or rename that one first.`);
  const aliases = sanitizeAliases([...(target.aliases ?? []), cited], target.name);
  pool.apply(pool.entries.map((e) => (e.id === refId ? { ...e, aliases } : e)));
  rewriteRefTagEverywhere(p, cited, target.name);
  // Bind matching bible entities + clear any dismissal of this name.
  if (p.magicBible) {
    const key = refLookupKey(cited);
    for (const e of p.magicBible.entities) {
      if (!e.refName && (refLookupKey(e.name) === key || (e.aliases ?? []).some((a) => refLookupKey(a) === key))) e.refName = target.name;
    }
  }
  if (p.magicDismissedRefs?.length) {
    p.magicDismissedRefs = p.magicDismissedRefs.filter((n) => refLookupKey(n) !== refLookupKey(cited));
  }
  emit(`Magic Prompt: @[${cited}] now uses your reference @[${target.name}] (saved as an alias).`);
  return p;
}

/**
 * Magic Prompt reconciliation, dismiss path: the cited name is NOT a
 * reference. Its tags become the plain noun text everywhere and the name is
 * remembered so the queue never asks about it again.
 */
export function dismissCitedRefName(p: Production, citedName: string, emit: EmitFn): Production {
  const cited = sanitizeReferenceName(citedName ?? "");
  if (!cited) throw new Error("The cited name is empty.");
  mapPromptStores(p, (text) => text.replace(refTagPattern(cited), cited));
  const key = cited.toLowerCase();
  p.magicDismissedRefs = [...new Set([...(p.magicDismissedRefs ?? []), key])];
  emit(`Magic Prompt: @[${cited}] dismissed — treated as plain text, not a reference.`);
  return p;
}

/**
 * Scan <boards>/import/ for images named by shot number and import them.
 * Returns the matched files (so callers can report); the heavy lifting is
 * importBoards'.
 */
export function scanBoardImportFolder(p: Production): string[] {
  let dir: string;
  try {
    dir = assetPath(p, `${p.assets.boardsDir}/import`);
  } catch {
    return [];
  }
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => IMAGE_EXTS.has(path.extname(n).toLowerCase()))
    .map((n) => path.join(dir, n));
}

/** Step 4 prompt: assign durations for the animatic. Transitions are always cuts. */
function animaticPrompt(shots: ProductionShot[]): { role: "user"; content: string } {
  const list = shots
    .map((s) => `${s.number} | audio: ${s.audio.slice(0, 120) || "(none)"} | visual: ${s.visual.slice(0, 120)}`)
    .join("\n");
  return {
    role: "user",
    content:
      "You are timing an animatic (storyboard slideshow) for an animated production.\n" +
      "For each shot below, assign:\n" +
      '- "durationSec": seconds on screen. Dialogue shots ≈ words ÷ 2.5 + 1.5s beat; pure-visual/SFX shots 2–4s. Keep between 1.5 and 12.\n' +
      "All cuts are hard cuts; do not include any transition field.\n\n" +
      'Reply with JSON only: { "timing": [ { "number": "0100", "durationSec": 4.5 } ] }\n\n' +
      "SHOTS:\n" + list,
  };
}

/**
 * Step 4 — one bounded LLM call assigns per-shot duration. Unmatched shots
 * keep a 3s default so the timeline is always complete. Also writes
 * out/animatic.md as the human-readable plan.
 */
export async function planAnimatic(
  p: Production,
  apiKey: string,
  model: string,
  emit: EmitFn,
  baseUrl?: string
): Promise<Production> {
  const shots = p.scenes.flatMap((s) => s.shots).filter((s) => !s.disabled);
  if (!shots.length) throw new Error("No shots yet — ingest a script on the Script page first.");
  emit(`Timing ${shots.length} shot(s) (model: ${model})…`);
  const gab = new ChatClient(apiKey, baseUrl);
  const { text } = await gab.completeOnce(
    model,
    [
      { role: "system", content: "You are a precise animatic timing assistant. Reply with JSON only — no prose, no markdown fences." },
      animaticPrompt(shots),
    ],
    4000
  );
  let timed = 0;
  try {
    const parsed = parseJsonLooseObject(text);
    const timing = parsed?.timing;
    const byNumber = new Map(shots.map((s) => [s.number, s]));
    for (const t of Array.isArray(timing) ? (timing as Array<{ number?: unknown; durationSec?: unknown }>) : []) {
      const num = typeof t?.number === "string" ? t.number.padStart(4, "0") : typeof t?.number === "number" ? String(t.number).padStart(4, "0") : "";
      const shot = byNumber.get(num);
      if (!shot) continue;
      const dur = Number(t.durationSec);
      shot.durationSec = Number.isFinite(dur) ? Math.max(1.5, Math.min(dur, 12)) : 3;
      timed++;
    }
  } catch {
    emit("Couldn't parse the timing reply — applying defaults.", "error");
  }
  // Guarantee a complete timeline even if the model missed shots.
  for (const s of shots) s.durationSec ??= 3;
  const total = shots.reduce((n, s) => n + (s.durationSec ?? 3), 0);
  emit(`Timed ${timed}/${shots.length} shots via the model; total runtime ≈ ${formatRuntime(total)}.`);

  // Human-readable plan artifact.
  const md = animaticMarkdown(p);
  const mdPath = assetPath(p, `${p.assets.outDir}/animatic.md`);
  fs.mkdirSync(path.dirname(mdPath), { recursive: true });
  fs.writeFileSync(mdPath, md, "utf8");
  emit(`Wrote ${p.assets.outDir}/animatic.md.`);

  p.status[4] = "done";
  emit(`Animatic planned — timed at ≈ ${formatRuntime(total)}.`, "done");
  return p;
}

/** mm:ss runtime label. */
export function formatRuntime(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = Math.round(totalSec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Step 4 artifact: the timing plan as markdown. Disabled shots are omitted
 *  (they play nowhere in the animatic). */
export function animaticMarkdown(p: Production): string {
  const lines: string[] = [`# ${p.meta.name} — Animatic Plan`, ""];
  let total = 0;
  for (const scene of p.scenes) {
    lines.push(`## Scene ${scene.number} — ${scene.title}`, "");
    lines.push("| Shot | Duration | Audio | Visual |", "|------|----------|-------|--------|");
    for (const shot of scene.shots) {
      if (shot.disabled) continue;
      const d = shot.durationSec ?? 3;
      total += d;
      const a = shot.audio.replace(/\|/g, "\\|").replace(/\n/g, " ");
      const v = shot.visual.replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${shot.number} | ${d.toFixed(1)}s | ${a} | ${v} |`);
    }
    lines.push("");
  }
  lines.push(`**Total runtime: ${formatRuntime(total)}**`, "");
  return lines.join("\n");
}

/**
 * Step 1 — ingest a script into scenes/shots. Mutates and returns the
 * production; the caller persists it.
 */
export async function ingestScript(
  p: Production,
  source: string,
  apiKey: string,
  model: string,
  emit: EmitFn,
  baseUrl?: string
): Promise<Production> {
  const label = isGoogleDocUrl(source) ? "Google Doc" : path.basename(source);
  emit(`Extracting text from ${label}…`);
  const { text, format } = await extractScriptText(source);
  if (!text) throw new Error("No text could be extracted from that source.");
  emit(`Extracted ${text.length.toLocaleString()} characters (${format}).`);

  let scriptText = text;
  if (scriptText.length > MAX_SCRIPT_CHARS) {
    scriptText = scriptText.slice(0, MAX_SCRIPT_CHARS);
    emit(`Script is long — sending the first ${MAX_SCRIPT_CHARS.toLocaleString()} characters only.`, "error");
  }

  emit(`Breaking into scenes and shots (model: ${model})…`);
  const gab = new ChatClient(apiKey, baseUrl);
  const { text: reply } = await gab.completeOnce(model, [systemMessage(), breakdownPrompt(scriptText)], 8000);
  let parsed = parseBreakdownJson(reply);
  let scenes = normalizeScenes(parsed);

  // Deterministic coverage check: the prompt alone cannot be trusted to use
  // every script sentence, so verify it in code. On any miss, retry the
  // breakdown ONCE with the dropped lines called out, adopting the retry
  // only when it strictly improves coverage; whatever remains missing is
  // surfaced as a warning below. Never blocks ingest.
  let coverage = checkBreakdownCoverage(scriptText, scenes);
  if (coverage.missing.length) {
    emit(`Coverage check: ${coverage.missing.length} script line(s) missing from the breakdown — retrying once…`);
    try {
      const { text: retryReply } = await gab.completeOnce(model, [systemMessage(), breakdownPrompt(scriptText, coverage.missing)], 8000);
      const retryParsed = parseBreakdownJson(retryReply);
      const retryScenes = normalizeScenes(retryParsed);
      const retryCoverage = checkBreakdownCoverage(scriptText, retryScenes);
      if (retryScenes.some((s) => s.shots.length) && retryCoverage.missing.length < coverage.missing.length) {
        parsed = retryParsed;
        scenes = retryScenes;
        coverage = retryCoverage;
      }
    } catch {
      // A failed retry keeps the first breakdown; the warning below names
      // what is still missing.
    }
  }
  if (coverage.missing.length) {
    const named = coverage.missing.slice(0, 20).map((line) => `"${line}"`).join(" ");
    const rest = coverage.missing.length > 20 ? ` (+${coverage.missing.length - 20} more)` : "";
    emit(
      `Coverage warning: the breakdown dropped ${coverage.missing.length} script line(s) — check the shot list and add them back: ${named}${rest}`,
      "error",
    );
  }
  const shotCount = scenes.reduce((n, s) => n + s.shots.length, 0);
  if (!shotCount) throw new Error("The breakdown came back with no shots — check the script and retry.");
  emit(`Parsed ${scenes.length} scene(s), ${shotCount} shot(s).`);

  // Keep discoveries separate so ingest never silently creates active references.
  p.suggestedReferences = suggestedReferences(parsed.characters, parsed.products);
  if (p.suggestedReferences.length) emit(`Found ${p.suggestedReferences.length} suggested character/prop reference(s).`);

  // Preserve manually edited board prompts across re-ingestion. The old shot
  // list is about to be replaced, so stash each manually edited prompt keyed
  // by its shot number first; freshly numbered shots that land on a stashed
  // number get their manual prompt back below.
  const overrides: Record<string, string> = { ...(p.promptOverrides ?? {}) };
  for (const s of p.scenes.flatMap((sc) => sc.shots)) {
    if (s.promptManual && s.prompt?.trim()) overrides[s.number] = s.prompt.trim();
    else delete overrides[s.number];
  }
  p.promptOverrides = overrides;

  // Write the two-column markdown artifact inside the production folder.
  const md = scriptMarkdown(p.meta.name, scenes);
  const mdPath = assetPath(p, p.assets.scriptMd);
  fs.mkdirSync(path.dirname(mdPath), { recursive: true });
  fs.writeFileSync(mdPath, md, "utf8");
  emit(`Wrote ${p.assets.scriptMd} to the production folder.`);

  // Preserve the previous breakdown instead of overwriting it: every old panel
  // moves to the trailing outdated section with its board folder relocated to
  // boards/outdated/<id>/ (so the freshly numbered shots can't collide with it).
  const previousShots = p.scenes.flatMap((sc) => sc.shots);
  if (previousShots.length) {
    const archived = archiveShotsToOutdated(p, previousShots);
    emit(`Kept ${archived} previous panel(s) as outdated.`);
  }
  p.scenes = scenes;
  // Restore manual prompts onto shots whose number matches a stashed override.
  let restored = 0;
  for (const s of p.scenes.flatMap((sc) => sc.shots)) {
    const manual = overrides[s.number];
    if (manual) {
      s.prompt = manual;
      s.promptManual = true;
      restored++;
    }
  }
  if (restored) emit(`Kept ${restored} manually edited prompt(s) from the previous breakdown.`);
  p.status[1] = "done";
  // Persist the source itself (URL or file path), not the display label, so
  // Step 1 can refill the input and re-ingest with one click.
  p.scriptSource = source;
  emit(`Script ingested — ${shotCount} shots, numbered ${scenes[0].shots[0].number}–${scenes[scenes.length - 1].shots.slice(-1)[0].number}.`, "done");
  return p;
}

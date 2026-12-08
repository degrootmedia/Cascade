/**
 * A refinement loop's goal pictures (2026-12-08): pictures of what the result should look like, sent with every
 * revision and every judge call. The page names them (a production reference by name, or a picture saved in the
 * production's folder by its path); main finds the files, and Start copies them into the loop's own folder
 * (`<loop>/goal/`), so a resume, a Continue or a reference deleted meanwhile keeps them.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Attachment } from "@core";
import { MODEL3D_PICTURES } from "../../shared/model3d.js";
import { REFINE_GOAL_MAX, type RefineGoal, type RefineGoalPicture } from "../../shared/refine/types.js";
import { tagsIn, type TaggableRef } from "../reference-tags.js";

/**
 * The largest goal picture sent (a provider takes 5 MB an image, sent as base64). Start shrinks a larger one as it
 * copies it; one that cannot be shrunk is named to the reviser, and the judge is not sent it.
 */
export const GOAL_SHOWN_BYTES = 3_500_000;

/** A picture's bytes as a JPEG of at most `limit` bytes (Electron's nativeImage in the app); throws when it cannot. */
export type ShrinkPicture = (bytes: Buffer, limit: number) => Buffer;

const mimeOf = (file: string): string | undefined => MODEL3D_PICTURES[path.extname(file).slice(1).toLowerCase()];

/** Whether a goal picture is small enough to send. */
function sendable(file: string): boolean {
  try {
    return fs.statSync(file).size <= GOAL_SHOWN_BYTES;
  } catch {
    return false;
  }
}

/**
 * A goal picture's file on disk, or null. A path must stay inside the production's folder and be a picture (PNG, JPEG
 * or WebP); a name is the production reference it tags (`@[name]`), with its picture (a video's still; an audio
 * reference has none). A style reference counts too: the user put it in the goal.
 */
export function goalFile(pic: RefineGoalPicture, productionDir: string, refs: readonly TaggableRef[]): string | null {
  if (pic.path !== undefined) {
    const rel = pic.path.replace(/\\/g, "/");
    if (!rel || path.isAbsolute(rel) || rel.split("/").includes("..")) return null;
    const abs = path.resolve(productionDir, rel);
    const inside = path.relative(path.resolve(productionDir), abs);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) return null;
    return mimeOf(abs) && fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
  }
  const ref = tagsIn(`@[${pic.name}]`, refs)[0]?.ref;
  if (!ref || ref.kind === "audio" || !ref.picture || !mimeOf(ref.picture)) return null;
  return fs.existsSync(ref.picture) ? ref.picture : null;
}

/** The pictures the page asked for, found on disk (at most REFINE_GOAL_MAX, each file once); the names not found. */
export function goalFiles(pics: readonly RefineGoalPicture[] | undefined, productionDir: string, refs: readonly TaggableRef[]): { found: Array<{ name: string; file: string }>; missing: string[] } {
  const found: Array<{ name: string; file: string }> = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const pic of (pics ?? []).slice(0, REFINE_GOAL_MAX)) {
    const file = goalFile(pic, productionDir, refs);
    if (!file) missing.push(pic.name);
    else if (!seen.has(path.resolve(file).toLowerCase())) {
      seen.add(path.resolve(file).toLowerCase());
      found.push({ name: pic.name.trim() || path.basename(file), file });
    }
  }
  return { found, missing };
}

/** A file name from a picture's name: letters, digits and dashes. */
const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "picture";

/**
 * Copy pictures into `<loopDir>/goal/` ("1-crash-test-dummy.png"): the loop's goal, or undefined when none could be
 * copied. `pictures`: absolute files (`from` absent), or files in another loop's folder (a Continue). A picture too
 * large to send is shrunk to a JPEG by `shrink` (kept as it is when it cannot be).
 */
export function copyGoal(loopDir: string, pictures: ReadonlyArray<{ name: string; file: string }>, from?: string, shrink?: ShrinkPicture): { goal: RefineGoal | undefined; missing: string[] } {
  const out: RefineGoal["pictures"] = [];
  const missing: string[] = [];
  const dir = path.join(loopDir, "goal");
  for (const p of pictures.slice(0, REFINE_GOAL_MAX)) {
    const src = from ? path.join(from, p.file) : p.file;
    const stem = `goal/${out.length + 1}-${slug(p.name.replace(/\.(png|jpe?g|webp)$/i, ""))}`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      let smaller: Buffer | null = null;
      if (shrink && !sendable(src)) {
        try {
          smaller = shrink(fs.readFileSync(src), GOAL_SHOWN_BYTES);
        } catch {
          smaller = null;
        }
      }
      const file = smaller ? `${stem}.jpg` : `${stem}${path.extname(src).toLowerCase()}`;
      if (smaller) fs.writeFileSync(path.join(loopDir, file), smaller);
      else fs.copyFileSync(src, path.join(loopDir, file));
      out.push({ name: p.name, file });
    } catch {
      missing.push(p.name);
    }
  }
  return { goal: out.length ? { pictures: out } : undefined, missing };
}

/** A loop's goal pictures as absolute files (the ones still in its folder). */
export function goalOnDisk(loopDir: string, goal: RefineGoal | undefined): Array<{ name: string; file: string }> {
  return (goal?.pictures ?? []).map((p) => ({ name: p.name, file: path.join(loopDir, p.file) })).filter((p) => fs.existsSync(p.file));
}

/** The goal pictures the judge is shown: those small enough to send (a larger one would fail every judge call). */
export function goalForJudge(pictures: ReadonlyArray<{ name: string; file: string }>): Array<{ label: string; url: string }> {
  return pictures.filter((p) => sendable(p.file)).map((p) => ({ label: p.name, url: pictureUrl(p.file) }));
}

/** A picture file as a data URL (its type from its extension), for an attachment or the judge. */
export function pictureUrl(file: string): string {
  return `data:${mimeOf(file) ?? "image/png"};base64,${fs.readFileSync(file).toString("base64")}`;
}

/**
 * The goal for a reviser's request: the pictures it is shown (a model that can see, each picture small enough) and the
 * line its message ends with, which says what they are for, or that it goes by the brief alone.
 */
export function goalForReviser(pictures: ReadonlyArray<{ name: string; file: string }>, vision: boolean): { attachments: Attachment[]; line: string } {
  if (!pictures.length) return { attachments: [], line: "" };
  const attachments: Attachment[] = [];
  const unseen: string[] = [];
  for (const p of pictures) {
    if (vision && sendable(p.file)) attachments.push({ dataUrl: pictureUrl(p.file), name: p.name, mime: mimeOf(p.file) ?? "image/png" });
    else unseen.push(p.name);
  }
  const names = (list: readonly string[]): string => list.map((n) => `“${n}”`).join(", ");
  const shown = attachments.length
    ? `Goal pictures, attached to this message: ${names(attachments.map((a) => a.name))}. They show what the brief describes: match their shape, proportions, pose and parts. Their lighting, photo texture and background are not part of the goal.`
    : "";
  const not = unseen.length ? `${shown ? " " : ""}The brief also comes with ${unseen.length === 1 ? "a goal picture" : "goal pictures"} you cannot see (${names(unseen)}): go by the brief's words for ${unseen.length === 1 ? "it" : "them"}.` : "";
  return { attachments, line: `${shown}${not}` };
}

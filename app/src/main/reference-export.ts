/**
 * Saving references out of the project: "Save image as…" / "Save video as…"
 * for one reference, and "Save N references…" for a selection.
 *
 * The file a reference is stored in keeps the name it was first written under
 * (a rename changes the reference, not its file; an imported video keeps its
 * own file name), so a copy offered under the stored name loses the name the
 * person gave. Every copy made here is named after the reference instead
 * (`referenceSaveFileName`).
 *
 * A folder save never overwrites and never doubles: a file already there with
 * the same contents is reported as saved before, one with other contents
 * leaves this copy a numbered name (`Hero.001.png`). One reference that can't
 * be saved does not stop the others; each is reported by name with the reason.
 *
 * Nothing here changes the project document, so there is no undo step.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { CustomRef, Production, ReferenceSaveItem } from "../shared/ipc.js";
import { referenceSaveFileName } from "../shared/ref-names.js";
import { assetPath } from "./pipeline.js";

/** What a reference has to save: a file in the project folder, or the bytes of an older inline picture. */
export type ReferenceSource =
  | { kind: "file"; abs: string; rel: string; fileName: string }
  | { kind: "bytes"; bytes: Buffer; fileName: string };

const INLINE_PICTURE = /^data:image\/([a-z0-9.+-]+);base64,(.*)$/is;
/** The inline pictures that are saved, and the file type each gets. The type
 *  is whatever the document says, so only known picture types become a file. */
const INLINE_EXT: Record<string, string> = {
  png: ".png", jpeg: ".jpg", jpg: ".jpg", webp: ".webp", gif: ".gif", bmp: ".bmp", avif: ".avif", tiff: ".tif", "svg+xml": ".svg",
};

/** The file (or inline picture) behind a reference, named for saving. Throws, in plain words, when there is nothing to save. */
export function referenceSource(p: Production, ref: CustomRef): ReferenceSource {
  const rel = ref.mediaPath || ref.imagePath;
  if (rel) {
    const abs = assetPath(p, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`its file is missing from the project folder (${rel})`);
    return { kind: "file", abs, rel, fileName: referenceSaveFileName(ref.name, rel) };
  }
  const inline = typeof ref.artwork === "string" ? INLINE_PICTURE.exec(ref.artwork) : null;
  if (inline) {
    const type = inline[1].toLowerCase();
    const ext = Object.hasOwn(INLINE_EXT, type) ? INLINE_EXT[type] : undefined;
    if (!ext) throw new Error(`its picture is of a kind Cascade can't save (image/${type})`);
    return { kind: "bytes", bytes: Buffer.from(inline[2], "base64"), fileName: referenceSaveFileName(ref.name, undefined, ext) };
  }
  throw new Error("it has no picture or video to save");
}

const CHUNK = 1 << 20;

/** Whether the file at `abs` holds exactly what `source` would write. */
function sameContents(source: ReferenceSource, abs: string): boolean {
  const there = fs.statSync(abs);
  if (!there.isFile()) return false;
  if (source.kind === "bytes") return there.size === source.bytes.length && fs.readFileSync(abs).equals(source.bytes);
  if (there.size !== fs.statSync(source.abs).size) return false;
  const a = fs.openSync(source.abs, "r");
  try {
    const b = fs.openSync(abs, "r");
    try {
      const bufA = Buffer.allocUnsafe(CHUNK);
      const bufB = Buffer.allocUnsafe(CHUNK);
      for (;;) {
        const readA = fs.readSync(a, bufA, 0, CHUNK, null);
        const readB = fs.readSync(b, bufB, 0, CHUNK, null);
        if (readA !== readB) return false;
        if (readA === 0) return true;
        if (!bufA.subarray(0, readA).equals(bufB.subarray(0, readB))) return false;
      }
    } finally {
      fs.closeSync(b);
    }
  } finally {
    fs.closeSync(a);
  }
}

/** Write `source` to `abs`. `fresh` refuses a file that is already there. */
function writeSource(source: ReferenceSource, abs: string, fresh: boolean): void {
  if (source.kind === "file") fs.copyFileSync(source.abs, abs, fresh ? fs.constants.COPYFILE_EXCL : 0);
  else fs.writeFileSync(abs, source.bytes, { flag: fresh ? "wx" : "w" });
}

/** "Hero.png" → "Hero.001.png", "Hero.002.png", … */
function numberedFileName(fileName: string, n: number): string {
  const ext = path.extname(fileName);
  return `${fileName.slice(0, fileName.length - ext.length)}.${String(n).padStart(3, "0")}${ext}`;
}

/** Every name a folder save may try for one file: its own, then the numbered ones. */
const NAMES_TRIED = 1000;

/**
 * Save one reference into `folder` under its own name. Returns the file's
 * name there and whether the same file was already there (nothing is written
 * then). A different file with that name is left alone: this one gets the
 * first free numbered name.
 */
function saveIntoFolder(source: ReferenceSource, folder: string): { file: string; already: boolean } {
  for (let n = 0; n < NAMES_TRIED; n++) {
    const file = n === 0 ? source.fileName : numberedFileName(source.fileName, n);
    const abs = path.join(folder, file);
    if (fs.existsSync(abs)) {
      if (sameContents(source, abs)) return { file, already: true };
      continue;
    }
    try {
      writeSource(source, abs, true);
      return { file, already: false };
    } catch (e) {
      // Someone else wrote that name between the look and the copy: try the next.
      if ((e as NodeJS.ErrnoException)?.code === "EEXIST") continue;
      throw e;
    }
  }
  throw new Error(`the folder already holds ${NAMES_TRIED} other files called ${source.fileName}`);
}

/** A reason a person can read, from whatever was thrown. */
function reasonOf(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC") return "the disk is full";
  if (code === "EACCES" || code === "EPERM") return "Windows refused access to the file or folder";
  if (code === "EBUSY") return "another program has the file open";
  if (code === "ENOENT") return "the folder is no longer there";
  return e instanceof Error ? e.message : String(e);
}

/**
 * Save the named references into `folder`, in the order given (the order they
 * are shown in). Every reference is tried; the result says, one by one, what
 * happened.
 */
export function saveReferencesToFolder(p: Production, refIds: readonly string[], folder: string): ReferenceSaveItem[] {
  const items: ReferenceSaveItem[] = [];
  for (const id of [...new Set(refIds)]) {
    const ref = (p.references ?? []).find((r) => r.id === id);
    if (!ref) {
      items.push({ id, name: "", status: "failed", reason: "it is no longer in this project" });
      continue;
    }
    try {
      const done = saveIntoFolder(referenceSource(p, ref), folder);
      items.push({ id, name: ref.name, status: done.already ? "already" : "saved", file: done.file });
    } catch (e) {
      items.push({ id, name: ref.name, status: "failed", reason: reasonOf(e) });
    }
  }
  return items;
}

/** Save one reference to the exact file the person chose in the save dialog (which has already asked about replacing it). */
export function saveReferenceToFile(p: Production, refId: string, dest: string): ReferenceSaveItem {
  const ref = (p.references ?? []).find((r) => r.id === refId);
  if (!ref) return { id: refId, name: "", status: "failed", reason: "it is no longer in this project" };
  try {
    const source = referenceSource(p, ref);
    // Saved over itself (the person picked the project's own file): nothing to do, and copying would empty it.
    if (source.kind === "file" && path.resolve(source.abs).toLowerCase() === path.resolve(dest).toLowerCase()) {
      return { id: refId, name: ref.name, status: "already", file: path.basename(dest) };
    }
    writeSource(source, dest, false);
    return { id: refId, name: ref.name, status: "saved", file: path.basename(dest) };
  } catch (e) {
    return { id: refId, name: ref.name, status: "failed", reason: reasonOf(e) };
  }
}

/** The name and file type the save dialog offers for one reference. Throws when it has nothing to save. */
export function referenceSaveDialogDefaults(p: Production, refId: string): { fileName: string; ext: string; video: boolean } {
  const ref = (p.references ?? []).find((r) => r.id === refId);
  if (!ref) throw new Error("Reference not found.");
  const source = referenceSource(p, ref);
  return { fileName: source.fileName, ext: path.extname(source.fileName).slice(1), video: ref.media === "video" };
}

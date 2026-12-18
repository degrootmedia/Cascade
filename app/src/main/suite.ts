/**
 * Image-suite session persistence. One JSON document per production under
 * userData/suites/<productionId>.json — the suite's timeline + draft, kept
 * separate from the production document (it is UI state, not pipeline state,
 * and can grow to hundreds of entries). Uses the shared atomic `createStore`
 * (temp + rename) so a crash mid-write can't corrupt the session. Every read
 * and write goes through `normalizeSuiteSession`, so an untrusted renderer
 * payload or a hand-edited file can never introduce a path that escapes the
 * production root.
 *
 * Who writes what (2026-12-17, tasks/lessons.md "One document, two writers"):
 * - History (`entries`) is written by main only: a job's receipt, its finished
 *   picture, its failure, a late result, a deletion (`upsertSuiteEntry`,
 *   `removeSuiteEntry`). Each change is told to `onSuiteEntriesChanged`
 *   listeners, which is how every window hears of it.
 * - A page writes its draft and its selection (`saveSuitePageState`), merged
 *   into the document as it is on disk now. A page's copy of History is never
 *   written back: it is older than main's as soon as a job the page is not
 *   waiting on finishes, and writing it dropped finished pictures.
 * - Every change reads the document first, and a document that is there but
 *   cannot be read stops the change (`SuiteSessionUnreadableError`): "empty"
 *   written back would be every picture's entry gone.
 */
import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  emptySuiteSession,
  normalizeSuiteDraft,
  normalizeSuiteSession,
  pruneSuiteSession,
  type SuiteEntry,
  type SuiteSession,
  type SuiteSessionState,
} from "../shared/ipc.js";
import { createStore } from "./store.js";

/** One production's suite document (the store needs an id field). */
interface SuiteDoc {
  productionId: string;
  session: SuiteSession;
}

const store = createStore<SuiteDoc>({
  dirName: "suites",
  idOf: (d) => d.productionId,
  sortKey: (d) => d.productionId,
  decode: (d) => ({ productionId: d.productionId, session: normalizeSuiteSession(d.session) }),
  encode: (d) => ({ productionId: d.productionId, session: pruneSuiteSession(d.session) }),
});

/** The session file of a production is there but could not be read: changing it now would write an empty History
 *  over the real one, and a job sent now could not keep its receipt. */
export class SuiteSessionUnreadableError extends Error {
  constructor(file: string) {
    super(
      `Cascade could not read Image Suite's history for this project (${file}). ` +
      "Nothing was sent, so nothing was charged. Move or fix that file, then try again."
    );
    this.name = "SuiteSessionUnreadableError";
  }
}

const listeners = new Set<(productionId: string, entries: SuiteEntry[]) => void>();

/** Told after every change to a production's History, with the entries as saved. */
export function onSuiteEntriesChanged(listener: (productionId: string, entries: SuiteEntry[]) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function tellEntries(productionId: string, entries: SuiteEntry[]): void {
  for (const l of listeners) {
    try {
      l(productionId, entries);
    } catch {
      /* a listener must not undo a save */
    }
  }
}

/** Load one production's suite session; a missing/corrupt file yields empty. For showing and looking up only: a
 *  change goes through `readForChange`, which does not take "unreadable" for "empty". */
export function loadSuiteSession(productionId: string): SuiteSession {
  try {
    return store.load(productionId)?.session ?? emptySuiteSession();
  } catch {
    return emptySuiteSession();
  }
}

/** The session a change starts from. Only "no such file" is an empty session. */
function readForChange(productionId: string): SuiteSession {
  let doc: SuiteDoc | null = null;
  try {
    doc = store.load(productionId);
  } catch {
    doc = null;
  }
  if (doc) return doc.session;
  const file = path.join(store.dir(), `${productionId}.json`);
  if (fs.existsSync(file)) throw new SuiteSessionUnreadableError(file);
  return emptySuiteSession();
}

/** Throws `SuiteSessionUnreadableError` when a production's History could not be kept: asked before a job is sent,
 *  while it is still free. */
export function assertSuiteSessionWritable(productionId: string): void {
  readForChange(productionId);
}

/** Persist one production's suite session whole (normalized + capped). Main's own: a page saves through
 *  `saveSuitePageState`. */
export function saveSuiteSession(productionId: string, session: SuiteSession): SuiteSession {
  const normalized = pruneSuiteSession(normalizeSuiteSession(session));
  store.save({ productionId, session: normalized });
  return normalized;
}

/** A page's save: its draft and its selection, onto the document as it is on disk. History is not the page's to
 *  write, and a selection that names no entry of the saved History is dropped. */
export function saveSuitePageState(productionId: string, state: Partial<SuiteSessionState> | null | undefined): SuiteSession {
  const session = readForChange(productionId);
  const selectedId = typeof state?.selectedId === "string" && session.entries.some((e) => e.id === state.selectedId) ? state.selectedId : null;
  return saveSuiteSession(productionId, { ...session, draft: normalizeSuiteDraft(state?.draft), selectedId });
}

/** Drop one entry from the session document (file unlinking is the caller's
 *  job — it owns the production document for path resolution). */
export function removeSuiteEntry(productionId: string, entryId: string): SuiteSession {
  const session = readForChange(productionId);
  const next: SuiteSession = {
    ...session,
    entries: session.entries.filter((e) => e.id !== entryId),
  };
  if (next.selectedId === entryId) next.selectedId = null;
  const saved = saveSuiteSession(productionId, next);
  if (saved.entries.length !== session.entries.length) tellEntries(productionId, saved.entries);
  return saved;
}

/** Insert or replace one entry by id. A job writes its entry more than once (the receipt when the provider accepts,
 *  then the picture or the failure; a failed job tried again starts over under the same id), so this is the one
 *  write for all of them. A picture that has just landed becomes the selection, as a page shows it; a receipt or a
 *  failure leaves the selection where it is. */
export function upsertSuiteEntry(productionId: string, entry: SuiteEntry): SuiteSession {
  const session = readForChange(productionId);
  const exists = session.entries.some((e) => e.id === entry.id);
  const entries = exists
    ? session.entries.map((e) => (e.id === entry.id ? entry : e))
    : [...session.entries, entry];
  const landed = !!entry.outputPath && !entry.pending;
  const saved = saveSuiteSession(productionId, { ...session, entries, ...(landed ? { selectedId: entry.id } : {}) });
  tellEntries(productionId, saved.entries);
  return saved;
}

/** Productions that have a suite document (for the collector after a restart). */
export function suiteProductionIds(): string[] {
  try {
    return fs
      .readdirSync(store.dir())
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -".json".length));
  } catch {
    return [];
  }
}

/** Remove a production's whole suite document (production hard-delete hook). */
export function removeSuiteSession(productionId: string): void {
  store.remove(productionId);
}

/** Archive a production's suite document (production archive hook). */
export function archiveSuiteSession(productionId: string): void {
  store.archive(productionId);
}

/** Where a suite output file lives inside a production, as a production-relative
 *  path. Kept here so the generation wiring and the media protocol agree. */
export const SUITE_DIR_NAME = "suite";

export function suiteDirRel(outDir: string): string {
  return `${outDir}/${SUITE_DIR_NAME}`;
}

/** Resolve a unique production-relative filename for a new suite output:
 *  `<dir>/<base>.<ext>`, suffixed ` (2)`, ` (3)`, … when taken. */
export function uniqueSuiteRel(
  dir: string,
  base: string,
  ext: string,
  exists: (rel: string) => boolean
): string {
  const safe = base.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "suite";
  let rel = `${dir}/${safe}.${ext}`;
  let i = 2;
  while (exists(rel)) {
    rel = `${dir}/${safe} (${i}).${ext}`;
    i++;
  }
  return rel;
}

/** Detect an image format from magic bytes (mirrors the reference/board path). */
export function imageExtFor(buf: Buffer): string {
  if (buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP") return "webp";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
  return "png";
}

/** The suite-document directory (support-report / diagnostics). */
export function suiteStoreDir(): string {
  return path.join(app.getPath("userData"), "suites");
}

/** Best-effort unlink of a production-relative suite file. Never throws. */
export function unlinkSuiteFile(productionFolder: string, rel: string | null | undefined): void {
  if (!rel) return;
  try {
    const abs = path.resolve(productionFolder, rel);
    const root = path.resolve(productionFolder);
    if (abs !== root && !abs.startsWith(root + path.sep)) return;
    fs.rmSync(abs, { force: true });
  } catch {
    /* already gone */
  }
}

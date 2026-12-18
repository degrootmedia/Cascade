/**
 * The project Trash for references, and purge.
 *
 * Deleting a custom reference — one at a time or by "Purge unused" — never
 * deletes its file. The file moves into the project's own Trash folder and
 * the reference's record goes with it, so Restore can bring both back:
 *
 *   <project>/trash/references/<item>/item.json   the record as it was, when
 *                                                 and why it was trashed, and
 *                                                 where each file came from
 *   <project>/trash/references/<item>/<file>      the file(s), names unchanged
 *
 * A picture that a card stops showing because another one replaced it goes
 * there too, as an item of its own ("picture"): the record as it was, with
 * that picture. Restore puts it back on the card when the card has no working
 * picture, and otherwise brings it back as a reference of its own.
 *
 * The Trash is on disk only: nothing about it is in the project document. So
 * it survives close and reopen, a renderer's whole-document save cannot drop
 * it, and Empty Trash (the one permanent delete) is not an undo step.
 *
 * One rule holds everywhere but Empty Trash: an item's folder is only ever
 * cleared of its `item.json`, and only once none of its files is left in it.
 * A rollback or a restore that could not move a file leaves the item listed,
 * file inside, rather than lose it.
 *
 * Undo and redo keep document and Trash agreeing (`reconcileReferenceTrash`):
 * a reference an undo brings back takes its file out of the Trash; a redo
 * that removes it again puts the file back in.
 *
 * Purge decisions use the wide accounting in `shared/reference-purge.ts`,
 * recomputed here at preview AND again at the moment of purging.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { CustomRef, Production, ReferencePurgePreview, ReferenceTrashItem, ReferenceTrashListing } from "../shared/ipc.js";
import { isEmptyCard, pictureNamesIn, referencePurgeAccounting, stringsIn, type ExternalUsageSource } from "../shared/reference-purge.js";
import { comparablePath, referenceUsage } from "../shared/reference-usage.js";
import { legacyDupBase, sanitizeAliases } from "../shared/ref-names.js";
import { assetPath, deleteReference, mediaFiles, newRefId, productionMediaRefs, uniqueReferenceName, type EmitFn } from "./pipeline.js";

/** Where a project's trashed references live (relative to the project folder). */
export function referenceTrashDir(_p?: Production): string {
  return "trash/references";
}

type FileField = "imagePath" | "mediaPath";
const FILE_FIELDS: readonly FileField[] = ["imagePath", "mediaPath"];
const ITEM_DOC = "item.json";

interface TrashFile {
  field: FileField;
  /** Where the file was (project-relative). */
  original: string;
  /** Its name inside the item's folder. */
  name: string;
}

interface TrashItemDoc {
  version: 1;
  id: string;
  refId: string;
  deletedAt: string;
  /** "picture": the reference stayed; only the picture it showed was replaced. */
  reason: "delete" | "purge" | "picture";
  /** The reference's record exactly as it was. */
  ref: CustomRef;
  files: TrashFile[];
  /** Written since 2026-12-18, when a taken name stopped being given "_dup":
   *  a name here that ends in "_dup" was typed by a person and is kept on
   *  restore. An item without the mark may hold a name the old rule made. */
  numberedNames?: true;
}

const itemDir = (itemId: string): string => `${referenceTrashDir()}/${itemId}`;
const inItem = (item: Pick<TrashItemDoc, "id">, f: TrashFile): string => `${itemDir(item.id)}/${f.name}`;
const exists = (p: Production, rel: string): boolean => {
  try { return fs.existsSync(assetPath(p, rel)); } catch { return false; }
};
const sizeOf = (p: Production, rel: string | undefined): number => {
  if (!rel) return 0;
  try {
    const st = fs.statSync(assetPath(p, rel));
    return st.isFile() ? st.size : 0;
  } catch { return 0; }
};

function newItemId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Make a new item's folder. The folder is created, never reused: an id that
 *  is already taken (many items in one millisecond) is drawn again. */
function createItemDir(p: Production): string {
  fs.mkdirSync(assetPath(p, referenceTrashDir()), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    const id = newItemId();
    try {
      fs.mkdirSync(assetPath(p, itemDir(id)));
      return id;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 50) throw e;
    }
  }
}

/** A file name inside an item's folder: one plain name, never a path, never
 *  the item's own document. */
const plainFileName = (name: unknown): name is string =>
  typeof name === "string" && !!name && !/[\\/]/.test(name) && name !== "." && name !== ".." && name.toLowerCase() !== ITEM_DOC;

function readItem(p: Production, itemId: string): TrashItemDoc | null {
  if (!/^[a-z0-9-]+$/i.test(itemId)) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(assetPath(p, `${itemDir(itemId)}/${ITEM_DOC}`), "utf8")) as TrashItemDoc;
    if (!doc || typeof doc !== "object" || !doc.ref || typeof doc.ref.id !== "string") return null;
    return { ...doc, id: itemId, files: Array.isArray(doc.files) ? doc.files.filter((f) => f && FILE_FIELDS.includes(f.field) && typeof f.original === "string" && !!f.original && plainFileName(f.name)) : [] };
  } catch { return null; }
}

function readItems(p: Production): TrashItemDoc[] {
  let names: string[] = [];
  try { names = fs.readdirSync(assetPath(p, referenceTrashDir())); } catch { return []; }
  const items: TrashItemDoc[] = [];
  for (const name of names) {
    const item = readItem(p, name);
    if (item) items.push(item);
  }
  return items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
}

/**
 * An item whose files have all left its folder stops being an item: its
 * `item.json` is removed, and the folder with it when nothing else is inside.
 * While any of its files is still there it stays, listed. This never deletes
 * a reference's file. Returns whether the item is gone.
 */
function retireItem(p: Production, item: TrashItemDoc): boolean {
  if (item.files.some((f) => exists(p, inItem(item, f)))) return false;
  try {
    fs.rmSync(assetPath(p, `${itemDir(item.id)}/${ITEM_DOC}`), { force: true });
  } catch { return false; }
  try { fs.rmdirSync(assetPath(p, itemDir(item.id))); } catch { /* something else is in the folder: it is left alone, unlisted */ }
  return true;
}

const kindOf = (ref: CustomRef): ReferenceTrashItem["kind"] =>
  ref.media === "video" ? "video" : ref.media === "audio" ? "audio" : ref.imagePath || ref.artwork ? "image" : "none";
const mediaKindOf = (ref: CustomRef, field: FileField): "image" | "video" | "audio" =>
  field === "mediaPath" ? (ref.media === "audio" ? "audio" : "video") : "image";

/** Bytes a reference's files take on disk (what moves when it is trashed). */
export function referenceFileBytes(p: Production, ref: CustomRef): number {
  return FILE_FIELDS.reduce((sum, f) => sum + sizeOf(p, ref[f]), 0);
}

/** Does another record of the project point at this file too (a character
 *  sheet mirrored as a reference shares one file with its character)? Such a
 *  file stays where it is: the other record still needs it. Paths are
 *  compared as the in-use icon compares them (either slash, any case), so a
 *  file the icon calls shared is never moved from under the other record. */
function claimedElsewhere(p: Production, rel: string, refId: string): boolean {
  const file = comparablePath(rel);
  const names = (other: string | undefined): boolean => typeof other === "string" && comparablePath(other) === file;
  for (const c of p.characters ?? []) if (names(c.imagePath)) return true;
  for (const c of p.products ?? []) if (names(c.imagePath)) return true;
  for (const s of p.styles ?? []) if (names(s.imagePath)) return true;
  for (const r of p.references ?? []) {
    if (r.id !== refId && (names(r.imagePath) || names(r.mediaPath))) return true;
  }
  return false;
}

/**
 * Move an item's files back where they came from, then retire the item if it
 * is empty. Returns the files that could not go back (the place is taken, or
 * the file is held by another program): each stays in the item, in the Trash.
 */
function putBack(p: Production, item: TrashItemDoc, files: readonly TrashFile[] = item.files): string[] {
  const stuck: string[] = [];
  for (const f of files) {
    const from = inItem(item, f);
    if (!exists(p, from)) continue;
    if (exists(p, f.original) || !mediaFiles.moveFile(p, from, f.original)) stuck.push(f.original);
  }
  retireItem(p, item);
  return stuck;
}
const stuckInTrash = (stuck: readonly string[]): string[] => stuck.map((rel) => `${rel} couldn't be moved back and is in the Trash: restore it from there`);

/**
 * Move a reference's files into a new Trash item holding its record. Throws —
 * with every file back where it was — when a file that is on disk cannot be
 * moved. A file that is already missing is simply not there to move.
 */
function moveToTrash(p: Production, ref: CustomRef, reason: TrashItemDoc["reason"], fields: readonly FileField[] = FILE_FIELDS): TrashItemDoc {
  const files: TrashFile[] = [];
  const taken = new Set<string>([ITEM_DOC]);
  for (const field of fields) {
    const rel = ref[field];
    if (typeof rel !== "string" || !rel) continue;
    if (!exists(p, rel) || claimedElsewhere(p, rel, ref.id)) continue;
    const base = path.posix.basename(rel.replace(/\\/g, "/")) || "file";
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${i}-${base}`;
    taken.add(name.toLowerCase());
    files.push({ field, original: rel, name });
  }
  const id = createItemDir(p);
  const item: TrashItemDoc = { version: 1, id, refId: ref.id, deletedAt: new Date().toISOString(), reason, ref: structuredClone(ref), files, numberedNames: true };
  const moved: TrashFile[] = [];
  try {
    fs.writeFileSync(assetPath(p, `${itemDir(id)}/${ITEM_DOC}`), JSON.stringify(item, null, 2), "utf8");
    for (const f of files) {
      if (!mediaFiles.moveFile(p, f.original, inItem(item, f))) {
        throw new Error(`Couldn't move "${ref.name}" to the Trash: its file ${f.original} can't be moved (it may be open in another program). Nothing was deleted.`);
      }
      moved.push(f);
    }
  } catch (e) {
    const stuck = putBack(p, item, moved);
    if (!stuck.length) throw e;
    throw new Error(`${e instanceof Error ? e.message : String(e)} ${stuckInTrash(stuck).join(". ")}.`);
  }
  return item;
}

/** What happened in this session, by project. Kept in memory on purpose: it
 *  only steers undo and redo, which do not outlive the session either.
 *  `cameBack`: references whose files left the Trash (an undo, or Restore),
 *  with why they had been trashed — a redo that removes one again trashes it
 *  as what it was (a purge stays a purge). `emptied`: references whose Trash
 *  item was permanently deleted. `pictureBack`: replaced pictures an undo put
 *  back on their card, by the path each sits at now, with whose it is; when
 *  the card stops showing one again (a redo, or a further undo) it returns to
 *  the Trash. `emptiedPictures`: by path, replaced pictures that were
 *  permanently deleted. `renamedTo`: files an undo could not put back under
 *  their own name (another file had taken it), by reference, field and that
 *  name, with the name each got instead. Only the step being restored is
 *  saved with the new name; the other steps of the history still say the old
 *  one, where the other file sits, so each is read through this map. */
const cameBack = new Map<string, Map<string, TrashItemDoc["reason"]>>();
const emptied = new Map<string, Map<string, true>>();
const pictureBack = new Map<string, Map<string, string>>();
const emptiedPictures = new Map<string, Map<string, true>>();
const renamedTo = new Map<string, Map<string, string>>();
const renameKey = (refId: string, field: FileField, rel: string): string => `${refId}\n${field}\n${rel}`;

/** Note that `ref`'s file known as `from` is at `to` from now on. */
function noteRenamed(p: Production, refId: string, field: FileField, from: string, to: string): void {
  if (from === to) return;
  renamedTo.get(p.meta.id)?.delete(renameKey(refId, field, to)); // `to` is its name now, whatever it stood for before
  mark(renamedTo, p, renameKey(refId, field, from), to);
}

/** Read a document of the history through `renamedTo`: each reference's file
 *  is named as it is known now. */
function followRenames(p: Production): void {
  const renames = renamedTo.get(p.meta.id);
  if (!renames?.size) return;
  for (const ref of p.references ?? []) {
    for (const field of FILE_FIELDS) {
      let rel = ref[field];
      for (let hops = 0; typeof rel === "string" && hops < 32; hops++) {
        const to = renames.get(renameKey(ref.id, field, rel));
        if (!to) break;
        rel = to;
      }
      if (rel !== ref[field]) ref[field] = rel;
    }
  }
}
function mark<V>(map: Map<string, Map<string, V>>, p: Production, refId: string, value: V): void {
  let set = map.get(p.meta.id);
  if (!set) { set = new Map(); map.set(p.meta.id, set); }
  set.set(refId, value);
}

/** Test seam: forget this session's Trash bookkeeping. */
export function resetReferenceTrashForTests(): void {
  cameBack.clear();
  emptied.clear();
  pictureBack.clear();
  emptiedPictures.clear();
  renamedTo.clear();
}

/** What to call if the document save that follows fails. Returns, in words,
 *  anything that could not be put back (empty when all is as it was). */
export type Rollback = () => string[];

/**
 * Save after files moved. If the save fails the moves are undone, so document
 * and disk still agree, and the failure says what (if anything) could not be
 * put back.
 */
export function saveOrRollBack(save: () => void, rollback: Rollback): void {
  try {
    save();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const left = rollback();
    throw new Error(left.length ? `Couldn't save the production: ${why}. ${left.join(". ")}.` : `Couldn't save the production, so nothing was changed: ${why}`);
  }
}

export interface TrashedReferences {
  rollback: Rollback;
  trashed: Array<{ refId: string; name: string; itemId: string }>;
}

/**
 * Delete custom references into the Trash: each one's files move, then the
 * document is scrubbed of it exactly as a delete always did
 * (`pipeline.deleteReference`). The caller saves `p`, and calls `rollback()`
 * if that save fails. Throws before changing anything in `p` when a file
 * can't be moved.
 */
export function trashReferences(p: Production, refIds: readonly string[], emit: EmitFn, reason: TrashItemDoc["reason"] = "delete"): TrashedReferences {
  const items: TrashItemDoc[] = [];
  const rollback: Rollback = () => stuckInTrash(items.flatMap((item) => putBack(p, item)));
  const refs = refIds.map((id) => {
    const ref = (p.references ?? []).find((r) => r.id === id);
    if (!ref) throw new Error("Reference not found.");
    return ref;
  });
  try {
    // Every move first: a file that can't move stops the whole delete with the document untouched.
    for (const ref of refs) items.push(moveToTrash(p, ref, reason));
  } catch (e) {
    const left = rollback();
    if (!left.length) throw e;
    throw new Error(`${e instanceof Error ? e.message : String(e)} ${left.join(". ")}.`);
  }
  for (const ref of refs) {
    deleteReference(p, ref.id, () => {}, () => { /* its files are already in the Trash */ });
    emit(`Moved reference "${ref.name}" to the Trash.`);
  }
  return { rollback, trashed: items.map((i) => ({ refId: i.refId, name: i.ref.name, itemId: i.id })) };
}

/**
 * Delete several references in one step ("Delete N references" on the Design
 * page): each goes to the Trash exactly as a single delete sends it. One
 * whose file can't be moved stays where it is, named with the reason, and does
 * not stop the others. An id that is no longer a reference is passed over: it
 * is already gone. The caller saves `p` once (one undo step) and calls
 * `rollback()` if that save fails.
 */
export function trashReferencesEach(
  p: Production,
  refIds: readonly string[],
  emit: EmitFn
): { deleted: Array<{ id: string; name: string }>; failed: Array<{ id: string; name: string; reason: string }>; rollback: Rollback } {
  const deleted: Array<{ id: string; name: string }> = [];
  const failed: Array<{ id: string; name: string; reason: string }> = [];
  const rollbacks: Rollback[] = [];
  for (const id of [...new Set(refIds)]) {
    const ref = (p.references ?? []).find((r) => r.id === id);
    if (!ref) continue;
    try {
      rollbacks.push(trashReferences(p, [id], () => {}).rollback);
      deleted.push({ id, name: ref.name });
    } catch (e) {
      failed.push({ id, name: ref.name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  if (deleted.length) emit(`Moved ${deleted.length} reference${deleted.length === 1 ? "" : "s"} to the Trash: ${deleted.map((d) => `"${d.name}"`).join(", ")}.`);
  return { deleted, failed, rollback: () => [...rollbacks].reverse().flatMap((r) => r()) };
}

/**
 * The picture a card showed before another one replaced it: it moves into the
 * Trash as an item of its own, holding the record as it was (`before`). Call
 * it once the replacement is saved — `p` is the document after it — and only
 * for a file nothing else in the project uses. Returns the item's id, or null
 * when there was no file on disk to keep. Throws, with the file still where
 * it was, when the file can't be moved.
 */
export function trashReplacedPicture(p: Production, before: CustomRef): string | null {
  const item = moveToTrash(p, before, "picture", ["imagePath"]);
  if (item.files.length) return item.id;
  retireItem(p, item);
  return null;
}

/**
 * Paths (lower case) a new reference picture must not be saved under, though
 * nothing is there now: every file in the Trash was known by one, and so was
 * every replaced picture emptied from it this session, and every file an undo
 * had to bring back under another name. The undo history still names those
 * paths; a new picture under one of them would be shown in place of the
 * earlier one.
 */
export function reservedReferencePaths(p: Production): Set<string> {
  const reserved = new Set<string>();
  for (const item of readItems(p)) for (const f of item.files) reserved.add(comparablePath(f.original));
  for (const rel of emptiedPictures.get(p.meta.id)?.keys() ?? []) reserved.add(comparablePath(rel));
  for (const key of renamedTo.get(p.meta.id)?.keys() ?? []) reserved.add(comparablePath(key.slice(key.lastIndexOf("\n") + 1)));
  return reserved;
}

export function listReferenceTrash(p: Production): ReferenceTrashListing {
  const items: ReferenceTrashItem[] = readItems(p).map((item) => {
    const sizeBytes = item.files.reduce((sum, f) => sum + sizeOf(p, inItem(item, f)), 0);
    const picture = item.files.find((f) => f.field === "imagePath" && exists(p, inItem(item, f)));
    return {
      id: item.id,
      refId: item.refId,
      name: item.ref.name,
      kind: kindOf(item.ref),
      deletedAt: item.deletedAt,
      reason: item.reason === "purge" || item.reason === "picture" ? item.reason : "delete",
      sizeBytes,
      ...(picture ? { picturePath: inItem(item, picture) } : {}),
    };
  });
  return { dir: referenceTrashDir(), items, totalBytes: items.reduce((sum, i) => sum + i.sizeBytes, 0) };
}

/** A free path for `rel`: itself, else "name (2).ext", "name (3).ext"… in the same folder. */
function freePath(p: Production, rel: string): string {
  if (!exists(p, rel)) return rel;
  const norm = rel.replace(/\\/g, "/");
  const dir = path.posix.dirname(norm);
  const ext = path.posix.extname(norm);
  const base = path.posix.basename(norm, ext);
  for (let i = 2; ; i++) {
    const candidate = `${dir}/${base} (${i})${ext}`;
    if (!exists(p, candidate)) return candidate;
  }
}

/** The file that used to be at `rel`, sitting in another Trash item: two
 *  references shared it, and the one trashed last took it along. */
function fileInAnotherItem(p: Production, rel: string, exceptItemId: string): string | null {
  for (const other of readItems(p)) {
    if (other.id === exceptItemId) continue;
    for (const f of other.files) {
      if (f.original === rel && exists(p, inItem(other, f))) return inItem(other, f);
    }
  }
  return null;
}

/**
 * Restore one trashed reference: its file returns to the references folder
 * (under a new name if the old one is taken — never over another file) and
 * its record returns to the document, at the end of its category (or
 * Uncategorized when the category is gone). The caller saves `p`, then calls
 * `dropTrashItem`; on a failed save it calls `rollback()`.
 *
 * When the document still holds the record (the app closed between the file
 * move and the save, or an older copy of the document was saved over the
 * delete), what happens depends on that record's own file:
 *  - missing: the record simply gets its file back;
 *  - there: the Trash holds a different picture than the record now shows, so
 *    it comes back as a reference of its own and nothing is replaced.
 */
export function restoreReferenceFromTrash(p: Production, itemId: string, emit: EmitFn): { ref: CustomRef; rollback: Rollback } {
  const item = readItem(p, itemId);
  if (!item) throw new Error("That item is no longer in the Trash.");
  const found = (p.references ?? []).find((r) => r.id === item.refId);
  const hasItsOwn = !!found && item.files.some((f) => {
    const now = found[f.field];
    return exists(p, inItem(item, f)) && typeof now === "string" && !!now && exists(p, now);
  });
  const live = found && !hasItsOwn ? found : undefined;
  const ref: CustomRef = live ?? structuredClone(item.ref);
  if (!live && found) ref.id = newRefId();
  const moved: Array<{ from: string; to: string }> = [];
  const rollback: Rollback = () => {
    const left: string[] = [];
    for (const m of [...moved].reverse()) {
      if (!mediaFiles.moveFile(p, m.to, m.from)) left.push(`${m.to} couldn't be moved back to the Trash and stays in the project`);
    }
    return left;
  };
  const bring = (from: string, to: string, field: FileField): void => {
    if (!mediaFiles.moveFile(p, from, to)) throw new Error(`Couldn't restore "${item.ref.name}": its file can't be moved back to ${to}.`);
    moved.push({ from, to });
    ref[field] = to;
    mediaFiles.register(p, to, mediaKindOf(ref, field), "imported");
  };
  try {
    for (const field of FILE_FIELDS) {
      const f = item.files.find((x) => x.field === field);
      const wanted = ref[field];
      if (f && exists(p, inItem(item, f))) {
        bring(inItem(item, f), freePath(p, typeof wanted === "string" && wanted ? wanted : f.original), field);
        continue;
      }
      // Nothing of this field is in the item: the file was already missing
      // when it was trashed, another record shares it, or it was taken out of
      // the folder by hand. The path is kept only while it leads somewhere.
      if (typeof wanted !== "string" || !wanted || exists(p, wanted)) continue;
      const shared = fileInAnotherItem(p, wanted, item.id);
      if (shared) bring(shared, wanted, field);
      else if (!live) ref[field] = undefined;
    }
  } catch (e) {
    const left = rollback();
    if (!left.length) throw e;
    throw new Error(`${e instanceof Error ? e.message : String(e)} ${left.join(". ")}.`);
  }
  if (!live) {
    // A name the old rule made ("Hero_dup"), in an item trashed before the
    // project's names were upgraded, comes back as today's rule names it; the
    // name it had stays as an alias, so a prompt that says it still finds it.
    const was = ref.name;
    const oldRule = item.numberedNames ? null : legacyDupBase(was);
    ref.name = uniqueReferenceName(p, ref.id, oldRule ?? was);
    if (ref.name !== was && oldRule) {
      const aliases = sanitizeAliases([...(ref.aliases ?? []), was], ref.name);
      if (aliases.length) ref.aliases = aliases;
    }
    if (ref.categoryId && !(p.referenceCategories ?? []).some((c) => c.id === ref.categoryId)) ref.categoryId = undefined;
    const shotIds = new Set([...p.scenes.flatMap((s) => s.shots), ...(p.outdatedShots ?? [])].map((s) => s.id));
    if (ref.shotIds?.length) ref.shotIds = ref.shotIds.filter((id) => shotIds.has(id));
    p.references = [...(p.references ?? []), ref];
  }
  mark(cameBack, p, ref.id, item.reason === "purge" ? "purge" : "delete");
  emit(item.reason === "picture" && live ? `Put the earlier picture back on reference "${ref.name}".` : `Restored reference "${ref.name}" from the Trash.`, "done");
  return { ref, rollback };
}

/** Finish a restore once its document save landed: the item leaves the Trash
 *  (unless one of its files is somehow still in it — then it stays listed). */
export function dropTrashItem(p: Production, itemId: string): void {
  const item = readItem(p, itemId);
  if (item) retireItem(p, item);
}

/** Permanently delete an item's folder: everything in it first, its document
 *  last. An item whose file can't be deleted (it is open in another program)
 *  is then still an item — listed, restorable, emptied on the next try —
 *  where deleting the folder in one go could take `item.json` and leave the
 *  file behind, unlisted. Throws when anything is left. */
function deleteItemForGood(p: Production, item: TrashItemDoc): void {
  const dir = assetPath(p, itemDir(item.id));
  for (const name of fs.readdirSync(dir)) {
    if (name.toLowerCase() !== ITEM_DOC) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * Empty Trash — the only permanent delete. Removes exactly the items named
 * (the ones the confirmation counted), so anything trashed since stays.
 */
export function emptyReferenceTrash(p: Production, itemIds: readonly string[]): { removed: number; failed: string[] } {
  let removed = 0;
  const failed: string[] = [];
  for (const id of itemIds) {
    const item = readItem(p, id);
    if (!item) continue;
    try {
      deleteItemForGood(p, item);
      removed += 1;
      if (item.reason === "picture") for (const f of item.files) mark(emptiedPictures, p, f.original, true);
      else mark(emptied, p, item.refId, true);
    } catch {
      failed.push(item.ref.name);
    }
  }
  return { removed, failed };
}

// ---------------------------------------------------------------- purge

const categoryName = (p: Production, ref: CustomRef): string =>
  (p.referenceCategories ?? []).find((c) => c.id === ref.categoryId)?.name ?? "Uncategorized";

/** What a purge would take right now, what it keeps that the in-use icon
 *  does not mark (so the difference between the two is never a surprise), and
 *  the unused cards it leaves alone because they have no picture to free. */
export function planReferencePurge(p: Production, external: readonly ExternalUsageSource[]): ReferencePurgePreview {
  const keep = referencePurgeAccounting(p, external);
  const icon = referenceUsage(p);
  const items: ReferencePurgePreview["items"] = [];
  const keptWithoutIcon: ReferencePurgePreview["keptWithoutIcon"] = [];
  const emptyCards: ReferencePurgePreview["emptyCards"] = [];
  let usedCount = 0;
  for (const ref of p.references ?? []) {
    if (!ref || typeof ref.id !== "string" || !ref.id) continue;
    const reasons = keep.get(ref.id);
    if (reasons) {
      usedCount += 1;
      if (!icon.has(ref.id)) keptWithoutIcon.push({ id: ref.id, name: ref.name, reasons });
    } else if (isEmptyCard(ref)) {
      emptyCards.push({ id: ref.id, name: ref.name });
    } else {
      items.push({ id: ref.id, name: ref.name, kind: kindOf(ref), category: categoryName(p, ref), sizeBytes: referenceFileBytes(p, ref) });
    }
  }
  return { items, totalBytes: items.reduce((sum, i) => sum + i.sizeBytes, 0), usedCount, keptWithoutIcon, emptyCards };
}

/**
 * Purge: of the references the user was shown (`refIds`), trash every one
 * that is STILL unused by the full accounting. One that came into use since
 * the preview, that is a card with no picture, or whose file can't be moved,
 * is skipped and reported.
 */
export function purgeReferences(
  p: Production,
  refIds: readonly string[],
  external: readonly ExternalUsageSource[],
  emit: EmitFn
): { purged: Array<{ id: string; name: string }>; skipped: Array<{ id: string; name: string; reason: string }>; rollback: Rollback } {
  const keep = referencePurgeAccounting(p, external);
  const purged: Array<{ id: string; name: string }> = [];
  const skipped: Array<{ id: string; name: string; reason: string }> = [];
  const rollbacks: Rollback[] = [];
  for (const id of [...new Set(refIds)]) {
    const ref = (p.references ?? []).find((r) => r.id === id);
    if (!ref) continue; // already gone
    const reasons = keep.get(id);
    if (reasons) {
      skipped.push({ id, name: ref.name, reason: `now in use: ${reasons[0]}` });
      continue;
    }
    if (isEmptyCard(ref)) {
      skipped.push({ id, name: ref.name, reason: "it has no picture now, so there is nothing to free" });
      continue;
    }
    try {
      const done = trashReferences(p, [id], () => {}, "purge");
      rollbacks.push(done.rollback);
      purged.push({ id, name: ref.name });
    } catch (e) {
      skipped.push({ id, name: ref.name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  if (purged.length) emit(`Purged ${purged.length} unused reference${purged.length === 1 ? "" : "s"} to the Trash.`, "done");
  return { purged, skipped, rollback: () => [...rollbacks].reverse().flatMap((r) => r()) };
}

// ---------------------------------------------------------------- undo / redo

/**
 * Called while an undo or redo is being applied: `cur` is the document as it
 * is, `work` the one being restored (and about to be saved).
 *  - A reference `work` brings back takes its files out of the Trash, to the
 *    path its record names — or, when another file has taken that path since,
 *    to a free name beside it, with the record following.
 *  - One that leaves again after having come back this session returns to the
 *    Trash.
 *  - One whose Trash item was emptied this session comes back as a card
 *    without a file: the file is gone for good.
 *  - A reference that stays but shows an earlier picture again (the undo of a
 *    replace) takes that picture out of the Trash; the redo puts it back.
 *  - A file that came back under another name keeps it: `work` is first read
 *    through this session's renames, so a step that still says the old name
 *    is not pointed at the file that took it.
 * Call `commit()` once `work` is saved (the emptied items leave the Trash), or
 * `rollback()` if the save failed (every file goes back where it was).
 */
export function reconcileReferenceTrash(work: Production, cur: Production): { commit(): void; rollback(): void } {
  followRenames(work);
  const renamesBefore = new Map(renamedTo.get(work.meta.id));
  const curIds = new Set((cur.references ?? []).map((r) => r.id));
  const workIds = new Set((work.references ?? []).map((r) => r.id));
  const takenOut: Array<{ from: string; to: string }> = [];
  const toRetire: TrashItemDoc[] = [];
  const putIn: TrashItemDoc[] = [];
  const returning = (work.references ?? []).filter((r) => !curIds.has(r.id));
  if (returning.length) {
    const items = readItems(work);
    const gone = emptied.get(work.meta.id);
    for (const ref of returning) {
      const item = items.find((i) => i.reason !== "picture" && i.refId === ref.id); // newest first
      for (const f of item?.files ?? []) {
        const from = inItem(item!, f);
        if (!exists(work, from)) continue;
        const wanted = ref[f.field];
        const known = typeof wanted === "string" && wanted ? wanted : f.original;
        const to = freePath(work, known);
        if (!mediaFiles.moveFile(work, from, to)) continue; // it stays in the Trash, listed; Restore can still bring it
        takenOut.push({ from, to });
        ref[f.field] = to;
        noteRenamed(work, ref.id, f.field, known, to);
      }
      // A file its own item does not hold may sit in another: a reference
      // that shared it, or was given it since, was trashed later and took it
      // along. Nothing is at its path, so it comes back there.
      let fromAnother = false;
      for (const field of FILE_FIELDS) {
        const rel = ref[field];
        if (typeof rel !== "string" || !rel || exists(work, rel)) continue;
        const holds = (i: TrashItemDoc): TrashFile | undefined => i.files.find((f) => f.original === rel && exists(work, inItem(i, f)));
        const other = items.find((i) => i !== item && holds(i));
        const f = other && holds(other);
        if (other && f && mediaFiles.moveFile(work, inItem(other, f), rel)) {
          takenOut.push({ from: inItem(other, f), to: rel });
          toRetire.push(other);
          fromAnother = true;
        } else if (!item && gone?.has(ref.id)) {
          ref[field] = undefined; // deleted for good: a card without a file, not a broken one
        }
      }
      if (item) {
        toRetire.push(item);
        mark(cameBack, work, ref.id, item.reason === "purge" ? "purge" : "delete");
      } else if (fromAnother && !cameBack.get(work.meta.id)?.has(ref.id)) {
        mark(cameBack, work, ref.id, "delete");
      }
    }
  }
  const back = cameBack.get(work.meta.id);
  if (back?.size) {
    for (const ref of cur.references ?? []) {
      const reason = back.get(ref.id);
      if (workIds.has(ref.id) || !reason) continue;
      try {
        putIn.push(moveToTrash(work, ref, reason));
      } catch { /* the file stays in references/; the folder rescan can adopt it */ }
    }
  }
  // A replaced picture. The reference is on both sides; only its picture
  // differs. Going back to the earlier one takes it out of the Trash; going
  // forward again puts it back.
  //  - The reference's own "picture" item holding the file that was at that
  //    path IS that picture, whatever sits at the path now: a later picture
  //    can have taken the freed name. Then the earlier one comes back beside
  //    it, under a free name, and the record follows.
  //  - With no such item, and nothing at the path, any item holding the file
  //    that was there gives it back.
  const curById = new Map((cur.references ?? []).map((r) => [r.id, r]));
  const workById = new Map((work.references ?? []).map((r) => [r.id, r]));
  let all: TrashItemDoc[] | null = null;
  for (const ref of work.references ?? []) {
    const now = curById.get(ref.id);
    const rel = ref.imagePath;
    if (!now || typeof rel !== "string" || !rel || now.imagePath === rel) continue;
    all ??= readItems(work);
    const holds = (i: TrashItemDoc): TrashFile | undefined => i.files.find((f) => f.original === rel && exists(work, inItem(i, f)));
    const missing = !exists(work, rel);
    const item = all.find((i) => i.reason === "picture" && i.refId === ref.id && holds(i)) ?? (missing ? all.find((i) => holds(i)) : undefined); // newest first
    const f = item && holds(item);
    if (!item || !f) {
      if (missing && emptiedPictures.get(work.meta.id)?.has(rel)) ref.imagePath = undefined; // deleted for good: an empty card, not a broken one
      continue;
    }
    const from = inItem(item, f);
    const to = freePath(work, rel);
    if (!mediaFiles.moveFile(work, from, to)) continue; // it stays in the Trash, listed
    takenOut.push({ from, to });
    ref.imagePath = to;
    noteRenamed(work, ref.id, "imagePath", rel, to);
    toRetire.push(item);
    mark(pictureBack, work, to, ref.id);
  }
  const pictures = pictureBack.get(work.meta.id);
  if (pictures?.size) {
    let used: string[] | null = null;
    for (const ref of cur.references ?? []) {
      const rel = ref.imagePath;
      const next = workById.get(ref.id);
      if (!rel || !next || pictures.get(rel) !== ref.id || next.imagePath === rel) continue;
      used ??= productionMediaRefs(work);
      if (used.includes(rel)) continue; // something still shows it
      try {
        const item = moveToTrash(work, ref, "picture", ["imagePath"]);
        if (item.files.length) putIn.push(item);
        else retireItem(work, item);
      } catch { /* the file stays in references/ */ }
    }
  }
  return {
    commit: () => { for (const item of toRetire) retireItem(work, item); },
    rollback: () => {
      for (const m of [...takenOut].reverse()) mediaFiles.moveFile(work, m.to, m.from);
      for (const item of putIn) putBack(work, item);
      renamedTo.set(work.meta.id, renamesBefore); // no file kept a new name
    },
  };
}

// ---------------------------------------------------------------- stores outside the document

/** A store's parsed content, ready for the sweep. */
export function externalUsageFromValue(label: string, value: unknown): ExternalUsageSource {
  return { label, texts: stringsIn(value), names: pictureNamesIn(value) };
}

/** A store kept as one JSON file. Absent file: nothing to count. A file that
 *  is there but can't be parsed is swept as raw text (its quoted strings), so
 *  an unreadable store can only keep references, never release them. */
export function externalUsageFromFile(label: string, file: string): ExternalUsageSource | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Couldn't read ${label} to check which references it uses, so nothing was purged.`);
  }
  try {
    return externalUsageFromValue(label, JSON.parse(raw));
  } catch {
    return { label, texts: raw.split('"').map((s) => s.replace(/\\\\/g, "/")) };
  }
}

/**
 * Everything outside the project document that can hold a use of a reference,
 * for one production:
 *  - the Image Suite's session file and the 3D Suite's document, read raw (a
 *    damaged file is still swept as text; one that can't be read at all stops
 *    the purge);
 *  - every job the queue still holds — running, waiting, and finished ones
 *    too, since any of them can be retried with the references it was sent
 *    with.
 */
export function collectExternalUsage(stores: { suiteFile: string; model3dFile: string; jobs: readonly unknown[] }): ExternalUsageSource[] {
  const sources: ExternalUsageSource[] = [];
  const suite = externalUsageFromFile("the Image Suite", stores.suiteFile);
  if (suite) sources.push(suite);
  const model3d = externalUsageFromFile("the 3D Suite", stores.model3dFile);
  if (model3d) sources.push(model3d);
  if (stores.jobs.length) sources.push(externalUsageFromValue("a job in the queue", stores.jobs));
  return sources;
}

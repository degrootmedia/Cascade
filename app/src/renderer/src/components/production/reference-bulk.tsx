/**
 * What the Design page does to a selection of references: save them to a
 * folder, rename them, delete them. Each is one action however many are
 * selected: one dialog, one question, one save in main (so one undo step for
 * a rename or a delete; a save to disk changes nothing in the project and has
 * nothing to undo).
 *
 * `useReferenceBulk` holds the state and talks to main; the three dialogs
 * below only draw what they are given.
 *
 *  - Save: main asks for the folder once and writes one file per reference,
 *    named after the reference. What could not be saved is listed by name
 *    with the reason, and "Retry" tries only those, into the same folder.
 *  - Rename: one name, numbered in the order the page shows the references
 *    ("Hero 1", "Hero 2", …). The list shows every old name beside its new
 *    one before anything changes, worked out by the function main uses
 *    (`planReferenceRenames`), and says where a name was taken. A reference
 *    outside the selection that the rename moves is listed too: one that
 *    makes room for a name of its own family, and a video's 720p copy.
 *  - Delete: one question, naming how many and which of them are in use, in
 *    the words a single delete uses. They go to the Trash. One that could not
 *    be moved is reported by name; the others still go.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CustomRef, Production, ReferenceBulkDeleteResult, ReferenceSaveResult } from "../../../../shared/ipc.js";
import { numberedRenameNames, planReferenceRenames, referenceNameError, referenceSaveFileName, type PlannedRename } from "../../../../shared/ref-names.js";
import { formatReferenceUsage, referenceUsage } from "../../../../shared/reference-usage.js";
import { Backdrop } from "./reference-trash.js";

const plural = (n: number, one = "reference", many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const words = (e: unknown): string => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "").replace(/^Error:\s*/, "");

/** The preview of "Rename N references…": every reference, its name now and its name after.
 *  `castNames` are the names of the project's characters and products, which main never
 *  takes from the reference that has one (`planReferenceRenames`, `fixed`). */
export function renamePreview(all: ReadonlyArray<{ id: string; name: string; media?: string }>, selected: ReadonlyArray<{ id: string; name: string }>, base: string, castNames: readonly string[] = []): PlannedRename[] {
  const names = numberedRenameNames(base, selected.length);
  return planReferenceRenames(all, selected.map((r, i) => ({ id: r.id, name: names[i] ?? "" })), { fixed: castNames });
}

/* ---------- rename ---------- */

export function BulkRenameDialog({ refs, allRefs, castNames, busy, error, onConfirm, onClose }: {
  /** The selection, in page order. */
  refs: CustomRef[];
  /** Every reference of the project: a new name must not be one of the others'. */
  allRefs: CustomRef[];
  /** The names of the project's characters and products (see `renamePreview`). */
  castNames?: readonly string[];
  busy: boolean;
  error?: string | null;
  onConfirm: (renames: Array<{ id: string; name: string }>) => void;
  onClose: () => void;
}) {
  const [base, setBase] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const problem = base.trim() ? referenceNameError(base) : null;
  const plan = useMemo(() => (base.trim() && !problem ? renamePreview(allRefs, refs, base, castNames) : []), [allRefs, refs, base, problem, castNames]);
  // The plan also lists what a rename moves besides the selection: a
  // reference that held a name one of these takes, and a 720p copy.
  const asked = plan.filter((p) => !p.madeRoomFor && !p.follows);
  const madeRoom = plan.filter((p) => p.madeRoomFor).length;
  const renumbered = asked.filter((p) => p.to !== p.asked).length;
  const changing = plan.filter((p) => p.to !== p.from).length;
  const ready = plan.length > 0 && changing > 0 && !busy;
  const close = (): void => { if (!busy) onClose(); };
  return (
    <Backdrop label={`Rename ${plural(refs.length)}`} className="prod-ref-bulk prod-ref-bulk-rename" onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); if (ready) onConfirm(asked.map((p) => ({ id: p.id, name: p.asked }))); }}>
        <h3>Rename {plural(refs.length)}</h3>
        <label className="name-prompt-label" htmlFor="prod-ref-bulk-name">One name for all of them. Each gets a number, in the order they are shown.</label>
        <input id="prod-ref-bulk-name" ref={inputRef} className="name-prompt-input" value={base} placeholder="Hero" maxLength={60} disabled={busy} onChange={(e) => setBase(e.target.value)} />
        {problem && <p className="name-prompt-error" role="alert">{problem}</p>}
        {!base.trim() && <p className="hint">Type a name to see what each reference will be called. Nothing changes until you press Rename.</p>}
        {plan.length > 0 && (
          <>
            <ul className="prod-ref-purge-list prod-ref-bulk-preview" aria-label="Old name and new name of each reference">
              {plan.map((p) => (
                <li key={p.id} data-taken={(!p.madeRoomFor && !p.follows && p.to !== p.asked) || undefined} data-moved={p.madeRoomFor ? "room" : p.follows ? "copy" : undefined}>
                  <span className="prod-ref-bulk-old">{p.from}</span>
                  <span className="prod-ref-bulk-arrow" aria-hidden="true">→</span>
                  <span className="prod-ref-bulk-new">{p.to}</span>
                  {p.madeRoomFor && <span className="prod-ref-bulk-flag">not selected: its name goes to “{plan.find((x) => x.id === p.madeRoomFor)?.from ?? p.from}”</span>}
                  {p.follows && <span className="prod-ref-bulk-flag quiet">the 720p copy follows its video</span>}
                  {!p.madeRoomFor && !p.follows && p.to !== p.asked && <span className="prod-ref-bulk-flag">“{p.asked}” is another reference’s name</span>}
                  {!p.madeRoomFor && !p.follows && p.to === p.from && <span className="prod-ref-bulk-flag quiet">already its name</span>}
                </li>
              ))}
            </ul>
            {madeRoom > 0 && (
              <p className="name-prompt-note name-prompt-taken" role="status">
                {madeRoom === 1 ? "One name here is taken" : `${madeRoom} names here are taken`} from a reference of the same name that is not selected. {madeRoom === 1 ? "That reference gets" : "Those references get"} the next free number, so no two share a name.
              </p>
            )}
            {renumbered > 0 && (
              <p className="name-prompt-note name-prompt-taken" role="status">
                {renumbered === 1 ? "One of these names belongs" : `${renumbered} of these names belong`} to a reference that is not selected, so {renumbered === 1 ? "it is" : "they are"} numbered .001 as a single rename would. Nothing is overwritten.
              </p>
            )}
            <p className="hint">Prompts that cite these references follow the new names. Cards, categories and links stay as they are. One Undo puts every name back.</p>
          </>
        )}
        {error && <p className="name-prompt-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={!ready}>{busy ? "Renaming…" : `Rename ${plural(refs.length)}`}</button>
        </div>
      </form>
    </Backdrop>
  );
}

/* ---------- delete ---------- */

export function BulkDeleteDialog({ refs, reasons, unchecked, busy, error, failed, deletedCount, onConfirm, onClose }: {
  refs: CustomRef[];
  /** Where each is used (`referencesDeleteReasons`); null while main is asked. */
  reasons: Record<string, string[]> | null;
  /** Why the check could not be made, when it could not: unknown counts as used. */
  unchecked?: string;
  busy: boolean;
  error?: string | null;
  /** Set once the delete has run and some stayed: the dialog turns into the report. */
  failed?: ReferenceBulkDeleteResult["failed"] | null;
  deletedCount?: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const close = (): void => { if (!busy) onClose(); };
  const n = refs.length;
  const inUse = reasons ? refs.filter((r) => (reasons[r.id] ?? []).length > 0) : [];
  if (failed) {
    return (
      <Backdrop label="Delete references" className="prod-ref-bulk prod-ref-bulk-delete" onClose={onClose}>
        <h3>{failed.length === 1 ? "One reference was not deleted" : `${failed.length} references were not deleted`}</h3>
        <p role="status">{deletedCount ? `Moved ${plural(deletedCount)} to the Trash.` : "Nothing was moved."} {failed.length === 1 ? "This one is" : "These are"} still in the project:</p>
        <ul className="prod-ref-purge-list" aria-label="References that were not deleted">
          {failed.map((f) => (
            <li key={f.id}><span className="prod-ref-purge-name">{f.name}</span><span className="prod-ref-purge-why">{f.reason}</span></li>
          ))}
        </ul>
        <div className="modal-actions"><button type="button" className="primary" onClick={onClose}>Done</button></div>
      </Backdrop>
    );
  }
  return (
    <Backdrop label={`Delete ${plural(n)}`} className="prod-ref-bulk prod-ref-bulk-delete" onClose={close}>
      <h3>Delete {plural(n)}?</h3>
      <p className="prod-ref-purge-summary">
        {n === 1 ? "It moves" : "They move"} to the Trash, with {n === 1 ? "its file" : "their files"} unless something else in the project shares {n === 1 ? "that file" : "a file"}, and can be restored from there. One Undo brings {n === 1 ? "it" : "them all"} back.
      </p>
      {!reasons && !unchecked && <p className="hint" role="status">Checking where they are used…</p>}
      {unchecked && <p className="name-prompt-note" role="status">Cascade couldn't check every place they might be used ({unchecked}).</p>}
      {inUse.length > 0 && (
        <>
          <p className="name-prompt-note" role="status">
            <strong>{inUse.length === n ? (n === 1 ? "It is in use." : `All ${n} are in use.`) : `${inUse.length} of them ${inUse.length === 1 ? "is" : "are"} in use.`}</strong> Deleting removes {inUse.length === 1 ? "it" : "them"} from those places, or leaves them without it. Restoring does not put {inUse.length === 1 ? "it" : "them"} back where {inUse.length === 1 ? "it was" : "they were"} used.
          </p>
          <ul className="prod-ref-purge-list" aria-label="References in use">
            {inUse.map((r) => {
              const why = reasons?.[r.id] ?? [];
              return <li key={r.id}><span className="prod-ref-purge-name">{r.name}</span><span className="prod-ref-purge-why">{why.slice(0, 3).join(" · ")}{why.length > 3 ? ` · and ${why.length - 3} more` : ""}</span></li>;
            })}
          </ul>
        </>
      )}
      {reasons && !inUse.length && !unchecked && <p className="hint">Nothing in this project uses {n === 1 ? "it" : "any of them"}.</p>}
      {error && <p className="name-prompt-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" onClick={close} disabled={busy}>Cancel</button>
        <button type="button" className="danger" disabled={busy || (!reasons && !unchecked)} onClick={onConfirm}>{busy ? "Deleting…" : `Delete ${plural(n)}`}</button>
      </div>
    </Backdrop>
  );
}

/* ---------- save to a folder ---------- */

export function ReferenceSaveReport({ result, busy, onRetry, onClose }: {
  result: ReferenceSaveResult;
  busy: boolean;
  /** Try again only what failed, into the same folder. */
  onRetry: (ids: string[]) => void;
  onClose: () => void;
}) {
  const saved = result.items.filter((i) => i.status === "saved");
  const already = result.items.filter((i) => i.status === "already");
  const failed = result.items.filter((i) => i.status === "failed");
  const renamed = saved.filter((i) => i.file && i.file !== referenceSaveFileName(i.name, i.file));
  const close = (): void => { if (!busy) onClose(); };
  return (
    <Backdrop label="Save references" className="prod-ref-bulk prod-ref-bulk-save" onClose={close}>
      <h3>{failed.length ? `${failed.length} of ${plural(result.items.length)} ${failed.length === 1 ? "was" : "were"} not saved` : `Saved ${plural(result.items.length)}`}</h3>
      <p className="prod-ref-purge-summary" role="status">
        {saved.length ? `${plural(saved.length, "file")} written to ` : already.length ? "Nothing new was written to " : "Nothing was written to "}
        <code>{result.folder}</code>.
        {already.length > 0 && ` ${already.length === 1 ? "One was" : `${already.length} were`} already there, the same file, so no second copy was made.`}
      </p>
      {renamed.length > 0 && (
        <p className="hint">{renamed.length === 1 ? "One file" : `${renamed.length} files`} got a numbered name because a different file already had the reference's name: {renamed.map((i) => i.file).join(", ")}. Nothing was overwritten.</p>
      )}
      {failed.length > 0 && (
        <ul className="prod-ref-purge-list" aria-label="References that were not saved">
          {failed.map((f) => (
            <li key={f.id}><span className="prod-ref-purge-name">{f.name || "A reference"}</span><span className="prod-ref-purge-why">{f.reason}</span></li>
          ))}
        </ul>
      )}
      <div className="modal-actions">
        {failed.length > 0 && <button type="button" disabled={busy} onClick={() => onRetry(failed.map((f) => f.id))}>{busy ? "Trying again…" : `Retry the ${failed.length === 1 ? "one" : failed.length} that failed`}</button>}
        <button type="button" className="primary" disabled={busy} onClick={onClose}>Done</button>
      </div>
    </Backdrop>
  );
}

/* ---------- the state behind them ---------- */

type BulkState =
  | { kind: "rename"; ids: string[]; busy: boolean; error: string | null }
  | { kind: "delete"; ids: string[]; reasons: Record<string, string[]> | null; unchecked: string; busy: boolean; error: string | null; failed: ReferenceBulkDeleteResult["failed"] | null; deletedCount: number }
  | { kind: "save"; result: ReferenceSaveResult; busy: boolean };

export interface ReferenceBulk {
  /** Save the files to disk: one reference through the save dialog, several into a folder. */
  save(ids: string[]): void;
  /** Open "Rename N references…". */
  rename(ids: string[]): void;
  /** Open "Delete N references?". */
  remove(ids: string[]): void;
  /** The open dialog, if any: render it once, anywhere in the page. */
  dialogs: ReactNode;
}

export function useReferenceBulk({ production, onChanged, onError }: {
  /** The project on the page (read when an action starts and when its answer arrives). */
  production: () => Production | null;
  /** Main changed the project (a rename, a delete): show its answer. */
  onChanged: (next: Production) => void;
  /** A problem with no dialog of its own to say it in (saving one reference). */
  onError: (message: string | null) => void;
}): ReferenceBulk {
  const [state, setState] = useState<BulkState | null>(null);
  const prodId = production()?.meta.id ?? "";
  // The dialogs speak about one project: another one opening closes them.
  useEffect(() => { setState(null); }, [prodId]);
  const still = useCallback((id: string) => production()?.meta.id === id, [production]);

  const save = useCallback((ids: string[], folder?: string) => {
    const current = production();
    if (!current || !ids.length) return;
    const id = current.meta.id;
    onError(null);
    if (folder) setState((s) => (s?.kind === "save" ? { ...s, busy: true } : s));
    void window.cascade.saveReferencesAs(id, ids, folder).then((res) => {
      if (!still(id)) return;
      if (!res.folder) return; // the dialog was closed: nothing was saved
      if (ids.length === 1 && !folder) {
        const failed = res.items.find((i) => i.status === "failed");
        if (failed) onError(`Couldn't save “${failed.name || "that reference"}”: ${failed.reason}.`);
        return;
      }
      setState((s) => {
        // A retry reports on the whole save: what had worked stays in the list.
        const earlier = folder && s?.kind === "save" ? s.result.items.filter((i) => !res.items.some((r) => r.id === i.id)) : [];
        return { kind: "save", result: { folder: res.folder, items: [...earlier, ...res.items] }, busy: false };
      });
    }).catch((e) => {
      if (!still(id)) return;
      setState((s) => (s?.kind === "save" ? { ...s, busy: false } : s));
      onError(`Couldn't save the references: ${words(e)}`);
    });
  }, [production, onError, still]);

  const rename = useCallback((ids: string[]) => {
    if (production() && ids.length) setState({ kind: "rename", ids, busy: false, error: null });
  }, [production]);

  const confirmRename = useCallback((renames: Array<{ id: string; name: string }>) => {
    const current = production();
    if (!current) return;
    const id = current.meta.id;
    setState((s) => (s?.kind === "rename" ? { ...s, busy: true, error: null } : s));
    void window.cascade.renameReferences(id, renames).then((res) => {
      if (!still(id)) return;
      onChanged(res.production);
      setState(null);
    }).catch((e) => {
      if (still(id)) setState((s) => (s?.kind === "rename" ? { ...s, busy: false, error: words(e) } : s));
    });
  }, [production, onChanged, still]);

  const remove = useCallback((ids: string[]) => {
    const current = production();
    if (!current || !ids.length) return;
    const id = current.meta.id;
    setState({ kind: "delete", ids, reasons: null, unchecked: "", busy: false, error: null, failed: null, deletedCount: 0 });
    const same = (s: BulkState | null): s is Extract<BulkState, { kind: "delete" }> => s?.kind === "delete" && s.ids === ids;
    void window.cascade.referencesDeleteReasons(id, ids).then((reasons) => {
      if (still(id)) setState((s) => (same(s) ? { ...s, reasons } : s));
    }).catch((e) => {
      // The check failed: say so, name what the page itself knows to be in
      // use (as a single delete does), and let the person decide knowing it.
      if (!still(id)) return;
      const usage = referenceUsage(current);
      const known: Record<string, string[]> = {};
      for (const refId of ids) {
        const use = usage.get(refId);
        if (use) known[refId] = [formatReferenceUsage(use)];
      }
      setState((s) => (same(s) ? { ...s, reasons: known, unchecked: words(e) } : s));
    });
  }, [production, still]);

  const confirmDelete = useCallback(() => {
    const current = production();
    if (!current || state?.kind !== "delete") return;
    const id = current.meta.id;
    const ids = state.ids;
    setState((s) => (s?.kind === "delete" ? { ...s, busy: true, error: null } : s));
    void window.cascade.deleteReferences(id, ids).then((res) => {
      if (!still(id)) return;
      onChanged(res.production);
      setState((s) => (s?.kind !== "delete" ? s : res.failed.length ? { ...s, busy: false, failed: res.failed, deletedCount: res.deleted.length } : null));
    }).catch((e) => {
      if (still(id)) setState((s) => (s?.kind === "delete" ? { ...s, busy: false, error: words(e) } : s));
    });
  }, [production, state, onChanged, still]);

  const close = useCallback(() => setState(null), []);
  const all = production()?.references ?? [];
  const picked = (ids: string[]): CustomRef[] => ids.map((id) => all.find((r) => r.id === id)).filter((r): r is CustomRef => !!r);
  let dialogs: ReactNode = null;
  // A dialog asks about references that are in the project: if they have all gone meanwhile, it has nothing to ask.
  if (state?.kind === "rename" && picked(state.ids).length) {
    const cast = [...(production()?.characters ?? []), ...(production()?.products ?? [])].map((e) => e.name).filter((n) => typeof n === "string");
    dialogs = <BulkRenameDialog refs={picked(state.ids)} allRefs={all} castNames={cast} busy={state.busy} error={state.error} onConfirm={confirmRename} onClose={close} />;
  } else if (state?.kind === "delete" && (state.failed || picked(state.ids).length)) {
    // Once it has run, the references are gone from the project: the report needs only the count.
    dialogs = <BulkDeleteDialog refs={state.failed ? [] : picked(state.ids)} reasons={state.reasons} unchecked={state.unchecked} busy={state.busy} error={state.error} failed={state.failed} deletedCount={state.deletedCount} onConfirm={confirmDelete} onClose={close} />;
  } else if (state?.kind === "save") {
    dialogs = <ReferenceSaveReport result={state.result} busy={state.busy} onRetry={(ids) => save(ids, state.result.folder ?? undefined)} onClose={close} />;
  }
  return { save: (ids) => save(ids), rename, remove, dialogs };
}

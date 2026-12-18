import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { collisionFreeRefName, referenceNameError, sanitizeReferenceName } from "../../../shared/ref-names.js";
import { REFERENCE_CATEGORY_NAME_MAX, cleanReferenceCategoryName, findReferenceCategoryByName, referenceCategoryNameError } from "../../../shared/ref-categories.js";

/**
 * The one name-entry prompt for the renderer, mirroring ConfirmDialog: call
 * `askName(...)` (or `askReferenceSave(...)` for the name + category variant)
 * from anywhere; the `<NamePromptHost />` mounted once in App renders it.
 * Promise-based, one dialog at a time (later calls queue),
 * Escape/backdrop cancels (resolves null), Enter confirms. Without a
 * mounted host it resolves null (never invents a name on a guess).
 *
 * The reference-save variant accepts an async `onConfirm` commit: the
 * dialog then stays OPEN with a busy Save while the commit runs, an error
 * returned (or thrown) keeps it open with an inline message so the user can
 * retry, and it resolves + closes only once the commit reports success.
 * While busy, cancel/backdrop/Escape/double-submit are all inert — a
 * commit in flight is never silently dismissed or run twice.
 *
 * With `onCreateCategory`, the category dropdown carries a pinned
 * "New category…" entry: choosing it swaps the dropdown for a name field
 * (Enter/Create confirms, Escape/Cancel goes back to the dropdown as it
 * was). The created category — or the existing one of that name — is
 * selected for the reference being saved; a failure stays in the field
 * with an inline message and the rest of the dialog untouched.
 */
export interface AskNameOptions {
  title: string;
  initial: string;
  label?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Inline validation: return an error message, or null when acceptable. */
  validate?: (value: string) => string | null;
}

export interface AskReferenceSaveOptions {
  title: string;
  initialName: string;
  /** The production's reference categories; Uncategorized is always offered. */
  categories: { id: string; name: string }[];
  /** Pre-selected category (e.g. the panel a file was dropped on). */
  defaultCategoryId?: string;
  /** The names the production's references have now. With them the popup
   *  says, before Save, what a name that is taken will be saved as
   *  (`collisionFreeRefName`: "Hero" → "Hero.001"). */
  existingNames?: readonly string[];
  label?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /**
   * Async commit run while the dialog stays open (busy Save, dismissal
   * blocked). Return an error message to keep the dialog open for retry,
   * or null on success (dialog resolves with the choice and closes).
   * Throwing is treated as returning the thrown message.
   */
  onConfirm?: (choice: ReferenceSaveChoice) => Promise<string | null>;
  /** Save button label while `onConfirm` runs. Defaults to "Saving…". */
  busyLabel?: string;
  /**
   * Offers "New category…" in the dropdown. Called with the trimmed name;
   * resolves once the category is saved in the production (`existed` when
   * one of that name was already there and nothing was added). A rejection
   * keeps the name field open with the reason. Callers pass
   * `referenceCategoryCreator` (reference-category-create.ts).
   */
  onCreateCategory?: (name: string) => Promise<CreatedReferenceCategory>;
}

export interface CreatedReferenceCategory {
  id: string;
  name: string;
  existed?: boolean;
}

/** The dropdown entry that opens the new-category name field (never a category id). */
export const NEW_CATEGORY_OPTION = "__new-category__";

export interface ReferenceSaveChoice {
  name: string;
  /** Absent means uncategorized. */
  categoryId?: string;
}

type Pending = { seq: number } & (
  | ({ kind: "name" } & AskNameOptions & { resolve: (name: string | null) => void })
  | ({ kind: "referenceSave" } & AskReferenceSaveOptions & { resolve: (choice: ReferenceSaveChoice | null) => void })
);

let hostQueue: Pending[] = [];
let hostWake: (() => void) | null = null;
/** One number per dialog asked for: what makes each one a form of its own. */
let hostSeq = 0;

export function askName(opts: AskNameOptions): Promise<string | null> {
  if (!hostWake) return Promise.resolve(null);
  return new Promise((resolve) => {
    hostQueue.push({ seq: ++hostSeq, kind: "name", ...opts, resolve });
    hostWake?.();
  });
}

/** Ask how a brand-new reference should be named and categorized. Resolves
 *  null on cancel — callers must create nothing in that case. */
export function askReferenceSave(opts: AskReferenceSaveOptions): Promise<ReferenceSaveChoice | null> {
  if (!hostWake) return Promise.resolve(null);
  return new Promise((resolve) => {
    hostQueue.push({ seq: ++hostSeq, kind: "referenceSave", ...opts, resolve });
    hostWake?.();
  });
}

export function NamePromptHost() {
  const [current, setCurrent] = useState<Pending | null>(null);

  useEffect(() => {
    const pump = () => setCurrent((c) => c ?? hostQueue.shift() ?? null);
    hostWake = pump;
    pump();
    return () => {
      if (hostWake === pump) hostWake = null;
    };
  }, []);

  if (!current) return null;
  // One form per dialog (the key): each starts with its own suggestion
  // already in the field, and nothing of the dialog before it.
  return <NamePromptForm key={current.seq} current={current} onSettled={() => setCurrent(hostQueue.shift() ?? null)} />;
}

function NamePromptForm({ current, onSettled }: { current: Pending; onSettled: () => void }) {
  const [value, setValue] = useState(() => (current.kind === "name" ? current.initial : current.initialName));
  const [categoryId, setCategoryId] = useState(() =>
    current.kind === "referenceSave" && current.defaultCategoryId && current.categories.some((c) => c.id === current.defaultCategoryId)
      ? current.defaultCategoryId
      : "",
  );
  const [error, setError] = useState<string | null>(null);
  // What is in flight: the reference commit, or a new category being made.
  const [busy, setBusy] = useState<"save" | "category" | null>(null);
  // The new-category name field: null while the dropdown shows.
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [categoryNote, setCategoryNote] = useState<string | null>(null);
  // Categories made from this dialog (its `categories` were read when it opened).
  const [madeCategories, setMadeCategories] = useState<{ id: string; name: string }[]>([]);
  const formRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const newCategoryRef = useRef<HTMLInputElement | null>(null);
  // Synchronous mirrors for the settle guards: state alone can't stop a
  // double-submit dispatched before the busy render lands.
  const busyRef = useRef(false);
  const settledRef = useRef<Pending | null>(null);
  // The person has typed in the name field: its text is theirs from then on.
  const typedRef = useRef(false);

  // Focus the name and select the suggestion, so typing replaces it whole.
  // Done as the form appears, with the suggestion already in the field. It
  // used to be two steps (the suggestion set in one render, the selection made
  // in an animation frame): when the frame ran first the selection was made on
  // the field as it was before and was lost once the suggestion arrived, so
  // the typed name was added to the end of the suggestion ("Saved Ref_001My
  // name"); when the frame ran late it selected what the person had typed so
  // far, and the next key replaced it.
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    // Something may take the focus back as the surface that asked closes (a
    // menu, a lightbox). One look a frame later returns it, and only then:
    // never once the person has typed, clicked into the field, or moved to
    // another field of this form.
    const frame = requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field || typedRef.current || formRef.current?.contains(document.activeElement)) return;
      field.focus();
      field.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // The name field takes focus when it opens (and again once a failed create
  // re-enables it); the dropdown takes it back when the field closes.
  const entering = newCategory !== null;
  const wasEnteringRef = useRef(false);
  useEffect(() => {
    if (entering && !busy) newCategoryRef.current?.focus();
    else if (!entering && wasEnteringRef.current) selectRef.current?.focus();
    wasEnteringRef.current = entering;
  }, [entering, busy]);

  // A name another reference has is numbered on save: say which name it will be.
  const wantedName = current.kind === "referenceSave" ? sanitizeReferenceName(value) : "";
  const savedAs = current.kind === "referenceSave" && current.existingNames && wantedName ? collisionFreeRefName(current.existingNames, wantedName) : wantedName;

  const categories = current.kind === "referenceSave"
    ? [...current.categories, ...madeCategories.filter((m) => !current.categories.some((c) => c.id === m.id))]
    : [];
  const openNewCategory = () => {
    setNewCategory("");
    setCategoryError(null);
    setCategoryNote(null);
  };
  /** Back to the dropdown as it was: nothing made, the selection unchanged. */
  const closeNewCategory = () => {
    if (busyRef.current) return;
    setNewCategory(null);
    setCategoryError(null);
  };
  const createCategory = () => {
    if (current.kind !== "referenceSave" || !current.onCreateCategory || newCategory === null) return;
    if (busyRef.current || settledRef.current === current) return;
    const invalid = referenceCategoryNameError(newCategory);
    if (invalid) { setCategoryError(invalid); return; }
    const select = (c: { id: string; name: string }, existed: boolean) => {
      setMadeCategories((made) => (made.some((m) => m.id === c.id) ? made : [...made, { id: c.id, name: c.name }]));
      setCategoryId(c.id);
      setCategoryNote(existed ? `A category named “${c.name}” already exists, so it is selected instead of making a second one.` : `Category “${c.name}” created and selected.`);
      setCategoryError(null);
      setNewCategory(null);
    };
    const known = findReferenceCategoryByName(categories, newCategory);
    if (known) { select(known, true); return; }
    const pending = current;
    const create = current.onCreateCategory;
    busyRef.current = true;
    setBusy("category");
    setCategoryError(null);
    void (async () => {
      let made: CreatedReferenceCategory | null = null;
      let reason = "";
      try {
        made = await create(cleanReferenceCategoryName(newCategory));
      } catch (createErr) {
        // The error's words alone: Electron puts "Error invoking remote method '…':" and the error's class in front.
        reason = (createErr instanceof Error ? createErr.message : String(createErr))
          .replace(/^Error:\s*/, "")
          .replace(/^Error invoking remote method '[^']+':\s*/, "")
          .replace(/^(?:[A-Za-z]*Error:\s*)+/, "")
          .replace(/[.\s]+$/, "");
      }
      if (settledRef.current === pending) return;
      busyRef.current = false;
      setBusy(null);
      if (!made) {
        setCategoryError(`Couldn't create the category${reason ? `: ${reason}` : ""}. Nothing else was changed — try again, or cancel and pick an existing category.`);
        return;
      }
      select(made, made.existed === true);
    })();
  };

  /** Resolve `pending` exactly once and advance to the next queued dialog. */
  const settle = (pending: Pending, result: string | ReferenceSaveChoice | null) => {
    if (settledRef.current === pending) return;
    settledRef.current = pending;
    if (pending.kind === "name") pending.resolve(result as string | null);
    else pending.resolve(result as ReferenceSaveChoice | null);
    busyRef.current = false;
    onSettled();
  };
  const settleNull = () => {
    if (busyRef.current) return; // a commit in flight is never dismissed
    settle(current, null);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current || settledRef.current === current) return;
    if (current.kind === "name") {
      const err = current.validate?.(value) ?? null;
      if (err) { setError(err); return; }
      settle(current, value);
      return;
    }
    // An open name field is an unfinished choice: never save past it.
    if (newCategory !== null) {
      setCategoryError("Create the new category, or cancel it to pick an existing one.");
      newCategoryRef.current?.focus();
      return;
    }
    const err = referenceNameError(value);
    if (err) { setError(err); return; }
    const choice: ReferenceSaveChoice = { name: value.trim(), categoryId: categoryId || undefined };
    if (!current.onConfirm) {
      settle(current, choice);
      return;
    }
    // Commit inside the dialog: busy until it reports success (settle) or
    // failure (inline error, dialog retained for retry).
    const pending = current;
    const commit = current.onConfirm;
    busyRef.current = true;
    setBusy("save");
    setError(null);
    void (async () => {
      let failure: string | null;
      try {
        failure = await commit(choice);
      } catch (commitErr) {
        failure = String(commitErr).replace(/^Error:\s*/, "");
      }
      if (failure) {
        busyRef.current = false;
        setBusy(null);
        setError(failure);
        return;
      }
      settle(pending, choice);
    })();
  };

  return createPortal(
    <div
      className="modal-backdrop confirm-layer"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) settleNull();
      }}
    >
      <form ref={formRef} className="modal" role="dialog" aria-modal="true" aria-label={current.title} aria-busy={busy !== null} onSubmit={submit}>
        <h3>{current.title}</h3>
        {current.label && <p>{current.label}</p>}
        <input
          ref={inputRef}
          className="name-prompt-input"
          type="text"
          value={value}
          disabled={busy !== null}
          onChange={(e) => { typedRef.current = true; setValue(e.target.value); if (error) setError(null); }}
          onKeyDown={(e) => { if (e.key === "Escape") settleNull(); }}
          aria-label={current.title}
        />
        {savedAs !== wantedName && (
          <p className="name-prompt-note name-prompt-taken" role="status">
            A reference named “{wantedName}” already exists, so this one will be saved as “{savedAs}”.
          </p>
        )}
        {current.kind === "referenceSave" && (
          <>
            <label className="name-prompt-label" htmlFor={entering ? "name-prompt-new-category" : "name-prompt-category"}>
              {entering ? "New category" : "Category"}
            </label>
            {entering ? (
              <div className="name-prompt-new-category">
                <input
                  ref={newCategoryRef}
                  id="name-prompt-new-category"
                  className="name-prompt-input"
                  type="text"
                  value={newCategory}
                  maxLength={REFERENCE_CATEGORY_NAME_MAX}
                  placeholder="Category name"
                  disabled={busy !== null}
                  onChange={(e) => { setNewCategory(e.target.value); if (categoryError) setCategoryError(null); }}
                  onKeyDown={(e) => {
                    // Both keys act on the field alone: Enter must not save
                    // the reference, Escape must not cancel the whole dialog.
                    if (e.key === "Enter") { e.preventDefault(); createCategory(); }
                    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeNewCategory(); }
                  }}
                  aria-label="New category name"
                />
                <button type="button" className="primary" disabled={busy !== null} onClick={createCategory}>
                  {busy === "category" ? "Creating…" : "Create"}
                </button>
                <button type="button" disabled={busy !== null} onClick={closeNewCategory} title="Back to the category list (Esc)">
                  Back
                </button>
              </div>
            ) : (
              <select
                ref={selectRef}
                id="name-prompt-category"
                className="name-prompt-input name-prompt-select"
                value={categoryId}
                disabled={busy !== null}
                onChange={(e) => {
                  if (e.target.value === NEW_CATEGORY_OPTION) { openNewCategory(); return; }
                  setCategoryId(e.target.value);
                  setCategoryNote(null);
                }}
                onKeyDown={(e) => { if (e.key === "Escape") settleNull(); }}
                aria-label="Reference category"
              >
                {current.onCreateCategory && (
                  <>
                    <option value={NEW_CATEGORY_OPTION} className="name-prompt-new-option">＋ New category…</option>
                    <option disabled className="name-prompt-option-rule">────────────</option>
                  </>
                )}
                <option value="">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            )}
            {categoryError && <p className="name-prompt-error" role="alert">{categoryError}</p>}
            {categoryNote && !entering && <p className="name-prompt-note" role="status">{categoryNote}</p>}
          </>
        )}
        {error && <p className="name-prompt-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" disabled={busy !== null} onClick={settleNull}>
            {current.cancelLabel ?? "Cancel"}
          </button>
          <button type="submit" className="primary" disabled={busy !== null || entering} title={entering ? "Create the new category, or go back to the list, first" : undefined}>
            {busy === "save" ? (current.kind === "referenceSave" ? current.busyLabel ?? "Saving…" : "Saving…") : current.confirmLabel ?? "Save"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

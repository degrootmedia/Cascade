/**
 * Reference naming helpers shared by the renderer (the save-time name
 * prompt's suggestion + inline validation) and main (the authoritative
 * sanitize on save). A reference name becomes an `@[name]` prompt tag, so
 * brackets and `@` can never be part of one, and path separators can't
 * either (the name also seeds the copied file's name).
 */

/** Strip tag/path-hostile characters, collapse whitespace, cap length. */
export function sanitizeReferenceName(raw: string): string {
  return raw
    .replace(/[\[\]@/\\:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
    .trim();
}

/** Why a user-typed name can't be used as-is, or null when it's fine. */
export function referenceNameError(raw: string): string | null {
  if (!raw.trim()) return "A name is required.";
  if (/[\[\]@]/.test(raw)) return "Names can't contain [ ] or @ - they become @[name] tags in prompts.";
  if (/[/\\:*?"<>|]/.test(raw)) return "Names can't contain / \\ : * ? \" < > | - the name also names the saved file.";
  if (sanitizeReferenceName(raw).length === 0) return "That name has no usable characters.";
  return null;
}

/** The longest a reference name may be (`sanitizeReferenceName` cuts here). */
const REF_NAME_MAX = 64;
/** The number a taken name was given, as Blender writes it: a dot and three
 *  digits (".001"; four from the thousandth on). */
const COLLISION_SUFFIX = /\.(\d{3,})$/;

/** How names are matched: the way a tag finds a reference (`refLookupKey`:
 *  without regard to letter case, spacing, or the characters a name cannot
 *  hold). Two names a tag cannot tell apart are one name. */
const nameKey = (name: string | null | undefined): string => sanitizeReferenceName(typeof name === "string" ? name : "").toLowerCase();

/**
 * A name as its root and its number: "Hero.002" is root "Hero", number 2;
 * "Hero" is root "Hero" with no number. Only the number the app itself gives
 * counts (a dot and three or more digits), so "Take 2.5" is all root.
 */
export function splitRefNameNumber(name: string): { root: string; number: number | null } {
  const trimmed = (name ?? "").trim();
  const m = COLLISION_SUFFIX.exec(trimmed);
  const root = m ? trimmed.slice(0, m.index).trimEnd() : trimmed;
  // A name that is nothing but a number (".001") has no root to share.
  return m && root ? { root, number: Number(m[1]) } : { root: trimmed, number: null };
}

/** True when two names are one family: the same root, whatever their numbers
 *  ("Hero.001" and "Hero", "Hero.001" and "hero.002"). */
export function sameRefNameRoot(a: string, b: string): boolean {
  return nameKey(splitRefNameNumber(a).root) === nameKey(splitRefNameNumber(b).root);
}

/**
 * The order of two reference names wherever references are sorted by name:
 * by root, then the name without a number, then by number. A family stays
 * together and in counting order ("Hero", "Hero.001", "Hero.002", and only
 * then "Hero 2"), where a plain text sort puts "Hero 2" in the middle.
 */
export function compareRefNames(a: string, b: string): number {
  const x = splitRefNameNumber(a);
  const y = splitRefNameNumber(b);
  return (
    x.root.localeCompare(y.root, undefined, { sensitivity: "base", numeric: true }) ||
    (x.number ?? -1) - (y.number ?? -1) ||
    (a ?? "").localeCompare(b ?? "")
  );
}

/**
 * The name a reference gets when it asks for `base`: `base` itself when no
 * other reference has it, else `base.001`, then `base.002`, … — the first
 * number free, as Blender names a second "Cube". The one rule for every path
 * that names a reference (each save popup and its suggestion, a rename, an
 * import, a restore from the Trash), in main and in the page, so the name a
 * person typed is always what the reference is called, numbered only when it
 * has to be. Matching ignores letter case and outer spaces. A base that
 * already ends in such a number ("Hero.001") counts on from its root
 * ("Hero.002"), never "Hero.001.001". An empty base is returned as it is: the
 * caller decides what an unnamed reference is called.
 */
export function collisionFreeRefName(existingNames: Iterable<string>, base: string): string {
  const wanted = base.trim();
  const taken = new Set<string>();
  for (const n of existingNames) taken.add(nameKey(n));
  if (!wanted || !taken.has(nameKey(wanted))) return wanted;
  // Room for the number inside the length limit.
  const stem = splitRefNameNumber(wanted).root.slice(0, REF_NAME_MAX - 4).trimEnd() || wanted;
  for (let i = 1; ; i++) {
    const candidate = `${stem}.${String(i).padStart(3, "0")}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

/**
 * A list of names with every repeat numbered: the first holder of a name
 * keeps it, each later one gets the first number free. Names that are already
 * all different come back unchanged (the same strings), so this can run on
 * every read and save of a project.
 */
export function distinctRefNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  // Every name in the list is spoken for before a repeat is numbered: the
  // second "Hero" must not take the "Hero.001" a later entry already has.
  for (const n of names) taken.add(nameKey(n));
  const seen = new Set<string>();
  return names.map((name) => {
    const key = nameKey(name);
    if (!key || !seen.has(key)) {
      seen.add(key);
      return name;
    }
    const numbered = collisionFreeRefName(taken, name);
    taken.add(nameKey(numbered));
    seen.add(nameKey(numbered));
    return numbered;
  });
}

/** The name the rule before 2026-12-17 gave a taken name: "Hero_dup", then
 *  "Hero_dup_dup", … (and such a name numbered since, "Hero_dup.001": an old
 *  project that held "Hero_dup" twice). Returns the name it was made from
 *  ("Hero"), or null for any other name. */
export function legacyDupBase(name: string): string | null {
  const trimmed = typeof name === "string" ? name.trim() : "";
  const base = trimmed.replace(/(?:_dup)+(?:\.\d{3,})?$/i, "").trimEnd();
  return base && base !== trimmed ? base : null;
}

/**
 * The file name "Save image as…" / "Save video as…" offers for a reference:
 * the reference's own name, with the type of the file it is stored in. The
 * stored file keeps the name it was first written under (a rename changes the
 * reference, not its file), so offering that name loses the one the person
 * gave. Characters a file name can't hold are dropped; a name with nothing
 * left falls back to the stored file's.
 */
export function referenceSaveFileName(name: string, storedPath: string | undefined, fallbackExt = ".png"): string {
  const stored = (storedPath ?? "").split(/[\\/]/).pop() ?? "";
  const dot = stored.lastIndexOf(".");
  const ext = dot > 0 ? stored.slice(dot).toLowerCase() : fallbackExt;
  const clean = sanitizeReferenceName(name ?? "").replace(/[. ]+$/, "");
  const base = clean || (dot > 0 ? stored.slice(0, dot) : stored) || "reference";
  return `${base}${ext}`;
}

/**
 * The names "Rename N references…" asks for: the shared name followed by a
 * running number, in the order the references are shown ("Hero 1", "Hero 2",
 * …). One reference alone takes the name as typed. The name is cut so the
 * number always fits the length limit.
 */
export function numberedRenameNames(base: string, count: number): string[] {
  const clean = sanitizeReferenceName(base ?? "");
  if (count <= 1) return count === 1 ? [clean] : [];
  const room = REF_NAME_MAX - 1 - String(count).length;
  const stem = clean.slice(0, room).trimEnd();
  return Array.from({ length: count }, (_, i) => (stem ? `${stem} ${i + 1}` : ""));
}

/** One line of a batch rename: the reference, what it is called now, what was asked, and what it will be called. */
export interface PlannedRename {
  id: string;
  from: string;
  /** The name asked for, cleaned. */
  asked: string;
  /** The name it gets: `asked`, or `asked` numbered because that name is taken. */
  to: string;
  /** Only on a reference nobody asked to rename: it held the name the
   *  reference with this id took, and is numbered to make room for it. */
  madeRoomFor?: string;
  /** Only on a reference nobody asked to rename: it is the 720p copy of the
   *  reference with this id, and is renamed with it. */
  follows?: string;
}

/** What a rename plan needs of a reference. `media` is read only to know a
 *  video from its 720p copy. */
export interface PlanRef {
  id: string;
  name: string;
  media?: string;
}

/** The name of a video reference's 720p copy. The copy is found by this name
 *  (when a generation needs it, and when deciding what is in use), so it is
 *  renamed whenever its source is (`copiesThatFollow`). */
export function ref720pName(sourceName: string): string {
  return `${(sourceName ?? "").trim() || "Reference"}_720p`;
}

/**
 * The 720p copies that follow a rename: for every reference in `changed`, the
 * reference called "<old name>_720p" becomes "<new name>_720p". Without this
 * a copy would pass to whichever reference takes its source's old name. Both
 * must be videos, as where the copy is looked up (`create720pReference`): a
 * picture someone called "Logo_720p" is nobody's copy. A copy that is being
 * renamed in its own right is left to that. `taken` is the set of names (as
 * `nameKey` matches them) in use once `changed` is done; it is kept up to
 * date here.
 */
export function copiesThatFollow(
  references: ReadonlyArray<PlanRef>,
  changed: ReadonlyArray<{ id: string; from: string; to: string }>,
  taken: Set<string>,
): PlannedRename[] {
  const planned = new Set(changed.map((c) => c.id));
  const isVideo = (id: string): boolean => references.find((r) => r.id === id)?.media === "video";
  const pairs: Array<{ copy: PlanRef; source: { id: string; to: string } }> = [];
  for (const c of changed) {
    if (!c.to || c.to === c.from || !isVideo(c.id)) continue;
    const copy = references.find((r) => !planned.has(r.id) && r.media === "video" && nameKey(r.name) === nameKey(ref720pName(c.from)));
    if (!copy) continue;
    planned.add(copy.id);
    pairs.push({ copy, source: c });
  }
  // Every copy gives up its name before any takes a new one: in a swap each
  // copy wants the name the other is leaving.
  for (const { copy } of pairs) taken.delete(nameKey(copy.name));
  return pairs.map(({ copy, source }) => {
    const to = collisionFreeRefName(taken, ref720pName(source.to));
    taken.add(nameKey(to));
    return { id: copy.id, from: copy.name, asked: copy.name, to, follows: source.id };
  });
}

/**
 * The names a rename ends with, for one reference or a batch. Each reference
 * gets the name asked for it, in the order given. A name another reference
 * holds is settled the way Blender settles it:
 *
 *  - the two names are one family (the same root: "Hero.001" asking for
 *    "Hero", "Hero" asking for "Hero.001", "Hero.001" asking for "Hero.002"):
 *    the renamed reference takes the name, and the reference that held it is
 *    numbered to make room, by the ordinary rule (the first number free). That
 *    is a swap whenever no lower number is free: "Hero.001" becomes "Hero" and
 *    the old "Hero" becomes "Hero.001". The holder is listed in the result
 *    with `madeRoomFor`;
 *  - any other name in use ("Villain" asking for "Hero"): the renamed
 *    reference is numbered ("Hero.001", or the first number free) and the
 *    holder keeps its name.
 *
 * The references being renamed give up their own names first, so one may take
 * a name another of them had; an earlier one in a batch is never made to
 * move. Used by the bulk dialog's preview and by main for every rename, so
 * what the preview shows is what happens. Ids that are not references are
 * left out. `asTyped` keeps a name as it was typed but for outer spaces (the
 * single rename on a tile, which has never cleaned names); otherwise names
 * are cleaned (`sanitizeReferenceName`). A renamed reference's 720p copy is
 * listed too, with `follows` (`copiesThatFollow`).
 *
 * `fixed` are names whose holder is never made to move: the names of the
 * project's characters and products. A tag finds a character before a
 * reference of the same name, so the reference that took "Anna" from the
 * character sheet's own reference would hand its tags to the character.
 * Asking for such a name numbers the asker, as any unrelated name does.
 */
export function planReferenceRenames(
  references: ReadonlyArray<PlanRef>,
  renames: ReadonlyArray<{ id: string; name: string }>,
  opts: { asTyped?: boolean; fixed?: Iterable<string> } = {},
): PlannedRename[] {
  const inBatch = new Set(renames.map((r) => r.id));
  const fixed = new Set<string>();
  for (const n of opts.fixed ?? []) fixed.add(nameKey(n));
  // Who holds each name, among the references that are not being renamed.
  const holders = new Map<string, PlanRef>();
  for (const r of references) {
    if (!inBatch.has(r.id) && !holders.has(nameKey(r.name))) holders.set(nameKey(r.name), r);
  }
  const taken = new Set(holders.keys());
  const out: PlannedRename[] = [];
  const moved: Array<{ holder: PlanRef; by: string }> = [];
  const seen = new Set<string>();
  for (const r of renames) {
    const ref = references.find((x) => x.id === r.id);
    if (!ref || seen.has(r.id)) continue;
    seen.add(r.id);
    const asked = opts.asTyped ? (r.name ?? "").trim() : sanitizeReferenceName(r.name ?? "");
    const holder = asked ? holders.get(nameKey(asked)) : undefined;
    let to: string;
    if (holder && !fixed.has(nameKey(asked)) && sameRefNameRoot(asked, ref.name)) {
      to = asked;
      holders.delete(nameKey(asked));
      moved.push({ holder, by: r.id });
    } else {
      to = collisionFreeRefName(taken, asked);
    }
    if (to) taken.add(nameKey(to));
    out.push({ id: r.id, from: ref.name, asked, to });
  }
  // The holders that made room are named last, once every asked name is
  // settled: each counts on from its own name to the first number free.
  for (const { holder, by } of moved) {
    const to = collisionFreeRefName(taken, holder.name);
    taken.add(nameKey(to));
    out.push({ id: holder.id, from: holder.name, asked: holder.name, to, madeRoomFor: by });
  }
  return [...out, ...copiesThatFollow(references, out, taken)];
}

/** The pre-filled suggestion for a suite export: the prompt's first line,
 *  cleaned, falling back to "Suite" (the historical automatic name). */
/** A citable reference with optional script/model names it also answers to.
 *  Aliases are how a user "slots" their own reference where the model or the
 *  script used a different name (`@[MainCharacter]` → the user's `@[Hero]`). */
export interface AliasedRef {
  id?: string;
  name: string;
  aliases?: string[];
}

/** Lookup key for a cited name: sanitized, whitespace-collapsed, lowercased. */
export function refLookupKey(name: string): string {
  return nameKey(name);
}

/** Clean a user/model-supplied alias list: sanitized, deduplicated
 *  (case-insensitive), with the canonical name itself removed. */
export function sanitizeAliases(aliases: Iterable<string> | undefined | null, canonicalName: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([refLookupKey(canonicalName)]);
  for (const raw of aliases ?? []) {
    if (typeof raw !== "string") continue;
    const clean = sanitizeReferenceName(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

/** Index every resolvable cited name (canonical names + aliases) to its ref.
 *  An exact canonical name always beats another ref's alias. */
export function buildRefNameIndex<T extends AliasedRef>(refs: readonly T[]): Map<string, T> {
  const index = new Map<string, T>();
  for (const r of refs) {
    const key = refLookupKey(r.name ?? "");
    if (key && !index.has(key)) index.set(key, r);
  }
  for (const r of refs) {
    for (const a of sanitizeAliases(r.aliases, r.name ?? "")) {
      const key = refLookupKey(a);
      if (key && !index.has(key)) index.set(key, r);
    }
  }
  return index;
}

/** Resolve a cited `@[Name]` tag to its reference by name or alias. */
export function resolveRefByTagName<T extends AliasedRef>(refs: readonly T[], tagName: string): T | undefined {
  const key = refLookupKey(tagName ?? "");
  if (!key) return undefined;
  return buildRefNameIndex(refs).get(key);
}

/** The canonical citable name for a cited tag, or undefined when unmatched. */
export function canonicalRefName(refs: readonly AliasedRef[], tagName: string): string | undefined {
  return resolveRefByTagName(refs, tagName)?.name;
}

/** The canonical name of a *different* reference that already owns `alias`
 *  (as its name or an alias), or null when the alias is free for `selfId`. */
export function refAliasConflict(refs: readonly AliasedRef[], selfId: string | undefined, alias: string): string | null {
  const key = refLookupKey(alias ?? "");
  if (!key) return null;
  for (const r of refs) {
    if (selfId && r.id === selfId) continue;
    if (refLookupKey(r.name ?? "") === key) return r.name;
    if (sanitizeAliases(r.aliases, r.name ?? "").some((a) => refLookupKey(a) === key)) return r.name;
  }
  return null;
}

export function suggestSuiteRefName(prompt: string): string {
  const first = (prompt ?? "").split("\n")[0] ?? "";
  return sanitizeReferenceName(first).slice(0, 48).trim() || "Suite";
}

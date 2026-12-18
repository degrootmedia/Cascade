/**
 * Purge accounting: "may this reference be purged" — a wider question than
 * the in-use icon's (`referenceUsage`), and the only one purge asks.
 *
 * A custom reference is UNUSED for purge only when nothing below finds it.
 * Anything that might be a use counts as one: a kept reference costs disk
 * space, a purged one that was needed breaks a shot.
 *
 *  1. The icon's verdict (`referenceUsage`): tags, attachments, node wiring,
 *     sequences, the moodboard, style tagging, Magic's cast, canvas
 *     placement, a file a shot or the animatic timeline plays, Story Bible
 *     bindings, a shared file, the 720p copy of a used reference. The passes
 *     below find those again on their own, and more: what stays purge-only is
 *     the "might be a use" kind (stashed or deprecated prompt text, a
 *     moodboard note, a field nobody enumerated, the stores in 5).
 *  2. A sweep of the WHOLE project document, so a field nobody enumerated
 *     still counts. Every string and every object key outside the
 *     reference's own record is checked for:
 *       - its id, bare or as a canvas node id (`ref:<id>`): a node placed on
 *         a shot's canvas but wired to nothing, a saved position, size or
 *         frame membership, any list of ids;
 *       - an `@[Name]` tag by its name or an alias, in any text: a stashed
 *         manual prompt (`promptOverrides`), the deprecated video-prompt
 *         fields, a moodboard note, the legacy style text;
 *       - its file's path (`imagePath` / `mediaPath`), in any letter case,
 *         alone or inside a longer string (an absolute path, a URL, a
 *         sentence), or the file's bare name: a shot still playing the clip
 *         after it was unpiped (`videoPath`), an animatic timeline clip
 *         (`srcRel`), a character, product or other reference sharing the
 *         file;
 *       - the media-registry id of its file (a timeline clip's `mediaId`).
 *     Not swept: the media registry itself (bookkeeping, one entry per file)
 *     and `refExcluded` lists (an exclusion is the opposite of a use).
 *  3. The Story Bible, which binds references by plain name
 *     (`entities[].refName(s)`, `shotPlans[].mustCite`).
 *  4. A `<Name>_720p` copy of a reference that is itself in use: video
 *     generation picks the copy up by that name.
 *  5. Stores outside the document, read by main and handed in as
 *     `ExternalUsageSource`s: the Image Suite's session, the 3D Suite's chat
 *     and gallery records, and every job the queue still holds (a finished
 *     one can be retried with the references it was sent with). They get the
 *     same sweep, plus the names they hold outright.
 *
 * The result maps a reference id to every reason it must be kept; a custom
 * reference with no entry is unused.
 */
import type { CustomRef, Production } from "./ipc.js";
import { refTagNames } from "./prompt-grammar.js";
import { refLookupKey, sanitizeAliases } from "./ref-names.js";
import { formatReferenceUsage, referenceUsage } from "./reference-usage.js";

/** What a store outside the project document holds, for the sweep. */
export interface ExternalUsageSource {
  /** How a use found here reads: "the Image Suite", "a queued or running job". */
  label: string;
  /** Every string in the store. */
  texts: string[];
  /** Strings that name a reference outright, with no `@[ ]` around them. */
  names?: string[];
}

/** Every string (values and object keys) inside a JSON value. */
export function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      stringsIn(v, out);
    }
  }
  return out;
}

/** The names a store holds outright under `pictures[]` (a 3D model's goal
 *  pictures: `{ name }` with no `path` means "the reference of that name"). */
export function pictureNamesIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) pictureNamesIn(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "pictures" && Array.isArray(v)) {
        for (const pic of v) {
          const name = (pic as { name?: unknown } | null)?.name;
          if (typeof name === "string" && name.trim()) out.push(name);
        }
      }
      pictureNamesIn(v, out);
    }
  }
  return out;
}

/** A path as it is compared: forward slashes, no letter case (the project
 *  lives on file systems that ignore it). */
const normPath = (s: string): string => s.replace(/\\/g, "/").toLowerCase();
/** Strings longer than this are not searched for paths (inline image data). */
const PATH_SEARCH_LIMIT = 20_000;

/** Lists that hold ids for a reason other than use. */
const NOT_A_USE = new Set(["refExcluded"]);

export function referencePurgeAccounting(prod: Production, external: readonly ExternalUsageSource[] = []): Map<string, string[]> {
  const refs = (prod.references ?? []).filter((r): r is CustomRef => !!r && typeof r.id === "string" && !!r.id);
  const keep = new Map<string, Set<string>>();
  const note = (id: string, reason: string): void => {
    let set = keep.get(id);
    if (!set) { set = new Set(); keep.set(id, set); }
    set.add(reason);
  };

  // ---- what to look for ----
  const byId = new Map(refs.map((r) => [r.id, r]));
  const byName = new Map<string, CustomRef[]>();
  const byPath = new Map<string, CustomRef[]>();
  const push = <K,>(map: Map<K, CustomRef[]>, key: K, r: CustomRef): void => {
    const list = map.get(key);
    if (list) { if (!list.includes(r)) list.push(r); } else map.set(key, [r]);
  };
  for (const r of refs) {
    for (const n of [r.name ?? "", ...sanitizeAliases(r.aliases, r.name ?? "")]) {
      const key = refLookupKey(n);
      if (key) push(byName, key, r);
    }
    for (const rel of [r.imagePath, r.mediaPath]) if (typeof rel === "string" && rel) push(byPath, normPath(rel), r);
  }
  // A path can also turn up inside a longer string (an absolute path, a URL, a
  // sentence) or as the file's bare name. Paths with a folder are searched
  // for anywhere in a string that mentions one of their folders; a bare name
  // has to be the whole string, or every "1.png" would match.
  const byBareName = new Map<string, CustomRef[]>();
  const pathsInFolders: Array<[string, CustomRef[]]> = [];
  const folders = new Set<string>();
  for (const [rel, list] of byPath) {
    const slash = rel.lastIndexOf("/");
    for (const r of list) push(byBareName, rel.slice(slash + 1), r);
    if (slash > 0) {
      pathsInFolders.push([rel, list]);
      folders.add(rel.slice(0, rel.indexOf("/") + 1));
    }
  }
  const folderList = [...folders];
  const byMediaId = new Map<string, CustomRef[]>();
  for (const e of Array.isArray(prod.media) ? prod.media : []) {
    if (!e || typeof e.id !== "string" || typeof e.path !== "string") continue;
    for (const r of byPath.get(normPath(e.path)) ?? []) push(byMediaId, e.id, r);
  }
  const named = (name: string): CustomRef[] => byName.get(refLookupKey(name)) ?? [];

  // ---- one string, anywhere ----
  const checkString = (s: string, where: string, self?: CustomRef): void => {
    if (!s) return;
    const hit = (r: CustomRef | undefined, reason: string): void => { if (r && r !== self) note(r.id, reason); };
    hit(byId.get(s), `named in ${where}`);
    if (s.startsWith("ref:")) hit(byId.get(s.slice(4)), `on the canvas of ${where}`);
    for (const r of byMediaId.get(s) ?? []) hit(r, `its file is used by ${where}`);
    if (byPath.size && s.length <= PATH_SEARCH_LIMIT && !s.startsWith("data:")) {
      const forms = [normPath(s)];
      // A URL carries the path percent-encoded (`cascade-media://id/references%2Fhero.png`).
      if (s.includes("%")) {
        try { forms.push(normPath(decodeURIComponent(s))); } catch { /* not an encoded string */ }
      }
      for (const form of forms) {
        for (const r of byPath.get(form) ?? []) hit(r, `its file is used by ${where}`);
        for (const r of byBareName.get(form) ?? []) hit(r, `its file is named in ${where}`);
        if (!folderList.some((folder) => form.includes(folder))) continue;
        for (const [rel, list] of pathsInFolders) {
          if (form.includes(rel)) for (const r of list) hit(r, `its file is used by ${where}`);
        }
      }
    }
    if (s.includes("@[")) {
      for (const name of refTagNames(s)) for (const r of named(name)) hit(r, `cited in ${where}`);
    }
  };
  const sweep = (value: unknown, where: string, self?: CustomRef): void => {
    if (typeof value === "string") checkString(value, where, self);
    else if (Array.isArray(value)) for (const v of value) sweep(v, where, self);
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        if (NOT_A_USE.has(k)) continue;
        checkString(k, where, self);
        sweep(v, where, self);
      }
    }
  };

  // 1. The icon's verdict.
  const icon = referenceUsage(prod);
  for (const r of refs) {
    const u = icon.get(r.id);
    if (u) note(r.id, formatReferenceUsage(u));
  }

  // 2. The whole document, labelled by where a use was found.
  const quoted = (v: unknown, fallback: string): string => (typeof v === "string" && v.trim() ? `"${v.trim()}"` : fallback);
  for (const [key, value] of Object.entries(prod as unknown as Record<string, unknown>)) {
    if (key === "media") continue;
    if (key === "scenes" && Array.isArray(value)) {
      for (const scene of value as Array<{ shots?: Array<{ number?: unknown }> } | null>) {
        for (const shot of scene?.shots ?? []) sweep(shot, `Shot ${String(shot?.number ?? "?")}`);
      }
    } else if (key === "outdatedShots" && Array.isArray(value)) {
      for (const shot of value as Array<{ number?: unknown } | null>) sweep(shot, `outdated Shot ${String(shot?.number ?? "?")}`);
    } else if (key === "shotSequences" && Array.isArray(value)) {
      for (const seq of value as Array<{ name?: unknown } | null>) sweep(seq, `sequence ${quoted(seq?.name, "(unnamed)")}`);
    } else if (key === "references" && Array.isArray(value)) {
      // Another reference's record (a shared file, a citation in its card): never its own.
      for (const r of value as Array<CustomRef | null>) sweep(r, `reference ${quoted(r?.name, "(unnamed)")}`, r && byId.get(r.id) === r ? r : undefined);
    } else if (key === "characters" && Array.isArray(value)) {
      for (const c of value as Array<{ name?: unknown } | null>) sweep(c, `character ${quoted(c?.name, "(unnamed)")}`);
    } else if (key === "products" && Array.isArray(value)) {
      for (const c of value as Array<{ name?: unknown } | null>) sweep(c, `product ${quoted(c?.name, "(unnamed)")}`);
    } else {
      const where: Record<string, string> = {
        timeline: "the animatic timeline",
        moodboard: "the moodboard",
        magicBible: "the Story Bible",
        magicPrompts: "a Magic prompt",
        magicRefDecisions: "Magic's cast",
        promptOverrides: "a stashed shot prompt",
        styles: "a style",
        visualStyle: "the style text",
        storyboardPdf: "the storyboard PDF settings",
      };
      sweep(value, where[key] ?? `the project's "${key}"`);
    }
  }

  // 3. The Story Bible binds by plain name.
  for (const e of prod.magicBible?.entities ?? []) {
    for (const name of [e?.refName, ...(e?.refNames ?? [])]) {
      if (typeof name === "string") for (const r of named(name)) note(r.id, `bound to ${quoted(e.name, "an entity")} in the Story Bible`);
    }
  }
  for (const plan of prod.magicBible?.shotPlans ?? []) {
    for (const name of plan?.mustCite ?? []) {
      if (typeof name === "string") for (const r of named(name)) note(r.id, `the Story Bible has Shot ${plan.number} cite it`);
    }
  }

  // 5. Stores outside the document.
  for (const source of external) {
    for (const s of source.texts ?? []) if (typeof s === "string") checkString(s, source.label);
    for (const name of source.names ?? []) {
      if (typeof name === "string") for (const r of named(name)) note(r.id, `named in ${source.label}`);
    }
  }

  // 4. A 720p copy rides its source (after every other pass, so "in use" is final).
  for (const r of refs) {
    const m = /^(.*)_720p$/i.exec((r.name ?? "").trim());
    if (!m) continue;
    const source = named(m[1]).find((s) => s !== r && keep.has(s.id));
    if (source) note(r.id, `the 720p copy of "${source.name}", which is in use`);
  }

  const out = new Map<string, string[]>();
  for (const r of refs) {
    const reasons = keep.get(r.id);
    if (reasons?.size) out.set(r.id, [...reasons]);
  }
  return out;
}

/** A card with no picture or media yet. Purge leaves these alone: there is
 *  nothing to free, and a named card waiting for its picture is more likely a
 *  placeholder than clutter. (A reference whose file has gone MISSING still
 *  names a file, so it is not one of these.) */
export const isEmptyCard = (r: CustomRef): boolean => !r.imagePath && !r.mediaPath && !r.artwork;

/** The custom references purge may take: no reason to keep them, anywhere,
 *  and something to free. */
export function purgeableReferences(prod: Production, external: readonly ExternalUsageSource[] = []): CustomRef[] {
  const keep = referencePurgeAccounting(prod, external);
  return (prod.references ?? []).filter((r) => !!r && typeof r.id === "string" && !!r.id && !keep.has(r.id) && !isEmptyCard(r));
}

/**
 * What a delete should say first: every place the reference is used, by the
 * same accounting purge uses (empty = nothing uses it). When the in-use icon
 * has a verdict it leads, in the icon's own words, followed only by what the
 * project document could not have told it (the suites, the job queue);
 * otherwise every reason the wider check found.
 */
export function referenceDeleteReasons(prod: Production, external: readonly ExternalUsageSource[], refId: string): string[] {
  return referencesDeleteReasons(prod, external, [refId])[refId] ?? [];
}

/** `referenceDeleteReasons` for several references at once (one delete of a
 *  selection asks one question): the same answer for each, keyed by id. */
export function referencesDeleteReasons(prod: Production, external: readonly ExternalUsageSource[], refIds: readonly string[]): Record<string, string[]> {
  const everywhere = referencePurgeAccounting(prod, external);
  const inDocument = referencePurgeAccounting(prod);
  const icon = referenceUsage(prod);
  const out: Record<string, string[]> = {};
  for (const refId of refIds) {
    const all = everywhere.get(refId) ?? [];
    const usage = icon.get(refId);
    if (!usage || !all.length) { out[refId] = all; continue; }
    const known = new Set(inDocument.get(refId) ?? []);
    out[refId] = [formatReferenceUsage(usage), ...all.filter((reason) => !known.has(reason))];
  }
  return out;
}

/**
 * Reference usage — the one home for "is this reference in use, and where".
 * The renderer reads it for the in-use node icon on reference tiles and for
 * the delete confirm, so every surface agrees on the verdict.
 *
 * A reference (character, product, or custom) is in use when:
 *  - a prompt store cites it with an `@[Name]` tag (by name or alias,
 *    resolved exactly as generation resolves it — characters shadow
 *    same-named custom references; see the twin rule below for how the
 *    verdict is reported);
 *  - a shot has it attached (`refIds`, `CustomRef.shotIds`, per-ref prompt
 *    overrides) or wired into its node graph (output pipe, node sources,
 *    reference sockets, tween keyframes, stored `ref:` edges);
 *  - a shot sequence's canvas cites or wires it, in either prompt mode
 *    (reported as "used in <sequence>");
 *  - it is placed on the reference moodboard (a board node dangles if its
 *    reference is deleted — delete does not prune the board);
 *  - it is style-tagged (style-only / style-category / style-purpose —
 *    prompt context for Magic, never uploaded) or Magic has cast it;
 *  - its node sits on a shot's or a sequence's canvas with no wire (a saved
 *    position is what places it there);
 *  - its file is what a shot plays (`videoPath`, a clip left playing after
 *    its pipe was removed) or what an animatic timeline clip plays;
 *  - the Story Bible binds it by name (an entity's reference, a shot plan's
 *    "must cite");
 *  - (custom references) another record points at the same file — the
 *    character whose sheet it mirrors, a product, a style, another
 *    reference — or it is the `<Name>_720p` copy of a reference in use.
 *
 * Not counted here, though "Purge unused" still keeps a reference for them
 * (`reference-purge.ts`): a tag left in stashed or deprecated prompt text, a
 * note on the moodboard, a mention in a field this file does not know, and
 * anything outside the project document (the suites, the job queue).
 *
 * Same-name twins share one verdict: pool entries carrying the same
 * canonical name (a character sheet also saved as a custom reference, say)
 * report the union of their uses. Generation resolves the name to one
 * winner, but deletion acts by name too — deleting the shadowed twin
 * strips the winner's `@[Name]` tags from every prompt store and unlinks
 * the image file both entries share — so a twin that looks unused is
 * exactly the accidental-delete hazard above.
 *
 * Bias: over-count. A false icon is harmless; a missing one lets an in-use
 * reference be deleted by accident — the failure this exists to prevent.
 * Generation-node sentinels stored beside real reference ids (`imagegen`,
 * `editgen:<id>`, `ref:seqframe:*`) never count: usage is keyed to ids that
 * exist in the production's reference pool.
 */
import type { GraphSource, Production, ProductionShot } from "./ipc.js";
import { isTweenGenKeyframe, isVideoGenRef } from "./ipc.js";
import { refTagNames } from "./prompt-grammar.js";
import { buildRefNameIndex, refLookupKey } from "./ref-names.js";
import { styleTaggedRefIds } from "./magic-refs.js";

/** Where one reference is used. Shot lists carry display numbers, sorted. */
export interface ReferenceUsage {
  /** Shots whose prompts cite the reference via an `@[Name]` tag. */
  tagShots: string[];
  /** Shots with the reference attached or wired into a node. */
  wiredShots: string[];
  /** Non-shot uses (style context, character/style text, Magic cast). */
  other: string[];
}

type UsageMap = Map<string, Set<string>>;

export function referenceUsage(prod: Production): Map<string, ReferenceUsage> {
  const characters = prod.characters ?? [];
  const products = prod.products ?? [];
  const references = prod.references ?? [];
  const pool = [...characters, ...products, ...references];
  const poolIds = new Set(pool.map((r) => r.id));
  const byName = buildRefNameIndex(pool);

  const tag: UsageMap = new Map();
  const wired: UsageMap = new Map();
  const other: UsageMap = new Map();
  const note = (map: UsageMap, id: string | undefined, value: string) => {
    if (!id || !poolIds.has(id)) return;
    let set = map.get(id);
    if (!set) { set = new Set(); map.set(id, set); }
    set.add(value);
  };
  const noteTags = (map: UsageMap, texts: (string | undefined)[], value: string) => {
    for (const text of texts) {
      if (!text) continue;
      for (const name of refTagNames(text)) {
        const ref = byName.get(refLookupKey(name));
        if (ref) note(map, ref.id, value);
      }
    }
  };
  const shots = [
    ...prod.scenes.flatMap((sc) => sc.shots),
    ...(prod.outdatedShots ?? []),
  ];
  const numberByShotId = new Map(shots.map((s) => [s.id, s.number]));

  /** One node-graph document's uses: a shot's (tags and wiring kept apart,
   *  by shot number) or a shot sequence's (the same shape, reported as one
   *  "used in <sequence>" line). */
  const noteDoc = (doc: ProductionShot, tagMap: UsageMap, wiredMap: UsageMap, label: string, extraTexts: (string | undefined)[] = []) => {
    const noteIds = (ids: readonly string[] | undefined) => {
      for (const id of ids ?? []) note(wiredMap, id, label);
    };
    const noteSource = (source: GraphSource | undefined) => {
      if (source?.kind === "ref") note(wiredMap, source.refId, label);
    };
    // A sequence prompt node's other mode (Magic / Scene References) waits
    // parked: its text, wires and ids are as much in use as the showing one.
    const parked = Object.values(doc.graphSequence?.parked ?? {}).filter((s): s is NonNullable<typeof s> => !!s);
    noteTags(tagMap, [
      doc.prompt,
      ...extraTexts,
      doc.graphEditPrompt,
      ...(doc.graphVideoNodes ?? []).map((n) => n.prompt),
      ...(doc.graphEditNodes ?? []).map((n) => n.prompt),
      ...(doc.graphTweenBlocks ?? []).map((b) => b.prompt),
      ...(doc.graphSequence?.segments ?? []).map((seg) => seg.prompt),
      ...parked.map((s) => s.prompt),
    ], label);

    noteIds(doc.refIds);
    noteIds(Object.keys(doc.refPromptOverrides ?? {}));
    note(wiredMap, doc.graphOutputRefId, label);
    noteSource(doc.graphCameraGrid?.source);
    noteSource(doc.graphCameraGrid?.gridSource);
    noteIds(doc.graphCameraGrid?.refIds);
    noteSource(doc.graphUpscale?.source);
    for (const n of doc.graphVideoNodes ?? []) {
      noteSource(n.source);
      for (const id of n.refIds ?? []) if (!isVideoGenRef(id)) note(wiredMap, id, label);
    }
    for (const n of doc.graphEditNodes ?? []) noteSource(n.source);
    for (const id of doc.graphTweenRefIds ?? []) if (!isTweenGenKeyframe(id)) note(wiredMap, id, label);
    for (const b of doc.graphTweenBlocks ?? []) {
      if (!isTweenGenKeyframe(b.startRefId)) note(wiredMap, b.startRefId, label);
      if (!isTweenGenKeyframe(b.endRefId)) note(wiredMap, b.endRefId, label);
    }
    // Deprecated flat wiring fields: same wiring, pre-migration spelling.
    noteIds(doc.graphVideoRefIds);
    note(wiredMap, doc.graphVideoSourceRefId, label);
    note(wiredMap, doc.graphEditSourceRefId, label);
    noteIds(doc.graphEditVideoRefIds);
    note(wiredMap, doc.graphEditVideoSourceRefId, label);
    // Stored graph edges are the wiring truth; a `ref:` edge counts when the
    // id is a live reference (seqframe/missing nodes are filtered by pool).
    for (const e of doc.graph?.edges ?? []) {
      if (e.from.node.startsWith("ref:")) note(wiredMap, e.from.node.slice(4), label);
    }
    for (const s of parked) {
      for (const w of s.wires ?? []) if (w.startsWith("ref:")) note(wiredMap, w.slice(4), label);
      for (const id of s.refIds ?? []) if (!isVideoGenRef(id)) note(wiredMap, id, label);
    }
  };

  for (const shot of shots) noteDoc(shot, tag, wired, shot.number, [prod.magicPrompts?.[shot.id]]);
  // A shot sequence's canvas is the same document shape (`seq.graph`).
  for (const seq of prod.shotSequences ?? []) {
    if (seq.graph) noteDoc(seq.graph, other, other, `used in ${seq.name}`);
  }

  // The Step 2/3 association stored on the reference side.
  for (const r of references) {
    for (const shotId of r.shotIds ?? []) {
      const no = numberByShotId.get(shotId);
      if (no) note(wired, r.id, no);
    }
  }

  // Prompt stores that aren't tied to one shot.
  noteTags(other, characters.flatMap((c) => [c.key, c.builder?.description]), "cited in character text");
  noteTags(other, (prod.styles ?? []).map((s) => s.prompt), "cited in a style prompt");
  for (const decision of Object.values(prod.magicRefDecisions ?? {})) {
    for (const id of decision.refIds ?? []) note(other, id, "cast by Magic");
  }

  // Style-tagged references ride every Magic prompt as text context
  // (never uploaded), so they are in use even with no citation or wire.
  for (const id of styleTaggedRefIds(prod)) {
    note(other, id, "style reference (context only)");
  }

  // Moodboard placements (nodes, plus frame membership for drifted boards
  // whose frame lists a reference its node list lost).
  for (const n of prod.moodboard?.nodes ?? []) note(other, n.refId, "placed on the moodboard");
  for (const f of prod.moodboard?.frames ?? []) {
    for (const id of f.refIds ?? []) note(other, id, "placed on the moodboard");
  }

  // A node placed on a canvas and wired to nothing is still on that canvas.
  // A tagged or wired one is already counted for the same shot.
  const canvasRefIds = (doc: ProductionShot): string[] =>
    [
      ...Object.keys(doc.graphLayout?.positions ?? {}),
      ...(doc.graph?.nodes ?? []).map((n) => n?.id),
      ...Object.values(doc.graphLayout?.frames ?? {}).flatMap((f) => f?.members ?? []),
    ].flatMap((nodeId) => (typeof nodeId === "string" && nodeId.startsWith("ref:") ? [nodeId.slice(4)] : []));
  for (const shot of shots) {
    for (const id of canvasRefIds(shot)) {
      if (!wired.get(id)?.has(shot.number) && !tag.get(id)?.has(shot.number)) note(other, id, `on the canvas of Shot ${shot.number}`);
    }
  }
  for (const seq of prod.shotSequences ?? []) {
    if (seq.graph) for (const id of canvasRefIds(seq.graph)) note(other, id, `used in ${seq.name}`);
  }

  // Uses that name the FILE, not the reference: a shot still playing the
  // clip after its pipe was removed, an animatic timeline clip.
  const idsByFile = new Map<string, string[]>();
  for (const r of pool) {
    for (const rel of filePaths(r)) {
      const ids = idsByFile.get(rel);
      if (ids) ids.push(r.id);
      else idsByFile.set(rel, [r.id]);
    }
  }
  const idsOfFile = (rel: string | undefined): string[] => (rel ? idsByFile.get(comparablePath(rel)) ?? [] : []);
  for (const shot of shots) {
    for (const id of idsOfFile(shot.videoPath)) {
      if (!wired.get(id)?.has(shot.number)) note(other, id, `plays in Shot ${shot.number}`);
    }
  }
  const mediaPathById = new Map((Array.isArray(prod.media) ? prod.media : []).map((e) => [e?.id, e?.path]));
  for (const clip of prod.timeline?.clips ?? []) {
    for (const rel of [clip?.srcRel, clip?.mediaId ? mediaPathById.get(clip.mediaId) : undefined]) {
      for (const id of idsOfFile(rel)) note(other, id, "on the animatic timeline");
    }
  }

  // The Story Bible binds references by plain name.
  const noteNamed = (name: unknown, value: string) => {
    const ref = typeof name === "string" ? byName.get(refLookupKey(name)) : undefined;
    if (ref) note(other, ref.id, value);
  };
  for (const e of prod.magicBible?.entities ?? []) {
    for (const name of [e?.refName, ...(e?.refNames ?? [])]) noteNamed(name, `bound to ${e?.name?.trim() ? `"${e.name.trim()}"` : "an entity"} in the Story Bible`);
  }
  for (const plan of prod.magicBible?.shotPlans ?? []) {
    for (const name of plan?.mustCite ?? []) noteNamed(name, `the Story Bible has Shot ${plan.number} cite it`);
  }

  const out = new Map<string, ReferenceUsage>();
  for (const r of pool) {
    const t = tag.get(r.id);
    const w = wired.get(r.id);
    const o = other.get(r.id);
    if (!t && !w && !o) continue;
    out.set(r.id, {
      tagShots: [...(t ?? [])].sort(),
      wiredShots: [...(w ?? [])].sort(),
      other: [...(o ?? [])].sort(),
    });
  }

  // Same-name twins share the union of their uses (see header): group the
  // pool by canonical name and give every member of a used group the merged
  // verdict, including members with no direct use of their own.
  const idsByName = new Map<string, string[]>();
  for (const r of pool) {
    const key = refLookupKey(r.name ?? "");
    if (!key) continue;
    const ids = idsByName.get(key);
    if (ids) ids.push(r.id);
    else idsByName.set(key, [r.id]);
  }
  for (const ids of idsByName.values()) {
    if (ids.length < 2) continue;
    const tagShots = new Set<string>();
    const wiredShots = new Set<string>();
    const otherUses = new Set<string>();
    for (const id of ids) {
      const u = out.get(id);
      if (!u) continue;
      u.tagShots.forEach((s) => tagShots.add(s));
      u.wiredShots.forEach((s) => wiredShots.add(s));
      u.other.forEach((s) => otherUses.add(s));
    }
    if (!tagShots.size && !wiredShots.size && !otherUses.size) continue;
    for (const id of ids) {
      out.set(id, {
        tagShots: [...tagShots].sort(),
        wiredShots: [...wiredShots].sort(),
        other: [...otherUses].sort(),
      });
    }
  }

  // Custom references only, and after the twin rule so a character never
  // inherits them: a file another record points at too, and the 720p copy of
  // a reference that is in use (video generation picks the copy up by name).
  const addOther = (id: string, value: string) => {
    const u = out.get(id) ?? { tagShots: [], wiredShots: [], other: [] };
    if (!u.other.includes(value)) out.set(id, { ...u, other: [...u.other, value].sort() });
  };
  const holdersByFile = new Map<string, Array<{ id: string; label: string }>>();
  const hold = (id: string, rels: string[], label: string) => {
    for (const rel of rels) {
      const list = holdersByFile.get(rel);
      if (list) list.push({ id, label });
      else holdersByFile.set(rel, [{ id, label }]);
    }
  };
  for (const c of characters) hold(c.id, filePaths(c), `character "${c.name}"`);
  for (const c of products) hold(c.id, filePaths(c), `product "${c.name}"`);
  for (const s of prod.styles ?? []) hold(s.id, filePaths(s), `style "${s.name}"`);
  for (const r of references) hold(r.id, filePaths(r), `reference "${r.name}"`);
  for (const r of references) {
    if (!poolIds.has(r.id)) continue;
    for (const rel of filePaths(r)) {
      for (const h of holdersByFile.get(rel) ?? []) if (h.id !== r.id) addOther(r.id, `shares its file with ${h.label}`);
    }
  }
  for (const r of references) {
    const m = /^(.*)_720p$/i.exec((r.name ?? "").trim());
    const source = m ? byName.get(refLookupKey(m[1])) : undefined;
    if (source && source.id !== r.id && out.has(source.id)) addOther(r.id, `the 720p copy of "${source.name}", which is in use`);
  }
  return out;
}

/** A path as it is compared: forward slashes, no letter case. */
export const comparablePath = (rel: string): string => rel.replace(/\\/g, "/").toLowerCase();

/** The files a record points at (`imagePath`, a media reference's `mediaPath`), comparable. */
function filePaths(record: { imagePath?: string; mediaPath?: string }): string[] {
  return [record.imagePath, record.mediaPath].flatMap((rel) => (typeof rel === "string" && rel ? [comparablePath(rel)] : []));
}

function shotList(numbers: string[]): string {
  const shown = numbers.slice(0, 4).map((n) => `Shot ${n}`);
  const extra = numbers.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} +${extra} more` : shown.join(", ");
}

/** One-line summary for tooltips and the delete confirm: where it's used. */
export function formatReferenceUsage(usage: ReferenceUsage): string {
  const parts: string[] = [];
  if (usage.wiredShots.length) parts.push(`wired into ${shotList(usage.wiredShots)}`);
  if (usage.tagShots.length) parts.push(`tagged in ${shotList(usage.tagShots)}`);
  parts.push(...usage.other);
  return parts.join(" · ");
}

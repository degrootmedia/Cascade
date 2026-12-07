/**
 * What Image Suite can edit or upscale, for its source picker: this suite's newest results, the storyboard's frames,
 * then the production's references by category (as Design groups them, "Uncategorized" first). A source is either a
 * reference (by id) or a picture in the production folder (by path), the two shapes `suite:generate` takes.
 */
import type { Production } from "../../../../shared/ipc.js";
import { shotStillRel } from "../../../../shared/selected-output.js";
import type { SuiteDraft, SuiteEntry } from "./suite-types.js";

export interface SuiteSource {
  /** Unique within the picker. */
  key: string;
  name: string;
  /** More words to find it by, and its tooltip (a shot's description, a result's whole prompt). */
  detail?: string;
  /** The draft fields that choose it. */
  pick: { sourceRefId: string; sourcePath?: undefined } | { sourcePath: string; sourceRefId?: undefined };
  /** The full-size picture. */
  url: string;
}

export interface SuiteSourceGroup {
  title: string;
  sources: SuiteSource[];
}

/** How many of the suite's own results the picker offers, newest first. */
export const RECENT_RESULTS = 12;

const short = (text: string, max = 60): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A result's name in the picker and on the chosen source: its prompt, or what it is. */
export function resultName(e: SuiteEntry): string {
  const prompt = e.prompt.trim();
  if (prompt) return short(prompt);
  return e.kind === "upscale" ? "Upscaled image" : e.kind === "edit" ? "Edited image" : "Generated image";
}

/** A picture in the production folder that the suite can send (not an inline or external URL). */
const inFolder = (rel: string | undefined): rel is string => !!rel && !/^(data:|cascade-media:|https?:)/.test(rel);

export function suiteSources(prod: Production, entries: SuiteEntry[], media: (rel: string) => string): SuiteSourceGroup[] {
  const results = entries
    .filter((e) => e.outputPath && !e.pending && !e.error)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, RECENT_RESULTS)
    .map((e): SuiteSource => ({ key: `result:${e.id}`, name: resultName(e), detail: e.prompt, pick: { sourcePath: e.outputPath }, url: media(e.outputPath) }));

  const frames = (prod.scenes ?? []).flatMap((sc) =>
    sc.shots.flatMap((shot): SuiteSource[] => {
      const rel = shotStillRel(shot);
      return inFolder(rel) ? [{ key: `shot:${shot.id}`, name: `Shot ${shot.number}`, detail: (shot.visual ?? "").trim(), pick: { sourcePath: rel }, url: media(rel) }] : [];
    })
  );

  const refs = (prod.references ?? []).filter((r) => r.imagePath || r.artwork);
  const asSource = (r: (typeof refs)[number]): SuiteSource => ({
    key: `ref:${r.id}`,
    name: r.name,
    pick: { sourceRefId: r.id },
    url: r.imagePath ? media(r.imagePath) : (r.artwork ?? ""),
  });
  const categories = prod.referenceCategories ?? [];
  const known = new Set(categories.map((c) => c.id));
  const referenceGroups: SuiteSourceGroup[] = [
    { title: "Uncategorized", sources: refs.filter((r) => !r.categoryId || !known.has(r.categoryId)).map(asSource) },
    ...categories.map((c) => ({ title: c.name, sources: refs.filter((r) => r.categoryId === c.id).map(asSource) })),
  ];

  return [{ title: "Recent results", sources: results }, { title: "Storyboard frames", sources: frames }, ...referenceGroups].filter((g) => g.sources.length > 0);
}

/** The source a draft has chosen, named as the picker names it; null when it has none. */
export function chosenSource(draft: Pick<SuiteDraft, "sourceRefId" | "sourcePath">, prod: Production, entries: SuiteEntry[], media: (rel: string) => string): SuiteSource | null {
  if (draft.sourceRefId) {
    const r = (prod.references ?? []).find((x) => x.id === draft.sourceRefId);
    if (!r) return null;
    return { key: `ref:${r.id}`, name: r.name, pick: { sourceRefId: r.id }, url: r.imagePath ? media(r.imagePath) : (r.artwork ?? "") };
  }
  const rel = draft.sourcePath;
  if (!rel) return null;
  const result = entries.find((e) => e.outputPath === rel);
  if (result) return { key: `result:${result.id}`, name: resultName(result), detail: result.prompt, pick: { sourcePath: rel }, url: media(rel) };
  const shot = (prod.scenes ?? []).flatMap((sc) => sc.shots).find((s) => shotStillRel(s) === rel);
  if (shot) return { key: `shot:${shot.id}`, name: `Shot ${shot.number}`, detail: (shot.visual ?? "").trim(), pick: { sourcePath: rel }, url: media(rel) };
  return { key: `path:${rel}`, name: rel.split(/[\\/]/).pop() || rel, pick: { sourcePath: rel }, url: media(rel) };
}

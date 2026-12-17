/** Selection rules shared by the video-model dropdowns (board modal, graph
 *  video/in-betweener nodes, tween timeline): when a model's live options
 *  arrive, a stale resolution re-picks the CLOSEST supported one instead of
 *  falling back to the first. The pure ranking lives in `shared/resolution.ts`
 *  so main's provider submit paths clamp onto the same tiers. */
export { closestResolution, resolutionWeight } from "../../../shared/resolution.js";

import { resolutionsAllowedByRules } from "../../../shared/cel-lite.js";
import { closestResolution } from "../../../shared/resolution.js";

/** The stock image resolution ladder, for a model that declares none. */
export const STOCK_IMAGE_RESOLUTIONS: readonly string[] = ["1k", "2k", "4k"];

/** Image resolution choices: the model schema's own list when it declares one
 *  (Nano Banana 3 lists 8k), else `fallback`. Every image picker reads its
 *  options here, so a tier a model adds shows up on all of them. */
export function imageResOptions(
  schema: { fields: { name: string; values?: string[] }[] } | null | undefined,
  fallback: readonly string[] = STOCK_IMAGE_RESOLUTIONS
): string[] {
  const v = schema?.fields.find((f) => f.name === "resolution")?.values;
  return v && v.length ? v : [...fallback];
}

/** What an image resolution box offers and shows for a saved `pick`.
 *
 *  Once the model's options are known, the box shows the tier the pick is
 *  sent as: main puts a pick the model does not list on its closest tier, with
 *  the same `closestResolution`. The saved pick itself is left alone, so going
 *  back to a model that has it brings it back. Until the options are known the
 *  box shows the pick as saved, added to the list when the list lacks it. */
export function imageResChoice(
  schema: { fields: { name: string; values?: string[] }[] } | null | undefined,
  pick: string,
  fallback: readonly string[] = STOCK_IMAGE_RESOLUTIONS
): { options: string[]; shown: string } {
  const listed = imageResOptions(schema, fallback);
  const shown = schema ? closestResolution(pick, listed) : pick;
  return { options: listed.includes(shown) ? listed : [...listed, shown], shown };
}

/** Narrow a resolution ladder by the model schema's own CEL rules given the
 *  current option values (mode defaults seeded from the schema). */
export function resolutionsForSchema(
  schema: { raw?: unknown; fields: { name: string; default?: unknown }[] } | null | undefined,
  params: Record<string, unknown>,
  base: string[]
): string[] {
  const rules = ((schema?.raw as { rules?: { cel?: unknown }[] } | null | undefined)?.rules ?? [])
    .filter((r): r is { cel: string } => typeof r?.cel === "string");
  if (!rules.length) return base;
  const defaults: Record<string, unknown> = {};
  for (const f of schema?.fields ?? []) if (f.default !== undefined && f.default !== null) defaults[f.name] = f.default;
  return resolutionsAllowedByRules(rules, { ...defaults, ...params }, base);
}

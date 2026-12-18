/**
 * Pure model-pool resolution for the Image Suite.
 *
 * The suite offers only the active provider's catalog (`models`), narrowed to
 * the pool the current mode draws from: Generate/Edit from their `image:*`
 * surface, Upscale from the provider's live upscale probe ∪ the user's
 * `image:upscale` assignments. Only image-output models reach the suite form.
 *
 * Both the prompt panel (what the dropdown shows) and the submit path resolve
 * the effective model through here, so the suite always submits the model it
 * displays. That keeps a stale pick from a provider switch — or an empty draft
 * — from silently falling through to the production's Step-3 model (a
 * different surface, possibly a foreign vendor id) at the provider layer.
 */
import type { GenerationCostRequest, OpenArtModelChoice } from "../../../../shared/ipc.js";
import { isImageModel, modelOnSurface } from "../../../../shared/ipc.js";
import { costAspect, isQuotableCostModel } from "../../components/production/generation-cost.js";
import type { SuiteDraft, SuiteMode } from "./suite-types.js";

/** The models the suite's current mode offers, in catalog order. */
export function resolveSuiteSurfacePool(
  models: OpenArtModelChoice[],
  mode: SuiteMode,
  upscaleModelIds: string[]
): OpenArtModelChoice[] {
  const images = models.filter(isImageModel);
  if (mode === "upscale") {
    const allowed = new Set(upscaleModelIds);
    return images.filter((m) => allowed.has(m.id));
  }
  return images.filter((m) => modelOnSurface(m, mode === "edit" ? "image:edit" : "image:generate"));
}

/** The Default Models row (and "last used" context) a suite mode follows. */
export function suiteModeRow(mode: SuiteMode): "edit" | "upscale" | "reference" {
  return mode === "edit" ? "edit" : mode === "upscale" ? "upscale" : "reference";
}

/** The model the suite submits: the draft pick when it's still in the pool,
 *  else `preferred` (the mode's default or last used model) when the pool
 *  offers it, else the pool's first model (or "" when the pool is empty). */
export function resolveSuiteModel(draftModel: string, pool: OpenArtModelChoice[], preferred = ""): string {
  if (pool.some((m) => m.id === draftModel)) return draftModel;
  return pool.some((m) => m.id === preferred) ? preferred : (pool[0]?.id ?? "");
}

/**
 * What the draft would cost to send, as a quote request (null when the model has no live quote). One request for
 * the button's price and for the estimate a job records (`quotedCredits`): asked two ways (they once differed in
 * the aspect ratio), the number on the button and the number on the queued job could differ.
 */
export function suiteCostRequest(draft: Pick<SuiteDraft, "resolution" | "aspectRatio" | "params">, effectiveModel: string): GenerationCostRequest | null {
  if (!isQuotableCostModel(effectiveModel)) return null;
  return {
    model: effectiveModel,
    kind: "image",
    resolution: draft.resolution,
    // The ratio the job is sent with (the draft's own), else the one in the model's options, else 16:9.
    aspectRatio: draft.aspectRatio ?? costAspect(draft.params),
    ...(draft.params && Object.keys(draft.params).length ? { params: { ...draft.params } } : {}),
  };
}

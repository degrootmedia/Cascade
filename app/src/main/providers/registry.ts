/**
 * Media-provider registry. index.ts builds both vendors once (injecting the
 * live McpManager + the ledger recorder at the seam) and resolves the active
 * one per call from the global settings selection. Selection is global-only
 * by decision (per-production/per-shot scoping is a future expansion, not a
 * rewrite — it would thread a provider id through Production + every IPC).
 *
 * ## Adding a provider
 *
 * The Image Suite (and every other generation surface) is vendor-blind: it
 * lists models from `listModelChoices` and submits through the active
 * `MediaProvider`, so a new backend needs **no** renderer changes. To add one:
 *
 * 1. Add its id to `MediaProviderId` in `shared/ipc/media.ts`.
 * 2. Implement the `MediaProvider` interface in `main/providers/<vendor>.ts`
 *    (a CLI vendor builds its argv through `cli-run.ts` — never a shell
 *    string; an API vendor injects its HTTP fetch as a constructor seam).
 * 3. Register it here: `PROVIDER_IDS`, `PROVIDER_META`, `PROVIDER_CAPABILITIES`
 *    (the conservative matrix — a transport opts into each capability), and
 *    instantiate it in `createProviders`.
 * 4. For a CLI, add its binary resolver + arg parser in `cli-run.ts`.
 *
 * That is the whole change: the suite's model dropdown then offers the new
 * vendor's models (namespaced `<vendor>:<id>`) with zero edits under
 * `features/suite/`.
 */
import * as fs from "node:fs";
import type { McpManager } from "../mcp.js";
import { bundledTool, exeName } from "../bundled.js";
import { OpenArtClient } from "./openart.js";
import { HiggsfieldCliProvider } from "./higgsfield-cli.js";
import { OpenArtCliProvider } from "./openart-cli.js";
import type { GenerationRecorder, MediaProvider, MediaProviderId } from "./types.js";
import { FALLBACK_VIDEO_DURATIONS, FALLBACK_VIDEO_RESOLUTIONS, IMAGE_RESOLUTIONS } from "../ledger.js";
import { isImageModel, isVideoModel, normalizeModelSurfaces, type MediaModelLadder, type ModelSurface, type OpenArtModelChoice } from "../../shared/ipc.js";

/** Every surface an image / video model can be offered on. Pickers that must
 *  share a model pool share a key (see ModelSurface). */
const IMAGE_SURFACES: ModelSurface[] = ["image:generate", "image:edit", "image:upscale"];
const VIDEO_SURFACES: ModelSurface[] = ["video:generate", "video:tween", "video:editnode"];
/** Default surfaces for an unassigned image model — `image:upscale` is opt-in
 *  (most image models don't upscale; the CLI's live probe supplies the capable
 *  ones, so assigning it is the manual capability declaration). */
const IMAGE_DEFAULT_SURFACES: ModelSurface[] = ["image:generate", "image:edit"];
/** Default surfaces for an unassigned video model — `video:tween` is opt-in:
 *  assigning it is the user's end-frame capability declaration. */
const VIDEO_DEFAULT_SURFACES: ModelSurface[] = ["video:generate", "video:editnode"];

/** Attach each choice's allowed surfaces from the user's per-model map. An
 *  unassigned model gets every default surface its kind supports. Stored lists
 *  are normalized, so a legacy key resolves to its collapsed surface. */
export function applyModelSurfaces(
  choices: OpenArtModelChoice[],
  /** Values may carry legacy surface keys; `normalizeModelSurfaces` migrates. */
  map: Record<string, readonly string[]>
): OpenArtModelChoice[] {
  const hasMap = map && Object.keys(map).length > 0;
  return choices.map((c) => {
    const isVideo = isVideoModel(c);
    const isImage = isImageModel(c);
    const applicable = isVideo ? VIDEO_SURFACES : isImage ? IMAGE_SURFACES : [];
    const defaults = isVideo ? VIDEO_DEFAULT_SURFACES : IMAGE_DEFAULT_SURFACES;
    const explicit = normalizeModelSurfaces(map?.[c.id]);
    const surfaces = explicit.length ? explicit.filter((s) => applicable.includes(s)) : defaults;
    // No assignments at all → leave `surfaces` off so callers treat it as
    // "everywhere" without allocating per-choice arrays.
    if (!hasMap) return c;
    return { ...c, surfaces };
  });
}

export type { MediaProviderId };

export const PROVIDER_META: Record<MediaProviderId, { displayName: string }> = {
  openart: { displayName: "OpenArt" },
  "higgsfield-cli": { displayName: "Higgsfield CLI" },
  "openart-cli": { displayName: "OpenArt CLI" },
};

export const PROVIDER_IDS: MediaProviderId[] = ["openart", "higgsfield-cli", "openart-cli"];

/** Single source of truth for transport capabilities. Providers default to
 *  the conservative value; a transport must opt in. Drives the tween
 *  dropdown and pre-submit validation so UI and submission agree. */
export interface ProviderCapabilities {
  imageRefs: boolean;
  videoRefs: boolean;
  audioRefs: boolean;
  endFrame: boolean;
  tween: boolean;
}

export const PROVIDER_CAPABILITIES: Record<MediaProviderId, ProviderCapabilities> = {
  openart: { imageRefs: true, videoRefs: true, audioRefs: true, endFrame: true, tween: true },
  "higgsfield-cli": { imageRefs: true, videoRefs: true, audioRefs: true, endFrame: true, tween: true },
  "openart-cli": { imageRefs: true, videoRefs: false, audioRefs: false, endFrame: false, tween: false },
};

/** Coerce a stored/foreign value to a known provider id (unknown → openart). */
export function resolveProviderId(raw: unknown): MediaProviderId {
  if (raw === "higgsfield-cli" || raw === "openart-cli") return raw;
  // Legacy `higgsfield` (MCP transport, removed) maps to its CLI successor.
  if (raw === "higgsfield") return "higgsfield-cli";
  return "openart";
}

/**
 * Which vendor owns an explicit model pick. A `higgsfield-cli:…` id belongs
 * to the Higgsfield CLI; a legacy `higgsfield:…` id (MCP transport, removed)
 * also routes to the CLI — the CLI accepts the sibling prefix as an alias
 * (same vendor id space) so saved MCP-era picks keep submitting instead of
 * silently falling back to the active vendor's first model (the
 * Seedance→Gemini bug). `openart-cli:…` routes to the OpenArt CLI;
 * "auto", empty, and unprefixed OpenArt ids defer to the caller's active
 * provider (null = use active).
 */
export function providerOfModelId(model?: string): MediaProviderId | null {
  if (typeof model !== "string") return null;
  const m = model.trim();
  if (!m || m === "auto") return null;
  if (m.startsWith("higgsfield-cli:")) return "higgsfield-cli";
  if (m.startsWith("higgsfield:")) return "higgsfield-cli";
  if (m.startsWith("openart-cli:")) return "openart-cli";
  return null;
}

/** Resolve the provider for one generation call: the model's own vendor when
 *  the pick names one, otherwise the global active vendor. */
export function mediaForModel(
  providers: Record<MediaProviderId, MediaProvider>,
  activeId: MediaProviderId,
  model?: string
): MediaProvider {
  return providers[providerOfModelId(model) ?? activeId] ?? providers[activeId];
}

/**
 * The Higgsfield CLI that came with Cascade. `CASCADE_HIGGSFIELD_BUNDLED`
 * names another file in its place, or `none` for "there is none": a check
 * run from the repo would otherwise find the real one in `app/resources` and
 * could send a real, paid job through it. Whatever is named still has to
 * report a version new enough before a draft upgrade is sent with it.
 */
export function bundledHiggsfield(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env.CASCADE_HIGGSFIELD_BUNDLED;
  if (named === undefined) return bundledTool("higgsfield", exeName("hf"));
  try {
    return named && named !== "none" && fs.statSync(named).isFile() ? named : null;
  } catch {
    return null;
  }
}

export function createProviders(
  mcp: McpManager,
  recorder?: GenerationRecorder,
  /** Lazy resolvers for the CLI binaries (null = not installed). Lazy so a
   *  Settings path change applies without rebuilding providers. */
  higgsCliBinary?: () => string | null,
  openArtCliBinary?: () => string | null
): Record<MediaProviderId, MediaProvider> {
  return {
    openart: new OpenArtClient(mcp, recorder),
    // `bundledBinary`: the copy that comes with Cascade, the only one a draft
    // upgrade may fall back to (never an older one found on PATH).
    "higgsfield-cli": new HiggsfieldCliProvider({
      binary: higgsCliBinary ?? (() => null),
      bundledBinary: bundledHiggsfield,
      recorder,
    }),
    "openart-cli": new OpenArtCliProvider({ binary: openArtCliBinary ?? (() => null), recorder }),
  };
}

/** Every vendor's remaining credit balance at once (top-bar dial). Each
 *  vendor is isolated — one down or unconnected resolves to null without
 *  blanking the others. */
export async function getMediaCredits(
  providers: Record<MediaProviderId, MediaProvider>
): Promise<Record<MediaProviderId, number | null>> {
  const one = async (id: MediaProviderId): Promise<number | null> => {
    try {
      return await providers[id].getCredits();
    } catch {
      return null;
    }
  };
  const entries = await Promise.all(PROVIDER_IDS.map(async (id) => [id, await one(id)] as const));
  return Object.fromEntries(entries) as Record<MediaProviderId, number | null>;
}

/** Force model choices to the user's manual kind assignments (Settings →
 *  Models & expenses drag-and-drop). A "video" assignment sets the video flag;
 *  an "image" assignment clears it and ensures image input. Unassigned models
 *  pass through untouched. */
export function applyKindOverrides(
  choices: OpenArtModelChoice[],
  overrides: Record<string, "image" | "video">
): OpenArtModelChoice[] {
  if (!overrides || !Object.keys(overrides).length) return choices;
  return choices.map((c) => {
    const kind = overrides[c.id];
    if (kind === "video") return c.videoInput ? c : { ...c, videoInput: true };
    if (kind === "image") return !c.videoInput && c.imageInput ? c : { ...c, videoInput: false, imageInput: true };
    return c;
  });
}

/** Probe EVERY vendor's model catalog and bake each model's pricing ladder
 *  (resolution ladder + video length range) for the Settings → Models &
 *  expenses tab. Ids are provider-namespaced so the union can't collide; one
 *  vendor's failure never blocks the others. Ladders fall back to the kind's
 *  default buckets when a video model's live options can't be read. */
export async function listAllModelLadders(
  providers: Record<MediaProviderId, MediaProvider>,
  overrides: Record<string, "image" | "video"> = {}
): Promise<MediaModelLadder[]> {
  const out: MediaModelLadder[] = [];
  for (const id of PROVIDER_IDS) {
    const p = providers[id];
    let choices: OpenArtModelChoice[] = [];
    try {
      // Manual kind assignments win over the auto-detected flags, so the
      // baked ladder (and every downstream dropdown) follows the user.
      choices = applyKindOverrides(await p.listModelChoices(), overrides);
      // Warm the per-model option caches so the ladder lookups below (and the
      // renderer's later videoModelOptions calls) don't stall on first use.
      p.prewarm?.(choices);
    } catch {
      choices = [];
    }
for (const c of choices) {
    }
    // Probe each video model's live options in parallel (per-model caches make
    // repeats cheap); order is preserved so the union stays deterministic.
    const entries = await Promise.all(
      choices.map(async (c): Promise<MediaModelLadder> => {
        let resolutions: string[];
        let durMin: number | null = null;
        let durMax: number | null = null;
        if (c.videoInput) {
          const o = await p.videoModelOptions(c.id, true).catch(() => null);
          if (o && o.resolutions.length && o.durationRange && typeof o.durationRange.min === "number" && typeof o.durationRange.max === "number") {
            resolutions = o.resolutions;
            durMin = o.durationRange.min;
            durMax = o.durationRange.max;
          } else if (o && o.resolutions.length && o.durations.length) {
            resolutions = o.resolutions;
            durMin = Math.min(...o.durations);
            durMax = Math.max(...o.durations);
          } else {
            resolutions = [...FALLBACK_VIDEO_RESOLUTIONS];
            durMin = Math.min(...FALLBACK_VIDEO_DURATIONS);
            durMax = Math.max(...FALLBACK_VIDEO_DURATIONS);
          }
        } else {
          resolutions = [...IMAGE_RESOLUTIONS];
        }
        return { provider: id, choice: c, resolutions, durMin, durMax };
      })
    );
    out.push(...entries);
  }
  return out;
}

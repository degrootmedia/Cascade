/**
 * Default Models (Settings > Models & Providers > Default Models): the model
 * each generator starts on, per media provider.
 *
 * A row is a group of pickers that start on the same model. A default is kept
 * per provider because model ids belong to one provider
 * (`higgsfield-cli:seedance_2_5`, `openart-cli:…`, bare for OpenArt).
 *
 * Order of what a picker starts on: the pick saved on the node, shot or
 * production; then the default here, when the provider in use lists it for
 * that row; then the last model used; then the first in the list.
 *
 * The team's file carries the same map under `defaults.mediaModels`
 * (shared/team-settings.ts), and Publisher writes it from the admin's
 * `defaultMediaModels`. The three must agree on the names below.
 */
import { isImageModel, isVideoModel, modelOnSurface, type MediaDefaultCtx, type MediaProviderId, type OpenArtModelChoice } from "./ipc/media.js";

/** One row of Default Models. Every "last used" context is a row; the Edit
 *  Video node has a row and no "last used" memory. */
export type DefaultModelRow = MediaDefaultCtx | "editvideo";

export interface DefaultModelRowInfo {
  id: DefaultModelRow;
  kind: "image" | "video";
  label: string;
  /** The pickers that follow this row. */
  where: string;
}

/** The rows, in the order Settings shows them. */
export const DEFAULT_MODEL_ROWS: readonly DefaultModelRowInfo[] = [
  { id: "image", kind: "image", label: "Storyboard and Image node", where: "The storyboard's image model, the Image node and the Camera Grid node." },
  { id: "edit", kind: "image", label: "Edit image", where: "The Edit node, the storyboard's Edit, References > Edit and Image Suite > Edit." },
  { id: "upscale", kind: "image", label: "Upscale", where: "The Upscale node and Image Suite > Upscale." },
  { id: "reference", kind: "image", label: "References", where: "The reference generator and Image Suite > Generate." },
  { id: "character", kind: "image", label: "Character sheets", where: "The character builder." },
  { id: "video", kind: "video", label: "Video", where: "The Video node and the storyboard's video dialog." },
  { id: "editvideo", kind: "video", label: "Edit video", where: "The Edit Video node." },
  { id: "tween", kind: "video", label: "In-betweener", where: "The in-betweener's timeline." },
];

const ROW_IDS: ReadonlySet<string> = new Set(DEFAULT_MODEL_ROWS.map((r) => r.id));

/** The media providers a default can be set for, in the order Settings lists them. */
export const DEFAULT_MODEL_PROVIDERS: readonly MediaProviderId[] = ["openart", "higgsfield-cli", "openart-cli"];

export function isDefaultModelRow(v: unknown): v is DefaultModelRow {
  return typeof v === "string" && ROW_IDS.has(v);
}

export function isDefaultModelProvider(v: unknown): v is MediaProviderId {
  return typeof v === "string" && (DEFAULT_MODEL_PROVIDERS as readonly string[]).includes(v);
}

/** Row → model id, for one provider. */
export type DefaultModelPicks = Partial<Record<DefaultModelRow, string>>;
/** Provider → row → model id. A row that is absent has no default. */
export type DefaultMediaModels = Partial<Record<MediaProviderId, DefaultModelPicks>>;

/** The longest model id kept. */
const MAX_MODEL_ID = 512;

/** A usable model id: trimmed, not empty, not "auto" (which names no model). */
export function cleanDefaultModelId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const id = v.trim();
  return id && id !== "auto" && id.length <= MAX_MODEL_ID && !id.includes("\0") ? id : null;
}

/**
 * Keep the known providers and rows with a usable model id; drop the rest.
 * A provider left with no row is dropped too, so an empty map reads as "no
 * defaults". Used for the user's settings, the team's file and Publisher's
 * copy alike.
 */
export function cleanDefaultMediaModels(raw: unknown): DefaultMediaModels {
  const out: DefaultMediaModels = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const provider of DEFAULT_MODEL_PROVIDERS) {
    const rows = (raw as Record<string, unknown>)[provider];
    if (!rows || typeof rows !== "object" || Array.isArray(rows)) continue;
    const picks: DefaultModelPicks = {};
    for (const { id } of DEFAULT_MODEL_ROWS) {
      const model = cleanDefaultModelId((rows as Record<string, unknown>)[id]);
      if (model) picks[id] = model;
    }
    if (Object.keys(picks).length) out[provider] = picks;
  }
  return out;
}

/** The model lists a provider proves by asking the vendor, which the rows
 *  narrow by (the same three lists the pickers use). */
export interface DefaultModelCapabilities {
  /** Video models with a slot for an end frame (the in-betweener). */
  endFrame: readonly string[];
  /** Video models that take a video to edit (the Edit Video node). */
  videoEdit: readonly string[];
  /** Image models that upscale. */
  upscale: readonly string[];
}

/**
 * The models a row offers, in list order: the same rule its pickers apply to
 * the provider's list (already without hidden models, with the user's kinds
 * and surfaces on it).
 */
export function defaultModelPool(
  row: DefaultModelRow,
  choices: readonly OpenArtModelChoice[],
  caps: DefaultModelCapabilities
): OpenArtModelChoice[] {
  const images = choices.filter(isImageModel);
  const videos = choices.filter(isVideoModel);
  const among = (ids: readonly string[], list: OpenArtModelChoice[]) => {
    const ok = new Set(ids);
    return list.filter((m) => ok.has(m.id));
  };
  switch (row) {
    case "image":
    case "reference":
    case "character":
      return images.filter((m) => modelOnSurface(m, "image:generate"));
    case "edit":
      return images.filter((m) => modelOnSurface(m, "image:edit"));
    case "upscale":
      return among(caps.upscale, images);
    case "video":
      return videos.filter((m) => modelOnSurface(m, "video:generate"));
    case "editvideo":
      return among(caps.videoEdit, videos.filter((m) => modelOnSurface(m, "video:editnode")));
    case "tween":
      return among(caps.endFrame, videos);
  }
}

/** One provider's rows as Settings draws them. */
export interface DefaultModelChoices {
  provider: MediaProviderId;
  displayName: string;
  /** Whether the provider is connected. Its list cannot be read when it is not. */
  connected: boolean;
  /** Row → the models it offers (id and name), in list order. */
  rows: Record<DefaultModelRow, { id: string; displayName: string }[]>;
}

/** What Settings and the pickers are told about the defaults. */
export interface DefaultMediaModelsView {
  /** The media provider in use. */
  active: MediaProviderId;
  /** Every default saved, for every provider. */
  models: DefaultMediaModels;
  /** The defaults of the provider in use that it lists right now: what a
   *  picker starts on. When its list cannot be read, all of its defaults. */
  effective: DefaultModelPicks;
  /** The defaults that are still the value the team set (provider → rows). */
  team: Partial<Record<MediaProviderId, DefaultModelRow[]>>;
}

/** The defaults among `picks` that their row offers. */
export function listedDefaults(
  picks: DefaultModelPicks,
  choices: readonly OpenArtModelChoice[],
  caps: DefaultModelCapabilities
): DefaultModelPicks {
  const out: DefaultModelPicks = {};
  for (const { id } of DEFAULT_MODEL_ROWS) {
    const model = picks[id];
    if (model && defaultModelPool(id, choices, caps).some((m) => m.id === model)) out[id] = model;
  }
  return out;
}

/**
 * Default Models in main: what each provider's pickers offer, and the model a
 * request that names none is sent with. (The rows, and what a default may be:
 * shared/default-models.ts.)
 *
 * Everything is read through a host, at each call, so a change in Settings or
 * in the team's settings applies to the next request and the module needs no
 * Electron.
 */
import { sortByModelOrder, type MediaProviderId, type OpenArtModelChoice } from "../shared/ipc.js";
import {
  DEFAULT_MODEL_PROVIDERS,
  DEFAULT_MODEL_ROWS,
  defaultModelPool,
  listedDefaults,
  type DefaultMediaModels,
  type DefaultModelCapabilities,
  type DefaultModelChoices,
  type DefaultModelPicks,
  type DefaultModelRow,
} from "../shared/default-models.js";
import { applyKindOverrides, applyModelSurfaces, PROVIDER_META } from "./providers/registry.js";
import type { MediaProvider } from "./providers/types.js";

export interface ModelListHost {
  /** Every media provider, by id. */
  providers: Record<MediaProviderId, MediaProvider>;
  /** The media provider in use. */
  activeId(): MediaProviderId;
  /** The Model Customizer's settings (the team's, where the team locks them). */
  hidden(): string[];
  kinds(): Record<string, "image" | "video">;
  surfaces(): Record<string, readonly string[]>;
  order(): string[];
  /** Settings → Default Models: provider → row → model id. */
  defaults(): DefaultMediaModels;
}

/** Whether a request names a model ("auto" and nothing name none). */
export const namesModel = (model: unknown): model is string =>
  typeof model === "string" && !!model.trim() && model.trim() !== "auto";

export type ModelLists = ReturnType<typeof createModelLists>;

export function createModelLists(host: ModelListHost) {
  /** A provider's model list as every picker gets it: without the hidden
   *  models, with the user's kinds and surfaces on it, in the user's order.
   *  Throws when the list cannot be read. */
  const pickerModels = async (p: MediaProvider, prewarm: boolean): Promise<OpenArtModelChoice[]> => {
    const hidden = new Set(host.hidden());
    const choices = applyKindOverrides(await p.listModelChoices(), host.kinds());
    // Prefetch the video models' resolution/length options in the background
    // so the video modal and node graph populate instantly on first open.
    if (prewarm) p.prewarm?.(choices);
    const visible = hidden.size ? choices.filter((c) => !hidden.has(c.id)) : choices;
    // Tag each model with the surfaces it's allowed on so every picker can
    // filter by its own surface key.
    const surfaced = applyModelSurfaces(visible, host.surfaces());
    return sortByModelOrder(surfaced, host.order(), (c) => c.id);
  };

  /** In-betweener: which of a provider's video models accept a dedicated
   *  end-frame slot. The live probe is unioned with the models the user
   *  explicitly assigned to the in-betweener surface (that assignment IS
   *  their capability declaration). Hidden models and models classified as
   *  image are excluded. */
  const endFrameModelIds = async (p: MediaProvider): Promise<string[]> => {
    let proven: string[] = [];
    try {
      proven = await p.videoEndFrameModels();
    } catch {
      proven = [];
    }
    const hidden = new Set(host.hidden());
    const kinds = host.kinds();
    const declared = Object.entries(host.surfaces())
      .filter(([, list]) => list.includes("video:tween"))
      .map(([id]) => id);
    const out = [...new Set([...proven, ...declared])];
    return out.filter((id) => !hidden.has(id) && kinds[id] !== "image");
  };

  /** Edit-video node: which of a provider's video models accept a video
   *  input. Empty for providers with no video-edit path. */
  const videoEditModelIds = async (p: MediaProvider): Promise<string[]> => {
    try {
      const proven = await p.videoEditModels?.();
      if (!proven) return [];
      const hidden = new Set(host.hidden());
      const kinds = host.kinds();
      return proven.filter((id) => !hidden.has(id) && kinds[id] !== "image");
    } catch {
      return [];
    }
  };

  /** Upscale: which of a provider's image models upscale an existing image.
   *  The live probe is unioned with the models the user explicitly assigned
   *  to the `image:upscale` surface (that assignment IS their capability
   *  declaration). Hidden and video-classified models are excluded. */
  const upscaleModelIds = async (p: MediaProvider): Promise<string[]> => {
    let proven: string[] = [];
    try {
      proven = (await p.imageUpscaleModels?.()) ?? [];
    } catch {
      proven = [];
    }
    const hidden = new Set(host.hidden());
    const kinds = host.kinds();
    const declared = Object.entries(host.surfaces())
      .filter(([, list]) => list.includes("image:upscale"))
      .map(([id]) => id);
    const out = [...new Set([...proven, ...declared])];
    return out.filter((id) => !hidden.has(id) && kinds[id] !== "video");
  };

  /** What a provider's Default Models rows can offer right now: its picker
   *  list and the capability lists `rows` are narrowed by. Null when the list
   *  cannot be read (not connected, the read failed, or it came back empty). */
  const rowLists = async (
    id: MediaProviderId,
    rows: readonly DefaultModelRow[]
  ): Promise<{ choices: OpenArtModelChoice[]; caps: DefaultModelCapabilities } | null> => {
    const p = host.providers[id];
    if (!p.isAvailable()) return null;
    try {
      const choices = await pickerModels(p, false);
      if (!choices.length) return null;
      const [endFrame, videoEdit, upscale] = await Promise.all([
        rows.includes("tween") ? endFrameModelIds(p) : [],
        rows.includes("editvideo") ? videoEditModelIds(p) : [],
        rows.includes("upscale") ? upscaleModelIds(p) : [],
      ]);
      return { choices, caps: { endFrame, videoEdit, upscale } };
    } catch {
      return null;
    }
  };

  /** For one provider: the defaults it lists right now, which is what a
   *  picker starts on. When its list cannot be read, all of them (each picker
   *  still checks its own list). */
  const effectiveDefaults = async (id: MediaProviderId): Promise<DefaultModelPicks> => {
    const picks = host.defaults()[id] ?? {};
    const rows = Object.keys(picks) as DefaultModelRow[];
    if (!rows.length) return {};
    const lists = await rowLists(id, rows);
    return lists ? listedDefaults(picks, lists.choices, lists.caps) : picks;
  };

  /** What each provider's rows offer, for the dropdowns in Settings. A
   *  provider that is not connected (or whose list cannot be read) has empty
   *  rows. */
  const rowChoices = (): Promise<DefaultModelChoices[]> =>
    Promise.all(DEFAULT_MODEL_PROVIDERS.map(async (id): Promise<DefaultModelChoices> => {
      const rowIds = DEFAULT_MODEL_ROWS.map((r) => r.id);
      const lists = await rowLists(id, rowIds);
      const rows = Object.fromEntries(rowIds.map((row) => [
        row,
        lists ? defaultModelPool(row, lists.choices, lists.caps).map((m) => ({ id: m.id, displayName: m.displayName })) : [],
      ])) as DefaultModelChoices["rows"];
      return { provider: id, displayName: PROVIDER_META[id].displayName, connected: host.providers[id].isAvailable(), rows };
    }));

  /** For a request that names no model (the agent's tools, a production still
   *  on Auto): the model Settings → Default Models sets for `row` on the
   *  provider in use, when that provider lists it for the row right now.
   *  Undefined otherwise, and the request goes on as it did before there were
   *  defaults (the production's own image model, or the provider's choice). */
  const defaultModelFor = async (row: DefaultModelRow): Promise<string | undefined> => {
    try {
      const id = host.activeId();
      const model = host.defaults()[id]?.[row];
      if (!model) return undefined;
      const lists = await rowLists(id, [row]);
      return lists && defaultModelPool(row, lists.choices, lists.caps).some((m) => m.id === model) ? model : undefined;
    } catch {
      return undefined;
    }
  };

  /** The model a request is sent with: the one it names, else the row's default, else "auto". */
  const modelOrDefault = async (row: DefaultModelRow, model: unknown): Promise<string> =>
    namesModel(model) ? model.trim() : (await defaultModelFor(row)) ?? "auto";

  /** An image request that names no model uses the production's own image
   *  model. Where that names none either (a production still on Auto), the
   *  Storyboard and Image node default. */
  const imageDefaultFor = async (p: { openArt?: { model?: string } }): Promise<string | undefined> =>
    namesModel(p.openArt?.model) ? undefined : defaultModelFor("image");

  return {
    pickerModels, endFrameModelIds, videoEditModelIds, upscaleModelIds,
    effectiveDefaults, rowChoices, defaultModelFor, modelOrDefault, imageDefaultFor,
  };
}

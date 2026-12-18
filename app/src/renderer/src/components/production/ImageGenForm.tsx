/**
 * The shared image-generation form: model picker, resolution, aspect ratio,
 * the schema-driven advanced options, and the prompt editor with `@[name]`
 * autocomplete. Extracted from `RefGenModal` so the reference popup and the
 * Image Generation & Editing Suite render the exact same controls (one source
 * of truth for the generation surface, no copy drift).
 *
 * Fully controlled: the caller owns model/resolution/aspect/params/prompt and
 * the schema fetch (each surface seeds its options differently). The form only
 * renders + reports changes; `onRemember` lets a caller persist a dropdown
 * choice to its remembered media default.
 */
import { useEffect, type KeyboardEvent, type ReactNode } from "react";
import type {
  CliModelSchema,
  GenParams,
  ImageGenAspectRatio,
  MediaDefaultChoice,
  OpenArtModelChoice,
} from "../../../../shared/ipc.js";
import { DEFAULT_ASPECT_RATIO, isImageModel, offeredAspectRatios } from "../../../../shared/ipc.js";
import { ModelOptionsForm, type ModelOptionValues } from "../ModelOptionsForm.js";
import { ImageResolutionSelect } from "./ImageResolutionSelect.js";
import { ReferencePromptEditor } from "./prompt-panel.js";
import type { RefTagSurface } from "./ref-tag-menu.js";
import type { PromptReference } from "./references.js";

export interface ImageGenFormProps {
  /** Image models available for this surface (pre-filtered by the caller). */
  models: OpenArtModelChoice[];
  model: string;
  onModelChange: (id: string) => void;
  /** Tooltip for the model select. */
  modelTitle?: string;
  /**
   * What the model box says while it has no model, instead of the default hint: `option` fills the empty box
   * ("Loading OpenArt models…"), `note` goes under it (a reason, a Refresh button).
   */
  noModels?: { option: string; note?: ReactNode };
  resolution: string;
  onResolutionChange: (r: string) => void;
  aspectRatio: ImageGenAspectRatio;
  onAspectRatioChange: (a: ImageGenAspectRatio) => void;
  /** Live schema for the picked model (caller-owned fetch). */
  schema: CliModelSchema | null;
  params: GenParams;
  onParamsChange: (p: GenParams) => void;
  /** localStorage key persisting the Advanced panel's collapsed state. */
  persistKey: string;
  prompt: string;
  onPromptChange: (p: string) => void;
  /** Artwork-bearing references for @ autocomplete + tag previews. */
  promptRefs: PromptReference[];
  /** Which box this is, for the @ menu (a picture prompt: `REF_TAG_SURFACES.imageSuite` or `.referenceImage`). */
  tagSurface: RefTagSurface;
  promptLabel?: string;
  promptPlaceholder?: string;
  onPromptKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  /** Optional control under the prompt editor's Style label (e.g. the Image
   *  Suite's render-style picker). When supplied the Style section is always
   *  shown, even with no Style paragraph in the prompt. */
  styleControl?: ReactNode;
  /** Make the Style preview read-only (the picker above owns the choice). */
  styleReadOnly?: boolean;
  /** Persist a dropdown choice to the caller's remembered default. */
  onRemember?: (patch: MediaDefaultChoice) => void;
  /** Resolution buckets offered while the model lists none of its own
   *  (default 1k/2k/4k). A model that lists its tiers is offered those. */
  resolutions?: string[];
  /** Render everything (default), or only one half — the suite splits the
   *  controls and the prompt into different panes. */
  render?: "all" | "controls" | "prompt";
  /** Extra fields injected between the options and the prompt (name/category,
   *  source-reference picker, …). */
  children?: ReactNode;
}

/** One `@` autocomplete prompt editor over the caller's reference list. */
export function ImageGenForm({
  models,
  model,
  onModelChange,
  modelTitle,
  noModels,
  resolution,
  onResolutionChange,
  aspectRatio,
  onAspectRatioChange,
  schema,
  params,
  onParamsChange,
  persistKey,
  prompt,
  onPromptChange,
  promptRefs,
  tagSurface,
  promptLabel,
  promptPlaceholder,
  onPromptKeyDown,
  styleControl,
  styleReadOnly,
  onRemember,
  resolutions,
  render = "all",
  children,
}: ImageGenFormProps) {
  const imageModels = models.filter(isImageModel);
  const effModel = imageModels.some((m) => m.id === model) ? model : (imageModels[0]?.id ?? "");
  const showControls = render !== "prompt";
  const showPrompt = render !== "controls";
  // 1:1, 4:3 and 16:9 for every model; the upright ones (4:5, 3:4, 9:16) when the model lists them. A pick the newly
  // chosen model does not offer goes back to 16:9 once its options are known.
  const aspects = offeredAspectRatios(schema?.aspectRatios);
  const aspectOffered = aspects.includes(aspectRatio);
  useEffect(() => {
    if (schema && !aspectOffered) onAspectRatioChange(DEFAULT_ASPECT_RATIO);
  }, [schema, aspectOffered]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {showControls && (
        <>
          <label className="prod-label">Model</label>
          <select
            className="prod-openart-select"
            value={effModel}
            onChange={(e) => {
              onModelChange(e.target.value);
              onRemember?.({ model: e.target.value });
            }}
            title={modelTitle ?? "Image model"}
            disabled={imageModels.length === 0}
          >
            {imageModels.length === 0 && noModels && <option value="">{noModels.option}</option>}
            {imageModels.map((m) => (
              <option key={m.id} value={m.id} title={m.description}>{m.displayName}</option>
            ))}
          </select>
          {imageModels.length === 0 && (noModels ? noModels.note ?? null : (
            <p className="hint">No image models reported — connect the media provider.</p>
          ))}

          <div className="prod-video-row">
            <label className="prod-label">Resolution
              <ImageResolutionSelect
                schema={schema}
                value={resolution}
                fallback={resolutions}
                onChange={(r) => {
                  if (!r) return;
                  onResolutionChange(r);
                  onRemember?.({ resolution: r });
                }}
              />
            </label>
            <label className="prod-label">Aspect ratio
              <select
                className="prod-openart-select"
                value={aspectRatio}
                onChange={(e) => {
                  const a = e.target.value as ImageGenAspectRatio;
                  onAspectRatioChange(a);
                  onRemember?.({ aspectRatio: a });
                }}
              >
                {(aspectOffered ? aspects : [...aspects, aspectRatio]).map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            </label>
          </div>

          <ModelOptionsForm
            schema={schema}
            value={params as ModelOptionValues}
            onChange={(next) => onParamsChange(next as GenParams)}
            exclude={["resolution", "aspect_ratio"]}
            compact
            persistKey={persistKey}
          />
        </>
      )}

      {children}

      {showPrompt && (
        <>
          <label className="prod-label">{promptLabel ?? "Generation prompt"}</label>
          <ReferencePromptEditor
            className="prod-refgen-prompt"
            rows={7}
            resizable
            value={prompt}
            includeBrand={false}
            references={promptRefs}
            tagSurface={tagSurface}
            placeholder={promptPlaceholder ?? ""}
            styleControl={styleControl}
            styleReadOnly={styleReadOnly}
            onChange={onPromptChange}
            onKeyDown={onPromptKeyDown}
          />
        </>
      )}
    </>
  );
}

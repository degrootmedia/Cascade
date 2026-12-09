/**
 * Suite prompt/controls panel: the mode tabs (Generate · Edit · Upscale), the
 * image to edit or upscale (chosen in SuiteSourcePicker), and the shared
 * `ImageGenForm` (model, resolution, aspect, advanced options, prompt).
 * Submits through the suite's vendor-blind IPC; the cost shows once, on the
 * button.
 */
import { useMemo, useState } from "react";

import type { CliModelSchema, OpenArtModelChoice, Production } from "../../../../shared/ipc.js";
import { DEFAULT_ASPECT_RATIO, UPSCALE_UNAVAILABLE_HINT, isImageModel, resolveAspectRatio } from "../../../../shared/ipc.js";
import { SUITE_CUSTOM_STYLE_VALUE, stripSuiteStyle, suiteStyleSelectValue, withSuiteStyle } from "./suite-style.js";
import { ImageGenForm } from "../../components/production/ImageGenForm.js";
import type { PromptReference } from "../../components/production/references.js";
import { getMediaDefault, rememberMediaDefault } from "../../components/production/media-defaults.js";
import { cascadeMedia } from "../../components/production/animatic.js";
import { refThumbUrl } from "../../components/production/thumb-url.js";
import { SnippetsButton } from "../../components/snippets/SnippetsShelf.js";
import { MediaLightbox } from "../../components/common/MediaLightbox.js";
import { GenerationCostSuffix } from "../../components/production/generation-cost-label.js";
import { costAspect, isQuotableCostModel } from "../../components/production/generation-cost.js";
import { resolveSuiteModel, resolveSuiteSurfacePool, suiteModeRow } from "./suite-models.js";
import type { SuiteDraft, SuiteEntry, SuiteMode } from "./suite-types.js";
import { chosenSource, suiteSources } from "./suite-sources.js";
import { SuiteSourcePicker } from "./SuiteSourcePicker.js";

const MODE_LABEL: Record<SuiteMode, string> = { generate: "Generate", edit: "Edit", upscale: "Upscale" };

export function SuitePromptPanel({
  prod,
  draft,
  onDraftChange,
  models,
  upscaleModelIds,
  promptRefs,
  schema,
  submitting,
  queued,
  error,
  notice,
  providerName,
  providerAvailable,
  upscaleUnavailable = false,
  modelsLoading = false,
  onRefreshModels,
  entries,
  shown,
  productionQuality,
  onSubmit,
}: {
  prod: Production;
  draft: SuiteDraft;
  onDraftChange: (patch: Partial<SuiteDraft>) => void;
  models: OpenArtModelChoice[];
  /** Ids offered in Upscale mode (the provider's live upscale probe ∪ the
   *  user's `image:upscale` surface assignments). */
  upscaleModelIds: string[];
  promptRefs: PromptReference[];
  schema: CliModelSchema | null;
  submitting: boolean;
  /** Extra submits queued behind the running one. */
  queued?: number;
  error: string | null;
  notice?: string | null;
  providerName: string;
  providerAvailable: boolean;
  /** The active provider has no upscale path (OpenArt MCP) — Upscale mode is
   *  disabled with an explanatory hint. */
  upscaleUnavailable?: boolean;
  /** The provider's models are being loaded again: an empty model box says so, and the button is off. */
  modelsLoading?: boolean;
  /** Run the provider's model discovery again (the empty model box's Refresh). */
  onRefreshModels?: () => void;
  /** The suite's history: its results can be edited or upscaled. */
  entries: SuiteEntry[];
  /** The result on the canvas now: switching to Edit or Upscale with no image chosen takes it. */
  shown?: SuiteEntry | null;
  productionQuality?: string;
  onSubmit: () => void;
}) {
  // The production's Design styles — the suite's generate flow applies one per
  // submit (its prompt text as the Style paragraph; its look frame + LOOK
  // clause at generation time). Picking a style mirrors it into the prompt so
  // the read-only Style preview matches; None clears it.
  const styles = prod.styles ?? [];
  const onStyleChange = (styleId: string) => {
    if (styleId === SUITE_CUSTOM_STYLE_VALUE) return; // already the applied text; picking it changes nothing
    const style = styles.find((s) => s.id === styleId);
    onDraftChange({ styleId: styleId || undefined, prompt: withSuiteStyle(draft.prompt, style) });
  };
  /** Full-res viewer for the chosen image. */
  const [zoom, setZoom] = useState<{ url: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const media = (rel: string) => cascadeMedia(prod.meta.id, rel);
  const sources = useMemo(() => suiteSources(prod, entries, (rel) => cascadeMedia(prod.meta.id, rel)), [prod, entries]);
  const chosen = chosenSource(draft, prod, entries, media);
  const sourceWord = draft.mode === "upscale" ? "Image to upscale" : "Image to edit";
  // Generate and Edit draw from their own surface pools (see ModelSurface);
  // Upscale draws from the capability list (live probe ∪ `image:upscale`
  // assignments) — the suite consumes them, it never invents a pool.
  const surfacePool = useMemo(
    () => resolveSuiteSurfacePool(models, draft.mode, upscaleModelIds),
    [models, draft.mode, upscaleModelIds]
  );
  const activeCtx = suiteModeRow(draft.mode);
  const effectiveModel = resolveSuiteModel(draft.model, surfacePool, getMediaDefault(activeCtx)?.model);
  const aspect = (resolveAspectRatio(draft.aspectRatio) as SuiteDraft["aspectRatio"]) ?? DEFAULT_ASPECT_RATIO;
  const needsSource = draft.mode !== "generate";
  const canSubmit =
    (draft.mode === "upscale" || draft.prompt.trim().length > 0) &&
    providerAvailable &&
    (needsSource ? !!(draft.sourceRefId || draft.sourcePath) : true) &&
    surfacePool.length > 0;
  // The model box with no model to offer: loading, or empty after loading (with a Refresh). A box that has models
  // keeps working while they load again. A provider that is not available says so under the form instead.
  const noModelWords = surfacePool.length
    ? null
    : modelsLoading
      ? `Loading ${providerName} models…`
      : models.some(isImageModel)
        ? `${providerName} has no model for ${MODE_LABEL[draft.mode]} right now.`
        : `No image models from ${providerName} yet.`;
  const noModels = !noModelWords
    ? undefined
    : modelsLoading
      ? { option: noModelWords }
      : {
          option: "No models",
          ...(providerAvailable
            ? {
                note: (
                  <p className="hint suite-models-empty" data-testid="suite-models-empty">
                    <span>{noModelWords}</span>
                    {onRefreshModels && (
                      <button type="button" className="prod-btn ghost" title={`Ask ${providerName} for its models again`} onClick={onRefreshModels}>
                        Refresh
                      </button>
                    )}
                  </p>
                ),
              }
            : {}),
        };
  const submitTitle = submitting ? "Click to queue another generation" : noModelWords ?? undefined;

  const costReq = isQuotableCostModel(effectiveModel)
    ? {
        model: effectiveModel,
        kind: "image" as const,
        resolution: draft.resolution,
        aspectRatio: costAspect(draft.params),
        ...(productionQuality ? { quality: productionQuality } : {}),
        ...(draft.params && Object.keys(draft.params).length ? { params: { ...draft.params } } : {}),
      }
    : null;

  return (
    <section className="suite-prompt" aria-label="Suite controls">
      <div className="suite-prompt-snippets-row"><SnippetsButton /></div>
      <div className="suite-prompt-tabs">
        {(["generate", "edit", "upscale"] as const).map((m) => {
          const disabled = m === "upscale" && upscaleUnavailable;
          return (
            <button
              key={m}
              className={"suite-prompt-tab" + (draft.mode === m ? " active" : "") + (disabled ? " disabled" : "")}
              aria-pressed={draft.mode === m}
              disabled={disabled}
              title={disabled ? UPSCALE_UNAVAILABLE_HINT : undefined}
              onClick={() => {
                // Edit prompts never carry a style: entering Edit removes any Style paragraph carried over from Generate and clears the pick.
                onDraftChange({ mode: m, ...(m === "edit" ? { prompt: stripSuiteStyle(draft.prompt), styleId: undefined } : {}) });
                // With no image chosen yet, Edit and Upscale take the result on the canvas, else the first image offered.
                if (m !== "generate" && !draft.sourceRefId && !draft.sourcePath) {
                  const pick = shown?.outputPath && !shown.pending && !shown.error ? { sourcePath: shown.outputPath } : sources[0]?.sources[0]?.pick;
                  if (pick) onDraftChange({ mode: m, ...pick });
                }
              }}
            >
              {MODE_LABEL[m]}
            </button>
          );
        })}
      </div>

      {needsSource && (
        <>
          <div className="prod-label">{sourceWord}</div>
          <div className="suite-source" data-testid="suite-source">
            {chosen ? (
              <>
                <button className="suite-source-thumb" title="View full size" onClick={() => setZoom({ url: chosen.url, name: chosen.name })}>
                  <img src={refThumbUrl(chosen.url)} alt={`${sourceWord}: ${chosen.name}`} loading="lazy" decoding="async" />
                </button>
                <span className="suite-source-name" title={chosen.detail || chosen.name}>{chosen.name}</span>
              </>
            ) : (
              <span className="suite-source-name hint">{sources.length ? "No image chosen yet." : "Nothing to pick yet: generate an image, or add a reference on the Design page."}</span>
            )}
            <button className="prod-btn ghost" disabled={!sources.length} onClick={() => setPicking(true)}>
              {chosen ? "Change…" : "Choose…"}
            </button>
          </div>
          {picking && (
            <SuiteSourcePicker
              title={sourceWord}
              groups={sources}
              chosenKey={chosen?.key}
              onPick={(s) => {
                onDraftChange({ sourceRefId: undefined, sourcePath: undefined, ...s.pick });
                setPicking(false);
              }}
              onCancel={() => setPicking(false)}
            />
          )}
        </>
      )}

      <ImageGenForm
        models={surfacePool}
        model={draft.model}
        onModelChange={(m) => onDraftChange({ model: m })}
        {...(noModels ? { noModels } : {})}
        resolution={draft.resolution}
        onResolutionChange={(r) => onDraftChange({ resolution: r })}
        aspectRatio={aspect}
        onAspectRatioChange={(a) => onDraftChange({ aspectRatio: a })}
        schema={schema}
        params={draft.params ?? {}}
        onParamsChange={(p) => onDraftChange({ params: p })}
        persistKey="cascade.modelOptions.advanced.suite"
        prompt={draft.prompt}
        onPromptChange={(p) => onDraftChange({ prompt: p })}
        promptRefs={promptRefs}
        styleControl={
          draft.mode === "generate" ? (
            <select
              className="prod-openart-select prod-prompt-style"
              value={suiteStyleSelectValue(draft.prompt, draft.styleId, styles)}
              onChange={(e) => onStyleChange(e.target.value)}
              title="Apply a style from Design — its text plus its look frame"
            >
              <option value="">None</option>
              {suiteStyleSelectValue(draft.prompt, draft.styleId, styles) === SUITE_CUSTOM_STYLE_VALUE && (
                <option value={SUITE_CUSTOM_STYLE_VALUE}>Custom (in prompt)</option>
              )}
              {styles.map((s) => (
                <option key={s.id} value={s.id}>{s.index}. {s.name || `Style ${s.index}`}</option>
              ))}
            </select>
          ) : undefined
        }
        styleReadOnly={draft.mode === "generate"}
        render={draft.mode === "upscale" ? "controls" : "all"}
        promptLabel={draft.mode === "edit" ? "Edit prompt" : "Generation prompt"}
        promptPlaceholder={
          draft.mode === "edit"
            ? 'Describe the edit, e.g. "make it darker, add warm candlelight" — type @ to cite a reference'
            : 'Describe the image, e.g. "a red velvet gondola interior, cinematic light" — type @ to cite a reference'
        }
        onPromptKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canSubmit) void onSubmit();
        }}
        onRemember={(patch) => rememberMediaDefault(activeCtx, patch)}
      />

      {!providerAvailable && (
        <p className="error-text">The active media provider ({providerName}) isn't available — connect it in Settings, or switch providers.</p>
      )}
      {error && <p className="error-text">{error}</p>}
      {notice && <p className="suite-notice">{notice}</p>}

      <button
        className="prod-btn prod-edit-go"
        disabled={!canSubmit}
        title={submitTitle}
        onClick={() => void onSubmit()}
      >
        {submitting
          ? (queued ? `Generating… (${queued} queued)` : "Generating…")
          : <>{draft.mode === "edit" ? "Edit" : draft.mode === "upscale" ? "Upscale" : "Generate"}<GenerationCostSuffix req={costReq} /></>}
      </button>
      <p className="hint">
        {draft.mode === "edit"
          ? "The image is sent with your words; the result is a new image here (the original is untouched). Ctrl+Enter to submit."
          : draft.mode === "upscale"
            ? "The image is sent to an upscale model; the result is a new image here (the original is untouched). Ctrl+Enter to submit."
            : "The result is saved here, in the production's folder: no reference is made until you save one. Ctrl+Enter to submit."}
      </p>
      {zoom && (
        <MediaLightbox name={zoom.name} src={zoom.url} kind="image" onClose={() => setZoom(null)} />
      )}
    </section>
  );
}

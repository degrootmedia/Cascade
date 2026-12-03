/**
 * openart-core — the vendor-neutral OpenArt schema grammar: model-list
 * shaping, form-schema parsing, and video option extraction.
 *
 * The OpenArt MCP server and the OpenArt CLI binary front the SAME backend,
 * so their `model list` items and `model form` JSON Schemas share a
 * vocabulary. Both transports (`OpenArtClient`, `OpenArtCliProvider`) shape
 * dropdown choices and read resolutions/lengths through these pure
 * functions — the parsing lives in exactly one place, and the transports
 * differ only in how they fetch the raw replies.
 */
import {
  parseJsonLooseArray,
  parseJsonLooseObject,
} from "../../shared/prompt-grammar.js";
import type { CliModelSchema, ModelParamOption, OpenArtModelChoice, VideoModelOptions } from "../../shared/ipc.js";
import { buildModelSchema, type RawModelParam } from "./model-schema.js";

/** Extract the first signed number from a duration label ("5s"→5, "5 sec"→5,
 *  "-1"→-1, "auto"→NaN). Preserves the sign so OpenArt's -1 "auto/random"
 *  sentinel is never misread as a positive 1s length. */
export const openArtDurationNumber = (v: unknown): number => {
  const m = String(v).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : NaN;
};

/** Parse an OpenArt model-list reply into dropdown choices. */
export function parseOpenArtModels(raw: string): Array<Record<string, unknown>> {
  const arr = parseJsonLooseArray(raw);
  if (arr) {
    return arr.filter((m) => m && typeof m === "object") as Array<Record<string, unknown>>;
  }
  const obj = parseJsonLooseObject(raw);
  if (obj) {
    // OpenAI-style / list envelopes: { data: [...] }, { items: [...] },
    // { models: [...] }, { list: [...] }, { results: [...] }.
    for (const key of ["data", "items", "models", "list", "results"]) {
      const v = obj[key];
      if (Array.isArray(v)) return v.filter((m) => m && typeof m === "object") as Array<Record<string, unknown>>;
    }
    // Some servers return a plain map { modelId: {…}, … }. Only trust it when
    // EVERY value is an object (so an { error: "…" } envelope isn't misread).
    const vals = Object.values(obj);
    if (vals.length && vals.every((v) => v && typeof v === "object")) {
      return vals as Array<Record<string, unknown>>;
    }
  }
  return [];
}

/** Shape an OpenArt model list into dropdown choices. */
export function shapeOpenArtModelChoices(raw: string): OpenArtModelChoice[] {
  const out: OpenArtModelChoice[] = [];
  for (const m of parseOpenArtModels(raw)) {
    const id = String(m.model ?? m.id ?? m.model_id ?? m.name ?? "").trim();
    if (!id) continue;
    const displayName = String(m.displayName ?? m.display_name ?? m.name ?? id);
    const description = String(m.description ?? m.summary ?? m.recommendedFor ?? "");
    // Capability signals. Descriptions are marketing copy that routinely
    // mention both modalities, so they are only a LAST resort: structured
    // fields (media/modes/output-kind) decide whenever they carry any
    // image/video signal, and the description only fills in when they're
    // silent. This keeps image models whose copy mentions "video" out of
    // the video lists without dropping models whose structured fields carry
    // no modality tokens at all.
    const mediaList = Array.isArray(m.media) ? (m.media as unknown[]).map(String) : [];
    const modesList = Array.isArray(m.modes) ? (m.modes as unknown[]).map(String) : [];
    // The modern model list exposes `modes` as an OBJECT keyed by output
    // media: `{ image: [{mode,description}], video: [{mode,…}] }`. Parse the
    // video-mode spellings so generation can submit in the mode that
    // actually carries references (e.g. `element2video`), and so an
    // image-only model whose description merely mentions "video" is never
    // offered in the video dropdowns.
    const modesByMedia: Record<string, string[]> = {};
    if (m.modes && typeof m.modes === "object" && !Array.isArray(m.modes)) {
      for (const [media, list] of Object.entries(m.modes as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        modesByMedia[media.toLowerCase()] = list
          .map((e) => String((e as { mode?: unknown } | null)?.mode ?? e ?? ""))
          .filter(Boolean);
      }
    }
    const videoModes = modesByMedia.video ?? [];
    const imageModes = modesByMedia.image ?? [];
    const kindField = String(m.output_type ?? m.outputType ?? m.type ?? m.category ?? "").toLowerCase();
    const structuredVideo =
      /video/.test(kindField) ||
      modesList.some((s) => /video/i.test(s)) ||
      videoModes.length > 0 ||
      mediaList.some((s) => /video/i.test(s));
    const structuredImage =
      /image/.test(kindField) ||
      modesList.some((s) => /image/i.test(s)) ||
      imageModes.length > 0 ||
      mediaList.some((s) => /image/i.test(s));
    const videoOutput = structuredVideo || (!structuredVideo && !structuredImage && /video/i.test(description));
    const imageOutput = structuredImage || (!structuredVideo && !structuredImage && /image/i.test(description));
    // Credit cost: OpenArt sometimes reports it on the model entry — take the
    // first plausible number; otherwise null (unknown).
    const costRaw = m.cost ?? m.price ?? m.credit_cost ?? m.base_cost;
    let cost: number | null = null;
    if (typeof costRaw === "number" && Number.isFinite(costRaw)) cost = costRaw;
    else if (costRaw && typeof costRaw === "object") {
      const v = (costRaw as Record<string, unknown>).base_cost ?? (costRaw as Record<string, unknown>).amount;
      if (typeof v === "number" && Number.isFinite(v)) cost = v;
    }
    out.push({ id, displayName, description, imageInput: imageOutput, videoInput: videoOutput, cost, videoModes });
  }
  return out;
}

/** Does a form enum label look like a video resolution? Accepts "4K"/"2K"/
 *  "8K" (incl. "4K Ultra HD"), "480p"/"1080p"/"2160p", "1920x1080", bare
 *  numbers like "1080", and "HD"/"FHD"/"QHD"/"UHD"/"Full HD" — plus annotated
 *  labels like "4K Ultra HD (3840x2160)" that contain a resolution token. */
export function openArtLooksLikeResolution(s: string): boolean {
  const t = s.trim();
  if (/\d+(?:\.\d+)?\s*k|\d{3,4}\s*p|\d+\s*[x×]\s*\d+/i.test(t)) return true;
  if (/^\d{3,4}$/.test(t)) return true;
  return /^(?:full\s+hd|fhd|qhd|uhd|hd)$/i.test(t);
}

/** Extract the field map out of an OpenArt model-form reply. */
export function parseOpenArtFormProperties(raw: string): Record<string, unknown> | null {
  const j = parseJsonLooseObject(raw);
  if (!j) return null;
  const schema = j.jsonSchema as Record<string, unknown> | undefined;
  const allOf = Array.isArray(schema?.allOf) ? (schema.allOf as Record<string, unknown>[]) : [];
  // Merge every schema block (the MCP form tool splits a form across
  // allOf entries); a later block can carry the reference array even when
  // the first only has the prompt/duration fields.
  const merged: Record<string, unknown> = {};
  let found = false;
  const absorb = (props: unknown) => {
    if (props && typeof props === "object") {
      Object.assign(merged, props as Record<string, unknown>);
      found = true;
    }
  };
  for (const entry of allOf) absorb(entry?.properties);
  absorb(schema?.properties);
  return found ? merged : null;
}

/** Pull the resolution/duration/quality/aspect options out of a model form's
 *  props map. Resolution and quality are split so a quality enum no longer
 *  pollutes the resolution ladder (and vice versa); aspect ratios and every
 *  remaining enum land on the extended surface for the Advanced panel. */
export function extractOpenArtVideoOptions(props: Record<string, unknown>): VideoModelOptions {
  const out: VideoModelOptions = { resolutions: [], durations: [] };
  const ratios = new Set<string>();
  const qualities = new Set<string>();
  const params: ModelParamOption[] = [];
  let defaultResolution: string | undefined;
  let defaultQuality: string | undefined;
  const asDefault = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  for (const key of Object.keys(props)) {
    const p = props[key] as {
      type?: string; enum?: unknown[]; default?: unknown; minimum?: unknown; maximum?: unknown; oneOf?: unknown[]; anyOf?: unknown[];
    } | undefined;
    if (!p) continue;
    if (/duration|length|seconds|clip|frames|time/i.test(key)) {
      const nums = new Set<number>();
      if (Array.isArray(p.enum)) {
        for (const v of p.enum) {
          const n = openArtDurationNumber(v);
          if (Number.isFinite(n) && n > 0 && n <= 120) nums.add(Math.round(n));
        }
      }
      // oneOf/anyOf const choices (e.g. [{const:-1,"Auto"},{const:5},{const:8}])
      // — the sentinel const (-1/0/auto) is filtered out by the n > 0 check.
      for (const c of [...(p.oneOf ?? []), ...(p.anyOf ?? [])]) {
        const cand = (c as { const?: unknown } | null | undefined)?.const;
        const nestedEnum = (c as { enum?: unknown[] } | null | undefined)?.enum;
        if (Array.isArray(nestedEnum)) {
          for (const v of nestedEnum) {
            const n = openArtDurationNumber(v);
            if (Number.isFinite(n) && n > 0 && n <= 120) nums.add(Math.round(n));
          }
        }
        if (cand === undefined) continue;
        const n = openArtDurationNumber(cand);
        if (Number.isFinite(n) && n > 0 && n <= 120) nums.add(Math.round(n));
      }
      // Numeric bounds as a range (integer/number, or type-less min/max) —
      // only when no closed set was published: an explicit list wins over
      // bounds, which would otherwise add unsupported in-between lengths.
      if (nums.size === 0 && (p.minimum !== undefined || p.maximum !== undefined) &&
          (p.type === undefined || p.type === "integer" || p.type === "number")) {
        const min = Number(p.minimum) > 0 ? Math.ceil(Number(p.minimum)) : 1;
        const max = Number(p.maximum) > 0 ? Math.floor(Number(p.maximum)) : min + 15;
        for (let n = min; n <= max && n <= 120; n++) nums.add(n);
      }
      for (const n of nums) out.durations.push(n);
      // A numeric duration with no closed set and no published bounds is
      // open-ended (any integer seconds) — report the range so the UI
      // offers a per-second dropdown instead of a hardcoded ladder. The
      // submit-side check already lets any length through when the
      // extracted list is empty.
      if (nums.size === 0 && (p.type === undefined || p.type === "integer" || p.type === "number")) {
        out.durationRange = {};
      }
      continue;
    }
    if (!Array.isArray(p.enum)) continue;
    const vals = p.enum.map((v) => String(v).trim()).filter(Boolean);
    if (!vals.length) continue;
    if (/aspect/i.test(key)) {
      for (const s of vals) ratios.add(s);
    } else if (/resolution|size/i.test(key)) {
      for (const s of vals) if (openArtLooksLikeResolution(s)) out.resolutions.push(s);
      const d = asDefault(p.default);
      if (d) defaultResolution = d;
    } else if (/quality|definition/i.test(key)) {
      // A quality-ish flag whose labels are really resolutions (Wan's
      // 720p/1080p quality ladder) keeps them on the resolution ladder;
      // otherwise the values become an explicit quality control.
      for (const s of vals) {
        if (openArtLooksLikeResolution(s)) out.resolutions.push(s);
        else qualities.add(s);
      }
      const d = asDefault(p.default);
      if (d && !openArtLooksLikeResolution(d)) defaultQuality = d;
    } else if (!/prompt/i.test(key)) {
      params.push({
        flag: `--${key.replace(/_/g, "-")}`,
        key,
        values: vals,
        ...(asDefault(p.default) ? { defaultValue: asDefault(p.default) } : {}),
        exposure: "advanced",
        label: key.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      });
    }
  }
  out.resolutions = Array.from(new Set(out.resolutions));
  out.durations = Array.from(new Set(out.durations)).sort((a, b) => a - b);
  if (ratios.size) out.aspectRatios = [...ratios];
  if (qualities.size) out.qualities = [...qualities];
  if (defaultResolution) out.defaultResolution = defaultResolution;
  if (defaultQuality) out.defaultQuality = defaultQuality;
  if (params.length) out.params = params;
  return out;
}

/** Build the normalized option schema from an OpenArt form's props map. The
 *  same grammar every provider shares (see model-schema.ts); OpenArt exposes
 *  its parameters as JSON-Schema properties (enum / oneOf / anyOf consts). */
export function openArtSchemaFromProps(
  jobType: string,
  props: Record<string, unknown>
): CliModelSchema {
  const params: RawModelParam[] = [];
  for (const [key, raw] of Object.entries(props)) {
    const p = raw as {
      type?: string;
      enum?: unknown[];
      default?: unknown;
      minimum?: unknown;
      maximum?: unknown;
      oneOf?: unknown[];
      anyOf?: unknown[];
    } | undefined;
    if (!p) continue;
    const options: string[] = [];
    if (Array.isArray(p.enum)) for (const v of p.enum) options.push(String(v));
    for (const c of [...(p.oneOf ?? []), ...(p.anyOf ?? [])]) {
      const cv = (c as { const?: unknown } | null | undefined)?.const;
      if (cv !== undefined) options.push(String(cv));
    }
    const num = (v: unknown): number | undefined =>
      typeof v === "number" && Number.isFinite(v) ? v : undefined;
    params.push({
      name: key,
      type: p.type,
      options: options.length ? options : undefined,
      default: p.default,
      min: num(p.minimum),
      max: num(p.maximum),
    });
  }
  const aspect = params.find((p) => /aspect/i.test(p.name))?.options ?? [];
  return buildModelSchema({
    jobType,
    params,
    aspectRatios: aspect.map(String),
  });
}

/** A creation status that means the job is still running (not terminal). */
export const OPENART_JOB_FAILED_RX = /fail|cancel|error/i;
export const OPENART_JOB_DONE_RX = /complet|success|succeed|done|finish|ready/i;

/** Read `{status, failed}` out of an OpenArt creation reply — the MCP
 *  `creation_get`/`wait` text or the CLI `creation get/wait --json` stdout —
 *  tolerating nested envelopes (`{data:{status}}`, `{creation:{state}}`, …). */
export function openArtCreationStatus(text: string): { status: string; failed: boolean } {
  const probe = (o: Record<string, unknown>): string => {
    const direct = ["status", "state"].map((k) => o[k]).find((v) => typeof v === "string" && (v as string).trim());
    if (typeof direct === "string") return direct;
    for (const key of ["creation", "data", "result", "job"]) {
      const v = o[key];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const nested = probe(v as Record<string, unknown>);
        if (nested) return nested;
      }
    }
    return "";
  };
  const obj = parseJsonLooseObject(text);
  if (obj) {
    const s = probe(obj as Record<string, unknown>);
    if (s) return { status: s, failed: OPENART_JOB_FAILED_RX.test(s) };
  }
  const arr = parseJsonLooseArray(text);
  if (arr) {
    for (const e of arr) {
      if (e && typeof e === "object") {
        const s = probe(e as Record<string, unknown>);
        if (s) return { status: s, failed: OPENART_JOB_FAILED_RX.test(s) };
      }
    }
  }
  return { status: "", failed: false };
}

/** Keys whose values are generation INPUTS (prompts, uploaded references, start
 *  frames) — never result media. A creation reply echoes these, so a blind URL
 *  scan once downloaded a reference image as the output (the camera-grid node
 *  got its own source back). Any `input…` key is an input: the live creation
 *  reply echoes every uploaded reference — VIDEO references included — under
 *  `inputImages`, ahead of the output, and a video job once stored its own
 *  input clip as the result because that key wasn't recognized. */
const OPENART_INPUT_KEY_RX =
  /^(params?|prompt|input.*|references?|(visual|video|audio|image)_?references?|reference_?(images?|videos?|audios?|media)|(start|end|first|last)_?(frame|image)|source_?(image|video|audio|media)|init_?(image|video)|mask|control_?image|element_?images?|request|form_?data?|image2image)$/i;

/** Keys holding a PREVIEW of the output (`thumbnailUrl`, a poster, a cover) —
 *  never the output itself, so never a download candidate: a failed output
 *  download must not fall through to a low-res thumbnail. */
const OPENART_PREVIEW_KEY_RX = /thumb|poster|preview|cover/i;

/** Result-bearing keys, tried before the broader scan so the generated output
 *  always precedes a stray URL. */
const OPENART_RESULT_KEYS = [
  "url", "urls", "result_url", "result_urls", "image_url", "video_url",
  "download_url", "file_url", "result", "results", "output", "outputs",
  "resources", "resource",
  "images", "image", "videos", "video", "media", "files",
];

/** Result keys whose value is unambiguously the job's OUTPUT. A URL under one
 *  of these is accepted even without a media extension (OpenArt's CDN links
 *  often carry none), so an extension-less result URL still beats an echoed
 *  input image. `resources` is where the live creation reply lists its
 *  outputs. The ambiguous keys (`url`, `images`, `image`, `media`, `files`,
 *  …) keep the extension requirement — they routinely echo uploaded inputs. */
const OPENART_AUTHORITATIVE_RESULT_KEYS = new Set([
  "result_url", "result_urls", "image_url", "video_url",
  "download_url", "file_url", "result", "results", "output", "outputs",
  "resources", "resource",
]);

/** Collect result media URLs out of an OpenArt creation reply (MCP text or CLI
 *  `--json` stdout). Result-bearing fields win; the recursive scan then skips
 *  the echoed input/reference fields, so a reference URL can never be mistaken
 *  for the generated output. A URL under an unambiguous result key is accepted
 *  even without a media extension (see `OPENART_AUTHORITATIVE_RESULT_KEYS`);
 *  everywhere else the URL must carry a media extension. Non-JSON replies fall
 *  back to a plain URL scan. */
export function openArtCreationResultUrls(text: string, video: boolean): string[] {
  const extRx = video ? /\.(mp4|webm|mov|m4v)(\?|$)/i : /\.(png|jpe?g|webp|gif)(\?|$)/i;
  const urlRx = /https?:\/\/[^\s"'\\]+/g;
  const out: string[] = [];
  const push = (u: string) => {
    const clean = u.replace(/[),.\]}>]+$/, "");
    if (clean && !out.includes(clean)) out.push(clean);
  };
  const collect = (v: unknown, authoritative: boolean): void => {
    if (typeof v === "string") {
      for (const m of v.match(urlRx) ?? []) if (authoritative || extRx.test(m)) push(m);
    } else if (Array.isArray(v)) {
      for (const e of v) collect(e, authoritative);
    } else if (v && typeof v === "object") {
      walk(v as Record<string, unknown>, authoritative);
    }
  };
  const walk = (o: Record<string, unknown>, fromResult = false): void => {
    for (const key of OPENART_RESULT_KEYS) {
      if (o[key] !== undefined) collect(o[key], fromResult || OPENART_AUTHORITATIVE_RESULT_KEYS.has(key));
    }
    for (const [k, v] of Object.entries(o)) {
      if (OPENART_RESULT_KEYS.includes(k) || OPENART_INPUT_KEY_RX.test(k) || OPENART_PREVIEW_KEY_RX.test(k)) continue;
      collect(v, fromResult);
    }
  };
  const obj = parseJsonLooseObject(text);
  if (obj) {
    walk(obj as Record<string, unknown>);
    return out; // JSON reply: never blind-scan the whole blob (would catch inputs)
  }
  const arr = parseJsonLooseArray(text);
  if (arr) {
    for (const e of arr) if (e && typeof e === "object") walk(e as Record<string, unknown>);
    return out;
  }
  for (const m of text.match(urlRx) ?? []) if (extRx.test(m)) push(m);
  return out;
}

/** Human-readable summary of accepted clip lengths ("4–15s" for a
 *  contiguous range, "5, 10s" for discrete picks) for validation errors. */
export function describeOpenArtDurations(durations: number[]): string {
  const sorted = [...durations].sort((a, b) => a - b);
  let contiguous = sorted.length > 2;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) { contiguous = false; break; }
  }
  if (contiguous) return `${sorted[0]}–${sorted[sorted.length - 1]}s`;
  return `${sorted.join(", ")}s`;
}

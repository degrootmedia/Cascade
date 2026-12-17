/**
 * HiggsfieldCliProvider — the official `higgsfield` CLI binary's
 * MediaProvider adapter (https://github.com/higgsfield-ai/cli, `higgsfield`
 * / `higgs` / `hf`; also distributed as npm `@higgsfield/cli`).
 *
 * Command mapping (probed from CLI v1.1.24 `--help` + MODELS.md + the
 * official higgsfield-generate skill):
 * - catalog:  `model list --image/--video --json` →  model items (job_type
 *               ids are the SAME raw ids the Higgsfield MCP catalog uses)
 * - detail:   `model get <job_type> --json` →  `{aspect_ratios, durations,
 *               parameters, medias}` (same vocabulary as the MCP
 *               models_explore detail: parameters with options/min/max,
 *               medias with roles)
 * - submit:   `generate create <job_type> --prompt … [--start-image …]
 *               [--end-image …] [--image-references …] [--video-references …]
 *               [--duration N] [--resolution …] [--aspect_ratio …] --json`
 *               (no --wait) →  job id(s)
 * - poll:     `generate wait <id> --timeout … --interval … --json` →  final
 *               job object(s) with result URLs; `generate get <id> --json`
 *               for rechecks
 * - history:  `generate list --image|--video --size N --json` →  the
 *               account's recent jobs, newest first: an array of the same
 *               object `generate get` prints (probed live on v1.2.3; see
 *               `parseHiggsfieldJobList`)
 * - credits:  `account status --json`
 * - workflows: `workflow list --json` → `[{display_name, job_type, type}]`;
 *   `workflow get <name> --json` → `{params, cost_params, rules, type}`
 *   (same param vocabulary as `model get`); submit via
 *   `generate workflow <name> [--param value]…` then `generate wait/get`
 *   (same job id space as models). Cost is `generate cost workflow
 *   <name>` with ONLY the workflow's declared `cost_params` — verified
 *   live (v1.1.25): media flags there fail with "Model does not accept
 *   media inputs." and non-cost params with "Unknown params", while the
 *   submit form takes `--image-references <path>` normally.
 *
 * Feature notes vs the MCP adapter: end frames ride `--end-image`
 * (in-betweener fully supported on seedance/kling/cinematic-studio/…);
 * extra image/video refs ride repeatable `--image-references` /
 * `--video-references`; `seedance_2_5` needs `--mode omni_reference`
 * whenever media is attached (its `t2v` mode accepts none). There is no
 * project concept (resolveProject returns null, like the MCP adapter).
 *
 * The subprocess is injected via the constructor — the seam. A fake `run`
 * substitutes for the live binary in tests, so the module's interface IS
 * the test surface. This module never imports the MCP manager or Electron.
 */
import { closestResolution } from "../../shared/resolution.js";
import { resolutionsAllowedByRules } from "../../shared/cel-lite.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { bundledTool, exeName } from "../bundled.js";
import {
  defaultCliRun,
  resolveCliOnPath,
  writeCliTempRefs,
  type CliRun,
  type CliRunResult,
} from "./cli-run.js";
import { downloadBytes, tryDownloadBytes, DownloadError } from "./download.js";
import { GenerationFailedError } from "./job-outcome.js";
import { assetPath, writeShotVideo, writeWorkflowResults, type ImageGenFn } from "../pipeline.js";
import {
  dataUrlToBytes,
  IMAGE_URL_RX,
  parseJsonLooseArray,
  parseJsonLooseObject,
  VIDEO_URL_RX,
} from "../../shared/prompt-grammar.js";
import {
  DRAFT_FINALIZE_MIN_CLI,
  buildFromDraftArgs,
  cliVersionAtLeast,
  draftExpired,
  draftExpiresAt,
  draftSubmissionFromArgs,
  draftSubmissionFromRecord,
  finalizeResolutions,
  isDraftCapableModel,
  matchDraftUploads,
  regenerateResolutions,
  resolutionName,
  submitsAsDraft,
} from "../../shared/draft.js";
import {
  genjutsuModeForModelId,
  resolveAspectRatio,
  type CliModelSchema,
  type CliOptionField,
  type ImageGenAspectRatio,
  type ImageModelOptions,
  type GenerationCostRequest,
  type LedgerGenMeta,
  type ModelParamOption,
  type OpenArtBoardConfig,
  type OpenArtModelChoice,
  type PendingImageGen,
  type PendingVideoGen,
  type ProviderJobListing,
  type ReceiptSink,
  type DraftSubmission,
  type DraftUpgradeChoice,
  type DraftUpgradeOptions,
  type TakeDraft,
  type Production,
  type ProductionShot,
  type VideoGenOptions,
  type VideoModelOptions,
  type WorkflowChoice,
  type WorkflowCostRequest,
  type WorkflowGenRequest,
  type WorkflowGenResult,
  type PendingWorkflowGen,
} from "../../shared/ipc.js";
import type { GenerationRecorder, MediaProvider, ProviderEmit, WorkflowFetchResult } from "./types.js";
import { assertReferenceInputs, citePrompt, citeSourceTag, resolvePromptRefs, styleRefNames } from "./refs.js";
import { buildModelSchema, OWNED_FLAGS, type RawModelParam } from "./model-schema.js";
import { imagePixelSize } from "./image-size.js";
import { accountFromJson } from "../../shared/accounts.js";

/** Prefix marking model ids that belong to this provider (see types.ts).
 *  The raw id is the CLI job_type (`seedance_2_5`); the legacy MCP prefix
 *  `higgsfield:` is accepted as an alias (same vendor id space) so saved
 *  MCP-era picks keep submitting. */
export const HIGGSFIELD_CLI_ID_PREFIX = "higgsfield-cli:";

/** Strip the CLI prefix; foreign ids come back unchanged. */
export function higgsfieldCliRawId(modelId: string): string {
  return modelId.startsWith(HIGGSFIELD_CLI_ID_PREFIX)
    ? modelId.slice(HIGGSFIELD_CLI_ID_PREFIX.length)
    : modelId;
}

/** Raw job_type for an id this transport serves: strips our prefix, the
 *  legacy MCP transport's `higgsfield:` prefix (same vendor id space, removed),
 *  or nothing for unprefixed picks. Anything else namespaced is foreign. */
function rawJobType(modelId: string): string {
  const t = modelId.trim();
  if (t.startsWith(HIGGSFIELD_CLI_ID_PREFIX)) return t.slice(HIGGSFIELD_CLI_ID_PREFIX.length);
  if (t.startsWith("higgsfield:")) return t.slice("higgsfield:".length);
  return t;
}

/** The model a draft is sent again with: the one kept with the draft (what
 *  was really sent), and only without it the one its take names. A take can
 *  name "auto" or a model picked since; the draft's own request cannot. */
function draftModelId(draft: TakeDraft, takeModel: string): string {
  const named = rawJobType(takeModel);
  return draft.submitted?.model || (named && named !== "auto" ? named : "");
}

/** Prefix marking workflow ids (`higgsfield-cli:workflow:<name>`). It
 *  nests under the model prefix so vendor routing keeps working, while
 *  the `workflow:` segment keeps workflow names out of every model path
 *  (a workflow submits via `generate workflow`, never `generate create`,
 *  and several workflow job_types also resolve as models). */
export const HIGGSFIELD_CLI_WORKFLOW_ID_PREFIX = `${HIGGSFIELD_CLI_ID_PREFIX}workflow:`;

/** True when the id names a workflow (namespaced), not a model. */
export function isHiggsfieldWorkflowId(id: string): boolean {
  return id.trim().startsWith(HIGGSFIELD_CLI_WORKFLOW_ID_PREFIX);
}

/** Raw workflow name for a namespaced workflow id or a bare name;
 *  "" for anything else (model ids, foreign namespaces). */
export function higgsfieldWorkflowName(id: string): string {
  const t = id.trim();
  if (t.startsWith(HIGGSFIELD_CLI_WORKFLOW_ID_PREFIX)) return t.slice(HIGGSFIELD_CLI_WORKFLOW_ID_PREFIX.length).trim();
  return t.includes(":") ? "" : t;
}

/** True when the id names a foreign provider (an explicit namespace that is
 *  neither this transport's nor the legacy MCP `higgsfield:` alias). */
function isForeignId(modelId: string): boolean {
  const t = modelId.trim();
  return t.includes(":") && !t.startsWith(HIGGSFIELD_CLI_ID_PREFIX) && !t.startsWith("higgsfield:");
}

/** House defaults, preferred when present in the catalog (verified live
 *  2026-09-11; the official skill recommends the same pair). */
const DEFAULT_IMAGE_MODEL = "gpt_image_2_5";
const DEFAULT_VIDEO_MODEL = "seedance_2_5";

const CATALOG_TTL_MS = 10 * 60_000;
/** How long a model lookup that came back empty (the CLI failed, timed out,
 *  or the reply had nothing usable) is kept before it is tried again. Short,
 *  because the reason is usually a passing one and "no detail" costs the
 *  model its own resolutions, lengths and reference slots everywhere; not
 *  zero, so a model that really has none is not asked on every call. */
const DETAIL_RETRY_MS = 60_000;
/** Schema-cache TTL (10 min) + cap; last-good schemas survive past expiry. */
const SCHEMA_TTL_MS = 10 * 60_000;
const SCHEMA_CACHE_CAP = 64;
/** Cost-quote cache TTL (5 min) + cap. Quotes price the live catalog, so a
 *  shorter TTL than options; failures are cached too (briefly) so a bad
 *  config can't hammer the CLI on every keystroke. */
const COST_TTL_MS = 5 * 60_000;
const COST_CACHE_CAP = 64;
/** Placeholder prompt for cost preflights. Verified live (2026-09-16):
 *  prompt text never moves the price, but the flag is required — the real
 *  prompt never travels, and the first probe sends no media flags (zero
 *  uploads in the common case; refs don't move the price either —
 *  seedance_2_5 5s/720p quotes 32.5 with and without a start frame). A
 *  media-requiring `mode` falls back to a placeholder start frame (see
 *  `costProbe`). */
const COST_PROBE_PROMPT = "cost probe";
/** 1×1 transparent PNG used only as a fallback cost-probe start frame: a
 *  media-requiring `mode` (`omni_reference`, `image-to-video`, …) can't be
 *  priced without a media item, but the real submit always carries the source
 *  frame. References don't move the price, so the retry prices the same
 *  config instead of hiding the quote. */
const COST_PROBE_IMAGE_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
/** A cost-probe rejection caused by missing media (a media-requiring `mode`
 *  or a required start frame) — the one case the placeholder retry can fix. */
const COST_MEDIA_REJECT_RX = /media|reference|start[_-]?image|end[_-]?image/i;
const IMAGE_WAIT_TIMEOUT_MS = 150_000;
const IMAGE_RECHECK_TIMEOUT_MS = 60_000;
const VIDEO_WAIT_TIMEOUT_MS = 20 * 60_000;
const VIDEO_RECHECK_TIMEOUT_MS = 60_000;
const WAIT_INTERVAL_S = 5;
/** One `generate wait` slice. The full budget is waited in slices so live
 *  job status can be reported between them — a single blocking wait emits
 *  nothing for up to 20 minutes, which looks exactly like a frozen app
 *  when the vendor queue is slow. */
const WAIT_SLICE_MS = 30_000;

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- subprocess seam ---------------------------------------------------------

export type { CliRun, CliRunResult };

/** True when the path is directly spawnable shell-free. On Windows that
 *  means a real PE binary (MZ header): `.cmd`/`.bat`/`.ps1` shims and the
 *  extensionless `#!` shell scripts npm drops in `.bin` are not. On posix
 *  any file spawns (shebang/ELF handled by the OS). */
function isRealExecutable(p: string): boolean {
  try {
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return false;
  } catch {
    return false;
  }
  const lower = p.toLowerCase();
  // Windows launcher shims never spawn shell-free, on any platform.
  if (lower.endsWith(".cmd") || lower.endsWith(".bat") || lower.endsWith(".ps1")) return false;
  if (process.platform !== "win32") return true;
  if (lower.endsWith(".exe")) return true;
  try {
    const fd = fs.openSync(p, "r");
    const head = Buffer.alloc(2);
    fs.readSync(fd, head, 0, 2, 0);
    fs.closeSync(fd);
    return head[0] === 0x4d && head[1] === 0x5a;
  } catch {
    return false;
  }
}

/** The npm layout's real binary for a shim: local installs keep shims in
 *  `<prefix>/node_modules/.bin` (vendor at `<prefix>/node_modules/...`),
 *  global installs keep them directly in `<prefix>` (vendor at
 *  `<prefix>/node_modules/...`). Returns null when neither matches. */
function npmVendorBinary(fromDir: string): string | null {
  const bin = process.platform === "win32" ? "hf.exe" : "hf";
  const cands = [
    path.join(fromDir, "..", "@higgsfield", "cli", "vendor", bin),
    path.join(fromDir, "node_modules", "@higgsfield", "cli", "vendor", bin),
  ];
  for (const vendor of cands) {
    try {
      if (fs.existsSync(vendor) && fs.statSync(vendor).isFile()) return vendor;
    } catch { /* try the next layout */ }
  }
  return null;
}

/** Map a launcher shim to the real executable, or pass a real file through.
 *  Returns null when there is nothing spawnable — the caller then reports
 *  "not installed" instead of a cryptic spawn failure. */
function resolveRealBinary(p: string): string | null {
  if (isRealExecutable(p)) return p;
  return npmVendorBinary(path.dirname(p));
}

/** Resolve the `higgsfield` binary: an explicit custom path first, then the
 *  copy that came with Cascade (`bundled`: the version this code was probed
 *  against, whatever else is installed), then the `higgsfield` / `higgs` /
 *  `hf` names on PATH (npm `.cmd` shims resolve to their vendor binary). Null
 *  when nothing spawnable resolves. */
export async function resolveHiggsfieldCliBinary(
  customPath?: string | null,
  bundled: string | null = bundledTool("higgsfield", exeName("hf"))
): Promise<string | null> {
  const custom = typeof customPath === "string" ? customPath.trim() : "";
  if (custom) return resolveRealBinary(custom);
  if (bundled) return bundled;
  for (const name of ["higgsfield", "higgs", "hf"]) {
    try {
      const found = await resolveCliOnPath([name]);
      if (!found) continue;
      const real = resolveRealBinary(found);
      if (real) return real;
    } catch { /* try the next name */ }
  }
  return null;
}

// ---- loose CLI JSON ------------------------------------------------------------

/** One `model list --json` entry (exact keys vary; every accessor below
 *  probes the known spellings). */
type CliListItem = Record<string, unknown>;

/** Collect list items out of a `model list --json` reply: a bare array, an
 *  `{items|data|models|list|results}` envelope, or a `{id: {...}}` map. */
function parseCliList(stdout: string): CliListItem[] {
  const arr = parseJsonLooseArray(stdout);
  if (arr) return arr.filter((m) => m && typeof m === "object") as CliListItem[];
  const obj = parseJsonLooseObject(stdout);
  if (obj) {
    for (const key of ["items", "data", "models", "list", "results"]) {
      const v = obj[key];
      if (Array.isArray(v)) return v.filter((m) => m && typeof m === "object") as CliListItem[];
    }
    const vals = Object.values(obj);
    if (vals.length && vals.every((v) => v && typeof v === "object")) return vals as CliListItem[];
  }
  return [];
}

const strField = (o: CliListItem, ...keys: string[]): string => {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
};

/** One normalized model parameter: the accepted values plus the default.
 *  Rich metadata (raw spelling, declared type, bounds) is retained so the
 *  schema normalizer below can classify fields without re-parsing. */
interface CliParam {
  values: string[];
  default: string;
  /** Original spelling from `model get` (the emitted flag). */
  rawName?: string;
  /** Declared type string, e.g. "integer", "string", "array", "object|null". */
  rawType?: string;
  /** Whether the CLI marks the parameter required. */
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
}

/** Normalize a `model get --json` reply into a param map keyed by
 *  lowercased, separator-folded name (`end-image` ≡ `end_image`). Values
 *  come from the `parameters`/`params` array (options/enum/values), with
 *  top-level `durations`/`resolutions`/`aspect_ratios` folded in. Media
 *  roles are collected from `medias[].roles` (the MCP catalog vocabulary). */
interface CliModelDetail {
  params: Map<string, CliParam>;
  roles: string[];
  /** CEL constraints from `model get` (rules[]). */
  rules: { cel: string; message?: string }[];
}

function foldName(s: string): string {
  return s.toLowerCase().replace(/[_-]+/g, "");
}

// ---- model family labels ---------------------------------------------------------

/** A catalogue family: same-named CLI entries are distinct catalogue items
 *  (not quality tiers of one model), so the dropdown annotates each row with
 *  its family + capability instead of showing bare duplicates. */
export interface HiggsfieldCliModelFamily {
  label: string;
  kind: "image" | "video" | "upscale";
  note: string;
}

/** Classify a raw CLI job_type into its model family (case-insensitive,
 *  separator-folded). Null when unrecognized — the row keeps its bare label
 *  and the raw-id dedupe below still keeps it distinguishable. */
export function classifyFamily(rawId: string): HiggsfieldCliModelFamily | null {
  const id = foldName(rawId);
  if (id.includes("topaz") || id.includes("upscale")) {
    return { label: "Upscale", kind: "upscale", note: "enhances an existing image — does not generate from a prompt" };
  }
  if (id.includes("nano") && id.includes("banana")) {
    return { label: "Nano Banana (Google)", kind: "image", note: "text-to-image generator" };
  }
  if (id.includes("grok") && id.includes("image")) {
    return { label: "Grok Image", kind: "image", note: "text-to-image generator" };
  }
  if (id.includes("grok") && (id.includes("video") || id.includes("imagine"))) {
    return { label: "Grok Imagine", kind: "video", note: "text-to-video generator" };
  }
  return null;
}

/** Variant tokens that distinguish same-family catalogue rows, read from the
 *  list item's own fields (data-driven — new models label themselves). */
function variantTokens(m: CliListItem, label: string): string[] {
  const out: string[] = [];
  const lower = label.toLowerCase();
  for (const key of ["resolution", "resolutions", "quality", "mode", "variant", "version", "tier", "speed", "size", "tag"]) {
    const v = m[key];
    const cands = Array.isArray(v) ? v : [v];
    for (const c of cands) {
      if (typeof c !== "string" && typeof c !== "number") continue;
      const s = String(c).trim();
      if (!s || s.length > 24) continue;
      if (/^(auto|default|none)$/i.test(s)) continue;
      if (lower.includes(s.toLowerCase())) continue;
      if (out.some((o) => o.toLowerCase() === s.toLowerCase())) continue;
      out.push(s);
      if (out.length >= 2) return out;
    }
  }
  return out;
}

/** Pure catalogue shaping (exported for tests): ids are untouched
 *  (`higgsfield-cli:` + raw id — generation routing depends on them); only
 *  `displayName`/`description` gain family + variant annotations, and no two
 *  distinct ids ever share a label (raw-id fallback as a last resort). */
export function shapeHiggsfieldCliChoices(items: CliListItem[], kind: "image" | "video"): OpenArtModelChoice[] {
  const out: OpenArtModelChoice[] = [];
  const seenLabel = new Map<string, string>();
  for (const m of items) {
    const rawId = strField(m, "job_type", "jobType", "job_set_type", "id", "model", "name");
    if (!rawId || rawId === "auto") continue;
    const displayName = strField(m, "display_name", "displayName", "title", "label") || strField(m, "name") || rawId;
    const name = strField(m, "name");
    const base = name && name !== rawId && name !== displayName ? `${displayName} — ${name}` : displayName;
    const family = classifyFamily(rawId);
    const suffixParts: string[] = [];
    if (family) suffixParts.push(family.label);
    suffixParts.push(...variantTokens(m, base));
    let label = suffixParts.length ? `${base} — ${suffixParts.join(" · ")}` : base;
    const firstId = seenLabel.get(label);
    if (firstId !== undefined && firstId !== rawId) {
      // Two distinct ids still render identically — disambiguate with the raw id.
      label = `${label} (${rawId})`;
    }
    seenLabel.set(label, rawId);
    const description = strField(m, "description", "summary", "recommendedFor");
    const provider = strField(m, "provider_name", "provider", "vendor");
    let fullDescription = provider ? `${description}${description ? " " : ""}— ${provider}` : description;
    if (family) {
      if (!fullDescription) fullDescription = family.note;
      else if (!fullDescription.toLowerCase().includes(family.note.toLowerCase())) {
        fullDescription = `${fullDescription} — ${family.note}`;
      }
    }
    out.push({
      id: `${HIGGSFIELD_CLI_ID_PREFIX}${rawId}`,
      displayName: label,
      description: fullDescription,
      imageInput: kind === "image",
      videoInput: kind === "video",
      cost: null, // per-model cost needs a `generate cost` preflight; unknown here
    });
  }
  return out;
}

function parseCliModelDetail(stdout: string): CliModelDetail | null {
  const obj = parseJsonLooseObject(stdout);
  if (!obj) return null;
  const params = new Map<string, CliParam>();
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  const take = (name: string, values: unknown, def: unknown, rec?: Record<string, unknown>) => {
    const key = foldName(name);
    if (!key || params.has(key)) return;
    const list = Array.isArray(values)
      ? values.map((v) => String(v).trim()).filter(Boolean)
      : [];
    const entry: CliParam = {
      values: Array.from(new Set(list)),
      default: typeof def === "string" ? def.trim() : String(def ?? ""),
    };
    if (rec) {
      if (typeof rec.name === "string" || typeof rec.flag === "string" || typeof rec.key === "string" || typeof rec.param === "string") {
        entry.rawName = strField(rec, "name", "flag", "key", "param") || undefined;
      }
      const t = strField(rec, "type", "valueType", "kind");
      if (t) entry.rawType = t;
      if (rec.required === true) entry.required = true;
      const lo = num(rec.min ?? rec.minimum ?? rec.minValue);
      const hi = num(rec.max ?? rec.maximum ?? rec.maxValue);
      const st = num(rec.step);
      if (lo !== undefined) entry.min = lo;
      if (hi !== undefined) entry.max = hi;
      if (st !== undefined) entry.step = st;
    }
    if (!entry.rawName) entry.rawName = name.trim() || undefined;
    params.set(key, entry);
  };
  const rawParams = obj.parameters ?? obj.params;
  if (Array.isArray(rawParams)) {
    for (const p of rawParams) {
      if (!p || typeof p !== "object") continue;
      const rec = p as Record<string, unknown>;
      const name = strField(rec, "name", "flag", "key", "param");
      if (!name) continue;
      take(name, rec.options ?? rec.enum ?? rec.values ?? rec.allowed, rec.default ?? rec.defaultValue, rec);
    }
  }
  // Top-level option ladders some replies carry outside `parameters`.
  if (obj.durations !== undefined) take("duration", obj.durations, undefined);
  if (obj.resolutions !== undefined) take("resolution", obj.resolutions, undefined);
  if (obj.resolution !== undefined && !params.has("resolution")) take("resolution", obj.resolution, undefined);
  if (obj.aspect_ratios !== undefined) take("aspect_ratio", obj.aspect_ratios, undefined);
  if (obj.aspect_ratios !== undefined) take("aspectratio", obj.aspect_ratios, undefined);
  const roles: string[] = [];
  if (Array.isArray(obj.medias)) {
    for (const m of obj.medias) {
      if (!m || typeof m !== "object") continue;
      const rs = (m as { roles?: unknown }).roles;
      if (Array.isArray(rs)) {
        for (const r of rs) {
          const s = String(r ?? "").trim();
          if (s && !roles.includes(s)) roles.push(s);
        }
      }
    }
  }
  const rules: { cel: string; message?: string }[] = [];
  if (Array.isArray(obj.rules)) {
    for (const r of obj.rules) {
      const cel = r && typeof r === "object" ? (r as { cel?: unknown }).cel : undefined;
      if (typeof cel === "string" && cel.trim()) rules.push({ cel, message: typeof (r as { message?: unknown }).message === "string" ? (r as { message: string }).message : undefined });
    }
  }
  return { params, roles, rules };
}

// ---- workflows -------------------------------------------------------------------

/** One parsed `workflow get --json` reply: the shared param detail plus
 *  the workflow-only `cost_params` names and the declared output type. */
interface CliWorkflowDetail {
  detail: CliModelDetail;
  /** Param names the `generate cost workflow` form accepts (raw spelling). */
  costParamNames: string[];
  type: "image" | "video";
  displayName: string;
  raw: string;
}

/** Pure list shaping (exported for tests): `workflow list --json` items
 *  become namespaced choices; an item with no job_type is skipped. */
export function shapeHiggsfieldWorkflowChoices(items: CliListItem[]): WorkflowChoice[] {
  const out: WorkflowChoice[] = [];
  for (const m of items) {
    const jobType = strField(m, "job_type", "jobType", "id", "name");
    if (!jobType) continue;
    out.push({
      id: `${HIGGSFIELD_CLI_WORKFLOW_ID_PREFIX}${jobType}`,
      jobType,
      displayName: strField(m, "display_name", "displayName", "title", "label") || jobType,
      type: strField(m, "type").toLowerCase() === "video" ? "video" : "image",
    });
  }
  return out;
}

/** Parse a `workflow get --json` reply. The `params`/`rules` vocabulary
 *  matches `model get`, so the shared detail parser does the work; the
 *  workflow-only `cost_params` names and `type` ride alongside. Exported
 *  for tests. */
export function parseWorkflowDetail(stdout: string): CliWorkflowDetail | null {
  const obj = parseJsonLooseObject(stdout);
  const detail = parseCliModelDetail(stdout);
  if (!obj || !detail) return null;
  const costParamNames: string[] = [];
  if (Array.isArray(obj.cost_params)) {
    for (const c of obj.cost_params) {
      if (!c || typeof c !== "object") continue;
      const n = strField(c as CliListItem, "name", "flag", "key", "param");
      if (n && !costParamNames.includes(n)) costParamNames.push(n);
    }
  }
  return {
    detail,
    costParamNames,
    type: strField(obj as CliListItem, "type").toLowerCase() === "video" ? "video" : "image",
    displayName: strField(obj as CliListItem, "display_name", "displayName") || strField(obj as CliListItem, "job_type") || "",
    raw: stdout,
  };
}

/** How a declared workflow param carries media, or null when it doesn't:
 *  object-typed params are single media slots (`video`, `input_video`,
 *  `product_image`, …); array-typed params are repeatable media lists
 *  when the caller explicitly keys media to them. */
function workflowMediaKind(param: CliParam): "single" | "array" | null {
  const t = (param.rawType ?? "").toLowerCase();
  if (/object/.test(t)) return "single";
  if (/array|list/.test(t)) return "array";
  return null;
}

/** Auto-routing tables for the `refs` shorthand (folded param names, in
 *  preference order). Only the well-known reference spellings auto-route;
 *  exotic media roles (`product_image`, `ref_image`, …) need the explicit
 *  `media` map so a ref can never land in the wrong slot by guessing. */
const WORKFLOW_IMAGE_ARRAYS = ["imagereferences", "inputimages"];
const WORKFLOW_IMAGE_SINGLES = ["inputimage", "image", "startimage"];
const WORKFLOW_VIDEO_ARRAYS = ["videoreferences"];
const WORKFLOW_VIDEO_SINGLES = ["video", "inputvideo"];
const WORKFLOW_AUDIO_ARRAYS = ["audioreferences"];

/** One media flag's worth of refs, keyed by folded param name. */
interface WorkflowMediaEmission {
  flag: string;
  kind: "single" | "array";
  refs: { name: string; dataUrl: string }[];
}

/** Build the media emission plan for a workflow request: the explicit
 *  `media` map (every key validated against the declared schema) plus
 *  the `refs` shorthand routed by media kind. Throws BEFORE any submit
 *  on an undeclared key, a non-media key, or an unroutable ref — media
 *  is never silently dropped. Exported for tests. */
export function planWorkflowMedia(
  workflowName: string,
  detail: CliModelDetail,
  req: Pick<WorkflowGenRequest, "media" | "refs">
): WorkflowMediaEmission[] {
  const byFolded = new Map<string, WorkflowMediaEmission>();
  const add = (folded: string, refs: { name: string; dataUrl: string }[]): void => {
    const param = detail.params.get(folded);
    if (!param) throw new Error(`Workflow "${workflowName}" has no parameter "${folded}". Nothing was submitted.`);
    const kind = workflowMediaKind(param);
    if (!kind) throw new Error(`"${param.rawName ?? folded}" on workflow "${workflowName}" isn't a media parameter — pass it via params instead. Nothing was submitted.`);
    const existing = byFolded.get(folded);
    const merged = [...(existing?.refs ?? []), ...refs];
    if (kind === "single" && merged.length > 1) {
      throw new Error(`"${param.rawName ?? folded}" on workflow "${workflowName}" takes one file, but ${merged.length} were routed to it. Nothing was submitted.`);
    }
    byFolded.set(folded, { flag: (param.rawName ?? folded).replace(/^--/, ""), kind, refs: merged });
  };
  for (const [key, val] of Object.entries(req.media ?? {})) {
    add(foldName(key), Array.isArray(val) ? val : [val]);
  }
  const route = (ref: { name: string; dataUrl: string }, arrays: string[], singles: string[], label: string): void => {
    for (const folded of arrays) {
      if (detail.params.has(folded)) { add(folded, [ref]); return; }
    }
    for (const folded of singles) {
      if (detail.params.has(folded)) { add(folded, [ref]); return; }
    }
    throw new Error(`Workflow "${workflowName}" has no ${label} input for reference "${ref.name}" — key it explicitly via the media map or remove it. Nothing was submitted.`);
  };
  for (const ref of req.refs ?? []) {
    if (/^data:image\//i.test(ref.dataUrl)) route(ref, WORKFLOW_IMAGE_ARRAYS, WORKFLOW_IMAGE_SINGLES, "image");
    else if (/^data:video\//i.test(ref.dataUrl)) route(ref, WORKFLOW_VIDEO_ARRAYS, WORKFLOW_VIDEO_SINGLES, "video");
    else if (/^data:audio\//i.test(ref.dataUrl)) route(ref, WORKFLOW_AUDIO_ARRAYS, [], "audio");
    else throw new Error(`Reference "${ref.name}" isn't an image, video, or audio data URL. Nothing was submitted.`);
  }
  return [...byFolded.values()];
}

/** Stable cache key for a workflow cost request (sorted params).
 *  Exported for tests. */
export function workflowCostCacheKey(name: string, params?: Record<string, string | number | boolean | string[]>): string {
  const parts = params ? Object.keys(params).sort().map((k) => `${k}=${JSON.stringify(params[k])}`) : [];
  return [`workflow|${name.trim()}`, ...parts].join("|");
}

// ---- schema normalization ---------------------------------------------------------

/**
 * Normalize a parsed `model get` detail into the ordered, typed schema the
 * options form renders and the generic arg builder emits. Delegates the
 * grouping/classification grammar to `model-schema.ts` (shared by every
 * provider); total — never throws on unrecognized shapes.
 * Exported for tests.
 */
export function normalizeCliModelDetail(
  detail: CliModelDetail,
  raw: unknown,
  jobType: string,
  cliVersion: string | null
): CliModelSchema {
  const params: RawModelParam[] = [];
  for (const [, p] of detail.params) {
    params.push({
      name: p.rawName ?? "",
      type: p.rawType,
      options: p.values,
      default: p.default || undefined,
      min: p.min,
      max: p.max,
      step: p.step,
      required: p.required,
    });
  }
  return buildModelSchema({
    jobType,
    cliVersion,
    params,
    roles: HiggsfieldCliProvider.roles(detail),
    aspectRatios: HiggsfieldCliProvider.aspectRatios(detail),
    durations: HiggsfieldCliProvider.numericOptions(
      HiggsfieldCliProvider.param(detail, "duration", "length", "seconds")
    ),
    raw,
  });
}

/** Look a user value up by flag, canonical name, then aliases. */
function pickParamValue(
  field: CliOptionField,
  values: Record<string, string | number | boolean | string[]>
): string | number | boolean | string[] | undefined {
  const keys = [field.flag, field.name, ...field.aliases];
  for (const k of keys) {
    if (k in values) return values[k];
  }
  const lower = new Map(Object.keys(values).map((k) => [k.toLowerCase(), k]));
  for (const k of keys) {
    const hit = lower.get(k.toLowerCase());
    if (hit !== undefined) return values[hit];
  }
  return undefined;
}

/**
 * Emit one schema field's value into argv. Returns false when the value is
 * absent or not allowed by the schema (never emits an unlisted enum value or
 * non-finite number). Exported for tests.
 */
export function emitSchemaField(
  field: CliOptionField,
  value: string | number | boolean | string[],
  args: string[]
): boolean {
  switch (field.kind) {
    case "enum":
    case "string": {
      const s = String(value).trim();
      if (!s) return false;
      if (field.kind === "enum" && field.values?.length) {
        const match = field.values.find((v) => v.toLowerCase() === s.toLowerCase());
        if (!match) return false;
        args.push(`--${field.flag}`, match);
        return true;
      }
      args.push(`--${field.flag}`, s);
      return true;
    }
    case "integer":
    case "number": {
      const n = typeof value === "number" ? value : Number(String(value).trim());
      if (!Number.isFinite(n)) return false;
      let out = field.kind === "integer" ? Math.round(n) : n;
      if (field.min !== undefined) out = Math.max(field.min, out);
      if (field.max !== undefined) out = Math.min(field.max, out);
      args.push(`--${field.flag}`, String(out));
      return true;
    }
    case "boolean": {
      const truthy = value === true || value === "true" || value === 1 || value === "1";
      args.push(`--${field.flag}`, truthy ? "true" : "false");
      return true;
    }
    case "array": {
      const items = (Array.isArray(value) ? value : [value])
        .map((v) => String(v).trim())
        .filter(Boolean)
        .slice(0, field.maxItems ?? Infinity);
      if (!items.length) return false;
      for (const item of items) args.push(`--${field.flag}`, item);
      return true;
    }
    case "json": {
      const s = typeof value === "string" ? value.trim() : JSON.stringify(value);
      if (!s) return false;
      try {
        JSON.parse(s);
      } catch {
        return false;
      }
      args.push(`--${field.flag}`, s);
      return true;
    }
    default:
      return false;
  }
}

/**
 * Generic extra-params emission shared by the image and video submit paths.
 * Iterates the model's schema and emits `--flag <value>` for each present
 * `params` entry, skipping media roles (the reference router owns them) and
 * flags the caller already emitted (resolution/quality/duration/aspect/mode).
 * Unknown keys for the active model are ignored — switching models never
 * carries stale selections into the next submission.
 */
function emitExtraParams(
  schema: CliModelSchema | null,
  values: Record<string, string | number | boolean | string[]> | undefined,
  args: string[]
): void {
  if (!schema || !values) return;
  for (const field of schema.fields) {
    if (field.mediaRole) continue;
    if (OWNED_FLAGS.has(foldName(field.flag)) || OWNED_FLAGS.has(field.name)) continue;
    const v = pickParamValue(field, values);
    if (v === undefined || v === null || v === "") continue;
    emitSchemaField(field, v, args);
  }
}

/**
 * Emit a workflow's scalar params into argv and return what was actually
 * sent (derived from the emitted argv pairs, so enum case-matching and
 * numeric clamping are recorded truthfully). Media params are skipped
 * (the media plan owns them); `prompt` is skipped here (the caller emits
 * it explicitly — the schema builder drops it). Unlike the model paths'
 * silent skip, a provided non-empty value the schema rejects (an
 * unlisted enum, a non-finite number) THROWS before submit: silently
 * dropping `mode: "standard"` because of a typo would bill a granular
 * run the caller never asked for. Unknown keys are still ignored, so
 * switching workflows never carries stale selections along.
 */
function emitWorkflowScalars(
  schema: CliModelSchema,
  detail: CliModelDetail,
  values: Record<string, string | number | boolean | string[]> | undefined,
  args: string[]
): Record<string, string | number | boolean | string[]> {
  const sent: Record<string, string | number | boolean | string[]> = {};
  if (!values) return sent;
  for (const field of schema.fields) {
    if (field.mediaRole) continue;
    const param = detail.params.get(field.name);
    if (param && workflowMediaKind(param)) continue;
    const v = pickParamValue(field, values);
    if (v === undefined || v === null || v === "") continue;
    const tmp: string[] = [];
    if (!emitSchemaField(field, v, tmp)) {
      const allowed = field.kind === "enum" && field.values?.length ? ` (accepted: ${field.values.join(", ")})` : "";
      throw new Error(`"${field.flag}" value ${JSON.stringify(v)} isn't valid for this workflow${allowed}. Nothing was submitted.`);
    }
    args.push(...tmp);
    const vals = tmp.filter((_, i) => i % 2 === 1);
    sent[field.flag] = vals.length > 1 ? vals : vals[0];
  }
  return sent;
}

/**
 * Make every argument plain text to the Higgsfield CLI. The CLI reads an
 * argument that starts with `@` as a JSON file to load the value from
 * (`--prompt @notes.json`), on any flag (probed on 1.1.25 with `generate
 * cost`: "Failed to read <the rest>." when there is no such file, "Invalid
 * JSON in <file>." when there is). Cascade never means that. A prompt that
 * opened with a tag failed that way, and one that opened with a real path
 * would have sent that file's contents to the vendor. A space in front makes
 * the value plain text again (probed), and nothing Cascade sends on purpose
 * starts with `@`, so every run of the binary passes through here.
 */
export function literalCliArgs(args: string[]): string[] {
  return args.map((a) => (a.startsWith("@") ? ` ${a}` : a));
}

/**
 * Edit-video's Auto length: the source clip's own length, as near as the
 * model's declared lengths allow. A closed list gives its nearest value (the
 * shorter of two equally near); an open integer gives the whole second
 * nearest the clip, inside any bounds the model publishes. Most models
 * publish none: their limits are learnt when the vendor refuses a length
 * (`autoLengthFallback`).
 */
function autoEditDuration(durParam: CliParam, sourceSec: number): number {
  const want = Math.max(1, Math.round(sourceSec));
  const listed = [...new Set(HiggsfieldCliProvider.numericOptions(durParam))].sort((a, b) => a - b);
  if (listed.length) return listed.reduce((best, n) => (Math.abs(n - want) < Math.abs(best - want) ? n : best));
  let n = want;
  if (typeof durParam.min === "number" && durParam.min > 0) n = Math.max(Math.ceil(durParam.min), n);
  if (typeof durParam.max === "number" && durParam.max > 0) n = Math.min(Math.floor(durParam.max), n);
  return n;
}

/**
 * What to try next when the vendor refuses an Auto length before it takes the
 * job: the limit it names ("duration: Input should be less than or equal to
 * 15", probed on 1.1.25), or `null` for no length at all (the model's own
 * default, which is what Auto sent before it matched the source), or
 * `undefined` when the refusal is not about the length. Only ever for Auto:
 * a length the user picked is never changed for them.
 */
function autoLengthFallback(error: unknown, askedSec: number): number | null | undefined {
  const msg = error instanceof Error ? error.message : String(error);
  if (!/\bduration(?::| must| should| is| cannot| can't)/i.test(msg)) return undefined;
  const bound = Number(/\bduration\b[^\n]*?(?:less|greater) than or equal to (\d+)/i.exec(msg)?.[1]);
  return Number.isFinite(bound) && bound > 0 && bound !== askedSec ? bound : null;
}

/** A copy of an argv with its `--duration` set to `sec`, or taken out for `null`. */
function withDurationArg(args: string[], sec: number | null): string[] {
  const out = [...args];
  const i = out.indexOf("--duration");
  if (i === -1) {
    if (sec !== null) out.push("--duration", String(sec));
  } else if (sec === null) {
    out.splice(i, 2);
  } else {
    out[i + 1] = String(sec);
  }
  return out;
}

/** The job id out of a `generate create --json` reply (no --wait): the CLI
 *  prints job IDs — a bare id, an array, or an object carrying one. */
function extractCliJobId(stdout: string): string | null {
  const text = stdout.trim();
  if (!text) return null;
  // `jobReplyJson`: an object's inner list is never read as the reply.
  const { arr, obj } = jobReplyJson(text);
  if (arr && arr.length) {
    const first = arr[0];
    if (typeof first === "string" && first.trim()) return first.trim();
    if (first && typeof first === "object") {
      const id = strField(first as CliListItem, "job_id", "jobId", "id", "job");
      if (id) return id;
    }
  }
  if (obj) {
    const id = strField(obj as CliListItem, "job_id", "jobId", "id", "job");
    if (id) return id;
    for (const key of ["jobs", "ids", "job_ids", "data", "results"]) {
      const v = (obj as Record<string, unknown>)[key];
      if (Array.isArray(v) && v.length) {
        const f = v[0];
        if (typeof f === "string" && f.trim()) return f.trim();
        if (f && typeof f === "object") {
          const nested = strField(f as CliListItem, "job_id", "jobId", "id", "job");
          if (nested) return nested;
        }
      }
    }
  }
  // Last resort: a bare UUID on stdout.
  return text.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/)?.[0] ?? null;
}

/** Terminal-state words for a CLI job object. Anything unrecognized keeps
 *  polling (the wait timeout, not a guess, ends the loop). */
/** `nsfw` is the vendor's word for a job its content filter stopped (seen
 *  live 2026-12-11 on a harmless prompt; the credits came back by
 *  themselves). It is terminal: read as "still rendering" it kept a job
 *  being checked for a week. */
const JOB_FAILED_RX = /fail|cancel|error|nsfw|moderat|blocked|reject/i;
const JOB_BLOCKED_RX = /nsfw|moderat|blocked/i;
const JOB_DONE_RX = /complet|success|done|finish|ready/i;

/** Read `{status, failed, reason}` out of a `generate wait/get --json` reply.
 *  The reason fields are best-effort — the CLI's terminal "failed" status
 *  usually carries the vendor's error text alongside it. */
function cliJobStatus(stdout: string): { status: string; failed: boolean; reason: string } {
  const statusOf = (o: Record<string, unknown>): string => {
    const s = strField(o as CliListItem, "status", "state");
    if (s) return s;
    for (const key of ["job", "data", "result"]) {
      const v = o[key];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const nested = strField(v as CliListItem, "status", "state");
        if (nested) return nested;
      }
    }
    return "";
  };
  const reasonOf = (o: Record<string, unknown>): string => {
    const direct = strField(
      o as CliListItem,
      "error", "error_message", "errorMessage", "error_code", "message",
      "fail_reason", "failure_reason", "failureReason", "failure", "failed_reason",
      "reason", "detail", "status_message", "statusMessage",
    );
    if (direct) return direct;
    for (const key of ["job", "data", "result", "error", "failure"]) {
      const v = o[key];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const nested = strField(
          v as CliListItem,
          "error", "error_message", "error_code", "message", "fail_reason", "failure_reason", "failure", "reason", "detail",
        );
        if (nested) return nested;
      } else if (typeof v === "string" && v.trim()) {
        return v.trim();
      }
    }
    return "";
  };
  const read = (o: Record<string, unknown>): { status: string; failed: boolean; reason: string } | null => {
    const status = statusOf(o);
    if (!status && !reasonOf(o)) return null;
    return { status, failed: JOB_FAILED_RX.test(status), reason: reasonOf(o) };
  };
  const { arr, obj } = jobReplyJson(stdout);
  const first = arr && arr.length && arr[0] && typeof arr[0] === "object" ? (arr[0] as Record<string, unknown>) : null;
  const fromArr = first ? read(first) : null;
  if (fromArr) return fromArr;
  const fromObj = obj ? read(obj) : null;
  if (fromObj) return fromObj;
  return { status: "", failed: false, reason: "" };
}

/**
 * A job reply as the JSON it is: a list of jobs, or one job. A reply that is
 * JSON from end to end is taken as what it is. Only a reply with other text
 * around its JSON is searched, and then for whichever opens first.
 *
 * Searching for a list first (as every reader here once did) read one job's
 * inner list as the whole reply: `params.medias`, the references the job was
 * sent with. The job's status was then missed and a video reference's address
 * was taken for its result.
 */
function jobReplyJson(stdout: string): { arr: unknown[] | null; obj: Record<string, unknown> | null } {
  const text = stdout.trim();
  try {
    const whole: unknown = JSON.parse(text);
    if (Array.isArray(whole)) return { arr: whole, obj: null };
    if (whole && typeof whole === "object") return { arr: null, obj: whole as Record<string, unknown> };
    return { arr: null, obj: null };
  } catch { /* text around the JSON: search for it */ }
  const brace = text.indexOf("{");
  const bracket = text.indexOf("[");
  if (brace >= 0 && (bracket < 0 || brace < bracket)) {
    const obj = parseJsonLooseObject(text);
    if (obj) return { arr: null, obj };
  }
  const arr = parseJsonLooseArray(text);
  return arr ? { arr, obj: null } : { arr: null, obj: parseJsonLooseObject(text) };
}

/** The one job a `generate get` reply describes (an object, or a list of
 *  one), or null when the reply is no job. */
function jobRecord(stdout: string): CliListItem | null {
  const { arr, obj } = jobReplyJson(stdout);
  const first = arr && arr.length && arr[0] && typeof arr[0] === "object" ? (arr[0] as CliListItem) : null;
  return first ?? (obj as CliListItem | null);
}

/** Whether a CLI reply is JSON (asked for with `--json`) rather than text. */
function isJsonReply(stdout: string): boolean {
  const { arr, obj } = jobReplyJson(stdout);
  return arr !== null || obj !== null;
}

/** How far back the vendor's job list is read when looking for a job made
 *  from a draft (`findUpgradeJob`). */
const UPGRADE_LIST_SIZE = 100;

/** An upgrade that cannot be sent from this computer as it is set up (the
 *  CLI is too old). Nothing was sent and the draft is unchanged. */
export class DraftUpgradeBlockedError extends Error {
  // No `name` of its own: Electron puts an error's name in front of its
  // words on the way to the page ("DraftUpgradeBlockedError: Upgrading…").
  constructor(message: string) {
    super(message);
  }
}

/**
 * The draft rule, applied to the arguments of a video job just before it is
 * sent or priced: Seedance 2.5 at 480p goes as a draft (`--draft true`), and
 * nothing else does. A `draft` or `draft_job_id` that reached the arguments
 * another way (an old saved option) is taken out first, so the resolution
 * alone decides. Returns whether the job is a draft.
 *
 * Why there is no plain 480p: the vendor can finalize a draft at full
 * resolution later, and cannot do that for a 480p clip made without the flag.
 */
export function applyDraftRule(modelId: string, args: string[]): boolean {
  for (let i = args.length - 2; i >= 1; i--) {
    const param = args[i].replace(/^--/, "").replace(/-/g, "_").toLowerCase();
    if (args[i].startsWith("--") && (param === "draft" || param === "draft_job_id")) args.splice(i, 2);
  }
  const at = args.indexOf("--resolution");
  const draft = at >= 0 && submitsAsDraft(`${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`, args[at + 1]);
  if (draft) args.push("--draft", "true");
  return draft;
}

/** Human-readable terminal job failure, including the vendor's reason when the
 *  CLI surfaces one. */
function jobFailureMessage(jobId: string, status: string, reason: string): string {
  if (JOB_BLOCKED_RX.test(status)) {
    const told = reason ? ` ${reason.slice(0, 800)}` : "";
    return `Higgsfield's content filter stopped this generation (job ${jobId.slice(0, 8)}…, status "${status.toLowerCase()}"). Higgsfield gives the credits back for a job it stops this way. The filter is not always right: sending it again can go through.${told}`;
  }
  const head = `Higgsfield generation ${(status || "failed").toLowerCase()} (job ${jobId.slice(0, 8)}…).`;
  if (reason) return `${head} ${reason.slice(0, 800)}`;
  // A cancelled job needs no explaining. A failed one with no reason is what
  // Higgsfield's record of it holds: the request, and the word "failed". The
  // same request sent again has completed (job 8c8bc1ca, then 6a4a3663,
  // 2026-12-16), so that is what the message suggests.
  return /cancel/i.test(status) ? head : `${head} ${NO_REASON_GIVEN}`;
}

/** What a failed job's message says when Higgsfield's record gives no reason. */
export const NO_REASON_GIVEN = "Higgsfield gave no reason. Sending it again can go through.";

/** Most jobs one `generate list` call asks for (its `--size`; the CLI's own
 *  default is 20 and it offers no further pages). */
const LIST_JOBS_MAX = 200;

/** Where a listed job is, from its status word: the vendor's terminal words
 *  (the ones the wait reads), or one that says it is queued or being made.
 *  Null for a word Cascade does not know: that job is left out of the list
 *  rather than guessed at. */
function listedJobStatus(status: string): ProviderJobListing["status"] | null {
  if (!status) return null;
  if (JOB_FAILED_RX.test(status)) return "failed";
  if (JOB_DONE_RX.test(status) || /^succe/i.test(status)) return "finished";
  if (/queue|pending|progress|running|process|render|start|wait/i.test(status)) return "rendering";
  return null;
}

/**
 * The jobs out of a `generate list --image|--video --json` reply, in the
 * vendor's order (newest first). Live shape (v1.2.3, probed 2026-12-10, the
 * same object `generate get` prints): a bare array of
 * `{id, status, created_at, job_type, display_name, result_url,
 * min_result_url (pictures: a small webp), thumbnail_url (videos),
 * params: {prompt, resolution, aspect_ratio, duration, medias: [inputs], …}}`.
 * Only `completed` was seen live; the other status words are read as the wait
 * reads them (`listedJobStatus`).
 *
 * Tolerant per job, never per reply: a job with no id, no job type, no
 * readable time or an unknown status is left out, and so is a finished job
 * with no `result_url` (nothing a fetch could take: a layered workflow
 * result, a result that was removed). The result is read from `result_url`
 * alone, never searched for in the job, whose `params.medias` are its
 * uploaded inputs. Null when the reply is no list at all, which is not the
 * same as an empty list. Exported for tests.
 */
export function parseHiggsfieldJobList(stdout: string, media: "image" | "video"): ProviderJobListing[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    parsed = parseJsonLooseArray(stdout);
  }
  let items: unknown[] | null = Array.isArray(parsed) ? parsed : null;
  if (!items && parsed && typeof parsed === "object") {
    for (const key of ["items", "data", "jobs", "list", "results"]) {
      const v = (parsed as Record<string, unknown>)[key];
      if (Array.isArray(v)) {
        items = v;
        break;
      }
    }
  }
  if (!items) return null;
  const httpUrl = (v: unknown): string | undefined =>
    typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : undefined;
  const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const positive = (v: unknown): number | undefined => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const out: ProviderJobListing[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const job = raw as CliListItem;
    const jobId = strField(job, "id", "job_id", "jobId");
    const jobType = strField(job, "job_type", "jobType", "job_set_type");
    const status = listedJobStatus(strField(job, "status", "state"));
    const created = Date.parse(strField(job, "created_at", "createdAt"));
    if (!jobId || !jobType || !status || !Number.isFinite(created) || seen.has(jobId)) continue;
    const url = status === "finished" ? httpUrl(job.result_url) : undefined;
    if (status === "finished" && !url) continue;
    const params = job.params && typeof job.params === "object" && !Array.isArray(job.params) ? (job.params as CliListItem) : {};
    const thumbUrl = status === "finished" ? httpUrl(job.thumbnail_url) ?? httpUrl(job.min_result_url) : undefined;
    const modelName = strField(job, "display_name", "displayName");
    const resolution = text(params.resolution);
    const aspectRatio = text(params.aspect_ratio);
    const durationSec = media === "video" ? positive(params.duration) : undefined;
    const quality = text(params.quality);
    seen.add(jobId);
    out.push({
      jobId,
      media,
      status,
      createdAt: new Date(created).toISOString(),
      prompt: typeof params.prompt === "string" ? params.prompt : "",
      model: `${HIGGSFIELD_CLI_ID_PREFIX}${jobType}`,
      ...(modelName ? { modelName } : {}),
      ...(url ? { url } : {}),
      ...(thumbUrl ? { thumbUrl } : {}),
      ...(resolution ? { resolution } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(quality ? { quality } : {}),
    });
  }
  return out;
}

/** Collect http(s) media URLs out of a job reply, preferred-field first,
 *  then any URL with a matching extension anywhere in the payload.
 *
 *  `strict` is for a reply asked for as JSON (`generate get --json`). That
 *  reply is the whole job, inputs included: `params.medias[].data.url` holds
 *  every uploaded reference, a video reference as an .mp4. So when the reply
 *  parses as JSON, only the job's own result fields are read and nothing is
 *  searched for: a job with no result yet must read as "no result", never as
 *  its own input. */
function cliResultUrls(stdout: string, video: boolean, strict = false): string[] {
  const extRx = video ? /\.(mp4|webm|mov|m4v)(\?|$)/i : /\.(png|jpe?g|webp|gif)(\?|$)/i;
  const urlRx = /https?:\/\/[^\s"'\\]+/g;
  const out: string[] = [];
  const push = (u: string) => {
    const clean = u.replace(/[),.\]}>]+$/, "");
    if (clean && !out.includes(clean)) out.push(clean);
  };
  const fromValue = (v: unknown): void => {
    if (typeof v === "string") {
      for (const m of v.match(urlRx) ?? []) if (extRx.test(m)) push(m);
    } else if (Array.isArray(v)) {
      for (const e of v) fromValue(e);
    } else if (v && typeof v === "object") {
      for (const e of Object.values(v as Record<string, unknown>)) fromValue(e);
    }
  };
  const preferred = (o: Record<string, unknown>): void => {
    for (const key of ["result_url", "result_urls", "min_result_url", "url", "urls",
      "result", "results", "output", "outputs", "video_url", "image_url",
      "download_url", "file_url", "file", "files", "assets", "media"]) {
      if (o[key] !== undefined) fromValue(o[key]);
    }
  };
  const { arr, obj } = jobReplyJson(stdout);
  if (arr) {
    for (const e of arr) {
      if (e && typeof e === "object") preferred(e as Record<string, unknown>);
    }
    if (out.length || strict) return out;
    for (const e of arr) fromValue(e);
    if (out.length) return out;
  }
  if (obj) {
    preferred(obj);
    if (out.length || strict) return out;
    fromValue(obj);
    if (out.length) return out;
  }
  // Plain-text fallback (non-JSON progress lines can still carry the URL).
  for (const m of stdout.match(urlRx) ?? []) if (extRx.test(m)) push(m);
  return out;
}

/** One structured workflow result asset (see workflowResultAssets). */
export interface WorkflowResultAsset {
  url: string;
  label?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

/**
 * Structured (layered) assets out of a job reply's `result_json` —
 * the shape multi-asset workflows report (verified live for
 * image_decompose, 2026-11-12): `{background_url, layers: [{url,
 * label, x, y, w, h}]}` with `result_url: null`. The background plate
 * comes first (bottom of the stack), then layers in vendor order —
 * each a bounding-box crop placed at (x, y) on the source canvas.
 * Returns [] when the reply carries no structured result (plain
 * single-asset jobs keep riding `cliResultUrls`). Exported for tests.
 */
export function workflowResultAssets(stdout: string): WorkflowResultAsset[] {
  const mediaUrlRx = /^https?:\/\/[^\s"'\\]+\.(png|jpe?g|webp|gif|mp4|webm|mov|m4v)(\?|$)/i;
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const fromJob = (o: Record<string, unknown>): WorkflowResultAsset[] => {
    let rj: unknown = o.result_json;
    if (typeof rj === "string") {
      try { rj = JSON.parse(rj) as unknown; } catch { return []; }
    }
    if (!rj || typeof rj !== "object" || Array.isArray(rj)) return [];
    const rec = rj as Record<string, unknown>;
    const out: WorkflowResultAsset[] = [];
    const bg = rec.background_url;
    if (typeof bg === "string" && mediaUrlRx.test(bg)) out.push({ url: bg, label: "background" });
    if (Array.isArray(rec.layers)) {
      for (const l of rec.layers) {
        if (!l || typeof l !== "object") continue;
        const lr = l as Record<string, unknown>;
        const url = lr.url;
        if (typeof url !== "string" || !mediaUrlRx.test(url)) continue;
        out.push({
          url,
          ...(typeof lr.label === "string" && lr.label.trim() ? { label: lr.label.trim() } : {}),
          ...(num(lr.x) !== undefined ? { x: num(lr.x) } : {}),
          ...(num(lr.y) !== undefined ? { y: num(lr.y) } : {}),
          ...(num(lr.w) !== undefined ? { w: num(lr.w) } : {}),
          ...(num(lr.h) !== undefined ? { h: num(lr.h) } : {}),
        });
      }
    }
    return out;
  };
  const arr = parseJsonLooseArray(stdout);
  if (arr && arr.length && arr[0] && typeof arr[0] === "object") {
    const got = fromJob(arr[0] as Record<string, unknown>);
    if (got.length) return got;
  }
  const obj = parseJsonLooseObject(stdout);
  if (obj) {
    const got = fromJob(obj as Record<string, unknown>);
    if (got.length) return got;
    for (const key of ["job", "data", "result"]) {
      const v = (obj as Record<string, unknown>)[key];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const nested = fromJob(v as Record<string, unknown>);
        if (nested.length) return nested;
      }
    }
  }
  return [];
}

/** The credit quote out of a `generate cost --json` reply. Live shape
 *  (v1.1.25) is a flat `{credits: N}` (fractional allowed — 32.5 for
 *  seedance_2_5 5s/720p); envelope/nested spellings and numeric strings are
 *  accepted defensively. Null when unreadable. Exported for tests. */
export function parseCostCredits(stdout: string): number | null {
  const num = (v: unknown): number | null => {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v.trim());
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return null;
  };
  const search = (o: Record<string, unknown>): number | null => {
    for (const key of ["credits", "total_credits", "totalCredits", "cost", "price", "amount"]) {
      const n = num(o[key]);
      if (n !== null) return n;
    }
    for (const key of ["data", "account", "job", "result", "estimate"]) {
      const v = o[key];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const n = search(v as Record<string, unknown>);
        if (n !== null) return n;
      }
    }
    return null;
  };
  const obj = parseJsonLooseObject(stdout);
  if (obj) return search(obj as Record<string, unknown>);
  const arr = parseJsonLooseArray(stdout);
  if (arr) {
    for (const e of arr) {
      if (e && typeof e === "object") {
        const n = search(e as Record<string, unknown>);
        if (n !== null) return n;
      }
    }
  }
  return null;
}

/** Stable cache key for a cost request: sorted params so key order never
 *  splits the cache. Exported for tests. */
export function costCacheKey(req: GenerationCostRequest): string {
  const params = req.params
    ? Object.keys(req.params).sort().map((k) => `${k}=${JSON.stringify(req.params?.[k])}`)
    : [];
  // An Auto-length edit is priced from its source clip's length: part of the
  // key only then, so every other request keeps the key it always had.
  const auto = !(Number(req.durationSec) > 0) && Number(req.sourceDurationSec) > 0
    ? [`source=${Math.round(Number(req.sourceDurationSec))}`]
    : [];
  return [req.model.trim(), req.kind, req.resolution ?? "", req.durationSec ?? "",
    req.aspectRatio ?? "", req.quality ?? "", ...params, ...auto].join("|");
}

/** The credit balance out of an `account status --json` reply. */
function parseCliCredits(stdout: string): number | null {
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const search = (o: Record<string, unknown>): number | null => {
    for (const key of ["credits", "balance", "available_credits", "subscription_balance", "remaining", "remaining_credits"]) {
      const n = num(o[key]);
      if (n !== null) return n;
    }
    for (const key of ["data", "account", "subscription", "wallet"]) {
      const v = o[key];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const n = search(v as Record<string, unknown>);
        if (n !== null) return n;
      }
    }
    return null;
  };
  const obj = parseJsonLooseObject(stdout);
  if (obj) return search(obj as Record<string, unknown>);
  const arr = parseJsonLooseArray(stdout);
  if (arr) {
    for (const e of arr) {
      if (e && typeof e === "object") {
        const n = search(e as Record<string, unknown>);
        if (n !== null) return n;
      }
    }
  }
  return null;
}

// ---- the provider ---------------------------------------------------------------

export class HiggsfieldCliProvider implements MediaProvider {
  readonly id = "higgsfield-cli" as const;
  readonly displayName = "Higgsfield CLI";

  private listCache: { image?: { at: number; items: CliListItem[] }; video?: { at: number; items: CliListItem[] } } | null = null;
  private detailCache = new Map<string, { at: number; detail: CliModelDetail | null }>();
  /** Normalized per-model schemas (TTL + LRU cap). Last-good entries are
   *  kept past expiry so a transient `model get` failure degrades to
   *  stale-but-usable instead of the old hardcoded path. */
  private schemaCache = new Map<string, { at: number; schema: CliModelSchema | null }>();
  /** Per-config credit quotes (TTL + cap). Keyed by costCacheKey — prompt
   *  text and media never participate (they don't move the price). */
  private costCache = new Map<string, { at: number; cost: number | null }>();
  /** Workflow catalog + details + quotes (same TTL discipline as models;
   *  workflow quotes live in `costCache` under workflow keys). */
  private workflowListCache: { at: number; choices: WorkflowChoice[] } | null = null;
  private workflowDetailCache = new Map<string, { at: number; wf: CliWorkflowDetail | null }>();

  /** `binary` resolves the CLI path lazily (Settings override → PATH probe
   *  cached by the caller) so a path change applies without a restart.
   *  `run` defaults to spawning the resolved binary; tests inject a fake. */
  constructor(
    private readonly opts: {
      binary: () => string | null;
      run?: CliRun;
      recorder?: GenerationRecorder;
      /** The copy of the CLI that comes with Cascade, when there is one.
       *  Upgrading a draft falls back to it when the CLI in use is too old
       *  (`upgradeRunner`); nothing else uses it. */
      bundledBinary?: () => string | null;
      /** The runner for a given binary (tests). Default: spawn it. */
      runFor?: (binary: string) => CliRun;
    }
  ) {}

  /** The CLI's `version` line per binary, kept for ten minutes. */
  private versionCache = new Map<string, { at: number; line: string | null }>();
  /** Drafts with an upgrade being sent right now, by draft job id: the same
   *  draft is never sent for finalizing twice at once. */
  private upgrading = new Set<string>();

  /** True when a `higgsfield` binary resolves (PATH or Settings override).
   *  Auth is NOT checked here — a signed-out CLI fails loudly with a
   *  login hint on the first real call, like an unconnected MCP server. */
  isAvailable(): boolean {
    try {
      return this.opts.binary() !== null;
    } catch {
      return false;
    }
  }

  private fireGeneration(meta: LedgerGenMeta): void {
    try {
      this.opts.recorder?.onGeneration(meta);
    } catch {
      /* ignored */
    }
  }

  /** Run the CLI, throwing a readable error (stderr + auth hint) on failure. */
  private async cli(args: string[], timeoutMs: number, runWith?: CliRun): Promise<string> {
    const binary = this.opts.binary();
    if (!binary && !runWith) {
      throw new Error(
        "The Higgsfield CLI isn't installed (no spawnable `higgsfield` binary on PATH and no custom path in Settings → Media generation) — install it (`npm i -g @higgsfield/cli`, or the official installer for a real binary) or pick another media provider."
      );
    }
    const run = runWith ?? this.opts.run ?? defaultCliRun(binary!);
    const res = await run(literalCliArgs(args), { timeoutMs });
    if (res.code !== 0) {
      const err = `${res.stderr.trim() || res.stdout.trim() || `exit code ${res.code}`}`.slice(0, 600);
      const authHint = HIGGSFIELD_WORKSPACE_REQUIRED.test(err)
        ? " This Higgsfield account needs a workspace chosen: choose one under Settings → Models & Providers → Accounts (or run `higgsfield workspace set <id>` in a terminal), then retry."
        : /not authenticated|session expired|auth login/i.test(err)
          ? " Sign in under Settings → Models & Providers → Accounts, or run `higgsfield auth login` in a terminal, then retry."
          : "";
      throw new Error(`higgsfield ${args.slice(0, 2).join(" ")} failed: ${err}.${authHint}`);
    }
    return res.stdout;
  }

  private json(args: string[], timeoutMs = 60_000, runWith?: CliRun): Promise<string> {
    return this.cli([...args, "--json", "--no-color"], timeoutMs, runWith);
  }

  /** Run the CLI without throwing, returning the raw result (used for
   *  best-effort diagnostics on a job that already failed). Null when the
   *  binary is missing or the process can't be spawned. */
  private async tryRun(args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string } | null> {
    const binary = this.opts.binary();
    if (!binary) return null;
    const run = this.opts.run ?? defaultCliRun(binary);
    try {
      return await run(literalCliArgs([...args, "--json", "--no-color"]), { timeoutMs });
    } catch {
      return null;
    }
  }

  /** The error for a `generate wait` that exited non-zero, from one `generate
   *  get`. Only a job the vendor reports FAILED/CANCELLED is dead: that is a
   *  GenerationFailedError carrying the vendor's reason (or saying it gave none).
   *  Anything else (the probe errors too, or the job reads as queued/running)
   *  means the wait process or the network failed, not the job: the original
   *  error, with the job's status or reason when the probe read one, so the
   *  caller keeps the receipt. */
  private async waitFailure(jobId: string, cause: unknown): Promise<Error> {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    const res = await this.tryRun(["generate", "get", jobId], 60_000);
    if (!res) return new Error(causeMsg);
    const { status, failed, reason } = cliJobStatus(`${res.stdout}\n${res.stderr}`);
    if (failed) {
      // No reason field: what the CLI said beside the record (stderr) is the
      // vendor's own words and is shown. The record itself is not: with no
      // reason in it, it is the request sent back, and reads as an error dump.
      return new GenerationFailedError(jobFailureMessage(jobId, status, reason || res.stderr.trim()));
    }
    const read = [status ? `job status "${status}"` : "", reason].filter(Boolean).join(": ");
    return new Error(read ? `${causeMsg} (${read})` : causeMsg);
  }

  // ---- catalog --------------------------------------------------------------------

  /** In-flight catalog fetch, shared by concurrent callers so a burst of
   *  model-list consumers spawns ONE pair of CLI processes, not a pair
   *  per caller (concurrent `hf` invocations can fail each other). */
  private listFetch: Promise<void> | null = null;

  private async listRaw(kind: "image" | "video"): Promise<CliListItem[]> {
    const hit = this.listCache?.[kind];
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.items;
    await this.fetchLists();
    return this.listCache?.[kind]?.items ?? [];
  }

  private fetchLists(): Promise<void> {
    if (this.listFetch) return this.listFetch;
    const run = (async () => {
      // The --image/--video filters classify reliably, so the item shape
      // only needs id + display fields (no media-type sniffing). Both
      // kinds fetch together, but each is cached ONLY on success:
      // caching a failed fetch as an empty list once hid a provider's
      // whole catalog (including brand-new models) for the full TTL
      // after one congested minute. An EMPTY parse is a failure too —
      // a signed-in catalog is never legitimately empty, so a garbled
      // or truncated reply must not be cached as "no models". A failed
      // kind falls back to its stale list and retries next call.
      const fetchKind = async (flag: string): Promise<CliListItem[] | null> => {
        try {
          const items = parseCliList(await this.json(["model", "list", flag], 120_000));
          return items.length ? items : null;
        } catch {
          return null;
        }
      };
      const [image, video] = await Promise.all([fetchKind("--image"), fetchKind("--video")]);
      const at = Date.now();
      const next: { image?: { at: number; items: CliListItem[] }; video?: { at: number; items: CliListItem[] } } = { ...(this.listCache ?? {}) };
      if (image) next.image = { at, items: image };
      if (video) next.video = { at, items: video };
      this.listCache = next;
    })();
    let tracked: Promise<void>;
    tracked = run.finally(() => {
      if (this.listFetch === tracked) this.listFetch = null;
    });
    this.listFetch = tracked;
    return tracked;
  }

  private shapeChoices(items: CliListItem[], kind: "image" | "video"): OpenArtModelChoice[] {
    return shapeHiggsfieldCliChoices(items, kind);
  }

  /** The model dropdowns. Image and video lists are fetched separately so
   *  classification never depends on a media-type field. */
  async listModelChoices(): Promise<OpenArtModelChoice[]> {
    const [image, video] = await Promise.all([this.listRaw("image"), this.listRaw("video")]);
    return [...this.shapeChoices(image, "image"), ...this.shapeChoices(video, "video")];
  }

  /** The signed-in account's remaining credit balance, or null. */
  async getCredits(): Promise<number | null> {
    let stdout = "";
    try {
      stdout = await this.json(["account", "status"]);
    } catch {
      return null;
    }
    return parseCliCredits(stdout);
  }

  /** References do not change the price (see `GenerationCostRequest`). */
  imagePrice(req: GenerationCostRequest): Promise<number | null> {
    return this.getGenerationCost(req);
  }

  /** Live per-config credit quote via `generate cost` (no job submitted).
   *  Never throws — any failure (unknown model, unreadable reply, invalid
   *  flag combo such as a media-requiring `mode` with no media attached)
   *  resolves null so the UI hides the quote instead of blocking submit.
   *  Arg emission mirrors the submit paths (exact-match resolution/quality,
   *  listed aspects only, schema extras via the same normalizer) so the
   *  quote prices what the submit would send — minus prompt and media. In
   *  particular a per-surface `params.quality` pick beats the top-level
   *  quality, exactly like the submit. */
  async getGenerationCost(req: GenerationCostRequest): Promise<number | null> {
    const raw = rawJobType(req.model);
    if (!raw || raw === "auto" || isForeignId(req.model) || isHiggsfieldWorkflowId(req.model)) return null;
    const key = costCacheKey({ ...req, model: raw });
    const hit = this.costCache.get(key);
    if (hit && Date.now() - hit.at < COST_TTL_MS) return hit.cost;
    const remember = (cost: number | null): number | null => {
      this.costCache.set(key, { at: Date.now(), cost });
      if (this.costCache.size > COST_CACHE_CAP) {
        const oldest = this.costCache.keys().next();
        if (!oldest.done) this.costCache.delete(oldest.value);
      }
      return cost;
    };
    try {
      const detail = await this.modelDetail(raw).catch(() => null);
      // Prompt-less models (depth_anything_video, background removers,
      // upscalers) declare no `prompt` param and the CLI rejects the flag
      // as unknown; same for `duration` on video utilities. Key both off
      // the declared schema, exactly like the image submit path; an
      // unreadable schema keeps the legacy probe shape.
      const acceptsPrompt = !detail || !!HiggsfieldCliProvider.param(detail, "prompt");
      const args = acceptsPrompt ? [raw, "--prompt", COST_PROBE_PROMPT] : [raw];
      // Edit-video on Auto length: price the length the submit will ask for
      // (the source clip's, see generateVideoEdit), by the same two steps.
      let autoSec = 0;
      if (req.kind === "video") {
        const durParam = detail ? HiggsfieldCliProvider.param(detail, "duration", "length", "seconds") : null;
        const pickedSec = Math.round(req.durationSec ?? 0);
        if (durParam && pickedSec <= 0 && Number(req.sourceDurationSec) > 0) {
          autoSec = autoEditDuration(durParam, Number(req.sourceDurationSec));
        }
        if (!detail || durParam) args.push("--duration", String(autoSec || pickedSec || 5));
      }
      if (req.resolution) {
        const resValues = detail ? (HiggsfieldCliProvider.param(detail, "resolution")?.values ?? []) : [];
        const resMatch = resValues.length ? closestResolution(String(req.resolution), resValues) : undefined;
        if (resMatch) args.push("--resolution", resMatch);
      }
      // Nearest explicit pick wins (see the submit path): a per-surface
      // params pick beats the top-level quality.
      const paramsQuality = typeof req.params?.quality === "string" && req.params.quality.trim()
        ? req.params.quality.trim()
        : undefined;
      const quality = paramsQuality ?? req.quality;
      if (quality) {
        const qualities = detail ? (HiggsfieldCliProvider.param(detail, "quality")?.values ?? []) : [];
        const qMatch = qualities.find((v) => v.toLowerCase() === String(quality).toLowerCase());
        if (qMatch) args.push("--quality", qMatch);
      }
      if (req.aspectRatio) {
        const aspects = detail ? HiggsfieldCliProvider.aspectRatios(detail) : [];
        if (aspects.includes(req.aspectRatio)) args.push("--aspect_ratio", req.aspectRatio);
      }
      if (detail && req.params) {
        emitExtraParams(normalizeCliModelDetail(detail, null, raw, null), req.params, args);
      }
      // Price what the submit sends: Seedance 2.5 at 480p goes as a draft.
      if (req.kind === "video") applyDraftRule(raw, args);
      let stdout: string;
      try {
        stdout = await this.costProbe(args, detail, req.kind);
      } catch (e) {
        const next = autoSec > 0 ? autoLengthFallback(e, autoSec) : undefined;
        if (next === undefined) throw e;
        stdout = await this.costProbe(withDurationArg(args, next), detail, req.kind);
      }
      return remember(parseCostCredits(stdout));
    } catch {
      return remember(null);
    }
  }

  /** Run one `generate cost` preflight, retrying once with a placeholder in
   *  the model's start-image slot when the first attempt is rejected for a
   *  media-requiring `mode` (`omni_reference`, `image-to-video`, …). The real
   *  submit always carries a source frame, and references don't move the
   *  price, so the retry prices the same config instead of hiding the quote.
   *  The retry only fires on failure, so the common media-free config still
   *  probes with zero uploads. */
  private async costProbe(
    args: string[],
    detail: CliModelDetail | null,
    kind: "image" | "video"
  ): Promise<string> {
    try {
      return await this.json(["generate", "cost", ...args], 30_000);
    } catch (e) {
      // Only a media/reference rejection is worth the placeholder retry — an
      // invalid flag combo or an unknown model would just fail again.
      if (kind !== "video" || !COST_MEDIA_REJECT_RX.test(String(e))) throw e;
      const roles = detail ? HiggsfieldCliProvider.roles(detail) : [];
      const flag = !roles.length || roles.includes("startimage")
        ? "--start-image"
        : roles.includes("image") ? "--image" : null;
      if (!flag) throw e;
      const { paths, cleanup } = writeCliTempRefs([{ name: "cost-probe", dataUrl: COST_PROBE_IMAGE_DATA_URL }]);
      try {
        const path = paths[0];
        if (!path) throw e;
        return await this.json(["generate", "cost", ...args, flag, path], 30_000);
      } finally {
        cleanup();
      }
    }
  }

  /** One model's normalized detail (cached); null when unknown/unreadable.
   *  A detail is kept for `CATALOG_TTL_MS`, a null for `DETAIL_RETRY_MS`. */
  private async modelDetail(rawId: string): Promise<CliModelDetail | null> {
    const hit = this.detailCache.get(rawId);
    if (hit && Date.now() - hit.at < (hit.detail ? CATALOG_TTL_MS : DETAIL_RETRY_MS)) return hit.detail;
    let detail: CliModelDetail | null = null;
    try {
      detail = parseCliModelDetail(await this.json(["model", "get", rawId]));
      // A reply with neither params nor roles carries no usable schema.
      if (detail && !detail.params.size && !detail.roles.length) detail = null;
    } catch {
      detail = null;
    }
    this.detailCache.set(rawId, { at: Date.now(), detail });
    return detail;
  }

  /** Drop every cached catalog/detail/schema probe (dev customizer refresh). */
  refreshProbes(): void {
    this.listCache = null;
    this.detailCache.clear();
    this.schemaCache.clear();
    this.costCache.clear();
    this.workflowListCache = null;
    this.workflowDetailCache.clear();
  }

  /** Warm the per-model detail cache for every video-capable model.
   *  Fire-and-forget: the caller returns immediately so listing models
   *  never waits on detail lookups. */
  prewarm(models: OpenArtModelChoice[]): void {
    for (const m of models) {
      if (!m.videoInput) continue;
      const raw = higgsfieldCliRawId(m.id);
      if (!raw || raw === "auto") continue;
      void this.modelDetail(raw).catch(() => {});
    }
  }

  /** Internal (module-level normalizer shares it): first matching param. */
  static param(detail: CliModelDetail, ...names: string[]): CliParam | null {
    for (const n of names) {
      const p = detail.params.get(foldName(n));
      if (p) return p;
    }
    return null;
  }

  /** Media roles a detail declares (lowercased, separator-folded). The live
   *  `model get` carries no `medias` block — start/end frames and reference
   *  arrays arrive as `params` (`start_image`, `end_image`,
   *  `image_references`, …), so those param names count as accepted roles.
   *  Internal (module-level normalizer shares it). */
  static roles(detail: CliModelDetail): string[] {
    const out: string[] = [];
    for (const r of detail.roles) {
      const f = foldName(r);
      if (f && !out.includes(f)) out.push(f);
    }
    for (const key of detail.params.keys()) {
      if (
        key === "startimage" || key === "endimage" ||
        key === "image" || key === "video" || key === "audio" ||
        // Some models (nano_banana_pro) name the base slot `input_image` and
        // the reference array `input_images` instead of `image`/`image_references`.
        key === "inputimage" || key === "inputimages" ||
        /references?$/.test(key)
      ) {
        if (!out.includes(key)) out.push(key);
      }
    }
    return out;
  }

  /** The single-image flag a model's base image rides, or null when it has no
   *  single slot. `--image` is the CLI's legacy single-image flag for image
   *  models (it fills `input_image`/`image`). */
  private static singleImageFlag(roles: string[]): string | null {
    const has = (names: string[]) => roles.some((r) => names.includes(r));
    if (has(["inputimage", "startimage", "image"])) return "--image";
    // Unknown schema (detail unreadable): best-effort legacy single image.
    return roles.length === 0 ? "--image" : null;
  }

  /** The array-reference flag a model's extra references ride, or null. */
  private static arrayImageFlag(roles: string[]): string | null {
    const has = (names: string[]) => roles.some((r) => names.includes(r));
    if (has(["imagereferences", "inputimages"]) || roles.some((r) => /reference/.test(r))) return "--image-references";
    return null;
  }

  /** Resolve a stored/selected id to the raw job_type to submit: foreign or
   *  unknown ids fall back to the house default (or the first model of that
   *  kind). The legacy `higgsfield:` (MCP, removed) prefix is accepted too —
   *  same vendor, same id space — so a pick made under the MCP transport
   *  still submits. */
  private async resolveImageModel(choice: string, items: CliListItem[]): Promise<string> {
    const raw = rawJobType(choice);
    const ids = items.map((m) => strField(m, "job_type", "jobType", "job_set_type", "id", "model", "name")).filter(Boolean);
    if (raw && ids.includes(raw)) return raw;
    if (ids.includes(DEFAULT_IMAGE_MODEL)) return DEFAULT_IMAGE_MODEL;
    return ids[0] ?? "";
  }

  private async resolveVideoModel(choice: string, items: CliListItem[], preferEndFrame: boolean): Promise<string> {
    const raw = rawJobType(choice);
    const ids = items.map((m) => strField(m, "job_type", "jobType", "job_set_type", "id", "model", "name")).filter(Boolean);
    if (raw && ids.includes(raw)) return raw;
    if (preferEndFrame) {
      for (const id of ids) {
        const d = await this.modelDetail(id).catch(() => null);
        if (d && HiggsfieldCliProvider.roles(d).includes("endimage")) return id;
      }
    }
    if (ids.includes(DEFAULT_VIDEO_MODEL)) return DEFAULT_VIDEO_MODEL;
    return ids[0] ?? "";
  }

  // ---- options ----------------------------------------------------------------------

  /** Numeric values from a param's option list ("8s"/"8 sec" → 8).
   *  Internal (module-level normalizer shares it). */
  static numericOptions(p: CliParam | null): number[] {
    if (!p) return [];
    const out: number[] = [];
    for (const v of p.values) {
      const n = Number(String(v).replace(/[^0-9.]/g, ""));
      if (Number.isFinite(n) && n > 0 && n <= 600) out.push(Math.round(n));
    }
    return out;
  }

  /** The full normalized option schema for a model, derived live from
   *  `model get <job_type> --json` (cached, TTL + LRU cap, last-good
   *  fallback on transient failures). Null for foreign ids, unknown models,
   *  and unreadable details — callers fall back to the ladder adapters.
   *  `cliVersion` is null: this transport doesn't probe `version` per
   *  lookup (the header documents the probed v1.1.24 vocabulary). */
  async modelOptions(modelId: string): Promise<CliModelSchema | null> {
    const raw = rawJobType(modelId);
    if (!raw || raw === "auto" || isForeignId(modelId) || isHiggsfieldWorkflowId(modelId)) return null;
    const hit = this.schemaCache.get(raw);
    if (hit?.schema && Date.now() - hit.at < SCHEMA_TTL_MS) return hit.schema;
    let stdout: string;
    try {
      stdout = await this.json(["model", "get", raw]);
    } catch {
      return hit?.schema ?? null;
    }
    const detail = parseCliModelDetail(stdout);
    if (!detail || (!detail.params.size && !detail.roles.length)) {
      return hit?.schema ?? null;
    }
    // Keep the detail cache warm from the same fetch (adapters read it).
    this.detailCache.set(raw, { at: Date.now(), detail });
    const schema = normalizeCliModelDetail(detail, stdout, raw, null);
    this.schemaCache.set(raw, { at: Date.now(), schema });
    if (this.schemaCache.size > SCHEMA_CACHE_CAP) {
      const oldest = this.schemaCache.keys().next();
      if (!oldest.done) this.schemaCache.delete(oldest.value);
    }
    return schema;
  }

  /** Project a schema's remaining enum params into the UI's
   *  `ModelParamOption` shape (the advanced/variant knobs). Owned flags
   *  (resolution/aspect/quality/duration) are handled by dedicated controls
   *  and skipped; an exposed `variant` (GPT Image 2.5 submodel) is skipped
   *  when `variantExposed`. */
  static paramOptionsFromSchema(schema: CliModelSchema, opts: { variantExposed: boolean }): ModelParamOption[] {
    const out: ModelParamOption[] = [];
    for (const f of schema.fields) {
      if (f.mediaRole || f.kind !== "enum" || !f.values?.length) continue;
      if (OWNED_FLAGS.has(foldName(f.flag)) || OWNED_FLAGS.has(f.name)) continue;
      if (f.name === "variant" && opts.variantExposed) continue;
      out.push({
        flag: `--${f.flag}`,
        key: f.flag,
        values: [...f.values],
        ...(typeof f.default === "string" && f.default ? { defaultValue: f.default } : {}),
        exposure: f.group === "core" ? "exposed" : "advanced",
        label: f.flag.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      });
    }
    return out;
  }

  /** The resolution / length options a video model accepts (from `model
   *  get`). Null for foreign ids, unknown models, and image-only callers.
   *  Deprecated: prefer `modelOptions()` (the full schema); this ladder
   *  projection stays for one release for existing consumers. */
  async videoModelOptions(modelId: string, withImage: boolean): Promise<VideoModelOptions | null> {
    const raw = rawJobType(modelId);
    if (!raw || raw === "auto" || isForeignId(modelId) || isHiggsfieldWorkflowId(modelId)) return null;
    const detail = await this.modelDetail(raw).catch(() => null);
    if (!detail) return null;
    const roles = HiggsfieldCliProvider.roles(detail);
    if (withImage && !roles.some((r) => /startimage|^image|imagereferences|endimage|video|videoreferences/.test(r))) return null;
    const out: VideoModelOptions = { resolutions: [], durations: [] };
    const resParam = HiggsfieldCliProvider.param(detail, "resolution", "quality", "res");
    // `quality` doubles as the resolution ladder on some video models
    // (Wan 2.6 `quality: 720p/1080p`); duration alone never qualifies.
    if (resParam) {
      for (const v of resParam.values) {
        const s = String(v).trim();
        if (s && /p$|k$|^\d+x\d+$/i.test(s)) out.resolutions.push(s);
      }
    }
    const durParam = HiggsfieldCliProvider.param(detail, "duration", "length", "seconds");
    out.durations.push(...HiggsfieldCliProvider.numericOptions(durParam));
    // An open-integer duration (a duration param with no closed value set —
    // e.g. Seedance accepts any integer seconds) is an open range, not an
    // empty closed list: report it so the UI expands the range into a
    // per-second dropdown
    // instead of a hardcoded ladder. Declared bounds ride along when the
    // CLI publishes them; submit already passes any integer through.
    if (durParam && durParam.values.length === 0) {
      out.durationRange = {
        ...(typeof durParam.min === "number" ? { min: durParam.min } : {}),
        ...(typeof durParam.max === "number" ? { max: durParam.max } : {}),
        ...(typeof durParam.step === "number" ? { step: durParam.step } : {}),
      };
    }
    out.resolutions = Array.from(new Set(out.resolutions));
    out.durations = Array.from(new Set(out.durations)).sort((a, b) => a - b);
    // Extended surface: aspect ratios + advanced params, projected from the
    // same detail. Additive — old consumers only read resolutions/durations.
    const schema = normalizeCliModelDetail(detail, null, raw, null);
    if (schema.aspectRatios.length) out.aspectRatios = schema.aspectRatios;
    const advanced = HiggsfieldCliProvider.paramOptionsFromSchema(schema, { variantExposed: false });
    if (advanced.length) out.params = advanced;
    return out;
  }

  /** The quality tier an image model accepts, from `model get` (a
   *  `quality`-named parameter with options, e.g. Seedream's basic/high).
   *  Null when the model declares none — the caller hides the quality
   *  dropdown and the vendor default applies.
   *  Deprecated: prefer `modelOptions()` (the full schema); this ladder
   *  projection stays for one release for existing consumers. */
  async imageModelOptions(modelId: string): Promise<ImageModelOptions | null> {
    const raw = rawJobType(modelId);
    if (!raw || raw === "auto" || isForeignId(modelId) || isHiggsfieldWorkflowId(modelId)) return null;
    const detail = await this.modelDetail(raw).catch(() => null);
    if (!detail) return null;
    const quality = HiggsfieldCliProvider.param(detail, "quality");
    if (!quality || !quality.values.length) return null;
    const qualities = Array.from(
      new Set(quality.values.map((v) => String(v).trim()).filter((s) => s && !/^(auto|default)$/i.test(s)))
    );
    if (!qualities.length) return null;
    const def = quality.default.trim();
    const schema = normalizeCliModelDetail(detail, null, raw, null);
    const variantField = schema.fields.find((f) => f.name === "variant" && f.group === "core");
    const resField = schema.fields.find((f) => f.name === "resolution" || f.name === "res");
    const out: ImageModelOptions = {
      qualities,
      defaultQuality: def && qualities.some((q) => q.toLowerCase() === def.toLowerCase()) ? def : null,
    };
    if (schema.aspectRatios.length) out.aspectRatios = schema.aspectRatios;
    if (resField?.values?.length) {
      out.resolutions = [...resField.values];
      if (typeof resField.default === "string" && resField.default) out.defaultResolution = resField.default;
    }
    if (variantField?.values?.length) {
      out.submodels = [...variantField.values];
      if (typeof variantField.default === "string" && variantField.default) out.defaultSubmodel = variantField.default;
    }
    const advanced = HiggsfieldCliProvider.paramOptionsFromSchema(schema, { variantExposed: !!out.submodels });
    if (advanced.length) out.params = advanced;
    return out;
  }

  /** Ids (namespaced) of the video-capable models declaring an end-image
   *  slot. Empty when none is proven — the caller unions this with the
   *  user's manual allowlist before the tween dropdown offers anything. */
  async videoEndFrameModels(): Promise<string[]> {
    let items: CliListItem[] = [];
    try {
      items = await this.listRaw("video");
    } catch {
      return [];
    }
    const ids = items
      .map((m) => strField(m, "job_type", "jobType", "job_set_type", "id", "model", "name"))
      .filter(Boolean);
    const out: string[] = [];
    await Promise.all(
      ids.map(async (id) => {
        const d = await this.modelDetail(id).catch(() => null);
        if (d && HiggsfieldCliProvider.roles(d).includes("endimage")) out.push(`${HIGGSFIELD_CLI_ID_PREFIX}${id}`);
      })
    );
    return out.sort();
  }

  /** Ids (namespaced) of the video models declaring a video input role — the
   *  edit-video node's capability probe. Empty when none is proven. */
  async videoEditModels(): Promise<string[]> {
    let items: CliListItem[] = [];
    try {
      items = await this.listRaw("video");
    } catch {
      return [];
    }
    const ids = items
      .map((m) => strField(m, "job_type", "jobType", "job_set_type", "id", "model", "name"))
      .filter(Boolean);
    const out: string[] = [];
    await Promise.all(
      ids.map(async (id) => {
        const d = await this.modelDetail(id).catch(() => null);
        if (d && HiggsfieldCliProvider.roles(d).some((r) => r === "video" || r === "videoreferences")) {
          out.push(`${HIGGSFIELD_CLI_ID_PREFIX}${id}`);
        }
      })
    );
    return out.sort();
  }

  /** Ids (namespaced) of the image models the catalog classifies as
   *  upscalers — they enhance an existing image rather than generate from a
   *  prompt (Topaz, Bytedance Image Upscale). The upscale node and the Image
   *  Suite's Upscale mode union this with the user's `image:upscale` surface
   *  assignments. Empty when the catalog can't be read. */
  async imageUpscaleModels(): Promise<string[]> {
    let items: CliListItem[] = [];
    try {
      items = await this.listRaw("image");
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const m of items) {
      const id = strField(m, "job_type", "jobType", "job_set_type", "id", "model", "name");
      if (id && classifyFamily(id)?.kind === "upscale") out.push(`${HIGGSFIELD_CLI_ID_PREFIX}${id}`);
    }
    return out.sort();
  }

  /** No project concept on Higgsfield — generations always land in the
   *  account/workspace default, so there is nothing to resolve. */
  async resolveProject(_p: Production, _onNotice?: (msg: string) => void): Promise<string | null> {
    return null;
  }

  // ---- workflows ----------------------------------------------------------------------

  /** The workflow catalog (`workflow list`), namespaced. Cached like the
   *  model lists; a failed or empty fetch is never cached (a signed-in
   *  catalog is never legitimately empty), so the next call retries. */
  async listWorkflowChoices(): Promise<WorkflowChoice[]> {
    const hit = this.workflowListCache;
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.choices;
    try {
      const choices = shapeHiggsfieldWorkflowChoices(parseCliList(await this.json(["workflow", "list"], 120_000)));
      if (!choices.length) return hit?.choices ?? [];
      this.workflowListCache = { at: Date.now(), choices };
      return choices;
    } catch {
      return hit?.choices ?? [];
    }
  }

  /** One workflow's parsed detail (cached); null when unknown/unreadable. */
  private async workflowDetail(name: string): Promise<CliWorkflowDetail | null> {
    const hit = this.workflowDetailCache.get(name);
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.wf;
    let wf: CliWorkflowDetail | null = null;
    try {
      wf = parseWorkflowDetail(await this.json(["workflow", "get", name]));
      // A reply with neither params nor cost params carries no usable schema.
      if (wf && !wf.detail.params.size && !wf.costParamNames.length) wf = null;
    } catch {
      wf = null;
    }
    this.workflowDetailCache.set(name, { at: Date.now(), wf });
    return wf;
  }

  /** The normalized option schema for a workflow, derived live from
   *  `workflow get <name> --json` (same normalizer as models). Null for
   *  unknown names, model ids, and unreadable details. */
  async workflowOptions(workflow: string): Promise<CliModelSchema | null> {
    const name = higgsfieldWorkflowName(workflow);
    if (!name || name === "auto") return null;
    const wf = await this.workflowDetail(name).catch(() => null);
    if (!wf) return null;
    return normalizeCliModelDetail(wf.detail, wf.raw, name, null);
  }

  /** Live per-config credit quote via `generate cost workflow` (no job
   *  submitted). ONLY the workflow's declared `cost_params` travel —
   *  verified live: media flags fail with "Model does not accept media
   *  inputs." and non-cost params with "Unknown params", so a config's
   *  media and ordinary options (e.g. decompose's `mode`) never reach
   *  this form. Never throws — failures resolve null (quote unknown). */
  async getWorkflowCost(req: WorkflowCostRequest): Promise<number | null> {
    const name = higgsfieldWorkflowName(req.workflow);
    if (!name || name === "auto") return null;
    const key = workflowCostCacheKey(name, req.params);
    const hit = this.costCache.get(key);
    if (hit && Date.now() - hit.at < COST_TTL_MS) return hit.cost;
    const remember = (cost: number | null): number | null => {
      this.costCache.set(key, { at: Date.now(), cost });
      if (this.costCache.size > COST_CACHE_CAP) {
        const oldest = this.costCache.keys().next();
        if (!oldest.done) this.costCache.delete(oldest.value);
      }
      return cost;
    };
    try {
      const wf = await this.workflowDetail(name).catch(() => null);
      const args = ["generate", "cost", "workflow", name];
      if (wf && req.params && wf.costParamNames.length) {
        const costSet = new Set(wf.costParamNames.map((n) => foldName(n)));
        const schema = normalizeCliModelDetail(wf.detail, null, name, null);
        for (const field of schema.fields) {
          if (!costSet.has(field.name) && !costSet.has(foldName(field.flag))) continue;
          const v = pickParamValue(field, req.params);
          if (v === undefined || v === null || v === "") continue;
          emitSchemaField(field, v, args);
        }
      }
      return remember(parseCostCredits(await this.json(args, 30_000)));
    } catch {
      return remember(null);
    }
  }

  /**
   * Run one workflow end-to-end: validate media + scalars against the
   * live schema, submit (`generate workflow`, no --wait), wait, download
   * EVERY output, land the set in the project (registered media), and
   * record the run in the expenses ledger with the parameters actually
   * sent. General for any CLI workflow — image output, video output,
   * prompt or prompt-less, single-file or layer-set results.
   */
  async generateWorkflow(p: Production, req: WorkflowGenRequest, emit: ProviderEmit): Promise<WorkflowGenResult> {
    if (!this.isAvailable()) {
      throw new Error("The Higgsfield CLI isn't installed (no `higgsfield` binary found), so workflows can't run through it.");
    }
    const name = higgsfieldWorkflowName(req.workflow);
    if (!name || name === "auto") throw new Error(`Unknown workflow "${req.workflow}" — pick one from the workflow list. Nothing was submitted.`);
    const wf = await this.workflowDetail(name).catch(() => null);
    if (!wf) throw new Error(`Couldn't read workflow "${name}" from the Higgsfield CLI — sign in (Settings → Models & Providers → Accounts, or \`higgsfield auth login\`) and retry. Nothing was submitted.`);
    const kind = wf.type;
    const video = kind === "video";
    const namespaced = `${HIGGSFIELD_CLI_WORKFLOW_ID_PREFIX}${name}`;

    // Media plan + temp files (all validation throws BEFORE any submit).
    const mediaPlan = planWorkflowMedia(name, wf.detail, req);
    const flatRefs = mediaPlan.flatMap((e) => e.refs);
    const { paths, cleanup } = writeCliTempRefs(flatRefs);
    try {
      const badAt = paths.findIndex((fp) => !fp);
      if (badAt >= 0) throw new Error(`Couldn't load reference "${flatRefs[badAt]?.name ?? "?"}" for workflow "${name}". Nothing was submitted.`);

      const args: string[] = [name];
      // Prompt: the schema builder drops it (positional for models), so
      // emit it explicitly when the workflow declares one.
      const promptParam = HiggsfieldCliProvider.param(wf.detail, "prompt");
      const paramsPrompt = typeof req.params?.prompt === "string" ? req.params.prompt : undefined;
      const promptText = (req.prompt ?? paramsPrompt ?? "").trim();
      if (promptParam?.required === true && !promptText) {
        throw new Error(`Workflow "${name}" needs a prompt. Nothing was submitted.`);
      }
      if (promptParam && promptText) args.push("--prompt", req.prompt ?? paramsPrompt ?? "");
      // Scalars (throws on a provided value the schema rejects).
      const schema = normalizeCliModelDetail(wf.detail, null, name, null);
      const sent = emitWorkflowScalars(schema, wf.detail, req.params, args);
      // Media flags (local paths auto-upload, exactly like model submits).
      let cursor = 0;
      for (const emission of mediaPlan) {
        for (let i = 0; i < emission.refs.length; i++) {
          args.push(`--${emission.flag}`, paths[cursor] as string);
          cursor += 1;
        }
      }

      const pendingRec = (jobId: string, url?: string): PendingWorkflowGen => ({
        historyId: jobId,
        ...(url ? { url } : {}),
        workflow: namespaced,
        kind,
        ...(Object.keys(sent).length ? { params: sent } : {}),
        ...(req.shotId ? { shotId: req.shotId } : {}),
        at: new Date().toISOString(),
      });
      let submitted = false;
      emit(`Submitting workflow ${name} (Higgsfield CLI)…`);
      let jobId: string;
      let urls: string[];
      try {
        ({ jobId, urls } = await this.submitAndWaitUrls(
          ["generate", "workflow", ...args],
          video,
          req.waitTimeoutMs ?? (video ? VIDEO_WAIT_TIMEOUT_MS : IMAGE_WAIT_TIMEOUT_MS),
          (status) => emit(`Workflow ${name}: ${status.toLowerCase()}… still running.`, "info"),
          (id) => { submitted = true; req.onPending?.(pendingRec(id)); }
        ));
      } catch (e) {
        if (e instanceof HiggsfieldCliPendingError) {
          if (!submitted) req.onPending?.(pendingRec(e.jobId, e.url));
        } else if (submitted && e instanceof GenerationFailedError) {
          req.onPending?.(null);
        }
        throw e;
      }
      // Structured (layered) results carry assets the wait output does
      // not list — image_decompose's background plate rides only in
      // `generate get`'s result_json (verified live) — so fetch the job
      // once and merge any structured assets ahead of the wait URLs.
      let assets: WorkflowResultAsset[] = urls.map((url) => ({ url }));
      try {
        const structured = workflowResultAssets(await this.json(["generate", "get", jobId], 60_000));
        if (structured.length) {
          const seen = new Set(structured.map((a) => a.url));
          assets = [...structured, ...assets.filter((a) => !seen.has(a.url))];
        }
      } catch { /* best-effort: the wait URLs still land */ }
      // Download EVERY output before landing anything — a partial layer
      // set on disk would read as a complete result.
      const downloaded: { bytes: Buffer; ext: string; url: string; asset: WorkflowResultAsset }[] = [];
      for (const asset of assets) {
        let got: { buf: Buffer; url: string };
        try {
          got = await downloadBytes([asset.url], { attempts: 3, kind });
        } catch (e) {
          throw new HiggsfieldCliPendingError(jobId, e instanceof DownloadError && e.url ? e.url : asset.url);
        }
        const ext = (path.extname(new URL(got.url).pathname) || (video ? ".mp4" : ".png")).replace(/^\./, "").toLowerCase() || (video ? "mp4" : "png");
        downloaded.push({ bytes: got.buf, ext, url: got.url, asset });
      }
      const rels = writeWorkflowResults(p, name, jobId, kind, downloaded.map((d) => ({ bytes: d.bytes, ext: d.ext })));
      if (submitted) req.onPending?.(null);
      const sentDuration = typeof sent.duration === "string" ? Number(sent.duration) : undefined;
      this.fireGeneration({
        kind,
        model: namespaced,
        resolution: typeof sent.resolution === "string" ? sent.resolution : "",
        ...(video && sentDuration !== undefined && Number.isFinite(sentDuration) ? { durationSec: sentDuration } : {}),
        ...(Object.keys(sent).length ? { params: sent } : {}),
        // Best-effort submit-time quote (cost_params only — see getWorkflowCost).
        credits: (await this.getWorkflowCost({ workflow: namespaced, ...(req.params ? { params: req.params } : {}) })) ?? undefined,
        at: Date.now(),
        productionId: p.meta.id,
        ...(req.shotId ? { shotId: req.shotId } : {}),
      });
      emit(`Workflow ${name} finished — ${rels.length} file${rels.length === 1 ? "" : "s"} saved.`);
      return {
        jobId,
        kind,
        files: rels.map((rel, i) => ({
          rel,
          ext: downloaded[i].ext,
          url: downloaded[i].url,
          ...(downloaded[i].asset.label !== undefined ? { label: downloaded[i].asset.label } : {}),
          ...(downloaded[i].asset.x !== undefined ? { x: downloaded[i].asset.x } : {}),
          ...(downloaded[i].asset.y !== undefined ? { y: downloaded[i].asset.y } : {}),
          ...(downloaded[i].asset.w !== undefined ? { w: downloaded[i].asset.w } : {}),
          ...(downloaded[i].asset.h !== undefined ? { h: downloaded[i].asset.h } : {}),
        })),
        resultUrls: assets.map((a) => a.url),
      };
    } finally {
      cleanup();
    }
  }

  /**
   * Recheck an orphaned workflow job and download its outputs (bytes
   * only — landing + billing are the caller's, mirroring the pending
   * image/video rechecks). Null while still rendering or still
   * unfetchable; throws when the job reports FAILED/CANCELLED.
   */
  async recheckWorkflow(rec: PendingWorkflowGen): Promise<WorkflowFetchResult | null> {
    if (!this.isAvailable() || !rec.historyId) return null;
    let out = "";
    try {
      out = await this.json(["generate", "get", rec.historyId], 60_000);
    } catch {
      return null;
    }
    const { failed, status } = cliJobStatus(out);
    if (failed) throw new GenerationFailedError(`Higgsfield workflow ${status.toLowerCase() || "failed"} (${rec.historyId.slice(0, 8)}…).`);
    const video = rec.kind === "video";
    // Structured assets are authoritative when present — the loose
    // full-payload scan would also match the submitted input's echo URL
    // under params.medias and download the source as a "result".
    const structured = workflowResultAssets(out);
    const assets: WorkflowResultAsset[] = structured.length
      ? structured
      : cliResultUrls(out, video).map((url) => ({ url }));
    if (rec.url && !assets.some((a) => a.url === rec.url)) assets.push({ url: rec.url });
    if (!assets.length) return null;
    const files: WorkflowFetchResult["files"] = [];
    for (const asset of assets) {
      const got = await tryDownloadBytes([asset.url], { attempts: 3, kind: rec.kind });
      if (!got) return null;
      const ext = (path.extname(new URL(got.url).pathname) || (video ? ".mp4" : ".png")).replace(/^\./, "").toLowerCase() || (video ? "mp4" : "png");
      files.push({
        buf: got.buf, ext, url: got.url,
        ...(asset.label !== undefined ? { label: asset.label } : {}),
        ...(asset.x !== undefined ? { x: asset.x } : {}),
        ...(asset.y !== undefined ? { y: asset.y } : {}),
        ...(asset.w !== undefined ? { w: asset.w } : {}),
        ...(asset.h !== undefined ? { h: asset.h } : {}),
      });
    }
    return { jobId: rec.historyId, kind: rec.kind, files, resultUrls: assets.map((a) => a.url) };
  }

  // ---- temp refs ----------------------------------------------------------------------

  private static fileDataUrl(p: Production, rel: string, label: string): { name: string; dataUrl: string } {
    const buf = fs.readFileSync(assetPath(p, rel));
    const ext = (path.extname(rel).slice(1).toLowerCase() || "jpg").replace("jpeg", "jpg");
    const mime =
      ext === "jpg" ? "image/jpeg"
      : ext === "webp" ? "image/webp"
      : ext === "gif" ? "image/gif"
      : ext === "mp4" ? "video/mp4"
      : ext === "webm" ? "video/webm"
      : ext === "mov" ? "video/quicktime"
      : ext === "m4v" ? "video/x-m4v"
      : "image/png";
    return { name: label, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
  }

  /** Fetch result bytes via the shared failsafe downloader (retries,
   *  timeout, error-page rejection); null when not fetchable yet. */
  private async fetchBytes(url: string, kind: "image" | "video" = "image"): Promise<Buffer | null> {
    return (await tryDownloadBytes([url], { attempts: 3, kind }))?.buf ?? null;
  }

  /**
   * Submit (a `generate create` or `generate workflow` argv, no --wait)
   * then rejoin (`generate wait`) and return the finished job's result
   * URLs in reply order. Throws on FAILED/CANCELLED; throws a pending
   * error past the deadline (callers record the job id for a recheck).
   * Model and workflow submits share this core — the job id space and
   * the wait/get commands are identical for both.
   */
  private async submitAndWaitUrls(
    submitArgs: string[],
    video: boolean,
    timeoutMs: number,
    onStatus?: (status: string) => void,
    onSubmitted?: (jobId: string) => void
  ): Promise<{ jobId: string; urls: string[]; status: string }> {
    const createOut = await this.cli(submitArgs, 120_000);
    const jobId = extractCliJobId(createOut);
    if (jobId) onSubmitted?.(jobId);
    if (!jobId) {
      throw new Error(
        `The Higgsfield CLI returned no job id (${createOut.slice(0, 200) || "empty reply"}) — the submission may not have gone through and no credits should have been spent.`
      );
    }
    const { urls, status } = await this.waitForJobUrls(jobId, video, timeoutMs, onStatus);
    return { jobId, urls, status };
  }

  /**
   * Rejoin a job the vendor already holds (`generate wait`) and return its
   * result URLs. The second half of `submitAndWaitUrls`, on its own so a job
   * that was not submitted by this call (an upgrade found in the vendor's
   * job list) is waited for exactly like one that was.
   */
  private async waitForJobUrls(
    jobId: string,
    video: boolean,
    timeoutMs: number,
    onStatus?: (status: string) => void,
    /** The CLI to ask, when it is not the one in use (an upgrade's). */
    runWith?: CliRun
  ): Promise<{ urls: string[]; status: string }> {
    // Wait in short slices, reporting the live job status between them.
    // A slice that elapses with the job unfinished exits non-zero with
    // `timed out waiting … (last status "queued")` — that's progress, not
    // failure, so slice again until the overall deadline. A wait that
    // RETURNS (terminal, or an early non-terminal progress print) exits
    // the loop into the status handling below, exactly as the single
    // long wait used to.
    const deadline = Date.now() + timeoutMs;
    let waitOut = "";
    for (;;) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const sliceMs = Math.min(remainingMs, WAIT_SLICE_MS);
      try {
        waitOut = await this.cli(
          ["generate", "wait", jobId, "--timeout", `${Math.max(1, Math.round(sliceMs / 1000))}s`, "--interval", `${WAIT_INTERVAL_S}s`],
          sliceMs + 60_000,
          runWith
        );
        break;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "";
        if (!/timed out waiting/i.test(msg)) {
          // `generate wait` exits non-zero on a terminal failure, and also when
          // the process or the network fails: ask the job for its status (and
          // the vendor's reason) to tell the two apart.
          throw await this.waitFailure(jobId, e);
        }
        const last = msg.match(/last status "([^"]+)"/i)?.[1];
        if (last) onStatus?.(last);
        if (Date.now() >= deadline) break;
      }
    }
    const { status, failed, reason } = cliJobStatus(waitOut);
    if (failed) throw new GenerationFailedError(jobFailureMessage(jobId, status, reason));
    const urls = cliResultUrls(waitOut, video);
    // A wait that times out server-side can still print progress without a
    // terminal status — fall back to `generate get` once before giving up.
    // Only the vendor's FAILED/CANCELLED ends the job here; the get's own
    // process error falls through to the pending error (the job may be alive).
    if (!urls.length && !JOB_DONE_RX.test(status)) {
      await sleepMs(2000);
      try {
        // As JSON, so the status can be read (see `recheckPendingImage`).
        const getOut = await this.json(["generate", "get", jobId], 60_000, runWith);
        const gs = cliJobStatus(getOut);
        if (gs.failed) throw new GenerationFailedError(jobFailureMessage(jobId, gs.status, gs.reason));
        urls.push(...cliResultUrls(getOut, video, true));
      } catch (e) {
        if (e instanceof GenerationFailedError) throw e;
      }
    }
    if (!urls.length) {
      // No result URL and no terminal status = still rendering past the wait
      // cap. Signal it distinctly so callers can record the job id.
      throw new HiggsfieldCliPendingError(jobId);
    }
    return { urls, status };
  }

  /**
   * Submit (`generate create`, no --wait) then rejoin (`generate wait`) and
   * return the finished asset bytes. Throws on FAILED/CANCELLED; throws a
   * timeout error past the deadline (image callers record the job id as
   * pending for a later recheck; video callers surface it).
   */
  private async createAndWait(
    createArgs: string[],
    video: boolean,
    timeoutMs: number,
    onStatus?: (status: string) => void,
    onSubmitted?: (jobId: string) => void
  ): Promise<{ buf: Buffer; ext: string; jobId: string }> {
    const { jobId, urls, status } = await this.submitAndWaitUrls(
      ["generate", "create", ...createArgs], video, timeoutMs, onStatus, onSubmitted
    );
    return this.downloadJobResult(jobId, urls, status, video, onStatus);
  }

  /** Download a finished job's result (the second half of `createAndWait`). */
  private async downloadJobResult(
    jobId: string,
    urls: string[],
    status: string,
    video: boolean,
    onStatus?: (status: string) => void
  ): Promise<{ buf: Buffer; ext: string; jobId: string }> {
    // Try EVERY result URL via the shared failsafe downloader — one dead
    // CDN URL must not strand a finished, paid job.
    let downloaded: { buf: Buffer; url: string };
    try {
      downloaded = await downloadBytes(urls, { attempts: 3, kind: video ? "video" : "image" });
    } catch (e) {
      // The job finished but its result couldn't be downloaded — keep the
      // job id + URL on the pending error so a recheck can retry the fetch.
      throw new HiggsfieldCliPendingError(jobId, e instanceof DownloadError && e.url ? e.url : urls[0]);
    }
    const { buf, url } = downloaded;
    const ext = (path.extname(new URL(url).pathname) || (video ? ".mp4" : ".png")).replace(/^\./, "").toLowerCase() || (video ? "mp4" : "png");
    if (onStatus && status) onStatus(status);
    return { buf, ext, jobId };
  }

  // ---- generation -----------------------------------------------------------------------

  /**
   * Resolve the Step 3 image generator, or null when the CLI binary doesn't
   * resolve. Mirrors the MCP imageGenFn contract (same ImageGenFn shape) so
   * pipeline callers never know which transport served the frame.
   */
  imageGenFn(
    p: Production,
    modelOverride?: string,
    resolutionOverride?: string,
    onNotice?: (msg: string) => void,
    aspectRatio: ImageGenAspectRatio = "16:9"
  ): ImageGenFn | null {
    if (!this.isAvailable()) return null;

    return async (prompt: string, refs: { name: string; dataUrl: string }[], shot?: ProductionShot, genParams?: Record<string, string | number | boolean | string[]>, onPending?: ReceiptSink<PendingImageGen>):Promise<Buffer> => {
      // The receipt belongs to this job alone and travels only through
      // `onPending`: reported once, when the vendor returns the job id, and
      // withdrawn (`null`) only when this job's result was downloaded or the
      // vendor says it failed. A job that fails before it submits reports
      // nothing; the shot is never written.

      let items: CliListItem[] = [];
      try {
        items = await this.listRaw("image");
      } catch {
        items = [];
      }
      const choice = modelOverride ?? p.openArt?.model ?? "auto";
      if (isHiggsfieldWorkflowId(choice)) {
        throw new Error(`"${higgsfieldWorkflowName(choice)}" is a workflow, not an image model — run it through the workflow path instead. Nothing was submitted.`);
      }
      const modelId = await this.resolveImageModel(choice, items);
      if (!modelId) throw new Error("The Higgsfield CLI listed no image models — sign in (Settings → Models & Providers → Accounts, or `higgsfield auth login`) and retry.");
      const detail = await this.modelDetail(modelId).catch(() => null);
      const roles = detail ? HiggsfieldCliProvider.roles(detail) : [];

      // Reference art rides the flags the model declares: the base/source image
      // fills the model's single slot (`input_image`/`image` via `--image`),
      // extra references the repeatable array (`input_images`/`image_references`
      // via `--image-references`). A model with only the array gets everything
      // there; a model with only the single slot takes just the first. Sending
      // the source into the array left `input_image` null and failed the job.
      const singleFlag = HiggsfieldCliProvider.singleImageFlag(roles);
      const arrayFlag = HiggsfieldCliProvider.arrayImageFlag(roles);
      const { paths, cleanup } = writeCliTempRefs(refs);
      // Image generation takes images only — a video/audio reference that
      // somehow reached here is skipped (never sent as an image).
      const skippedMedia = refs.filter((r) => !/^data:image\//i.test(r.dataUrl));
      if (skippedMedia.length) {
        refs.forEach((r, i) => { if (!/^data:image\//i.test(r.dataUrl)) paths[i] = null; });
        onNotice?.(`Skipping ${skippedMedia.length} non-image reference(s) — image generation only takes image files (${skippedMedia.map((r) => `"${r.name}"`).join(", ")}).`);
      }
      /** The flag a reference at `i` rides, or null when it has nowhere to go. */
      const refFlag = (i: number): string | null => {
        if (i === 0 && singleFlag) return singleFlag;
        return arrayFlag;
      };
      const uploaded: (string | null)[] = paths.map((p, i) => (p && refFlag(i) ? p : null));
      const fullPrompt = citePrompt(prompt, refs, uploaded, styleRefNames(p));
      // Models whose schema declares no `prompt` param (upscalers, background
      // removers) reject `--prompt` outright. Emit it only when the model
      // accepts one; an unreadable schema keeps the legacy prompt so plain
      // text-to-image generation is unchanged.
      const acceptsPrompt = !detail || !!HiggsfieldCliProvider.param(detail, "prompt");
      try {
        const args = acceptsPrompt ? [modelId, "--prompt", fullPrompt] : [modelId];
        paths.forEach((p, i) => {
          const flag = refFlag(i);
          if (p && flag) args.push(flag, p);
        });
        // Aspect ratio: an explicit schema-driven pick (params.aspect_ratio)
        // wins over the request default, but only when the model lists it.
        const extraParams = genParams ?? p.openArt?.params;
        const paramAspect = extraParams?.aspect_ratio;
        const wantAspect = resolveAspectRatio(typeof paramAspect === "string" ? paramAspect : aspectRatio);
        const aspects = detail ? HiggsfieldCliProvider.aspectRatios(detail) : [];
        if (aspects.includes(wantAspect)) args.push("--aspect_ratio", wantAspect);
        const resolution = resolutionOverride ?? p.openArt?.resolution ?? "1k";
        const resValues = detail ? (HiggsfieldCliProvider.param(detail, "resolution")?.values ?? []) : [];
        const resMatch = resValues.length ? closestResolution(String(resolution), resValues) : undefined;
        if (resMatch) args.push("--resolution", resMatch);
        // Quality: the nearest explicit pick wins — a per-surface params pick
        // (node/ref option forms render it) beats the production default, so a
        // quality set on the node actually submits instead of silently billing
        // the storyboard default. Cleared/absent falls back to production.
        const paramsQuality = typeof extraParams?.quality === "string" && extraParams.quality.trim()
          ? extraParams.quality.trim()
          : undefined;
        const quality = paramsQuality ?? p.openArt?.quality?.trim();
        const qualities = detail ? (HiggsfieldCliProvider.param(detail, "quality")?.values ?? []) : [];
        if (quality) {
          const qMatch = qualities.find((v) => v.toLowerCase() === quality.toLowerCase());
          if (qMatch) args.push("--quality", qMatch);
        }
        // Some models (Higgsfield's Topaz upscalers) declare required
        // `output_width`/`output_height` with no default. When the caller
        // hasn't supplied them, derive a 2× target from the source image's own
        // pixels so an upscale submits without manual sizing. A user-supplied
        // side always wins; a single supplied side scales the other by the
        // source aspect. Unreadable source pixels leave the field untouched
        // (the user can set it in the node's Advanced options).
        if (detail) {
          const reqW = HiggsfieldCliProvider.param(detail, "output_width")?.required === true;
          const reqH = HiggsfieldCliProvider.param(detail, "output_height")?.required === true;
          if (reqW || reqH) {
            const providedNum = (key: string): number | undefined => {
              const v = extraParams?.[key];
              const n = typeof v === "number" ? v : Number(String(v ?? "").trim());
              return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
            };
            const userW = providedNum("output_width");
            const userH = providedNum("output_height");
            const size = refs[0] ? imagePixelSize(dataUrlToBytes(refs[0].dataUrl)) : null;
            const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);
            let w = userW;
            let h = userH;
            if (size && (!w || !h)) {
              const scale = 2;
              if (!w && !h) { w = even(size.width * scale); h = even(size.height * scale); }
              else if (!h) h = even((w! * size.height) / size.width);
              else w = even((h! * size.width) / size.height);
            }
            if (w && !userW) args.push("--output_width", String(w));
            if (h && !userH) args.push("--output_height", String(h));
          }
        }
        // Schema-driven extras (variant, background, seed, mode, …) from
        // the persisted params map (or the caller-supplied override, e.g. a
        // reference-generation modal). Owned flags and media roles are
        // skipped; unknown keys for this model are ignored.
        if (detail && extraParams) {
          emitExtraParams(normalizeCliModelDetail(detail, null, modelId, null), extraParams, args);
        }
        // Diagnostics: name the resolved model and the shape of the submission
        // so a failed job can be traced from the production log.
        const refCount = uploaded.filter(Boolean).length;
        onNotice?.(
          `Submitting image job via ${modelId} (resolution=${resMatch ?? resolution}, aspect_ratio=${wantAspect}, ` +
          `refs=${refCount}${refCount ? "" : " (text-only)"}, prompt=${fullPrompt.length} chars)`
        );
        const genMeta: LedgerGenMeta = {
          kind: "image",
          model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
          resolution,
          aspectRatio,
          // Best-effort submit-time credit quote for the ledger (usually a
          // cache hit — the renderer pre-probes this exact config for the
          // Generate button). Null when unreadable; the row then prices $0
          // like an unmatched rule instead of blocking the submit.
          credits: (await this.getGenerationCost({
            model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`, kind: "image",
            ...(resolution ? { resolution } : {}),
            aspectRatio: wantAspect,
            ...(quality ? { quality } : {}),
            ...(extraParams && Object.keys(extraParams).length ? { params: { ...extraParams } } : {}),
          })) ?? undefined,
          at: Date.now(),
          productionId: p.meta.id,
          shotId: shot?.id,
        };
        let done: { buf: Buffer; ext: string; jobId: string };
        let submitted = false;
        const submitRec = (jobId: string): PendingImageGen => ({
          historyId: jobId, prompt, model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
          resolution, aspectRatio,
          ...(quality ? { quality } : {}),
          ...(extraParams && Object.keys(extraParams).length ? { params: { ...extraParams } } : {}),
          at: new Date().toISOString(),
        });
        try {
          done = await this.createAndWait(args, false, IMAGE_WAIT_TIMEOUT_MS, undefined, (jobId) => {
            // Record the receipt before the wait (see the MCP transport).
            submitted = true;
            onPending?.(submitRec(jobId));
          });
        } catch (e) {
          // The job keeps rendering server-side — record it as pending so
          // the finished frame can be reclaimed instead of re-paid. Quality
          // and params ride along so the reclaim bills like the submit.
          if (e instanceof HiggsfieldCliPendingError) {
            if (!submitted) onPending?.(submitRec(e.jobId));
          } else if (submitted && e instanceof GenerationFailedError) {
            onPending?.(null, { failed: e.message });
          }
          throw e;
        }
        if (submitted) onPending?.(null);
        this.fireGeneration(genMeta);
        return done.buf;
      } finally {
        cleanup();
      }
    };
  }

  /** Aspect ratios a detail declares (aspect_ratios list or aspect_ratio param).
   *  Internal (module-level normalizer shares it). */
  static aspectRatios(detail: CliModelDetail): string[] {
    const p = HiggsfieldCliProvider.param(detail, "aspect_ratio", "aspectratio");
    return p ? p.values : [];
  }

  /**
   * Recheck a pending image job and return the finished bytes, or null when
   * it's still rendering (or the result URL still can't be fetched). The
   * pending record's historyId carries the CLI job id. Throws when the job
   * reports FAILED/CANCELLED (nothing left to reclaim).
   */
  async recheckPendingImage(rec: PendingImageGen): Promise<Buffer | null> {
    if (rec.historyId) {
      if (!this.isAvailable()) return null;
      let out = "";
      try {
        // As JSON: the table the CLI prints otherwise carries a status
        // Cascade cannot read, so a failed job looked like one still rendering.
        out = await this.json(["generate", "get", rec.historyId], IMAGE_RECHECK_TIMEOUT_MS);
      } catch {
        return null;
      }
      const { failed, status, reason } = cliJobStatus(out);
      if (failed) throw new GenerationFailedError(jobFailureMessage(rec.historyId, status, reason));
      const urls = cliResultUrls(out, false, true);
      if (!urls.length) {
        // Only a reply that is not JSON is searched for an address: a JSON
        // reply lists the job's inputs too (see `cliResultUrls`).
        const direct = isJsonReply(out) ? undefined : out.match(IMAGE_URL_RX)?.[0];
        if (!direct) return null;
        return this.fetchBytes(direct);
      }
      return (await tryDownloadBytes(urls, { attempts: 3, kind: "image" }))?.buf ?? null;
    }
    if (rec.url) return this.fetchBytes(rec.url);
    return null;
  }

  /** The file extension to store a fetched clip under, from its source URL. */
  private videoExtFromUrl(url?: string): string {
    if (!url) return "mp4";
    try {
      return (path.extname(new URL(url).pathname) || ".mp4").replace(/^\./, "").toLowerCase() || "mp4";
    } catch {
      return "mp4";
    }
  }

  /**
   * Recheck a pending video job and return the finished clip bytes + extension,
   * or null when it's still rendering (or the result still can't be fetched).
   * With a `historyId` it re-asks `generate get`; with just a `url` it
   * re-fetches that. Throws when the job reports FAILED/CANCELLED.
   */
  async recheckPendingVideo(rec: PendingVideoGen): Promise<{ buf: Buffer; ext: string; draft?: TakeDraft; finalizesDraft?: string } | null> {
    if (rec.historyId) {
      if (!this.isAvailable()) return null;
      let out = "";
      try {
        // As JSON (see `recheckPendingImage`).
        out = await this.json(["generate", "get", rec.historyId], VIDEO_RECHECK_TIMEOUT_MS);
      } catch {
        return null;
      }
      const { failed, status, reason } = cliJobStatus(out);
      if (failed) throw new GenerationFailedError(jobFailureMessage(rec.historyId, status, reason));
      const urls = cliResultUrls(out, true, true);
      // Only a reply that is not JSON is searched for an address: a JSON
      // reply lists the job's inputs too, a video reference as an .mp4.
      const direct = isJsonReply(out) ? undefined : out.match(VIDEO_URL_RX)?.[0];
      const candidates = direct && !urls.includes(direct) ? [...urls, direct] : urls;
      if (!candidates.length) return null;
      const got = await tryDownloadBytes(candidates, { attempts: 3, kind: "video" });
      const buf = got?.buf ?? null;
      const url = got?.url ?? candidates[0];
      if (!buf) return null;
      // A draft that lands late is recorded like one that landed in its wait,
      // and so is the final of a draft. A job added from Higgsfield's list
      // has no receipt of Cascade's own to say which it is: its record does
      // (`params.draft`, `params.draft_job_id`).
      const params = jobRecord(out)?.params;
      const said = params && typeof params === "object" && !Array.isArray(params) ? (params as CliListItem) : undefined;
      const finalizesDraft = rec.finalizesDraft || (said ? strField(said, "draft_job_id", "draftJobId") : "") || undefined;
      // (Only the model whose draft can be upgraded: another model's `draft`
      // switch means something of its own.)
      const isDraft = !finalizesDraft && (!!rec.draftJobId || (said?.draft === true && isDraftCapableModel(rec.model)));
      const draft = isDraft ? await this.draftOf(rec.historyId, rec.draftSubmitted, rec.quotedCredits, rec.at) : undefined;
      return { buf, ext: this.videoExtFromUrl(url), ...(draft ? { draft } : {}), ...(finalizesDraft ? { finalizesDraft } : {}) };
    }
    if (rec.url) {
      const buf = await this.fetchBytes(rec.url, "video");
      return buf ? { buf, ext: this.videoExtFromUrl(rec.url) } : null;
    }
    return null;
  }

  /**
   * The account's most recent jobs of one kind, newest first (`generate list
   * --image|--video --size N`): the way back to a job Cascade has no record
   * of. Read-only and free. Throws the CLI's own words when the list cannot
   * be read (not installed, signed out, no workspace chosen, no network), and
   * when the reply is no list: "could not be read" must never look like "no
   * jobs".
   */
  async listRecentJobs(opts: { media: "image" | "video"; limit: number }): Promise<ProviderJobListing[]> {
    const size = Math.max(1, Math.min(LIST_JOBS_MAX, Math.round(Number(opts.limit)) || 20));
    const out = await this.json(["generate", "list", opts.media === "video" ? "--video" : "--image", "--size", String(size)], 60_000);
    const jobs = parseHiggsfieldJobList(out, opts.media);
    if (!jobs) throw new Error("Higgsfield's list of recent jobs could not be read: the reply was not a list.");
    return jobs;
  }

  /**
   * Generate one video clip for a shot. Mirrors the MCP generateVideoClip
   * contract (same args, same { rel } result). Media routing never mixes
   * the two modes several models reject combining: an in-between
   * (`frameRefs`) fills `--start-image`/`--end-image` ONLY, while every
   * other surface rides the repeatable `--image-references` /
   * `--video-references` / `--audio-references` arrays — falling back to
   * a lone start frame on models that declare no image reference array.
   */
  async generateVideoClip(
    p: Production,
    shot: ProductionShot,
    opts: VideoGenOptions,
    emit: ProviderEmit,
    sourcePathOverride?: string,
    extraRefs?: { name: string; dataUrl: string }[],
    frameRefs?: { start: { name: string; dataUrl: string }; end?: { name: string; dataUrl: string } }
  ): Promise<{ rel: string; jobId?: string; draft?: TakeDraft }> {
    if (!this.isAvailable()) {
      throw new Error("The Higgsfield CLI isn't installed (no `higgsfield` binary found), so videos can't be generated through it.");
    }
    if (isHiggsfieldWorkflowId(opts.model)) {
      throw new Error(`"${higgsfieldWorkflowName(opts.model)}" is a workflow, not a video model — run it through the workflow path instead. Nothing was submitted.`);
    }

    let items: CliListItem[] = [];
    try {
      items = await this.listRaw("video");
    } catch {
      items = [];
    }

    // References: the source frame(s) first, then extras, then @[name] tags —
    // the same assembly order the MCP transports use (tokens are @image1-based).
    // With no source frame (`withoutSource`) nothing goes in front: the
    // references are the whole input, the first one uploads (and is cited)
    // as reference 1, and the shot's frame is never added.
    const withoutSource = !frameRefs && opts.withoutSource === true;
    const refs: { name: string; dataUrl: string }[] = [];
    if (frameRefs) {
      refs.push(frameRefs.start);
      if (frameRefs.end) refs.push(frameRefs.end);
    } else if (!withoutSource) {
      const sourceRel = sourcePathOverride?.trim() || shot.artwork;
      if (!sourceRel) throw new Error("No source frame — pipe a frame into the video node or generate one first.");
      refs.push(HiggsfieldCliProvider.fileDataUrl(p, sourceRel, `Shot ${shot.number} frame`));
    }
    refs.push(...(extraRefs ?? []));
    const { resolved, extras, unsendable } = resolvePromptRefs(p, opts.prompt, refs.length, true, refs);
    refs.push(...extras);
    if (withoutSource) assertReferenceInputs(refs, unsendable, opts.prompt);

    // Video references upload at native resolution — input-size caps vary
    // per model, and a size rejection is recoverable via the user-approved
    // 720p-copy retry the IPC handler offers, not a silent universal downscale.

    const modelId = await this.resolveVideoModel(opts.model, items, Boolean(frameRefs?.end));
    if (!modelId) throw new Error("The Higgsfield CLI listed no video models — sign in (Settings → Models & Providers → Accounts, or `higgsfield auth login`) and retry.");
    const detail = await this.modelDetail(modelId).catch(() => null);
    const roles = detail ? HiggsfieldCliProvider.roles(detail) : [];
    const accepts = (cands: string[]): boolean =>
      !roles.length || roles.some((r) => cands.includes(r));

    // References alone, on a model that can only animate a start frame: say
    // so, naming the model, instead of moving a reference into its start
    // slot to stand in for a source. Read from the model's own schema: a
    // required start slot, or no image-reference array (Kling 3.0's
    // start/end form, Veo 3's single `image`). A lone clip or sound can
    // still ride its own array on a model that takes one. An unreadable
    // schema proves nothing, so the references ride the arrays as usual.
    if (withoutSource) {
      const refuse = (why: string) =>
        new Error(`"${modelId}" ${why}, so it can't make a video from the prompt's references alone — wire a frame into the video node's Source (or give the shot a frame), or pick a model that takes image references. Nothing was submitted.`);
      const startSlot = detail ? HiggsfieldCliProvider.param(detail, "start_image", "image", "input_image") : null;
      if (startSlot?.required) throw refuse("needs a start frame");
      const hasImageArray = !roles.length || roles.some((r) => r === "imagereferences" || r === "inputimages");
      if (!hasImageArray) {
        const lone = refs.length === 1 ? refs[0] : null;
        const loneRides = !!lone && (
          (/^data:audio\//i.test(lone.dataUrl) && accepts(["audioreferences", "audio"])) ||
          (/^data:video\//i.test(lone.dataUrl) && accepts(["videoreferences", "video"]))
        );
        if (!loneRides) throw refuse("only animates a start frame (it has no reference input)");
      }
    }

    const { paths, cleanup } = writeCliTempRefs(refs);
    const uploaded: (string | null)[] = [...paths];
    try {
      const args = [modelId];
      // Media routing — two mutually exclusive modes, never mixed (several
      // models, e.g. minimax_h3 and wan3_0, reject
      // "start_image/end_image cannot be mixed with reference media"):
      //  - In-betweener (frameRefs): the start/end frame slots ONLY. The
      //    end keyframe never falls back to a reference array, and extra
      //    references never ride along.
      //  - Every generation surface (video node, classic, sequence):
      //    reference mode — every input rides the reference arrays. A
      //    model that declares NO image reference array (veo/grok/kling
      //    start-only forms) instead takes a lone start frame with no
      //    reference media mixed in; extra references there fail loudly
      //    rather than trigger the vendor's mixing rejection.
      const isVideoRef = (r: { dataUrl: string }) => /^data:video\//i.test(r.dataUrl);
      const isAudioRef = (r: { dataUrl: string }) => /^data:audio\//i.test(r.dataUrl);
      const dropRef = (r: { name: string }, i: number, why: string) => {
        // With no source frame the references are the whole input: one the
        // model can't take is refused, never quietly left out.
        if (withoutSource) {
          throw new Error(`Reference "${r.name}" ${why} on ${modelId}, and with no source frame every reference plugged into the prompt has to send — pick a model that takes it, or unplug it. Nothing was submitted.`);
        }
        uploaded[i] = null;
        emit(`Reference "${r.name}" ${why} on ${modelId} — continuing without it.`, "error");
      };
      const pushStartFrame = () => {
        const startPath = paths[0];
        if (!startPath) return;
        if (accepts(["startimage"])) args.push("--start-image", startPath);
        else if (accepts(["image", "inputimage"])) args.push("--image", startPath);
        else dropRef(refs[0], 0, "has nowhere to go");
      };
      if (frameRefs) {
        pushStartFrame();
        if (frameRefs.end) {
          if (roles.length && !roles.includes("endimage")) {
            throw new Error(`"${modelId}" doesn't accept an end frame — pick an end-frame-capable model for in-betweening. Nothing was submitted.`);
          }
          const endPath = paths[1];
          if (endPath) args.push("--end-image", endPath);
        }
        refs.forEach((r, i) => {
          if (i === 0 || (i === 1 && frameRefs.end)) return;
          if (!paths[i]) return;
          dropRef(r, i, "can't ride along in start/end (in-between) mode");
        });
      } else {
        const hasImageArray = !roles.length || roles.some((r) => r === "imagereferences" || r === "inputimages");
        if (!hasImageArray && refs.length > 1) {
          throw new Error(`"${modelId}" has no reference array (start-frame only), so it can't carry ${refs.length} references — pick a reference-capable model or remove the extra references. Nothing was submitted.`);
        }
        if (!hasImageArray) {
          // Lone start frame — nothing else rides, so nothing can mix.
          if (refs[0] && isAudioRef(refs[0])) {
            if (paths[0] && accepts(["audioreferences", "audio"])) args.push("--audio-references", paths[0]);
            else throw new Error(`"${modelId}" doesn't accept audio references, so "${refs[0].name}" can't be uploaded — pick an audio-capable model (e.g. Seedance 2.5) or remove the audio reference. Nothing was submitted.`);
          } else if (refs[0] && isVideoRef(refs[0]) && paths[0] && accepts(["videoreferences", "video"])) {
            args.push("--video-references", paths[0]);
          } else {
            pushStartFrame();
          }
        } else {
          refs.forEach((r, i) => {
            const f = paths[i];
            if (!f) return;
            if (isVideoRef(r)) {
              if (accepts(["videoreferences", "video"])) args.push("--video-references", f);
              else dropRef(r, i, "isn't accepted as a video reference");
              return;
            }
            if (isAudioRef(r)) {
              if (accepts(["audioreferences", "audio"])) args.push("--audio-references", f);
              else throw new Error(`"${modelId}" doesn't accept audio references, so "${r.name}" can't be uploaded — pick an audio-capable model (e.g. Seedance 2.5) or remove the audio reference. Nothing was submitted.`);
              return;
            }
            args.push("--image-references", f);
          });
        }
      }

      // Cite only after routing: a reference the model couldn't carry
      // (dropped above) must never be cited as submitted. The pinned
      // @[source] tag stands for the source frame uploaded first above.
      const fullPrompt = citeSourceTag(citePrompt(resolved, refs, uploaded, styleRefNames(p)), uploaded);
      // Prompt-less video models (depth_anything_video, background
      // removers, video upscalers) declare no `prompt` param and reject
      // the flag as unknown — key emission off the declared schema, the
      // same rule the image path uses. An unreadable schema, or a
      // required prompt, keeps the legacy emission; an optional prompt
      // rides only when there is text to send.
      const clipPromptParam = detail ? HiggsfieldCliProvider.param(detail, "prompt") : null;
      if (!detail || (clipPromptParam && (clipPromptParam.required === true || fullPrompt.trim().length > 0))) {
        args.splice(1, 0, "--prompt", fullPrompt);
      }

      // Schema-driven extras (genre, speedramp, batch_size, an explicit
      // mode, …) from the caller's params map. Runs before the seedance
      // guard so an explicit `mode` is already on argv when it is checked.
      if (detail && opts.params) {
        emitExtraParams(normalizeCliModelDetail(detail, null, modelId, null), opts.params, args);
      }

      // seedance_2_5 only carries media in `omni_reference` mode (`t2v`
      // accepts none) — select it whenever a media flag was attached,
      // unless the caller explicitly chose a mode.
      const hasMedia = args.some((a) =>
        ["--start-image", "--end-image", "--image", "--image-references", "--video", "--video-references", "--audio", "--audio-references"].includes(a)
      );
      if (modelId === "seedance_2_5" && hasMedia && !args.includes("--mode")) args.push("--mode", "omni_reference");

      // Fail loudly when the detail proves the model can't do the requested
      // length — silently coercing once turned a 2s tween block into a
      // longer clip with no warning. Unknown options still pass through.
      const durationSec = Math.round(opts.durationSec) || 5;
      const durParam = detail ? HiggsfieldCliProvider.param(detail, "duration", "length", "seconds") : null;
      if (durParam && durParam.values.length) {
        const nums = durParam.values
          .map((v) => Math.round(Number(String(v).replace(/[^0-9.]/g, ""))))
          .filter((n) => Number.isFinite(n) && n > 0);
        if (nums.length && !nums.includes(durationSec)) {
          const sorted = [...new Set(nums)].sort((a, b) => a - b);
          throw new Error(`"${modelId}" doesn't support a ${durationSec}s clip (supports ${sorted.join(", ")}s) — retime the block or pick another model.`);
        }
      }
      // Same schema gate for duration: video utilities declare none.
      if (!detail || durParam) args.push("--duration", String(durationSec));
      const resValues = detail ? (HiggsfieldCliProvider.param(detail, "resolution")?.values ?? []) : [];
      let sentResolution = "";
      if (opts.resolution) {
        // Honour the model's own CEL rules (e.g. mode "fast" caps at 720p).
        const allowed = detail ? resolutionsAllowedByRules(detail.rules, { ...(opts.params ?? {}), mode: opts.params?.mode ?? HiggsfieldCliProvider.param(detail, "mode")?.default }, resValues) : resValues;
        const match = allowed.length ? closestResolution(String(opts.resolution), allowed) : undefined;
        if (match) {
          args.push("--resolution", match);
          sentResolution = match;
        }
      }
      const aspects = detail ? HiggsfieldCliProvider.aspectRatios(detail) : [];
      const paramAspect = opts.params?.aspect_ratio;
      const wantAspect = resolveAspectRatio(typeof paramAspect === "string" ? paramAspect : undefined);
      if (aspects.includes(wantAspect)) args.push("--aspect_ratio", wantAspect);
      // Seedance 2.5 at 480p is always a draft (`applyDraftRule`).
      const isDraft = applyDraftRule(modelId, args);
      const draftSubmitted = isDraft ? draftSubmissionFromArgs(args) : null;
      const billedResolution = sentResolution || opts.resolution || "";

      // The receipt belongs to this job alone and travels only through
      // `opts.onPending`: reported once, when the vendor returns the job id,
      // and withdrawn (`null`) only when this job's clip was downloaded or
      // the vendor says it failed. A job that fails before it submits
      // reports nothing; the shot is never written.
      emit(`Shot ${shot.number}: submitting video job via ${modelId} (Higgsfield CLI)${isDraft ? ", as a 480p draft" : ""}…`);
      let done: { buf: Buffer; ext: string; jobId: string };
      let videoSubmitted = false;
      const videoRec = (jobId: string, url?: string): PendingVideoGen => ({
        historyId: jobId,
        ...(url ? { url } : {}),
        prompt: opts.prompt,
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
        resolution: billedResolution,
        durationSec,
        ...(isDraft ? { draftJobId: jobId } : {}),
        ...(draftSubmitted ? { draftSubmitted } : {}),
        ...(opts.params && Object.keys(opts.params).length ? { params: { ...opts.params } } : {}),
        ...(!withoutSource && sourcePathOverride?.trim() ? { sourcePath: sourcePathOverride.trim() } : {}),
        at: new Date().toISOString(),
      });
      try {
        done = await this.createAndWait(args, true, VIDEO_WAIT_TIMEOUT_MS, (status) =>
          emit(`Shot ${shot.number}: video ${status.toLowerCase()}… still rendering.`, "info"),
          (jobId) => {
            videoSubmitted = true;
            opts.onPending?.(videoRec(jobId));
          }
        );
      } catch (e) {
        // Draft Mode unavailable (region/account): the vendor's bare
        // "Not found" becomes an actionable message, and no pending
        // record is kept — nothing was submitted.
        if (isDraft) {
          const draftErr = draftUnavailableError(e, modelId);
          if (draftErr) throw draftErr;
        }
        // The job keeps rendering (or finished but couldn't be downloaded) —
        // record it as pending so the clip can be fetched instead of re-paid.
        if (e instanceof HiggsfieldCliPendingError) {
          if (!videoSubmitted) opts.onPending?.(videoRec(e.jobId, e.url));
        } else if (videoSubmitted && e instanceof GenerationFailedError) {
          opts.onPending?.(null, { failed: e.message });
        }
        throw e;
      }
      if (videoSubmitted) opts.onPending?.(null);

      const safeExt = /^[a-z0-9]{2,4}$/i.test(done.ext) ? done.ext : "mp4";
      const rel = writeShotVideo(p, shot, done.buf, safeExt);

      // Best-effort submit-time credit quote (see the image path — usually
      // a cache hit from the renderer's pre-submit probe).
      const credits = (await this.getGenerationCost({
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`, kind: "video",
        ...(billedResolution ? { resolution: billedResolution } : {}),
        durationSec,
        aspectRatio: wantAspect,
        ...(opts.params && Object.keys(opts.params).length ? { params: { ...opts.params } } : {}),
      })) ?? undefined;
      this.fireGeneration({
        kind: "video",
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
        resolution: billedResolution,
        durationSec,
        credits,
        at: Date.now(),
        productionId: p.meta.id,
        shotId: shot.id,
      });

      const draft = isDraft ? await this.draftOf(done.jobId, draftSubmitted, credits) : undefined;
      return { rel, jobId: done.jobId, ...(draft ? { draft } : {}) };
    } finally {
      cleanup();
    }
  }

  // ---- drafts ---------------------------------------------------------------------------

  /** What the vendor's own record of a job says (`generate get --json`):
   *  when it was made, the uploads it was sent with, the picture size. The
   *  record carries no expiry (read 2026-12-11); one is taken if it ever
   *  does. Throws when the record cannot be read. */
  private async jobFacts(jobId: string, runWith?: CliRun): Promise<{
    createdAt?: string;
    expiresAt?: string;
    modelName?: string;
    params: Record<string, unknown>;
    uploads: { role: string; id: string }[];
    size?: { width: number; height: number };
  }> {
    const out = await this.json(["generate", "get", jobId], 60_000, runWith);
    const job = jobRecord(out);
    if (!job) throw new Error("Higgsfield's record of the draft could not be read.");
    const params = job.params && typeof job.params === "object" && !Array.isArray(job.params) ? (job.params as Record<string, unknown>) : {};
    const uploads: { role: string; id: string }[] = [];
    for (const m of Array.isArray(params.medias) ? params.medias : []) {
      if (!m || typeof m !== "object") continue;
      const data = (m as CliListItem).data;
      const id = data && typeof data === "object" ? strField(data as CliListItem, "id") : "";
      if (id) uploads.push({ role: strField(m as CliListItem, "role"), id });
    }
    const made = Date.parse(strField(job, "created_at", "createdAt"));
    const expiry = Date.parse(strField(job, "expires_at", "expiresAt", "draft_expires_at", "finalize_expires_at") || strField(params as CliListItem, "expires_at", "draft_expires_at"));
    const width = Number(params.width);
    const height = Number(params.height);
    const modelName = strField(job, "display_name", "displayName");
    return {
      ...(Number.isFinite(made) ? { createdAt: new Date(made).toISOString() } : {}),
      ...(Number.isFinite(expiry) ? { expiresAt: new Date(expiry).toISOString() } : {}),
      ...(modelName ? { modelName } : {}),
      params,
      uploads,
      ...(width > 0 && height > 0 ? { size: { width, height } } : {}),
    };
  }

  /** What the account's history says a job took: the one spend of that model
   *  within a few seconds of when the job was made. The history carries no
   *  job id, so two jobs of one model in the same seconds are left unsaid
   *  rather than guessed. */
  private async actualCredits(createdAt: string | undefined, modelName: string | undefined): Promise<number | undefined> {
    const made = createdAt ? Date.parse(createdAt) : NaN;
    if (!Number.isFinite(made)) return undefined;
    try {
      const out = await this.json(["account", "transactions", "--size", "30"], 30_000);
      const obj = parseJsonLooseObject(out) as CliListItem | null;
      const items = Array.isArray(obj?.items) ? (obj!.items as unknown[]) : parseJsonLooseArray(out) ?? [];
      const hits = items.filter((it): it is CliListItem => {
        if (!it || typeof it !== "object") return false;
        const row = it as CliListItem;
        const at = Date.parse(strField(row, "created_at", "createdAt"));
        if (strField(row, "action") !== "spend" || !Number.isFinite(at)) return false;
        if (at < made - 2000 || at > made + 10_000) return false;
        return !modelName || strField(row, "display_name", "displayName") === modelName;
      });
      const credits = hits.length === 1 ? Math.abs(Number(hits[0].credits)) : NaN;
      return Number.isFinite(credits) && credits > 0 ? credits : undefined;
    } catch {
      return undefined;
    }
  }

  /** The draft data of a finished draft job, for its take: the vendor's own
   *  time for the job (the upgrade window counts from it), the uploads its
   *  references became, and what it cost. A record that cannot be read now
   *  is read again when the draft is upgraded; the draft is recorded all the
   *  same, counted from when Cascade sent it (`sentAt`, seconds from the
   *  vendor's own time), or from now when that is not known either. */
  private async draftOf(jobId: string, submitted: DraftSubmission | null | undefined, estimated?: number, sentAt?: string): Promise<TakeDraft> {
    const facts = await this.jobFacts(jobId).catch(() => null);
    const now = new Date().toISOString();
    const sent = sentAt ? Date.parse(sentAt) : NaN;
    const createdAt = facts?.createdAt ?? (Number.isFinite(sent) ? new Date(sent).toISOString() : now);
    let sub = submitted ?? undefined;
    if (sub && facts) {
      const media = matchDraftUploads(sub.media, facts.uploads);
      if (media) sub = { ...sub, media };
    }
    const actual = facts ? await this.actualCredits(facts.createdAt, facts.modelName) : undefined;
    return {
      provider: "higgsfield-cli",
      jobId,
      createdAt,
      completedAt: now,
      expiresAt: draftExpiresAt(createdAt, facts?.expiresAt),
      ...(sub ? { submitted: sub } : {}),
      ...(estimated !== undefined || actual !== undefined
        ? { credits: { ...(estimated !== undefined ? { estimated } : {}), ...(actual !== undefined ? { actual } : {}) } }
        : {}),
    };
  }

  /** The request a draft was made with, complete with the uploads the vendor
   *  holds for its references. The copy Cascade kept is used as it is; only
   *  missing upload ids, or a draft with no copy at all (made before
   *  2026-12-11), are filled in from the vendor's record of the job. */
  private async draftSubmission(draft: TakeDraft, modelId: string, runWith?: CliRun): Promise<DraftSubmission> {
    const kept = draft.submitted;
    if (kept && kept.media.every((m) => m.uploadId)) return kept;
    let facts: Awaited<ReturnType<HiggsfieldCliProvider["jobFacts"]>>;
    try {
      facts = await this.jobFacts(draft.jobId, runWith);
    } catch (e) {
      throw new Error(`Higgsfield's record of this draft could not be read, so nothing was sent (${e instanceof Error ? e.message.slice(0, 200) : String(e)}).`);
    }
    if (kept) {
      const media = matchDraftUploads(kept.media, facts.uploads);
      if (!media) throw new Error("Higgsfield's record of this draft does not hold the references it was made with, so it cannot be sent again. Nothing was sent.");
      return { ...kept, media };
    }
    const rebuilt = draftSubmissionFromRecord(modelId, facts.params, facts.uploads);
    if (!rebuilt) throw new Error("Higgsfield's record of this draft has no prompt, so it cannot be sent again. Nothing was sent.");
    return rebuilt;
  }

  private runnerFor(binary: string): CliRun {
    if (this.opts.runFor) return this.opts.runFor(binary);
    return this.opts.run && binary === this.opts.binary() ? this.opts.run : defaultCliRun(binary);
  }

  private async versionLine(binary: string, run: CliRun): Promise<string | null> {
    const hit = this.versionCache.get(binary);
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) return hit.line;
    let line: string | null = null;
    try {
      const v = await run(["version"], { timeoutMs: 15_000 });
      if (v.code === 0) line = v.stdout.trim().split(/\r?\n/)[0]?.slice(0, 120) || null;
    } catch { /* unreadable: treated as too old */ }
    this.versionCache.set(binary, { at: Date.now(), line });
    return line;
  }

  /**
   * The CLI an upgrade is sent with: the one in use when it says
   * `DRAFT_FINALIZE_MIN_CLI` or newer, else the copy that comes with
   * Cascade when that one does. Never anything else: 1.1.25 refuses the
   * request before it leaves the computer, and an old copy found on PATH
   * must not stand in silently. Throws, in words for the user, when neither
   * will do.
   */
  private async upgradeRunner(): Promise<CliRun> {
    const inUse = this.opts.binary();
    const bundled = this.opts.bundledBinary?.() ?? null;
    const found: string[] = [];
    for (const binary of [inUse, bundled]) {
      if (!binary) continue;
      if (binary === bundled && binary === inUse && found.length) continue;
      const run = this.runnerFor(binary);
      const line = await this.versionLine(binary, run);
      if (cliVersionAtLeast(line ?? undefined, DRAFT_FINALIZE_MIN_CLI)) return run;
      const version = line?.match(/\d+\.\d+\.\d+/)?.[0];
      found.push(binary === bundled
        ? `The copy that comes with Cascade is ${version ?? "not answering"}`
        : `The one in use here is ${version ?? "not answering"}`);
    }
    if (!bundled) found.push("The copy that comes with Cascade was not found");
    throw new DraftUpgradeBlockedError(
      `Upgrading a draft needs the Higgsfield CLI ${DRAFT_FINALIZE_MIN_CLI} or newer. ${found.join(". ")}. Update or reinstall Cascade, then try again. The draft is unchanged.`
    );
  }

  /**
   * The job the vendor already holds for finalizing a draft, if any: one in
   * its list of recent jobs whose `params.draft_job_id` is this draft and
   * that did not fail. This is what stands between a submission whose answer
   * was lost and paying for it a second time. Throws when the list cannot be
   * read: "could not be read" must never pass for "there is none".
   */
  async findUpgradeJob(draftJobId: string, runWith?: CliRun): Promise<{ jobId: string; resolution?: string } | null> {
    const out = await this.json(["generate", "list", "--video", "--size", String(UPGRADE_LIST_SIZE)], 60_000, runWith);
    let parsed: unknown;
    try {
      parsed = JSON.parse(out.trim());
    } catch {
      parsed = parseJsonLooseArray(out);
    }
    const items: unknown[] | null = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as CliListItem).items) ? ((parsed as CliListItem).items as unknown[]) : null;
    if (!items) throw new Error("Higgsfield's list of recent jobs could not be read: the reply was not a list.");
    for (const raw of items) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const job = raw as CliListItem;
      const params = job.params && typeof job.params === "object" && !Array.isArray(job.params) ? (job.params as CliListItem) : {};
      if (strField(params, "draft_job_id", "draftJobId") !== draftJobId) continue;
      const jobId = strField(job, "id", "job_id", "jobId");
      // A job whose status word Cascade does not know counts as there: only
      // a job the vendor says failed leaves the way open for another.
      if (!jobId || listedJobStatus(strField(job, "status", "state")) === "failed") continue;
      const resolution = strField(params, "resolution");
      return { jobId, ...(resolution ? { resolution } : {}) };
    }
    return null;
  }

  /** One price of the Upgrade panel: the vendor's quote for the very request
   *  that would be sent. Null when it gave none. */
  private async fromDraftCost(sub: DraftSubmission, draftJobId: string, resolution: string, finalize: boolean, run?: CliRun): Promise<number | null> {
    const key = `draft|${draftJobId}|${resolution}|${finalize ? "finalize" : "new"}`;
    const hit = this.costCache.get(key);
    if (hit && Date.now() - hit.at < COST_TTL_MS && hit.cost !== null) return hit.cost;
    let cost: number | null = null;
    try {
      const args = buildFromDraftArgs(sub, { resolution, ...(finalize ? { draftJobId } : {}) });
      cost = parseCostCredits(await this.cli(["generate", "cost", ...args, "--json", "--no-color"], 30_000, run));
    } catch {
      cost = null;
    }
    this.costCache.set(key, { at: Date.now(), cost });
    return cost;
  }

  /**
   * What the Upgrade panel offers for a draft, each with the vendor's live
   * price: the resolutions it can be finalized at (the same take), and the
   * ones that can only be had as a new generation of the same request. Past
   * the window nothing can be finalized. Spends nothing.
   */
  async draftUpgradeOptions(draft: TakeDraft, model: string): Promise<DraftUpgradeOptions> {
    const modelId = draftModelId(draft, model);
    const expired = draftExpired(draft.expiresAt, Date.now());
    const base: DraftUpgradeOptions = { expiresAt: draft.expiresAt, expired, finalize: [], regenerate: [] };
    const detail = modelId ? await this.modelDetail(modelId).catch(() => null) : null;
    const listed = detail ? (HiggsfieldCliProvider.param(detail, "resolution")?.values ?? []) : [];
    if (!listed.length) return { ...base, blocked: "Higgsfield's options for this model could not be read. Try again in a moment." };
    let sub: DraftSubmission;
    try {
      sub = await this.draftSubmission(draft, modelId);
    } catch (e) {
      return { ...base, blocked: e instanceof Error ? e.message : String(e) };
    }
    let run: CliRun | undefined;
    let blocked: string | undefined;
    if (!expired) {
      try {
        run = await this.upgradeRunner();
      } catch (e) {
        blocked = e instanceof Error ? e.message : String(e);
      }
    }
    const finalize: DraftUpgradeChoice[] = [];
    for (const resolution of expired ? [] : finalizeResolutions(listed)) {
      if (blocked) {
        // The reason is said once (`blocked`, above the choices), not in every line.
        finalize.push({ resolution, credits: null, unavailable: "Not available on this computer" });
        continue;
      }
      const credits = await this.fromDraftCost(sub, draft.jobId, resolution, true, run);
      finalize.push(credits === null
        ? { resolution, credits, unavailable: "Higgsfield gave no price for this upgrade just now." }
        : { resolution, credits });
    }
    const regenerate: DraftUpgradeChoice[] = [];
    for (const resolution of regenerateResolutions(listed, expired)) {
      const credits = await this.fromDraftCost(sub, draft.jobId, resolution, false);
      regenerate.push(credits === null
        ? { resolution, credits, unavailable: "Higgsfield gave no price for this just now." }
        : { resolution, credits });
    }
    return { ...base, ...(blocked ? { blocked } : {}), finalize, regenerate };
  }

  /**
   * Make a clip from a draft's own request: the upgrade (`finalize`: the
   * same take at a higher resolution, the draft named with `draft_job_id`)
   * or a new generation of the same request at another resolution.
   *
   * An upgrade is never paid twice:
   *  - one upgrade per draft at a time;
   *  - before anything is sent, the vendor's job list is read for a job
   *    already made from this draft; one found there is waited for and
   *    collected in place of a new one;
   *  - when the vendor's answer to the submission is lost (a timeout, a
   *    reply with no job id), the list is read again before the error is
   *    passed on.
   *
   * The receipt travels through `onPending` exactly as a generation's does.
   */
  async generateFromDraft(
    p: Production,
    shot: ProductionShot,
    opts: {
      draft: TakeDraft;
      model: string;
      resolution: string;
      finalize: boolean;
      /** The take's prompt, for the receipt and the take. */
      prompt: string;
      onPending?: ReceiptSink<PendingVideoGen>;
    },
    emit: ProviderEmit
  ): Promise<{ rel: string; jobId: string; resolution: string; adopted: boolean; estimated?: number; actual?: number }> {
    if (!this.isAvailable()) {
      throw new Error("The Higgsfield CLI isn't installed (no `higgsfield` binary found), so this draft can't be upgraded through it.");
    }
    const { draft, finalize } = opts;
    const modelId = draftModelId(draft, opts.model);
    if (!modelId) throw new Error("This draft does not say which model made it, so it cannot be sent again. Nothing was sent.");
    const expired = draftExpired(draft.expiresAt, Date.now());
    if (finalize && expired) {
      throw new Error("This draft's upgrade window has ended, so Higgsfield no longer finalizes it. Nothing was sent. A new take can still be generated from the same request.");
    }
    if (finalize && this.upgrading.has(draft.jobId)) {
      throw new Error("This draft is already being upgraded. Nothing more was sent.");
    }
    if (finalize) this.upgrading.add(draft.jobId);
    try {
      const run = finalize ? await this.upgradeRunner() : undefined;
      const sub = await this.draftSubmission(draft, modelId, run);
      const detail = await this.modelDetail(modelId).catch(() => null);
      const listed = detail ? (HiggsfieldCliProvider.param(detail, "resolution")?.values ?? []) : [];
      if (!listed.length) throw new Error("Higgsfield's options for this model could not be read, so nothing was sent. Try again in a moment.");
      // Only what the panel offers is sent: an upgrade at a resolution a draft
      // has been seen to finalize at, a new take at one that is no upgrade.
      // Nothing is rounded to the nearest one: this request spends credits.
      const asked = opts.resolution.replace(/\s+/g, "").toLowerCase();
      const offered = finalize ? finalizeResolutions(listed) : regenerateResolutions(listed, expired);
      const match = offered.find((r) => r.toLowerCase() === asked);
      if (!match) {
        throw new Error(finalize
          ? `This draft cannot be upgraded to ${resolutionName(opts.resolution)}: Higgsfield finalizes a draft at ${offered.map(resolutionName).join(" or ") || "no resolution it lists now"}. Nothing was sent.`
          : `A new take from this draft cannot be made at ${resolutionName(opts.resolution)}. Nothing was sent.`);
      }
      let resolution = match;
      const durationAt = sub.args.indexOf("--duration");
      const durationSec = durationAt >= 0 ? Math.round(Number(sub.args[durationAt + 1])) || 0 : 0;
      const what = finalize ? `upgrade to ${resolutionName(resolution)}` : `new ${resolutionName(resolution)} take`;

      let submitted = false;
      let quoted: number | undefined;
      const rec = (jobId: string, url?: string): PendingVideoGen => ({
        historyId: jobId,
        ...(url ? { url } : {}),
        prompt: opts.prompt,
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
        resolution,
        durationSec,
        ...(finalize ? { finalizesDraft: draft.jobId } : {}),
        ...(quoted !== undefined ? { quotedCredits: quoted } : {}),
        at: new Date().toISOString(),
      });
      const accepted = (jobId: string): void => {
        submitted = true;
        opts.onPending?.(rec(jobId));
      };

      // Look before paying: a job the vendor already holds for this draft.
      let jobId = "";
      let adopted = false;
      if (finalize) {
        let existing: Awaited<ReturnType<HiggsfieldCliProvider["findUpgradeJob"]>>;
        try {
          existing = await this.findUpgradeJob(draft.jobId, run);
        } catch (e) {
          throw new Error(`Cascade could not read Higgsfield's job list to make sure this draft is not already being upgraded, so nothing was sent. Try again in a moment. (${e instanceof Error ? e.message.slice(0, 200) : String(e)})`);
        }
        if (existing) {
          jobId = existing.jobId;
          adopted = true;
          if (existing.resolution) resolution = existing.resolution;
          emit(`Shot ${shot.number}: Higgsfield already holds an upgrade of this draft${existing.resolution ? ` (${resolutionName(existing.resolution)})` : ""}. Collecting that one; nothing new was sent or paid.`, "info");
        }
      }
      quoted = (await this.fromDraftCost(sub, draft.jobId, resolution, finalize, run)) ?? undefined;

      let done: { buf: Buffer; ext: string; jobId: string };
      try {
        if (adopted) {
          accepted(jobId);
        } else {
          const args = buildFromDraftArgs(sub, { resolution, ...(finalize ? { draftJobId: draft.jobId } : {}) });
          emit(`Shot ${shot.number}: sending the ${what} via ${modelId} (Higgsfield CLI)…`);
          try {
            const createOut = await this.cli(["generate", "create", ...args], 120_000, run);
            jobId = extractCliJobId(createOut) ?? "";
            if (!jobId) {
              throw new Error(`The Higgsfield CLI returned no job id (${createOut.slice(0, 200) || "empty reply"}).`);
            }
          } catch (e) {
            // The answer to the submission is missing or was an error. For
            // an upgrade, ask the vendor whether it took the job all the
            // same before saying it failed.
            const found = finalize ? await this.findUpgradeJob(draft.jobId, run).catch(() => undefined) : null;
            if (!found) {
              const said = e instanceof Error ? e.message : String(e);
              throw new Error(found === undefined
                ? `${said} Whether Higgsfield took the upgrade is not known: its job list could not be read. Nothing is sent again until it has been read.`
                : said);
            }
            jobId = found.jobId;
            adopted = true;
            if (found.resolution) resolution = found.resolution;
            emit(`Shot ${shot.number}: the answer to the upgrade was lost, but Higgsfield took it. Waiting for that job; nothing is sent again.`, "info");
          }
          accepted(jobId);
        }
        const { urls, status } = await this.waitForJobUrls(jobId, true, VIDEO_WAIT_TIMEOUT_MS, (s) =>
          emit(`Shot ${shot.number}: ${what} ${s.toLowerCase()}… still rendering.`, "info"), run);
        done = await this.downloadJobResult(jobId, urls, status, true);
      } catch (e) {
        if (e instanceof HiggsfieldCliPendingError) {
          if (!submitted) opts.onPending?.(rec(e.jobId, e.url));
        } else if (submitted && e instanceof GenerationFailedError) {
          opts.onPending?.(null, { failed: e.message });
        }
        throw e;
      }
      if (submitted) opts.onPending?.(null);

      const safeExt = /^[a-z0-9]{2,4}$/i.test(done.ext) ? done.ext : "mp4";
      const rel = writeShotVideo(p, shot, done.buf, safeExt);
      this.fireGeneration({
        kind: "video",
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
        resolution,
        durationSec,
        credits: quoted,
        at: Date.now(),
        productionId: p.meta.id,
        shotId: shot.id,
      });
      const facts = await this.jobFacts(jobId, run).catch(() => null);
      const actual = facts ? await this.actualCredits(facts.createdAt, facts.modelName) : undefined;
      return {
        rel, jobId, resolution, adopted,
        ...(quoted !== undefined ? { estimated: quoted } : {}),
        ...(actual !== undefined ? { actual } : {}),
      };
    } finally {
      if (finalize) this.upgrading.delete(draft.jobId);
    }
  }

  /**
   * Edit one video: the source clip is mandatory and binds to the model's
   * video role; image/video references ride their arrays. Mirrors
   * `generateVideoClip`'s wait/save/record flow, but there is no start/end
   * frame pair and no duration (an edit keeps the source's timing).
   */
  async generateVideoEdit(
    p: Production,
    shot: ProductionShot,
    opts: VideoGenOptions,
    emit: ProviderEmit,
    sourceVideoPath: string,
    extraRefs?: { name: string; dataUrl: string }[]
  ): Promise<{ rel: string; jobId?: string; draft?: TakeDraft }> {
    if (!this.isAvailable()) {
      throw new Error("The Higgsfield CLI isn't installed (no `higgsfield` binary found), so videos can't be edited through it.");
    }
    if (isHiggsfieldWorkflowId(opts.model)) {
      throw new Error(`"${higgsfieldWorkflowName(opts.model)}" is a workflow, not a video model — run it through the workflow path instead. Nothing was submitted.`);
    }
    const sourceRel = sourceVideoPath?.trim();
    if (!sourceRel) throw new Error("The edit-video node needs a source video — pipe a clip in, pick a video reference, or generate a clip first.");

    let items: CliListItem[] = [];
    try {
      items = await this.listRaw("video");
    } catch {
      items = [];
    }

    // The source video leads the reference array (cited as @video1), then the
    // caller's extra refs, then any @[name] tags in the prompt.
    const refs: { name: string; dataUrl: string }[] = [
      HiggsfieldCliProvider.fileDataUrl(p, sourceRel, `Shot ${shot.number} source video`),
    ];
    refs.push(...(extraRefs ?? []));
    const { resolved, extras } = resolvePromptRefs(p, opts.prompt, refs.length, true, refs);
    refs.push(...extras);

    // Video references (including the source) upload at native resolution,
    // the same policy the generate path uses (see generateVideoClip).

    const modelId = await this.resolveVideoModel(opts.model, items, false);
    if (!modelId) throw new Error("The Higgsfield CLI listed no video models — sign in (Settings → Models & Providers → Accounts, or `higgsfield auth login`) and retry.");
    const detail = await this.modelDetail(modelId).catch(() => null);
    const roles = detail ? HiggsfieldCliProvider.roles(detail) : [];
    const accepts = (cands: string[]): boolean => !roles.length || roles.some((r) => cands.includes(r));

    // Genjutsu's vendor rules (verified via `model get`): exactly one
    // video (the source at refs[0]) and at least one image reference.
    // Fail before any upload/submit so a mis-wired node costs nothing.
    const genjutsuMode = genjutsuModeForModelId(modelId);
    if (genjutsuMode) {
      const extras = refs.slice(1);
      const extraVideo = extras.find((r) => /^data:video\//i.test(r.dataUrl));
      if (extraVideo) {
        throw new Error(`Genjutsu takes exactly one video (the source clip) — reference "${extraVideo.name}" is a video. Remove it and retry. Nothing was submitted.`);
      }
      const extraAudio = extras.find((r) => /^data:audio\//i.test(r.dataUrl));
      if (extraAudio) {
        throw new Error(`Genjutsu doesn't take audio references — "${extraAudio.name}" is audio. Remove it and retry. Nothing was submitted.`);
      }
      if (!extras.some((r) => /^data:image\//i.test(r.dataUrl))) {
        throw new Error("Genjutsu needs at least one image reference — wire an image into the prompt node's reference sockets or cite one with @[name]. Nothing was submitted.");
      }
    }

    const { paths, cleanup } = writeCliTempRefs(refs);
    const uploaded: (string | null)[] = [...paths];
    try {
      // Genjutsu prompts are optional (schema: string|null) — omit an
      // empty --prompt entirely instead of sending a blank one.
      const args = [modelId];
      const srcPath = paths[0];
      if (!srcPath) throw new Error("Couldn't load the source video.");
      if (accepts(["videoreferences", "video"])) args.push("--video-references", srcPath);
      else throw new Error(`"${modelId}" doesn't accept a video input — pick an edit-video model.`);

      refs.forEach((r, i) => {
        if (i === 0) return;
        const f = paths[i];
        if (!f) return;
        const isVideo = /^data:video\//i.test(r.dataUrl);
        const isAudio = /^data:audio\//i.test(r.dataUrl);
        if (isAudio) {
          if (accepts(["audioreferences", "audio"])) args.push("--audio-references", f);
          else throw new Error(`"${modelId}" doesn't accept audio references, so "${r.name}" can't be uploaded — pick an audio-capable model (e.g. Seedance 2.5) or remove the audio reference. Nothing was submitted.`);
        }
        else if (isVideo && accepts(["videoreferences", "video"])) args.push("--video-references", f);
        else if (!isVideo && accepts(["imagereferences", "image"])) args.push("--image-references", f);
        else {
          uploaded[i] = null;
          emit(`Reference "${r.name}" has nowhere to go on ${modelId} — continuing without it.`, "error");
        }
      });

      // Cite only after routing (same rule as generateVideoClip). The
      // pinned @[source] tag is no reference, so resolve/cite leave it
      // literal — it stands for the source clip (uploaded first above),
      // so it becomes "reference image 1" inline.
      const editedPrompt = citeSourceTag(citePrompt(resolved, refs, uploaded, styleRefNames(p)), uploaded);
      // Schema gate, same rule as generateVideoClip: no declared prompt
      // param means no --prompt at all; an optional prompt (Genjutsu,
      // sam_3_video) rides only when there is text to send.
      const editPromptParam = detail ? HiggsfieldCliProvider.param(detail, "prompt") : null;
      if (!detail || (editPromptParam && (editPromptParam.required === true || editedPrompt.trim().length > 0))) {
        args.splice(1, 0, "--prompt", editedPrompt);
      }

      if (detail && opts.params) {
        emitExtraParams(normalizeCliModelDetail(detail, null, modelId, null), opts.params, args);
      }

      // A length rides whenever the model declares a duration at all. An
      // open integer (Magi 2, Seedance: a duration with no list of values)
      // used to lose a pick here and come back at the vendor's 5s default.
      //  - A pick is sent as picked; a closed list is checked first.
      //  - No pick (0 = Auto) asks for the source clip's own length, as near
      //    as the model allows, when the caller measured it. Models that
      //    declare no duration (true edit models, Genjutsu, the utilities)
      //    keep the source's timing by themselves and are sent nothing.
      const pickedSec = Math.round(opts.durationSec) || 0;
      const durParam = detail ? HiggsfieldCliProvider.param(detail, "duration", "length", "seconds") : null;
      const sourceSec = Number(opts.sourceDurationSec) > 0 ? Number(opts.sourceDurationSec) : 0;
      const autoLength = pickedSec <= 0 && !!durParam && !genjutsuMode && sourceSec > 0;
      let durationSec = autoLength && durParam ? autoEditDuration(durParam, sourceSec) : pickedSec;
      if (durParam && durationSec > 0) {
        const nums = HiggsfieldCliProvider.numericOptions(durParam);
        if (nums.length && !nums.includes(durationSec)) {
          const sorted = [...new Set(nums)].sort((a, b) => a - b);
          throw new Error(`"${modelId}" doesn't support a ${durationSec}s clip (supports ${sorted.join(", ")}s).`);
        }
        args.push("--duration", String(durationSec));
      }
      if (autoLength) {
        emit(`Shot ${shot.number}: Auto length — asking for ${durationSec}s to match the source clip (${Math.round(sourceSec * 10) / 10}s).`, "info");
      }
      const resValues = detail ? (HiggsfieldCliProvider.param(detail, "resolution")?.values ?? []) : [];
      if (opts.resolution) {
        const match = resValues.length ? closestResolution(String(opts.resolution), resValues) : undefined;
        if (match) args.push("--resolution", match);
      }
      const aspects = detail ? HiggsfieldCliProvider.aspectRatios(detail) : [];
      const paramAspect = opts.params?.aspect_ratio;
      const wantAspect = resolveAspectRatio(typeof paramAspect === "string" ? paramAspect : undefined);
      if (aspects.includes(wantAspect)) args.push("--aspect_ratio", wantAspect);
      // Seedance 2.5 at 480p is always a draft (`applyDraftRule`), here too.
      const isDraft = applyDraftRule(modelId, args);
      // The arguments of the attempt that was sent (the Auto-length retry
      // below sends others): a draft's copy is taken from these.
      let sentArgs = args;
      const draftSubmitted = (): DraftSubmission | null => (isDraft ? draftSubmissionFromArgs(sentArgs) : null);

      // The receipt belongs to this job alone and travels only through
      // `opts.onPending`: reported once, when the vendor returns the job id,
      // and withdrawn (`null`) only when this job's clip was downloaded or
      // the vendor says it failed. A job that fails before it submits
      // reports nothing; the shot is never written.
      emit(`Shot ${shot.number}: submitting video-edit job via ${modelId} (Higgsfield CLI)${isDraft ? ", as a 480p draft" : ""}…`);
      let done: { buf: Buffer; ext: string; jobId: string };
      let editSubmitted = false;
      const editRec = (jobId: string, url?: string): PendingVideoGen => {
        const sub = draftSubmitted();
        return {
          historyId: jobId,
          ...(url ? { url } : {}),
          prompt: opts.prompt,
          model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
          resolution: opts.resolution || "",
          ...(durationSec > 0 ? { durationSec } : {}),
          ...(isDraft ? { draftJobId: jobId } : {}),
          ...(sub ? { draftSubmitted: sub } : {}),
          ...(opts.params && Object.keys(opts.params).length ? { params: { ...opts.params } } : {}),
          sourcePath: sourceRel,
          at: new Date().toISOString(),
        };
      };
      const submit = (argv: string[]) => {
        sentArgs = argv;
        return this.createAndWait(argv, true, VIDEO_WAIT_TIMEOUT_MS, (status) =>
          emit(`Shot ${shot.number}: video edit ${status.toLowerCase()}… still rendering.`, "info"),
          (jobId) => {
            editSubmitted = true;
            opts.onPending?.(editRec(jobId));
          }
        );
      };
      try {
        try {
          done = await submit(args);
        } catch (e) {
          // The vendor refused the Auto length before it took the job (its
          // limits are mostly unpublished): go once more with the limit it
          // names, else with no length, which is what Auto sent before.
          // Never after a job exists, and never for a length the user picked.
          const next = autoLength && !editSubmitted ? autoLengthFallback(e, durationSec) : undefined;
          if (next === undefined) throw e;
          emit(
            next === null
              ? `Shot ${shot.number}: ${modelId} can't make a ${durationSec}s clip — leaving the length to the model.`
              : `Shot ${shot.number}: ${modelId} can't make a ${durationSec}s clip — asking for ${next}s, the nearest it allows.`,
            "info"
          );
          durationSec = next ?? 0;
          done = await submit(withDurationArg(args, next));
        }
      } catch (e) {
        // Same contingency as the generate path — keep the job for a fetch.
        if (e instanceof HiggsfieldCliPendingError) {
          if (!editSubmitted) opts.onPending?.(editRec(e.jobId, e.url));
        } else if (editSubmitted && e instanceof GenerationFailedError) {
          opts.onPending?.(null, { failed: e.message });
        }
        throw e;
      }
      if (editSubmitted) opts.onPending?.(null);

      const safeExt = /^[a-z0-9]{2,4}$/i.test(done.ext) ? done.ext : "mp4";
      const rel = writeShotVideo(p, shot, done.buf, safeExt, "edit");

      // Best-effort submit-time credit quote (see the image path). An edit
      // keeps the source's timing, so no duration travels when the submit
      // sends none — the quote prices the same flag set.
      const credits = (await this.getGenerationCost({
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`, kind: "video",
        ...(opts.resolution ? { resolution: opts.resolution } : {}),
        ...(durationSec > 0 ? { durationSec } : {}),
        aspectRatio: wantAspect,
        ...(opts.params && Object.keys(opts.params).length ? { params: { ...opts.params } } : {}),
      })) ?? undefined;
      this.fireGeneration({
        kind: "video",
        model: `${HIGGSFIELD_CLI_ID_PREFIX}${modelId}`,
        resolution: opts.resolution || "",
        durationSec: durationSec || undefined,
        credits,
        at: Date.now(),
        productionId: p.meta.id,
        shotId: shot.id,
      });

      const draft = isDraft ? await this.draftOf(done.jobId, draftSubmitted(), credits) : undefined;
      return { rel, jobId: done.jobId, ...(draft ? { draft } : {}) };
    } finally {
      cleanup();
    }
  }
}

/** Thrown when a CLI wait cap passes with the job still rendering, or when a
 *  finished job's result URL couldn't be downloaded. The work is NOT dead — it
 *  keeps rendering (or stays published) server-side — so callers record the
 *  jobId (and URL) as pending and reclaim it with `generate get`/a re-fetch
 *  later. */
export class HiggsfieldCliPendingError extends Error {
  constructor(readonly jobId: string, readonly url?: string) {
    super(`Higgsfield generation timed out (${jobId.slice(0, 8)}…).`);
    this.name = "HiggsfieldCliPendingError";
  }
}

/**
 * Translate the vendor's opaque draft rejection into an actionable error.
 * Seedance 2.5's schema advertises `draft`, but the API answers
 * `Error: Not found` for `draft: true` where Draft Mode isn't enabled for
 * the account (it has been region-restricted), in every mode and media
 * combination, while the identical request without `draft` succeeds. Since
 * 480p on this model is always sent as a draft, the way out is another
 * resolution. Returns null when the error isn't that rejection, so genuine
 * failures pass through untouched.
 */
export function draftUnavailableError(e: unknown, modelId: string): Error | null {
  if (e instanceof HiggsfieldCliPendingError) return null;
  const msg = e instanceof Error ? e.message : String(e);
  if (!/not found/i.test(msg)) return null;
  return new Error(
    `Higgsfield rejected the ${modelId} 480p draft ("Not found"): draft mode isn't available for this account or region. No job was made. Pick 720p or higher to generate with this model.`
  );
}

/** The CLI transport status for Settings (binary, version, auth). Read-only:
 *  `version` never needs auth; `account status` proves the login. */
export interface HiggsfieldCliStatusInfo {
  binary: string | null;
  version: string | null;
  authenticated: boolean;
  account: string | null;
  /** The subscription plan, when the reply names one. */
  plan?: string | null;
  /** The credit balance, when the reply gives one. */
  credits?: number | null;
  /** Signed in, but the account belongs to a workspace and none is chosen: nothing but the model list works yet. */
  needsWorkspace?: boolean;
  /** The account's workspaces, read when one has to be chosen. */
  workspaces?: HiggsfieldCliWorkspace[];
}

/** One of the account's billing workspaces (`workspace list --json`). */
export interface HiggsfieldCliWorkspace {
  id: string;
  name: string | null;
  plan: string | null;
  credits: number | null;
  selected: boolean;
}

/**
 * What Higgsfield answers (exit 3, on stderr) to every account-scoped command of an account that belongs to a
 * workspace and has none chosen: `account status`, `generate cost`, `generate list`, `account transactions`. The
 * sign-in is good; only `model list` works until `workspace set <id>` (probed 2026-12-08, higgsfield 1.1.25).
 */
export const HIGGSFIELD_WORKSPACE_REQUIRED = /workspace_membership_required|no workspace selected/i;

/** `workspace list --json`: `[{ id, name, plan_type, credits, is_selected, user_role }]`. */
export function parseHiggsfieldWorkspaces(stdout: string): HiggsfieldCliWorkspace[] {
  return (parseJsonLooseArray(stdout) ?? []).flatMap((w) => {
    if (!w || typeof w !== "object") return [];
    const o = w as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    if (!id) return [];
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
    return [{ id, name: text(o.name), plan: text(o.plan_type) ?? text(o.plan), credits: typeof o.credits === "number" && Number.isFinite(o.credits) ? o.credits : null, selected: o.is_selected === true }];
  });
}

export async function getHiggsfieldCliStatus(binary: string | null, run?: CliRun): Promise<HiggsfieldCliStatusInfo> {
  if (!binary) return { binary: null, version: null, authenticated: false, account: null };
  const runCli = run ?? defaultCliRun(binary);
  let version: string | null = null;
  try {
    const v = await runCli(["version"], { timeoutMs: 15_000 });
    if (v.code === 0) version = v.stdout.trim().split(/\r?\n/)[0]?.slice(0, 120) || null;
  } catch { /* leave null */ }
  try {
    const a = await runCli(["account", "status", "--json", "--no-color"], { timeoutMs: 30_000 });
    if (a.code === 0) {
      const obj = parseJsonLooseObject(a.stdout);
      const account = obj
        ? strField(obj as Record<string, unknown>, "email", "account", "user") || null
        : null;
      const found = accountFromJson(obj);
      return { binary, version, authenticated: true, account, plan: found.plan ?? null, credits: found.credits ?? null };
    }
    if (HIGGSFIELD_WORKSPACE_REQUIRED.test(`${a.stderr}\n${a.stdout}`)) {
      // Signed in: which workspaces it can choose from (none listed still says "choose one", with the CLI command).
      const w = await runCli(["workspace", "list", "--json", "--no-color"], { timeoutMs: 30_000 }).catch(() => null);
      const workspaces = w?.code === 0 ? parseHiggsfieldWorkspaces(w.stdout) : [];
      return { binary, version, authenticated: true, account: null, plan: null, credits: null, needsWorkspace: true, workspaces };
    }
  } catch { /* not authenticated */ }
  return { binary, version, authenticated: false, account: null };
}

/** Choose the account's billing workspace (`workspace set <id>`); throws the CLI's own words when it refuses. */
export async function setHiggsfieldCliWorkspace(binary: string, id: string, run?: CliRun): Promise<void> {
  const r = await (run ?? defaultCliRun(binary))(["workspace", "set", id, "--no-color"], { timeoutMs: 30_000 });
  if (r.code !== 0) throw new Error(`Higgsfield did not select that workspace: ${(r.stderr.trim() || r.stdout.trim() || `exit code ${r.code}`).replace(/^Error:\s*/, "").slice(0, 300)}`);
}

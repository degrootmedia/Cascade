/**
 * Team settings: one small file the team's admin publishes beside Cascade's
 * updates (`team.json`). Cascade reads it at start and every few hours.
 *
 * It carries two kinds of thing:
 *  - `defaults`: applied once each time the team changes them. The user may
 *    then choose otherwise, and that choice is kept.
 *  - `locked`: always in force. The user's own values stay in their settings
 *    file, but are not used while the team's are there.
 *
 * Nothing else is read from it: no keys, no sign-ins, no programs to run.
 * Publisher writes the file (`src/team.js` there); the two must agree on the
 * names below.
 */
import { normalizeModelSurfaces, type ModelParamDefaultValue, type ModelSurface } from "./ipc.js";
import { cleanDefaultMediaModels, type DefaultMediaModels } from "./default-models.js";

/** The only shape this version reads. A file of another format is left alone. */
export const TEAM_FORMAT = 1;
/** The file's name, in the storage and in Cascade's own folder (the last good copy). */
export const TEAM_FILE = "team.json";
/** Publisher puts this file in Cascade's own folder on the computer that makes
 *  the team's settings. Where it is, nothing of the team's applies. */
export const TEAM_MAKER_FILE = "team-maker.json";
/** A team file larger than this is not read. */
export const TEAM_MAX_BYTES = 1_000_000;
/** The most chat models one provider's list may name: what Cascade records of a
 *  provider's own list, and so the most the team can allow. Publisher refuses a longer one. */
export const TEAM_MAX_MODELS = 2000;

const MAX_IDS = 500;
const MAX_ENTRIES = 5000;
const MAX_KEY = 512;

export interface TeamDefaults {
  /** The LLM API provider to start on (an id from shared/providers.ts). */
  provider?: string;
  /** The chat model to start on, per provider id. */
  models?: Record<string, string>;
  /** The image and video model each generator starts on, per media provider
   *  (Settings → Default Models; see shared/default-models.ts). */
  mediaModels?: DefaultMediaModels;
}

export interface TeamLocked {
  /** The chat models a provider may use, per provider id. A provider that is not named may use any. */
  llmModels?: Record<string, string[]>;
  hiddenMediaModels?: string[];
  mediaModelOrder?: string[];
  modelKindOverrides?: Record<string, "image" | "video">;
  modelSurfaces?: Record<string, ModelSurface[]>;
  modelOptionExposure?: Record<string, "core" | "advanced" | "hidden">;
  modelParamDefaults?: Record<string, ModelParamDefaultValue>;
}

export interface TeamSettings {
  format: typeof TEAM_FORMAT;
  /** When the admin published it (ISO). A copy older than the one already here is not taken. */
  published: string;
  defaults: TeamDefaults;
  locked: TeamLocked;
}

/** What the renderer is told about the team's settings. */
export interface TeamView {
  /** When the settings now in force were published; null when there are none. */
  published: string | null;
  /** The team decides which image and video models are offered and how: the Model Customizer cannot change them here. */
  locked: boolean;
  /** The providers whose chat models the team has chosen (provider ids). */
  lockedLlm: string[];
  /** This computer makes the team's settings, so none of them apply here. */
  makesHere: boolean;
}

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
/** A usable map key. `__proto__` would change the map itself. */
const okKey = (k: string): boolean => k.length > 0 && k.length <= MAX_KEY && !k.includes("\0") && k !== "__proto__";

/** Trimmed, non-empty ids, each once, in order. */
export function cleanIdList(ids: unknown, max = MAX_IDS): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of Array.isArray(ids) ? ids : []) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  return clean.slice(0, max);
}

/** Model id → "image" | "video"; anything else is dropped. */
export function cleanKindOverrides(map: unknown): Record<string, "image" | "video"> {
  const clean: Record<string, "image" | "video"> = {};
  for (const [rawId, kind] of Object.entries(isRecord(map) ? map : {})) {
    const id = rawId.trim();
    if (!okKey(id) || (kind !== "image" && kind !== "video")) continue;
    if (Object.keys(clean).length >= MAX_IDS) break;
    clean[id] = kind;
  }
  return clean;
}

/** Model id → the pickers that offer it; a model with none is left out (= every picker). */
export function cleanSurfaceMap(map: unknown): Record<string, ModelSurface[]> {
  const clean: Record<string, ModelSurface[]> = {};
  for (const [id, list] of Object.entries(isRecord(map) ? map : {})) {
    if (!okKey(id)) continue;
    const surfaces = normalizeModelSurfaces(list);
    if (surfaces.length) clean[id] = surfaces;
  }
  return clean;
}

/** One parameter default as the options form edits it; null for blank or unrecognized. */
export function cleanParamDefault(value: unknown): ModelParamDefaultValue | null {
  if (typeof value === "string") {
    const t = value.trim();
    return t ? t : null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => String(v)).filter((s) => s.length > 0).slice(0, 200);
    return items.length ? items : null;
  }
  return null;
}

function cleanPlacements(map: Rec): Record<string, "core" | "advanced" | "hidden"> {
  const clean: Record<string, "core" | "advanced" | "hidden"> = {};
  for (const [rawKey, placement] of Object.entries(map)) {
    const key = rawKey.trim();
    if (!okKey(key) || (placement !== "core" && placement !== "advanced" && placement !== "hidden")) continue;
    if (Object.keys(clean).length >= MAX_ENTRIES) break;
    clean[key] = placement;
  }
  return clean;
}

function cleanParamDefaults(map: Rec): Record<string, ModelParamDefaultValue> {
  const clean: Record<string, ModelParamDefaultValue> = {};
  for (const [rawKey, raw] of Object.entries(map)) {
    const key = rawKey.trim();
    const value = cleanParamDefault(raw);
    if (!okKey(key) || value === null) continue;
    if (Object.keys(clean).length >= MAX_ENTRIES) break;
    clean[key] = value;
  }
  return clean;
}

/**
 * Provider id → the models it may use. Null when a provider is named without a
 * usable list (not a list, empty, or too long): reading that as "any model"
 * would lift the team's rule, so the whole file is refused instead.
 */
function cleanLlmModels(map: Rec): Record<string, string[]> | null {
  const clean: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(map)) {
    if (!okKey(id) || !Array.isArray(list) || list.length > TEAM_MAX_MODELS) return null;
    const models = cleanIdList(list, TEAM_MAX_MODELS);
    if (!models.length) return null;
    clean[id] = models;
  }
  return clean;
}

function cleanDefaults(raw: Rec): TeamDefaults | null {
  const out: TeamDefaults = {};
  if ("provider" in raw) {
    if (typeof raw.provider !== "string") return null;
    if (okKey(raw.provider.trim())) out.provider = raw.provider.trim();
  }
  if ("models" in raw) {
    if (!isRecord(raw.models)) return null;
    const models: Record<string, string> = {};
    for (const [id, model] of Object.entries(raw.models)) {
      if (okKey(id) && typeof model === "string" && okKey(model.trim())) models[id] = model.trim();
    }
    out.models = models;
  }
  if ("mediaModels" in raw) {
    if (!isRecord(raw.mediaModels)) return null;
    out.mediaModels = cleanDefaultMediaModels(raw.mediaModels);
  }
  return out;
}

/** Which container each locked key must be; a key of the wrong kind makes the whole file unusable. */
const LOCKED: { [K in keyof TeamLocked]-?: { list: boolean; clean: (v: never) => TeamLocked[K] | null } } = {
  llmModels: { list: false, clean: cleanLlmModels },
  hiddenMediaModels: { list: true, clean: (v: unknown[]) => cleanIdList(v) },
  mediaModelOrder: { list: true, clean: (v: unknown[]) => cleanIdList(v) },
  modelKindOverrides: { list: false, clean: (v: Rec) => cleanKindOverrides(v) },
  modelSurfaces: { list: false, clean: (v: Rec) => cleanSurfaceMap(v) },
  modelOptionExposure: { list: false, clean: cleanPlacements },
  modelParamDefaults: { list: false, clean: cleanParamDefaults },
};

function cleanLocked(raw: Rec): TeamLocked | null {
  const out: Rec = {};
  for (const [key, { list, clean }] of Object.entries(LOCKED)) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (list ? !Array.isArray(value) : !isRecord(value)) return null;
    const cleaned = (clean as (v: unknown) => unknown)(value);
    if (cleaned === null) return null;
    out[key] = cleaned;
  }
  return out as TeamLocked;
}

/**
 * Read a team file. Null when it is not one this version can use: then the
 * copy already here stays in force. A key that is there but of the wrong kind
 * refuses the whole file, so a half-broken file is never half applied; inside
 * a list or a map, a bad entry is dropped the way the app's own settings drop it.
 */
export function parseTeamSettings(text: string): TeamSettings | null {
  if (typeof text !== "string" || text.length > TEAM_MAX_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.format !== TEAM_FORMAT) return null;
  if (typeof raw.published !== "string" || Number.isNaN(Date.parse(raw.published))) return null;
  const defaults = "defaults" in raw ? (isRecord(raw.defaults) ? cleanDefaults(raw.defaults) : null) : {};
  const locked = "locked" in raw ? (isRecord(raw.locked) ? cleanLocked(raw.locked) : null) : {};
  if (!defaults || !locked) return null;
  return { format: TEAM_FORMAT, published: new Date(raw.published).toISOString(), defaults, locked };
}

/** Whether the team has locked the image and video models (which are offered, and how). */
export function locksMedia(team: TeamSettings | null): boolean {
  return !!team && Object.keys(team.locked).some((key) => key !== "llmModels");
}

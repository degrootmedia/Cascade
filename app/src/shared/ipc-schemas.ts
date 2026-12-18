/**
 * Runtime IPC payload validation (main side). TypeScript types are erased at
 * runtime, so a compromised or buggy renderer can send any shape over
 * `ipcRenderer.invoke` — these validators run before the handler does.
 *
 * Each entry maps a channel to a function that checks the raw arg array and
 * throws on invalid payloads. Channels without an entry get a generic
 * NUL-byte / length guard via `validateIpcArgs`.
 */

import { isProductionRelative, SUITE_ENTRY_ID, type SuiteSessionState } from "./ipc/suite.js";
import { normalizeCanvasBusy } from "./ipc/window.js";
import { normalizeGraphSource } from "./ipc/camera-grid.js";
import { isGraphShotPatchField } from "./graph/shot-patch.js";
import { SHOT_ID_RE, STORYBOARD_LIMITS } from "./mograph/storyboard.js";
import { REFINE_GOAL_MAX } from "./refine/types.js";

function isString(v: unknown): v is string {
  return typeof v === "string";
}

function checkPathString(v: unknown, what: string, max = 4096): string {
  if (!isString(v) || v.length === 0 || v.length > max) {
    throw new Error(`IPC validation: ${what} must be a string of 1..${max} chars`);
  }
  if (v.includes("\0")) throw new Error(`IPC validation: ${what} contains a NUL byte`);
  return v;
}

function checkOptionalPathString(v: unknown, what: string, max = 4096): string | null {
  if (v === null || v === undefined) return null;
  return checkPathString(v, what, max);
}

/** An optional undo-history commit hint (Item 2 granularity): a small
 *  flat object — a short coalesce key, an optional merge window, and
 *  boolean flags. Anything else is rejected so a buggy renderer cannot
 *  smuggle arbitrary payloads through the trailing meta argument. */
function checkOptionalHistoryMeta(v: unknown): void {
  if (v === null || v === undefined) return;
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new Error("IPC validation: history meta must be an object");
  }
  const m = v as Record<string, unknown>;
  for (const k of Object.keys(m)) {
    if (!["coalesceKey", "coalesceMs", "coalesceEnd", "forceStep", "suppress"].includes(k)) {
      throw new Error(`IPC validation: history meta field not allowed: ${k}`);
    }
  }
  if (m.coalesceKey !== undefined && (typeof m.coalesceKey !== "string" || m.coalesceKey.length === 0 || m.coalesceKey.length > 128)) {
    throw new Error("IPC validation: history meta coalesceKey must be a string of 1..128 chars");
  }
  if (m.coalesceMs !== undefined && (typeof m.coalesceMs !== "number" || !Number.isFinite(m.coalesceMs) || m.coalesceMs < 0 || m.coalesceMs > 3600000)) {
    throw new Error("IPC validation: history meta coalesceMs must be a finite number in 0..3600000");
  }
  for (const k of ["coalesceEnd", "forceStep", "suppress"] as const) {
    if (m[k] !== undefined && typeof m[k] !== "boolean") {
      throw new Error(`IPC validation: history meta ${k} must be a boolean`);
    }
  }
  // `suppress` is main-internal (a restore write); a renderer asking for
  // it would silently punch a hole in history — reject it at the border.
  if (m.suppress === true) throw new Error("IPC validation: history meta suppress is not renderer-settable");
}

/** An optional caller-supplied base revision for structural commands. */
function checkOptionalRev(v: unknown): void {
  if (v === null || v === undefined) return;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error("IPC validation: baseRev must be a finite number");
  }
}

/** Generic guard applied to every channel: no NUL bytes in strings. */
function checkNoNul(v: unknown, depth = 0): void {
  if (depth > 10) return;
  if (typeof v === "string" && v.includes("\0")) {
    throw new Error("IPC validation: payload contains a NUL byte");
  }
  if (Array.isArray(v)) {
    for (const item of v) checkNoNul(item, depth + 1);
    return;
  }
  if (v && typeof v === "object") {
    for (const item of Object.values(v as Record<string, unknown>)) checkNoNul(item, depth + 1);
  }
}

/** A Mograph video or version id: the document store's `<time>-<random>` form, never a path. */
function checkMographId(v: unknown, what = "mograph id"): void {
  if (!isString(v) || !/^[a-z0-9]{1,24}-[a-z0-9]{1,24}$/.test(v)) throw new Error(`IPC validation: ${what} is not valid`);
}
function checkText(v: unknown, what: string, max: number, min = 0): void {
  if (!isString(v) || v.length < min || v.length > max) throw new Error(`IPC validation: ${what} must be a string of ${min}..${max} chars`);
}
const mographIdOnly = (args: unknown[]): void => checkMographId(args[0]);
/** A storyboard revision number. */
function checkStoryboardRev(v: unknown): void {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new Error("IPC validation: storyboard revision must be a whole number from 1");
}
/** The storyboard actions take exactly their arguments, nothing optional. */
function checkArgCount(args: unknown[], n: number, what: string): void {
  if (args.length !== n) throw new Error(`IPC validation: ${what} takes ${n} argument${n === 1 ? "" : "s"}`);
}

/** A list of ids (reference ids, Trash item ids): short strings, a bounded count. */
function checkIdList(v: unknown, what: string): void {
  if (!Array.isArray(v) || v.length > 5000) throw new Error(`IPC validation: ${what} must be a list of at most 5000 ids`);
  for (const id of v) checkPathString(id, what, 256);
}

/** A refinement loop's candidate ("c0", "c3"). */
function checkCandidateId(v: unknown): void {
  if (!isString(v) || !/^c\d{1,3}$/.test(v)) throw new Error("IPC validation: candidate id is not valid");
}
/** A learned constraint's or a suggestion's id: letters and digits only. */
function checkShortId(v: unknown, what: string): void {
  if (!isString(v) || !/^[a-z0-9]{1,40}$/i.test(v)) throw new Error(`IPC validation: ${what} is not valid`);
}
const REFINE_BACKENDS = new Set(["forma", "blender", "mograph"]);
function checkRefineBackend(v: unknown): void {
  if (!isString(v) || !REFINE_BACKENDS.has(v)) throw new Error("IPC validation: refinement backend is not valid");
}
/** Limits are cleaned by normalizeLimits in main; here: a plain object of numbers, booleans and short strings. */
function checkLimitsShape(v: unknown): void {
  if (v === undefined || v === null) return;
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("IPC validation: limits must be an object");
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k.length > 40 || !(typeof x === "number" || typeof x === "boolean" || (typeof x === "string" && x.length <= 20))) throw new Error("IPC validation: a limit is not valid");
  }
}
function checkRefineRequest(v: unknown, start: boolean): void {
  if (!v || typeof v !== "object") throw new Error("IPC validation: refinement request must be an object");
  const r = v as Record<string, unknown>;
  checkMographId(r.productionId, "production id");
  checkRefineBackend(r.backend);
  checkLimitsShape(r.limits);
  if (r.judgeModel !== undefined) checkText(r.judgeModel, "judge model", 200);
  if (r.goalPictures !== undefined && (typeof r.goalPictures !== "number" || !Number.isInteger(r.goalPictures) || r.goalPictures < 0 || r.goalPictures > REFINE_GOAL_MAX)) throw new Error("IPC validation: goal pictures must be a count");
  if (!start) return;
  checkText(r.brief, "brief", 20_000, 1);
  // Goal pictures: a reference by name, or a picture by its path inside the production's folder (main checks the file).
  if (r.goal !== undefined) {
    if (!Array.isArray(r.goal) || r.goal.length > REFINE_GOAL_MAX) throw new Error(`IPC validation: at most ${REFINE_GOAL_MAX} goal pictures`);
    for (const g of r.goal as unknown[]) {
      const p = (g && typeof g === "object" ? g : {}) as Record<string, unknown>;
      checkText(p.name, "goal picture name", 300, 1);
      if (p.path !== undefined && !(isString(p.path) && p.path.length <= 1000 && isProductionRelative(p.path))) throw new Error("IPC validation: a goal picture's path must be inside the production");
    }
  }
  const s = r.subject as Record<string, unknown> | undefined;
  if (!s || typeof s !== "object") throw new Error("IPC validation: refinement subject must be an object");
  checkText(s.id, "subject id", 500, 1);
  // A subject id names a gallery model, a video or the Blender scene: never a path.
  if (/[\\/:*?"<>|\0]|^\.\.?$/.test(s.id as string)) throw new Error("IPC validation: subject id is not valid");
  checkText(s.label, "subject label", 500, 1);
  if (s.detail !== undefined && (typeof s.detail !== "object" || s.detail === null || Object.values(s.detail).some((x) => typeof x !== "string" || x.length > 2000))) throw new Error("IPC validation: subject detail is not valid");
}
const refineLoopOnly = (args: unknown[]): void => checkMographId(args[0], "loop id");

const validators: Record<string, (args: unknown[]) => void> = {
  // Refinement loops: a loop id is the document store's `<time>-<random>` form, like a Mograph video's.
  "refine:list": (args) => checkMographId(args[0], "production id"),
  "refine:get": refineLoopOnly,
  "refine:estimate": (args) => checkRefineRequest(args[0], false),
  "refine:start": (args) => checkRefineRequest(args[0], true),
  "refine:stop": refineLoopOnly,
  "refine:approvePass": refineLoopOnly,
  "refine:resolveHeld": (args) => {
    checkMographId(args[0], "loop id");
    if (typeof args[1] !== "boolean") throw new Error("IPC validation: use must be true or false");
  },
  "refine:resume": refineLoopOnly,
  "refine:restore": (args) => {
    checkMographId(args[0], "loop id");
    checkCandidateId(args[1]);
  },
  "refine:accept": (args) => {
    checkMographId(args[0], "loop id");
    checkCandidateId(args[1]);
    if (args[2] !== "replace" && args[2] !== "new") throw new Error("IPC validation: accept must be replace or new");
  },
  "refine:continue": (args) => {
    checkMographId(args[0], "loop id");
    checkLimitsShape(args[1]);
    if (args[2] !== undefined) checkText(args[2], "brief", 20_000);
    if (args[3] !== undefined) checkCandidateId(args[3]);
  },
  "refine:saveSuggestion": (args) => {
    checkMographId(args[0], "loop id");
    checkShortId(args[1], "suggestion id");
    if (args[2] !== undefined) checkText(args[2], "rule", 2000, 1);
  },
  "refine:dismissSuggestion": (args) => {
    checkMographId(args[0], "loop id");
    checkShortId(args[1], "suggestion id");
  },
  "refine:updateConstraint": (args) => {
    checkShortId(args[0], "rule id");
    const p = args[1] as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object") throw new Error("IPC validation: the change must be an object");
    if (p.text !== undefined) checkText(p.text, "rule", 2000, 1);
    if (p.active !== undefined && typeof p.active !== "boolean") throw new Error("IPC validation: active must be true or false");
    if (p.backends !== undefined && (!Array.isArray(p.backends) || p.backends.some((b) => !REFINE_BACKENDS.has(b as string)))) throw new Error("IPC validation: backends are not valid");
  },
  "refine:deleteConstraint": (args) => checkShortId(args[0], "rule id"),
  "refine:setConstraintScope": (args) => {
    checkShortId(args[0], "rule id");
    if (args[1] !== "project" && args[1] !== "all") throw new Error("IPC validation: scope must be project or all");
  },
  // A video belongs to a production (an id of the same store form).
  "mograph:list": (args) => checkMographId(args[0], "production id"),
  // The 3D Suite's channels name the production whose suite asks (its gallery and chat).
  "model3d:open": (args) => checkMographId(args[0], "production id"),
  "model3d:send": (args) => checkMographId(args[0], "production id"),
  "model3d:clear": (args) => checkMographId(args[0], "production id"),
  "model3d:reveal": (args) => checkMographId(args[0], "production id"),
  "model3d:openFolder": (args) => checkMographId(args[0], "production id"),
  "model3d:setMode": (args) => checkMographId(args[0], "production id"),
  "model3d:rename": (args) => {
    checkArgCount(args, 3, "model3d rename");
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
    checkText(args[2], "model name", 200, 1);
  },
  "model3d:delete": (args) => {
    checkArgCount(args, 2, "model3d delete");
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
  },
  "model3d:saveAsReference": (args) => {
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
    if (args[2] !== undefined) checkText(args[2], "reference name", 200, 1);
    if (args[3] !== undefined) checkText(args[3], "reference category", 200);
  },
  "model3d:toMograph": (args) => {
    checkMographId(args[0], "production id");
    checkMographId(args[1]);
  },
  "model3d:models": (args) => checkMographId(args[0], "production id"),
  "model3d:texturing": (args) => {
    checkArgCount(args, 2, "model3d texturing");
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
  },
  "model3d:addUvs": (args) => {
    checkArgCount(args, 2, "model3d add UVs");
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
  },
  "model3d:asked": (args) => {
    checkArgCount(args, 2, "model3d asked");
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
  },
  "model3d:savePreview": (args) => {
    checkArgCount(args, 5, "model3d save picture");
    checkMographId(args[0], "production id");
    checkText(args[1], "model name", 200, 1);
    if (!(args[2] instanceof ArrayBuffer) || args[2].byteLength === 0 || args[2].byteLength > 20_000_000) throw new Error("IPC validation: the picture must be 1 byte to 20 MB of raw bytes");
    if (args[3] !== "png" && args[3] !== "webp" && args[3] !== "jpg") throw new Error("IPC validation: the picture's format is png, webp or jpg");
    if (typeof args[4] !== "number" || !Number.isFinite(args[4])) throw new Error("IPC validation: the model file's time must be a number");
  },
  "mograph:create": (args) => {
    checkMographId(args[0], "production id");
    if (args[1] !== undefined && args[1] !== null) checkText(args[1], "mograph title", 120);
  },
  "mograph:open": mographIdOnly,
  "mograph:delete": mographIdOnly,
  "mograph:stop": mographIdOnly,
  "mograph:addAssets": mographIdOnly,
  "mograph:export": (args) => {
    checkMographId(args[0]);
    if (args[1] !== undefined && args[1] !== "final" && args[1] !== "draft") throw new Error("The export quality is \"final\" or \"draft\".");
  },
  "mograph:cancelExport": mographIdOnly,
  "mograph:removeVoiceover": mographIdOnly,
  "mograph:rename": (args) => {
    checkMographId(args[0]);
    checkText(args[1], "mograph title", 120, 1);
  },
  "mograph:productionMedia": mographIdOnly,
  "mograph:addFromProduction": (args) => {
    checkMographId(args[0]);
    checkText(args[1], "production file key", 200, 1);
  },
  "mograph:setUseBrand": (args) => {
    checkMographId(args[0]);
    if (typeof args[1] !== "boolean") throw new Error("IPC validation: use brand must be true or false");
  },
  "mograph:send": (args) => {
    checkMographId(args[0]);
    checkText(args[1], "mograph message", 100_000, 1);
  },
  "mograph:saveSpec": (args) => {
    checkMographId(args[0]);
    if (typeof args[1] !== "number" || !Number.isInteger(args[1]) || args[1] < 0) throw new Error("IPC validation: mograph rev must be a whole number");
    // The spec's contents are checked by validateSpec in the handler; here only that it is a document.
    if (!args[2] || typeof args[2] !== "object" || Array.isArray(args[2])) throw new Error("IPC validation: mograph spec must be an object");
  },
  "mograph:saveVersion": (args) => {
    checkMographId(args[0]);
    checkText(args[1], "version label", 80);
  },
  "mograph:getVersion": (args) => {
    checkMographId(args[0]);
    checkMographId(args[1], "version id");
  },
  "mograph:revert": (args) => {
    checkMographId(args[0]);
    checkMographId(args[1], "version id");
  },
  "mograph:approveStoryboard": (args) => {
    checkArgCount(args, 2, "approving a storyboard");
    checkMographId(args[0]);
    checkStoryboardRev(args[1]);
  },
  "mograph:reorderStoryboard": (args) => {
    checkArgCount(args, 3, "reordering a storyboard");
    checkMographId(args[0]);
    checkStoryboardRev(args[1]);
    const order = args[2];
    // Main also checks that the order names every shot of that revision once.
    if (!Array.isArray(order) || order.length < 1 || order.length > STORYBOARD_LIMITS.maxShots || order.some((id) => !isString(id) || !SHOT_ID_RE.test(id)) || new Set(order).size !== order.length) {
      throw new Error(`IPC validation: storyboard order must be 1..${STORYBOARD_LIMITS.maxShots} different shot ids`);
    }
  },
  "mograph:discardStoryboardChange": (args) => {
    checkArgCount(args, 1, "discarding a storyboard change");
    checkMographId(args[0]);
  },
  "mograph:addAssetData": (args) => {
    checkMographId(args[0]);
    checkText(args[1], "asset name", 200, 1);
    if (!isString(args[2]) || args[2].length > 40_000_000 || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(args[2])) throw new Error("IPC validation: asset must be a PNG, JPEG, WebP or GIF data URL under 30 MB");
  },
  "mograph:deleteAsset": (args) => {
    checkMographId(args[0]);
    if (!isString(args[1]) || !/^assets\/[A-Za-z0-9 _.()-]{1,200}$/.test(args[1])) throw new Error("IPC validation: asset path is not valid");
  },
  "mograph:exportFrame": (args) => {
    checkMographId(args[0]);
    if (typeof args[1] !== "number" || !Number.isFinite(args[1]) || args[1] < 0 || args[1] > 3_600_000) throw new Error("IPC validation: frame time is not valid");
  },
  "mograph:revealExport": (args) => {
    checkMographId(args[0]);
    if (!isString(args[1]) || !/^[A-Za-z0-9 _.()-]{1,200}\.(mp4|png)$/.test(args[1])) throw new Error("IPC validation: export file name is not valid");
  },
  "mograph:useInStoryboard": (args) => {
    checkArgCount(args, 3, "useInStoryboard");
    checkMographId(args[0]);
    if (!isString(args[1]) || !/^[A-Za-z0-9 _.()-]{1,200}\.mp4$/.test(args[1])) throw new Error("IPC validation: export file name is not valid");
    checkPathString(args[2], "shotId", 256);
  },
  "mograph:deleteExport": (args) => {
    checkArgCount(args, 2, "deleteExport");
    checkMographId(args[0]);
    if (!isString(args[1]) || !/^[A-Za-z0-9 _.()-]{1,200}\.mp4$/.test(args[1])) throw new Error("IPC validation: export file name is not valid");
  },
  "mograph:setTtsKey": (args) => {
    if (args[0] !== null) checkText(args[0], "voice service key", 400, 1);
  },
  "mograph:voiceover": (args) => {
    checkMographId(args[0]);
    if (!isString(args[1]) || !/^[A-Za-z0-9]{8,64}$/.test(args[1])) throw new Error("IPC validation: voice id is not valid");
  },
  "settings:setExternalEditor": (args) => {
    checkOptionalPathString(args[0], "externalEditor");
  },
  "settings:setAudioEditor": (args) => {
    checkOptionalPathString(args[0], "audioEditor");
  },
  "settings:setPromptTemplates": (args) => {
    const o = args[0];
    if (!o || typeof o !== "object" || Array.isArray(o)) {
      throw new Error("IPC validation: prompt templates must be an object");
    }
    for (const [key, value] of Object.entries(o as Record<string, unknown>)) {
      if (typeof key !== "string" || key.length === 0 || key.length > 64) {
        throw new Error("IPC validation: prompt template key must be 1..64 chars");
      }
      if (typeof value !== "string" || value.length > 20000) {
        throw new Error("IPC validation: prompt template value must be a string (max 20000 chars)");
      }
    }
  },
  "settings:setHiddenLlmModels": (args) => {
    const list = args[0];
    if (!Array.isArray(list) || list.length > 500) {
      throw new Error("IPC validation: hidden LLM models must be an array (max 500)");
    }
    for (const id of list) {
      if (typeof id !== "string" || id.length > 512 || id.includes("\0")) {
        throw new Error("IPC validation: hidden LLM model id must be a string (max 512 chars)");
      }
    }
  },
  "settings:setPromptSnippets": (args) => {
    const list = args[0];
    if (!Array.isArray(list) || list.length > 500) {
      throw new Error("IPC validation: prompt snippets must be an array (max 500)");
    }
    for (const entry of list) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("IPC validation: prompt snippet must be an object");
      }
      const e = entry as Record<string, unknown>;
      if (typeof e.id !== "string" || e.id.length === 0 || e.id.length > 64) {
        throw new Error("IPC validation: prompt snippet id must be 1..64 chars");
      }
      if (typeof e.name !== "string" || e.name.length === 0 || e.name.length > 120) {
        throw new Error("IPC validation: prompt snippet name must be 1..120 chars");
      }
      if (typeof e.category !== "string" || e.category.length > 80) {
        throw new Error("IPC validation: prompt snippet category must be a string (max 80 chars)");
      }
      if (typeof e.body !== "string" || e.body.length === 0 || e.body.length > 20000) {
        throw new Error("IPC validation: prompt snippet body must be 1..20000 chars");
      }
    }
  },
  "settings:setMaxIterations": (args) => {
    if (typeof args[0] !== "number" || !Number.isFinite(args[0])) {
      throw new Error("IPC validation: maxIterations must be a finite number");
    }
  },
  "settings:setContextSettings": (args) => {
    const v = args[0] as Record<string, unknown> | null;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("IPC validation: context settings must be an object");
    for (const key of Object.keys(v)) {
      if (!["promptCache", "cacheTtl", "compactAtK"].includes(key)) throw new Error(`IPC validation: unknown context setting ${key}`);
    }
    if ("promptCache" in v && typeof v.promptCache !== "boolean") throw new Error("IPC validation: promptCache must be a boolean");
    if ("cacheTtl" in v && v.cacheTtl !== "1h" && v.cacheTtl !== "5m") throw new Error("IPC validation: cacheTtl must be 1h or 5m");
    if ("compactAtK" in v && v.compactAtK !== null && (typeof v.compactAtK !== "number" || !Number.isFinite(v.compactAtK))) {
      throw new Error("IPC validation: compactAtK must be a number or null");
    }
  },
  "production:create": (args) => {
    if (!isString(args[0]) || args[0].length === 0 || args[0].length > 256) {
      throw new Error("IPC validation: production name must be 1..256 chars");
    }
    checkPathString(args[1], "folder");
  },
  "production:assemblySend": (args) => {
    checkPathString(args[0], "productionId");
    checkPathString(args[1], "rel");
  },
  "production:setGenerationSelect": (args) => {
    checkPathString(args[0], "productionId");
    checkPathString(args[1], "shotId");
    checkPathString(args[2], "rel");
    if (typeof args[3] !== "boolean") throw new Error("IPC validation: setGenerationSelect selected must be a boolean");
  },
  "production:selectGraphTake": (args) => {
    checkPathString(args[0], "productionId");
    checkPathString(args[1], "shotId");
    const req = args[2];
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      throw new Error("IPC validation: selectGraphTake request must be an object");
    }
    const r = req as Record<string, unknown>;
    if (typeof r.path === "string") {
      if (r.path.length > 4096) throw new Error("IPC validation: selectGraphTake path too long");
      return;
    }
    if (r.kind === "unpipe") return;
    if (r.kind === "imagegen" || r.kind === "editgen" || r.kind === "upscale" || r.kind === "videogen") {
      if (typeof r.index !== "number" || !Number.isInteger(r.index) || r.index < 0) {
        throw new Error("IPC validation: selectGraphTake index must be a non-negative integer");
      }
      if (r.nodeId !== undefined && typeof r.nodeId !== "string") {
        throw new Error("IPC validation: selectGraphTake nodeId must be a string");
      }
      return;
    }
    throw new Error("IPC validation: selectGraphTake request shape invalid");
  },
  "production:updateGraphLayout": (args) => {
    checkPathString(args[0], "productionId");
    checkPathString(args[1], "shotId");
    const patch = args[2];
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("IPC validation: updateGraphLayout patch must be an object");
    }
    const p = patch as Record<string, unknown>;
    const xyMap = (v: unknown, what: string): void => {
      if (v === undefined) return;
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        throw new Error(`IPC validation: updateGraphLayout ${what} must be an object`);
      }
      for (const [k, pt] of Object.entries(v as Record<string, unknown>)) {
        if (typeof k !== "string" || k.length === 0 || k.length > 256) {
          throw new Error(`IPC validation: updateGraphLayout ${what} key must be 1..256 chars`);
        }
        if (!pt || typeof pt !== "object" || Array.isArray(pt)) {
          throw new Error(`IPC validation: updateGraphLayout ${what} values must be point/size objects`);
        }
        for (const coord of Object.values(pt as Record<string, unknown>)) {
          if (typeof coord !== "number" || !Number.isFinite(coord) || Math.abs(coord) > 100000) {
            throw new Error(`IPC validation: updateGraphLayout ${what} coordinates must be finite numbers`);
          }
        }
      }
    };
    xyMap(p.positions, "positions");
    xyMap(p.sizes, "sizes");
    if (p.waypoints !== undefined) {
      if (!p.waypoints || typeof p.waypoints !== "object" || Array.isArray(p.waypoints)) {
        throw new Error("IPC validation: updateGraphLayout waypoints must be an object");
      }
      for (const [k, pts] of Object.entries(p.waypoints as Record<string, unknown>)) {
        if (typeof k !== "string" || k.length === 0 || k.length > 256 || !Array.isArray(pts) || pts.length > 64) {
          throw new Error("IPC validation: updateGraphLayout waypoints must map edge ids to point arrays");
        }
        for (const pt of pts) {
          const q = pt as Record<string, unknown>;
          if (!q || typeof q !== "object" || typeof q.x !== "number" || typeof q.y !== "number" ||
            !Number.isFinite(q.x) || !Number.isFinite(q.y) || Math.abs(q.x) > 100000 || Math.abs(q.y) > 100000) {
            throw new Error("IPC validation: updateGraphLayout waypoint coordinates must be finite numbers");
          }
          if (q.id !== undefined && (typeof q.id !== "string" || q.id.length === 0 || q.id.length > 64)) {
            throw new Error("IPC validation: updateGraphLayout waypoint id must be a short string");
          }
        }
      }
    }
    if (p.wireStyle !== undefined && p.wireStyle !== "curved" && p.wireStyle !== "straight") {
      throw new Error("IPC validation: updateGraphLayout wireStyle must be curved or straight");
    }
    if (p.frames !== undefined) {
      if (!p.frames || typeof p.frames !== "object" || Array.isArray(p.frames)) throw new Error("IPC validation: updateGraphLayout frames must be an object");
      for (const [k, f] of Object.entries(p.frames as Record<string, unknown>)) {
        if (k.length === 0 || k.length > 256) throw new Error("IPC validation: updateGraphLayout frame id invalid");
        if (f === null) continue;
        const q = f as Record<string, unknown>;
        if (!q || typeof q !== "object" || typeof q.name !== "string" || q.name.length > 200 || typeof q.color !== "string" || q.color.length > 32 ||
          !Array.isArray(q.members) || q.members.length > 500 || q.members.some((m) => typeof m !== "string" || m.length > 256) ||
          [q.x, q.y, q.width, q.height].some((n) => typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > 100000)) {
          throw new Error("IPC validation: updateGraphLayout frame shape invalid");
        }
      }
    }
    if (p.collapsed !== undefined) {
      if (!p.collapsed || typeof p.collapsed !== "object" || Array.isArray(p.collapsed)) {
        throw new Error("IPC validation: updateGraphLayout collapsed must be an object");
      }
      for (const [k, v] of Object.entries(p.collapsed as Record<string, unknown>)) {
        if (typeof k !== "string" || k.length === 0 || k.length > 256 || typeof v !== "boolean") {
          throw new Error("IPC validation: updateGraphLayout collapsed must map ids to booleans");
        }
      }
    }
    if (p.viewport !== undefined) {
      const v = p.viewport as Record<string, unknown>;
      if (!v || typeof v !== "object" || typeof v.x !== "number" || typeof v.y !== "number" || typeof v.zoom !== "number" ||
        !Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.zoom)) {
        throw new Error("IPC validation: updateGraphLayout viewport must be {x,y,zoom} numbers");
      }
    }
    if (p.remove !== undefined) {
      if (!Array.isArray(p.remove) || p.remove.some((x) => typeof x !== "string")) {
        throw new Error("IPC validation: updateGraphLayout remove must be a string array");
      }
    }
    checkOptionalHistoryMeta(args[3]);
  },
  "production:updateGraphShotFields": (args) => {
    checkPathString(args[0], "productionId");
    checkPathString(args[1], "shotId");
    const patch = args[2];
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("IPC validation: updateGraphShotFields patch must be an object");
    }
    for (const key of Object.keys(patch as Record<string, unknown>)) {
      if (!isGraphShotPatchField(key)) {
        throw new Error("IPC validation: updateGraphShotFields field not allowed: " + key);
      }
    }
    checkOptionalHistoryMeta(args[3]);
  },

  "production:import": (args) => {
    checkPathString(args[0], "folder");
  },
  "mcp:setConfig": (args) => {
    if (!isString(args[0]) || args[0].length > 1024 * 1024) {
      throw new Error("IPC validation: MCP config must be a string up to 1MB");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(args[0]);
    } catch {
      throw new Error("IPC validation: MCP config is not valid JSON");
    }
    const servers = (parsed as { mcpServers?: unknown }).mcpServers;
    if (typeof servers !== "object" || servers === null) {
      throw new Error('IPC validation: MCP config must have an "mcpServers" object');
    }
  },
  "workspace:setSession": (args) => {
    checkPathString(args[0], "dir");
  },
  "image:showInFolder": (args) => {
    const o = args[0] as { productionId?: unknown; relPath?: unknown; src?: unknown } | undefined;
    if (!o || typeof o !== "object") throw new Error("IPC validation: image:showInFolder expects an options object");
    if (o.productionId !== undefined) checkOptionalPathString(o.productionId, "productionId", 256);
    if (o.relPath !== undefined) checkOptionalPathString(o.relPath, "relPath");
    if (o.src !== undefined) checkOptionalPathString(o.src, "src", 8192);
  },
  // Image suite: reject any entry path that could escape the production root
  // before it is written or served (`assetPath` re-checks containment).
  "suite:loadSession": (args) => {
    checkPathString(args[0], "productionId", 256);
  },
  // A page saves its draft and its selection, never History: main reads nothing else of the payload, so an entry
  // (and its path) cannot come in this way. The draft's own source path is checked here.
  "suite:saveSession": (args) => {
    checkPathString(args[0], "productionId", 256);
    const s = args[1] as Partial<SuiteSessionState> | undefined;
    if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("IPC validation: suite:saveSession expects the draft and the selection");
    const source = (s.draft as { sourcePath?: unknown } | undefined)?.sourcePath;
    if (source !== undefined && source !== "" && !isProductionRelative(source)) {
      throw new Error("IPC validation: the suite draft's sourcePath must be production-relative (no '..')");
    }
    if (s.selectedId !== undefined && s.selectedId !== null) checkPathString(s.selectedId, "selectedId", 256);
  },
  "suite:deleteEntry": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "entryId", 256);
  },
  // Structural shot commands: an optional trailing base revision rejects a
  // stale destructive edit with a recoverable conflict (Phase 4). Insert
  // takes an optional caller-supplied shot id for retry-safe creation.
  "production:deleteShot": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "shotId", 256);
    checkOptionalRev(args[2]);
  },
  "production:reorderShot": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "shotId", 256);
    if (args[2] !== null && typeof args[2] !== "string") {
      throw new Error("IPC validation: reorderShot beforeShotId must be a string or null");
    }
    if (args[3] !== undefined && (typeof args[3] !== "number" || !Number.isFinite(args[3]))) {
      throw new Error("IPC validation: reorderShot endSceneNumber must be a finite number");
    }
    checkOptionalRev(args[4]);
  },
  "production:removeOutdatedShot": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "shotId", 256);
    checkOptionalRev(args[2]);
  },
  "production:deleteShotSequence": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "sequenceId", 256);
    checkOptionalRev(args[2]);
  },
  "production:deleteScene": (args) => {
    checkPathString(args[0], "productionId", 256);
    if (typeof args[1] !== "number" || !Number.isInteger(args[1]) || (args[1] as number) < 1) {
      throw new Error("IPC validation: deleteScene sceneNumber must be a positive integer");
    }
    checkOptionalRev(args[2]);
  },
  // A suite's result as a reference, or as a shot's frame: a file in the production's folder (main keeps it inside).
  "production:saveFileAsReference": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "rel", 1024);
    const o = args[2] as { name?: unknown; categoryId?: unknown } | undefined;
    if (o !== undefined && (typeof o !== "object" || o === null)) throw new Error("IPC validation: reference options must be an object");
    if (o?.name !== undefined && (typeof o.name !== "string" || o.name.length > 128)) throw new Error("IPC validation: reference name must be a string of at most 128 chars");
    if (o?.categoryId !== undefined && (typeof o.categoryId !== "string" || o.categoryId.length > 256)) throw new Error("IPC validation: reference categoryId must be a string of at most 256 chars");
  },
  "production:createReferenceCategory": (args) => {
    checkArgCount(args, 2, "createReferenceCategory");
    checkPathString(args[0], "productionId", 256);
    if (typeof args[1] !== "string" || args[1].length > 256) throw new Error("IPC validation: category name must be a string of at most 256 chars");
  },
  "production:referenceDeleteReasons": (args) => {
    checkArgCount(args, 2, "referenceDeleteReasons");
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "refId", 256);
  },
  "production:saveReferencesAs": (args) => {
    if (args.length < 2 || args.length > 3) throw new Error("IPC validation: saveReferencesAs expects 2 or 3 arguments");
    checkPathString(args[0], "productionId", 256);
    checkIdList(args[1], "refIds");
    if (args[2] !== undefined) checkPathString(args[2], "folder", 1024);
  },
  "production:referencesDeleteReasons": (args) => {
    checkArgCount(args, 2, "referencesDeleteReasons");
    checkPathString(args[0], "productionId", 256);
    checkIdList(args[1], "refIds");
  },
  "production:deleteReferences": (args) => {
    checkArgCount(args, 2, "deleteReferences");
    checkPathString(args[0], "productionId", 256);
    checkIdList(args[1], "refIds");
  },
  "production:renameReferences": (args) => {
    checkArgCount(args, 2, "renameReferences");
    checkPathString(args[0], "productionId", 256);
    const list = args[1];
    if (!Array.isArray(list) || list.length > 5000) throw new Error("IPC validation: renames must be a list of at most 5000 entries");
    for (const entry of list) {
      const o = entry as { id?: unknown; name?: unknown } | null;
      if (!o || typeof o !== "object") throw new Error("IPC validation: each rename must be an object");
      checkPathString(o.id, "rename id", 256);
      if (typeof o.name !== "string" || o.name.length > 128) throw new Error("IPC validation: rename name must be a string of at most 128 chars");
    }
  },
  "production:referencePurgePreview": (args) => {
    checkArgCount(args, 1, "referencePurgePreview");
    checkPathString(args[0], "productionId", 256);
  },
  "production:purgeReferences": (args) => {
    checkArgCount(args, 2, "purgeReferences");
    checkPathString(args[0], "productionId", 256);
    checkIdList(args[1], "refIds");
  },
  "production:listReferenceTrash": (args) => {
    checkArgCount(args, 1, "listReferenceTrash");
    checkPathString(args[0], "productionId", 256);
  },
  "production:restoreReferenceFromTrash": (args) => {
    checkArgCount(args, 2, "restoreReferenceFromTrash");
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "itemId", 64);
  },
  "production:emptyReferenceTrash": (args) => {
    checkArgCount(args, 2, "emptyReferenceTrash");
    checkPathString(args[0], "productionId", 256);
    checkIdList(args[1], "itemIds");
  },
  "production:useFileAsFrame": (args) => {
    checkArgCount(args, 3, "useFileAsFrame");
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "rel", 1024);
    checkPathString(args[2], "shotId", 256);
  },
  "production:undo": (args) => {
    checkPathString(args[0], "productionId", 256);
  },
  "production:redo": (args) => {
    checkPathString(args[0], "productionId", 256);
  },
  "production:historyState": (args) => {
    checkPathString(args[0], "productionId", 256);
  },
  "production:renameScene": (args) => {
    checkPathString(args[0], "productionId", 256);
    if (typeof args[1] !== "number" || !Number.isInteger(args[1]) || (args[1] as number) < 1) {
      throw new Error("IPC validation: renameScene sceneNumber must be a positive integer");
    }
    if (typeof args[2] !== "string" || !(args[2] as string).trim() || (args[2] as string).length > 256) {
      throw new Error("IPC validation: renameScene title must be a non-empty string of at most 256 chars");
    }
  },
  "production:insertShot": (args) => {
    checkPathString(args[0], "productionId", 256);
    if (args[3] !== undefined && (typeof args[3] !== "string" || (args[3] as string).length > 256)) {
      throw new Error("IPC validation: insertShot shotId must be a string up to 256 chars");
    }
  },
  "suite:exportEntry": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "entryId", 256);
    if (args[2] !== "references") throw new Error("IPC validation: suite export target must be 'references'");
    if (args[3] !== undefined && (typeof args[3] !== "string" || args[3].length > 128)) throw new Error("IPC validation: suite export name must be a string of at most 128 chars");
    if (args[4] !== undefined && (typeof args[4] !== "string" || args[4].length > 256)) throw new Error("IPC validation: suite export categoryId must be a string of at most 256 chars");
  },
  "suite:useAsFrame": (args) => {
    checkArgCount(args, 3, "useAsFrame");
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "entryId", 256);
    checkPathString(args[2], "shotId", 256);
  },
  "suite:recheckEntry": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "entryId", 256);
  },
  "suite:generate": (args) => {
    checkPathString(args[0], "productionId", 256);
    // The entry id the sender chose is a key in the session file and on the queue's job.
    const id = (args[1] as { id?: unknown } | undefined)?.id;
    if (id !== undefined && (typeof id !== "string" || !SUITE_ENTRY_ID.test(id))) throw new Error("IPC validation: a suite job's id must be 1 to 80 letters, digits, dots, dashes or underscores");
  },
  // Detached canvas (Spec 03): the target must be one of the canvases and
  // the production id a real id — the main handler re-validates before sending.
  "window:openDetachedCanvas": (args) => {
    const o = args[0] as { productionId?: unknown; target?: unknown; frameId?: unknown; sequenceId?: unknown; mograph?: unknown } | undefined;
    if (!o || typeof o !== "object") throw new Error("IPC validation: window:openDetachedCanvas expects a context object");
    checkPathString(o.productionId, "productionId", 256);
    if (o.target !== "graph" && o.target !== "moodboard" && o.target !== "sequence" && o.target !== "mograph") {
      throw new Error('IPC validation: detached canvas target must be "graph", "moodboard", "sequence" or "mograph"');
    }
    for (const [key, v] of [["frameId", o.frameId], ["sequenceId", o.sequenceId]] as const) {
      if (v !== null && v !== undefined && typeof v !== "string") throw new Error(`IPC validation: detached canvas ${key} must be a string or null`);
    }
    if (o.mograph !== null && o.mograph !== undefined) {
      const m = o.mograph as { videoId?: unknown; tab?: unknown };
      if (typeof m !== "object" || (m.tab !== "chat" && m.tab !== "export")) throw new Error("IPC validation: detached canvas mograph must name a video and a tab");
      checkPathString(m.videoId, "mograph.videoId", 256);
    }
  },
  // Panel-aware Ctrl+wheel page zoom: one finite level delta per wheel event.
  "window:zoomPageBy": (args) => {
    if (typeof args[0] !== "number" || !Number.isFinite(args[0])) {
      throw new Error("IPC validation: window:zoomPageBy levelDelta must be a finite number");
    }
  },
  "canvas:selectionChanged": (args) => {
    if (args[0] !== null && args[0] !== undefined && typeof args[0] !== "string") {
      throw new Error("IPC validation: canvas selection frameId must be a string or null");
    }
  },
  // Cross-window in-flight canvas jobs (Spec 03): main relays the sanitized
  // snapshot to the sibling window, so the shape is validated here.
  "canvas:busyChanged": (args) => {
    normalizeCanvasBusy(args[0]);
  },
  // Camera grid (Spec 04): the sheet path must be production-relative (main
  // re-validates containment via assetPath) and every crop rect a finite
  // normalized number.
  "cameraGrid:generate": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "shotId", 256);
  },
  // Camera grid grid-image import: ids plus a valid graph-source descriptor
  // (image node / edit node / reference) main resolves to the sheet bytes.
  "cameraGrid:importGridImage": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "shotId", 256);
    if (!normalizeGraphSource(args[2])) {
      throw new Error("IPC validation: cameraGrid:importGridImage expects a graph source object");
    }
  },
  // Upscale node: production/shot ids must be real ids; the handler reads the
  // node's source wiring from the shot and re-validates the model.
  "production:generateUpscaleNode": (args) => {
    checkPathString(args[0], "productionId", 256);
    checkPathString(args[1], "shotId", 256);
    const o = args[2] as { model?: unknown; resolution?: unknown } | undefined;
    if (!o || typeof o !== "object") {
      throw new Error("IPC validation: generateUpscaleNode expects an options object");
    }
  },
  "cameraGrid:cutout": (args) => {
    const r = args[0] as {
      productionId?: unknown;
      shotId?: unknown;
      nodeId?: unknown;
      sheetPath?: unknown;
      rects?: unknown;
      labels?: unknown;
    } | undefined;
    if (!r || typeof r !== "object") throw new Error("IPC validation: cameraGrid:cutout expects a request object");
    checkPathString(r.productionId, "productionId", 256);
    checkPathString(r.shotId, "shotId", 256);
    checkPathString(r.nodeId, "nodeId", 256);
    if (typeof r.sheetPath !== "string" || !isProductionRelative(r.sheetPath)) {
      throw new Error("IPC validation: camera grid sheetPath must be production-relative (no '..')");
    }
    if (!Array.isArray(r.rects) || r.rects.length === 0 || r.rects.length > 64) {
      throw new Error("IPC validation: camera grid rects must be a non-empty array (max 64)");
    }
    for (const rect of r.rects) {
      if (!rect || typeof rect !== "object") throw new Error("IPC validation: camera grid rect must be an object");
      for (const k of ["x", "y", "w", "h"] as const) {
        const v = (rect as Record<string, unknown>)[k];
        if (typeof v !== "number" || !Number.isFinite(v)) {
          throw new Error(`IPC validation: camera grid rect.${k} must be a finite number`);
        }
      }
    }
    if (r.labels !== undefined && (!Array.isArray(r.labels) || r.labels.some((l) => typeof l !== "string"))) {
      throw new Error("IPC validation: camera grid labels must be strings");
    }
  },
};

/** Validate raw invoke/send args for a channel. Throws on invalid payloads. */
export function validateIpcArgs(channel: string, args: unknown[]): void {
  for (const a of args) checkNoNul(a);
  validators[channel]?.(args);
}


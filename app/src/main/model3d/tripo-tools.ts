/**
 * 3D Suite's Tripo tools (beta, 2026-12-06): every tool of Tripo Studio's hosted MCP server, offered to the
 * agent under Tripo's own name, with Tripo's own options, in the gallery's words.
 *
 * Tripo's server is written for a client that does the plumbing: upload a file through a grant and a signed PUT, keep
 * one idempotency key per intent, read a job until it ends, read the asset for a short-lived link, convert or bake
 * with an export. Cascade does that plumbing here (as Tripo's own server instructions ask), so the agent names files
 * and gets files:
 *   - a model argument (`source_model_id`, `model_id`) is `model`: a gallery model's name, or the id of a model in the
 *     user's Tripo account. A gallery model Tripo does not have yet is uploaded and imported first (one more job);
 *   - a picture argument (`image_key` / `image_id` / `resource_key`, `style_image_key`, the views) is a picture's file
 *     name: attached in the chat, or in the gallery. It is uploaded first (Tripo takes only uploaded pictures);
 *   - `idempotency_key` is the app's: one per intent (see job());
 *   - what a job makes lands in the gallery under `name`: a model as an ordinary .glb (Meshopt decoded; the .fbx that
 *     Smart Mesh and quad models come as is converted by an export) with its preview, pictures as pictures, an
 *     animation baked into a .glb by an export, an export as its file. A model made from a gallery model keeps that
 *     model's size and place (Tripo's import scales a model to one unit).
 * The read-only tools (the account's lists, a model's parts and clips) answer as Tripo does, without its links.
 * Signed links, grants and object keys never reach a log, the chat or the agent. Every job asks the user first: it
 * spends their Tripo Studio credits, which Tripo does not report per job.
 *
 * TRIPO_JOBS, TRIPO_READS and TRIPO_PLUMBING name all 39 tools Tripo listed (December 2026; test/fixtures/tripo-tools.json).
 * A tool Tripo adds later is offered if it is read-only; a new job waits for a row in TRIPO_JOBS (logged).
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool, ApprovalRequest, ToolRunResult } from "@core";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { loadModelFile } from "../mograph/model-import.js";
import { fitTo, glbBounds, plainGlb, type Bounds } from "./glb-plain.js";
import type { Model3dTripoToolContext } from "./session.js";
import { texturingOf, uvRefusal } from "./texturing.js";
import type { TripoConnection } from "./tripo-connection.js";

export interface TripoToolsDeps extends Model3dTripoToolContext {
  conn: Pick<TripoConnection, "call" | "tools">;
  /**
   * The account's record of which file is which Tripo model (`tripo-models.json`, by the file's hash): one for every
   * production, as the models are the account's. Absent: beside the gallery's folder.
   */
  modelRecord?: string;
  log?(line: string): void;
  /** How often a job is read while it runs (default 4 s), and how long it is waited for (default 30 minutes). */
  pollMs?: number;
  maxWaitMs?: number;
}

/** Tripo's HD model, version 3.1 (named in Tripo's own schema): the default for a new model. Its native file is a .glb. */
export const TRIPO_MODEL = { family: "hd", model_version: "v3.1-20260211" } as const;
/** Smart Mesh's version when the agent asks for that family without one (its native file is an .fbx of quads). */
export const TRIPO_SMART_MESH = "Nexus-v2.0-20260801";
/** Faces asked for a new HD model when the agent names none: HD 3.1's own default (1,000,000) is heavy for a storyboard prop. */
export const TRIPO_DEFAULT_FACES = 100_000;

/** What a job delivers. */
type Delivers = "model" | "pictures" | "motion" | "animation" | "file";
interface JobSpec {
  /** The approval's verb: "texture crate.glb as ...". */
  verb: string;
  /** What the agent reads about the tool (Tripo's own text is written for a client that does the plumbing). */
  about: string;
  delivers: Delivers;
  /** A picture job: read with tripo_get_image_task (Tripo cannot cancel one). */
  pictureTask?: true;
  /** A new model from nothing (no `model` argument). */
  fresh?: true;
  /** The copy's default name: "<model>-<suffix>". */
  suffix?: string;
}

const SAVED = "Saved in the gallery under `name`";
/** Every job of Tripo's, by its tool name. */
export const TRIPO_JOBS: Record<string, JobSpec> = {
  tripo_text_to_model: { verb: "make", delivers: "model", fresh: true, about: `Make a 3D model from words (text to 3D). ${SAVED} as <name>.glb with its preview. Defaults: Tripo HD v3.1, textured, about 100,000 faces. One job, one to a few minutes.` },
  tripo_image_to_model: { verb: "make", delivers: "model", fresh: true, about: `Make a 3D model from one picture of the object (image to 3D). ${SAVED} as <name>.glb with its preview. Defaults as tripo_text_to_model. One job.` },
  tripo_multiview_to_model: { verb: "make", delivers: "model", fresh: true, about: `Make a 3D model from views of one object: front and at least one of left, right and back (for example the views tripo_generate_multiview_images saved). ${SAVED} as <name>.glb with its preview. One job.` },
  tripo_generate_multiview_images: { verb: "draw the front, left, right and back views of", delivers: "pictures", pictureTask: true, about: `Draw the front, left, right and back views of the object in one picture, for tripo_multiview_to_model. ${SAVED} as <name>-front.png, <name>-left.png, <name>-right.png and <name>-back.png (one item in the gallery). One job.` },
  tripo_texture_model: { verb: "texture", delivers: "model", suffix: "textured", about: "Paint a new texture on a model: from words (prompt_text), from a picture, from views of the object (images), optionally after a style picture. Saved as a copy (default <model>-textured) at the model's own size, with its preview. One job (a gallery model Tripo does not have yet: an upload and import first, one more)." },
  tripo_generate_pbr: { verb: "add PBR materials to", delivers: "model", suffix: "pbr", about: "Add PBR material maps (metalness, roughness, normals) to a textured model, so it reacts to light like its materials. Saved as a copy (default <model>-pbr). One job." },
  tripo_texture_upscale: { verb: "upscale the textures of", delivers: "model", suffix: "upscaled", about: "Sharpen a model's textures to 4K (detailed) or 8K (extreme); needs a plan that allows it and costs more credits. Saved as a copy (default <model>-upscaled). One job." },
  tripo_remesh_model: { verb: "remesh", delivers: "model", suffix: "remeshed", about: "Rebuild the mesh of an untextured, unsplit, unrigged model with fewer faces (500 to 50,000), as triangles or quads (quads come as .fbx and are converted to .glb: one more job). For a textured model use tripo_smart_low_poly_model. Saved as a copy (default <model>-remeshed)." },
  tripo_smart_low_poly_model: { verb: "make a low-poly version of", delivers: "model", suffix: "low-poly", about: "A low-poly version of a model, textured or not, part by part: part_names as tripo_get_model_asset lists them (a model that is not split: split it with tripo_segment_model first). Saved as a copy (default <model>-low-poly). One job." },
  tripo_uv_unwrap: { verb: "unwrap the UVs of", delivers: "model", suffix: "uv", about: "Lay out a model's UVs (for painting it elsewhere). Saved as a copy (default <model>-uv). One job." },
  tripo_segment_model: { verb: "split into parts", delivers: "model", suffix: "parts", about: "Split a model into named parts; tripo_get_model_asset then lists them (for tripo_smart_low_poly_model, tripo_complete_model or texturing parts). Saved as a copy (default <model>-parts). One job." },
  tripo_complete_model: { verb: "complete the parts of", delivers: "model", suffix: "completed", about: "Fill the missing geometry of a split model's parts. Only when the user asks for part completion. Saved as a copy (default <model>-completed). One job." },
  tripo_copy_model: { verb: "copy", delivers: "model", suffix: "copy", about: "A free copy of a model in the user's Tripo account (for example before trying changes). Saved in the gallery as a copy (default <model>-copy)." },
  tripo_rig_model: { verb: "rig", delivers: "model", suffix: "rigged", about: "Give a whole model a skeleton (topology: biped, quadruped and so on), so it can be animated with tripo_retarget_model. Saved as a copy (default <model>-rigged). One job." },
  tripo_retarget_model: { verb: "animate", delivers: "animation", suffix: "animated", about: 'Animate a rigged model with a motion: a preset (motion_source "preset", ids from tripo_list_motion_presets) or one made with tripo_text_to_motion (motion_source "user_generated"). Saved as <name>.glb (default <model>-animated) with the animation baked in by an export (one more job); Mograph plays its clip.' },
  tripo_text_to_motion: { verb: "make a motion", delivers: "motion", about: 'Make a motion from words: 1 to 5 segments of 1 to 10 seconds each. Gives a motion_id for tripo_retarget_model (motion_source "user_generated"); nothing is saved in the gallery. One job.' },
  tripo_export_model: { verb: "export", delivers: "file", about: "Export a model in another format for other programs (glb, fbx, obj, stl, usdz, 3mf), saved in the gallery as <name>.<format> (default name: the model's). Not needed for Mograph or Blender: the gallery's .glb works there. One job." },
  tripo_upscale_image: { verb: "upscale", delivers: "pictures", pictureTask: true, about: `Upscale one picture. ${SAVED} as <name>.png (or .jpg, .webp). One job.` },
  tripo_split_image: { verb: "split", delivers: "pictures", pictureTask: true, about: `Split a picture of several objects into one picture per object. ${SAVED} as <name>-1.png, <name>-2.png and so on. One job.` },
};
/** The read-only tools offered as they are (links removed); our words where Tripo's are about its links. */
export const TRIPO_READS: Record<string, string | null> = {
  tripo_list_model_assets: null,
  tripo_list_image_assets: null,
  tripo_list_motion_assets: null,
  tripo_list_motion_presets: null,
  tripo_list_model_tasks: null,
  tripo_list_active_model_tasks: null,
  tripo_list_model_exports: null,
  tripo_get_model_asset: "Read a model's details in Tripo: its parts (part_names, when parts_known), the animation clips attached to it (their task_id) and where it came from. Takes a gallery model's name or a Tripo model id. Free.",
  tripo_get_motion_asset: "Read a motion's details (its title and kind). Free.",
};
/** What the app does itself: never offered to the agent. */
export const TRIPO_PLUMBING = new Set([
  "tripo_create_image_upload_grant",
  "tripo_create_model_upload_grant",
  "tripo_import_model",
  "tripo_get_model_task",
  "tripo_get_image_task",
  "tripo_get_model_task_progress",
  "tripo_get_model_task_by_idempotency_key",
  "tripo_get_image_task_by_idempotency_key",
  "tripo_get_image_asset",
  "tripo_get_model_export",
  "tripo_cancel_model_task",
]);

const MAX_MODEL_UPLOAD = 100 * 1024 * 1024;
const MAX_PICTURE_UPLOAD = 20 * 1024 * 1024;
const MAX_DOWNLOAD = 300 * 1024 * 1024;
const MAX_PROMPT = 2000;
const MAX_READ = 12_000;
const TERMINAL = new Set(["success", "fail", "expire", "cancel"]);
/** A job that ended without a result. */
const DEAD = new Set(["fail", "expire", "cancel"]);
/** Tries of one intent (see job()). */
const MAX_KEYS = 5;
/** Tripo's answer for a source model this account does not have. */
const GONE = /not_found|not found|permission_denied|forbidden/i;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A Tripo id as Tripo writes them (a UUID). */
const TRIPO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PICTURE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const VIEWS = ["front", "left", "right", "back"] as const;
/** What an export may be saved as in the gallery. */
const EXPORTS = new Set(["glb", "fbx", "obj", "stl", "usdz", "3mf"]);

const MODEL_ARG = 'The model: a gallery model\'s name ("treasure-chest"), or the id of a model in the user\'s Tripo account (from tripo_list_model_assets).';
const PICTURE_ARG = "A picture's file name: one attached in this chat (as the message lists it) or one in the gallery (.png, .jpg or .webp). It is uploaded to the user's Tripo account first.";

interface Task {
  task_id: string;
  status: string;
  model_ids?: string[] | null;
  image_ids?: string[] | null;
  motion_id?: string;
  export_id?: string;
  retarget_result?: { model_id?: string; animation_clip?: string } | null;
}
type Schema = { type?: string; properties?: Record<string, Schema>; required?: string[]; description?: string; enum?: unknown[]; items?: Schema; [k: string]: unknown };

/** The person pressed Stop. */
class Stopped extends Error {}
/** A job still ran when the wait ended. */
class StillRunning extends Error {}
/** Tripo answered with an error. */
class TripoSaid extends Error {}
/** A call that cannot run (said before anything is spent). */
class Refused extends Error {}

const codePoints = (s: string): number => [...s].length;
const sha256 = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
/** Tripo's words without any link in them (a signed link must not reach the chat). */
const clean = (s: string): string => s.replace(/https?:\/\/\S+/g, "(link)").slice(0, 600);
function took(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
}
function size(b: Bounds | null): string {
  if (!b) return "unknown size";
  return b.max.map((v, k) => (v - b.min[k]).toFixed(2)).join(" x ");
}
const kb = (n: number): string => (n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
/** A gallery name as given: "metro-valve", "metro-valve.glb" -> "metro-valve". */
const stemOf = (name: unknown): string => String(name ?? "").trim().replace(/\.glb$/i, "");
/** A file name without its extension. */
const stemOfFile = (file: string): string => file.slice(0, file.length - path.extname(file).length);
/** A model's preview picture is named after it: these, beside its .glb. */
const PREVIEW_EXTS = ["png", "webp", "jpg"] as const;
/**
 * The gallery files a name stands for: a model's .glb and its preview, or a picture (beside a .glb of its name it is
 * that model's preview, and a model of its name would replace it). An export (.fbx, .obj, ...) is its own file.
 */
const slotOf = (file: string): string[] => {
  const ext = path.extname(file).slice(1).toLowerCase();
  return ext === "glb" || (PREVIEW_EXTS as readonly string[]).includes(ext) ? ["glb", ...PREVIEW_EXTS].map((e) => `${stemOfFile(file)}.${e}`) : [file];
};
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const pictureExt = (b: Buffer): string | null =>
  b.toString("latin1", 0, 4) === "\x89PNG" ? "png" : b[0] === 0xff && b[1] === 0xd8 ? "jpg" : b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" ? "webp" : null;
const list = (names: string[]): string => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Which argument of a Tripo tool takes a picture, by name (Tripo's tools take an upload's key in one of these). */
function pictureArg(props: Record<string, Schema>): string | null {
  return "image_key" in props ? "image_key" : "resource_key" in props ? "resource_key" : null;
}

/**
 * A Tripo job's schema in the gallery's words: no idempotency key; `model` for the model it works on; `picture`,
 * `style_picture` and the views as file names; `name` (and `replace`) for what it saves; the app's defaults optional.
 */
export function offeredSchema(tool: Pick<Tool, "name" | "inputSchema">, spec: JobSpec | null): Schema {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>;
  const out: Record<string, Schema> = {};
  const required = new Set<string>();
  const tripoRequired = new Set(tool.inputSchema.required ?? []);
  const view = (k: string): Schema => ({ type: "string", description: `The ${k} view: ${PICTURE_ARG}` });
  for (const [k, v] of Object.entries(props)) {
    if (k === "idempotency_key") continue;
    if (k === "source_model_id" || k === "model_id") {
      out.model = { type: "string", description: MODEL_ARG };
      if (tripoRequired.has(k)) required.add("model");
    } else if (k === "image_key" || k === "image_id" || k === "resource_key") {
      out.picture = { type: "string", description: PICTURE_ARG };
    } else if (k === "style_image_key") {
      out.style_picture = { type: "string", description: `Optional: a picture whose style the texture follows. ${PICTURE_ARG}` };
    } else if (tool.name === "tripo_multiview_to_model" && (VIEWS as readonly string[]).includes(k)) {
      out[k] = view(k);
    } else if (k === "images" && v.type === "object") {
      out.images = { type: "object", description: "Views of the object to paint from (front and at least one other), each a picture's file name.", properties: Object.fromEntries(VIEWS.map((x) => [x, view(x)])), additionalProperties: false };
    } else if (tool.name === "tripo_export_model" && k === "name") {
      continue;
    } else {
      out[k] = v;
      if (tripoRequired.has(k)) required.add(k);
    }
  }
  if (spec) {
    // The app's defaults: a textured HD 3.1 model, its light baked out; a texture at standard quality.
    for (const k of ["family", "model_version", "texture", "delight", "texture_quality"]) if (spec.fresh || tool.name === "tripo_texture_model") required.delete(k);
    if (tool.name === "tripo_export_model") required.delete("format");
    if (out.picture && (spec.fresh || spec.delivers === "pictures")) required.add("picture");
    if (spec.delivers !== "motion") {
      out.name = {
        type: "string",
        description: spec.suffix ? `The gallery name to save it under: lowercase, hyphens (default "<model>-${spec.suffix}").` : spec.delivers === "file" ? "The gallery name to save it under (default: the model's name)." : 'The gallery name to save it under: lowercase, hyphens ("treasure-chest").',
      };
      out.replace = { type: "boolean", description: "Replace what the gallery has under this name (only when the user asked for it)." };
      if (!spec.suffix && spec.delivers !== "file") required.add("name");
    }
  }
  return { type: "object", properties: out, required: [...required], additionalProperties: false };
}

export function createTripoTools(deps: TripoToolsDeps): Record<string, AgentTool> {
  const pollMs = deps.pollMs ?? 4000;
  const maxWaitMs = deps.maxWaitMs ?? 30 * 60_000;
  const log = (line: string): void => deps.log?.(`[tripo] ${line}`);
  /** Which Tripo model a file on disk is (by its bytes): a model Tripo has is never uploaded again. */
  const ledgerFile = deps.modelRecord ?? path.join(path.dirname(deps.work), "tripo-models.json");
  const ledger = (): Record<string, string> => {
    try {
      return JSON.parse(fs.readFileSync(ledgerFile, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  };
  const remember = (bytes: Buffer, modelId: string): void => {
    try {
      fs.writeFileSync(ledgerFile, JSON.stringify({ ...ledger(), [sha256(bytes)]: modelId }, null, 2));
    } catch (e) {
      log(`could not keep the model ledger: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /** A file of the gallery by its bare name, or null. */
  const inWork = (file: string): string | null => {
    if (!file || file !== path.basename(file)) return null;
    const abs = path.join(deps.work, file);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
  };
  /** A picture attached in this chat (or one in the gallery), by its bare name. */
  const pictureFile = (name: string): { abs: string; type: string } | null => {
    const type = PICTURE_TYPES[path.extname(name).toLowerCase()];
    if (!type || name !== path.basename(name)) return null;
    for (const dir of [deps.references, deps.work]) {
      const abs = path.join(dir, name);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return { abs, type };
    }
    // A picture of the production's references a message tagged: read where it is, never copied.
    const tagged = deps.referencePicture?.(name);
    return tagged ? { abs: tagged, type } : null;
  };

  /** One call to Tripo; its structured answer. Tripo's errors come back as TripoSaid, a Stop as Stopped. */
  async function call<T>(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let r: CallToolResult;
    try {
      r = await deps.conn.call(name, args, signal ? { signal } : {});
    } catch (e) {
      if (signal?.aborted) throw new Stopped();
      throw e;
    }
    const said = (r.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    if (r.isError) throw new TripoSaid(clean(said) || `${name} failed`);
    if (r.structuredContent) return r.structuredContent as T;
    try {
      return JSON.parse(said) as T;
    } catch {
      throw new TripoSaid(`${name} gave no answer Cascade can read`);
    }
  }

  const pause = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Stopped());
      const t = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      const stop = (): void => {
        clearTimeout(t);
        reject(new Stopped());
      };
      signal.addEventListener("abort", stop, { once: true });
    });

  /** Read the job until it ends. */
  async function wait(taskId: string, picture: boolean, signal: AbortSignal): Promise<Task> {
    const until = Date.now() + maxWaitMs;
    for (;;) {
      const { task } = await call<{ task: Task }>(picture ? "tripo_get_image_task" : "tripo_get_model_task", { task_id: taskId }, signal);
      if (TERMINAL.has(task.status)) return task;
      if (Date.now() > until) throw new StillRunning(taskId);
      await pause(pollMs, signal);
    }
  }

  /** Upload bytes through a grant and its signed PUT; the object key for the next call. */
  async function upload(kind: "model" | "picture", bytes: Buffer, type: string, signal: AbortSignal): Promise<string> {
    type Grant = { upload_grant: { object_key: string; upload_url: string; required_headers: Record<string, string> } };
    const { upload_grant: g } =
      kind === "model" ? await call<Grant>("tripo_create_model_upload_grant", { format: "glb", size_bytes: bytes.length }, signal) : await call<Grant>("tripo_create_image_upload_grant", { content_type: type, size_bytes: bytes.length }, signal);
    let res: Response;
    try {
      res = await fetch(g.upload_url, { method: "PUT", headers: { "Content-Type": kind === "model" ? "application/octet-stream" : type, ...g.required_headers }, body: new Uint8Array(bytes), signal });
    } catch (e) {
      if (signal.aborted) throw new Stopped();
      throw new Error(`the upload to Tripo failed (${e instanceof Error ? e.message : String(e)})`);
    }
    if (!res.ok) throw new Error(`Tripo's storage refused the upload (HTTP ${res.status})`);
    log(`uploaded a ${kind} (${kb(bytes.length)})`);
    return g.object_key;
  }

  async function download(url: string, signal: AbortSignal): Promise<Buffer> {
    let res: Response;
    try {
      res = await fetch(url, { signal });
    } catch (e) {
      if (signal.aborted) throw new Stopped();
      throw new Error(`the download from Tripo failed (${e instanceof Error ? e.message : String(e)})`);
    }
    if (!res.ok) throw new Error(`Tripo's storage refused the download (HTTP ${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_DOWNLOAD) throw new Error(`Tripo's file is larger than ${kb(MAX_DOWNLOAD)}`);
    return bytes;
  }

  /** The intent's key: the tool and what it was asked, files by their bytes. */
  const intentKey = (parts: unknown[]): string => `cascade-${sha256(JSON.stringify(parts)).slice(0, 40)}`;

  /**
   * Submit a job (its task), count it, and wait for it to end well. `args.idempotency_key` names the intent. Tripo hands
   * back the first task of a key it has seen, forever: a running or finished one is picked up (never paid twice), but
   * one that failed, was cancelled or expired would be the answer to every later try. So the intent's keys run
   * "<key>", "<key>-2", "<key>-3"...: a key whose job ended without a result is passed over for the next one.
   */
  async function job(label: string, tool: string, args: Record<string, unknown>, signal: AbortSignal, running: { task?: string; picture?: boolean }, picture = false): Promise<Task> {
    const started = Date.now();
    const base = String(args.idempotency_key);
    let task: Task | null = null;
    for (let n = 1; n <= MAX_KEYS && !task; n++) {
      const { task: t } = await call<{ task: Task }>(tool, { ...args, idempotency_key: n === 1 ? base : `${base}-${n}` }, signal);
      // A new job is never dead when it is submitted (Tripo refuses a bad request outright): a dead one is an earlier try's.
      if (DEAD.has(t.status)) log(`${label}: task ${t.task_id} of an earlier try ended as ${t.status}; trying again`);
      else task = t;
    }
    if (!task) throw new TripoSaid(`the ${label} job failed in Tripo ${MAX_KEYS} times in a row; try other words, another picture or other settings`);
    running.task = task.task_id;
    running.picture = picture;
    deps.jobStarted(task.task_id, label);
    deps.progress?.(`Tripo: ${label} job running`);
    log(`${label}: task ${task.task_id} ${task.status}`);
    const done = TERMINAL.has(task.status) ? task : await wait(task.task_id, picture, signal);
    running.task = undefined;
    log(`${label}: task ${done.task_id} ${done.status} after ${took(Date.now() - started)}`);
    if (done.status !== "success") throw new TripoSaid(done.status === "fail" ? `the ${label} job failed in Tripo` : `the ${label} job ended as "${done.status}" in Tripo`);
    return done;
  }

  /** An export job of a Tripo model; the file it made. */
  async function exported(modelId: string, args: Record<string, unknown>, label: string, signal: AbortSignal, running: { task?: string }): Promise<{ bytes: Buffer; format: string }> {
    const key = intentKey(["export_model", modelId, args]);
    const done = await job(label, "tripo_export_model", { idempotency_key: key, source_model_id: modelId, ...args }, signal, running);
    if (!done.export_id) throw new TripoSaid(`the ${label} job finished without a file`);
    const { export: x } = await call<{ export: { download_url?: string; format?: string } }>("tripo_get_model_export", { export_id: done.export_id }, signal);
    if (!x.download_url) throw new TripoSaid("Tripo has no file for this export yet");
    return { bytes: await download(x.download_url, signal), format: String(x.format ?? args.format ?? "") };
  }

  /** The file names a delivery will write, to refuse a taken one before anyone is asked. */
  function takenName(names: string[], replace: unknown): string | null {
    for (const n of names) {
      const stem = stemOfFile(n);
      if (!NAME.test(stem)) return `"${stem}" is not a gallery name: use lowercase letters, digits and hyphens ("treasure-chest")`;
      const taken = slotOf(n).find((f) => inWork(f));
      if (taken && replace !== true) return `${taken} is already in the gallery: choose a new name, or pass replace: true if the user asked to replace it`;
    }
    return null;
  }
  /**
   * The name a delivered file is saved under: its own, unless that would overwrite gallery files nobody agreed to
   * replace (`agreed`: the names checked before the user was asked, when the agent passed replace: true). A job can
   * deliver more than was checked (a split's second picture, a .jpg for a .png, a second model): those take the next
   * free "-2", "-3".
   */
  const placeOf = (stem: string, ext: string, agreed: ReadonlySet<string>): string => {
    const free = (s: string): boolean => agreed.has(s) || !slotOf(`${s}.${ext}`).some((f) => inWork(f));
    if (free(stem)) return stem;
    for (let n = 2; ; n++) if (free(`${stem}-${n}`)) return `${stem}-${n}`;
  };
  const saveFile = (file: string, bytes: Buffer): void => {
    fs.mkdirSync(deps.work, { recursive: true });
    const abs = path.join(deps.work, file);
    fs.writeFileSync(`${abs}.part`, bytes);
    fs.renameSync(`${abs}.part`, abs);
  };

  /** A Tripo model into the gallery as `<name>.glb` and its preview, fitted to `fit` when it came from a gallery model. */
  async function deliverModel(modelId: string, name: string, op: string, fit: Bounds | null, signal: AbortSignal, running: { task?: string }, glbBytes?: Buffer): Promise<{ files: string[]; picture: string | null; bounds: Bounds | null; parts: string[]; clips: string[]; note: string }> {
    const asset = await call<{ model: { model_url?: string; image_url?: string }; part_names?: string[] | null; parts_known?: boolean }>("tripo_get_model_asset", { model_id: modelId }, signal);
    let raw = glbBytes;
    if (!raw) {
      if (!asset.model.model_url) throw new TripoSaid("Tripo has no file for this model yet");
      const ext = path.extname(new URL(asset.model.model_url).pathname).toLowerCase();
      // Smart Mesh and quad models come as .fbx: an export makes the .glb Mograph and the gallery take.
      raw = ext === ".glb" ? await download(asset.model.model_url, signal) : (await exported(modelId, { format: "glb" }, "conversion to .glb", signal, running)).bytes;
    }
    let glb = await plainGlb(raw);
    if (fit) glb = fitTo(glb, fit);
    const shot = asset.model.image_url ? await download(asset.model.image_url, signal).catch(() => null) : null;
    const shotExt = shot ? pictureExt(shot) : null;
    // A model replaced: its old pictures go, so the gallery shows the new one.
    for (const old of PREVIEW_EXTS) fs.rmSync(path.join(deps.work, `${name}.${old}`), { force: true });
    saveFile(`${name}.glb`, glb);
    const preview = shot && shotExt ? `${name}.${shotExt}` : null;
    if (preview) saveFile(preview, shot!);
    remember(glb, modelId);
    deps.made?.(name, op);
    deps.emitModels();
    let note = "";
    let clips: string[] = [];
    try {
      clips = (await loadModelFile(path.join(deps.work, `${name}.glb`))).info.animations;
    } catch (e) {
      note = ` Note: Mograph cannot load it: ${e instanceof Error ? e.message : String(e)}`;
    }
    return { files: [`${name}.glb`, ...(preview ? [preview] : [])], picture: preview ? `data:image/${shotExt === "jpg" ? "jpeg" : shotExt};base64,${shot!.toString("base64")}` : null, bounds: glbBounds(glb), parts: asset.parts_known ? (asset.part_names ?? []) : [], clips, note };
  }

  /** What every failure becomes for the agent; a Stop cancels the model job that was running (best effort). */
  async function failed(e: unknown, running: { task?: string; picture?: boolean }): Promise<string> {
    if (e instanceof Stopped) {
      if (running.task && !running.picture) {
        try {
          await deps.conn.call("tripo_cancel_model_task", { task_id: running.task }, { timeoutMs: 15_000 });
          log(`cancelled task ${running.task} (Stop)`);
        } catch {
          /* it may already have ended, or be past cancelling */
        }
        return "STOPPED: the user pressed Stop. The Tripo job was cancelled (Tripo may still count it against the credits).";
      }
      return running.task ? "STOPPED: the user pressed Stop. Tripo cannot cancel a picture job: it may still finish (and count against the credits); nothing was saved." : "STOPPED: the user pressed Stop.";
    }
    if (e instanceof StillRunning) return `ERROR: the Tripo job is still running after ${took(maxWaitMs)} (task ${e.message}). Call this tool again with the same arguments to pick it up when it is done: that does not start a new job.`;
    if (e instanceof Refused) return `ERROR: ${e.message}`;
    const m = e instanceof Error ? e.message : String(e);
    log(`failed: ${clean(m)}`);
    return `ERROR: Tripo: ${clean(m)}`;
  }

  /** A gallery model or a Tripo id, as the agent gave it: what it is, without uploading anything. */
  function modelOf(value: unknown): { stem: string; abs: string; bytes: Buffer; known: string | null } | { id: string } | string {
    const raw = text(value);
    if (!raw) return "say which model (its gallery name, or a Tripo model id)";
    // A Tripo id the gallery has is that gallery model: checked (its UVs, its size and place) like its name.
    const isId = TRIPO_ID.test(raw);
    const stem = (isId ? galleryNames().get(raw) : stemOf(raw)) ?? "";
    if (isId && !stem) return { id: raw };
    const abs = inWork(`${stem}.glb`);
    if (!abs) return `there is no model "${stem}.glb" in the gallery (or give a Tripo model id from tripo_list_model_assets)`;
    const bytes = fs.readFileSync(abs);
    if (bytes.length > MAX_MODEL_UPLOAD) return `${stem}.glb is larger than Tripo takes (100 MB)`;
    return { stem, abs, bytes, known: ledger()[sha256(bytes)] ?? null };
  }
  /** Every picture an argument names (`picture`, `style_picture`, the views), checked. */
  function picturesOf(args: Record<string, unknown>): Array<{ arg: string; name: string; abs: string; type: string }> | string {
    const named: Array<[string, string]> = [];
    for (const k of ["picture", "style_picture", ...VIEWS]) if (text(args[k])) named.push([k, text(args[k])]);
    if (args.images && typeof args.images === "object") for (const [k, v] of Object.entries(args.images as Record<string, unknown>)) if (text(v)) named.push([`images.${k}`, text(v)]);
    const out: Array<{ arg: string; name: string; abs: string; type: string }> = [];
    for (const [arg, name] of named) {
      const found = pictureFile(name);
      if (!found) return `there is no picture "${name}" in this chat or the gallery (a .png, .jpg or .webp; use its exact file name)`;
      if (fs.statSync(found.abs).size > MAX_PICTURE_UPLOAD) return `${name} is larger than Tripo takes (20 MB)`;
      out.push({ arg, name, ...found });
    }
    return out;
  }

  /** The gallery name a job saves under: the one asked for, else its default ("<model>-textured"; an export: the model's). */
  function baseName(spec: JobSpec, args: Record<string, unknown>, source: string | null): string {
    return stemOf(args.name) || (spec.suffix && source ? `${source}-${spec.suffix}` : spec.delivers === "file" && source ? source : "");
  }
  /** The files a job will save (names are refused before the user is asked). A split's count is known only after it. */
  function outputs(tool: string, spec: JobSpec, args: Record<string, unknown>, base: string): string[] {
    if (spec.delivers === "motion") return [];
    if (spec.delivers === "file") return [`${base}.${EXPORTS.has(String(args.format)) ? String(args.format) : "glb"}`];
    if (spec.delivers === "pictures") return tool === "tripo_generate_multiview_images" ? VIEWS.map((v) => `${base}-${v}.png`) : tool === "tripo_split_image" ? [`${base}-1.png`] : [`${base}.png`];
    return [`${base}.glb`];
  }

  /** The app's defaults for what the agent left out. */
  function withDefaults(tool: string, spec: JobSpec, args: Record<string, unknown>): Record<string, unknown> {
    const a = { ...args };
    if (spec.fresh) {
      a.family ??= TRIPO_MODEL.family;
      a.model_version ??= a.family === "hd" ? TRIPO_MODEL.model_version : TRIPO_SMART_MESH;
      a.texture ??= true;
      if (a.texture === true) {
        a.texture_quality ??= "standard";
        a.delight ??= true;
      }
      if (a.family === "hd" && a.quad !== true) a.face_limit ??= TRIPO_DEFAULT_FACES;
    }
    if (tool === "tripo_texture_model") {
      a.texture_quality ??= "standard";
      a.delight ??= true;
    }
    if (tool === "tripo_export_model") {
      a.format ??= "glb";
      // One file in the gallery: the textures inside it (an OBJ's colours as vertex colours, as Tripo's instructions say).
      if (a.format === "fbx" || a.format === "obj") a.texture_packaging ??= "embedded";
      if (a.format === "obj") a.export_vertex_colors ??= true;
    }
    return a;
  }

  /** The settings the approval shows: everything asked of Tripo but the files, the words and the names. */
  function settings(args: Record<string, unknown>): string {
    const skip = new Set(["model", "picture", "style_picture", "images", "name", "replace", "prompt_text", "negative_prompt", "segments", ...VIEWS]);
    return Object.entries(args)
      .filter(([k, v]) => !skip.has(k) && v !== undefined && v !== "")
      .map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v)}`)
      .join(", ");
  }

  function jobTool(tool: Tool, spec: JobSpec): AgentTool {
    const name = tool.name;
    const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>;
    const picArg = pictureArg(props);
    const sourceArg = "source_model_id" in props ? "source_model_id" : null;

    /** Everything that can be refused before the user is asked (and before anything is spent). */
    function check(args: Record<string, unknown>): { source: Exclude<ReturnType<typeof modelOf>, string> | null; pictures: Exclude<ReturnType<typeof picturesOf>, string>; base: string; files: string[] } | string {
      const found = sourceArg ? modelOf(args.model) : null;
      if (typeof found === "string") return found;
      const source = found;
      // A gallery model goes for texturing only with packed UVs (texturing.ts): refused before anything is uploaded or spent.
      if (name === "tripo_texture_model" && source && "stem" in source) {
        const unready = uvRefusal(deps.work, source.stem);
        if (unready) return unready;
      }
      // An id Cascade sent or saved whose file the gallery no longer has as it was (an earlier version: say before Add UVs).
      if (name === "tripo_texture_model" && source && "id" in source && Object.values(ledger()).includes(source.id))
        return `the Tripo model ${source.id} was made from a gallery file that has changed since, or is not in this gallery: Cascade cannot check its UVs. Give the gallery model's name instead: Cascade checks its UVs and sends it as it is now`;
      const pictures = picturesOf(args);
      if (typeof pictures === "string") return pictures;
      if (spec.fresh || spec.delivers === "pictures") {
        if (name === "tripo_multiview_to_model" ? !text(args.front) : name !== "tripo_text_to_model" && !text(args.picture)) return name === "tripo_multiview_to_model" ? "give the front view (and at least one other)" : "give the picture (its file name)";
        if (!stemOf(args.name)) return 'give the gallery name to save it under ("treasure-chest")';
      }
      for (const k of ["prompt_text", "negative_prompt"]) if (codePoints(text(args[k])) > MAX_PROMPT) return `${k} is longer than Tripo takes (${MAX_PROMPT} characters); say it in fewer words`;
      if (name === "tripo_export_model" && args.format !== undefined && !EXPORTS.has(String(args.format))) return `the gallery keeps exports as ${[...EXPORTS].join(", ")}`;
      const sourceName = source && "stem" in source ? source.stem : source && "id" in source ? `tripo-${source.id.slice(0, 8)}` : null;
      const base = baseName(spec, args, sourceName);
      const files = outputs(name, spec, args, base);
      const taken = takenName(files, args.replace);
      return taken ?? { source, pictures, base, files };
    }

    function describe(args: Record<string, unknown>): ApprovalRequest {
      const c = check(args);
      const a = withDefaults(name, spec, args);
      if (typeof c === "string") return { tool: name, summary: `Tripo Studio: ${spec.verb} (spends your Tripo Studio credits)`, detail: c, paid: true };
      const src = c.source && "stem" in c.source ? `${c.source.stem}.glb` : c.source && "id" in c.source ? `the Tripo model ${c.source.id.slice(0, 8)}` : null;
      const pics = c.pictures.map((p) => p.name);
      const out = name === "tripo_generate_multiview_images" ? `${c.base}-front/-left/-right/-back.png` : name === "tripo_split_image" ? `${c.base}-1.png, ${c.base}-2.png and so on` : list(c.files);
      const from = name === "tripo_text_to_model" ? "from words" : name === "tripo_multiview_to_model" ? `from ${pics.length} views` : pics.length ? `from the picture ${pics[0]}` : "";
      const summary =
        spec.delivers === "motion" ? `${spec.verb} from words` : spec.fresh ? `${spec.verb} ${out} ${from}` : `${spec.verb} ${src ?? (pics.length ? `the picture ${pics[0]}` : "")} as ${out}`;
      const uploads = [
        ...c.pictures.map((p) => `${p.name} (${kb(fs.statSync(p.abs).size)})`),
        ...(c.source && "stem" in c.source && !c.source.known ? [`${c.source.stem}.glb (${kb(c.source.bytes.length)}), imported first: one more Tripo job`] : []),
      ];
      // A gallery model to texture: its UVs, as checked (check() refused it without packed ones).
      const uvs = name === "tripo_texture_model" && c.source && "stem" in c.source ? texturingOf(deps.work, c.source.stem) : null;
      const words = [
        uvs ? `UVs: ${uvs.words} (Tripo paints onto them)` : "",
        text(a.prompt_text) ? `Words: ${text(a.prompt_text)}` : "",
        text(a.negative_prompt) ? `Without: ${text(a.negative_prompt)}` : "",
        Array.isArray(a.segments) ? `Motion: ${(a.segments as Array<{ prompt?: string; duration_seconds?: number }>).map((s) => `${s.prompt ?? ""} (${s.duration_seconds ?? "?"} s)`).join("; ")}` : "",
      ];
      const more =
        spec.delivers === "animation"
          ? "Then an export bakes the animation into a .glb: one more Tripo job."
          : spec.delivers === "model" && (a.family === "smart_mesh" || a.quad === true)
            ? "Quad and Smart Mesh models come as .fbx: an export converts it to .glb, one more Tripo job."
            : "";
      return {
        tool: name,
        summary: `Tripo Studio: ${summary} (spends your Tripo Studio credits)`,
        detail: [
          ...words,
          uploads.length ? `Uploads to your Tripo Studio account: ${uploads.join("; ")}.` : "",
          settings(a) ? `Settings: ${settings(a)}.` : "",
          more,
          c.files.length ? `Saved in the gallery as ${list(c.files)}${args.replace === true ? " (replacing what has that name)" : ""}${spec.suffix && c.source && "stem" in c.source ? `, at ${c.source.stem}'s own size and place` : ""}.` : "",
          "Tripo jobs spend your Tripo Studio credits; Tripo does not say how many in advance.",
        ]
          .filter(Boolean)
          .join("\n"),
        // Spends credits: asked every time (no "Always" on the card), Deny in focus.
        paid: true,
      };
    }

    async function run(args: Record<string, unknown>): Promise<string | ToolRunResult> {
      const signal = deps.signal();
      const running: { task?: string; picture?: boolean } = {};
      const started = Date.now();
      try {
        const c = check(args);
        if (typeof c === "string") throw new Refused(c);
        const a = withDefaults(name, spec, args);
        const outName = c.base;
        const agreed = new Set(args.replace === true ? c.files.map(stemOfFile) : []);
        const target = c.files.find((f) => inWork(f));
        const targetTime = target ? fs.statSync(inWork(target)!).mtimeMs : 0;
        // The intent: the tool and its arguments, files by their bytes (an upload's key is new each time).
        const logical = Object.fromEntries(Object.entries(a).filter(([k]) => k !== "replace" && k !== "model"));
        for (const p of c.pictures) logical[p.arg] = `picture:${sha256(fs.readFileSync(p.abs))}`;
        const sourceIdentity = c.source && "stem" in c.source ? `file:${sha256(c.source.bytes)}` : c.source && "id" in c.source ? `id:${c.source.id}` : null;

        let imported = false;
        const importIt = async (bytes: Buffer, replacing?: string): Promise<string> => {
          const resource_key = await upload("model", bytes, "application/octet-stream", signal);
          // skip_normalization: keep the model's own size (Forma's are in metres); fitTo puts it back regardless.
          const done = await job("import", "tripo_import_model", { idempotency_key: intentKey(["import_model", sha256(bytes), ...(replacing ? [replacing] : [])]), resource_key, skip_normalization: true }, signal, running);
          const id = done.model_ids?.[0];
          if (!id) throw new TripoSaid("the import job finished without a model");
          remember(bytes, id);
          imported = true;
          return id;
        };
        let sourceId: string | null = null;
        if (c.source) sourceId = "id" in c.source ? c.source.id : (c.source.known ?? (await importIt(c.source.bytes)));

        // The pictures, uploaded: each where this tool takes it.
        const tripoArgs: Record<string, unknown> = Object.fromEntries(Object.entries(a).filter(([k]) => !["model", "name", "replace", "picture", "style_picture", "images", ...(name === "tripo_multiview_to_model" ? VIEWS : [])].includes(k)));
        for (const p of c.pictures) {
          const key = await upload("picture", fs.readFileSync(p.abs), p.type, signal);
          if (p.arg === "picture") tripoArgs[picArg ?? "image_key"] = key;
          else if (p.arg === "style_picture") tripoArgs.style_image_key = key;
          else if (p.arg.startsWith("images.")) tripoArgs.images = { ...(tripoArgs.images as object), [p.arg.slice(7)]: key };
          else tripoArgs[p.arg] = key;
        }
        if (name === "tripo_export_model") tripoArgs.name = outName;
        const label = name.replace(/^tripo_/, "").replace(/_/g, " ");
        const submit = (source: string | null): Promise<Task> =>
          job(label, name, { ...tripoArgs, ...(source ? { source_model_id: source } : {}), idempotency_key: intentKey([name, logical, sourceIdentity, outName, targetTime]) }, signal, running, spec.pictureTask === true);
        let done: Task;
        try {
          done = await submit(sourceId);
        } catch (e) {
          // The model the ledger names is gone from this Tripo account (deleted in Tripo, or another account signed in).
          if (imported || !c.source || !("stem" in c.source) || !(e instanceof TripoSaid) || !GONE.test(e.message)) throw e;
          log("Tripo no longer has the model of this file; importing it again");
          sourceId = await importIt(c.source.bytes, sourceId!);
          done = await submit(sourceId);
        }
        const fit = spec.suffix && c.source && "stem" in c.source ? glbBounds(c.source.bytes) : null;
        const how = `with Tripo Studio in ${took(Date.now() - started)}${imported ? " (uploaded and imported first)" : ""}`;
        const op = name.replace(/^tripo_/, "");

        if (spec.delivers === "motion") {
          if (!done.motion_id) throw new TripoSaid("the motion job finished without a motion");
          const { motion } = await call<{ motion: { title?: string } }>("tripo_get_motion_asset", { motion_id: done.motion_id }, signal).catch(() => ({ motion: {} as { title?: string } }));
          return `Made a motion ${how}: motion_id ${done.motion_id}${motion.title ? ` ("${motion.title}")` : ""}. Animate a rigged model with it: tripo_retarget_model with motion_source "user_generated" and this motion_id.`;
        }
        if (spec.delivers === "pictures") {
          const ids = done.image_ids ?? [];
          if (!ids.length) throw new TripoSaid(`the ${label} job finished without a picture`);
          const saved: string[] = [];
          const pictures: string[] = [];
          for (const [i, id] of ids.entries()) {
            const { image } = await call<{ image: { download_url?: string; result_key?: string } }>("tripo_get_image_asset", { image_id: id }, signal);
            if (!image.download_url) continue;
            const bytes = await download(image.download_url, signal);
            const ext = pictureExt(bytes) ?? "png";
            const view = (VIEWS as readonly string[]).includes(String(image.result_key)) ? String(image.result_key) : null;
            const file = `${placeOf(`${outName}${view ? `-${view}` : ids.length > 1 ? `-${i + 1}` : ""}`, ext, agreed)}.${ext}`;
            // A picture replaced by one of another type: the old one goes, so the gallery shows the new one.
            for (const old of PREVIEW_EXTS) if (old !== ext) fs.rmSync(path.join(deps.work, `${stemOfFile(file)}.${old}`), { force: true });
            saveFile(file, bytes);
            saved.push(file);
            pictures.push(`data:image/${ext === "jpg" ? "jpeg" : ext};base64,${bytes.toString("base64")}`);
          }
          deps.made?.(outName, op);
          deps.emitModels();
          return { text: `Made ${list(saved)} ${how}.`, images: pictures };
        }
        if (spec.delivers === "file") {
          if (!done.export_id) throw new TripoSaid("the export job finished without a file");
          const { export: x } = await call<{ export: { download_url?: string; format?: string } }>("tripo_get_model_export", { export_id: done.export_id }, signal);
          if (!x.download_url) throw new TripoSaid("Tripo has no file for this export yet");
          let bytes = await download(x.download_url, signal);
          const format = String(x.format ?? a.format);
          if (format === "glb") bytes = await plainGlb(bytes);
          const ext = EXPORTS.has(format) ? format : "glb";
          const file = `${placeOf(outName, ext, agreed)}.${ext}`;
          saveFile(file, bytes);
          deps.made?.(outName, op);
          deps.emitModels();
          return `Exported ${c.source && "stem" in c.source ? `${c.source.stem}.glb` : "the model"} as ${file} (${kb(bytes.length)}) ${how}.`;
        }
        if (spec.delivers === "animation") {
          const rigged = done.retarget_result?.model_id ?? sourceId!;
          const baked = await exported(rigged, { format: "glb", animations: [done.task_id] }, "animation bake", signal, running);
          const out = await deliverModel(rigged, placeOf(outName, "glb", agreed), op, fit, signal, running, baked.bytes);
          return {
            text: `Animated ${c.source && "stem" in c.source ? `${c.source.stem}.glb` : "the model"} ${how}: ${list(out.files)}${out.clips.length ? ` with the clip${out.clips.length === 1 ? "" : "s"} ${out.clips.map((x) => `"${x}"`).join(", ")}` : ""}${fit ? `, at the model's own size (${size(out.bounds)})` : ""}. Mograph plays a model's clip.${out.note}`,
            ...(out.picture ? { images: [out.picture] } : {}),
          };
        }
        const ids = done.model_ids ?? [];
        if (!ids.length) throw new TripoSaid(`the ${label} job finished without a model`);
        const made: string[] = [];
        let first: Awaited<ReturnType<typeof deliverModel>> | null = null;
        for (const [i, id] of ids.entries()) {
          const out = await deliverModel(id, placeOf(i ? `${outName}-${i + 1}` : outName, "glb", agreed), op, fit, signal, running);
          first ??= out;
          made.push(...out.files);
        }
        const o = first!;
        const where = fit ? `, at ${c.source && "stem" in c.source ? c.source.stem : "the model"}'s own size and place (${size(o.bounds)})` : `. Size ${size(o.bounds)} (Tripo makes a new model about one unit on its longest side, which Blender and Mograph read as metres)`;
        return {
          text: `Made ${list(made)} ${how}${where}.${o.parts.length ? ` Parts: ${o.parts.join(", ")}.` : ""}${o.note}`,
          ...(o.picture ? { images: [o.picture] } : {}),
        };
      } catch (e) {
        return failed(e, running);
      }
    }

    return {
      definition: { type: "function", function: { name, description: `${spec.about} Spends the user's Tripo Studio credits (asks first).`, parameters: offeredSchema(tool, spec) } },
      requiresApproval: true,
      refuse: (args) => {
        const c = check(args);
        return typeof c === "string" ? c : null;
      },
      describe,
      run,
    };
  }

  /** A read-only tool: Tripo's answer without its links, the gallery's names beside the ids it knows. */
  function readTool(tool: Tool, about: string | null): AgentTool {
    const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>;
    const modelArg = "model_id" in props ? "model_id" : "source_model_id" in props ? "source_model_id" : null;
    return {
      definition: { type: "function", function: { name: tool.name, description: `${about ?? tool.description ?? tool.name} (Links are left out.)`, parameters: offeredSchema(tool, null) } },
      requiresApproval: false,
      run: async (args) => {
        const signal = deps.signal();
        try {
          const a: Record<string, unknown> = { ...args };
          delete a.model;
          if (modelArg && text(args.model)) {
            const m = modelOf(args.model);
            if (typeof m === "string") throw new Refused(m);
            if ("stem" in m && !m.known) throw new Refused(`Tripo does not have ${m.stem}.glb yet (it has not been used in Tripo): there is nothing to read`);
            a[modelArg] = "id" in m ? m.id : m.known;
          }
          const answer = await call<unknown>(tool.name, a, signal);
          const names = galleryNames();
          const out = JSON.stringify(scrub(answer, names));
          return out.length > MAX_READ ? `${out.slice(0, MAX_READ)}... (cut: ask for fewer with page_size)` : out;
        } catch (e) {
          return failed(e, {});
        }
      },
    };
  }

  /** Tripo model id -> the gallery's name for it (the ledger knows each file's model). */
  /** Each gallery model's hash, kept while its file is unchanged: a list is read often, and a model can be large. */
  const hashes = new Map<string, { size: number; mtimeMs: number; hash: string }>();
  function galleryNames(): Map<string, string> {
    const byHash = ledger();
    const out = new Map<string, string>();
    let files: string[] = [];
    try {
      files = fs.readdirSync(deps.work).filter((f) => f.endsWith(".glb"));
    } catch {
      return out;
    }
    for (const f of files) {
      const abs = path.join(deps.work, f);
      let hash: string;
      try {
        const { size, mtimeMs } = fs.statSync(abs);
        const known = hashes.get(f);
        hash = known && known.size === size && known.mtimeMs === mtimeMs ? known.hash : sha256(fs.readFileSync(abs));
        hashes.set(f, { size, mtimeMs, hash });
      } catch {
        continue; // gone since the folder was read
      }
      const id = byHash[hash];
      if (id) out.set(id, f.slice(0, -4));
    }
    for (const f of hashes.keys()) if (!files.includes(f)) hashes.delete(f);
    return out;
  }

  const tools: Record<string, AgentTool> = {};
  for (const tool of deps.conn.tools()) {
    if (TRIPO_PLUMBING.has(tool.name)) continue;
    const spec = TRIPO_JOBS[tool.name];
    if (spec) tools[tool.name] = jobTool(tool, spec);
    else if (tool.name in TRIPO_READS) tools[tool.name] = readTool(tool, TRIPO_READS[tool.name]);
    else if (tool.annotations?.readOnlyHint === true) tools[tool.name] = readTool(tool, null);
    else log(`Tripo offers ${tool.name}, a job Cascade does not offer yet`);
  }
  return tools;
}

/** Tripo's answer without links or their expiry times; `gallery_name` beside a model id the gallery has. */
export function scrub(v: unknown, names: Map<string, string> = new Map()): unknown {
  if (Array.isArray(v)) return v.map((x) => scrub(x, names));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (/(^|_)url$|expires_at$/.test(k)) continue;
      out[k] = scrub(x, names);
      if (k === "model_id" && typeof x === "string" && names.has(x)) out.gallery_name = names.get(x);
    }
    return out;
  }
  return typeof v === "string" ? v.replace(/https?:\/\/\S+/g, "(link)") : v;
}

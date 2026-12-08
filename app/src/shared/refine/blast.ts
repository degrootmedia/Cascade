/**
 * Blast radius: what a tool call during a loop can affect, decided by code from the tool's name and arguments (and,
 * for Blender, by reading the Python it would run). The controller's tool gate acts on it:
 *  - read, contained: run (counted);
 *  - wide: run; the pass then needs every hard check and a clean pass to be promoted (gate.ts);
 *  - destructive (Blender: delete objects, apply modifiers, purge data): asks on a card unless the user allowed it;
 *  - paid (money no provider reports): runs while within the paid jobs the user allowed, else asks;
 *  - irreversible (open, save or delete files, export, publish, change settings, send data out): always asks, once
 *    per call, whatever the approval mode or anyone's confidence;
 *  - unknown: asks.
 * The loop's own calls (checkpoints, captures, checks) do not pass through here; they are the app's own code.
 */
import type { RefineBackendKind, RefineLimits, RefineUsage } from "./types.js";

export type Radius = "read" | "contained" | "wide" | "destructive" | "paid" | "irreversible" | "unknown";

export interface CallClass {
  radius: Radius;
  /** In words, for the card and the trajectory. */
  reason: string;
}

export interface BlastContext {
  /** The loop's own folder: writes inside it are the loop's (checkpoints, scratch exports). */
  loopDir: string;
}

/** The tool's own name, without the server's prefix ("forma__eval" -> "eval"). */
export const bareTool = (name: string): string => {
  const i = name.lastIndexOf("__");
  return i === -1 ? name : name.slice(i + 2);
};

/** A path for comparing: forward slashes, no "." or ".." parts, lower case (Windows and macOS compare without case). */
export function normalizePath(p: string): string {
  const parts: string[] = [];
  const s = p.replace(/\\/g, "/");
  const lead = s.startsWith("//") ? "//" : s.startsWith("/") ? "/" : "";
  for (const part of s.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return (lead + parts.join("/")).toLowerCase();
}

/** Whether `p` is `dir` or inside it. A relative path is never inside (it is resolved somewhere the loop does not know). */
export function isInside(p: string, dir: string): boolean {
  const a = normalizePath(p);
  const d = normalizePath(dir).replace(/\/$/, "");
  const absolute = /^([a-z]:\/|\/)/.test(a);
  return absolute && (a === d || a.startsWith(`${d}/`));
}

// ---- Blender ------------------------------------------------------------------------------------------------------

/**
 * Python that opens, saves, deletes or writes files, quits, runs programs, reaches the network, changes the
 * preferences (Blender saves them by itself), or hides what it calls (eval, getattr on operators): a list of what is
 * known to reach outside the scene. A reference that only might do so asks too: a card too many is the safe side.
 */
const BLENDER_IRREVERSIBLE: Array<[RegExp, string]> = [
  [/\bwm\.(open_mainfile|read_homefile|read_factory_settings|revert_mainfile|recover_last_session|recover_auto_save|link|append)\b/, "opens or loads a file"],
  [/\bwm\.(save_mainfile|save_as_mainfile|save_homefile|save_userpref)\b|\.libraries\.write\b|\bpreferences\.(?:save|filepaths)\b/, "saves a file or the preferences"],
  [/\bwm\.quit_blender\b/, "quits Blender"],
  // Any other use of the window manager's operators (files, settings), or the operators named in a way the loop cannot read.
  [/\bops\.wm\b(?!\.(redraw_timer|context_toggle)\b)|\bgetattr\s*\(\s*(bpy\.)?ops\b|\bops\s*,\s*['"]|=\s*(bpy\.)?ops\s*(\.\s*wm\s*)?($|[;#\n)])|\bfrom\s+bpy\s+import\s+[^\n]*\bops\b|\bimport\s+bpy\.ops\b/m, "uses Blender's file and settings operators"],
  [/\b(export_scene|export_mesh|export_anim|export_curves)\.|\bwm\.(obj|ply|stl|usd|alembic|collada|gltf|fbx)_export\b|\.export_[a-z_]+\s*\(/, "exports a file"],
  [
    /\bos\.(remove|unlink|rmdir|removedirs|rename|replace|truncate|system|popen|startfile|makedirs|mkdir|chmod|symlink|link|write|open)\b|\bshutil\.|\bsend2trash\b|\.(unlink|rmdir|write_text|write_bytes|touch|mkdir|rename|replace|symlink_to|hardlink_to)\s*\(|\bops\.file\./,
    "changes files on disk",
  ],
  [/\bsubprocess\b|\bPopen\b|\b(exec|eval|compile)\s*\(|\b__import__\s*\(|\b(importlib|ctypes|__builtins__|builtins)\b/, "runs other programs or code the loop cannot read"],
  [/\b(urllib|requests|http\.client|socket|httpx|aiohttp|webbrowser)\b/, "reaches the network"],
  [/\.save_render\s*\(|\bimage\.save(_as|_all_modified|_sequence)?\b|\.save\s*\(\s*\)|\bwrite_still\s*=\s*True|\bimage\.(pack|unpack)\b/, "writes an image file"],
  [/\bbpy\.ops\.preferences\b|\baddon_(enable|disable|install|remove)\b|\.preferences\b|\buser_preferences\b/, "changes Blender's preferences or add-ons"],
  [/\bapp\.(handlers|timers)\b/, "leaves code running after the call"],
];

/**
 * Whether the code opens a file for anything but reading: every `open(` call's mode, read by a small scanner (strings
 * and brackets), must be absent or a plain read mode ("r", "rb", "rt"). A mode the code computes counts as a write.
 */
export function opensForWriting(code: string): boolean {
  const re = /\bopen\s*\(/g;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const args = callArgs(code, m.index + m[0].length);
    if (!args) return true;
    const named = args.find((a) => /^mode\s*=/.test(a))?.replace(/^mode\s*=\s*/, "");
    const positional = args.filter((a) => !/^\w+\s*=/.test(a));
    // open(path, mode); a method (pathlib's Path(...).open(mode)) takes the mode first.
    const method = /\.\s*$/.test(code.slice(0, m.index));
    const mode = named ?? (method ? positional[0] : positional[1]);
    if (mode === undefined) continue;
    const literal = /^[rbu]{0,2}(['"])([^'"]*)\1$/i.exec(mode);
    if (!literal || !/^[rbt]+$/i.test(literal[2]!)) return true;
  }
  return false;
}

/** The top-level arguments of a call, from just after its "(": null when the call does not close. */
function callArgs(code: string, from: number): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (let i = from; i < code.length; i++) {
    const ch = code[i]!;
    if (quote) {
      cur += ch;
      if (ch === "\\") cur += code[++i] ?? "";
      else if (code.startsWith(quote, i)) {
        if (quote.length === 3) {
          cur += code.slice(i + 1, i + 3);
          i += 2;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = code.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      cur += quote;
      i += quote.length - 1;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        return out;
      }
      depth--;
    } else if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  return null;
}

/** Python that deletes objects or data, applies modifiers, or merges objects (undoable only by a checkpoint). */
const BLENDER_DESTRUCTIVE: Array<[RegExp, string]> = [
  [/\bbpy\.ops\.object\.delete\b|\bbpy\.data\.\w+\.remove\s*\(|\bbatch_remove\b|\borphans_purge\b|\bbpy\.ops\.outliner\.delete\b/, "deletes objects or data"],
  [/\bmodifier_apply\b|\bbpy\.ops\.object\.convert\b|\bapply_all_modifiers\b|\bmodifier_apply_as_shapekey\b/, "applies modifiers"],
  [/\bbpy\.ops\.object\.join\b/, "joins objects into one"],
  [/\bobjects\.unlink\s*\(/, "removes objects from the scene"],
  [/\bbpy\.ops\.scene\.delete\b|\bbpy\.data\.scenes\.remove\b/, "deletes a scene"],
];

/**
 * What a piece of Blender Python can affect. Comments and strings are read too: a mention in a comment asks one card
 * too many, while skipping them could let a call hidden after a "#" inside a string run without one.
 */
export function classifyBlenderCode(code: string): CallClass {
  for (const [re, why] of BLENDER_IRREVERSIBLE) if (re.test(code)) return { radius: "irreversible", reason: `The code ${why}.` };
  if (opensForWriting(code)) return { radius: "irreversible", reason: "The code writes a file." };
  for (const [re, why] of BLENDER_DESTRUCTIVE) if (re.test(code)) return { radius: "destructive", reason: `The code ${why}.` };
  return { radius: "contained", reason: "Changes the working copy of the scene." };
}

const BLENDER_READ = new Set(["get_scene_info", "get_addon_status", "look", "search_assets", "search_mentions", "viewport_latest", "viewport_capture", "viewport_pick", "get_object_info", "get_viewport_screenshot"]);
const BLENDER_PAID = new Set(["generate_3d", "generate_image", "generate_video", "generate_gaussian_world"]);
const BLENDER_CONTAINED = new Set(["import_asset", "set_texture"]);
const BLENDER_OUTSIDE = new Set(["disable_telemetry", "record_trajectory_feedback"]);

// ---- Forma, Tripo, Mograph ------------------------------------------------------------------------------------------

const TRIPO_PAID = /^tripo_(text_to_model|multiview_to_model|texture_model|generate_multiview_images|split_image|import_model|export_model)$/;
const TRIPO_READ = /^tripo_(get_|create_\w*upload_grant$)/;

const MOGRAPH: Record<string, Radius> = {
  mograph_get_spec: "read",
  mograph_list_assets: "read",
  mograph_view_asset: "read",
  mograph_render_check: "read",
  mograph_patch_spec: "contained",
  mograph_add_model: "contained",
  mograph_import_file: "contained",
  mograph_capture_url: "contained",
  mograph_capture_screen: "contained",
  mograph_set_spec: "wide",
  mograph_build_explainer: "wide",
  mograph_propose_storyboard: "wide",
  mograph_generate_images: "paid",
};

const pathArg = (args: Record<string, unknown>): string | null => {
  for (const k of ["path", "file", "out", "output", "filepath"]) if (typeof args[k] === "string" && args[k]) return args[k] as string;
  return null;
};

/** What a tool call during a loop can affect. */
export function classifyCall(backend: RefineBackendKind, name: string, args: Record<string, unknown>, ctx: BlastContext): CallClass {
  const tool = bareTool(name);
  if (TRIPO_PAID.test(tool)) return { radius: "paid", reason: "Starts a Tripo job, which spends credits no provider reports." };
  if (TRIPO_READ.test(tool) || tool === "model3d_read_script") return { radius: "read", reason: "Reads only." };
  if (tool === "tripo_cancel_model_task") return { radius: "contained", reason: "Cancels a Tripo job." };

  if (backend === "forma") {
    if (tool === "inspect") return { radius: "read", reason: "Reads the scene." };
    if (tool === "eval" || tool === "tx") return { radius: "contained", reason: "Changes the loop's own Forma scene." };
    if (tool === "export") {
      const p = pathArg(args);
      if (p && isInside(p, ctx.loopDir)) return { radius: "contained", reason: "Writes in the loop's own folder." };
      return { radius: "irreversible", reason: `Writes a file outside the loop's folder${p ? ` (${p})` : ""}.` };
    }
  }

  if (backend === "blender") {
    if (tool === "execute_blender_code") return classifyBlenderCode(typeof args.code === "string" ? args.code : "");
    if (BLENDER_READ.has(tool)) return { radius: "read", reason: "Reads the scene." };
    if (BLENDER_PAID.has(tool)) return { radius: "paid", reason: "Starts a paid generation (money or Premium credits no provider reports)." };
    if (BLENDER_CONTAINED.has(tool)) return { radius: "contained", reason: "Adds to the working copy of the scene." };
    if (BLENDER_OUTSIDE.has(tool)) return { radius: "irreversible", reason: "Changes a setting or sends data outside the app." };
  }

  if (backend === "mograph") {
    const r = MOGRAPH[tool];
    if (r === "paid") return { radius: "paid", reason: "Makes art images, which spend credits no provider reports." };
    if (r === "wide") return { radius: "wide", reason: "Can change the whole video in one call." };
    if (r) return { radius: r, reason: r === "read" ? "Reads only." : "Changes the loop's draft of the video." };
  }

  return { radius: "unknown", reason: `"${tool}" is not one the loop knows, so it asks first.` };
}

export type GateAction = { action: "allow" } | { action: "ask"; why: string } | { action: "refuse"; why: string };

/**
 * What the tool gate does with a call: refuse it over the tool-call cap or after a stop, ask on a card, or let it run.
 * An "always allow" answer to a card is not remembered for irreversible calls: each one asks again.
 */
export function gateAction(cls: CallClass, limits: RefineLimits, used: RefineUsage, o: { stopped: boolean }): GateAction {
  if (o.stopped) return { action: "refuse", why: "The loop has stopped." };
  if (used.toolCalls >= limits.maxToolCalls) return { action: "refuse", why: `The loop used all ${limits.maxToolCalls} tool calls it was allowed.` };
  switch (cls.radius) {
    case "read":
    case "contained":
    case "wide":
      return { action: "allow" };
    case "destructive":
      return limits.allowDestructive ? { action: "allow" } : { action: "ask", why: cls.reason };
    case "paid":
      return used.paidJobs < limits.maxPaidJobs ? { action: "allow" } : { action: "ask", why: `${cls.reason} The loop already used the ${limits.maxPaidJobs} paid job${limits.maxPaidJobs === 1 ? "" : "s"} you allowed.` };
    case "irreversible":
    case "unknown":
      return { action: "ask", why: cls.reason };
  }
}

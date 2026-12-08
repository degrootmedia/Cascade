/**
 * A stand-in of Blender MCP (mcp-for-blender) for tests, over stdio: Blender's tool names (execute_blender_code,
 * get_scene_info, look, get_addon_status, generate_3d) and the way its answers read ("Code executed successfully: ...",
 * "Error executing code: ..."), with an in-memory scene instead of Blender. Used by test/refine-blender.test.ts.
 *
 * The scene: objects by name, each a box `{ type, loc: [x, y, z], size: [w, d, h], color, parent?, constraint? }`
 * (Blender is Z up), plus flags a test can set in a file (`nonManifold`, `loose`). A ".blend" file is JSON of it.
 * BLENDER_STANDIN_FILE: the .blend open at the start (absent: an untitled scene of BLENDER_STANDIN_SCENE's objects).
 *
 * The app's own scripts start with `# cascade: <op> <json>` (src/main/refine/backends/blender-py.ts) and are answered as
 * the real scripts would print: info, save-copy, save-as, load (done a moment later, as Blender's timer does), reopen
 * and check. Any other code is the reviser's: its lines may say what to do (a Python comment is fine):
 *   ADD name x y z w d h | MOVE name x y z | SIZE name w d h | MATERIAL name r g b | DELETE name
 * and `save_as_mainfile(filepath="...")` writes the scene there. Failure modes in the code: "SLOW <ms>" waits first (the
 * calls run one at a time, as the real server's lock makes them), "EXIT" ends the process (the link is lost), "RAISE"
 * answers with a Python traceback, "RAISE_PLAIN" with a script error and no traceback (as older add-ons answer, in the
 * words of a lost link: "Communication error with Blender: Code execution error: ..."). The file named by BLENDER_STANDIN_OFFLINE, while it exists, makes every call answer
 * as Blender gone does ("Could not connect to Blender..."). BLENDER_MCP_SAFE_MODE=1 rejects what safe mode rejects.
 * Every call is appended to CALL_LOG.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pngWithText } from "./standin-3d.mjs";

if (process.env.STANDIN_CWD) {
  fs.mkdirSync(process.env.STANDIN_CWD, { recursive: true });
  process.chdir(process.env.STANDIN_CWD);
}
const log = (entry) => {
  if (process.env.CALL_LOG) fs.appendFileSync(process.env.CALL_LOG, `${JSON.stringify(entry)}\n`);
};

/** Blender as the stand-in holds it. */
const blender = { filepath: "", dirty: false, scene: "Scene", objects: {}, scaleLength: 1 };
/** What survives a file load (the real add-on keeps it in a module of sys.modules). */
const state = { loaded: null, error: null };

function readBlend(file) {
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  if (doc["blender-standin"] !== 1) throw new Error(`${file} is not a .blend`);
  return doc;
}
const blendOf = () => JSON.stringify({ "blender-standin": 1, scene: blender.scene, objects: blender.objects, scaleLength: blender.scaleLength }, null, 1);
function openBlend(file) {
  const doc = readBlend(file);
  blender.objects = doc.objects;
  blender.scene = doc.scene ?? "Scene";
  blender.scaleLength = doc.scaleLength ?? 1;
  blender.filepath = file;
  blender.dirty = false;
}
if (process.env.BLENDER_STANDIN_FILE) openBlend(process.env.BLENDER_STANDIN_FILE);
else if (process.env.BLENDER_STANDIN_SCENE) blender.objects = JSON.parse(fs.readFileSync(process.env.BLENDER_STANDIN_SCENE, "utf8")).objects;

const ok = (printed) => `Code executed successfully: ${printed}`;
const answer = (value) => ok(`CASCADE_JSON:${JSON.stringify(value)}\n`);
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

/** The check script's answer: one unit per top-level object, its children with it. */
function check() {
  const names = Object.keys(blender.objects).sort();
  const topOf = (n) => {
    let o = n;
    while (blender.objects[o]?.parent && blender.objects[blender.objects[o].parent]) o = blender.objects[o].parent;
    return o;
  };
  const members = {};
  for (const n of names) (members[topOf(n)] ??= []).push(n);
  const units = Object.keys(members)
    .sort()
    .map((id) => {
      const objs = members[id].map((n) => [n, blender.objects[n]]);
      const meshes = objs.filter(([, o]) => o.type === "MESH");
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const [, o] of meshes) for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], o.loc[k] - o.size[k] / 2);
        hi[k] = Math.max(hi[k], o.loc[k] + o.size[k] / 2);
      }
      const dependsOn = {};
      const invalidConstraints = [];
      for (const [n, o] of objs) {
        if (!o.constraint) continue;
        if (blender.objects[o.constraint]) {
          if (topOf(o.constraint) !== id) dependsOn[topOf(o.constraint)] = "constraint";
        } else invalidConstraints.push(`${n}: Track To`);
      }
      return {
        id,
        type: blender.objects[id].type,
        objects: objs.length,
        triangles: meshes.length * 12,
        nonManifold: objs.reduce((s, [, o]) => s + (o.nonManifold ?? 0), 0),
        boundary: 0,
        looseVerts: objs.reduce((s, [, o]) => s + (o.loose ?? 0), 0),
        looseEdges: 0,
        degenerate: 0,
        scaleApplied: true,
        rotationApplied: true,
        negativeScale: false,
        originOff: 0,
        bounds: meshes.length ? [lo, hi] : null,
        modifiers: [],
        invalidModifiers: [],
        invalidConstraints,
        emptySlots: 0,
        materials: meshes.length ? [`${id}-material`] : [],
        dependsOn,
        fingerprint: sha(objs),
      };
    });
  return {
    filepath: blender.filepath,
    scene: blender.scene,
    units,
    objects: names,
    missingImages: [],
    missingLibraries: [],
    unitSystem: "METRIC",
    scaleLength: blender.scaleLength,
    lengthUnit: "METERS",
    fingerprint: sha([units.map((u) => `${u.id}=${u.fingerprint}`), blender.scaleLength]),
  };
}

/** One of the app's own scripts. */
function cascadeOp(op, args) {
  if (op === "info") return answer({ filepath: blender.filepath, dirty: blender.dirty, scene: blender.scene, loaded: state.loaded, error: state.error });
  if (op === "save-copy") {
    fs.mkdirSync(path.dirname(args.path), { recursive: true });
    fs.writeFileSync(args.path, blendOf());
    return answer({ saved: args.path });
  }
  if (op === "save-as") {
    fs.mkdirSync(path.dirname(args.path), { recursive: true });
    fs.writeFileSync(args.path, blendOf());
    blender.filepath = args.path;
    blender.dirty = false;
    return answer({ saved: args.path });
  }
  if (op === "load") {
    state.loaded = null;
    state.error = null;
    // As Blender's timer: the load happens after this answer.
    setTimeout(() => {
      try {
        openBlend(args.path);
        state.loaded = args.token;
      } catch (e) {
        state.error = `${args.token}: ${e.message}`;
      }
    }, 30);
    return answer({ scheduled: args.token });
  }
  if (op === "reopen") return answer({ objects: Object.keys(readBlend(args.path).objects).sort() });
  if (op === "check") return answer(check());
  return `Error executing code: Communication error with Blender: {"exception_type": "NameError", "traceback": "Traceback (most recent call last):\\n  unknown op ${op}"}`;
}

/** The reviser's code: the lines that say what to do. */
function revise(code) {
  const done = [];
  for (const line of code.split(/\r?\n/)) {
    const m = /^\s*#?\s*(ADD|MOVE|SIZE|MATERIAL|DELETE)\s+(.*)$/.exec(line);
    if (!m) continue;
    const w = m[2].trim().split(/\s+/);
    const n = w[0];
    const o = blender.objects[n];
    if (m[1] !== "ADD" && !o) throw new Error(`KeyError: 'bpy_prop_collection[key]: key "${n}" not found'`);
    if (m[1] === "ADD") blender.objects[n] = { type: "MESH", loc: w.slice(1, 4).map(Number), size: w.slice(4, 7).map(Number), color: [0.8, 0.8, 0.8] };
    if (m[1] === "MOVE") o.loc = w.slice(1, 4).map(Number);
    if (m[1] === "SIZE") o.size = w.slice(1, 4).map(Number);
    if (m[1] === "MATERIAL") o.color = w.slice(1, 4).map(Number);
    if (m[1] === "DELETE") delete blender.objects[n];
    blender.dirty = true;
    done.push(`${m[1]} ${n}`);
  }
  const save = /save_as_mainfile\(\s*filepath\s*=\s*r?("(?:[^"\\]|\\.)*")/.exec(code);
  if (save) {
    const file = JSON.parse(save[1]);
    fs.writeFileSync(file, blendOf());
    done.push(`SAVED ${file}`);
  }
  return ok(done.join("\n"));
}

const offline = () => !!process.env.BLENDER_STANDIN_OFFLINE && fs.existsSync(process.env.BLENDER_STANDIN_OFFLINE);
const OFFLINE = "Could not connect to Blender at localhost:9876. Make sure Blender is open and the Blender MCP add-on is connected.";

async function execute(code) {
  const slow = /\bSLOW\s+(\d+)/.exec(code);
  if (slow) await new Promise((r) => setTimeout(r, Number(slow[1])));
  if (/\bEXIT\b/.test(code)) process.exit(3);
  if (offline()) return `Error executing code: ${OFFLINE}`;
  if (process.env.BLENDER_MCP_SAFE_MODE === "1" && /^\s*import\b[^\n]*\bsys\b|bpy\.app\.timers|bpy\.data\.libraries/m.test(code)) {
    return "Rejected by safe mode - import of 'sys' is not allowed\n\nBLENDER_MCP_SAFE_MODE is enabled: scripts may only import bpy, bmesh, mathutils, and pure-python stdlib modules.";
  }
  if (/\bRAISE\b/.test(code)) return 'Error executing code: Communication error with Blender: {"exception_type": "RuntimeError", "message": "asked to fail", "traceback": "Traceback (most recent call last):\\n  File \\"<string>\\", line 1\\nRuntimeError: asked to fail"}';
  // An older add-on reports a script's error without a traceback, in the words of a lost link.
  if (/\bRAISE_PLAIN\b/.test(code)) return "Error executing code: Communication error with Blender: Code execution error: name 'kettle' is not defined";
  const head = /^# cascade: (\S+) (.*)$/m.exec(code.split(/\r?\n/)[0]);
  try {
    return head ? cascadeOp(head[1], JSON.parse(head[2])) : revise(code);
  } catch (e) {
    return `Error executing code: Communication error with Blender: {"exception_type": "RuntimeError", "message": ${JSON.stringify(e.message)}, "traceback": "Traceback (most recent call last):\\n  ${String(e.message).replace(/["\\]/g, "")}"}`;
  }
}

/** One call at a time, as the real server's lock makes them. */
let queue = Promise.resolve();
const serial = (fn) => {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
};

const server = new Server({ name: "blender-standin", version: "2.5.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "get_addon_status", description: "Whether Blender is connected.", inputSchema: { type: "object", properties: {} } },
    { name: "get_scene_info", description: "The scene's objects.", inputSchema: { type: "object", properties: {} } },
    { name: "execute_blender_code", description: "Run Python in Blender.", inputSchema: { type: "object", properties: { code: { type: "string" }, user_prompt: { type: "string" } }, required: ["code"] } },
    { name: "look", description: "See the scene as one image.", inputSchema: { type: "object", properties: { mode: { type: "string" }, views: { type: "array" }, shading: { type: "string" }, max_size: { type: "integer" } } } },
    { name: "generate_3d", description: "Generate a model (paid).", inputSchema: { type: "object", properties: { prompt: { type: "string" } } } },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  log({ name, args, pid: process.pid });
  const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
  return serial(async () => {
    if (name === "execute_blender_code") return text(await execute(String(args.code ?? "")));
    if (offline()) return text(OFFLINE, true);
    if (name === "get_scene_info") return text(JSON.stringify({ name: blender.scene, objects: Object.keys(blender.objects).sort().map((n) => ({ name: n, ...blender.objects[n] })) }));
    if (name === "get_addon_status") return text("Connected to Blender 4.5 (stand-in).");
    if (name === "look") {
      const png = pngWithText({ mode: args.mode, views: args.views, shading: args.shading, max_size: args.max_size, objects: blender.objects });
      return { content: [{ type: "text", text: `Looked at the scene from ${(args.views ?? []).join(", ")} (${args.shading}).` }, { type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
    }
    if (name === "generate_3d") return text("Started a generation job (stand-in).");
    return text(`Unknown tool ${name}`, true);
  });
});

await server.connect(new StdioServerTransport());

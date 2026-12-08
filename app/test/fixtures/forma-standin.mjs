/**
 * A stand-in of Forma's MCP server (forma-3d's forma-mcp) for tests, over stdio: the same four tools (eval, inspect,
 * tx, export) and the same habits: `out` / `path` / `paths` are written exactly where they say, a `.png` also comes
 * back as a picture, a script containing "EMPTY" fails as a rolled-back strict eval does, and one containing "NOWRITE"
 * fails as an eval whose file could not be written does (after the scene changed). Every call that reaches it
 * is appended to the file named by CALL_LOG, with its arguments and the process id, so a test can see the paths it
 * was given and which process got them. Used by
 * test/model3d.test.ts. (Forma itself is GPL-3.0 and is not a dependency of Cascade.)
 *
 * With FORMA_STANDIN_PARTS=1 it keeps a scene of named boxes instead (test/refine-forma.test.ts), in a tiny language:
 *   part NAME box W D H at X Y Z [color R G B] [open] [mat M]   a box (metres, Z up, centred at X Y Z); "open" leaves
 *                                                        its top off; parts of one "mat" share that material
 *   move NAME X Y Z | size NAME W D H | color NAME R G B | delete NAME
 *   NAME = NAME | unwrap(...)                            Forma's unwrap: the part gets packed UVs (3 x 2 atlas; a part
 *                                                        named "...Overlap..." gets overlapping ones)
 * Lines starting with "#" are comments. An unknown line or part fails the whole evaluation, rolled back as Forma's
 * strict evals are ("ERR: line N: ..."). Eval and inspect answer with a line per part (`WT=ok NM=0 ... size=[…]`; an
 * open box is `WT=open`); `inspect {lint: true}` finds a part a hair (2 mm or less) away from another (NEAR_GAP); tx
 * reset/undo/checkpoint/rollback work on the scene; export writes a real .glb of the scene (one node per part, the
 * same bytes for the same scene) and a .png carrying the scene and the view as JSON (standin-3d.mjs).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { glbOfBoxes, pngWithText } from "./standin-3d.mjs";

/** An 8 x 8 red square (a real PNG). */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4o6GBFTEMLQkAe3tLAfuiUfAAAAAASUVORK5CYII=";

// Like the real server, a relative path lands in the process's working folder. STANDIN_CWD moves that folder into a
// scratch one, so a test run with a broken guard writes there and not into the repository.
if (process.env.STANDIN_CWD) {
  fs.mkdirSync(process.env.STANDIN_CWD, { recursive: true });
  process.chdir(process.env.STANDIN_CWD);
}

const log = (entry) => {
  if (process.env.CALL_LOG) fs.appendFileSync(process.env.CALL_LOG, `${JSON.stringify(entry)}\n`);
};

/** Write each file where it is told; the pictures come back too. */
function write(paths) {
  const lines = [];
  const pictures = [];
  for (const p of paths) {
    const dir = path.dirname(p);
    if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
    if (p.toLowerCase().endsWith(".png")) {
      fs.writeFileSync(p, Buffer.from(PNG, "base64"));
      pictures.push({ type: "image", data: PNG, mimeType: "image/png" });
      lines.push(`OK rendered 512x512 iso preview '${p}'`);
    } else {
      fs.writeFileSync(p, Buffer.from("glTF stand-in"));
      lines.push(`OK exported '${p}' V=8 F=6 WT=ok NM=0`);
    }
  }
  return { lines, pictures };
}

const server = new Server({ name: "forma-standin", version: "0.4.5" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "eval", description: "Run Forma-Pipe; out[] exports.", inputSchema: { type: "object", properties: { code: { type: "string" }, out: { type: "array", items: { type: "string" } }, scene: { type: "boolean" }, view: { type: "string" } }, required: ["code"] } },
    { name: "inspect", description: "Scene invariants, lint.", inputSchema: { type: "object", properties: { lint: { type: "boolean" } } } },
    { name: "tx", description: "Snapshots.", inputSchema: { type: "object", properties: { action: { type: "string" } }, required: ["action"] } },
    { name: "export", description: "Export files.", inputSchema: { type: "object", properties: { path: { type: "string" }, paths: { type: "array", items: { type: "string" } }, scene: { type: "boolean" } } } },
  ],
}));

// ---- the parts mode ------------------------------------------------------------------------------------------------

const PARTS = process.env.FORMA_STANDIN_PARTS === "1";
/** The scene: [name, box] in the order the parts were made; each state is a new array (undo keeps the old ones). */
let scene = [];
let undo = [];
let checkpoints = new Map();
const num = (s) => {
  const v = Number(s);
  if (!Number.isFinite(v)) throw new Error(`not a number: ${s}`);
  return v;
};
const fmt = (v) => Number(v.toFixed(4)).toString();

/** The scene after a script, or the error of its first bad line. */
function run(code, from) {
  const parts = new Map(from.map(([n, p]) => [n, { ...p }]));
  const lines = String(code).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const w = line.split(/\s+/);
    const need = (n) => {
      if (!parts.has(n)) throw new Error(`line ${i + 1}: no part named '${n}'`);
      return parts.get(n);
    };
    try {
      if (w[0] === "part" && w[2] === "box" && w[6] === "at") {
        const p = { w: num(w[3]), d: num(w[4]), h: num(w[5]), x: num(w[7]), y: num(w[8]), z: num(w[9]) };
        const c = w.indexOf("color");
        if (c > 0) p.color = [num(w[c + 1]), num(w[c + 2]), num(w[c + 3])];
        if (w.includes("open")) p.open = true;
        const m = w.indexOf("mat");
        if (m > 0) p.material = w[m + 1];
        if (!(p.w > 0 && p.d > 0 && p.h > 0)) throw new Error(`line ${i + 1}: invariant violation on '${w[1]}': empty result (auto-rolled back)`);
        parts.set(w[1], p);
      } else if (/^[A-Za-z_]\w*\s*=\s*[A-Za-z_]\w*\s*\|\s*unwrap\(.*\)$/.test(line)) {
        // Forma's `p = p | unwrap(...)` (2026-12-08): the part gets UVs, packed (see glbOfBoxes).
        const [, to, of] = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)/.exec(line);
        if (to !== of) throw new Error(`line ${i + 1}: the stand-in unwraps a part into itself only`);
        need(of).uv = true;
      } else if (w[0] === "move") Object.assign(need(w[1]), { x: num(w[2]), y: num(w[3]), z: num(w[4]) });
      else if (w[0] === "size") Object.assign(need(w[1]), { w: num(w[2]), d: num(w[3]), h: num(w[4]) });
      else if (w[0] === "color") need(w[1]).color = [num(w[2]), num(w[3]), num(w[4])];
      else if (w[0] === "delete") {
        need(w[1]);
        parts.delete(w[1]);
      } else throw new Error(`line ${i + 1}: unknown statement '${w[0]}'`);
    } catch (e) {
      const m = String(e.message);
      throw new Error(m.startsWith("line ") ? m : `line ${i + 1}: ${m}`);
    }
  }
  return [...parts.entries()];
}

const partLine = ([n, p]) => {
  const lo = [p.x - p.w / 2, p.y - p.d / 2, p.z - p.h / 2];
  const hi = [p.x + p.w / 2, p.y + p.d / 2, p.z + p.h / 2];
  return `- ${n}: V=8 F=${p.open ? 10 : 12} WT=${p.open ? "open" : "ok"} NM=0 B=0 g=0 vol=${fmt(p.w * p.d * p.h)} bbox=[${lo.map(fmt).join(",")}]..[${hi.map(fmt).join(",")}] size=[${fmt(p.w)},${fmt(p.d)},${fmt(p.h)}]`;
};
const listing = (s) => [`OK [1ms] parts=${s.length}`, ...s.map(partLine)].join("\n");

/** Parts a hair away from another: their boxes overlap on two axes and leave a gap of 2 mm or less on the third. */
function lint(s) {
  const found = [];
  const box = (p) => [
    [p.x - p.w / 2, p.x + p.w / 2],
    [p.y - p.d / 2, p.y + p.d / 2],
    [p.z - p.h / 2, p.z + p.h / 2],
  ];
  for (let i = 0; i < s.length; i++)
    for (let j = i + 1; j < s.length; j++) {
      const a = box(s[i][1]);
      const b = box(s[j][1]);
      const gaps = [0, 1, 2].map((k) => Math.max(b[k][0] - a[k][1], a[k][0] - b[k][1]));
      const apart = gaps.filter((g) => g > 1e-9);
      if (apart.length === 1 && apart[0] <= 0.002 + 1e-9 && gaps.filter((g) => g < -1e-9).length === 2) {
        const vol = (p) => p.w * p.d * p.h;
        const [small, big] = vol(s[i][1]) <= vol(s[j][1]) ? [s[i][0], s[j][0]] : [s[j][0], s[i][0]];
        found.push(`WARN NEAR_GAP ${small}: ${fmt(apart[0] * 1000)} mm gap to ${big}`);
      }
    }
  return found.length ? `${found.length} finding(s)\n${found.join("\n")}` : "OK lint: 0 findings";
}

/** Write the scene where it is told: a .glb of it, a .png of a view, anything else as stand-in bytes. */
function writeScene(paths, view, size) {
  const lines = [];
  const pictures = [];
  for (const p of paths) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const ext = path.extname(p).toLowerCase();
    if (ext === ".png") {
      const png = pngWithText({ view: view ?? "iso", size: size ?? 512, parts: Object.fromEntries(scene) });
      fs.writeFileSync(p, png);
      pictures.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
      lines.push(`OK rendered ${size ?? 512}x${size ?? 512} scene ${view ?? "iso"} preview '${p}' (parts=${scene.length})`);
    } else if (ext === ".glb") {
      const glb = glbOfBoxes(scene);
      fs.writeFileSync(p, glb);
      lines.push(`OK exported multi-node scene '${p}' (${glb.length} bytes, parts=${scene.length})`);
    } else {
      fs.writeFileSync(p, Buffer.from(`stand-in ${ext} of ${scene.map(([n]) => n).join(",")}`));
      lines.push(`OK exported '${p}'`);
    }
  }
  return { lines, pictures };
}

function partsCall(name, args) {
  const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
  if (name === "eval") {
    let next;
    try {
      next = run(args.code ?? "", scene);
    } catch (e) {
      return text(`ERR: ${e.message}`, true);
    }
    undo.push(scene);
    scene = next;
    const { lines, pictures } = writeScene(Array.isArray(args.out) ? args.out : [], args.view, args.size);
    return { content: [{ type: "text", text: [listing(scene), ...lines].join("\n") }, ...pictures] };
  }
  if (name === "inspect") {
    if (args.lint) return text(lint(scene));
    if (args.part) {
      const p = scene.find(([n]) => n === args.part);
      return p ? text(partLine(p)) : text(`ERR: no part named '${args.part}'`, true);
    }
    return text(listing(scene));
  }
  if (name === "tx") {
    const tag = args.tag ?? "default";
    if (args.action === "reset") {
      scene = [];
      undo = [];
      checkpoints = new Map();
    } else if (args.action === "undo") scene = undo.pop() ?? [];
    else if (args.action === "checkpoint") checkpoints.set(tag, scene);
    else if (args.action === "rollback") {
      if (!checkpoints.has(tag)) return text(`ERR: no checkpoint '${tag}'`, true);
      undo.push(scene);
      scene = checkpoints.get(tag);
    } else return text(`ERR: unknown action '${args.action}'`, true);
    return text(`OK ${args.action} (parts=${scene.length})`);
  }
  if (name === "export") {
    const { lines, pictures } = writeScene([...(args.path ? [args.path] : []), ...(Array.isArray(args.paths) ? args.paths : [])], args.view, args.size);
    return { content: [{ type: "text", text: lines.join("\n") }, ...pictures] };
  }
  return text(`ERR: unknown tool ${name}`, true);
}

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  // The process too: the 3D tab runs its own (a test tells the tab's calls from Chat's by it).
  log({ name, args, pid: process.pid });
  if (PARTS) return partsCall(name, args);
  if (name === "eval") {
    if (String(args.code).includes("EMPTY")) return { content: [{ type: "text", text: "ERR: line 1: invariant violation on 'a': empty result (auto-rolled back)" }], isError: true };
    // The scene changed, then the file could not be written (as Forma answers a path it cannot open): no "line N".
    if (String(args.code).includes("NOWRITE")) return { content: [{ type: "text", text: "ERR: ENOENT: no such file or directory, open 'nowrite.glb'" }], isError: true };
    const { lines, pictures } = write(Array.isArray(args.out) ? args.out : []);
    return { content: [{ type: "text", text: ["OK parts=1", "- part: WT=ok NM=0 size=[0.40,0.40,0.45]", ...lines].join("\n") }, ...pictures] };
  }
  if (name === "export") {
    const { lines, pictures } = write([...(args.path ? [args.path] : []), ...(Array.isArray(args.paths) ? args.paths : [])]);
    return { content: [{ type: "text", text: lines.join("\n") }, ...pictures] };
  }
  if (name === "inspect") return { content: [{ type: "text", text: "OK lint: 0 findings" }] };
  if (name === "tx") return { content: [{ type: "text", text: `OK ${args.action}` }] };
  return { content: [{ type: "text", text: `ERR: unknown tool ${name}` }], isError: true };
});

await server.connect(new StdioServerTransport());

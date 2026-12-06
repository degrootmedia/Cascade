/**
 * A stand-in of Forma's MCP server (forma-3d's forma-mcp) for tests, over stdio: the same four tools (eval, inspect,
 * tx, export) and the same habits: `out` / `path` / `paths` are written exactly where they say, a `.png` also comes
 * back as a picture, a script containing "EMPTY" fails as a rolled-back strict eval does, and one containing "NOWRITE"
 * fails as an eval whose file could not be written does (after the scene changed). Every call that reaches it
 * is appended to the file named by CALL_LOG, with its arguments and the process id, so a test can see the paths it
 * was given and which process got them. Used by
 * test/model3d.test.ts. (Forma itself is GPL-3.0 and is not a dependency of Cascade.)
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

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

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  // The process too: the 3D tab runs its own (a test tells the tab's calls from Chat's by it).
  log({ name, args, pid: process.pid });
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

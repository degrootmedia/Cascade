/**
 * A stand-in MCP server for tests, over stdio like the real Blender server (mcp-for-blender): a scene query, a
 * picture of the scene, and an export that writes a file where it is told. Every call that reaches it is appended to
 * the file named by CALL_LOG, so a test can prove a call the user denied never arrived. Used by
 * test/mograph-mcp.test.ts and scripts/mograph-verify-mcp.mjs.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** An 8 x 8 red square (a real PNG: the built app decodes it). */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4o6GBFTEMLQkAe3tLAfuiUfAAAAAASUVORK5CYII=";

const log = (entry) => {
  if (process.env.CALL_LOG) fs.appendFileSync(process.env.CALL_LOG, `${JSON.stringify(entry)}\n`);
};

const server = new Server({ name: "standin", version: "1.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "get_scene_info", description: "Objects in the scene.", inputSchema: { type: "object", properties: {} } },
    { name: "look", description: "See the scene as one image.", inputSchema: { type: "object", properties: {} } },
    {
      name: "export_glb",
      description: "Export the scene as glTF binary to a file.",
      inputSchema: { type: "object", properties: { filepath: { type: "string" } }, required: ["filepath"] },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  log({ name, args });
  if (name === "get_scene_info") return { content: [{ type: "text", text: "Scene: one cube." }] };
  if (name === "look") return { content: [{ type: "image", data: PNG, mimeType: "image/png" }] };
  if (name === "export_glb") {
    const file = String(args.filepath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // STANDIN_GLB: a real model to write (the built-app check imports it); otherwise a few bytes.
    if (process.env.STANDIN_GLB) fs.copyFileSync(process.env.STANDIN_GLB, file);
    else fs.writeFileSync(file, Buffer.from("glTF stand-in"));
    return { content: [{ type: "text", text: `Exported to ${file}` }] };
  }
  return { content: [{ type: "text", text: `unknown tool ${name}` }], isError: true };
});

await server.connect(new StdioServerTransport());

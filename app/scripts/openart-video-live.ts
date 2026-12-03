/**
 * Live check for OpenArt VIDEO result handling (not a unit test). Runs under
 * Electron because the stored MCP OAuth tokens are safeStorage-encrypted
 * against the real profile.
 *
 * Bundle + run (from app/; Cascade itself must NOT be running — two clients
 * refreshing one OAuth token would invalidate each other):
 *   npx esbuild scripts/openart-video-live.ts --bundle --platform=node --format=cjs \
 *     --packages=external --outfile=out/probe/openart-video-live.cjs
 *   npx electron out/probe/openart-video-live.cjs <phase> <evidenceDir> [...]
 *
 * Read-only phases (spend nothing):
 *   tools  <evidenceDir>                      dump the server's tool list
 *   call   <evidenceDir> <tool> <jsonArgs> [label]
 *                                             one raw call to a read-only tool,
 *                                             reply saved as received (account
 *                                             email redacted)
 *   replay <evidenceDir> <label> <historyId> [image]
 *                                             fetch an EXISTING job's result
 *                                             through the real provider
 *                                             (`recheckPendingVideo`, or
 *                                             `recheckPendingImage` with
 *                                             `image`) — what Cascade would
 *                                             store for it
 *
 * OPENART_PROBE_BLOCK_DOWNLOADS=<regex> makes matching downloads answer 403
 * without touching the network (rehearses "the output can't be downloaded").
 *
 * Paid phases (ONE generation each; resumable, never resubmits):
 *   run      <evidenceDir> <case> <framePath> [videoRefPath]
 *            Generates one Seedance 2.5 Draft clip through the real
 *            `OpenArtClient.generateVideoClip` into a throwaway production
 *            under <evidenceDir>/<case>/. With a videoRefPath the clip is
 *            cited as a video reference (the reported scenario); without it
 *            the run is the image-to-video control.
 *   followup <evidenceDir> <case>
 *            Reclaims a run whose wait or download failed, from the receipt
 *            saved at submission (`pending.json`).
 *
 * Every MCP call and every HTTP download is traced to <case>/mcp-trace.json
 * (raw reply text; downloads with their SHA-256), so which URL became the
 * stored clip is on record. The OpenArt connection reuses the app's own
 * `McpOAuthProvider` on the real `mcp-auth` store, so a token refresh is
 * persisted exactly as the app would. It never opens a browser: if the
 * server demands a fresh sign-in the probe stops and says so.
 */
import { app } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpOAuthProvider } from "../src/main/mcp-auth.js";
import { McpManager } from "../src/main/mcp.js";
import { OpenArtClient } from "../src/main/providers/openart.js";
import type { PendingVideoGen, Production, ProductionShot, VideoGenOptions } from "../src/shared/ipc.js";

const SERVER = "openart";
const MODEL = "byte-plus-seedance-2-5-draft";
/** An existing project on the account, so a test run creates no new one. */
const PROJECT_NAME = "0000_Junk Drawer";
const DURATION_SEC = 4;

/** Tools the `call` phase may invoke: lookups only, nothing that submits,
 *  uploads, creates or deletes. */
const READ_ONLY_TOOLS = new Set([
  "openart_account_get",
  "openart_plan_show",
  "openart_project_list",
  "openart_folder_list",
  "openart_label_list",
  "openart_model_list",
  "openart_model_cost",
  "openart_model_form_get",
  "openart_tool_form_get",
  "openart_creation_get",
  "openart_creation_wait",
  "openart_creation_find",
  "openart_upload_list",
  "openart_upload_metadata_get",
]);

const [phase, evidenceDirArg, ...rest] = process.argv.slice(2);
if (!phase || !evidenceDirArg) {
  console.error("usage: openart-video-live.cjs tools|call|replay|run|followup <evidenceDir> [...] (see the file header)");
  app.exit(64);
}
const evidenceDir = path.resolve(evidenceDirArg ?? ".");

// The tokens decrypt only against the real profile's `Local State` key.
const userData = process.env.CASCADE_USER_DATA || path.join(app.getPath("appData"), "cascade-app");
app.setPath("userData", userData);

class NoBrowserAuth extends McpOAuthProvider {
  override redirectToAuthorization(): void {
    throw new Error("OpenArt asked for a fresh sign-in — sign in from Cascade (Settings → MCP Servers), then rerun.");
  }
}

const sha256 = (buf: Buffer): string => createHash("sha256").update(buf).digest("hex");

function save(dir: string, name: string, data: unknown): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2), "utf8");
  return file;
}

async function connect(): Promise<Client> {
  const cfg = JSON.parse(fs.readFileSync(path.join(userData, "mcp.json"), "utf8")) as {
    mcpServers?: Record<string, { url?: string }>;
  };
  const url = cfg.mcpServers?.[SERVER]?.url;
  if (!url) throw new Error(`No "${SERVER}" server url in ${path.join(userData, "mcp.json")}`);
  const authProvider = new NoBrowserAuth(SERVER, path.join(userData, "mcp-auth"));
  if (!authProvider.tokens()) throw new Error("No stored OpenArt tokens could be decrypted for this profile.");
  const client = new Client({ name: "cascade", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider }));
  return client;
}

// ---- tracing ----------------------------------------------------------------

type TraceEntry = Record<string, unknown>;

/** Catalog replies are huge and irrelevant to result handling; signed upload
 *  URLs are short-lived credentials. Everything else is kept verbatim. */
function traceText(tool: string, text: string): string {
  if (tool === "openart_model_list" || tool === "openart_model_form_get" || tool === "openart_project_list") {
    return text.length > 600 ? `${text.slice(0, 600)}…[+${text.length - 600} chars]` : text;
  }
  return text.replace(/("signURL"\s*:\s*")[^"]+/g, "$1[redacted]");
}

function traceArgs(args: unknown): unknown {
  return JSON.parse(JSON.stringify(args ?? {}, (_k, v) => (typeof v === "string" && v.length > 2000 ? `${v.slice(0, 200)}…[+${v.length - 200}]` : v)));
}

/** A real McpManager with only the already-connected OpenArt client attached
 *  (never `reload()`ed, so no other configured server is started), its raw
 *  call methods wrapped to record every exchange. */
async function tracedManager(client: Client, trace: TraceEntry[]): Promise<McpManager> {
  const mgr = new McpManager(path.join(userData, "mcp.json"));
  const internals = mgr as unknown as { clients: Map<string, Client>; tools: Record<string, unknown> };
  internals.clients.set(SERVER, client);
  const { tools } = await client.listTools();
  for (const t of tools) {
    internals.tools[`${SERVER}__${t.name}`] = {
      requiresApproval: true,
      definition: { type: "function", function: { name: t.name, description: "", parameters: {} } },
      run: async () => "",
    };
  }
  const wrap = (method: "callRawFull" | "callRawContent"): void => {
    const orig = (mgr[method] as (s: string, t: string, a: Record<string, unknown>) => Promise<{ text: string; images: Buffer[]; uris?: string[] }>).bind(mgr);
    (mgr as unknown as Record<string, unknown>)[method] = async (s: string, t: string, a: Record<string, unknown>) => {
      const entry: TraceEntry = { at: new Date().toISOString(), kind: "mcp", tool: t, args: traceArgs(a) };
      trace.push(entry);
      try {
        const out = await orig(s, t, a);
        entry.text = traceText(t, out.text);
        entry.imageAttachments = out.images.length;
        if (out.uris) entry.uris = out.uris;
        return out;
      } catch (e) {
        entry.error = e instanceof Error ? e.message : String(e);
        throw e;
      }
    };
  };
  wrap("callRawFull");
  wrap("callRawContent");
  return mgr;
}

/** Record every HTTP download (URL, status, size, SHA-256) the provider makes.
 *  OPENART_PROBE_BLOCK_DOWNLOADS=<regex> answers matching GETs with a 403
 *  WITHOUT touching the network — a rehearsal of "the output can't be
 *  downloaded" against a real job's real reply. */
function traceFetch(trace: TraceEntry[]): void {
  const realFetch = globalThis.fetch;
  const blockRx = process.env.OPENART_PROBE_BLOCK_DOWNLOADS ? new RegExp(process.env.OPENART_PROBE_BLOCK_DOWNLOADS) : null;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && blockRx?.test(url)) {
      trace.push({ at: new Date().toISOString(), kind: "download", url, status: 403, simulated: true });
      return new Response("blocked by the probe", { status: 403 });
    }
    const res = await realFetch(input, init);
    if (method === "GET") {
      const entry: TraceEntry = { at: new Date().toISOString(), kind: "download", url, status: res.status };
      trace.push(entry);
      try {
        const body = Buffer.from(await res.clone().arrayBuffer());
        entry.bytes = body.length;
        entry.sha256 = sha256(body);
      } catch { /* body unreadable — status alone is recorded */ }
    } else if (!/\/mcp\/?$/.test(new URL(url).pathname)) {
      // (The MCP transport's own POSTs are already traced as tool calls.)
      trace.push({ at: new Date().toISOString(), kind: "upload", method, url: url.replace(/\?.*$/, "?[redacted]"), status: res.status });
    }
    return res;
  }) as typeof fetch;
}

// ---- throwaway production -----------------------------------------------------

function makeProduction(folder: string, videoRefRel?: string): Production {
  return {
    meta: { id: "videolive1", name: PROJECT_NAME, folder, createdAt: "", updatedAt: "", stepDone: 0, shotCount: 0 },
    currentStep: 1,
    visualStyle: "",
    styles: [],
    scenes: [],
    characters: [],
    products: [],
    ...(videoRefRel ? { references: [{ id: "ref-motion", name: "Motion Clip", media: "video", mediaPath: videoRefRel }] } : {}),
    openArt: { model: "auto", resolution: "1k" },
    status: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  } as unknown as Production;
}

/** Account identity (email) never belongs in an evidence file. */
const redactAccount = (text: string): string => text.replace(/("email"\s*:\s*")[^"]*/g, "$1[redacted]");

async function creditsText(client: Client): Promise<string> {
  try {
    const r = await client.callTool({ name: "openart_account_get", arguments: {} });
    const content = Array.isArray(r.content) ? (r.content as Array<{ text?: string }>) : [];
    return redactAccount(content.map((c) => c.text ?? "").join("\n")).slice(0, 1500);
  } catch (e) {
    return `account lookup failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

function storeClip(caseDir: string, name: string, clip: { buf: Buffer; ext: string }): Record<string, unknown> {
  const file = path.join(caseDir, `${name}.${clip.ext}`);
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(file, clip.buf);
  return { file, bytes: clip.buf.length, sha256: sha256(clip.buf) };
}

// ---- phases -------------------------------------------------------------------

async function main(): Promise<void> {
  await app.whenReady();
  // mcp-auth.ts resolves its soft `electron` import on a later tick.
  await new Promise((r) => setTimeout(r, 50));
  const client = await connect();
  try {
    if (phase === "tools") {
      const { tools } = await client.listTools();
      const file = save(evidenceDir, "tools.json", tools);
      console.log(`tools (${tools.length}) -> ${file}`);
      for (const t of tools) console.log(`  ${t.name}`);
      return;
    }

    if (phase === "call") {
      const [tool, jsonArgs, label] = rest;
      if (!tool) throw new Error("call needs <tool> <jsonArgs>");
      if (!READ_ONLY_TOOLS.has(tool)) {
        throw new Error(`"${tool}" is not on the read-only allowlist — refusing to call it from the probe.`);
      }
      const args = jsonArgs ? (JSON.parse(jsonArgs) as Record<string, unknown>) : {};
      const result = await client.callTool({ name: tool, arguments: args });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const content = (Array.isArray(result.content) ? (result.content as Array<Record<string, unknown>>) : [])
        .map((c) => (typeof c.text === "string" ? { ...c, text: redactAccount(c.text) } : c));
      const file = save(evidenceDir, `call-${label || tool}-${stamp}.json`, { tool, args, isError: result.isError ?? false, content });
      console.log(`${tool} -> ${file}`);
      console.log(`content items: ${content.map((c) => String(c.type)).join(", ") || "(none)"}`);
      for (const c of content) {
        if (typeof c.text === "string") console.log(c.text.length > 6000 ? `${c.text.slice(0, 6000)}\n…[+${c.text.length - 6000} chars, full text in the file]` : c.text);
      }
      return;
    }

    const trace: TraceEntry[] = [];
    const provider = new OpenArtClient(await tracedManager(client, trace));
    traceFetch(trace);

    if (phase === "replay") {
      const [label, historyId, kind] = rest;
      if (!label || !historyId) throw new Error("replay needs <label> <historyId> [image]");
      const caseDir = path.join(evidenceDir, `replay-${label}`);
      const rec = { historyId, prompt: "", model: MODEL, at: new Date().toISOString() };
      let outcome: Record<string, unknown>;
      try {
        // The result parser is shared with image jobs: `image` replays one
        // through `recheckPendingImage` (the image-path regression check).
        const got = kind === "image"
          ? await provider.recheckPendingImage(rec).then((buf) => (buf ? { buf, ext: "img" } : null))
          : await provider.recheckPendingVideo(rec);
        outcome = got ? { stored: storeClip(caseDir, historyId, got) } : { stored: null, note: "still rendering / not fetchable" };
      } catch (e) {
        outcome = { error: e instanceof Error ? e.message : String(e) };
      }
      save(caseDir, "mcp-trace.json", trace);
      save(caseDir, "result.json", { historyId, ...outcome });
      console.log(JSON.stringify({ historyId, ...outcome }, null, 2));
      return;
    }

    if (phase === "run" || phase === "followup") {
      const [caseName, framePath, videoRefPath] = rest;
      if (!caseName) throw new Error(`${phase} needs <case>`);
      const caseDir = path.join(evidenceDir, caseName);
      const productionDir = path.join(caseDir, "production");
      const pendingFile = path.join(caseDir, "pending.json");
      const resultFile = path.join(caseDir, "result.json");
      const log: string[] = [];
      const emit = (m: string, level?: string): void => {
        log.push(`[${level ?? "info"}] ${m}`);
        console.log(`  ${m}`);
      };
      const finish = (extra: Record<string, unknown>): void => {
        save(caseDir, "mcp-trace.json", trace);
        save(caseDir, "job-log.txt", log.join("\n"));
        if (Object.keys(extra).length) save(caseDir, path.basename(resultFile), extra);
      };

      if (phase === "followup") {
        if (!fs.existsSync(pendingFile)) throw new Error(`No receipt at ${pendingFile} — nothing to follow up.`);
        const rec = JSON.parse(fs.readFileSync(pendingFile, "utf8")) as PendingVideoGen;
        try {
          const got = await provider.recheckPendingVideo(rec);
          if (!got) {
            console.log("still rendering — run followup again later");
            finish({});
            return;
          }
          const stored = storeClip(path.join(caseDir, "followup"), rec.historyId ?? "clip", got);
          fs.rmSync(pendingFile);
          finish({ via: "followup", historyId: rec.historyId, stored });
          console.log(JSON.stringify(stored, null, 2));
        } catch (e) {
          finish({});
          throw e;
        }
        return;
      }

      if (fs.existsSync(pendingFile)) throw new Error(`A receipt already exists at ${pendingFile} — use followup; a second run would pay twice.`);
      if (fs.existsSync(resultFile)) throw new Error(`This case already has a result (${resultFile}).`);
      if (!framePath || !fs.existsSync(framePath)) throw new Error("run needs an existing <framePath>");
      if (videoRefPath && !fs.existsSync(videoRefPath)) throw new Error(`video reference not found: ${videoRefPath}`);

      const frameRel = `boards/shot-0100${path.extname(framePath).toLowerCase() || ".jpg"}`;
      fs.mkdirSync(path.join(productionDir, "boards"), { recursive: true });
      fs.copyFileSync(framePath, path.join(productionDir, frameRel));
      let videoRefRel: string | undefined;
      if (videoRefPath) {
        videoRefRel = "references/Motion Clip.mp4";
        fs.mkdirSync(path.join(productionDir, "references"), { recursive: true });
        fs.copyFileSync(videoRefPath, path.join(productionDir, videoRefRel));
      }
      const p = makeProduction(productionDir, videoRefRel);
      const shot = { id: "verify-shot", number: "0100", audio: "", visual: "", artwork: frameRel } as ProductionShot;
      const prompt = videoRefRel
        ? "@[source] The camera slowly pushes in. Use @[Motion Clip] for motion reference only; keep the look of the source image."
        : "@[source] The camera slowly pushes in.";
      const inputs = {
        frame: { file: framePath, sha256: sha256(fs.readFileSync(framePath)) },
        ...(videoRefPath ? { videoRef: { file: videoRefPath, bytes: fs.statSync(videoRefPath).size, sha256: sha256(fs.readFileSync(videoRefPath)) } } : {}),
      };
      const opts: VideoGenOptions = {
        model: MODEL,
        resolution: "480p",
        durationSec: DURATION_SEC,
        prompt,
        refsOnly: true,
        onPending: (rec: PendingVideoGen | null) => {
          if (rec) save(caseDir, "pending.json", rec);
          else fs.rmSync(pendingFile, { force: true });
        },
      } as VideoGenOptions;

      const accountBefore = await creditsText(client);
      console.log(`submitting ONE ${MODEL} ${opts.resolution} ${DURATION_SEC}s job (${videoRefRel ? "video input" : "image-to-video control"})…`);
      try {
        const { rel } = await provider.generateVideoClip(p, shot, opts, emit);
        const abs = path.join(productionDir, rel);
        const buf = fs.readFileSync(abs);
        const accountAfter = await creditsText(client);
        const result = {
          case: caseName,
          model: MODEL,
          prompt,
          inputs,
          stored: { rel, file: abs, bytes: buf.length, sha256AtReturn: sha256(buf) },
          pendingAfter: shot.pendingVideoGen ?? null,
          accountBefore,
          accountAfter,
        };
        finish(result);
        console.log(JSON.stringify(result.stored, null, 2));
      } catch (e) {
        const accountAfter = await creditsText(client);
        save(caseDir, "failure.json", { error: e instanceof Error ? e.message : String(e), inputs, pendingAfter: shot.pendingVideoGen ?? null, accountBefore, accountAfter });
        finish({});
        throw e;
      }
      return;
    }

    throw new Error(`unknown phase "${phase}"`);
  } finally {
    await client.close().catch(() => {});
  }
}

main()
  .then(() => app.exit(0))
  .catch((e) => {
    console.error("FAILED:", e instanceof Error ? e.message : e);
    app.exit(1);
  });

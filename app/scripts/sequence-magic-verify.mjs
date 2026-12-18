// Built-app check: the sequence prompt node's Magic Sequence Prompt / Scene References toggle.
// No credits: a stand-in vendor (node.exe posing as the Higgsfield CLI) keeps every file it is sent, and a
// stand-in Anthropic API writes the Magic prompt (timecoded to the length asked for). Throwaway profile,
// project and temp folder. One sequence of two framed shots, made before the toggle existed: its Visuals
// cite two references (Dock, Gull), each scene has its own line. Also: shot 0100's frame is a PNG from an older
// version (converted on load), the References shelf's in-use badges, the Sequence node's source line, a frame
// chip typed into the Visuals, and a member frame missing on disk.
//   npx electron-vite build --outDir _verify-build     (leaves a running app's build alone)
//   put { "name", "version", "main": "main/index.js" } in _verify-build/package.json
//   node scripts/sequence-magic-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
import { spawnSync, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", "9391")), web = port + 1;
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) { console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`); process.exit(2); }
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-sequence-magic-${scale ?? "own"}`);
fs.mkdirSync(outDir, { recursive: true });

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `cascade-seqmagic-${name}-`));
const userData = tmp("profile"), folder = tmp("ws"), cwd = tmp("cli"), appTemp = tmp("temp");
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "boards/0100", "boards/0200", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const calls = path.join(cwd, "calls"); fs.mkdirSync(calls);

/* ---------- media: frames and references of different sizes, so each upload says which one it is ---------- */
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const draw = (file, color, text, size, video) => execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=24:d=2`,
  "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=40:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), file]);
const ws = (rel) => path.join(folder, rel);
// Each shot's frame in its own boards/<shot>/ folder. Shot 0100's is a PNG from an older version: the first
// load converts it to a JPEG (PNG kept in originals/) and every path that named it must follow.
const PNG1 = "boards/0100/shot-0100-mxseedframe1.png";
draw(ws(PNG1), "darkgreen", "FRAME 1", "480x270", false);
draw(ws("boards/0200/shot-0200-mxseedframe2.jpg"), "purple", "FRAME 2", "400x300", false);
draw(ws("references/dock.png"), "darkred", "DOCK", "320x320", false);
draw(ws("references/gull.png"), "navy", "GULL", "640x256", false);
const result = path.join(cwd, "result.mp4"); draw(result, "teal", "GENERATED", "640x360", true);
// Six earlier takes on the sequence's video node (so its full history opens from the node).
for (let i = 1; i <= 6; i++) fs.copyFileSync(result, ws(`videos/old-${i}.mp4`));
const dims = (file) => { const m = /, (\d{2,5})x(\d{2,5})[\s,]/.exec(spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr ?? ""); return m ? `${m[1]}x${m[2]}` : null; };
const F1 = dims(ws(PNG1)), F2 = dims(ws("boards/0200/shot-0200-mxseedframe2.jpg")), DOCK = dims(ws("references/dock.png")), GULL = dims(ws("references/gull.png"));
const server = http.createServer((_q, r) => { r.writeHead(200, { "Content-Type": "video/mp4" }); r.end(fs.readFileSync(result)); }).listen(web);

/* ---------- the stand-in vendor: `node.exe <subcommand> …` runs the file of that name in the working folder ---------- */
fs.writeFileSync(path.join(cwd, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cwd, "account"), `console.log(JSON.stringify({ status: "ok", email: "x", credits: 1 }))`);
// One model that takes image references and makes clips of 5, 10 or 15 seconds.
fs.writeFileSync(path.join(cwd, "model"), `const a = process.argv[2];
const base = [{ name: "prompt", type: "string", required: true }, { name: "duration", type: "integer", enum: [5, 10, 15] }];
if (a === "list") console.log(JSON.stringify([{ job_type: "fake_refs", name: "Fake Refs", type: "video" }]));
else console.log(JSON.stringify({ job_type: "fake_refs", parameters: base, medias: [{ roles: ["image_references"] }, { roles: ["video_references"] }] }));`);
fs.writeFileSync(path.join(cwd, "generate"), `const fs = require("fs"), path = require("path");
const a = process.argv[2]; const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
if (a === "create") {
  const dir = path.join(process.cwd(), "calls");
  const n = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).length + 1;
  const argv = process.argv.slice(3);
  const keep = (flag, tag) => argv.flatMap((v, i) => argv[i - 1] === flag ? [v] : []).map((f, i) => { const to = n + "-" + tag + "-" + i + path.extname(f); fs.copyFileSync(f, path.join(dir, to)); return to; });
  const rec = { argv, images: keep("--image-references", "image"), videos: keep("--video-references", "video"), starts: keep("--start-image", "start"), singles: keep("--image", "single") };
  fs.writeFileSync(path.join(dir, n + ".json"), JSON.stringify(rec));
  console.log(JSON.stringify({ id, status: "queued" }));
} else if (a === "wait" || a === "get") setTimeout(() => console.log(JSON.stringify({ id: process.argv[3], status: "completed", result_url: "http://127.0.0.1:${web}/out-" + Date.now() + ".mp4" })), a === "wait" ? 1200 : 0);
else console.log("{}");`);

/* ---------- the stand-in model: writes a timecoded prompt for the length asked for ---------- */
const KEY = `sk-ant-api03-${randomBytes(54).toString("base64url")}-${randomBytes(3).toString("base64url")}`;
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const textOf = (body) => (body?.messages ?? []).flatMap((m) => (typeof m.content === "string" ? [m.content] : (m.content ?? []).map((b) => b.text ?? ""))).join("\n");
/** "ok" writes a good prompt; "slow" writes one after 7 s; "fail" answers 529; "bad-once" ends short on the first try, then writes a good one. */
let writer = "ok";
let writeNo = 0;
const writes = [];
function respond(body) {
  const user = textOf(body);
  const m = /Length: \d+:\d{2} \((\d+) seconds\)/.exec(user);
  if (!m) return { blocks: [{ type: "text", text: "ok" }] };
  const target = Number(m[1]);
  const retry = user.includes("The timing is off:");
  const tags = [...user.matchAll(/^- (@\[[^\]]+\])/gm)].map((x) => x[1]);
  writes.push({ target, tags, retry, user });
  if (writer === "fail") return { status: 529, error: { type: "overloaded_error", message: "Overloaded" } };
  const half = Math.max(1, Math.floor(target / 2));
  const end = writer === "bad-once" && !retry ? Math.max(half + 1, target - 3) : target;
  writeNo++;
  const text = `[0:00–${fmt(half)}] Fog over ${tags[0] ?? "the pier"} at dawn; the camera drifts along the planks (write ${writeNo}).\n[${fmt(half)}–${fmt(end)}] ${tags[1] ?? "A gull"} wheels overhead as the boat pulls away.`;
  // The stub waits delayMs before each of the reply's 7 streamed events: about 7 s in all.
  return { blocks: [{ type: "text", text }], ...(writer === "slow" ? { delayMs: 1000 } : {}) };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- the project: two framed shots, one sequence made before the toggle existed ---------- */
const now = new Date().toISOString();
const R = "higgsfield-cli:fake_refs";
const VISUALS = "Dawn light, @[Dock] in fog, @[Gull] overhead.";
const SEQ_GRAPH = {
  version: 1, migrated: true,
  nodes: [
    { id: "videoprompt", kind: "videoprompt", pos: { x: 360, y: 40 } },
    { id: "videogen", kind: "videogen", pos: { x: 900, y: 40 } },
    { id: "output", kind: "output", pos: { x: 1350, y: 40 } },
    { id: "ref:r1", kind: "ref", pos: { x: 40, y: 40 } },
    { id: "ref:r2", kind: "ref", pos: { x: 40, y: 200 } },
    { id: "ref:seqframe:s1", kind: "ref", pos: { x: 40, y: 360 } },
    { id: "ref:seqframe:s2", kind: "ref", pos: { x: 40, y: 520 } },
  ],
  edges: [
    { id: "e-ref:r1-videoprompt-0", from: { node: "ref:r1", port: "out" }, to: { node: "videoprompt", port: "in-ref-0" } },
    { id: "e-ref:r2-videoprompt-1", from: { node: "ref:r2", port: "out" }, to: { node: "videoprompt", port: "in-ref-1" } },
    { id: "e-seqframe-0", from: { node: "ref:seqframe:s1", port: "out" }, to: { node: "videoprompt", port: "in-frame-0" } },
    { id: "e-seqframe-1", from: { node: "ref:seqframe:s2", port: "out" }, to: { node: "videoprompt", port: "in-frame-1" } },
    { id: "e-videoprompt-videogen", from: { node: "videoprompt", port: "out" }, to: { node: "videogen", port: "in-prompt" } },
    { id: "e-videogen-out", from: { node: "videogen", port: "out" }, to: { node: "output", port: "in" } },
  ],
};
// A shot whose frame is its image node's take, piped to Frame Output (as the app keeps one).
const framed = (id, number, visual, durationSec, frame) => ({ id, number, audio: "", visual, durationSec, artwork: frame,
  graphMigrated: true, graphImageGens: [{ path: frame, prompt: "", model: "auto", at: "" }], graphImageGenIndex: 0, graphOutputSource: "imagegen" });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" }));
const doc = path.join(userData, "productions", "seqmagic.json");
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "seqmagic", name: "Sequence Magic check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    framed("s1", "0100", "Mara walks the pier", 3, PNG1),
    framed("s2", "0200", "The boat leaves", 4, "boards/0200/shot-0200-mxseedframe2.jpg"),
  ] }],
  references: [
    { id: "r1", name: "Dock", imagePath: "references/dock.png", shotIds: [] },
    { id: "r2", name: "Gull", imagePath: "references/gull.png", shotIds: [] },
  ],
  shotSequences: [{
    id: "sq1", name: "Sequence 01", shotIds: ["s1", "s2"], enabled: true, accent: "blue",
    graph: {
      id: "sq1", number: "Sequence 01", audio: "", visual: "", prompt: "", styleNone: true, graph: SEQ_GRAPH,
      graphVideoNodes: [{ id: "vid0", prompt: VISUALS, model: R, gens: [1, 2, 3, 4, 5, 6].map((i) => ({ path: `videos/old-${i}.mp4`, prompt: `old take ${i}` })), genIndex: 0 }],
      graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
      graphSequence: { segments: [{ shotId: "s1", durationSec: 3, prompt: "Pier walk" }, { shotId: "s2", durationSec: 4, prompt: "Boat leaves" }] },
    },
  }],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

/* ---------- what is saved, and what the vendor got ---------- */
const read = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const seqDoc = () => read().shotSequences.find((s) => s.id === "sq1").graph;
const vid0 = () => seqDoc().graphVideoNodes.find((n) => n.id === "vid0");
const gs = () => seqDoc().graphSequence;
const outputState = () => { const g = seqDoc(); return { pipe: g.graphOutputVideoNodeId ?? null, source: g.graphOutputSource ?? null, edges: (g.graph?.edges ?? []).filter((e) => e.to?.node === "output").map((e) => `${e.from.node}>${e.to.node}`) }; };
const callCount = () => fs.readdirSync(calls).filter((f) => f.endsWith(".json")).length;
const call = (n) => { const c = JSON.parse(fs.readFileSync(path.join(calls, `${n}.json`), "utf8")); const d = (l) => l.map((f) => dims(path.join(calls, f)));
  return { ...c, imageDims: d(c.images), startDims: d(c.starts), singleDims: d(c.singles), prompt: c.argv[c.argv.indexOf("--prompt") + 1] ?? "", duration: c.argv[c.argv.indexOf("--duration") + 1] ?? null }; };

const problems = []; let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (got ${JSON.stringify(got)?.slice(0, 900)})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(150); } return false; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url, TEMP: appTemp, TMP: appTemp };
delete env.ELECTRON_RUN_AS_NODE;
let child = null;
const processOutput = [];

async function launch() {
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  child = spawnCascade(require("electron"), [offline, ...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(d));
  child.stderr.on("data", (d) => processOutput.push(d));
  const exited = new Promise((r) => child.once("exit", r));
  let browser;
  for (let i = 0; i < 80 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); } }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 60 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage")); if (!page) await sleep(250); }
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await sleep(2500);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  return { page, exited, dpr };
}

try {
  let { page, exited, dpr } = await launch();
  console.log(`Display scale: ${dpr}`);

  // First launch opens Settings: the Anthropic key, as a person adds it.
  if (await until(async () => (await page.locator(".settings-modal").count()) > 0, 8000)) {
    const providersButton = () => page.locator(".settings-rail-scroll button").filter({ hasText: /^\s*Providers\s*$/ });
    if (!(await providersButton().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
    await providersButton().first().click({ timeout: 5000 });
    const providers = page.locator("#settings-panel-providers");
    await providers.locator("select").first().selectOption("anthropic");
    await providers.locator('input[type="password"]').fill(KEY);
    await providers.getByRole("button", { name: "Save", exact: true }).click();
    await providers.locator(".test-result.ok").waitFor({ timeout: 30_000 });
    await page.locator(".settings-modal .modal-actions button.primary").click();
    await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
  }

  const P = '.react-flow__node[data-id="videoprompt"]', G = '.react-flow__node[data-id="videogen"]';
  const openSequence = async () => {
    await page.getByText("Production Assistant", { exact: true }).first().click();
    await sleep(600);
    if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
    await page.locator(".prod-board").first().waitFor({ timeout: 15000 });
    await sleep(800);
    await page.locator(".seq-bar-open").first().click();
    await page.locator(P).waitFor({ timeout: 15000 });
    await sleep(1800);
  };
  const node = () => page.evaluate(({ P, G }) => {
    const n = document.querySelector(P); const g = document.querySelector(G);
    if (!n) return null;
    const q = (s) => n.querySelector(s);
    return {
      modes: [...n.querySelectorAll(".prod-graph-seq-mode-btn")].map((b) => ({ label: b.textContent, active: b.classList.contains("active"), checked: b.getAttribute("aria-checked") })),
      text: q(".prod-graph-composer-text")?.textContent ?? "",
      rows: n.querySelectorAll(".prod-graph-seq-seg").length,
      magic: !!q(".prod-graph-seq-magic"),
      length: q(".prod-graph-seq-magic-length")?.textContent ?? null,
      regen: q(".prod-graph-seq-magic-regen")?.textContent ?? null,
      status: q(".prod-graph-seq-magic-status")?.textContent ?? null,
      error: q(".prod-graph-seq-magic-error span")?.textContent ?? null,
      warn: q(".prod-graph-seq-magic-warn")?.textContent ?? null,
      check: q(".prod-graph-seq-magic-check") ? { text: q(".prod-graph-seq-magic-check").textContent, ok: q(".prod-graph-seq-magic-check").classList.contains("ok") } : null,
      refs: [...n.querySelectorAll(".prod-graph-seq-magic-refs li")].map((li) => `${li.querySelector(".name")?.textContent} ${li.querySelector(".label")?.textContent}`),
      frameSockets: n.querySelectorAll('.react-flow__handle[data-handleid^="in-frame-"]').length,
      genWarn: g?.querySelector(".prod-graph-seq-length-warn")?.textContent ?? null,
      source: g?.querySelector(".prod-graph-gen-hint:not(.prod-graph-seq-length-warn)") ? { text: g.querySelector(".prod-graph-gen-hint:not(.prod-graph-seq-length-warn)").textContent, warn: g.querySelector(".prod-graph-gen-hint:not(.prod-graph-seq-length-warn)").classList.contains("warn") } : null,
      active: (() => { const a = document.activeElement; return a && a !== document.body ? `${a.tagName}.${String(a.className).split(" ")[0]} in ${a.closest(".react-flow__node")?.getAttribute("data-id") ?? "-"}` : null; })(),
    };
  }, { P, G });
  const clickMode = (label) => page.evaluate(({ P, label }) => { const b = [...document.querySelectorAll(`${P} .prod-graph-seq-mode-btn`)].find((x) => x.textContent === label); b?.click(); return !!b; }, { P, label });
  const dlg = ".prod-seq-length-dialog";
  const dialog = () => page.evaluate((dlg) => {
    const d = document.querySelector(dlg); if (!d) return null;
    return { title: d.querySelector("h3")?.textContent ?? "", value: d.querySelector("input")?.value ?? "", read: d.querySelector(".prod-seq-length-read")?.textContent ?? "",
      readError: d.querySelector(".prod-seq-length-read")?.classList.contains("name-prompt-error") ?? false, warn: d.querySelector(".prod-seq-length-warn")?.textContent ?? null,
      confirm: d.querySelector("button.primary")?.textContent ?? "", confirmDisabled: d.querySelector("button.primary")?.disabled ?? null };
  }, dlg);
  const typeLength = async (v) => { await page.fill(`${dlg} input`, v); await sleep(250); };
  const confirm = async () => { await page.click(`${dlg} button.primary`); await sleep(300); };
  const cancel = async () => { await page.evaluate((dlg) => [...document.querySelectorAll(`${dlg} button`)].find((b) => b.textContent === "Cancel")?.click(), dlg); await sleep(400); };
  const idle = () => until(async () => { const n = await node(); return !!n && n.regen !== "Writing…"; }, 30000);
  const press = () => page.evaluate((G) => { const b = [...document.querySelectorAll(`${G} button`)].find((x) => x.textContent.trim().toLowerCase().startsWith("generate")); if (!b || b.disabled) return b ? "disabled" : "missing"; b.click(); return "ok"; }, G);
  const generate = async (label) => {
    const before = callCount(), takes = vid0().gens?.length ?? 0;
    let pressed = "";
    await until(async () => (pressed = await press()) === "ok", 15000);
    check(`${label}: Generate pressed`, pressed === "ok", pressed);
    const sent = await until(() => callCount() > before, 30000);
    check(`${label}: the vendor is called once`, sent && callCount() === before + 1, callCount() - before);
    if (!sent) console.log("  log:", (await logLines()).slice(-6).join(" | "));
    await until(() => (vid0().gens?.length ?? 0) > takes, 45000);
    return callCount() > before ? call(callCount()) : null;
  };
  const shoot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });
  const logLines = () => page.evaluate(() => [...document.querySelectorAll(".prod-log-line")].map((e) => e.textContent?.trim() ?? ""));

  await openSequence();
  const out0 = outputState();

  /* ---------- 1. an existing sequence opens in Scene References, as it was ---------- */
  let n = await node();
  check("1. the toggle is at the top of the node with both options", !!n && same(n.modes.map((m) => m.label), ["Magic Sequence Prompt", "Scene References"]), n?.modes);
  check("1. Scene References is chosen for a sequence made before the toggle", !!n && n.modes[1].active && n.modes[1].checked === "true" && !n.modes[0].active, n?.modes);
  check("1. its Visuals, one row per scene and the frame sockets are as they were", !!n && n.text.includes("Dawn light") && n.rows === 2 && n.frameSockets === 2 && !n.magic, n && { text: n.text, rows: n.rows, sockets: n.frameSockets });
  check("1. nothing was written to the saved sequence by opening it", gs().mode === undefined && gs().parked === undefined && vid0().prompt === VISUALS, gs());
  const s1 = read().scenes[0].shots.find((s) => s.id === "s1"), media = read().media ?? [];
  check("1. Shot 0100's PNG frame became a JPEG on load; its take and the media registry name the same file, the PNG is in originals/ under its tag",
    /^boards\/0100\/shot-0100-[a-z0-9]+\.jpg$/.test(s1?.artwork ?? "") && s1.graphImageGens?.[0]?.path === s1.artwork && !JSON.stringify(s1).includes(".png")
      && fs.existsSync(ws(s1.artwork)) && !fs.existsSync(ws(PNG1)) && fs.existsSync(ws(`boards/0100/originals/${path.basename(s1.artwork, ".jpg")}.png`))
      && media.some((e) => e.path === s1.artwork && e.state === "present") && !media.some((e) => e.path === PNG1),
    s1 && { artwork: s1.artwork, takes: s1.graphImageGens?.map((g) => g.path), media: media.map((e) => `${e.path} ${e.state}`) });
  check("1. the Sequence node says what its clip is made from (not \"No source frame\")", !!n?.source && n.source.text === "Made from 2 scene frames and 2 references" && !n.source.warn, n?.source);
  await shoot("01-scene-references-as-before");
  // Dock and Gull are used only by this sequence: the References shelf marks them in use.
  await page.click(".prod-graph-shelf-rail");
  await until(async () => (await page.locator(".prod-graph-shelf-item").count()) > 0, 5000);
  const badges = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".prod-graph-shelf-item")].map((t) => [t.querySelector(".prod-graph-shelf-name")?.textContent, t.querySelector(".prod-ref-inuse")?.getAttribute("title") ?? null])));
  check("1. the References shelf marks Dock and Gull in use by the sequence", badges["@[Dock]"] === "In use — used in Sequence 01" && badges["@[Gull]"] === "In use — used in Sequence 01", badges);
  await shoot("01b-shelf-in-use-by-sequence");
  await page.click(".prod-graph-shelf-toggle");
  await sleep(400);

  /* ---------- 2. Scene References submits as before ---------- */
  let c = await generate("2. Scene References");
  check("2. it uploads the two frames, then the Visuals' two references, each once", !!c && same(c.imageDims, [F1, F2, DOCK, GULL]) && !c.startDims.length && !c.singleDims.length, c && { got: c.imageDims, want: [F1, F2, DOCK, GULL] });
  check("2. each frame's framing number is its upload position, and the chips are labelled after the frames", !!c && c.prompt.includes("Framing Reference <<<image_1>>>") && c.prompt.includes("Framing Reference <<<image_2>>>") && c.prompt.includes("Dock (reference image 3)") && c.prompt.includes("Gull (reference image 4)"), c?.prompt);
  check("2. the per-scene lines go out", !!c && c.prompt.includes("Pier walk") && c.prompt.includes("Boat leaves"), c?.prompt);
  check("2. the take records Scene References and what was uploaded", same(vid0().gens?.[0]?.sequence, { mode: "scenes", references: ["Shot 0100", "Shot 0200", "Dock", "Gull"] }), vid0().gens?.[0]?.sequence);
  check("2. Frame Output is as it was", same(outputState(), out0), outputState());

  /* ---------- 3. choosing Magic asks for the length; Cancel changes nothing ---------- */
  const writes0 = writes.length;
  await clickMode("Magic Sequence Prompt");
  check("3. choosing Magic Sequence Prompt opens the length popup", await until(async () => !!(await dialog()), 5000), await dialog());
  let d = await dialog();
  check("3. it is prefilled with the timeline's length (0:07)", !!d && d.value === "0:07" && d.read.startsWith("0:07 (7 seconds)"), d);
  await typeLength("1:5");
  d = await dialog();
  check("3. a length it can't read is refused, saying why, and Write is off", !!d && d.readError && /m:ss|minutes|seconds/i.test(d.read) && d.confirmDisabled === true, d);
  await typeLength("2.5");
  d = await dialog();
  check("3. a decimal is refused with the whole-seconds rule", !!d && d.read === "Use whole seconds, like 45 or 1:30." && d.confirmDisabled === true, d);
  await shoot("02-length-popup-invalid");
  await cancel();
  n = await node();
  check("3. Cancel: no popup, still Scene References, nothing written", !(await dialog()) && !!n && n.modes[1].active && n.rows === 2 && writes.length === writes0, { dialog: await dialog(), modes: n?.modes, writes: writes.length - writes0 });
  check("3. Cancel: the saved sequence is untouched", (gs().mode ?? "scenes") === "scenes" && vid0().prompt === VISUALS && !gs().magic, gs());

  /* ---------- 4. confirming writes one timecoded prompt for the whole sequence ---------- */
  await clickMode("Magic Sequence Prompt");
  await until(async () => !!(await dialog()), 5000);
  await typeLength("10");
  d = await dialog();
  check("4. 10 reads back as 0:10 (10 seconds), within the model's 15 s", !!d && d.read.startsWith("0:10 (10 seconds)") && d.warn === null && d.confirmDisabled === false, d);
  writer = "slow";
  await confirm();
  await until(async () => (await node())?.regen === "Writing…", 5000);
  n = await node();
  check("4. while it is written, the node shows the length asked for and says it is writing it", !!n && n.length === "Length 0:10 (being written)" && n.status === "Writing a 0:10 sequence prompt…", n && { length: n.length, status: n.status });
  check("4. …and the Sequence node's clip length follows it (no warning against the 0:07 timeline)", !!n && n.genWarn === null, n?.genWarn);
  await shoot("03a-magic-being-written");
  // Closed and reopened mid-write: still writing, and nothing starts a second write.
  await page.locator(".prod-graph-head button", { hasText: /^Close$/ }).click();
  await page.locator(P).waitFor({ state: "detached", timeout: 5000 });
  await page.locator(".seq-bar-open").first().click();
  await page.locator(P).waitFor({ timeout: 15000 });
  await sleep(800);
  n = await node();
  check("4. closed and reopened mid-write, the node still says it is writing 0:10", !!n && n.status === "Writing a 0:10 sequence prompt…" && n.regen === "Writing…" && n.modes[0].active, n && { status: n.status, regen: n.regen, modes: n.modes });
  await clickMode("Scene References");
  await sleep(500);
  await clickMode("Magic Sequence Prompt");
  await sleep(500);
  check("4. …and going to Scenes and back mid-write neither asks for a length nor writes again", !(await dialog()) && writes.length === writes0 + 1, { dialog: await dialog(), writes: writes.length - writes0 });
  writer = "ok";
  await idle();
  n = await node();
  const w1 = writes.at(-1);
  check("4. the model was asked once for 0:10, with the Scene prompt's two references to cite (no frames)", writes.length === writes0 + 1 && w1?.target === 10 && same(w1.tags, ["@[Dock]", "@[Gull]"]) && !/Shot 0100|seqframe/.test(w1.tags.join(" ")), w1 && { target: w1.target, tags: w1.tags });
  check("4. the node shows Magic: the prompt, Length 0:10, no scene rows, no frame sockets", !!n && n.modes[0].active && n.text.startsWith("[0:00–0:05] Fog over") && n.length === "Length 0:10" && n.rows === 0 && n.frameSockets === 0, n);
  check("4. the timecode check says it runs 0:00 to 0:10", !!n && n.check?.ok === true && n.check.text.includes("0:00 to 0:10"), n?.check);
  check("4. the general references are listed in upload order with their labels", !!n && same(n.refs, ["Dock reference image 1", "Gull reference image 2"]), n?.refs);
  const s4 = gs();
  const frameEdges = () => (seqDoc().graph?.edges ?? []).filter((e) => /^in-frame-/.test(e.to?.port ?? "")).map((e) => `${e.from.node}>${e.to.port}`);
  check("4. saved: mode magic, length 10 s, the Scene prompt parked with its reference wires", s4.mode === "magic" && s4.magic?.targetSec === 10 && s4.parked?.scenes?.prompt === VISUALS && same(s4.parked?.scenes?.wires, ["ref:r1", "ref:r2"]), s4);
  check("4. the member-frame wires stay in the saved graph (only not drawn)", same(frameEdges(), ["ref:seqframe:s1>in-frame-0", "ref:seqframe:s2>in-frame-1"]), frameEdges());
  check("4. Frame Output is as it was", same(outputState(), out0), outputState());
  await shoot("03-magic-written");

  /* ---------- 5. switching is non-destructive and never asks again ---------- */
  const magicText = vid0().prompt;
  await clickMode("Scene References");
  await sleep(700);
  n = await node();
  check("5. back to Scene References: no popup, Visuals and both rows restored", !(await dialog()) && !!n && n.modes[1].active && n.text.includes("Dawn light") && n.rows === 2 && n.frameSockets === 2, n);
  check("5. saved: the Scene prompt is live again, the Magic prompt parked with its length", vid0().prompt === VISUALS && gs().parked?.magic?.prompt === magicText && gs().magic?.targetSec === 10, gs());
  await shoot("04-back-to-scenes");
  const writes5 = writes.length;
  await clickMode("Magic Sequence Prompt");
  await sleep(700);
  n = await node();
  check("5. to Magic again: no popup, no new write, the same prompt and length", !(await dialog()) && writes.length === writes5 && vid0().prompt === magicText && !!n && n.length === "Length 0:10", { dialog: await dialog(), writes: writes.length - writes5, length: n?.length });
  check("5. Frame Output is as it was", same(outputState(), out0), outputState());

  /* ---------- 6. Regenerate: prefilled; Cancel keeps all; a longer length warns about the model ---------- */
  await page.click(`${P} .prod-graph-seq-magic-regen`);
  await until(async () => !!(await dialog()), 5000);
  d = await dialog();
  check("6. Regenerate opens the same popup, prefilled with 0:10", !!d && d.value === "0:10", d);
  await cancel();
  check("6. cancelling Regenerate changes nothing", vid0().prompt === magicText && gs().magic?.targetSec === 10 && writes.length === writes5, gs().magic);
  await page.click(`${P} .prod-graph-seq-magic-regen`);
  await until(async () => !!(await dialog()), 5000);
  await typeLength("0:20");
  d = await dialog();
  check("6. 0:20 is over the model's 15 s: the popup says so and still allows it", !!d && !!d.warn && d.warn.includes("15 s") && d.warn.includes("0:20") && d.confirmDisabled === false, d);
  await shoot("05-regenerate-over-model");
  writer = "bad-once";
  const writes6 = writes.length;
  await confirm();
  await idle();
  n = await node();
  check("6. a reply that ends short is sent back once with what was wrong, and the fixed one is kept", writes.length === writes6 + 2 && !writes.at(-2).retry && writes.at(-1).retry && /ends? at|end at/.test(writes.at(-1).user) && gs().magic?.targetSec === 20 && vid0().prompt.includes("–0:20]"), { writes: writes.slice(writes6).map((w) => ({ t: w.target, retry: w.retry })), magic: gs().magic });
  check("6. the node and the Sequence node both warn that the model makes up to 15 s; the length is kept", !!n && n.length === "Length 0:20" && !!n.warn && n.warn.includes("15 s") && !!n.genWarn && n.genWarn.includes("15 s"), n && { length: n.length, warn: n.warn, genWarn: n.genWarn });
  await shoot("06-over-model-warning");
  writer = "ok";

  /* ---------- 7. a failed Regenerate keeps the previous prompt and length; Try again ---------- */
  const before7 = { prompt: vid0().prompt, magic: gs().magic };
  writer = "fail";
  await page.click(`${P} .prod-graph-seq-magic-regen`);
  await until(async () => !!(await dialog()), 5000);
  await typeLength("15");
  await confirm();
  await idle();
  await until(async () => !!(await node())?.error, 10000);
  n = await node();
  check("7. the failure is said on the node with Try again", !!n?.error && /overloaded|busy|try again/i.test(n.error), n?.error);
  check("7. the previous prompt and length are kept, and the node names the 0:15 that wasn't written", vid0().prompt === before7.prompt && same(gs().magic, before7.magic) && !!n && n.length === "Length 0:20 · 0:15 not written", { prompt: vid0().prompt.slice(0, 60), magic: gs().magic, length: n?.length });
  await shoot("07-regenerate-failed");
  writer = "ok";
  await page.evaluate((P) => [...document.querySelectorAll(`${P} .prod-graph-seq-magic-error button`)].find((b) => b.textContent === "Try again")?.click(), P);
  await idle();
  await until(() => gs().magic?.targetSec === 15, 10000);
  n = await node();
  check("7. Try again writes for the length that failed (0:15), and it lands", gs().magic?.targetSec === 15 && vid0().prompt.includes("–0:15]") && !!n && n.length === "Length 0:15" && !n.error && !n.warn && !n.genWarn, { magic: gs().magic, n });

  /* ---------- 8. a hand edit is checked live ---------- */
  const written = vid0().prompt;
  await page.locator(`${P} .prompt-content-editor`).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n[0:15–0:18] Fade out.");
  await sleep(700);
  n = await node();
  check("8. typing past the length is flagged as it is typed", !!n?.check && n.check.ok === false && n.check.text.includes("0:18") && n.check.text.includes("0:15"), n?.check);
  check("8. …before the edit is saved (it saves when the box is left)", vid0().prompt === written, vid0().prompt.slice(-60));
  await shoot("08-hand-edit-flagged");
  for (let i = 0; i < "\n[0:15–0:18] Fade out.".length; i++) await page.keyboard.press("Backspace");
  await sleep(500);
  n = await node();
  check("8. taking the edit back clears the flag", !!n?.check && n.check.ok === true, n?.check);
  await page.keyboard.press("Escape");
  await sleep(700);
  check("8. leaving the box keeps the written prompt", vid0().prompt === written && (await page.locator(P).count()) === 1, vid0().prompt.slice(-60));

  /* ---------- 9. Magic submits only its prompt and general references ---------- */
  const out9 = outputState();
  c = await generate("9. Magic");
  check("9. it uploads Dock then Gull, and no frame", !!c && same(c.imageDims, [DOCK, GULL]) && !c.startDims.length && !c.singleDims.length, c && { got: c.imageDims, want: [DOCK, GULL] });
  check("9. the prompt is the timecoded one, labelled in upload order, with no scene line or framing reference", !!c && c.prompt.startsWith("[0:00–0:07] Fog over Dock (reference image 1)") && c.prompt.includes("Gull (reference image 2)") && !c.prompt.includes("Framing Reference") && !c.prompt.includes("Pier walk") && !c.prompt.includes("Hard Cut"), c?.prompt);
  check("9. the clip is asked for at the prompt's 15 s", !!c && c.duration === "15", c?.duration);
  check("9. the take records Magic, 0:15 and the references", same(vid0().gens?.[0]?.sequence, { mode: "magic", targetSec: 15, references: ["Dock", "Gull"] }), vid0().gens?.[0]?.sequence);
  check("9. Frame Output is as it was", same(outputState(), out9) && same(outputState(), out0), outputState());

  /* ---------- 10. the history says how each take was made ---------- */
  await page.click(`${G} .prod-graph-gen-history`);
  await page.locator(".prod-graph-history").waitFor({ timeout: 5000 });
  await sleep(500);
  const captions = await page.evaluate(() => [...document.querySelectorAll(".prod-graph-history-cell")].map((c) => c.querySelector(".prod-graph-history-caption")?.textContent ?? null));
  check("10. the newest take says Magic Sequence Prompt · 0:15 · Dock, Gull; the one before Scene References with its uploads; older takes nothing", captions[0] === "Magic Sequence Prompt · 0:15 · Dock, Gull" && captions[1] === "Scene References · Shot 0100, Shot 0200, Dock, Gull" && captions.slice(2).every((x) => x === null), captions);
  await shoot("09-history-captions");
  await page.keyboard.press("Escape");
  await sleep(400);

  /* ---------- 11. restart: Magic, its prompt and length, and the parked Scene prompt are all there ---------- */
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
  if (child.exitCode === null) child.kill();
  await sleep(1500);
  ({ page, exited } = await launch());
  await openSequence();
  n = await node();
  check("11. after a restart the node opens in Magic with its prompt and Length 0:15", !!n && n.modes[0].active && n.text.startsWith("[0:00–0:07]") && n.length === "Length 0:15" && n.rows === 0, n && { modes: n.modes, length: n.length, text: n.text.slice(0, 40) });
  check("11. saved: the Scene prompt is still parked intact", gs().parked?.scenes?.prompt === VISUALS && same(gs().segments.map((s) => s.prompt), ["Pier walk", "Boat leaves"]), gs());
  await shoot("10-after-restart-magic");

  /* ---------- 12. Scene References after Magic submits nothing of Magic ---------- */
  await clickMode("Scene References");
  await sleep(900);
  n = await node();
  check("12. Scene References is back as it was", !!n && n.modes[1].active && n.text.includes("Dawn light") && n.rows === 2, n);
  c = await generate("12. Scene References after Magic");
  check("12. frames then the Visuals' references, as before", !!c && same(c.imageDims, [F1, F2, DOCK, GULL]), c?.imageDims);
  check("12. no Magic text in the prompt", !!c && !c.prompt.includes("[0:00–") && !c.prompt.includes("Fog over") && c.prompt.includes("Pier walk"), c?.prompt);
  check("12. the take records Scene References", vid0().gens?.[0]?.sequence?.mode === "scenes", vid0().gens?.[0]?.sequence);
  check("12. Frame Output is as it was", same(outputState(), out0), outputState());
  await shoot("11-scenes-after-magic");

  /* ---------- 13. a member frame cited in the Visuals goes out as its upload, never as a chip ---------- */
  // The @ menu offers references only (frames come in through their sockets); a frame chip gets into the Visuals
  // typed in full, pasted, or from a sequence seeded with them.
  await page.locator(`${P} .prompt-content-editor`).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Open on @[Shot 0200].");
  await sleep(300);
  await page.keyboard.press("Escape");
  // Wait for the whole sentence: the chip is saved as soon as it forms and the full stop a moment later, so a
  // look between the two saw the prompt without its last character (two runs in three at 120 frames a second).
  await until(() => vid0().prompt === `${VISUALS} Open on @[Shot 0200].`, 5000);
  check("13. the chip is saved in the Visuals", vid0().prompt === `${VISUALS} Open on @[Shot 0200].`, vid0().prompt);
  n = await node();
  check("13. the Sequence node still says 2 scene frames and 2 references (the frame chip is not a third)", n?.source?.text === "Made from 2 scene frames and 2 references", n?.source);
  c = await generate("13. Scene References with a frame chip");
  check("13. the same four images go up, each once", !!c && same(c.imageDims, [F1, F2, DOCK, GULL]), c?.imageDims);
  check("13. the chip goes out as \"Shot 0200 (reference image 2)\", the frame's upload, and never as @[Shot 0200]", !!c && c.prompt.includes("Open on Shot 0200 (reference image 2).") && !c.prompt.includes("@[Shot") && c.prompt.includes("Framing Reference <<<image_2>>>"), c?.prompt);
  await shoot("12-frame-chip-in-visuals");

  /* ---------- 14. a member frame missing on disk: refused, naming it; nothing is sent ---------- */
  const f2 = ws("boards/0200/shot-0200-mxseedframe2.jpg");
  fs.renameSync(f2, `${f2}.away`);
  const calls14 = callCount(), takes14 = vid0().gens?.length ?? 0;
  let pressed14 = "";
  await until(async () => (pressed14 = await press()) === "ok", 15000);
  const errBox = () => page.evaluate(() => {
    const e = document.querySelector(".prod-error"); if (!e) return null;
    const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: e.textContent ?? "", onTop: !!top && e.contains(top) };
  });
  await until(async () => (await errBox())?.text.includes("can't be read"), 20000);
  const err14 = await errBox();
  check("14. Generate with Shot 0200's frame missing is refused, in plain words naming the shot and the file", pressed14 === "ok" && !!err14 && err14.text.startsWith("Shot 0200's frame can't be read (boards/0200/shot-0200-mxseedframe2.jpg is missing or damaged)") && err14.text.includes("Nothing was submitted"), { pressed14, err14 });
  check("14. the refusal shows above the canvas, not behind it", !!err14?.onTop, err14);
  await sleep(1500);
  check("14. nothing went to the vendor and no take was added", callCount() === calls14 && (vid0().gens?.length ?? 0) === takes14, { calls: callCount() - calls14, takes: (vid0().gens?.length ?? 0) - takes14 });
  await shoot("13-missing-frame-refused");
  fs.renameSync(`${f2}.away`, f2);

  const dprEnd = await page.evaluate(() => window.devicePixelRatio);
  check(`the page stayed at the scale asked for (${scale ?? "own"})`, !scale || Math.abs(dprEnd - Number(scale)) < 0.01, dprEnd);
  await page.evaluate(() => window.close()).catch(() => {});
  await Promise.race([exited, sleep(8000)]);
} catch (e) { failed++; console.log("ERROR", String(e?.stack ?? e).slice(0, 1200)); } finally { if (child && child.exitCode === null) child.kill(); server.close(); await stub.close?.(); }
fs.writeFileSync(path.join(outDir, "writes.json"), JSON.stringify(writes, null, 2));
fs.writeFileSync(path.join(outDir, "main.log"), Buffer.concat(processOutput).toString("utf8"));
console.log(problems.length ? `Errors logged:\n${problems.join("\n")}` : "No renderer errors logged.");
console.log(outDir);
await sleep(1000);
for (const dir of [userData, folder, cwd, appTemp]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still locked */ } }
process.exit(failed || problems.length ? 1 : 0);

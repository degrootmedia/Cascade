/**
 * Built-app check: Default Models (tasks/todo.md, "Default Models").
 * Launches the BUILT app with a throwaway profile and drives the real UI over CDP. Nothing reaches a real vendor:
 *
 *   - node.exe stands in for the Higgsfield CLI and for the OpenArt CLI: `node.exe <subcommand> …` runs the file of
 *     that name in the app's working folder (as scripts/frame-video-verify.mjs does). One `model` file answers both:
 *     Higgsfield's calls end in `--no-color`, OpenArt's do not. Every call is written to calls.log;
 *   - the team's storage is a local server (CASCADE_TEAM_SETTINGS_URL), empty until the team's part of the check;
 *   - the chat provider is a local stand-in for the Anthropic API with a key made up here (Settings does not close
 *     until a key is saved). No chat is sent.
 *
 *   npx electron-vite build --outDir _verify-build   and   { "main": "main/index.js" } in _verify-build/package.json
 *   node scripts/default-models-verify.mjs --app _verify-build --scale 1      and again with   --scale 1.5
 *
 * Checks:
 *   1. Settings names the section Default Models (no "Default LLM"); it holds "Chat and pipeline" and "Image and video";
 *   2. the provider in use comes first and is marked; each row offers what its pickers offer (In-betweener: only the
 *      model with an end frame; Upscale and Edit video: none here); a provider that is not connected is said to be;
 *   3. a default chosen there is saved, per provider (one for the provider in use, one for another, set ahead);
 *   4. the rows fit the Settings window at this scale;
 *   5. a new Video node starts on the default: not on the model last used, not on the first in the list;
 *   6. a Video node with a model saved on it keeps that model;
 *   7. a request that names no model is sent to the vendor with the default; one that names a model, with that one;
 *   8. with another provider in use, a new Video node starts on that provider's own default; back again, on the first's;
 *   9. after a restart (quitting as a user does) the defaults are as they were left, and a new Video node follows them;
 *  10. the team's defaults: taken at the next start and marked "team"; the user's later choice stays through a
 *      restart; a default the team changes is taken; one the team takes away is cleared while it is still the team's;
 *  11. no renderer or main errors.
 *
 * Output: <out>/<timestamp>-default-models-<scale>/*.png and report.json. Exit 1 on any failed check or logged error.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9361"));
const scale = arg("--scale", null);
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`);
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-default-models-${scale ?? "own"}`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-defaults-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-defaults-film-"));
const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-defaults-cli-"));
fs.mkdirSync(outDir, { recursive: true });

const results = [];
const problems = [];
const shots = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (list) => [...list].sort();
const within = async (cond, ms = 20_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(150)) if (await cond()) return true;
  return false;
};

/* ---------- the vendors' stand-in ---------- */

const H = "higgsfield-cli:";
const O = "openart-cli:";
const SEEDANCE = `${H}seedance_2_5`;
const FAKE_VIDEO = `${H}fake_video`; // the first in Higgsfield's list
const FAKE_TWEEN = `${H}fake_tween`; // the only one with an end frame; also the model "last used" for video
const OA_ONE = `${O}oa-video-one`; // the first in OpenArt's list
const OA_TWO = `${O}oa-video-two`;

const draw = (file, color, text, video) =>
  execFileSync(ffmpeg, [
    "-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${color}:s=640x360:r=24:d=2`,
    "-vf", `drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text='${text}':fontsize=56:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`,
    ...(video ? ["-pix_fmt", "yuv420p"] : ["-frames:v", "1"]), file,
  ]);
const clip = path.join(cliDir, "made.mp4");
draw(clip, "darkgreen", "GENERATED", true);
const web = http.createServer((_q, r) => {
  r.writeHead(200, { "Content-Type": "video/mp4" });
  r.end(fs.readFileSync(clip));
});
await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
const webPort = web.address().port;

const logLine = `require("fs").appendFileSync(require("path").join(__dirname, "calls.log"), require("path").basename(__filename) + " " + process.argv.slice(2).join(" ") + "\\n");`;
fs.writeFileSync(path.join(cliDir, "version"), `console.log("1.0.0")`);
fs.writeFileSync(path.join(cliDir, "account"), `console.log(JSON.stringify({ status: "ok", email: "maker@studio.test", credits: 100 }))`);
fs.writeFileSync(
  path.join(cliDir, "model"),
  `${logLine}
const a = process.argv.slice(2);
const VIDEO = [["fake_video", "Fake Video"], ["seedance_2_5", "Seedance 2.5"], ["fake_tween", "Fake Tween"]];
const IMAGE = [["fake_image", "Fake Image"], ["fake_paint", "Fake Paint"]];
if (a.includes("--no-color")) {
  // The Higgsfield CLI.
  if (a[0] === "list") {
    const video = a.includes("--video");
    console.log(JSON.stringify((video ? VIDEO : IMAGE).map(([job_type, name]) => ({ job_type, name, type: video ? "video" : "image" }))));
  } else {
    const video = VIDEO.some(([id]) => id === a[1]);
    console.log(JSON.stringify({
      job_type: a[1],
      parameters: [{ name: "prompt", type: "string", required: true }, ...(video ? [{ name: "duration", type: "integer", enum: [3, 5] }] : [])],
      medias: a[1] === "fake_tween" ? [{ roles: ["start_image"] }, { roles: ["end_image"] }] : [{ roles: ["image_references"] }],
    }));
  }
} else if (a[0] === "list") {
  // The OpenArt CLI.
  const video = { video: [{ mode: "text2video" }, { mode: "image2video" }] };
  console.log(JSON.stringify([
    { model: "oa-image", displayName: "OA Image", media: ["image"], modes: { image: [{ mode: "text2image" }, { mode: "image2image" }] } },
    { model: "oa-video-one", displayName: "OA Video One", media: ["image"], modes: video },
    { model: "oa-video-two", displayName: "OA Video Two", media: ["image"], modes: video },
  ]));
} else if (a[0] === "form") {
  console.log(JSON.stringify({ jsonSchema: { properties: { prompt: { type: "string" }, startFrame: { type: "object", properties: { type: {}, url: {} } }, duration: { type: "string", enum: ["5s", "10s"] } } } }));
} else {
  console.log("[]");
}`
);
fs.writeFileSync(
  path.join(cliDir, "generate"),
  `${logLine}
const a = process.argv.slice(2);
const id = "11111111-2222-4333-8444-" + String(Date.now()).slice(-12).padStart(12, "0");
if (a[0] === "create") console.log(JSON.stringify({ id, status: "queued" }));
else if (a[0] === "wait" || a[0] === "get") setTimeout(() => console.log(JSON.stringify({ id: a[1], status: "completed", result_url: "http://127.0.0.1:${webPort}/out-" + Date.now() + ".mp4" })), 400);
else console.log("{}");`
);
const calls = () => (fs.existsSync(path.join(cliDir, "calls.log")) ? fs.readFileSync(path.join(cliDir, "calls.log"), "utf8").split(/\r?\n/).filter(Boolean) : []);
/** The models the vendor was asked to generate with, in order. */
const created = () => calls().flatMap((l) => l.match(/^generate create (\S+)/)?.[1] ?? []);

/* ---------- the chat provider's stand-in: only so that a key can be saved ---------- */

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`; // shaped like a real key, valid only for the stand-in
const stub = await startAnthropicStub({ validKey: KEY, respond: () => ({ blocks: [{ type: "text", text: "Not asked for here." }], usage: { output_tokens: 4 } }) });

/* ---------- the team's storage ---------- */

const storage = { text: null };
const storageServer = http.createServer((req, res) => {
  if (req.url !== "/cascade/team.json" || storage.text === null) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not here");
    return;
  }
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" });
  res.end(storage.text);
});
await new Promise((resolve) => storageServer.listen(0, "127.0.0.1", resolve));
const teamFile = (published, mediaModels) => JSON.stringify({ format: 1, published, defaults: { mediaModels }, locked: {} });
const V1 = "2026-12-09T10:00:00.000Z";
const V2 = "2026-12-09T11:00:00.000Z";

/* ---------- the profile and the production ---------- */

const PROD = "defaultscheck";
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d));
const still = { path: "", prompt: "", model: "m", at: "" };
const shotsDoc = [1, 2, 3].map((n) => {
  draw(path.join(folder, `boards/s${n}.jpg`), "gray", `STILL ${n}`, false);
  const base = { id: `s${n}`, number: `0${n}00`, audio: "", visual: `Frame ${n}`, durationSec: 3, graphMigrated: true, graphImageGens: [{ ...still, path: `boards/s${n}.jpg` }] };
  // Frame 1 has no Video node yet. Frame 2's has a model saved on it. Frame 3's is asked for from outside the window.
  if (n === 2) Object.assign(base, { graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0", graphVideoNodes: [{ id: "vid0", prompt: "the camera pans slowly", model: FAKE_VIDEO, source: { kind: "imagegen" } }] });
  if (n === 3) Object.assign(base, { graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0", graphVideoNodes: [{ id: "vid0", prompt: "the camera pans slowly", source: { kind: "imagegen" } }] });
  return base;
});
const now = new Date().toISOString();
const docFile = path.join(userData, "productions", `${PROD}.json`);
fs.writeFileSync(
  docFile,
  JSON.stringify({
    meta: { id: PROD, name: "Default models check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
    visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots: shotsDoc }], characters: [], products: [], references: [],
    openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  })
);
// Both CLIs are the stand-in; Higgsfield CLI is in use; the video model used last is not the one that will be the default.
fs.writeFileSync(
  path.join(userData, "settings.json"),
  JSON.stringify({ higgsfieldCliBinary: process.execPath, openartCliBinary: process.execPath, mediaProvider: "higgsfield-cli", mediaDefaults: { video: { model: FAKE_TWEEN } } })
);
const ownSettings = () => JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
const shotDoc = (n) => JSON.parse(fs.readFileSync(docFile, "utf8")).scenes[0].shots[n - 1];

/* ---------- the app ---------- */

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url, CASCADE_TEAM_SETTINGS_URL: `http://127.0.0.1:${storageServer.address().port}/cascade` };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(require("electron"), [...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd: cliDir, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(2500);
  return { child, browser, page };
}

/** Quit like a user (lessons: a hard kill is not a restart). */
async function quit(run) {
  const exited = new Promise((r) => run.child.once("exit", () => r("exited")));
  try {
    await run.page.evaluate(() => window.close());
  } catch {
    /* already closing */
  }
  const how = await Promise.race([exited, sleep(12_000).then(() => "timeout")]);
  try {
    await run.browser.close();
  } catch {
    /* gone */
  }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    run.child.kill();
    await exited;
  }
  await sleep(800);
}

async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}

async function openSettings(page) {
  if (!(await page.locator(".settings-modal").count())) {
    const settingsButton = page.locator(".sidebar-footer button", { hasText: "Settings" });
    if (!(await settingsButton.isVisible())) await page.getByRole("tab", { name: "Chat" }).first().click();
    await settingsButton.click({ timeout: 5000 });
  }
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
}
const railTitles = (page) => page.locator(".settings-rail-scroll button").evaluateAll((bs) => bs.map((b) => b.textContent.replace(/\s+/g, " ").trim()));
async function openSection(page, title) {
  await openSettings(page);
  const button = () => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) });
  if (!(await button().count())) {
    for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  }
  await button().first().click({ timeout: 5000 });
  await sleep(500);
}
async function closeSettings(page) {
  if (!(await page.locator(".settings-modal").count())) return;
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
}

/** Settings → Default Models, with the provider in use's lists read. */
async function openDefaults(page, provider) {
  await openSection(page, "Default Models");
  await page.waitForFunction((p) => (document.querySelector(`select[data-default-model="${p}:video"]`)?.options.length ?? 0) > 1, provider, { timeout: 45_000 }).catch(() => {});
}
/** What Settings shows of the defaults: the providers in order, and each one's rows. */
const defaultsShown = (page) =>
  page.evaluate(() => ({
    providers: [...document.querySelectorAll("[data-default-models-provider]")].map((el) => ({
      id: el.dataset.defaultModelsProvider,
      inUse: el.tagName !== "DETAILS",
      name: (el.querySelector(".default-models-name")?.textContent ?? "").replace(/\s+/g, " ").trim(),
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
    })),
    rows: Object.fromEntries(
      [...document.querySelectorAll("select[data-default-model]")].map((s) => [
        s.dataset.defaultModel,
        {
          value: s.value,
          disabled: s.disabled,
          options: [...s.options].map((o) => o.value),
          first: s.options[0]?.textContent ?? "",
          team: !!s.parentElement?.previousElementSibling?.querySelector(".default-models-team"),
        },
      ])
    ),
    labels: [...document.querySelectorAll("#settings-panel-models .setting-field-label, #settings-panel-models label, #settings-panel-models h3, #settings-panel-models h4")].map((el) => el.textContent.replace(/\s+/g, " ").trim()),
    panelText: (document.querySelector("#settings-panel-models")?.textContent ?? "").replace(/\s+/g, " "),
    teamHint: [...document.querySelectorAll("#settings-panel-models .hint.team-set")].map((el) => el.textContent.replace(/\s+/g, " ").trim()),
  }));
const choose = async (page, provider, row, model) => {
  await page.locator(`select[data-default-model="${provider}:${row}"]`).selectOption(model);
  await sleep(300);
};
const savedDefaults = () => ownSettings().defaultMediaModels ?? {};
const view = (page) => page.evaluate(() => window.cascade.getDefaultMediaModels());

/** Production Assistant → the production → its Storyboard page. */
async function openStoryboard(page) {
  await closeSettings(page);
  await page.getByRole("tab", { name: "Production Assistant" }).click();
  await sleep(600);
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
  if (!(await page.locator(".prod-board").count())) await page.locator("nav.prod-steps button", { hasText: /Storyboard/ }).first().click();
  await page.locator(".prod-board").first().waitFor({ timeout: 15_000 });
}
async function closeNodes(page) {
  if (!(await page.locator(".prod-graph-overlay").count())) return;
  await page.locator(".prod-graph-overlay .prod-graph-head button.prod-btn", { hasText: /^Close$/ }).click();
  await page.locator(".prod-graph-overlay").waitFor({ state: "detached", timeout: 10_000 });
}
/** The node view of frame n. */
async function openNodes(page, n) {
  await closeNodes(page);
  await page.evaluate((n) => [...document.querySelectorAll(".prod-board")].find((el) => el.querySelector(".prod-board-number")?.textContent === `0${n}00`).querySelector(".prod-board-nodes").click(), n);
  await page.locator(".prod-graph-overlay .react-flow__node").first().waitFor({ timeout: 15_000 });
  await sleep(2500); // the pickers' lists are read when the view opens
}
/** Every Video node on the canvas with what its model picker shows. */
const videoPickers = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".prod-graph-overlay .react-flow__node")].flatMap((n) => {
      const s = n.querySelector('select[title="Video model"]');
      return s ? [{ id: n.dataset.id, value: s.value, options: [...s.options].map((o) => o.value) }] : [];
    })
  );
/** Drag "Video generation" from the node shelf onto the canvas; the picker of the node that appears. */
async function addVideoNode(page) {
  const before = new Set((await videoPickers(page)).map((p) => p.id));
  const fresh = async () => (await videoPickers(page)).find((p) => !before.has(p.id)) ?? null;
  await page.locator(".prod-graph-tools-search").fill("Video generation");
  const tile = page.locator(".prod-graph-tools-item").filter({ has: page.locator(".prod-graph-tools-label", { hasText: /^Video generation$/ }) });
  await tile.waitFor({ timeout: 5000 });
  const canvas = page.locator(".prod-graph-overlay .prod-graph-canvas");
  const box = await canvas.boundingBox();
  const at = { x: Math.round(box.width * (0.3 + 0.1 * (before.size % 4))), y: Math.round(box.height * 0.55) };
  await tile.dragTo(canvas, { targetPosition: at });
  let how = "dragged from the shelf";
  if (!(await within(async () => !!(await fresh()), 4000))) {
    // The same drop, as events: the shelf's own payload on the canvas.
    how = "dropped as events (the mouse drag placed nothing)";
    await page.evaluate(({ x, y }) => {
      const el = document.querySelector(".prod-graph-overlay .prod-graph-canvas");
      const r = el.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("application/x-cascade-tool", "video");
      for (const type of ["dragover", "drop"]) el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + y }));
    }, at);
    await within(async () => !!(await fresh()), 4000);
  }
  await sleep(1200); // let the node settle on the list it was given
  await page.locator(".prod-graph-tools-search").fill("");
  return { node: await fresh(), how };
}
/** The dial in the top bar. */
async function useProvider(page, name, id) {
  await closeNodes(page);
  await page.locator(`[aria-label="Media generation provider"] [role="radio"][aria-label^="${name}"]`).click({ timeout: 5000 });
  await within(async () => (await page.evaluate(() => window.cascade.getMediaProvider())) === id, 10_000);
  await sleep(1500);
}
const mainLog = () => {
  const file = path.join(userData, "main.log");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};

let run;
try {
  run = await launch();
  let { page } = run;
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  console.log(`The page is at ${dpr} times.`);

  // A key for the chat provider, so that Settings can be closed.
  await openSection(page, "Providers");
  const providersPanel = page.locator("#settings-panel-providers");
  await providersPanel.locator("select").first().selectOption("anthropic");
  await providersPanel.locator('input[type="password"]').fill(KEY);
  await providersPanel.getByRole("button", { name: "Save", exact: true }).click();
  await providersPanel.locator(".test-result.ok").waitFor({ timeout: 30_000 });

  /* ---------- 1. the section ---------- */
  await openDefaults(page, "higgsfield-cli");
  const rail = await railTitles(page);
  let shown = await defaultsShown(page);
  check("1", 'Settings names the section "Default Models", and nothing is called "Default LLM"', rail.includes("Default Models") && !rail.some((t) => /Default LLM/i.test(t)) && !/Default LLM/i.test(shown.panelText), rail.join(" | "));
  check("1", 'it holds "Chat and pipeline" and "Image and video"', /Chat and pipeline/.test(shown.panelText) && /Image and video/.test(shown.panelText), shown.panelText.slice(0, 160));

  /* ---------- 2. the rows ---------- */
  const row = (id) => shown.rows[id] ?? { value: null, options: [], disabled: null, first: "" };
  check(
    "2",
    "the provider in use comes first and is marked; the others follow, closed",
    same(shown.providers.map((p) => [p.id, p.inUse]), [["higgsfield-cli", true], ["openart", false], ["openart-cli", false]]) && /^Higgsfield CLI in use$/.test(shown.providers[0]?.name ?? ""),
    shown.providers.map((p) => p.name).join(" | ")
  );
  check(
    "2",
    "Video offers the provider's video models; In-betweener only the one with an end frame; nothing is chosen yet",
    same(sorted(row("higgsfield-cli:video").options), sorted(["", FAKE_VIDEO, SEEDANCE, FAKE_TWEEN])) && same(row("higgsfield-cli:tween").options, ["", FAKE_TWEEN]) &&
      row("higgsfield-cli:video").value === "" && row("higgsfield-cli:video").first === "No default",
    `video: ${row("higgsfield-cli:video").options.join(", ")}; in-betweener: ${row("higgsfield-cli:tween").options.join(", ")}`
  );
  check(
    "2",
    "the image rows offer the image models; a row with no model for it says so and cannot be set",
    same(sorted(row("higgsfield-cli:image").options), sorted(["", `${H}fake_image`, `${H}fake_paint`])) &&
      ["upscale", "editvideo"].every((r) => row(`higgsfield-cli:${r}`).disabled === true && row(`higgsfield-cli:${r}`).first === "No model for this"),
    `image: ${row("higgsfield-cli:image").options.join(", ")}; upscale: "${row("higgsfield-cli:upscale").first}"; edit video: "${row("higgsfield-cli:editvideo").first}"`
  );
  const openartMcp = shown.providers.find((p) => p.id === "openart");
  check(
    "2",
    "a provider that is not connected is said to be, and its rows cannot be set",
    /not connected/.test(openartMcp?.name ?? "") && /OpenArt is not connected, so its models cannot be listed/.test(openartMcp?.text ?? "") && Object.entries(shown.rows).filter(([id]) => id.startsWith("openart:")).every(([, r]) => r.disabled),
    openartMcp?.name
  );

  /* ---------- 3. choosing ---------- */
  await choose(page, "higgsfield-cli", "video", SEEDANCE);
  await page.locator('details[data-default-models-provider="openart-cli"] > summary').click();
  await page.waitForFunction(() => (document.querySelector('select[data-default-model="openart-cli:video"]')?.options.length ?? 0) > 1, null, { timeout: 20_000 }).catch(() => {});
  const openartRows = (await defaultsShown(page)).rows["openart-cli:video"]?.options ?? [];
  await choose(page, "openart-cli", "video", OA_TWO);
  const wantSaved = { "higgsfield-cli": { video: SEEDANCE }, "openart-cli": { video: OA_TWO } };
  const savedOk = await within(() => same(savedDefaults(), wantSaved), 8000);
  shown = await defaultsShown(page);
  check(
    "3",
    "a default chosen in Settings is saved, for the provider in use and for another one set ahead",
    savedOk && shown.rows["higgsfield-cli:video"].value === SEEDANCE && shown.rows["openart-cli:video"].value === OA_TWO && same(openartRows, ["", OA_ONE, OA_TWO]) &&
      /1 default/.test(shown.providers.find((p) => p.id === "openart-cli")?.name ?? ""),
    `settings.json: ${JSON.stringify(savedDefaults())}`
  );

  /* ---------- 4. the rows fit ---------- */
  const fit = await page.evaluate(() => {
    const modal = document.querySelector(".settings-modal").getBoundingClientRect();
    const panel = document.querySelector("#settings-panel-models");
    let scroller = panel;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1 && scroller !== document.body) scroller = scroller.parentElement;
    const selects = [...panel.querySelectorAll("select[data-default-model]")].filter((s) => s.getClientRects().length);
    return {
      count: selects.length,
      outside: selects.filter((s) => { const r = s.getBoundingClientRect(); return r.left < modal.left - 1 || r.right > modal.right + 1; }).length,
      narrow: selects.filter((s) => s.getBoundingClientRect().width < 140).length,
      // A label that runs under its dropdown.
      overlap: selects.filter((s) => { const l = s.parentElement.previousElementSibling?.getBoundingClientRect(); const r = s.getBoundingClientRect(); return l && l.right > r.left + 1 && l.bottom > r.top + 1 && l.top < r.bottom - 1; }).length,
      sideways: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
    };
  });
  check("4", `the rows fit the Settings window at ${dpr} times: no dropdown runs out of it, none is squeezed, nothing scrolls sideways`, fit.count >= 16 && fit.outside === 0 && fit.narrow === 0 && fit.overlap === 0 && fit.sideways <= 1, JSON.stringify(fit));
  await shot(page, "01-settings-default-models");
  await page.locator('select[data-default-model="openart-cli:video"]').scrollIntoViewIfNeeded();
  await shot(page, "02-settings-another-provider-set-ahead");

  /* ---------- 5. a new Video node ---------- */
  await openStoryboard(page);
  await openNodes(page, 1);
  const added = await addVideoNode(page);
  check(
    "5",
    "a new Video node starts on the default: not on the model last used, not on the first in the list",
    added.node?.value === SEEDANCE && added.node.options.includes(FAKE_TWEEN) && added.node.options[0] !== SEEDANCE,
    `${added.how}; it shows ${added.node?.value}; last used ${FAKE_TWEEN}; listed ${added.node?.options.join(", ")}`
  );
  await shot(page, "03-new-video-node-on-the-default");

  /* ---------- 6. a saved pick stays ---------- */
  await openNodes(page, 2);
  const kept = await videoPickers(page);
  check("6", "a Video node with a model saved on it keeps that model", kept.length === 1 && kept[0].value === FAKE_VIDEO, JSON.stringify(kept.map((p) => [p.id, p.value])));
  await shot(page, "04-saved-node-keeps-its-model");
  await closeNodes(page);

  /* ---------- 7. a request that names no model ---------- */
  const ask = (model) =>
    page.evaluate(
      ([prod, model]) => {
        window.cascade.generateVideoNode(prod, "s3", { nodeId: "vid0", sourcePath: "boards/s3.jpg", prompt: "the camera pans slowly", model, resolution: "1080p", durationSec: 3 }).catch((e) => { window.__genErr = String(e); });
      },
      [PROD, model]
    );
  const takes = () => shotDoc(3).graphVideoNodes?.[0]?.gens?.length ?? 0;
  await ask("auto");
  const first = await within(() => created().length >= 1 && takes() >= 1 && !shotDoc(3).pendingVideoGen, 60_000);
  await ask(FAKE_VIDEO);
  const second = await within(() => created().length >= 2 && takes() >= 2 && !shotDoc(3).pendingVideoGen, 60_000);
  check(
    "7",
    "a request that names no model is sent to the vendor with the default; one that names a model, with that one",
    first && second && same(created(), ["seedance_2_5", "fake_video"]),
    `the vendor was asked for ${created().join(", ") || "nothing"}; takes saved ${takes()}; ${await page.evaluate(() => window.__genErr ?? "no error")}`
  );

  /* ---------- 8. another provider ---------- */
  await useProvider(page, "OpenArt CLI", "openart-cli");
  const viewOther = await view(page);
  await openNodes(page, 1);
  const other = await addVideoNode(page);
  check(
    "8",
    "with another provider in use, a new Video node starts on that provider's own default (not its first model, not the other provider's default)",
    viewOther.active === "openart-cli" && same(viewOther.effective, { video: OA_TWO }) && other.node?.value === OA_TWO && other.node.options[0] === OA_ONE,
    `${other.how}; it shows ${other.node?.value}; listed ${other.node?.options.join(", ")}`
  );
  await shot(page, "05-another-provider-its-own-default");
  await useProvider(page, "Higgsfield CLI", "higgsfield-cli");
  await openNodes(page, 1);
  const back = await addVideoNode(page);
  check("8", "back on the first provider, a new Video node starts on its default again", back.node?.value === SEEDANCE, `${back.how}; it shows ${back.node?.value}`);
  await closeNodes(page);

  /* ---------- 9. a restart ---------- */
  await quit(run);
  run = await launch();
  page = run.page;
  await openDefaults(page, "higgsfield-cli");
  shown = await defaultsShown(page);
  const afterRestart = await view(page);
  check(
    "9",
    "after a restart the defaults are as they were left",
    same(savedDefaults(), wantSaved) && shown.rows["higgsfield-cli:video"]?.value === SEEDANCE && same(afterRestart.effective, { video: SEEDANCE }) && same(afterRestart.team, {}),
    `Settings shows ${shown.rows["higgsfield-cli:video"]?.value}; in force ${JSON.stringify(afterRestart.effective)}`
  );
  await openStoryboard(page);
  await openNodes(page, 1);
  const again = await addVideoNode(page);
  check("9", "and a new Video node follows them", again.node?.value === SEEDANCE, `${again.how}; it shows ${again.node?.value}`);
  await closeNodes(page);

  /* ---------- 10. the team's defaults ---------- */
  await quit(run);
  storage.text = teamFile(V1, { "higgsfield-cli": { video: FAKE_VIDEO, tween: FAKE_TWEEN } });
  run = await launch();
  page = run.page;
  await within(async () => (await page.evaluate(() => window.cascade.getTeam()))?.published === V1, 20_000);
  await openDefaults(page, "higgsfield-cli");
  shown = await defaultsShown(page);
  let teamNow = await view(page);
  check(
    "10",
    'the team\'s defaults are taken at the next start and marked "team"; another provider\'s own default is left alone',
    shown.rows["higgsfield-cli:video"]?.value === FAKE_VIDEO && shown.rows["higgsfield-cli:video"].team && shown.rows["higgsfield-cli:tween"]?.value === FAKE_TWEEN && shown.rows["higgsfield-cli:tween"].team &&
      !shown.rows["higgsfield-cli:image"].team && same(sorted(teamNow.team["higgsfield-cli"] ?? []), ["tween", "video"]) && same(savedDefaults()["openart-cli"], { video: OA_TWO }) &&
      shown.teamHint.some((t) => /your team's default\. You can choose another/.test(t)),
    `video ${shown.rows["higgsfield-cli:video"]?.value}, in-betweener ${shown.rows["higgsfield-cli:tween"]?.value}; marked: ${JSON.stringify(teamNow.team)}`
  );
  await page.locator('select[data-default-model="higgsfield-cli:tween"]').scrollIntoViewIfNeeded();
  await shot(page, "06-the-teams-defaults");
  // The user chooses another: it is theirs to choose, and it stays.
  await choose(page, "higgsfield-cli", "video", SEEDANCE);
  await within(() => savedDefaults()["higgsfield-cli"]?.video === SEEDANCE, 8000);
  await closeSettings(page);
  await quit(run);
  run = await launch();
  page = run.page;
  await within(async () => (await page.evaluate(() => window.cascade.getTeam()))?.published === V1, 20_000);
  await openDefaults(page, "higgsfield-cli");
  shown = await defaultsShown(page);
  teamNow = await view(page);
  check(
    "10",
    "the user's later choice stays through a restart (the team's default is written once), and is no longer marked",
    shown.rows["higgsfield-cli:video"]?.value === SEEDANCE && !shown.rows["higgsfield-cli:video"].team && shown.rows["higgsfield-cli:tween"]?.team && same(teamNow.team["higgsfield-cli"], ["tween"]),
    `video ${shown.rows["higgsfield-cli:video"]?.value}; marked: ${JSON.stringify(teamNow.team)}`
  );
  await closeSettings(page);
  // The team changes Video and takes the In-betweener's default away.
  await quit(run);
  storage.text = teamFile(V2, { "higgsfield-cli": { video: FAKE_TWEEN } });
  run = await launch();
  page = run.page;
  await within(async () => (await page.evaluate(() => window.cascade.getTeam()))?.published === V2, 20_000);
  await openDefaults(page, "higgsfield-cli");
  shown = await defaultsShown(page);
  teamNow = await view(page);
  check(
    "10",
    "a default the team changes is taken; one the team takes away is cleared while it is still the team's",
    shown.rows["higgsfield-cli:video"]?.value === FAKE_TWEEN && shown.rows["higgsfield-cli:video"].team && shown.rows["higgsfield-cli:tween"]?.value === "" && !shown.rows["higgsfield-cli:tween"].team &&
      same(savedDefaults(), { "higgsfield-cli": { video: FAKE_TWEEN }, "openart-cli": { video: OA_TWO } }),
    `video ${shown.rows["higgsfield-cli:video"]?.value}, in-betweener "${shown.rows["higgsfield-cli:tween"]?.value}"; settings.json: ${JSON.stringify(savedDefaults())}`
  );
  await page.locator('select[data-default-model="higgsfield-cli:tween"]').scrollIntoViewIfNeeded();
  await shot(page, "07-the-team-changed-them");
  await openStoryboard(page);
  await openNodes(page, 1);
  const teams = await addVideoNode(page);
  check("10", "and a new Video node starts on the team's default", teams.node?.value === FAKE_TWEEN, `${teams.how}; it shows ${teams.node?.value}`);
  await closeNodes(page);

  /* ---------- 11. nothing went wrong along the way ---------- */
  const bad = mainLog().split(/\r?\n/).filter((l) => /uncaught|unhandled|TypeError|ReferenceError/i.test(l));
  check("11", "no renderer or main errors", problems.length === 0 && bad.length === 0, [...problems, ...bad].slice(0, 4).join(" | "));
  check("11", "the made-up key is in no log and in no settings file in a readable form", !mainLog().includes(KEY) && !fs.readFileSync(path.join(userData, "settings.json"), "utf8").includes(KEY));
} catch (e) {
  check("x", "the run finished", false, e instanceof Error ? e.stack ?? e.message : String(e));
  try {
    if (run) await shot(run.page, "99-where-it-stopped");
  } catch {
    /* no page */
  }
} finally {
  try {
    if (run) await quit(run);
  } catch {
    /* gone */
  }
  web.close();
  storageServer.close();
  await stub.close?.();
  try {
    fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log"));
  } catch {
    /* no log */
  }
  try {
    fs.copyFileSync(path.join(cliDir, "calls.log"), path.join(outDir, "vendor-calls.log"));
  } catch {
    /* nothing was asked */
  }
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale: scale ?? "own", results, problems, shots: shots.map((s) => path.basename(s)) }, null, 2));
  for (const dir of [userData, folder, cliDir]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${outDir}`);
process.exit(failed.length ? 1 : 0);

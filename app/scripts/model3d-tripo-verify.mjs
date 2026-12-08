/**
 * 3D Suite's Forma/Tripo toggle and Tripo Studio in the BUILT app (2026-12-06): an isolated profile, a local
 * stand-in for the model API, the REAL Forma MCP server (as model3d-verify.mjs installs it), and a local stand-in of
 * Tripo Studio's hosted MCP and OAuth servers (test/fixtures/tripo-standin.mjs with tripo-studio-standin.mjs; the app
 * is pointed at it with CASCADE_TRIPO_MCP_URL, which main takes only for a 127.0.0.1 address). Drives the real UI with
 * Playwright over CDP. 3D Suite and Mograph Suite are tools of a production (the Production Assistant's nav); the
 * script makes one before the Production Assistant first opens:
 *
 *   1. the Forma/Tripo toggle sits in 3D Suite's setup strip and looks like the top bar's media toggle (the same pill
 *      and halves, computed style by computed style)
 *   2. Tripo mode while signed out: the strip says so and the empty chat asks for the sign-in; the strip's "Sign in"
 *      signs in (OAuth with PKCE and a state), no local install anywhere
 *   3. Tripo mode: "make a treasure chest" -> one approval naming the credits -> Tripo makes it -> an ordinary .glb
 *      and the .webp preview in the gallery, the preview shown; the cost line counts the Tripo job
 *   4. Forma mode: the real Forma models a crate, then Tripo textures it (upload, import, texture): crate-textured.glb
 *      at the crate's own size
 *   5. "Add to Mograph video…" for both models; in Mograph Suite both are assets with a three.js picture, and
 *      placed in the video both draw in the preview and in a recorded frame (the textured checker's colours)
 *   6. Mograph Suite asks 3D Suite (model3d_make): the same Tripo approval, the Mograph status row and 3D Suite's
 *      bar say what it does, the .glb lands in the video's assets and in the 3D gallery with the chips "Tripo" and
 *      "Mograph Suite · <video>", the 3D chat does not show it, and Mograph's cost line counts the Tripo job
 *   7. two approval cards at once wait in turn; each Stop takes its own
 *   8. no console errors
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/model3d-tripo-verify.mjs [--app <dir>] [--out ../tasks/screenshots] [--port 9346] [--forma <forma-mcp.mjs>]
 *
 * Output: <out>/<timestamp>-model3d-tripo/*.png and report.json. Exit 1 if a check fails or an error was logged; exit 2
 * when there is no build or no Forma.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { typeIn, waitTitle } from "./mograph-verify-objects.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = (name) => pathToFileURL(path.join(appDir, "test", "fixtures", name)).href;
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);
const { startTripoStandin } = await import(fixture("tripo-standin.mjs"));
const { tripoStudio } = await import(fixture("tripo-studio-standin.mjs"));

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9346"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const formaMcp = path.resolve(arg("--forma", path.join(process.env.LOCALAPPDATA ?? os.homedir(), "forma-3d", "node_modules", "forma-3d", "bin", "forma-mcp.mjs")));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-model3d-tripo`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}
if (!fs.existsSync(formaMcp)) {
  console.error(`Forma's MCP server is not at ${formaMcp}: install forma-3d (see docs/forma-evaluation.md) or pass --forma.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-tripo-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-tripo-scratch-"));
fs.mkdirSync(outDir, { recursive: true });

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const checks = [];
const problems = [];
const shots = [];
const processOutput = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- a .glb read the way the tests read it ---------- */
function glbJson(file) {
  const b = fs.readFileSync(file);
  return b.toString("latin1", 0, 4) === "glTF" ? JSON.parse(b.toString("utf8", 20, 20 + b.readUInt32LE(12))) : null;
}
/** The model's box in its world: POSITION bounds through the node transforms. */
function bounds(json) {
  const mul = (a, b) => {
    const r = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let w = 0; w < 4; w++) for (let k = 0; k < 4; k++) r[c * 4 + w] += a[k * 4 + w] * b[c * 4 + k];
    return r;
  };
  const local = (n) => {
    if (n.matrix) return n.matrix;
    const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
    const [sx, sy, sz] = n.scale ?? [1, 1, 1];
    const [tx, ty, tz] = n.translation ?? [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0, 2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0, 2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
  };
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const walk = (i, parent) => {
    const n = json.nodes[i];
    const m = mul(parent, local(n));
    for (const p of n.mesh !== undefined ? json.meshes[n.mesh].primitives : []) {
      const a = json.accessors[p.attributes.POSITION];
      for (const x of [a.min[0], a.max[0]]) for (const y of [a.min[1], a.max[1]]) for (const z of [a.min[2], a.max[2]]) for (let k = 0; k < 3; k++) {
        const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
        lo[k] = Math.min(lo[k], v);
        hi[k] = Math.max(hi[k], v);
      }
    }
    for (const c of n.children ?? []) walk(c, m);
  };
  for (const r of json.scenes[json.scene ?? 0].nodes) walk(r, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return { min: lo, max: hi };
}
const fmt = (b) => `${b.min.map((v) => v.toFixed(3)).join(",")} .. ${b.max.map((v) => v.toFixed(3)).join(",")}`;

/* ---------- the stand-in model: what an agent does in each mode ---------- */
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
function turnOf(body) {
  const messages = body?.messages ?? [];
  let start = -1;
  messages.forEach((m, i) => {
    if (m.role === "user" && !blocksOf(m).some((b) => b.type === "tool_result")) start = i;
  });
  const after = messages.slice(start + 1).filter((m) => m.role === "user").flatMap(blocksOf);
  const results = after.filter((b) => b.type === "tool_result");
  return {
    text: start >= 0 ? blocksOf(messages[start]).filter((b) => b.type === "text").map((b) => b.text).join("\n") : "",
    results: results.map(resultText),
    images: after.filter((b) => b.type === "image").length + results.reduce((n, b) => n + (Array.isArray(b.content) ? b.content.filter((c) => c.type === "image").length : 0), 0),
  };
}
const use = (name, input) => ({ type: "tool_use", id: `toolu_${rand(6)}`, name, input });
const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
const ASK_TRIPO = "Make a treasure chest for the cave scene.";
const PROMPT = "A weathered wooden treasure chest with black iron bands and a brass lock.";
const ASK_FORMA = "Model a wooden crate, 40 cm on each side, and texture it.";
const CRATE = ['units("mm")', 'crate = box(400, 400, 400) | mat("wood", color=(0.55, 0.38, 0.2), roughness=0.8)'].join("\n");
const ASK_MOGRAPH = "Put a brass desk lamp in the scene.";
const LAMP = "A vintage brass desk lamp with a green glass shade.";
/** 3D Suite's message for a request of Mograph Suite (model3d/session.ts runMessage). */
const FROM_MOGRAPH = "This request comes from Mograph Suite";
/** Two requests that each wait on an approval card (check 7): 3D Suite's Tripo job, Mograph's page capture. */
const HOLD_3D = "Make a paper lantern.";
const HOLD_MOGRAPH = "Capture the pricing page.";
const seen = { tripo: [], forma: [], mograph: [], run: [], hold: [] };
function respond(body) {
  const turn = turnOf(body);
  const n = turn.results.length;
  const tools = (body.tools ?? []).map((t) => t.name);
  // First: 3D Suite working for Mograph Suite (its message quotes the brief, not the user's words).
  if (turn.text.includes(FROM_MOGRAPH)) {
    seen.run.push({ tools, system: systemOf(body), turn });
    if (n === 0) return { blocks: [use("tripo_text_to_model", { name: "brass-lamp", prompt_text: LAMP })], usage: usage(3000, 60) };
    return { blocks: [{ type: "text", text: "brass-lamp.glb is in the gallery, made by Tripo." }], usage: usage(3200, 20) };
  }
  if (turn.text.includes(ASK_MOGRAPH)) {
    seen.mograph.push({ tools, system: systemOf(body), turn });
    if (n === 0) return { blocks: [use("model3d_make", { brief: "A vintage brass desk lamp with a green glass shade, about 45 cm tall, seen at a three-quarter angle on a desk.", name: "brass-lamp", engine: "tripo" })], usage: usage(5000, 80) };
    return { blocks: [{ type: "text", text: "The lamp is in the project's assets." }], usage: usage(5200, 20) };
  }
  if (turn.text.includes(HOLD_3D) || turn.text.includes(HOLD_MOGRAPH)) {
    seen.hold.push({ tools, turn });
    if (n === 0 && turn.text.includes(HOLD_3D)) return { blocks: [use("tripo_text_to_model", { name: "paper-lantern", prompt_text: "A red paper lantern." })], usage: usage(3000, 60) };
    if (n === 0) return { blocks: [use("mograph_capture_url", { url: "https://example.com/pricing" })], usage: usage(3000, 60) };
    return { blocks: [{ type: "text", text: "Stopped before it ran." }], usage: usage(3100, 10) };
  }
  if (turn.text.includes(ASK_TRIPO)) {
    seen.tripo.push({ tools, system: systemOf(body), turn });
    if (n === 0) return { blocks: [use("tripo_text_to_model", { name: "treasure-chest", prompt_text: PROMPT })], usage: usage(3000, 60) };
    return { blocks: [{ type: "text", text: "treasure-chest.glb is in the gallery with its preview." }], usage: usage(3500, 30) };
  }
  if (turn.text.includes(ASK_FORMA)) {
    seen.forma.push({ tools, system: systemOf(body), turn });
    if (n === 0) return { blocks: [use("forma__eval", { code: CRATE, out: ["crate.glb", "crate.png"], scene: true, view: "iso", size: 512 })], usage: usage(4000, 120) };
    if (n === 1) return { blocks: [use("tripo_texture_model", { model: "crate", prompt_text: "Old painted planks, chipped green paint, rusty nails." })], usage: usage(4500, 60) };
    return { blocks: [{ type: "text", text: "crate.glb from Forma, textured by Tripo as crate-textured.glb." }], usage: usage(5000, 30) };
  }
  return { blocks: [{ type: "text", text: "(stand-in: no script for this request)" }], usage: usage(10, 5) };
}
/** Tripo's jobs the agent is offered in both modes (a sample of every kind), and the app's plumbing it never sees. */
const TRIPO_JOBS = ["tripo_text_to_model", "tripo_image_to_model", "tripo_texture_model", "tripo_rig_model", "tripo_retarget_model", "tripo_export_model", "tripo_list_model_assets"];
const PLUMBING = /upload_grant|get_model_task|get_image_task|import_model|cancel_model_task|by_idempotency_key/;
const allTripo = (tools) => !!tools && TRIPO_JOBS.every((t) => tools.includes(t)) && !tools.some((t) => PLUMBING.test(t));
const onlyTripo = (tools) => allTripo(tools) && tools.every((t) => t.startsWith("tripo_"));
const stub = await startAnthropicStub({ validKey: KEY, respond });
const { studio, tools, extra } = await tripoStudio();
const tripo = await startTripoStandin({ tools, extra });

/* ---------- the profile: Forma ticked "3D", nothing of Tripo ---------- */
fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [formaMcp] } } }, null, 2));
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ mcpModel3d: ["forma"] }));
/** The production (made in the run) and its 3D gallery's folder. */
let production = null;
let work = "";

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url, CASCADE_TRIPO_MCP_URL: tripo.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawn(electronPath, [offline, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(d));
  child.stderr.on("data", (d) => processOutput.push(d));
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);
  return { child, browser, page };
}
async function quit({ child, browser, page }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  try {
    await page.evaluate(() => window.close());
  } catch {
    /* already gone */
  }
  const how = await Promise.race([exited, sleep(10_000).then(() => "timeout")]);
  try {
    await browser.close();
  } catch {
    /* ignore */
  }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
}
async function shot(page, name, locator) {
  const file = path.join(outDir, `${name}.png`);
  await (locator ?? page).screenshot({ path: file });
  shots.push(file);
}
const pictureSize = (loc) => loc.evaluate((i) => (i.complete && i.naturalWidth > 0 ? `${i.naturalWidth}x${i.naturalHeight}` : null)).catch(() => null);
/** Pixels of the checker's two colours in a PNG, as lit in a 3D view: orange-ish and blue-ish, counted in the page. */
const checkerPixels = (page, png) =>
  page.evaluate(async (b64) => {
    // From the bytes, not a fetch of a data: URL (the app's CSP refuses that connection).
    const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    let orange = 0;
    let blue = 0;
    for (let i = 0; i < d.length; i += 4) {
      const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
      if (r > 110 && r > gr * 1.4 && gr > b) orange++;
      if (b > 45 && b > r * 1.6 && b > gr * 1.2) blue++;
    }
    return { orange, blue, size: `${img.width}x${img.height}` };
  }, png.toString("base64"));
/** Answer every approval as it comes (`how(h3)`: the button to press) until `done()`. */
async function approveUntil(page, done, how, ms = 180_000) {
  const asked = [];
  const until = Date.now() + ms;
  while (Date.now() < until && !(await done())) {
    const modal = page.locator(".modal", { has: page.locator(".approval-detail") });
    if (await modal.count()) {
      const h3 = ((await modal.locator("h3").textContent()) ?? "").trim();
      const detail = (await modal.locator(".approval-detail").textContent()) ?? "";
      asked.push({ h3, detail });
      if (asked.length === 1 || !asked.slice(0, -1).some((a) => a.h3 === h3)) await shot(page, `approval-${asked.length}`);
      await modal.getByRole("button", { name: how(h3) }).click().catch(() => {});
    }
    await sleep(250);
  }
  return asked;
}

let run;
try {
  run = await launch();
  const { page } = run;

  /* ---------- the key, as a user adds it ---------- */
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const railButton = (label) => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
  const openSection = async (label) => {
    if (!(await railButton(label).count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
    await railButton(label).first().click({ timeout: 5000 });
  };
  await openSection("Providers");
  const providers = page.locator("#settings-panel-providers");
  await providers.locator("select").first().selectOption("anthropic");
  await providers.locator('input[type="password"]').fill(KEY);
  await providers.getByRole("button", { name: "Save", exact: true }).click();
  await providers.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  /* ---------- 1. the toggle, beside the top bar's ---------- */
  // 3D Suite is a tool of a production: one made before the Production Assistant first opens (its picker reads the
  // list then), opened, and 3D Suite chosen in its nav.
  production = await page.evaluate(async (f) => (await window.cascade.createProduction("Cave scene", f)).meta, path.join(scratch, "productions", "Cave scene"));
  work = path.join(production.folder, "3d");
  await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
  await page.locator(".prod-card-open", { hasText: "Cave scene" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await page.locator('nav.prod-steps button[data-panel="model3d"]').click();
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
  const toggle = page.locator('[data-testid="model3d-mode"]');
  await toggle.waitFor({ timeout: 10_000 });
  const looks = await page.evaluate(() => {
    const pill = (el) => {
      const s = getComputedStyle(el);
      return { display: s.display, radius: s.borderTopLeftRadius, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, background: s.backgroundColor, padding: s.paddingTop, gap: s.columnGap };
    };
    const half = (el) => {
      const s = getComputedStyle(el);
      return { font: `${s.fontSize} ${s.fontWeight} ${s.fontFamily}`, radius: s.borderTopLeftRadius, padding: `${s.paddingTop} ${s.paddingLeft}`, color: s.color, background: s.backgroundColor, border: s.borderTopColor, shadow: s.boxShadow, height: Math.round(el.getBoundingClientRect().height) };
    };
    const mine = document.querySelector('[data-testid="model3d-mode"]');
    // The top bar's OpenArt/Higgsfield toggle; with one provider it has no unchosen half, so that one comes from the
    // top bar's MCP/CLI toggle (the same .media-toggle styles).
    const top = document.querySelector('.media-toggle[aria-label="Media generation provider"]');
    const transport = document.querySelector('.media-toggle[aria-label="Media transport"]');
    const halves = (root) => [...root.querySelectorAll(".media-half")];
    const find = (root, active) => halves(root).find((h) => h.classList.contains("active") === active);
    return {
      mine: { pill: pill(mine), active: half(find(mine, true)), idle: half(find(mine, false)), labels: halves(mine).map((h) => h.textContent.trim()), role: mine.getAttribute("role") },
      top: { pill: pill(top), active: half(find(top, true)), idle: half(find(top, false) ?? find(transport, false)), role: top.getAttribute("role"), halves: halves(top).length },
    };
  });
  await shot(page, "01-toggle-in-strip", page.locator('[data-testid="model3d-setup"]'));
  await shot(page, "01b-top-bar-toggle", page.locator('.media-toggle[aria-label="Media generation provider"]'));
  await shot(page, "01c-tab-forma");
  const same = (a, b, keys) => keys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
  const pillSame = same(looks.mine.pill, looks.top.pill, ["display", "radius", "border", "background", "padding", "gap"]);
  const activeSame = same(looks.mine.active, looks.top.active, ["font", "radius", "padding", "color", "background", "border", "shadow"]);
  const idleSame = same(looks.mine.idle, looks.top.idle, ["font", "radius", "padding", "color", "background", "border", "shadow"]);
  check("1", "the Forma/Tripo toggle in 3D Suite's setup strip looks like the top bar's media toggle: same pill, same chosen half, same other half (computed styles)", pillSame && activeSame && idleSame && looks.mine.role === "radiogroup" && JSON.stringify(looks.mine.labels) === '["Forma","Tripo"]', `pill ${pillSame}, chosen half ${activeSame}, other half ${idleSame}; ${JSON.stringify(looks.mine.active)} vs ${JSON.stringify(looks.top.active)}`);

  /* ---------- 2. Tripo mode, signed out; the sign-in ---------- */
  await toggle.getByRole("radio", { name: /Tripo/ }).click();
  // Signed out, the strip says so (its Sign in button and tooltip say how) and the empty chat asks for the sign-in.
  const missing = page.locator('[data-testid="model3d-missing"]', { hasText: "Sign in to Tripo" });
  await missing.waitFor({ timeout: 10_000 });
  const mode = (await page.evaluate((id) => window.cascade.openModel3d(id), production.id)).mode;
  const strip = page.locator('[data-testid="model3d-tripo"]');
  const stripText = `${((await strip.textContent()) ?? "").trim()} (${await strip.getAttribute("title")})`;
  const panel = `${stripText} | ${((await missing.textContent()) ?? "").replace(/\s+/g, " ").trim()}`;
  const before = { regs: tripo.state.registrations.length, calls: tripo.state.calls.length };
  await shot(page, "02-tripo-signed-out");
  await page.locator('[data-testid="model3d-tripo-signin"]').click();
  await page.locator('[data-testid="model3d-tripo"]', { hasText: "Tripo: signed in" }).waitFor({ timeout: 30_000 });
  await page.locator('[data-testid="model3d-missing"]').waitFor({ state: "detached", timeout: 10_000 });
  const auth = tripo.state.authorizations.at(-1) ?? {};
  await shot(page, "03-tripo-signed-in");
  check(
    "2",
    "Tripo mode while signed out: the setup strip says so and the chat asks for the sign-in (nothing to install, no request to Tripo before it); the strip's Sign in signs in with OAuth: one client registration, PKCE S256, a random state, offline_access",
    mode === "tripo" && /^Tripo: signed outSign in/.test(stripText) && /Sign in to Tripo/.test(panel) && /nothing to install/.test(panel) && before.regs === 0 && before.calls === 0 && tripo.state.registrations.length === 1 && auth.code_challenge_method === "S256" && (auth.state ?? "").length >= 32 && /offline_access/.test(auth.scope ?? ""),
    `mode ${mode}; strip and chat: "${panel.slice(0, 260)}"; registrations ${tripo.state.registrations.length}; challenge ${auth.code_challenge_method}; state ${(auth.state ?? "").length} chars; scope ${auth.scope}`
  );

  /* ---------- 3. Tripo makes a textured model from words ---------- */
  // Tripo's preview is a .webp: draw one in the page (the checker), as the stand-in's render.
  const webp = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const g = c.getContext("2d");
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      g.fillStyle = (x + y) % 2 ? "#eb781e" : "#14285a";
      g.fillRect(x * 32, y * 32, 32, 32);
    }
    return c.toDataURL("image/webp").split(",")[1];
  });
  studio.preview = Buffer.from(webp, "base64");
  await typeIn(page, page.locator('.m3-composer [role="textbox"]'), ASK_TRIPO);
  await page.locator(".m3-composer .send").click();
  const askedTripo = await approveUntil(page, async () => (await page.locator('[data-testid="model3d-cost"]').count()) > 0 && seen.tripo.length >= 2, () => "Allow once");
  await page.locator(".m3-composer .send").waitFor({ timeout: 30_000 });
  await sleep(800);
  const chestCard = page.locator('.m3-card[data-stem="treasure-chest"]');
  await chestCard.waitFor({ timeout: 15_000 });
  const chestPicture = await pictureSize(chestCard.locator("img"));
  const chest = glbJson(path.join(work, "treasure-chest.glb"));
  // The status line says the last request's cost; its tooltip has the whole line.
  const costLine = async (id) => {
    const el = page.locator(`[data-testid="${id}"]`);
    return `${((await el.textContent()) ?? "").trim()} | ${(await el.getAttribute("title")) ?? ""}`;
  };
  const costTripo = await costLine("model3d-cost");
  const firstTripo = seen.tripo[0];
  const resultTripo = seen.tripo[1]?.turn.results[0] ?? "";
  await shot(page, "04-tripo-chest");
  check(
    "3",
    "Tripo mode: one approval naming the credits; Tripo's model lands as an ordinary .glb (no Meshopt, textured) with its .webp preview, shown in the gallery and seen by the model; the agent had all of Tripo's tools and no other (no plumbing); the cost line counts the job",
    askedTripo.length === 1 &&
      /Tripo Studio: make treasure-chest\.glb from words \(spends your Tripo Studio credits\)/.test(askedTripo[0].h3) &&
      !!chest &&
      !(chest.extensionsUsed ?? []).includes("EXT_meshopt_compression") &&
      chest.images?.length === 1 &&
      fs.existsSync(path.join(work, "treasure-chest.webp")) &&
      chestPicture === "256x256" &&
      (seen.tripo[1]?.turn.images ?? 0) >= 1 &&
      onlyTripo(firstTripo?.tools) &&
      firstTripo.system.includes("# Tripo Studio") &&
      /1 Tripo job \(Tripo Studio credits\)/.test(costTripo) &&
      !/sig=|X-Amz|https?:/.test(resultTripo),
    `asked: ${askedTripo.map((a) => a.h3).join(" | ")}; extensions ${JSON.stringify(chest?.extensionsUsed ?? [])}; picture ${chestPicture}; pictures to the model ${seen.tripo[1]?.turn.images}; tools ${firstTripo?.tools.join(",")}; ${costTripo}; result: ${resultTripo.slice(0, 140)}`
  );

  /* ---------- 4. Forma models a crate, Tripo textures it ---------- */
  await toggle.getByRole("radio", { name: /Forma/ }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="model3d-mode"] .media-half.active')?.textContent?.includes("Forma"), null, { timeout: 5000 });
  const tripoCalls = tripo.state.calls.length;
  await typeIn(page, page.locator('.m3-composer [role="textbox"]'), ASK_FORMA);
  await page.locator(".m3-composer .send").click();
  const askedForma = await approveUntil(page, async () => seen.forma.length >= 3 && !(await page.locator(".m3-composer .stop").count()), (h3) => (/forma:/.test(h3) ? "Allow all forma tools this session" : "Allow once"), 300_000);
  await page.locator(".m3-composer .send").waitFor({ timeout: 60_000 });
  await sleep(1000);
  const crate = glbJson(path.join(work, "crate.glb"));
  const textured = fs.existsSync(path.join(work, "crate-textured.glb")) ? glbJson(path.join(work, "crate-textured.glb")) : null;
  const [b0, b1] = [crate ? bounds(crate) : null, textured ? bounds(textured) : null];
  const fits = !!b0 && !!b1 && [0, 1, 2].every((k) => Math.abs(b0.min[k] - b1.min[k]) < 1e-4 && Math.abs(b0.max[k] - b1.max[k]) < 1e-4);
  const formaNames = tripo.state.calls.slice(tripoCalls).map((c) => c.name);
  const costForma = await costLine("model3d-cost");
  const crateCard = page.locator('.m3-card[data-stem="crate-textured"]');
  await crateCard.waitFor({ timeout: 15_000 });
  await crateCard.click();
  await page.locator('[data-testid="model3d-detail"] img').waitFor({ timeout: 10_000 });
  await shot(page, "05-forma-crate-textured");
  const formaFirst = seen.forma[0];
  check(
    "4",
    "Forma mode: the agent has Forma and all of Tripo's tools; the real Forma models the crate, then Tripo textures its .glb through the MCP (upload grant, signed PUT, import, texture); crate-textured.glb is an ordinary textured .glb at the crate's own size and place",
    !!crate &&
      crate.asset?.generator?.startsWith("forma") &&
      allTripo(formaFirst?.tools) &&
      formaFirst.tools.includes("forma__eval") &&
      JSON.stringify(formaNames) === JSON.stringify(["tripo_create_model_upload_grant", "tripo_import_model", "tripo_get_model_task", "tripo_texture_model", "tripo_get_model_task", "tripo_get_model_asset"]) &&
      !!textured &&
      !(textured.extensionsUsed ?? []).includes("EXT_meshopt_compression") &&
      textured.images?.length === 1 &&
      fits &&
      askedForma.some((a) => /Tripo Studio: texture crate\.glb as crate-textured\.glb/.test(a.h3)) &&
      /2 Tripo jobs \(Tripo Studio credits\)/.test(costForma),
    `crate by ${crate?.asset?.generator}: ${b0 ? fmt(b0) : "none"}; textured: ${b1 ? fmt(b1) : "none"}; Tripo calls: ${formaNames.join(", ")}; asked: ${askedForma.map((a) => a.h3).join(" | ")}; ${costForma}`
  );

  /* ---------- 5. Add to Mograph video, and the three.js path ---------- */
  const project = await page.evaluate((id) => window.cascade.createMograph(id, "Tripo check"), production.id);
  const pid = project.id;
  const added = [];
  for (const stem of ["crate-textured", "treasure-chest"]) {
    // Open the model afresh, then "Use in… ▾" → "Add to Mograph video…": the picker lists the production's videos.
    const card = page.locator(`.m3-card[data-stem="${stem}"]`);
    if (await card.evaluate((c) => c.classList.contains("selected"))) await card.click();
    await card.click();
    const detail = page.locator('[data-testid="model3d-detail"]');
    await detail.locator('[data-testid="result-use"]').click();
    await detail.locator('[data-testid="model3d-to-mograph"]').click();
    const picker = page.locator('[data-testid="mograph-video-picker"]');
    await picker.locator(`button[data-video="${pid}"]`).click();
    // The picker closes when the model is in; an error stays in it.
    await Promise.race([picker.waitFor({ state: "detached", timeout: 60_000 }), picker.locator('[role="alert"]').waitFor({ timeout: 60_000 })]).catch(() => {});
    if (await picker.count()) {
      added.push(`error: ${((await picker.textContent()) ?? "").replace(/\s+/g, " ").trim()}`);
      await picker.getByRole("button", { name: "Cancel" }).click();
    } else added.push(((await detail.locator('[data-testid="model3d-note"]').textContent()) ?? "").replace(/\s+/g, " ").trim());
    await shot(page, `06-added-${stem}`);
  }
  const assets = (await page.evaluate((id) => window.cascade.openMograph(id), pid)).assets.filter((a) => a.kind === "model");
  // Mograph Suite, in the production's nav: the video (its only one, so it opens), its Assets, both placed in it.
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await waitTitle(page, "Tripo check", 15_000);
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  const thumbs = await page
    .waitForFunction(
      () => {
        const imgs = [...document.querySelectorAll(".mg-assets .mg-asset img")];
        return imgs.length >= 2 && imgs.every((i) => i.complete && i.naturalWidth > 0) && imgs.map((i) => `${i.naturalWidth}x${i.naturalHeight}`);
      },
      null,
      { timeout: 30_000 }
    )
    .then((h) => h.jsonValue())
    .catch(() => null);
  await shot(page, "07-mograph-assets");
  const thumbColours = [];
  for (const img of await page.locator(".mg-assets .mg-asset img").all()) {
    const src = await img.evaluate((i) => {
      const c = document.createElement("canvas");
      c.width = i.naturalWidth;
      c.height = i.naturalHeight;
      c.getContext("2d").drawImage(i, 0, 0);
      return c.toDataURL("image/png").split(",")[1];
    });
    thumbColours.push(await checkerPixels(page, Buffer.from(src, "base64")));
  }
  const stage = page.locator('[data-testid="mograph-stage"]');
  const placed = [];
  for (const name of ["crate-textured.glb", "treasure-chest.glb"]) {
    await page.locator(".mg-asset", { hasText: name }).getByRole("button", { name: "Add to video" }).click();
    await sleep(2500);
    const onScreen = await checkerPixels(page, await stage.screenshot());
    placed.push({ name, onScreen });
    await shot(page, `08-mograph-placed-${name.replace(".glb", "")}`, stage);
  }
  const spec = (await page.evaluate((id) => window.cascade.openMograph(id), pid)).spec;
  const frame = await page.evaluate(({ id }) => window.cascade.exportMographFrame(id, 0), { id: pid });
  const recordedFile = path.join(production.folder, "out", "mograph", frame.file);
  const recorded = fs.existsSync(recordedFile) ? await checkerPixels(page, fs.readFileSync(recordedFile)) : null;
  if (recorded) {
    fs.copyFileSync(recordedFile, path.join(outDir, "09-mograph-recorded-frame.png"));
    shots.push(path.join(outDir, "09-mograph-recorded-frame.png"));
  }
  const drawn = (p) => p && p.orange > 200 && p.blue > 200;
  check(
    "5",
    "both models go into a Mograph video from 3D Suite; Mograph lists them with a three.js picture, and placed in the video they draw with their texture in the preview and in a recorded frame",
    added.length === 2 &&
      added.every((t) => /^(crate-textured|treasure-chest) is in the assets of the Mograph video “Tripo check” now, ready to place\.$/.test(t)) &&
      JSON.stringify(assets.map((a) => a.rel).sort()) === JSON.stringify(["assets/crate-textured.glb", "assets/treasure-chest.glb"]) &&
      Array.isArray(thumbs) &&
      thumbColours.length === 2 &&
      thumbColours.every(drawn) &&
      spec.elements.filter((e) => e.type === "model").length === 2 &&
      placed.every((p) => drawn(p.onScreen)) &&
      drawn(recorded),
    `added: ${added.join(" | ")}; assets ${assets.map((a) => a.rel).join(", ")}; thumbnails ${JSON.stringify(thumbs)} ${JSON.stringify(thumbColours)}; placed ${JSON.stringify(placed)}; recorded ${JSON.stringify(recorded)}`
  );

  /* ---------- 6. Mograph Suite asks 3D Suite ---------- */
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();
  await typeIn(page, page.locator('.mg-composer [role="textbox"]'), ASK_MOGRAPH);
  await page.locator(".mg-composer .send").click();
  const progress = new Set();
  let external = null;
  const askedMograph = await approveUntil(
    page,
    async () => {
      const line = await page.locator('[data-testid="mograph-progress"]').textContent({ timeout: 100 }).catch(() => null);
      if (line) progress.add(line.trim());
      external ??= (await page.evaluate((id) => window.cascade.openModel3d(id), production.id)).external;
      return seen.mograph.length >= 2 && !(await page.locator(".mg-composer .stop").count());
    },
    () => "Allow once"
  );
  await sleep(800);
  await shot(page, "10-mograph-after-model3d-make");
  const lampAssets = (await page.evaluate((id) => window.cascade.openMograph(id), pid)).assets.filter((a) => a.rel === "assets/brass-lamp.glb" && a.kind === "model");
  const costMograph = await costLine("mograph-cost");
  const mographFirst = seen.mograph[0];
  const runFirst = seen.run[0];
  const told = seen.mograph[1]?.turn.results[0] ?? "";
  // 3D Suite: the lamp with its chips; the chat does not show the request.
  await page.locator('nav.prod-steps button[data-panel="model3d"]').click();
  const lampCard = page.locator('.m3-card[data-stem="brass-lamp"]');
  await lampCard.waitFor({ timeout: 15_000 });
  const chips = await lampCard.locator(".m3-chip").allTextContents();
  const chat = (await page.locator(".m3-chat").textContent()) ?? "";
  await shot(page, "11-3d-gallery-chips", page.locator(".m3-gallery"));
  check(
    "6",
    "Mograph Suite asks 3D Suite (model3d_make): one Tripo approval in the same words; the Mograph status row and 3D Suite's bar say what it does; the .glb lands in the video's assets and in the 3D gallery as Tripo's for the video; the 3D chat does not show it; Mograph's cost line counts the Tripo job",
    !!mographFirst?.tools.includes("model3d_make") &&
      mographFirst.tools.includes("mograph_add_model") &&
      /3D Suite \(model3d_make\): 3D Suite's toggle is on Forma/.test(mographFirst.turn.text) &&
      /treasure-chest \(Tripo \(text to model\)\)/.test(mographFirst.turn.text) &&
      onlyTripo(runFirst?.tools) &&
      runFirst.turn.text.includes('for the motion-graphics video "Tripo check"') &&
      askedMograph.length === 1 &&
      /Tripo Studio: make brass-lamp\.glb from words \(spends your Tripo Studio credits\)/.test(askedMograph[0].h3) &&
      [...progress].some((l) => l.startsWith("3D Suite · ")) &&
      external?.from === "Mograph Suite · Tripo check" &&
      lampAssets.length === 1 &&
      /Added to the assets:\nassets\/brass-lamp\.glb/.test(told) &&
      JSON.stringify(chips) === JSON.stringify(["Tripo", "Mograph Suite · Tripo check"]) &&
      !chat.includes(FROM_MOGRAPH) &&
      !chat.includes("brass-lamp") &&
      /1 Tripo job \(Tripo Studio credits\)/.test(costMograph),
    `tools ${mographFirst?.tools.filter((t) => !t.startsWith("mograph_set") && !t.startsWith("mograph_patch")).slice(0, 12).join(",")}; run tools ${runFirst?.tools.length}; asked: ${askedMograph.map((a) => a.h3).join(" | ")}; progress ${JSON.stringify([...progress])}; bar ${JSON.stringify(external)}; lamp assets ${lampAssets.length}; told: ${told.slice(0, 160)}; chips ${JSON.stringify(chips)}; ${costMograph}`
  );

  /* ---------- 7. two approval cards at once: in turn, and a Stop takes its own card away, no other ---------- */
  const cards = page.locator(".modal", { has: page.locator(".approval-detail") });
  const cardText = async () => ((await cards.first().textContent({ timeout: 500 }).catch(() => null)) ?? "").trim();
  const within = async (cond, ms = 20_000) => {
    for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) if (await cond()) return true;
    return false;
  };
  await typeIn(page, page.locator('.m3-composer [role="textbox"]'), HOLD_3D);
  await page.locator(".m3-composer .send").click();
  const lanternUp = await within(async () => (await cardText()).includes("paper-lantern"));
  // With a card up, can 3D Suite's Stop be clicked? (Recorded: the card's backdrop covers the window.)
  const stopUnderCard = await page.evaluate(() => {
    const b = document.querySelector(".m3-composer .stop");
    if (!b) return "no Stop button";
    const r = b.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b ? "clickable" : "covered by the card";
  });
  // Mograph asks too, while 3D Suite's card is up (the IPC its Send button uses).
  const sentMograph = await page.evaluate(({ id, text }) => window.cascade.sendMograph(id, text), { id: pid, text: HOLD_MOGRAPH });
  const mographAsked = await within(async () => seen.hold.some((h) => h.turn.text.includes(HOLD_MOGRAPH)));
  await sleep(1500);
  const firstStays = (await cards.count()) === 1 && (await cardText()).includes("paper-lantern");
  await shot(page, "12-two-cards-first-shown");
  // 3D Suite's Stop (its button's IPC): its card leaves at once, and Mograph's comes up.
  await page.evaluate(() => window.cascade.stopModel3d());
  const captureUp = await within(async () => (await cards.count()) === 1 && (await cardText()).includes("example.com/pricing"), 5000);
  await shot(page, "13-mograph-card-after-3d-stop");
  const idle3d = await within(async () => !(await page.evaluate((id) => window.cascade.openModel3d(id), production.id)).busy);
  // Mograph's Stop: its card leaves, and none is left.
  await page.evaluate((id) => window.cascade.stopMograph(id), pid);
  const noCard = await within(async () => (await cards.count()) === 0, 5000);
  const idleMograph = await within(async () => !(await page.evaluate((id) => window.cascade.openMograph(id), pid)).busy);
  await shot(page, "14-no-card-after-both-stops");
  const lanternMade = fs.existsSync(path.join(work, "paper-lantern.glb"));
  check(
    "7",
    "two approval cards at once wait in turn (the second does not replace the first); 3D Suite's Stop takes its own card off the screen and Mograph's comes up; Mograph's Stop takes that one; nothing either asked for ran",
    lanternUp && sentMograph && mographAsked && firstStays && captureUp && idle3d && noCard && idleMograph && !lanternMade,
    `lantern card ${lanternUp}; Stop with a card up: ${stopUnderCard}; Mograph sent ${sentMograph}, asked ${mographAsked}; first card stays ${firstStays}; Mograph's card after the 3D Stop ${captureUp}; 3D idle ${idle3d}; no card after Mograph's Stop ${noCard}; Mograph idle ${idleMograph}; lantern made ${lanternMade}`
  );
} catch (e) {
  check("run", "the run finished", false, e instanceof Error ? (e.stack ?? e.message) : String(e));
} finally {
  if (run) await quit(run);
  await stub.close?.();
  await tripo.close();
}

check("8", "no console errors or page errors in the whole run", problems.length === 0, problems.slice(0, 5).join(" | "));
const mainLog = [userData, path.join(userData, "logs")].map((d) => path.join(d, "main.log")).find((f) => fs.existsSync(f));
const report = { at: new Date().toISOString(), app: launchDir, forma: formaMcp, checks, problems, shots, mainLog: mainLog ? fs.readFileSync(mainLog, "utf8").split("\n").filter((l) => /model3d|tripo|mcp|error/i.test(l)).slice(-80) : [] };
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
for (const p of problems) console.log(`PROBLEM  ${p}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed${problems.length ? `, ${problems.length} problems logged` : ""}. Report: ${path.join(outDir, "report.json")}`);
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true });
process.exit(failed || problems.length ? 1 : 0);

/**
 * Dragging a reference to a new place on the Design page, in the BUILT app, with the real mouse. Nothing is
 * stubbed and no event is sent to an element by name: every drag is pointer down on the tile, moves across the
 * page, pointer up (see "A drop sent to an element proves nothing about dropping on it" in tasks/lessons.md).
 * `app/test/reference-order.test.ts` covers the same handlers in jsdom, but a synthetic `drop` there passes
 * whether or not a person can start the drag: that is how this broke unseen (2026-12-17, the hover buttons had
 * grown over the picture and a press on one never became a drag).
 *
 * Seeded production: Uncategorized holds Alpha, Bravo, Charlie, Delta, Echo (pictures); Vehicles holds Hero car,
 * Car pass (a video), Engine hum (audio), No picture yet (an empty card); Sets holds Garage and Rooftop. Charlie
 * and Garage are used by shot 0100; Charlie also carries a purpose, a card and an alias.
 *
 * Checks
 *   - Middle of the grid to the front: it lands there, the rest shift, nothing is lost or doubled.
 *   - The insert marker shows on the half the pointer is over, and is gone after the drop.
 *   - A press ANYWHERE on a tile's picture picks it up: twenty points across it, at the default, a small and the
 *     smallest tile size, wherever the hover buttons and the in-use chip sit. A drag begun on a button moves the
 *     tile and does not press the button.
 *   - A plain click selects (no move, no save); a button still acts on a click; the magnifier still enlarges;
 *     Left/Right follow the new order.
 *   - The order is the saved order: on disk, after leaving the Design page and returning, after a restart.
 *   - Every reference keeps its own name, file, purpose, card, alias and shots after a move.
 *   - With a filter on (Images, Videos, Used, Unused) a drag still reorders, and the hidden ones keep their places.
 *   - A video tile, an audio tile and an empty card can be dragged; a drop on each is taken.
 *   - Largest tile size; a drop into another category; a group of selected tiles.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/ref-reorder-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9377]
 *
 * Output: <out>/<timestamp>-ref-reorder-<scale>/*.png and report.json. Exit 1 if a check fails.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const ffmpegBin = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9377"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-ref-reorder-${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-reforder-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-reforder-scratch-"));
const folder = path.join(scratch, "Ref order");
fs.mkdirSync(outDir, { recursive: true });

const checks = [];
const problems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${ok || !detail ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}
const until = async (fn, ms = 10_000) => {
  for (const t = Date.now(); Date.now() - t < ms; ) {
    try {
      if (await fn()) return true;
    } catch {
      /* not yet */
    }
    await sleep(120);
  }
  return false;
};

/* ---------- the project's files ---------- */
const ff = (args, out) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", ...args, out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${out}: ${r.stderr}`);
  return out;
};
const picture = (rel, color) => ff(["-f", "lavfi", "-i", `color=${color}:s=640x360`, "-frames:v", "1"], path.join(folder, rel));
const colors = { alpha: "0xcc2222", bravo: "0xcc8822", charlie: "0xcccc22", delta: "0x22cc44", echo: "0x2288cc", "hero-car": "0x8833aa", garage: "0x2244cc", rooftop: "0x33aa55" };
for (const [name, color] of Object.entries(colors)) picture(`references/${name}.png`, color);
ff(["-f", "lavfi", "-i", "testsrc=d=3:s=320x180:r=24", "-pix_fmt", "yuv420p", "-c:v", "libx264"], path.join(folder, "references/car-pass.mp4"));
ff(["-f", "lavfi", "-i", "sine=d=1"], path.join(folder, "references/hum.mp3"));
picture("boards/s1.jpg", "0xaa8833");

const now = new Date().toISOString();
const doc = path.join(userData, "productions", "reforder.json");
fs.mkdirSync(path.dirname(doc), { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ windowState: { x: null, y: null, width: 1500, height: 940, isMaximized: true } }));
const SEED = [
  { id: "u1", name: "Alpha", imagePath: "references/alpha.png", shotIds: [] },
  { id: "u2", name: "Bravo", imagePath: "references/bravo.png", shotIds: [] },
  { id: "u3", name: "Charlie", imagePath: "references/charlie.png", shotIds: ["s1"], purpose: "environment", visualSummary: "A yellow field at noon", aliases: ["The field"] },
  { id: "u4", name: "Delta", imagePath: "references/delta.png", shotIds: [] },
  { id: "u5", name: "Echo", imagePath: "references/echo.png", shotIds: [] },
  { id: "a1", name: "Hero car", categoryId: "cat-veh", imagePath: "references/hero-car.png", shotIds: [] },
  { id: "a2", name: "Car pass", categoryId: "cat-veh", media: "video", mediaPath: "references/car-pass.mp4", shotIds: [] },
  { id: "a3", name: "Engine hum", categoryId: "cat-veh", media: "audio", mediaPath: "references/hum.mp3", shotIds: [] },
  { id: "a4", name: "No picture yet", categoryId: "cat-veh", shotIds: [] },
  { id: "b1", name: "Garage", categoryId: "cat-sets", imagePath: "references/garage.png", shotIds: ["s1"] },
  { id: "b2", name: "Rooftop", categoryId: "cat-sets", imagePath: "references/rooftop.png", shotIds: [] },
];
fs.writeFileSync(doc, JSON.stringify({
  meta: { id: "reforder", name: "Ref order", folder, createdAt: now, updatedAt: now }, currentStep: 2,
  visualStyle: "", styles: [], characters: [], products: [],
  scenes: [{ number: 1, title: "Scene 1", shots: [
    { id: "s1", number: "0100", audio: "", visual: "Shot 0100", durationSec: 3, prompt: "@[Charlie] in front of @[Garage]", promptManual: true, refIds: ["u3", "b1"], imagePath: "boards/s1.jpg" },
  ] }],
  referenceCategories: [{ id: "cat-veh", name: "Vehicles" }, { id: "cat-sets", name: "Sets" }],
  references: SEED,
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));

const saved = () => JSON.parse(fs.readFileSync(doc, "utf8"));
const refs = () => saved().references ?? [];
const diskIds = () => refs().map((r) => r.id);
const diskPlaces = () => refs().map((r) => [r.id, r.categoryId ?? ""]);
/** The saved order as the page groups it: Uncategorized, then each category in turn. */
const diskGroups = () => {
  const all = refs();
  return ["", ...(saved().referenceCategories ?? []).map((c) => c.id)].map((cat) => all.filter((r) => (r.categoryId ?? "") === cat).map((r) => r.id));
};
/** Everything about a reference but its place and category: what a move must never touch. */
const identity = (list) => list.map(({ categoryId: _c, ...rest }) => JSON.stringify(rest)).sort();
const SEED_IDENTITY = identity(SEED);
const intact = () => {
  const ids = diskIds();
  return ids.length === SEED.length && new Set(ids).size === SEED.length && same(identity(refs()), SEED_IDENTITY);
};
/** `list` after dragging `ids` onto the `side` half of `target`: the order a move must produce. */
const moved = (list, ids, target, side) => {
  const rest = list.filter((x) => !ids.includes(x));
  const at = rest.indexOf(target) + (side === "after" ? 1 : 0);
  return [...rest.slice(0, at), ...list.filter((x) => ids.includes(x)), ...rest.slice(at)];
};

/* ---------- app control ---------- */
const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
delete env.ELECTRON_RUN_AS_NODE;
let page;
async function launch() {
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [offline, ...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd: scratch, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  page = undefined;
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(2500);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (scale && Math.abs(dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${dpr}`);
  // A fresh profile opens Settings (no provider yet): out of the way, nothing here needs a model.
  await page.addStyleTag({ content: ".modal-backdrop:has(.settings-modal){display:none !important}" });
  // What the page itself saw of each drag. Listening only: capture phase, nothing prevented or stopped.
  await page.evaluate(() => {
    const log = (window.__dragLog = []);
    const note = (e) => {
      const fig = e.target instanceof Element ? e.target.closest("figure.prod-ref") : null;
      const entry = { type: e.type, on: fig?.querySelector("input.prod-ref-name")?.value ?? (e.target instanceof Element ? e.target.className || e.target.tagName : "?"), accepted: null, types: [] };
      log.push(entry);
      // Read after the page's own handlers ran: what does the drag carry, and did the page take it here?
      setTimeout(() => { entry.accepted = e.defaultPrevented; }, 0);
      if (e.type !== "dragstart") entry.types = [...(e.dataTransfer?.types ?? [])];
      // Was the picture given as what travels with the pointer? (Only asked for when the press was not on it.)
      if (e.type === "dragstart" && e.dataTransfer) {
        const set = e.dataTransfer.setDragImage.bind(e.dataTransfer);
        e.dataTransfer.setDragImage = (el, x, y) => { entry.preview = el === fig?.firstElementChild ? "picture" : "other"; set(el, x, y); };
      }
    };
    for (const t of ["dragstart", "dragover", "drop", "dragend"]) window.addEventListener(t, note, true);
    // A drag's payload is written by the page's own dragstart handler: read it once that has run (bubble phase).
    window.addEventListener("dragstart", (e) => { log[log.length - 1].types = [...(e.dataTransfer?.types ?? [])]; });
  });
  return { child, browser };
}
/** Quit as a person does (close the window), so what was saved is what a restart reads. */
async function quit({ child, browser }) {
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
    child.kill();
    await exited;
  }
}
const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });

async function openProject() {
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open").first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
}
async function step(name) {
  await page.locator("nav.prod-steps button.prod-step", { hasText: name }).first().click();
  await sleep(700);
}
async function openDesign() {
  await step("Design");
  const head = page.locator(".prod-design-head", { hasText: "References" }).first();
  await head.waitFor({ timeout: 10_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await page.locator("figure.prod-ref").first().waitFor({ timeout: 10_000 });
  await sleep(500);
}

/* ---------- the Design page ---------- */
const NAME = Object.fromEntries(SEED.map((r) => [r.id, r.name]));
const ID = Object.fromEntries(SEED.map((r) => [r.name, r.id]));
/** The tiles on the page, by category panel, as reference ids. */
const pageGroups = () =>
  page.evaluate(() =>
    [...document.querySelectorAll(".prod-category")].map((p) => ({
      name: p.querySelector(".prod-category-name")?.value,
      refs: [...p.querySelectorAll("figure.prod-ref input.prod-ref-name")].map((i) => i.value),
    }))
  ).then((groups) => groups.map((g) => ({ name: g.name, ids: g.refs.map((n) => ID[n] ?? `?${n}`) })));
const pageIds = async () => (await pageGroups()).flatMap((g) => g.ids);
/** With no filter on, the page shows exactly the saved order, category by category. */
const pageIsDisk = async () => same((await pageGroups()).map((g) => g.ids), diskGroups());
/** Tiles are found by their name field: every card has one, whatever it shows. */
const tile = (id) => page.locator("figure.prod-ref", { has: page.locator(`input.prod-ref-name[value="${NAME[id]}"]`) }).first();
const marker = (id) => tile(id).evaluate((f) => (f.classList.contains("drop-before") ? "before" : f.classList.contains("drop-after") ? "after" : null));
const markers = () => page.evaluate(() => [...document.querySelectorAll("figure.prod-ref.drop-before, figure.prod-ref.drop-after")].map((f) => f.querySelector("input.prod-ref-name")?.value));
const selectedTiles = () => page.evaluate(() => [...document.querySelectorAll("figure.prod-ref.selected input.prod-ref-name")].map((i) => i.value));
const takeLog = () => page.evaluate(() => new Promise((r) => setTimeout(() => r(window.__dragLog.splice(0)), 30)));
const boxOf = (f) => {
  const r = f.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
};
/** The picture part of a tile (what a person grabs): the first child of the figure. */
const mediaBox = async (id) => {
  await tile(id).scrollIntoViewIfNeeded();
  return tile(id).locator(":scope > :first-child").evaluate(boxOf);
};
const whatIsAt = (p) =>
  page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest("button") ? "button" : el?.closest(".prod-ref-inuse") ? "chip" : el?.closest("figure.prod-ref") ? "picture" : "elsewhere";
  }, p);
/** Where on `from` the press goes: a share of its picture ([x, y], default the bare part), or the middle of one of its buttons. */
async function grabPoint(from, { grab = [0.62, 0.7], grabOn = null } = {}) {
  const a = grabOn ? await tile(from).locator(grabOn).evaluate(boxOf) : await mediaBox(from);
  return grabOn ? { x: a.x + a.width / 2, y: a.y + a.height / 2 } : { x: a.x + a.width * grab[0], y: a.y + a.height * grab[1] };
}
/**
 * One drag with the mouse: down on `from`, across to the `side` half of `to`'s picture, up. Returns what the page
 * saw: whether a drag started, the insert marker while the pointer was held there, whether the drop was taken.
 */
async function drag(from, to, side, opts = {}) {
  await takeLog();
  await tile(to).scrollIntoViewIfNeeded();
  const start = await grabPoint(from, opts);
  await page.mouse.move(start.x, start.y);
  await sleep(150);
  const under = await whatIsAt(start);
  await page.mouse.down();
  await page.mouse.move(start.x + 5, start.y + 4, { steps: 3 });
  // The page may have moved under the pointer: aim at where the target is now.
  const b = await tile(to).locator(":scope > :first-child").evaluate(boxOf);
  const end = { x: b.x + b.width * (side === "before" ? 0.2 : 0.8), y: b.y + b.height * 0.7 };
  await page.mouse.move(end.x, end.y, { steps: 14 });
  await page.mouse.move(end.x + 1, end.y, { steps: 2 });
  await sleep(opts.hold ?? 250);
  const held = { marker: await marker(to), markers: await markers() };
  await page.mouse.up();
  await sleep(450);
  const log = await takeLog();
  const overs = log.filter((e) => e.type === "dragover");
  const begun = log.find((e) => e.type === "dragstart");
  return {
    under,
    // Only a drag that carries the reference counts: dragging selected text is a drag too, and moves nothing.
    started: !!begun?.types.includes(REF_MIME),
    startedOn: begun?.on ?? null,
    preview: begun?.preview ?? "default",
    payload: overs[overs.length - 1]?.types ?? [],
    overAccepted: overs.length > 0 && overs[overs.length - 1].accepted === true,
    dropped: log.some((e) => e.type === "drop"),
    held,
    markersAfter: await markers(),
  };
}
const REF_MIME = "application/x-cascade-reference";
const taken = (d) => d.started && d.overAccepted && d.dropped;
/** A drag that must leave the saved list exactly as `moved` says, the dragged ones in the target's category. */
async function reorder(from, to, side, opts = {}) {
  const before = refs();
  const ids = opts.group ?? [from];
  const cat = Object.fromEntries(before.map((r) => [r.id, r.categoryId ?? ""]));
  const want = moved(before.map((r) => r.id), ids, to, side).map((id) => [id, ids.includes(id) ? cat[to] : cat[id]]);
  const d = await drag(from, to, side, opts);
  await until(() => same(diskPlaces(), want), 4000);
  return { ok: taken(d) && same(diskPlaces(), want), d, want: want.map((w) => w[0]).join(" "), got: diskIds().join(" ") };
}
/**
 * Press at a share of a tile's picture and move a little: does that pick the tile up? Released where it was
 * pressed (a drop on itself changes nothing); when no drag began, released off the tile so nothing is clicked.
 */
async function pickUp(id, fx, fy) {
  await takeLog();
  // Each press on its own: text left selected by a press that failed would be dragged by the next one.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const a = await mediaBox(id);
  const p = { x: a.x + a.width * fx, y: a.y + a.height * fy };
  await page.mouse.move(p.x, p.y);
  await sleep(70);
  const under = await whatIsAt(p);
  await page.mouse.down();
  await page.mouse.move(p.x + 6, p.y + 5, { steps: 3 });
  await sleep(70);
  const started = (await takeLog()).some((e) => e.type === "dragstart" && e.types.includes(REF_MIME));
  if (started) await page.mouse.move(p.x, p.y, { steps: 2 });
  else await page.mouse.move(a.x + a.width / 2, a.y + a.height + 12, { steps: 2 });
  await page.mouse.up();
  await sleep(150);
  return { at: `${Math.round(fx * 100)}%,${Math.round(fy * 100)}%`, under, started };
}
const setFilter = async (group, label) => {
  await page.locator(`.prod-ref-seg[aria-label="${group}"] button`, { hasText: new RegExp(`^${label}$`) }).click();
  await sleep(350);
};
const clearSelection = async () => {
  await page.keyboard.press("Escape");
  await sleep(200);
};
const setTileSize = async (panelName, px) => {
  await page.evaluate(({ panelName, px }) => {
    const panel = [...document.querySelectorAll(".prod-category")].find((p) => p.querySelector(".prod-category-name")?.value === panelName);
    const slider = panel.querySelector('.prod-category-size input[type="range"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, String(px));
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }, { panelName, px });
  await sleep(1300);
};
const lightboxName = async () => ((await page.locator(".prod-ref-lightbox figcaption").first().textContent()) ?? "").split(" — ")[0].split(" · ")[0];

let run;
let exitCode = 0;
try {
  run = await launch();
  await openProject();
  await openDesign();
  await shot("00-design");
  check("seed", "the page shows the seeded order", same(await pageIds(), ["u1", "u2", "u3", "u4", "u5", "a1", "a2", "a3", "a4", "b1", "b2"]), await pageGroups());

  /* ---------- a tile nobody has clicked, from the middle to the front ---------- */
  {
    const d = await drag("u3", "u1", "before");
    await shot("01-middle-to-front");
    check("drag", "a drag starts from the picture of a tile that was not selected, on the first try", d.started && d.startedOn === "Charlie", d);
    check("drag", "…it carries the reference, and the page takes it over the target", d.payload.includes("application/x-cascade-reference") && d.overAccepted, d);
    check("drag", "the insert marker shows on the left half of the target while the pointer is held there, on that tile only", d.held.marker === "before" && same(d.held.markers, ["Alpha"]), d.held);
    check("drag", "the drop lands and the marker is gone", d.dropped && d.markersAfter.length === 0, d);
    check("order", "middle to front: Charlie is first, the rest shift down in order (page)", same((await pageGroups())[0].ids, ["u3", "u1", "u2", "u4", "u5"]), await pageGroups());
    await until(() => same(diskGroups()[0], ["u3", "u1", "u2", "u4", "u5"]), 5000);
    check("order", "…and that is the saved order (disk)", same(diskGroups()[0], ["u3", "u1", "u2", "u4", "u5"]), diskIds());
    check("identity", "nothing lost, nothing doubled, and every reference kept its name, file, purpose, card, alias and shots", intact(), refs());
    check("identity", "the other categories were not touched", same(diskGroups().slice(1), [["a1", "a2", "a3", "a4"], ["b1", "b2"]]), diskGroups());
  }

  /* ---------- the same tile again (now selected), and the right half ---------- */
  {
    const d = await drag("u3", "u4", "after");
    check("drag", "the same tile, now selected, drags again; the marker shows on the right half", taken(d) && d.held.marker === "after", d);
    check("order", "dropped on the right half it lands after the target", same((await pageGroups())[0].ids, ["u1", "u2", "u4", "u3", "u5"]), await pageGroups());
    await clearSelection();
    const back = await drag("u5", "u1", "before");
    check("order", "last to front", taken(back) && same((await pageGroups())[0].ids, ["u5", "u1", "u2", "u4", "u3"]) && same(diskGroups()[0], ["u5", "u1", "u2", "u4", "u3"]), { back, groups: await pageGroups() });
    await clearSelection();
  }

  /* ---------- a press anywhere on the picture picks the tile up ---------- */
  {
    const before = JSON.stringify(refs());
    // Charlie carries the in-use chip as well as the hover buttons.
    for (const size of [140, 100, 80]) {
      await setTileSize("Uncategorized", size);
      const width = Math.round((await tile("u3").evaluate(boxOf)).width);
      const tries = [];
      for (const fy of [0.14, 0.38, 0.62, 0.86]) for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) tries.push(await pickUp("u3", fx, fy));
      await clearSelection();
      const missed = tries.filter((t) => !t.started);
      const covered = tries.filter((t) => t.under !== "picture").length;
      if (size === 80) {
        await tile("u3").hover();
        await sleep(250);
        await shot("02-smallest-tiles-buttons-over-the-picture");
      }
      check("anywhere", `size ${size} (tiles ${width}px wide): a press at each of 20 points across the picture picks the tile up (${covered} of them are on a button or the chip)`, missed.length === 0, { missed: missed.map((t) => `${t.at} on ${t.under}`) });
    }
    check("anywhere", "…and picking up and putting back moved and saved nothing", JSON.stringify(refs()) === before && (await pageIsDisk()), await pageGroups());

    // Smallest tiles: a whole drag begun on a button moves the tile and does not press the button.
    const z = await reorder("u4", "u5", "before", { grabOn: ".prod-ref-zoom" });
    check("anywhere", "smallest tiles: a drag begun on the magnifier moves the tile, and does not enlarge it", z.ok && z.d.under === "button" && !(await page.locator(".prod-ref-lightbox").count()), z);
    check("anywhere", "…with the picture travelling with the pointer and the insert marker on the target, as in a drag by the picture", z.d.preview === "picture" && z.d.held.marker === "before", z.d);
    await clearSelection();
    const del = await reorder("u3", "u4", "before", { grabOn: ".prod-ref-del" });
    await shot("03-smallest-tiles-dragged-by-a-button");
    check("anywhere", "…a drag begun on Delete moves the tile, and deletes nothing", del.ok && del.d.under === "button" && intact() && !(await page.locator(".modal:visible").count()), { ...del, intact: intact(), dialogs: await page.locator(".modal:visible").count() });
    await clearSelection();
    check("anywhere", "the page shows the saved order", await pageIsDisk(), await pageGroups());

    // A button is still a button: a click, wobble and all, acts.
    const zb = await tile("u1").locator(".prod-ref-zoom").evaluate(boxOf);
    await page.mouse.move(zb.x + zb.width / 2, zb.y + zb.height / 2);
    await page.mouse.down();
    await page.mouse.move(zb.x + zb.width / 2 + 1, zb.y + zb.height / 2 + 1);
    await page.mouse.up();
    const opened = await until(() => page.locator(".prod-ref-lightbox").count(), 3000);
    const name = opened ? await lightboxName() : null;
    await page.keyboard.press("Escape");
    await sleep(300);
    check("click", "smallest tiles: a click on the magnifier (with a one-pixel wobble) enlarges that reference", name === "Alpha", name);
    await setTileSize("Uncategorized", 140);
  }

  /* ---------- a plain click, the magnifier, the arrows ---------- */
  {
    const order = diskGroups()[0];
    const before = JSON.stringify(saved());
    await takeLog();
    const box = await mediaBox("u2");
    const at = { x: box.x + box.width * 0.62, y: box.y + box.height * 0.7 };
    await page.mouse.click(at.x, at.y);
    await sleep(350);
    const log = await takeLog();
    check("click", "a plain click on a picture selects the tile: no drag, no move, nothing saved", same(await selectedTiles(), ["Bravo"]) && !log.some((e) => e.type === "dragstart") && JSON.stringify(saved()) === before && same((await pageGroups())[0].ids, order), { selected: await selectedTiles(), log });
    // Down, a move too small to be a drag, up: still a click.
    await clearSelection();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 1, at.y + 1);
    await page.mouse.up();
    await sleep(350);
    check("click", "a press with a one-pixel wobble is still a click", same(await selectedTiles(), ["Bravo"]) && JSON.stringify(saved()) === before, await selectedTiles());
    await clearSelection();

    // Enlarge the first tile and walk the row: the arrows follow the order as it is now, and stop at its front.
    await tile(order[0]).hover();
    await tile(order[0]).locator(".prod-ref-zoom").click();
    await page.locator(".prod-ref-lightbox").waitFor({ timeout: 5000 });
    await sleep(350);
    const seen = [await lightboxName()];
    for (const k of ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft", "ArrowLeft"]) {
      await page.keyboard.press(k);
      await sleep(300);
      seen.push(await lightboxName());
    }
    await shot("04-arrows-follow-new-order");
    await page.keyboard.press("Escape");
    await sleep(300);
    const want = [0, 1, 2, 1, 0, 0].map((i) => NAME[order[i]]);
    check("click", "the magnifier enlarges, and Left/Right follow the new order and stop at its front (#77)", same(seen, want) && !(await page.locator(".prod-ref-lightbox").count()), { seen, want });
    check("click", "…with nothing selected, moved or saved by it", (await selectedTiles()).length === 0 && JSON.stringify(saved()) === before);
  }

  /* ---------- leave the page and return ---------- */
  {
    const before = diskGroups();
    await step("Storyboard");
    await sleep(600);
    await openDesign();
    check("persist", "after leaving the Design page and returning, the order is the same", (await pageIsDisk()) && same(diskGroups(), before), await pageGroups());
  }

  /* ---------- filters ---------- */
  {
    // Images: the video and the audio step aside.
    await setFilter("Media type", "Images");
    const first = (await pageGroups())[0].ids;
    const d = await reorder(first[3], first[0], "before");
    await shot("05-filter-images");
    check("filter", "Images filter on: a drag reorders, with the insert marker", d.ok && d.d.held.marker === "before" && (await pageGroups())[0].ids[0] === first[3], d);
    await clearSelection();
    await setFilter("Media type", "All");

    // Unused: Charlie (used) is hidden among the others. A move between two of them must leave Charlie where it is.
    const whole = diskGroups()[0];
    await setFilter("Usage", "Unused");
    const shownUnused = (await pageGroups())[0].ids;
    const d2 = await reorder(shownUnused[3], shownUnused[0], "before");
    await shot("06-filter-unused");
    check("filter", "Unused filter on: only the unused show, and a drag among them reorders", same(shownUnused, whole.filter((id) => id !== "u3")) && d2.ok && same((await pageGroups())[0].ids, moved(shownUnused, [shownUnused[3]], shownUnused[0], "before")), { shownUnused, d2, groups: await pageGroups() });
    await clearSelection();
    await setFilter("Usage", "All");
    const after = diskGroups()[0];
    check("filter", "…and with the filter off, every reference that was hidden or not dragged is in the same order as before", same(after.filter((id) => id !== shownUnused[3]), whole.filter((id) => id !== shownUnused[3])) && (await pageIsDisk()), { whole, after });

    // Used: Charlie and Garage, one per category. A drop across categories moves and places.
    await setFilter("Usage", "Used");
    const shownUsed = await pageGroups();
    const d3 = await reorder("u3", "b1", "after");
    await shot("07-filter-used");
    await clearSelection();
    await setFilter("Usage", "All");
    check("filter", "Used filter on: a drop onto a tile of another category moves the reference there, after its target", same(shownUsed.map((g) => g.ids), [["u3"], ["b1"]]) && d3.ok && same(diskGroups()[2], ["b1", "u3", "b2"]) && (await pageIsDisk()), { shownUsed, d3, disk: diskGroups() });

    // Videos: a single tile. It can be picked up; dropping it on itself changes nothing.
    await setFilter("Media type", "Videos");
    const only = await pageGroups();
    const before = JSON.stringify(refs());
    const d4 = await drag("a2", "a2", "after");
    await clearSelection();
    await setFilter("Media type", "All");
    check("filter", "Videos filter on: the one video can be picked up; dropped on itself, nothing changes", same(only.map((g) => g.ids), [["a2"]]) && d4.started && JSON.stringify(refs()) === before, { only, d4 });
    check("identity", "after the filtered moves every reference is still itself", intact(), refs());
  }

  /* ---------- a video, an audio tile, an empty card ---------- */
  {
    const v = await reorder("a2", "a1", "before");
    await clearSelection();
    check("media", "a video tile drags", v.ok, v);
    const au = await reorder("a3", "a2", "before");
    await clearSelection();
    check("media", "an audio tile drags", au.ok, au);
    const em = await reorder("a4", "a3", "before");
    await clearSelection();
    check("media", "an empty card (no picture yet) drags", em.ok, em);
    const onto = await reorder("a1", "a4", "before");
    await clearSelection();
    await shot("08-media-tiles");
    check("media", "a picture dropped on the empty card lands before it, with the insert marker", onto.ok && onto.d.held.marker === "before", onto);
    check("media", "the page shows the saved order", await pageIsDisk(), await pageGroups());
  }

  /* ---------- the largest tiles ---------- */
  {
    await setTileSize("Uncategorized", 320);
    const g = diskGroups()[0];
    const large = await reorder(g[g.length - 1], g[0], "before");
    await shot("09-largest-tiles");
    await clearSelection();
    check("size", "largest tiles: a drag reorders", large.ok && (await pageIsDisk()), large);
    await setTileSize("Uncategorized", 140);
  }

  /* ---------- a group ---------- */
  {
    const g = diskGroups()[0];
    const a = await grabPoint(g[0]);
    await page.mouse.click(a.x, a.y);
    const c = await grabPoint(g[2]);
    await page.keyboard.down("Control");
    await page.mouse.click(c.x, c.y);
    await page.keyboard.up("Control");
    await sleep(300);
    const sel = await selectedTiles();
    const grp = await reorder(g[0], g[3], "after", { group: [g[0], g[2]] });
    await shot("10-group");
    check("group", "two selected tiles drag together and land side by side after the target, in their own order", same(sel, [NAME[g[0]], NAME[g[2]]]) && grp.ok && grp.d.payload.includes("application/x-cascade-references") && same(diskGroups()[0], [g[1], g[3], g[0], g[2]]) && (await pageIsDisk()), { sel, grp });
    await clearSelection();
    check("identity", "at the end every reference is still itself, once", intact(), refs());
  }

  /* ---------- restart ---------- */
  {
    await sleep(900);
    const before = { places: diskPlaces(), page: await pageGroups() };
    await quit(run);
    run = await launch();
    await openProject();
    await openDesign();
    await shot("11-after-restart");
    const after = await pageGroups();
    check("persist", "after closing and reopening Cascade the order is the same, on the page and on disk", same(after, before.page) && same(diskPlaces(), before.places) && (await pageIsDisk()), { before: before.page, after });
    check("identity", "…and every reference is still itself", intact(), refs());
    const g = diskGroups()[0];
    const d = await reorder(g[2], g[0], "before");
    check("drag", "the first drag after a restart works too", d.ok && (await pageIsDisk()), d);
  }

  check("clean", "no page errors were logged", problems.length === 0, problems.join(" | "));
} catch (e) {
  check("run", "the run finished", false, String(e?.stack ?? e));
  try {
    await shot("zz-at-failure");
  } catch {
    /* the window may be gone */
  }
} finally {
  if (run) await quit(run).catch(() => {});
  const failed = checks.filter((c) => !c.ok);
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ scale, checks, problems }, null, 2));
  console.log(`\n${checks.length - failed.length} of ${checks.length} passed. Report: ${path.join(outDir, "report.json")}`);
  exitCode = failed.length ? 1 : 0;
  try {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* Windows may hold a file a moment longer */
  }
}
process.exit(exitCode);

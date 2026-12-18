/**
 * Built-app check: several takes of one shot in the animatic (tasks/todo.md, "Animatic: several clips (takes) from
 * one shot"; spec tasks/animatic-multi-take-spec.md, P2 acceptance). Launches the BUILT app with a throwaway profile
 * and project and drives it over CDP. No credits: every take is a local fixture clip.
 *
 *   npx electron-vite build --outDir _verify-build   (leaves a running app's build alone; see tasks/lessons.md)
 *   node scripts/animatic-takes-verify.mjs --app _verify-build [--out ../tasks/screenshots] [--scale 1] [--keep]
 *
 * Shot 0200 has three video takes (T1 the Frame Output, T2 tagged as a select, T3) whose frames say which take they
 * are; 0100 and 0300 are stills. The production has no saved timeline: the animatic is derived until the first edit.
 *   N1  the node graph's take tiles read T1..T3 oldest first (stable numbers backfilled on load), ★ on the select
 *   N2  right-click a take → Add to animatic: it lands after the shot's segment, pinned, and the canvas says so
 *   L1  the strips read "Shot 0200A · T1" and "Shot 0200B · T3", the pinned one with a pin
 *   P1  Takes opens the picker: the select first, then newest; Frame Output and "in cut" marked
 *   P2  Cut here at the playhead: three segments, the new one pinned, timing unchanged
 *   E1  Alt+drag the A|B edge rolls the cut; E2 a dissolve goes on A→B; E3 delete B, E4 one undo restores it
 *   D1  deleting a take a pinned segment plays is refused with the in-use message
 *   X1  the export package holds one file per take (0200A/B/C, byte for byte the takes) and the EDL names each
 *   R1  after a restart the segments, pins and labels are as they were
 * Refresh from Storyboard (P3):
 *   F1  with the cut matching the storyboard, Refresh reads "Up to date"
 *       Then, through the storyboard's own calls (main process): 0300 moves before 0100, 0100 is deleted (its board
 *       folder is archived), a new shot is added at the end. Restart.
 *   F2  Refresh previews the move (0200's segments together), the new shot, and the deleted shot (default: remove)
 *   F3  "Keep as loose clip" + Apply: one save; the loose clip still shows its (archived) frame; 0200's three segments,
 *       pins and inner dissolve move as one group; the new shot gets a slate; the voiceover does not move
 *   F4  one undo restores the cut exactly; redo brings the refresh back; F5 a second Refresh is "Up to date"
 *   X2  the package built after the refresh lists 0200's segments after the moved shot, in order
 * Output: <out>/<timestamp>-animatic-takes/*.png and report.json. Exit 1 on any failed check or logged error.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const has = (f) => process.argv.includes(f);
const port = Number(arg("--port", "9371"));
const scale = arg("--scale", null);
if (!has("--app")) console.warn("No --app given: this runs the build in app/out, which may be older than the source (pass --app _verify-build).");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-animatic-takes`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-takes-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-takes-prod-"));
fs.mkdirSync(outDir, { recursive: true });
const launchDir = path.resolve(appDir, arg("--app", "."));
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

const PROD = "takescheck";
const FPS = 24;
const results = [];
const problems = [];
const report = {};
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${ok || !detail ? "" : ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => {
  for (const t = Date.now(); Date.now() - t < ms;) {
    try { if (await fn()) return true; } catch { /* not yet */ }
    await sleep(200);
  }
  return false;
};

// ---- fixture media ------------------------------------------------------------------------------------------------
const font = "C\\:/Windows/Fonts/arialbd.ttf";
const ff = (args) => execFileSync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", ...args]);
const takeClip = (file, bg, text) =>
  ff(["-f", "lavfi", "-i", `color=c=${bg}:s=1280x720:r=${FPS}:d=6`, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=6",
    "-vf", `drawtext=fontfile='${font}':text='${text} %{frame_num}':fontsize=140:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "+faststart", path.join(folder, file)]);
const still = (file, bg, text) =>
  ff(["-f", "lavfi", "-i", `color=c=${bg}:s=1280x720:r=1:d=1`, "-vf", `drawtext=fontfile='${font}':text='${text}':fontsize=120:fontcolor=white:x=(w-tw)/2:y=(h-th)/2`, "-frames:v", "1", path.join(folder, file)]);
for (const d of ["boards/0100", "boards/0200", "boards/0300", "videos", "out", "references", "audio"]) fs.mkdirSync(path.join(folder, d), { recursive: true });
const T1 = "videos/0200-wide.mp4", T2 = "videos/0200-push.mp4", T3 = "videos/0200-close.mp4";
takeClip(T1, "0x1c2433", "TAKE 1");
takeClip(T2, "0x203a22", "TAKE 2");
takeClip(T3, "0x3a2020", "TAKE 3");
// Boards live in per-shot folders, named the way the app names them, so a renumber and a delete move them for real.
const B1 = "boards/0100/shot-0100-board.jpg", B2 = "boards/0200/shot-0200-board.jpg", B3 = "boards/0300/shot-0300-board.jpg";
still(B1, "gray", "SHOT 0100");
still(B2, "teal", "SHOT 0200");
still(B3, "maroon", "SHOT 0300");
// A voiceover bed (placed on the saved cut before the refresh steps): Refresh from Storyboard must never move it.
const VO = "audio/vo.m4a";
ff(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=9", "-c:a", "aac", path.join(folder, VO)]);

const stillShot = (id, number, board) => ({
  id, number, audio: "", visual: `Frame ${number}`, durationSec: 3, graphMigrated: true,
  graphImageGens: [{ path: board, prompt: "", model: "m", at: "" }], graphOutputSource: "imagegen",
});
const shots = [
  stillShot("s1", "0100", B1),
  {
    id: "s2", number: "0200", audio: "", visual: "Frame 0200", durationSec: 3, graphMigrated: true,
    graphImageGens: [{ path: B2, prompt: "", model: "m", at: "" }],
    graphOutputSource: "videogen", graphOutputVideoNodeId: "vid0",
    graphVideoNodes: [{
      id: "vid0", prompt: "", model: "kling", source: { kind: "imagegen" }, genIndex: 2,
      // Newest first, no take numbers yet: the load backfills them oldest first.
      gens: [
        { path: T3, prompt: "close-up", model: "kling", at: "2026-12-14T12:00:00Z" },
        { path: T2, prompt: "push in", model: "veo", at: "2026-12-13T12:00:00Z", select: true },
        { path: T1, prompt: "wide", model: "kling", at: "2026-12-12T12:00:00Z" },
      ],
    }],
  },
  stillShot("s3", "0300", B3),
];
const now = new Date().toISOString();
fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
const docFile = path.join(userData, "productions", `${PROD}.json`);
fs.writeFileSync(docFile, JSON.stringify({
  meta: { id: PROD, name: "Takes check", folder, createdAt: now, updatedAt: now }, currentStep: 4,
  visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots }], characters: [], products: [], references: [],
  openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
  assembly: { fps: FPS, width: 1280, height: 720, exportDir: "out/assembly" },
  assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
}));
const savedDoc = () => JSON.parse(fs.readFileSync(docFile, "utf8"));
const savedShotClips = () => (savedDoc().timeline?.clips ?? []).filter((c) => c.shotId === "s2").sort((a, b) => a.timelineStartSec - b.timelineStartSec);

// ---- the app ------------------------------------------------------------------------------------------------------
let run = null;
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_HIGGSFIELD_BUNDLED: "none" };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(electronPath, [...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir], { cwd: appDir, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); }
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
  await sleep(2000);
  await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)):not(.confirm-layer){display:none !important}" });
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
  await sleep(1500);
  return { child, browser, page };
}
async function quit(r) {
  try { await r.page.evaluate(() => window.close()); } catch { /* already closing */ }
  for (let i = 0; i < 40 && r.child.exitCode === null; i++) await sleep(250);
  if (r.child.exitCode === null) r.child.kill();
  try { await r.browser.close(); } catch { /* gone */ }
  await sleep(800);
}

const shoot = (page, name) => page.screenshot({ path: path.join(outDir, name) });
const goStep = async (page, title) => {
  await page.locator(".prod-step", { has: page.locator(".prod-step-title", { hasText: new RegExp(`^${title}$`) }) }).first().click();
  await sleep(1500);
};
const card = (page, number) => page.locator(".prod-board", { has: page.locator(".prod-board-number", { hasText: number }) }).first();
const videoNode = (page) => page.locator('.react-flow__node[data-id="videogen"]');
async function openGraph(page, number) {
  await card(page, number).locator(".prod-board-nodes").click();
  await videoNode(page).waitFor({ timeout: 15000 });
  await sleep(1000);
  await page.locator(".prod-graph-head button", { hasText: /^Tidy$/ }).click();
  await sleep(1500);
}
const closeGraph = async (page) => { await page.locator(".prod-graph-head button", { hasText: /^Close$/ }).click(); await sleep(800); };
const tile = (page, label) => videoNode(page).locator(".prod-graph-gen-strip > button", { has: page.locator("span", { hasText: new RegExp(`^${label}$`) }) }).first();
const menuItem = (page, text) => page.locator(".session-context-menu .ctx-item", { hasText: new RegExp(`^${text}`) }).first();
const hint = (page) => page.locator(".prod-graph-drop-hint").textContent().catch(() => "");

const labels = (page) => page.evaluate(() => [...document.querySelectorAll(".prod-tl-clip.video, .prod-tl-clip.still")]
  .map((el) => ({ id: el.dataset.clipId, label: el.querySelector(".prod-tl-clip-label")?.textContent ?? "", pin: !!el.querySelector(".prod-tl-clip-pin"), left: el.getBoundingClientRect().left }))
  .sort((a, b) => a.left - b.left));
const clipByLabel = (page, text) => page.locator(".prod-tl-clip", { has: page.locator(".prod-tl-clip-label", { hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }).first();
const editorGeom = (page) => page.evaluate(() => {
  const e = document.querySelector(".prod-tl-editor");
  const r = e.querySelector(".prod-tl-lanes").getBoundingClientRect();
  return { pps: Number(e.dataset.pps), left: r.left, top: r.top };
});
/** Seek with the monitor's scrub bar (it spans the whole timeline). */
async function seek(page, sec) {
  const total = Math.max(...(savedDoc().timeline?.clips ?? []).map((c) => c.timelineStartSec + (c.holdSec ?? ((c.sourceOutSec ?? 0) - (c.sourceInSec ?? 0)))));
  const b = await page.locator(".prod-animatic-scrub").boundingBox();
  await page.mouse.click(b.x + (sec / total) * b.width, b.y + b.height / 2);
  await sleep(700);
}
const inWindow = (page, sel) => page.evaluate((sel) => {
  const r = document.querySelector(sel)?.getBoundingClientRect();
  return !!r && r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
}, sel);
const tlButton = (page, label) => page.locator(`.prod-tl-editor button[aria-label="${label}"]`).first();
async function openRefresh(page) {
  await tlButton(page, "Refresh from Storyboard").click();
  await page.locator(".prod-tl-refresh").waitFor({ timeout: 5000 });
  await sleep(400);
}
const refreshStatus = (page) => page.locator('.prod-tl-refresh [role="status"]').textContent().catch(() => null);
const refreshRows = (page) => page.locator(".prod-tl-refresh-row").evaluateAll((els) => els.map((el) => ({
  id: el.dataset.changeId, kind: [...el.classList].find((c) => c !== "prod-tl-refresh-row"),
  text: el.querySelector(".prod-tl-refresh-text")?.textContent ?? "", choice: el.querySelector("select")?.value ?? null,
})));
const applyButton = (page) => page.locator(".prod-tl-refresh-foot button", { hasText: /^Apply$/ });
/** The storyboard track's clips (the first video track), in cut order. */
const v1Clips = (t) => {
  const v1 = t.tracks.find((x) => x.kind === "video").id;
  return t.clips.filter((c) => c.trackId === v1).sort((a, b) => a.timelineStartSec - b.timelineStartSec);
};
const v1Summary = (t) => v1Clips(t).map((c) => ({ id: c.id, shot: c.shotId ?? null, name: c.name ?? null, src: c.srcRel ?? null, at: c.timelineStartSec, pinned: !!c.pinned, kind: c.sourceKind }));

try {
  run = await launch();
  let { page } = run;
  report.devicePixelRatio = await page.evaluate(() => devicePixelRatio);

  // ---- N1: the node graph's take tiles -------------------------------------------------------------------------------
  await goStep(page, "Storyboard");
  await openGraph(page, "0200");
  const tiles = await videoNode(page).locator(".prod-graph-gen-strip > button").evaluateAll((els) => els.map((b) => ({ text: b.querySelector("span")?.textContent ?? "", star: !!b.querySelector(".prod-take-star"), title: b.getAttribute("title") })));
  report.tiles = tiles;
  check("N1", "the take tiles read T1, T2, T3 oldest first, the select starred", JSON.stringify(tiles.map((t) => [t.text, t.star])) === JSON.stringify([["T1", false], ["T2", true], ["T3", false]]), tiles);
  await shoot(page, "01-node-take-tiles.png");

  // ---- N2: Add to animatic from the node graph -----------------------------------------------------------------------
  await tile(page, "T3").click({ button: "right" });
  await menuItem(page, "Add to animatic").waitFor({ timeout: 5000 });
  await shoot(page, "02-add-to-animatic-menu.png");
  await menuItem(page, "Add to animatic").click();
  const added = await until(async () => /Added to the animatic as Shot 0200B · T3/.test(await hint(page)), 5000);
  const afterAdd = savedShotClips();
  await until(async () => savedShotClips().length === 2, 5000);
  const segs1 = savedShotClips();
  check("N2", "Add to animatic lands T3 after the shot's segment, pinned, and the canvas says so",
    added && segs1.length === 2 && segs1[0].srcRel === T1 && !segs1[0].pinned && segs1[1].srcRel === T3 && segs1[1].pinned === true && segs1[1].timelineStartSec === segs1[0].timelineStartSec + 3,
    { hint: await hint(page), afterAdd, segs1 });
  await shoot(page, "03-added-hint.png");
  await closeGraph(page);

  // ---- L1: the strips --------------------------------------------------------------------------------------------------
  await goStep(page, "Animatic");
  await page.locator(".prod-tl-editor").waitFor({ timeout: 10000 });
  await sleep(2500); // the monitor's pool mounts and the filmstrips load
  let l = await labels(page);
  report.labelsAfterAdd = l;
  check("L1", "strips read Shot 0200A · T1 and Shot 0200B · T3 (pinned); single-segment shots unchanged",
    JSON.stringify(l.map((x) => [x.label, x.pin])) === JSON.stringify([["Shot 0100", false], ["Shot 0200A · T1", false], ["Shot 0200B · T3", true], ["Shot 0300", false]]), l);
  await shoot(page, "04-strips-after-add.png");

  // ---- P1: the picker ----------------------------------------------------------------------------------------------------
  const segA = savedShotClips()[0];
  const headSec = () => page.evaluate(() => parseFloat(document.querySelector(".prod-tl-playhead")?.style.left ?? "NaN") / Number(document.querySelector(".prod-tl-editor").dataset.pps));
  await clipByLabel(page, "Shot 0200A · T1").click({ position: { x: 12, y: 20 } });
  report.headAfterSelect = await headSec();
  await seek(page, segA.timelineStartSec + 1.5);
  report.headAfterSeek = await headSec();
  report.selectedAfterSeek = await page.evaluate(() => [...document.querySelectorAll(".prod-tl-clip.selected")].map((el) => el.querySelector(".prod-tl-clip-label")?.textContent));
  await shoot(page, "04b-after-seek.png");
  await tlButton(page, "Takes").click();
  await page.locator(".prod-tl-takes").waitFor({ timeout: 5000 });
  const pickerRows = await page.locator(".prod-tl-take").evaluateAll((els) => els.map((el) => ({ path: el.dataset.takePath, name: el.querySelector(".prod-tl-take-name")?.textContent ?? "", flags: el.querySelector(".prod-tl-take-flags")?.textContent ?? "" })));
  report.picker = pickerRows;
  check("P1", "the picker lists the select first, then newest; Frame Output and in-cut marked",
    pickerRows.map((r) => r.path).join("|") === [T2, T3, T1].join("|") && /★T2/.test(pickerRows[0].name) && /in cut · B/.test(pickerRows[1].flags) && /Frame Output/.test(pickerRows[2].flags) && /in cut · A/.test(pickerRows[2].flags), pickerRows);
  check("P1b", "the picker sits inside the window", await inWindow(page, ".prod-tl-takes"));
  const head = await page.evaluate(() => {
    const e = document.querySelector(".prod-tl-editor");
    const line = document.querySelector(".prod-tl-playhead");
    return { pps: Number(e.dataset.pps), left: parseFloat(line?.style.left ?? "NaN") };
  });
  check("P1c", "the playhead sits inside segment A, so Cut here is offered", Math.abs(head.left / head.pps - (segA.timelineStartSec + 1.5)) < 0.1 && !(await page.locator(`.prod-tl-take[data-take-path="${T2}"] button`, { hasText: /^Cut here$/ }).isDisabled()), head);
  await sleep(1500); // the take thumbnails load
  await shoot(page, "05-take-picker.png");

  // ---- P2: Cut here ------------------------------------------------------------------------------------------------------
  await page.locator(`.prod-tl-take[data-take-path="${T2}"] button`, { hasText: /^Cut here$/ }).click();
  await until(async () => savedShotClips().length === 3, 5000);
  const segs2 = savedShotClips();
  report.afterCut = segs2;
  const cutAt = segA.timelineStartSec + 1.5;
  check("P2", "Cut here splits at the playhead: A plays T1 up to it, B plays T2 from the same source time (pinned), C keeps T3",
    segs2.length === 3 && segs2[0].srcRel === T1 && Math.abs(segs2[1].timelineStartSec - cutAt) < 0.05 && segs2[1].srcRel === T2 && segs2[1].pinned === true &&
      Math.abs((segs2[1].sourceInSec ?? 0) - (segs2[0].sourceOutSec ?? 0)) < 0.01 && segs2[2].srcRel === T3 && segs2[2].timelineStartSec === segA.timelineStartSec + 3, segs2);
  await page.keyboard.press("Escape");
  await sleep(500);
  l = await labels(page);
  report.labelsAfterCut = l;
  check("P2b", "the strips letter the three segments with their takes", JSON.stringify(l.map((x) => x.label)) === JSON.stringify(["Shot 0100", "Shot 0200A · T1", "Shot 0200B · T2", "Shot 0200C · T3", "Shot 0300"]), l);
  await shoot(page, "06-after-cut.png");

  // ---- E1: roll the A|B cut ------------------------------------------------------------------------------------------
  const g = await editorGeom(page);
  const edge = clipByLabel(page, "Shot 0200A · T1").locator(".prod-tl-clip-edge.tail");
  const eb = await edge.boundingBox();
  const beforeRoll = savedShotClips();
  await page.keyboard.down("Alt");
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(eb.x + eb.width / 2 + (i / 6) * 0.5 * g.pps, eb.y + eb.height / 2);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await sleep(1500);
  const afterRoll = savedShotClips();
  const aEnd = (c) => c.timelineStartSec + ((c.sourceOutSec ?? 0) - (c.sourceInSec ?? 0));
  check("E1", "Alt+drag on the A|B edge rolls the cut: A ends and B starts 0.5 s later, together",
    Math.abs(aEnd(afterRoll[0]) - (aEnd(beforeRoll[0]) + 0.5)) < 0.05 && Math.abs(afterRoll[1].timelineStartSec - aEnd(afterRoll[0])) < 0.01 && afterRoll[2].timelineStartSec === beforeRoll[2].timelineStartSec,
    { beforeRoll, afterRoll });

  // ---- E2: a dissolve A → B -----------------------------------------------------------------------------------------
  await clipByLabel(page, "Shot 0200A · T1").click({ position: { x: 12, y: 20 } });
  await page.locator(".prod-tl-dissolve").selectOption("0.5");
  await sleep(1500);
  const tr = savedDoc().timeline?.transitions ?? [];
  check("E2", "a 0.5 s dissolve goes on the cut from A to B", tr.length === 1 && tr[0].outgoingClipId === afterRoll[0].id && tr[0].incomingClipId === afterRoll[1].id && tr[0].durationSec === 0.5, tr);
  await shoot(page, "07-roll-and-dissolve.png");

  // ---- E3/E4: delete B, undo ------------------------------------------------------------------------------------------
  // Click B in its middle: its left end is the dissolve's zone, where a click removes the dissolve.
  await clipByLabel(page, "Shot 0200B · T2").click();
  await tlButton(page, "Delete selected").click();
  await until(async () => savedShotClips().length === 2, 5000);
  l = await labels(page);
  check("E3", "deleting B leaves A and C (still lettered, two segments)", savedShotClips().map((c) => c.srcRel).join("|") === [T1, T3].join("|") && JSON.stringify(l.map((x) => x.label)) === JSON.stringify(["Shot 0100", "Shot 0200A · T1", "Shot 0200B · T3", "Shot 0300"]), l);
  await shoot(page, "08-deleted-b.png");
  await tlButton(page, "Undo").click();
  await until(async () => savedShotClips().length === 3, 5000);
  const restored = savedShotClips();
  check("E4", "one undo brings B back with its take, place and the dissolve",
    restored.map((c) => c.srcRel).join("|") === [T1, T2, T3].join("|") && restored[1].pinned === true && Math.abs(restored[1].timelineStartSec - afterRoll[1].timelineStartSec) < 0.01 && (savedDoc().timeline?.transitions ?? []).length === 1, restored);
  await sleep(800);
  await shoot(page, "09-undo-restores-b.png");

  // ---- D1: a pinned take can't be deleted ---------------------------------------------------------------------------
  await goStep(page, "Storyboard");
  await openGraph(page, "0200");
  await tile(page, "T3").click({ button: "right" });
  await menuItem(page, "Delete generation").click();
  const refused = await until(async () => /in use as a pinned animatic segment \(Shot 0200C\)/.test(await hint(page)), 5000);
  check("D1", "deleting T3 is refused: a pinned segment plays it", refused && fs.existsSync(path.join(folder, T3)) && savedDoc().scenes[0].shots[1].graphVideoNodes[0].gens.length === 3, await hint(page));
  await shoot(page, "10-delete-refused.png");
  await closeGraph(page);

  // ---- X1: the export package -----------------------------------------------------------------------------------------
  await goStep(page, "Assembly");
  await page.locator("button", { hasText: /^Build package$/ }).click();
  const assemblyDir = path.join(folder, "out", "assembly");
  const manifest = path.join(assemblyDir, "MANIFEST.md");
  const built = await until(() => fs.existsSync(manifest), 60000);
  const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)])) : []);
  const files = walk(assemblyDir).map((f) => path.relative(assemblyDir, f).replace(/\\/g, "/"));
  report.exportFiles = files;
  const same = (rel, take) => fs.existsSync(path.join(assemblyDir, rel)) && fs.readFileSync(path.join(assemblyDir, rel)).equals(fs.readFileSync(path.join(folder, take)));
  check("X1", "the package holds one file per take, each the take byte for byte",
    built && same("media/clips/0200A.mp4", T1) && same("media/clips/0200B.mp4", T2) && same("media/clips/0200C.mp4", T3), files);
  const edlText = fs.existsSync(path.join(assemblyDir, "Assembly.edl")) ? fs.readFileSync(path.join(assemblyDir, "Assembly.edl"), "utf8") : "";
  report.edl = edlText;
  const reels = [...edlText.matchAll(/^\d{3}\s+(\S+)\s+V/gm)].map((m) => m[1]);
  check("X1b", "the EDL names each segment's own clip and reel, in cut order, with the A→B dissolve",
    ["clips/0200A.mp4", "clips/0200B.mp4", "clips/0200C.mp4"].every((n) => edlText.includes(n)) && edlText.indexOf("0200A.mp4") < edlText.indexOf("0200B.mp4") && edlText.indexOf("0200B.mp4") < edlText.indexOf("0200C.mp4") &&
      ["SH0200A", "SH0200B", "SH0200C"].every((r) => reels.includes(r)) && /^\d{3}\s+SH0200B\s+V\s+D\s+\d+/m.test(edlText), edlText);
  await shoot(page, "11-assembly.png");
  await quit(run);
  run = null;

  // ---- R1: after a restart -------------------------------------------------------------------------------------------
  run = await launch();
  page = run.page;
  await goStep(page, "Animatic");
  await page.locator(".prod-tl-editor").waitFor({ timeout: 10000 });
  await sleep(1500);
  l = await labels(page);
  report.labelsAfterRestart = l;
  check("R1", "after a restart the segments, pins and labels are as they were",
    JSON.stringify(l.map((x) => [x.label, x.pin])) === JSON.stringify([["Shot 0100", false], ["Shot 0200A · T1", false], ["Shot 0200B · T2", true], ["Shot 0200C · T3", true], ["Shot 0300", false]]), l);
  await shoot(page, "12-after-restart.png");

  // ---- F1: Refresh from Storyboard on a cut that matches -----------------------------------------------------------
  await openRefresh(page);
  check("F1", "with the cut matching the storyboard, Refresh reads Up to date, with nothing to apply",
    (await refreshStatus(page)) === "Up to date: the animatic already follows the storyboard." && (await applyButton(page).isDisabled()), await refreshRows(page));
  await shoot(page, "13-refresh-up-to-date.png");
  await page.keyboard.press("Escape");
  await sleep(400);

  // The storyboard changes through its own calls (what the storyboard's drag, delete and + do): 0300 moves before
  // 0100, then 0100 is deleted (its board folder moves to boards/outdated/), then a new shot lands at the end.
  await goStep(page, "Script");
  report.storyboardOps = await page.evaluate(async (id) => {
    const c = window.cascade;
    await c.reorderShot(id, "s3", "s1");
    await c.deleteShot(id, "s1");
    const p = await c.insertShot(id, 1, 2, "s4");
    return p.scenes.flatMap((sc) => sc.shots.map((s) => [s.id, s.number]));
  }, PROD);
  await quit(run);
  run = null;

  // The cut gets a voiceover bed (as Import audio would place it), so we can see Refresh leave it alone.
  {
    const doc = savedDoc();
    doc.timeline.tracks.push({ id: "trk-vo", kind: "audio", name: "Voiceover" });
    doc.timeline.clips.push({ id: "clp-vo", trackId: "trk-vo", sourceKind: "audio", srcRel: VO, sourceInSec: 0, sourceOutSec: 9, timelineStartSec: 0, role: "voiceover" });
    fs.writeFileSync(docFile, JSON.stringify(doc));
  }

  // ---- F2: the preview ---------------------------------------------------------------------------------------------
  run = await launch();
  page = run.page;
  await goStep(page, "Animatic");
  await page.locator(".prod-tl-editor").waitFor({ timeout: 10000 });
  await sleep(2500);
  const before = savedDoc().timeline;
  report.cutBeforeRefresh = v1Summary(before);
  await openRefresh(page);
  const rows = await refreshRows(page);
  report.refreshRows = rows;
  const goneRow = rows.find((r) => r.id === "gone:shot:s1");
  check("F2", "Refresh lists the move (0200's 3 segments together), the new shot, and the deleted shot (default: remove)",
    rows.some((r) => r.kind === "moved" && /3 segments/.test(r.text)) && rows.some((r) => r.kind === "added" && r.id === "added:shot:s4") &&
      goneRow?.choice === "remove" && /was deleted: 1 segment$/.test(goneRow.text) && (await inWindow(page, ".prod-tl-refresh")), rows);
  await shoot(page, "14-refresh-preview.png");

  // ---- F3: keep the deleted shot as a loose clip, apply ------------------------------------------------------------
  await page.locator('.prod-tl-refresh-row[data-change-id="gone:shot:s1"] select').selectOption("keep");
  await sleep(300);
  await applyButton(page).click();
  const beforeJson = JSON.stringify(before);
  await until(() => JSON.stringify(savedDoc().timeline) !== beforeJson);
  await sleep(1000);
  const after = savedDoc().timeline;
  report.cutAfterRefresh = v1Summary(after);
  const v1After = v1Clips(after);
  const loose = v1After[0];
  const group = (t) => v1Clips(t).filter((c) => c.shotId === "s2");
  const shape = (list) => list.map((c, i) => [c.srcRel, !!c.pinned, +(c.timelineStartSec - list[0].timelineStartSec).toFixed(4), i]);
  const voOf = (t) => JSON.stringify(t.clips.find((c) => c.id === "clp-vo"));
  check("F3", "Apply: the loose clip keeps its archived frame, 0200's group moves whole (takes, pins, spacing, dissolve), a slate for the new shot, the VO stays",
    JSON.stringify(v1After.map((c) => c.shotId ?? "loose")) === JSON.stringify(["loose", "s3", "s2", "s2", "s2", "s4"]) &&
      / \(deleted\)$/.test(loose.name ?? "") && loose.srcRel?.startsWith("boards/outdated/") && fs.existsSync(path.join(folder, loose.srcRel)) &&
      JSON.stringify(shape(group(after))) === JSON.stringify(shape(group(before))) &&
      JSON.stringify(after.transitions) === JSON.stringify(before.transitions) &&
      v1After[5].sourceKind === "blank" && voOf(after) === voOf(before) && voOf(after) !== undefined,
    { after: report.cutAfterRefresh, transitions: after.transitions });
  await shoot(page, "15-after-refresh.png");

  // ---- F4/F5: one undo, redo, and Up to date ------------------------------------------------------------------------
  const afterJson = JSON.stringify(after);
  await tlButton(page, "Undo").click();
  const undone = await until(() => JSON.stringify(savedDoc().timeline) === beforeJson);
  await tlButton(page, "Redo").click();
  const redone = await until(() => JSON.stringify(savedDoc().timeline) === afterJson);
  check("F4", "one undo restores the cut exactly; redo brings the refresh back", undone && redone, v1Summary(savedDoc().timeline));
  await sleep(800);
  await openRefresh(page);
  check("F5", "a second Refresh reads Up to date", (await refreshStatus(page)) === "Up to date: the animatic already follows the storyboard.", await refreshRows(page));
  await shoot(page, "16-refresh-again.png");
  await page.keyboard.press("Escape");

  // ---- X2: the package after the refresh ---------------------------------------------------------------------------
  const numbers = Object.fromEntries(savedDoc().scenes.flatMap((sc) => sc.shots.map((s) => [s.id, s.number])));
  report.numbersAfterRefresh = numbers;
  for (const f of ["MANIFEST.md", "Assembly.edl"]) fs.rmSync(path.join(folder, "out", "assembly", f), { force: true });
  await goStep(page, "Assembly");
  await page.locator("button", { hasText: /^Build package$/ }).click();
  const rebuilt = await until(() => fs.existsSync(path.join(folder, "out", "assembly", "MANIFEST.md")), 60000);
  const edl2 = fs.existsSync(path.join(folder, "out", "assembly", "Assembly.edl")) ? fs.readFileSync(path.join(folder, "out", "assembly", "Assembly.edl"), "utf8") : "";
  report.edlAfterRefresh = edl2;
  const order = [`shots/${numbers.s3}.`, `clips/${numbers.s2}A.mp4`, `clips/${numbers.s2}B.mp4`, `clips/${numbers.s2}C.mp4`].map((n) => edl2.indexOf(n));
  check("X2", "the package built after the refresh plays the moved shot, then 0200's three segments in order",
    rebuilt && order.every((i) => i >= 0) && order.every((i, k) => k === 0 || order[k - 1] < i), { order, numbers });
  await quit(run);
  run = null;
} catch (e) {
  check("run", "the check ran to its end", false, String(e?.stack ?? e).slice(0, 800));
  if (run) await shoot(run.page, "zz-failure.png").catch(() => {});
} finally {
  if (run) await quit(run).catch(() => {});
}

for (const p of [...new Set(problems)]) console.log(`PROBLEM ${p}`);
report.results = results;
report.problems = [...new Set(problems)];
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(outDir);
if (!has("--keep")) for (const d of [userData, folder]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.filter((r) => r.ok).length} passed, ${failed} failed, ${report.problems.length} problem(s) logged`);
process.exit(failed || report.problems.length ? 1 : 0);

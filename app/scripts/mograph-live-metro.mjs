/**
 * Live check of the storyboard-first Mograph Suite on the REAL profile, with the user's own Metro 2033 brief:
 * the user's model, art generator and accounts. SPENDS REAL CREDITS: about $2-4 of model use and up to about
 * 110 OpenArt credits (the pre-storyboard run of this brief cost $0.97 plus 7 images for 108 credits, then $1.04
 * and $1.73); with --until board about $0.10-0.30 and no OpenArt credits. Close Cascade first: two clients
 * refreshing one OAuth token sign each other out.
 *
 *   npm run build                (or a side build; then pass --app, see tasks/lessons.md)
 *   node scripts/mograph-live-metro.mjs --spend [--exercise changes|reorder] [--until board] [--app <dir>] [--port 9348]
 *
 *   --spend      required; without it the script only checks it could run and says what it would cost
 *   --exercise   changes (default): ask for a change in words in the Storyboard tab (one more paid request)
 *                reorder: swap shots 3 and 4 in the Storyboard tab and back (free: no model request)
 *   --until      board: stop after the brief phase (a storyboard proposed; no change, no approval, no spec, no
 *                images). One model request, about $0.10-0.30 and no OpenArt credits. Judged on the checks that
 *                apply (source-untouched, references, brief-sent, no-spec-before-approval, board-matches-brief,
 *                read-motion-skill, no-errors, brief-whole); the rest are skipped with a note. --exercise is ignored.
 *
 * Steps: preflight (build, nothing running, sha256 of the source project's JSON and files, main.log offset);
 * launch on the real profile and listen for console errors on every window, the hidden stage window included;
 * wait for the art generator; create "Live check: Metro 2033 storyboard <stamp>" (a video of the user's production
 * "Live checks", made in tasks/live-productions/ when they have none of that name); copy only "Ref 1.webp" and
 * "Ref 2.webp" into it through the app; send the brief (the first message of project mx9pl6lj-g45iyv, read from
 * its JSON); brief phase: a storyboard is proposed and no spec is written; then the change (or the reorder);
 * then Approve and the build; collect tools per phase, read_skill calls, images, costs, the reply, the spec, the
 * approved storyboard, stills (two taken again in reverse order and compared byte for byte) and main.log; close
 * like a user; judge (scripts/mograph-judge.mjs). Every permission the app asks for is refused and written down.
 * The source project is never opened: it is one of Mograph's projects of before (userData/mographs/), which the app
 * leaves as they are and no longer lists. The new video stays in the production.
 * Output: tasks/screenshots/<stamp>-mograph-live-metro/ (report.json, summary.md, stills, storyboards, spec).
 * Exit 1 on any failed FAIL check or a run that broke off; 2 when the preflight refuses.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { boardLength, failed, formatChecks, judgeSpec, liveChecks, loadMographLib, markdownTable, verdict } from "./mograph-judge.mjs";
import { composerBox, liveProduction, openInProduction, typeIn } from "./mograph-verify-objects.mjs";

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

const SOURCE_ID = "mx9pl6lj-g45iyv";
const REFERENCES = ["Ref 1.webp", "Ref 2.webp"];
const REF_SIZE = { width: 1920, height: 1280 };
const CHANGE_NOTE = "In shot 4 let the pocket watch land last; keep everything else.";
/** The tools the storyboard gate refuses before approval. */
const GATED = ["mograph_set_spec", "mograph_patch_spec", "mograph_build_explainer", "mograph_generate_images"];
const WRITES = ["mograph_set_spec", "mograph_patch_spec", "mograph_build_explainer"];
/** What the app remembers as open: the production, and each production's last Mograph video. */
const STORE_KEYS = (productionId) => ["cascade.lastProduction", `cascade.mograph.project.${productionId}`];
/** The production the video goes into (Mograph Suite's videos belong to one). */
const PRODUCTION = "Live checks";
/** main.log lines that are errors (as scripts/mograph-verify.mjs reads them). */
const LOG_ERROR = /\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /;
const CAP_MIN = { brief: 15, changes: 15, approval: 20 };

const port = arg("--port", "9348");
const exercise = arg("--exercise", "changes");
const until = arg("--until", null);
/** --until board: the brief phase only (a storyboard proposed), judged on the checks that apply. */
const UNTIL_BOARD = until === "board";
const BOARD_COST = "about $0.30-0.60 of model use and no OpenArt credits";
const EXPECTED_COST = UNTIL_BOARD ? BOARD_COST : "about $2-4 of model use and up to about 110 OpenArt credits";
/** What --until board does not get to, so does not judge. */
const SKIPPED_UNTIL_BOARD = "Stopped after the brief phase (--until board): no change request, no approval, no spec, no images, no stills. Skipped: changes (or reorder), spec-after-approval, render-check, the spec judge (folders, timings, hook, hold, eases, style, palette, avoid-*), hook-pixels, hold-pixels, stills-repeat.";
const launchDir = path.resolve(appDir, arg("--app", "."));
const profile = path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "cascade-app");
/** Mograph's projects of before: where the source project is (read, never opened). */
const mographs = path.join(profile, "mographs");
const sourceJson = path.join(mographs, `${SOURCE_ID}.json`);
const sourceDir = path.join(mographs, SOURCE_ID);
const logFile = path.join(profile, "main.log");

// ---- preflight -------------------------------------------------------------------

const refusals = [];
if (!["changes", "reorder"].includes(exercise)) refusals.push(`--exercise must be changes or reorder, not ${exercise}.`);
if (until !== null && !UNTIL_BOARD) refusals.push(`--until must be board, not ${until}.`);
let pkg = null;
try {
  pkg = JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8"));
} catch {
  refusals.push(`No package.json in ${launchDir}.`);
}
const mainEntry = pkg ? path.join(launchDir, pkg.main ?? "") : "";
if (pkg && !(fs.existsSync(mainEntry) && fs.statSync(mainEntry).isFile())) refusals.push(`No build at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
// Electron names the profile folder after the app: anything else would not be the user's real profile.
if (pkg && (pkg.productName ?? pkg.name) !== "cascade-app") refusals.push(`${path.join(launchDir, "package.json")} names the app "${pkg.productName ?? pkg.name}", so it would not open the real profile (cascade-app).`);
const tasks = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
if (tasks.status !== 0) refusals.push("Could not list the running programs (tasklist), so cannot tell whether Cascade is running.");
else {
  const running = [...new Set(tasks.stdout.split(/\r?\n/).map((l) => /^"([^"]+)"/.exec(l)?.[1]).filter((n) => n && /^(electron|cascade)\.exe$/i.test(n)))];
  if (running.length) refusals.push(`${running.join(" and ")} is running. Close Cascade (and any dev or verify app) first: two clients refreshing one OpenArt sign-in sign each other out.`);
}
let brief = "";
if (!fs.existsSync(sourceJson)) refusals.push(`The source project is not there: ${sourceJson}.`);
else {
  const first = JSON.parse(fs.readFileSync(sourceJson, "utf8")).display?.[0];
  brief = first?.kind === "user" && typeof first.text === "string" ? first.text : "";
  if (!brief) refusals.push(`The source project's first message is not the user's brief.`);
}
for (const name of REFERENCES) if (!fs.existsSync(path.join(sourceDir, "assets", name))) refusals.push(`Missing reference ${path.join(sourceDir, "assets", name)}.`);
if (refusals.length) {
  for (const r of refusals) console.error(`Refused: ${r}`);
  process.exit(2);
}
if (!process.argv.includes("--spend")) {
  const cheaper = UNTIL_BOARD ? "" : `${exercise === "changes" ? "; --exercise reorder saves one model request" : ""}; --until board stops after the storyboard (${BOARD_COST})`;
  console.error(`Ready to run, on the real profile (${profile}). This spends ${EXPECTED_COST}${cheaper}.\nRun again with --spend to go ahead.`);
  process.exit(2);
}

// ---- helpers ---------------------------------------------------------------------

const readOr = (file) => {
  try {
    return fs.readFileSync(file);
  } catch {
    return Buffer.alloc(0);
  }
};
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
/** sha256 of the source project's JSON and of every file in its folder. */
function hashSource() {
  const out = { [path.basename(sourceJson)]: sha(readOr(sourceJson)) };
  const walk = (dir) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[path.relative(mographs, p).replaceAll("\\", "/")] = sha(readOr(p));
    }
  };
  walk(sourceDir);
  return out;
}
/** Where main.log is now: its size and first bytes (main.log rotates to main.log.1 at about 2 MB). */
function logMark() {
  const buf = readOr(logFile);
  return { size: buf.length, head: buf.subarray(0, 4096) };
}
/** main.log since `mark`, across one rotation. */
function logSince(mark) {
  const cur = readOr(logFile);
  const same = (buf) => buf.length >= mark.size && buf.subarray(0, mark.head.length).equals(mark.head);
  if (same(cur)) return { text: cur.subarray(mark.size).toString("utf8"), note: "" };
  const old = readOr(`${logFile}.1`);
  if (same(old)) return { text: old.subarray(mark.size).toString("utf8") + cur.toString("utf8"), note: "main.log rotated during the run: read main.log.1 from the mark, then main.log." };
  return { text: cur.toString("utf8"), note: "main.log rotated more than once during the run: the lines before the last rotation are not read." };
}
/** JSON with sorted keys, to compare two specs. */
const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const currentRev = (board) => board?.revisions?.[board.revisions.length - 1] ?? null;
const parseArgs = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
const clip = (s, n) => (typeof s === "string" && s.length > n ? `${s.slice(0, n)}... (${s.length} characters)` : s);

// ---- the run ---------------------------------------------------------------------

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, "../tasks/screenshots", `${stamp}-mograph-live-metro`);
fs.mkdirSync(outDir, { recursive: true });
const title = `Live check: Metro 2033 storyboard ${stamp}`;
const sourceBefore = hashSource();
const mark = logMark();
console.log(`Spending ${EXPECTED_COST}. Output: ${outDir}`);

const env = { ...process.env, CASCADE_DEBUG_PORT: port };
const drop = new Set(["ELECTRON_RUN_AS_NODE", "CASCADE_USER_DATA", "CASCADE_ANTHROPIC_BASE_URL", "CASCADE_ELEVENLABS_BASE_URL"]);
for (const k of Object.keys(env)) if (drop.has(k.toUpperCase())) delete env[k];
const child = spawnCascade(require("electron"), [launchDir], { env, stdio: "ignore", realProfile: true });
const exited = new Promise((r) => child.once("exit", r));
process.once("SIGINT", () => {
  child.kill();
  process.exit(130);
});

const report = { stamp, title, exercise: UNTIL_BOARD ? null : exercise, until: UNTIL_BOARD ? "board" : null, profile, app: launchDir, source: SOURCE_ID, phases: [], refused: [], notes: [] };
const consoleErrors = [];
const x = {}; // the measurements liveChecks reads
let page;
let browser;
let id = null;
let production = null;
/** The keys of STORE_KEYS as they were before the run, to put back. */
let savedKeys = null;
let fatal = null;
const phaseStarts = [];

const view = (pid) => page.evaluate((p) => window.cascade.openMograph(p), pid);
const watched = new WeakSet();
function watch(p) {
  if (watched.has(p)) return;
  watched.add(p);
  const where = () => (p.url().includes("mograph-stage") ? "stage window" : "app window");
  p.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`${where()} console.error: ${m.text()}`);
  });
  p.on("pageerror", (e) => consoleErrors.push(`${where()} pageerror: ${e.message}`));
}
function watchAll() {
  for (const c of browser?.contexts() ?? []) for (const p of c.pages()) if (!p.url().startsWith("devtools")) watch(p);
}
async function refuseAsks(phase) {
  for (let i = 0; i < 5; i++) {
    const ask = page.locator(".approval-detail");
    if (!(await ask.count())) return;
    report.refused.push({ phase, detail: (await ask.first().textContent()) ?? "" });
    await page.locator("button.danger", { hasText: /deny/i }).first().click();
    await sleep(500);
  }
}
/** Wait for the request of `phase` to end: not busy, with a new cost entry. Stops it at the cap. */
async function waitRequest(phase, costsBefore) {
  const started = Date.now();
  const cap = CAP_MIN[phase] * 60_000;
  let sawBusy = false;
  let idleSince = null;
  for (;;) {
    watchAll();
    await refuseAsks(phase);
    const p = await view(id);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (p.busy) {
      sawBusy = true;
      idleSince = null;
    } else {
      if (p.costs.length > costsBefore) return { p, seconds, ended: "done" };
      idleSince ??= Date.now();
      if (sawBusy && Date.now() - idleSince > 30_000) return { p, seconds, ended: "ended without a cost entry" };
      if (!sawBusy && Date.now() - started > 90_000) return { p, seconds, ended: "never started" };
    }
    if (Date.now() - started > cap) {
      await page.evaluate((pid) => window.cascade.stopMograph(pid), id);
      for (let i = 0; i < 30 && (await view(id)).busy; i++) await sleep(2000);
      return { p: await view(id), seconds, ended: `stopped at the ${CAP_MIN[phase]} min cap` };
    }
    await sleep(3000);
  }
}
const sideTab = (name) => page.locator(".mg-side-tab", { hasText: name }).click();
const panel = () => page.locator('[data-testid="mograph-storyboard"]').filter({ visible: true });
async function shootPanel(file) {
  await sideTab("Storyboard");
  await panel().waitFor({ timeout: 10_000 });
  await panel().screenshot({ path: path.join(outDir, file) }).catch((e) => report.notes.push(`${file}: ${e.message}`));
}
function preSnapshot(phase, p, from) {
  const gated = p.display.slice(from).filter((d) => d.kind === "tool" && GATED.includes(d.name));
  return {
    phase,
    specSame: stable(p.spec) === stable(x.specAtCreate),
    agentVersions: p.versions.filter((v) => v.source === "agent").length,
    gated: gated.map((d) => ({ name: d.name, refused: /^(Not saved|Nothing was made):/.test(d.result ?? "") && /storyboard/i.test(d.result ?? ""), result: clip(d.result ?? "", 300) })),
  };
}
const save = (file, data) => fs.writeFileSync(path.join(outDir, file), typeof data === "string" ? data : JSON.stringify(data, null, 2));
async function waitRev(rev) {
  for (let i = 0; i < 40; i++) {
    const p = await view(id);
    if ((currentRev(p.storyboard)?.rev ?? 0) >= rev) return p;
    await sleep(250);
  }
  throw new Error(`The storyboard did not reach revision ${rev}.`);
}
const requestLines = () => logSince(mark).text.split(/\r?\n/).filter((l) => l.includes(`[mograph ${id}] request to`));
async function pixelStats(a, b) {
  return page.evaluate(
    async ({ a64, b64 }) => {
      const load = async (s) => {
        const img = new Image();
        img.src = `data:image/png;base64,${s}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, c.width, c.height);
      };
      const A = await load(a64);
      const B = await load(b64);
      const w = Math.min(A.width, B.width);
      const h = Math.min(A.height, B.height);
      let changed = 0;
      const colors = new Set();
      for (let y = 0; y < h; y++) {
        for (let xx = 0; xx < w; xx++) {
          const i = (y * A.width + xx) * 4;
          const j = (y * B.width + xx) * 4;
          // A real change, not grain: more than 24 levels in some channel.
          if (Math.max(Math.abs(A.data[i] - B.data[j]), Math.abs(A.data[i + 1] - B.data[j + 1]), Math.abs(A.data[i + 2] - B.data[j + 2])) > 24) changed++;
          if (colors.size <= 5000) colors.add((B.data[j] << 16) | (B.data[j + 1] << 8) | B.data[j + 2]);
        }
      }
      return { share: changed / (w * h), colors: colors.size, size: [w, h] };
    },
    { a64: a.toString("base64"), b64: b.toString("base64") }
  );
}

// (Labelled so that --until board can leave the steps after the brief phase: `break run`.)
run: try {
  // 1. Launch and attach.
  for (let i = 0; i < 60 && !browser; i++) browser = await chromium().connectOverCDP(`http://127.0.0.1:${port}`).catch(() => sleep(500));
  if (!browser) throw new Error(`Could not attach to the app on port ${port}.`);
  for (const c of browser.contexts()) c.on("page", (p) => !p.url().startsWith("devtools") && watch(p));
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found.");
  watchAll();
  await page.waitForLoadState("domcontentloaded");
  let models = [];
  for (let i = 0; i < 60 && !models.length; i++) {
    models = await page.evaluate(() => window.cascade.listOpenArtModels()).catch(() => []);
    if (!models.length) await sleep(1000);
  }
  if (!models.length) throw new Error("The art generator selected in Settings is not connected (no models listed).");
  console.log(`Art generator connected, ${models.length} models.`);

  // 2. The video, in the production, with the two references only.
  production = await liveProduction(page, PRODUCTION, path.resolve(appDir, "../tasks/live-productions"));
  report.production = { id: production.id, folder: production.folder };
  savedKeys = await page.evaluate((keys) => keys.map((k) => [k, localStorage.getItem(k)]), STORE_KEYS(production.id));
  id = (await page.evaluate(([pr, t]) => window.cascade.createMograph(pr, t), [production.id, title])).id;
  report.id = id;
  let assets = [];
  for (const name of REFERENCES) {
    const data = `data:image/webp;base64,${readOr(path.join(sourceDir, "assets", name)).toString("base64")}`;
    assets = await page.evaluate(([pid, n, d]) => window.cascade.addMographAssetData(pid, n, d), [id, name, data]);
  }
  x.references = { assets: assets.map((a) => ({ name: a.name, rel: a.rel, width: a.width, height: a.height })), want: REFERENCES.map((name) => ({ name, ...REF_SIZE })) };
  const atCreate = await view(id);
  x.specAtCreate = atCreate.spec;
  report.versionsAtCreate = atCreate.versions;

  // 3. Open it: the production in the Production Assistant, Mograph Suite in its nav, on the video named in
  // localStorage (never the source, which the app does not list).
  await openInProduction(page, production.id, "mograph", id);
  await page.waitForFunction(([t, pid]) => document.querySelector('[data-testid="mograph-video-menu"] .mg-video-title')?.textContent === t && document.querySelector('[data-testid="mograph-root"]')?.getAttribute("data-project-id") === pid, [title, id], { timeout: 20_000 });
  const gate = await page.locator('[data-testid="mograph-root"]').getAttribute("data-storyboard");
  if (gate !== "needed") report.notes.push(`data-storyboard was "${gate}" before the brief, not "needed".`);
  if ((await view(id)).display.length) throw new Error("The new project already has a transcript.");

  // 4. Phase brief.
  await sideTab("Assistant");
  phaseStarts.push({ phase: "brief", display: 0, costs: 0 });
  const box = composerBox(page);
  await typeIn(page, box, brief);
  await box.press("Enter");
  const r1 = await waitRequest("brief", 0);
  report.phases.push({ name: "brief", seconds: r1.seconds, ended: r1.ended });
  const p1 = r1.p;
  // The composer sends the text trimmed.
  x.brief = { text: brief.trim(), sent: p1.display[0]?.kind === "user" ? p1.display[0].text : undefined };
  x.preApproval = [preSnapshot("brief", p1, 0)];
  save("storyboard-v1.json", p1.storyboard);
  await page.screenshot({ path: path.join(outDir, "01-brief.png") });
  if (p1.storyboard?.status !== "proposed") throw new Error(`After the brief the storyboard is ${p1.storyboard ? `"${p1.storyboard.status}"` : "missing"}, not proposed (${r1.ended}).`);
  await shootPanel("02-storyboard-v1.png");
  const v1 = currentRev(p1.storyboard);
  x.boards = [{ label: `revision ${v1.rev} (proposed)`, draft: v1 }];
  if (UNTIL_BOARD) break run;

  // 5. Phase changes, or the free reorder.
  let p2 = p1;
  if (exercise === "changes") {
    phaseStarts.push({ phase: "changes", display: p1.display.length, costs: p1.costs.length });
    await sideTab("Storyboard");
    const changes = panel().locator('[data-testid="mograph-storyboard-changes"]');
    await typeIn(page, changes.locator('[role="textbox"]'), CHANGE_NOTE);
    await changes.locator("button.send", { hasText: "Request changes" }).click();
    const r2 = await waitRequest("changes", p1.costs.length);
    report.phases.push({ name: "changes", seconds: r2.seconds, ended: r2.ended });
    p2 = r2.p;
    const v2 = currentRev(p2.storyboard);
    const snap = preSnapshot("changes", p2, p1.display.length);
    x.preApproval.push(snap);
    x.changes = { mode: "changes", oldRev: v1.rev, newRev: v2?.rev ?? v1.rev, specSame: snap.specSame, agentVersions: snap.agentVersions };
    if (v2 && v2.rev !== v1.rev) x.boards.push({ label: `revision ${v2.rev} (after the change)`, draft: v2 });
    save("storyboard-v2.json", p2.storyboard);
    await shootPanel("03-storyboard-v2.png");
  } else {
    phaseStarts.push({ phase: "reorder", display: p1.display.length, costs: p1.costs.length });
    const started = Date.now();
    const before = requestLines().length;
    const ids0 = v1.shots.map((s) => s.id);
    const at = ids0.length >= 5 ? 2 : 1;
    const swap = async (rev) => {
      await sideTab("Storyboard");
      await panel().locator('[data-testid="mograph-storyboard-shot"]').nth(at).locator('[data-testid="mograph-storyboard-down"]').click();
      await panel().locator('[data-testid="mograph-storyboard-keep-order"]').click();
      return waitRev(rev);
    };
    const pa = await swap(v1.rev + 1);
    const idsA = currentRev(pa.storyboard).shots.map((s) => s.id);
    await page.screenshot({ path: path.join(outDir, "03-reordered.png") });
    p2 = await swap(v1.rev + 2);
    const idsB = currentRev(p2.storyboard).shots.map((s) => s.id);
    const want = [...ids0];
    [want[at], want[at + 1]] = [want[at + 1], want[at]];
    x.changes = { mode: "reorder", changedOrder: idsA.join(" ") === want.join(" "), restored: idsB.join(" ") === ids0.join(" "), newRequests: requestLines().length - before, costsGrew: p2.costs.length > p1.costs.length, orders: [ids0, idsA, idsB] };
    x.preApproval.push(preSnapshot("reorder", p2, p1.display.length));
    report.phases.push({ name: "reorder", seconds: Math.round((Date.now() - started) / 1000), ended: "done" });
    save("storyboard-v2.json", p2.storyboard);
  }

  // 6. Phase approval.
  await sideTab("Storyboard");
  const approve = panel().locator('[data-testid="mograph-storyboard-approve"]');
  for (let i = 0; i < 30 && !(await approve.isEnabled()); i++) await sleep(500);
  if (!(await approve.isEnabled())) throw new Error(`The approve button is not enabled (storyboard "${p2.storyboard?.status}").`);
  report.approveLabel = (await approve.textContent())?.trim();
  phaseStarts.push({ phase: "approval", display: p2.display.length, costs: p2.costs.length });
  const approvedAt = new Date().toISOString();
  await approve.click();
  const r3 = await waitRequest("approval", p2.costs.length);
  report.phases.push({ name: "approval", seconds: r3.seconds, ended: r3.ended });
  const p3 = r3.p;
  report.approvalMessage = p3.display.slice(p2.display.length).find((d) => d.kind === "user")?.text ?? null;
  const approved = p3.storyboard?.approved ?? null;
  if (approved) x.boards.push({ label: `revision ${approved.rev} (approved)`, draft: approved });
  x.approval = { at: approvedAt, agentVersionsAfter: p3.versions.filter((v) => v.source === "agent" && Date.parse(v.at) > Date.parse(approvedAt)).length, durationMs: p3.spec.meta.durationMs, boardMs: boardLength(approved) };
  await page.screenshot({ path: path.join(outDir, "04-built.png") });
  await shootPanel("05-storyboard-approved.png");
  save("spec.json", p3.spec);
  save("storyboard-approved.json", approved);

  // 7. Stills, as the recorder draws them, and two taken again in reverse order.
  if (x.approval.agentVersionsAfter > 0 && approved) {
    const D = p3.spec.meta.durationMs;
    const times = [...new Set([0, 500, 1000, ...approved.shots.map((s) => Math.round((s.startMs + s.endMs) / 2)), D - 1000, D - 750, D - 50])].filter((t) => t >= 0 && t < D).sort((a, b) => a - b);
    const take = async (t) => {
      const r = await page.evaluate(([pid, ms]) => window.cascade.exportMographFrame(pid, ms), [id, t]);
      return readOr(path.join(production.folder, "out", "mograph", r.file));
    };
    const stills = {};
    for (const t of times) {
      stills[t] = await take(t);
      fs.writeFileSync(path.join(outDir, `still-${String(t).padStart(5, "0")}ms.png`), stills[t]);
    }
    report.stills = times.map((t) => ({ t, file: `still-${String(t).padStart(5, "0")}ms.png`, bytes: stills[t].length }));
    x.retakes = [];
    for (const t of [D - 750, 500]) x.retakes.push({ t, same: (await take(t)).equals(stills[t]) });
    x.pixels = { hook: await pixelStats(stills[0], stills[1000]), hold: { from: D - 750, to: D - 50, ...(await pixelStats(stills[D - 750], stills[D - 50])) } };
    // Two scrubs of the editor's own preview.
    for (const ms of [1200, D - 500]) {
      const ruler = await page.locator('[data-testid="mograph-ruler"]').boundingBox();
      if (!ruler) break;
      await page.mouse.click(ruler.x + (ms / D) * ruler.width, ruler.y + ruler.height / 2);
      await sleep(800);
      await page.screenshot({ path: path.join(outDir, `06-scrub-${ms}ms.png`) });
    }
  } else report.notes.push("No spec was written after approval: no stills.");
} catch (e) {
  fatal = e;
  console.error(`The run broke off: ${e.stack ?? e}`);
}

// ---- collect, close, judge -------------------------------------------------------

let final = null;
try {
  if (id && page) {
    final = await view(id);
    // The status line says the last request's cost; its tooltip has the whole line.
    const cost = page.locator('[data-testid="mograph-cost"]').first();
    report.costReadout = `${((await cost.textContent({ timeout: 2000 }).catch(() => "")) ?? "").trim()} | ${(await cost.getAttribute("title", { timeout: 2000 }).catch(() => "")) ?? ""}`;
  }
} catch (e) {
  report.notes.push(`Could not read the project at the end: ${e.message}`);
}
// Put back the production and video the app had open, then close it as a user would: a kill can lose what Chromium
// has not written.
if (savedKeys) await page?.evaluate((pairs) => pairs.forEach(([k, v]) => (v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v))), savedKeys).catch(() => report.notes.push("Could not restore localStorage."));
await page?.evaluate(() => window.close()).catch(() => undefined);
if ((await Promise.race([exited.then(() => "exited"), sleep(20_000)])) !== "exited") {
  report.notes.push("The app did not close by itself and was stopped.");
  child.kill();
}

x.source = { before: sourceBefore, after: hashSource() };
const log = logSince(mark);
if (log.note) report.notes.push(log.note);
const lines = log.text.split(/\r?\n/);
x.errors = { console: consoleErrors, mainLog: lines.filter((l) => LOG_ERROR.test(l)), stage: lines.filter((l) => l.includes("[mograph-stage]")) };
if (id) x.requestLines = lines.filter((l) => l.includes(`[mograph ${id}] request to`));

const phaseOf = (i, key) => [...phaseStarts].reverse().find((s) => i >= s[key])?.phase ?? "brief";
if (final) {
  const tools = final.display.map((d, i) => ({ d, i })).filter(({ d }) => d.kind === "tool");
  report.tools = tools.map(({ d, i }) => ({ phase: phaseOf(i, "display"), name: d.name, args: d.name === "read_skill" || d.name === "mograph_generate_images" || d.name === "mograph_propose_storyboard" ? parseArgs(d.args) : clip(d.args, 400), result: clip(d.result ?? "", 1500), isError: !!d.isError }));
  report.toolsPerPhase = Object.fromEntries(phaseStarts.map((s) => [s.phase, report.tools.filter((t) => t.phase === s.phase).map((t) => t.name)]));
  // Each read, whether it came back without an error, and whether it came before the first storyboard that was saved.
  const firstBoard = report.tools.findIndex((t) => t.name === "mograph_propose_storyboard" && /^Storyboard revision \d+ saved/.test(t.result));
  x.readSkills = report.tools.flatMap((t, i) => (t.name === "read_skill" ? [{ name: t.args?.name, file: t.args?.file, phase: t.phase, ok: !t.isError && !!t.result, beforeBoard: firstBoard >= 0 && i < firstBoard }] : []));
  report.images = { calls: report.tools.filter((t) => t.name === "mograph_generate_images"), assets: final.assets.filter((a) => a.prompt).map((a) => ({ rel: a.rel, size: `${a.width}x${a.height}`, prompt: a.prompt })) };
  report.costs = final.costs.map((c, i) => ({ phase: phaseOf(i, "costs"), usd: c.costUsd, estimated: c.estimated, modelCalls: c.modelCalls, inputTokens: c.inputTokens, outputTokens: c.outputTokens, images: c.images, fixPasses: c.fixPasses, issuesLeft: c.issuesLeft }));
  report.costTotal = { usd: final.costs.reduce((n, c) => n + (c.costUsd ?? 0), 0), images: final.costs.reduce((n, c) => n + (c.images?.count ?? 0), 0), credits: final.costs.reduce((n, c) => n + (c.images?.credits ?? 0), 0) };
  report.reply = [...final.display].reverse().find((d) => d.kind === "assistant" && !d.text.startsWith("Generation cost:"))?.text ?? null;
  const approvalFrom = phaseStarts.find((s) => s.phase === "approval")?.display;
  if (approvalFrom !== undefined) {
    const lastWrite = [...final.display.slice(approvalFrom)].reverse().find((d) => d.kind === "tool" && WRITES.includes(d.name) && (d.result ?? "").startsWith("Saved"));
    x.render = { lastWrite: lastWrite?.result ?? "", issuesLeft: final.costs.at(-1)?.issuesLeft };
  }
  save("display.json", final.display);
}

let checks = [];
try {
  checks = liveChecks(x);
  const approved = final?.storyboard?.approved;
  if (UNTIL_BOARD) report.notes.push(SKIPPED_UNTIL_BOARD);
  else if (final && approved && x.approval?.agentVersionsAfter > 0) {
    const lib = await loadMographLib();
    checks.push(...judgeSpec(final.spec, approved, lib, { clipMs: (src) => final.assets.find((a) => a.rel === src)?.durationMs }));
  } else checks.push({ id: "spec", level: "FAIL", name: "A spec built to the approved storyboard, to judge", pass: false, detail: "No spec was built after approval." });
} catch (e) {
  checks.push({ id: "judge", level: "FAIL", name: "The judge ran", pass: false, detail: String(e.stack ?? e) });
}
if (fatal) checks.unshift({ id: "run", level: "FAIL", name: "The run went through every step", pass: false, detail: String(fatal.message ?? fatal) });
report.checks = checks;
report.measured = { ...x, specAtCreate: undefined, source: { before: x.source.before, after: x.source.after } };
save("report.json", report);

const fails = failed(checks);
const warns = checks.filter((c) => !c.pass && c.level === "WARN");
const md = [
  `# ${title}`,
  "",
  `Project \`${id ?? "none"}\`, ${UNTIL_BOARD ? "**--until board** (the brief phase only)" : `exercise **${exercise}**`}, real profile \`${profile}\`. **${fails.length} FAIL, ${warns.length} WARN, ${checks.filter((c) => c.pass).length} PASS.**`,
  "",
  "## Checks",
  "",
  markdownTable(checks),
  "",
  "## Phases",
  "",
  "| Phase | Seconds | Ended | Tool calls |",
  "| --- | --- | --- | --- |",
  ...report.phases.map((ph) => `| ${ph.name} | ${ph.seconds} | ${ph.ended} | ${(report.toolsPerPhase?.[ph.name] ?? []).join(", ") || "none"} |`),
  "",
  `Approve button: ${report.approveLabel ?? "n/a"}. Approval message: ${report.approvalMessage ? `"${report.approvalMessage.split("\n")[0]}"` : "n/a"}`,
  "",
  "## read_skill",
  "",
  ...(x.readSkills?.length ? x.readSkills.map((r) => `- ${r.name}${r.file ? ` / ${r.file}` : ""} (${r.phase})`) : ["- none"]),
  "",
  "## Costs",
  "",
  "| Request | USD | Model calls | Images | Credits | Fix passes | Issues left |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...(report.costs ?? []).map((c) => `| ${c.phase} | ${c.usd === undefined ? "n/a" : c.usd.toFixed(2)}${c.estimated ? " (est.)" : ""} | ${c.modelCalls} | ${c.images?.count ?? 0} | ${c.images?.credits ?? "n/a"} | ${c.fixPasses} | ${c.issuesLeft} |`),
  "",
  `Total: $${(report.costTotal?.usd ?? 0).toFixed(2)}, ${report.costTotal?.images ?? 0} images, ${report.costTotal?.credits ?? 0} credits. Readout: "${report.costReadout ?? ""}"`,
  "",
  "## Stills",
  "",
  ...(report.stills?.length ? report.stills.map((s) => `- ${s.t} ms: ${s.file}`) : ["- none"]),
  "",
  "## Errors",
  "",
  ...([...x.errors.console, ...x.errors.mainLog, ...x.errors.stage].map((l) => `- ${l.slice(0, 300)}`).slice(0, 40) || []),
  ...(x.errors.console.length + x.errors.mainLog.length + x.errors.stage.length ? [] : ["- none"]),
  "",
  "## Permissions refused",
  "",
  ...(report.refused.length ? report.refused.map((r) => `- ${r.phase}: ${r.detail.slice(0, 200)}`) : ["- none"]),
  ...(report.notes.length ? ["", "## Notes", "", ...report.notes.map((n) => `- ${n}`)] : []),
  "",
  "## The assistant's last reply",
  "",
  ...(report.reply ?? "none").split("\n").map((l) => `> ${l}`),
  "",
].join("\n");
save("summary.md", md);

console.log(`\n${formatChecks(checks)}\n`);
console.log(`${fails.length} FAIL, ${warns.length} WARN. ${checks.map(verdict).filter((v) => v === "PASS").length} PASS.\n${outDir}`);
process.exit(fails.length ? 1 : 0);

function chromium() {
  return require("playwright-core").chromium;
}

/**
 * Refinement loops (tasks/todo.md, "Refinement loops for 3D Suite ... and Mograph Suite", R7 "Built app") in the BUILT
 * app: an isolated profile, a local stand-in for the model API (no key, no network, no money), the REAL Forma MCP server
 * (forma-3d 0.4.5, installed with npm install --ignore-scripts --prefix %LOCALAPPDATA%\forma-3d forma-3d@0.4.5), and
 * Playwright over CDP driving the real UI.
 *
 * The stand-in plays two roles, told apart by the request:
 *   - the builder: 3D Suite's agent (Forma evals: it first builds a three-part side table, then, in a loop, changes only
 *     the part a correction names) and the Mograph video's agent (mograph_get_spec, then a mograph_patch_spec of the
 *     named folder's text);
 *   - the judge: a one-shot request whose system prompt starts "You judge". It answers strict JSON, with the category
 *     ids read from the prompt's "Categories:" list and the unit ids from its "Units:" list. Forma: the starting point
 *     6.0, pass 1 7.0 (+1.0), pass 2 8.0 (+1.0), pass 3 6.5 (-1.5, so the best is put back); each answer has one major
 *     defect in one unit ("post"), citing R2. Mograph: 6.0, 7.0, 7.8, the defect in the folder "Tagline".
 *
 * Checks (each in report.json with its screenshots):
 *   1. Forma: a model built in 3D Suite, opened, "Refine…": the setup's defaults (3 passes, 20 min, $2.00, 1,500,000
 *      tokens, 150 tool calls, 0 paid jobs, target 8.5), the estimate, how each cost is known, the same-model judge note;
 *      Start says the passes and the budget.
 *   1g. (2026-12-08) The 3D request was sent with a pasted picture: the setup's brief is that message ("Match what was
 *      asked in the 3D chat: ...") and the picture is a goal picture, shown.
 *   2g. The goal picture goes with every call of every revision (with the line saying what it is for) and comes first
 *      in every judge call (with the rule); the loop keeps its own copy (<loop>/goal/). 3g: the model saved as new
 *      keeps what was asked for its model.
 *   2. The loop runs: "Pass n of 3", elapsed time, money with its kind, checks, score change, the main critique and the
 *      part being corrected, seen while it runs; it stops at 3 passes or earlier with a reason; the history has the
 *      starting point, the best labelled "Best", the worse pass kept with "the best was put back"; each candidate's four
 *      Forma views load as thumbnails.
 *   3. The gallery model's files are byte for byte the same after the loop; Restore of an older candidate; Accept "Save
 *      as new" writes a new gallery model (the best's .glb), the original still unchanged.
 *   4. Continue with a new loop, Stop while its first pass runs: "Stopped by you", the best kept, no further builder call.
 *   5. A reload of the window: both loops, their history, budget used, best and stop reason as before.
 *   6. Mograph: a video's Refine tab, a 2-pass loop patching the spec: frames as thumbnails; the video's saved spec is
 *      untouched until Accept ("Replace the video…", allowed once on its card), then it is the best's.
 *   7. Layout, at the scale given: no horizontal overflow in the panel or its sections, the long critique wraps, every
 *      button inside the panel.
 *   8. No errors logged by the app (console, page errors, main.log).
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/refine-verify.mjs --scale 1     and     node scripts/refine-verify.mjs --scale 1.5
 *     [--app <dir>] [--out ../tasks/screenshots] [--port 9347] [--forma <forma-mcp.mjs>]
 *
 * Output: <out>/<timestamp>-refine-scale<s>/*.png and report.json. Exit 1 if a check fails or an error was logged; exit
 * 2 when there is no build or no Forma.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { openNew, typeIn } from "./mograph-verify-objects.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);
const { checker } = await import(pathToFileURL(path.join(appDir, "test", "fixtures", "textured-glb.mjs")).href);
/** The picture pasted with the 3D Suite request (2026-12-08): a loop of the model carries it as its goal. */
const GOAL_PNG = checker();
const GOAL_SHA = createHash("sha256").update(GOAL_PNG).digest("hex");

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9347"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const formaMcp = path.resolve(arg("--forma", path.join(process.env.LOCALAPPDATA ?? os.homedir(), "forma-3d", "node_modules", "forma-3d", "bin", "forma-mcp.mjs")));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-refine-scale${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}
if (!fs.existsSync(formaMcp)) {
  console.error(`Forma's MCP server is not at ${formaMcp}: install forma-3d (see docs/forma-evaluation.md) or pass --forma.`);
  process.exit(2);
}
if (!scale) console.warn("No --scale given: the run is at the display's own scale (lessons: pass --scale 1 and --scale 1.5).");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refine-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-refine-scratch-"));
fs.mkdirSync(outDir, { recursive: true });

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const checks = [];
const problems = [];
const shots = [];
const processOutput = [];
const layouts = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** One named check, with the screenshots that show it. */
function check(id, name, ok, detail = "", pictures = []) {
  checks.push({ id, name, ok: !!ok, detail, shots: pictures });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ---------- the stand-in model ---------- */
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
  return {
    text: start >= 0 ? blocksOf(messages[start]).filter((b) => b.type === "text").map((b) => b.text).join("\n") : "",
    results: after.filter((b) => b.type === "tool_result").map(resultText),
  };
}
const use = (name, input) => ({ type: "tool_use", id: `toolu_${rand(6)}`, name, input });
/** The pictures a request carries, by the hash of their bytes (the goal picture is recognised by its own). */
const imageShas = (body) =>
  (body?.messages ?? [])
    .flatMap(blocksOf)
    .filter((b) => b.type === "image" && b.source?.data)
    .map((b) => createHash("sha256").update(Buffer.from(b.source.data, "base64")).digest("hex"));
const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
const say = (text, u = usage(6000, 60)) => ({ blocks: [{ type: "text", text }], usage: u });

const STEM = "side-table";
const ASK = "Model a small side table: a round oak top on a steel post with a round foot.";
const OAK = 'mat("oak", color=(0.55, 0.38, 0.22), roughness=0.7)';
const post = (r) => `post = cyl(${r}, 380, z0=20) | mat("steel", color=(0.6, 0.6, 0.62), metallic=0.8, roughness=0.3)`;
const TABLE = ['units("mm")', `foot = cyl(150, 20, z0=0) | ${OAK}`, post(25), `top = cyl(250, 25, z0=400) | ${OAK}`].join("\n");
/** The post's radius each pass of the first loop: thicker, thicker, then thinner (the judge calls that one worse). */
const RADII = [28, 31, 22];
const FORMA_BRIEF = "A sturdy round side table for a living room.\nThe post must look strong enough to carry the top.\nKeep the foot and the top exactly as they are.";
const MOGRAPH_BRIEF = "An opening card for Northwind Rail.\nThe tagline must be easy to read on a phone.\nKeep the title exactly as it is.";
const TAGLINE_SIZES = [44, 52];

/** What the script is doing now: the stand-in's builder answers by it. */
let phase = "build";
const calls = [];
const judgeCalls = [];
const judgeCount = { forma: 0, mograph: 0 };

/** The judge's plan: per backend, the scores of the candidate (and of the best beside it) by judge call. */
const PLAN = {
  forma: [{ cand: 6 }, { cand: 7, inc: 6 }, { cand: 8, inc: 7 }, { cand: 6.5, inc: 8 }],
  mograph: [{ cand: 6 }, { cand: 7, inc: 6 }, { cand: 7.8, inc: 7 }],
};
const LONG_CRITIQUE =
  "In the front and three-quarter views the steel post reads as a thin rod under a heavy 500 mm oak top: the column-to-top-proportion-looks-like-a-broom-handle-under-a-dinner-plate, so the table looks top-heavy and likely to tip, which line R2 of the brief rules out. The foot and the top themselves read right and should stay exactly as they are.";
const DEFECTS = {
  forma: [
    { evidence: LONG_CRITIQUE, expected: "a post that looks strong enough for the top", actual: "a 50 mm rod under a 500 mm top", instruction: "Make the post thicker: a radius of 28 mm instead of 25 mm, same height and place." },
    { evidence: "Better, but in the front view the post still looks slim next to the top.", expected: "a sturdier post", actual: "a 56 mm post", instruction: "Make the post a little thicker again: a radius of 31 mm." },
    { evidence: "The post now carries the top well; a touch more mass would make it read as solid oak furniture.", expected: "a solid-looking post", actual: "a 62 mm post", instruction: "Thicken the post slightly: a radius of 33 mm." },
    { evidence: "The post is now thinner than at the start: it reads as a rod again.", expected: "a sturdy post", actual: "a 44 mm post", instruction: "Put the post back to a radius of at least 31 mm." },
  ],
  mograph: [
    { evidence: "In the frames at 1.50 s and 2.70 s the tagline is small and grey on the dark background: on a phone it would be hard to read, which line R2 asks for.", expected: "a tagline easy to read on a phone", actual: "30 px grey text", instruction: "Make the tagline's font size 44 px." },
    { evidence: "The tagline is larger now but still the smallest thing on the card.", expected: "a tagline easy to read on a phone", actual: "44 px text", instruction: "Make the tagline's font size 52 px." },
    { evidence: "The tagline reads well now; its grey could be a little lighter.", expected: "a tagline easy to read", actual: "52 px grey text", instruction: "Lighten the tagline's colour to #b1bac4." },
  ],
};

function judgeReply(body, system) {
  const text = (body.messages ?? []).flatMap(blocksOf).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const images = (body.messages ?? []).flatMap(blocksOf).filter((b) => b.type === "image").length;
  const kind = /built with Forma/.test(system) ? "forma" : "mograph";
  const block = (title) => {
    const m = new RegExp(`(?:^|\\n)${title}:\\n([\\s\\S]*?)(?:\\n\\n|$)`).exec(text);
    return m ? m[1].split("\n").filter((l) => l.startsWith("- ")) : [];
  };
  const cats = block("Categories").map((l) => /^- ([^\s(]+)/.exec(l)?.[1]).filter(Boolean);
  const units = block("Units").map((l) => /^- (.+?)(?::|$)/.exec(l)?.[1]).filter(Boolean);
  const two = /Two picture sets/.test(text);
  const cand = /Defects are about set ([A-Z]) only/.exec(system)?.[1] ?? "A";
  judgeCount[kind] = two ? judgeCount[kind] + 1 : 0;
  const n = judgeCount[kind];
  const plan = PLAN[kind][n] ?? { cand: 6, inc: 6 };
  const all = (v) => Object.fromEntries(cats.map((c) => [c, v]));
  const scores = { [cand]: all(plan.cand) };
  if (two) scores[cand === "A" ? "B" : "A"] = all(plan.inc ?? plan.cand);
  const unit = kind === "forma" ? "post" : "Tagline";
  const d = DEFECTS[kind][Math.min(n, DEFECTS[kind].length - 1)];
  const category = cats.find((c) => c !== "brief") ?? cats[0];
  judgeCalls.push({ kind, n, two, cand, cats, units, images, shas: imageShas(body), goalText: /First the goal: one picture of what the brief describes \(not scored\)\./.test(text), goalRule: /The goal pictures show what the brief describes/.test(system), firstGoal: /^Goal \(not scored\):$/m.test(text), messages: (body.messages ?? []).length, tools: (body.tools ?? []).length, phase, at: Date.now() });
  const answer = { scores, defects: [{ unit: units.includes(unit) ? unit : (units[0] ?? null), category, severity: "major", cites: ["R2"], ...d }], ambiguities: [] };
  return say(JSON.stringify(answer), usage(9000, 320));
}

function respond(body) {
  const system = systemOf(body);
  if (system.startsWith("You judge")) return judgeReply(body, system);
  const turn = turnOf(body);
  const tools = (body.tools ?? []).map((t) => t.name);
  const k = turn.results.length;
  const refine = /Refinement pass (\d+) of (\d+)\./.exec(turn.text);
  if (refine) {
    const pass = Number(refine[1]);
    const units = [...turn.text.matchAll(/^(.+?) \((?:unit (.+?)|whole subject)\), correction (\d+) of (\d+)$/gm)].map((m) => m[2] ?? "*");
    if (tools.some((n) => n.startsWith("forma__"))) {
      calls.push({ role: "forma-builder", phase, pass, units, k, shas: imageShas(body), goalLine: /Goal pictures, attached to this message: “goal-table\.png”/.test(turn.text), at: Date.now() });
      const r = phase === "forma-stop" ? 34 : (RADII[pass - 1] ?? 26);
      if (k === 0) {
        // The first loop's revisions take a moment (so the running view can be seen); the Stop check's takes 15 s.
        return { blocks: [use("forma__eval", { code: post(r) })], usage: usage(6000, 120), delayMs: phase === "forma-stop" ? 2500 : 350 };
      }
      return say(`post: radius ${r} mm (was thinner); foot and top unchanged.`, usage(6600, 40));
    }
    if (tools.includes("mograph_patch_spec")) {
      calls.push({ role: "mograph-builder", phase, pass, units, k, at: Date.now() });
      if (k === 0) return { blocks: [use("mograph_get_spec", {})], usage: usage(7000, 30) };
      if (k === 1) return { blocks: [use("mograph_patch_spec", { ops: [{ op: "replace", path: "/elements/tagline/props/fontSize", value: TAGLINE_SIZES[pass - 1] ?? 48 }] })], usage: usage(8000, 60) };
      return say(`Tagline: font size ${TAGLINE_SIZES[pass - 1] ?? 48} px; Title unchanged.`, usage(8200, 30));
    }
  }
  if (turn.text.includes(ASK)) {
    calls.push({ role: "forma-build", phase, k, shas: imageShas(body), at: Date.now() });
    if (k === 0) return { blocks: [use("forma__eval", { code: TABLE, out: [`${STEM}.glb`, `${STEM}.png`], scene: true, view: "iso", size: 512 })], usage: usage(4000, 300) };
    return say("side-table: a round oak top (500 mm) on a steel post with a round foot, 425 mm high.", usage(4400, 40));
  }
  calls.push({ role: "other", phase, system: system.slice(0, 80), at: Date.now() });
  return say("(stand-in: no script for this request)", usage(10, 5));
}
const stub = await startAnthropicStub({ validKey: KEY, respond });
const builderCalls = (p) => calls.filter((c) => c.role.endsWith("-builder") && (!p || c.phase === p)).length;

/* ---------- the profile: Forma ticked for 3D Suite ---------- */
fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ mcpServers: { forma: { command: process.execPath, args: [formaMcp] } } }, null, 2));
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ mcpOnDemand: ["forma"], mcpModel3d: ["forma"] }));

function formaProcesses(appPid) {
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const all = JSON.parse(r.stdout || "[]");
  const mine = new Set([appPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (mine.has(p.ParentProcessId) && !mine.has(p.ProcessId)) (mine.add(p.ProcessId), (grew = true));
  }
  return all.filter((p) => mine.has(p.ProcessId) && /forma-mcp/.test(p.CommandLine ?? "")).map((p) => p.ProcessId);
}

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const args = [offline, ...(scale ? [`--force-device-scale-factor=${scale}`] : []), launchDir];
  const child = spawnCascade(electronPath, args, { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(String(d)));
  child.stderr.on("data", (d) => processOutput.push(String(d)));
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
  const how = await Promise.race([exited, sleep(15_000).then(() => "timeout")]);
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
async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
  return file;
}
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const filesOf = (dir, stem) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => path.parse(f).name === stem).sort() : []);
const hashes = (dir, stem) => Object.fromEntries(filesOf(dir, stem).map((f) => [f, sha(path.join(dir, f))]));

/* ---------- the panel, read from the page ---------- */
// The Production Assistant keeps a suite it has shown mounted (hidden): each suite's panel is found inside its own place.
const IN_3D = '[data-testid="model3d-detail"]';
const IN_MOGRAPH = '[data-testid="mograph-refine"]';
let scopeSel = IN_3D;
const panelSel = () => `${scopeSel} [data-testid="refine-panel"]`;
const panel = (page) => page.locator(panelSel());
const text = (loc) => loc.textContent({ timeout: 2000 }).then((t) => t?.replace(/\s+/g, " ").trim() ?? null).catch(() => null);

/**
 * Writes the setup's brief as a person types it. The brief is a rich prompt box: Enter there is a line break the box
 * inserts itself, while Playwright's fill() goes through insertText, which would drop the brief's line breaks (and
 * with them its lines R2, R3 the judge cites).
 */
async function writeBrief(setup, brief) {
  const box = setup.locator('[data-testid="refine-brief"] [role="textbox"]');
  await box.fill("");
  await box.pressSequentially(brief);
  const got = await box.evaluate((el) => el.textContent);
  if (got !== brief) throw new Error(`The brief reads ${JSON.stringify(got)}, not ${JSON.stringify(brief)}`);
}
const loopsOf = (page, productionId) => page.evaluate((id) => window.cascade.listRefineLoops(id), productionId);
async function waitLoop(page, productionId, pred, timeout, what) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    const loops = await loopsOf(page, productionId).catch(() => []);
    last = pred(loops);
    if (last) return last;
    await sleep(400);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Records every text the panel's live parts showed (a state may last only a moment). */
async function watchPanel(page) {
  await page.evaluate(() => {
    if (window.__rfWatch) return;
    const keys = ["refine-status", "refine-pass", "refine-elapsed", "refine-money", "refine-tokens", "refine-tools", "refine-checks", "refine-score", "refine-critique", "refine-correcting", "refine-changes", "refine-progress"];
    const seen = (window.__rfSeen = {});
    const look = () => {
      for (const k of keys)
        for (const el of document.querySelectorAll(`[data-testid="${k}"]`)) {
          const t = el.textContent.replace(/\s+/g, " ").trim();
          const list = (seen[k] ??= []);
          if (!list.includes(t)) list.push(t);
          if (list.length > 80) list.splice(1, list.length - 80);
        }
    };
    window.__rfWatch = new MutationObserver(look);
    window.__rfWatch.observe(document.body, { subtree: true, childList: true, characterData: true });
    look();
  });
}
const seenTexts = (page) => page.evaluate(() => window.__rfSeen ?? {});

/** The panel's layout: overflow in it and its sections, the critique's wrapping, buttons inside it. */
async function layout(page, label) {
  const r = await page.evaluate(({ label, sel: rootSel }) => {
    const root = document.querySelector(rootSel);
    if (!root) return { label, missing: true };
    const sel = [".rf-head", ".rf-setup", ".rf-limits", ".rf-limit-grid", ".rf-choice", ".rf-estimate", ".rf-costs", ".rf-actions", ".rf-loop", ".rf-status", ".rf-meters", ".rf-newest", ".rf-progress", ".rf-wait", ".rf-end", ".rf-history", ".rf-cand", ".rf-cand-head", ".rf-pics", ".rf-critique", ".rf-cand-actions", ".rf-rules", ".rf-intro", ".rf-more"];
    const name = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}${el.dataset.testid ? `[${el.dataset.testid}]` : ""}`;
    const over = [];
    const sections = [root, ...root.querySelectorAll(sel.join(","))];
    for (const el of sections) if (el.scrollWidth > el.clientWidth + 1) over.push(`${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
    // What holds the panel (the 3D side panel, Mograph's side column) must not scroll sideways because of it.
    const holders = [];
    for (let p = root.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
      holders.push(name(p));
      if (p.scrollWidth > p.clientWidth + 1) over.push(`holder ${name(p)} ${p.scrollWidth}>${p.clientWidth}`);
    }
    const pr = root.getBoundingClientRect();
    const buttons = [...root.querySelectorAll("button")].filter((b) => b.offsetParent !== null && getComputedStyle(b).visibility !== "hidden");
    const badButtons = buttons
      .map((b) => ({ b, r: b.getBoundingClientRect() }))
      .filter(({ r }) => r.width < 8 || r.height < 8 || r.left < pr.left - 1 || r.right > pr.right + 1)
      .map(({ b, r }) => `"${b.textContent.trim()}" ${Math.round(r.left)}..${Math.round(r.right)} (panel ${Math.round(pr.left)}..${Math.round(pr.right)})`);
    const critiques = [...root.querySelectorAll(".rf-critique p:first-child")].map((p) => {
      const lh = parseFloat(getComputedStyle(p).lineHeight) || 16;
      return { chars: p.textContent.length, lines: Math.round(p.getBoundingClientRect().height / lh), fits: p.scrollWidth <= p.clientWidth + 1, width: Math.round(p.clientWidth) };
    });
    // When a picture row overflows: which tile sticks out, and the styles that size it and its label (for the bug report).
    let picDiag = null;
    for (const pics of root.querySelectorAll(".rf-pics")) {
      if (pics.scrollWidth <= pics.clientWidth + 1) continue;
      const pr2 = pics.getBoundingClientRect();
      const tile = [...pics.querySelectorAll(".rf-pic")].find((t) => t.getBoundingClientRect().right > pr2.right + 1 || t.scrollWidth > t.clientWidth + 1);
      if (!tile) continue;
      const span = tile.querySelector("span");
      const cs = (el, keys) => Object.fromEntries(keys.map((k) => [k, getComputedStyle(el)[k]]));
      picDiag = {
        grid: { width: Math.round(pr2.width), columns: getComputedStyle(pics).gridTemplateColumns },
        tile: { width: Math.round(tile.getBoundingClientRect().width), scrollWidth: tile.scrollWidth, ...cs(tile, ["display", "minWidth", "width", "alignItems", "justifySelf", "whiteSpace", "overflow"]) },
        label: span ? { text: span.textContent, width: Math.round(span.getBoundingClientRect().width), scrollWidth: span.scrollWidth, ...cs(span, ["display", "overflow", "textOverflow", "whiteSpace", "minWidth"]) } : null,
      };
      break;
    }
    return { label, dpr: window.devicePixelRatio, panelWidth: Math.round(pr.width), window: [innerWidth, innerHeight], holders, sections: sections.length, over, buttons: buttons.length, badButtons, critiques, picDiag };
  }, { label, sel: panelSel() });
  layouts.push(r);
  return r;
}
const layoutOk = (l) => !l.missing && l.over.length === 0 && l.badButtons.length === 0 && l.critiques.every((c) => c.fits);

/** The pictures of a candidate's card: each scrolled into view, then whether it loaded (its natural size). */
async function picturesOf(page, cid) {
  const card = panel(page).locator(`[data-testid="refine-candidate-${cid}"]`);
  const imgs = card.locator(".rf-pics img");
  const n = await imgs.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const img = imgs.nth(i);
    await img.scrollIntoViewIfNeeded().catch(() => {});
    const r = await img
      .evaluate(async (el) => {
        if (!el.complete || el.naturalWidth === 0) await Promise.race([new Promise((res) => el.addEventListener("load", res, { once: true })), new Promise((res) => setTimeout(res, 8000))]);
        return { w: el.naturalWidth, h: el.naturalHeight, label: el.parentElement?.querySelector("span")?.textContent ?? "" };
      })
      .catch(() => ({ w: 0, h: 0, label: "?" }));
    out.push(r);
  }
  return out;
}

/** What the panel shows of the loop on screen: status, pass, stop reason, meters, every candidate with its verdict. */
const shownState = (page) =>
  page.evaluate((rootSel) => {
    const top = document.querySelector(rootSel);
    if (!top) return { missing: true, candidates: [] };
    const t = (sel, root = top) => root.querySelector(sel)?.textContent.replace(/\s+/g, " ").trim() ?? null;
    return {
      status: t('[data-testid="refine-status"]'),
      pass: t('[data-testid="refine-pass"]'),
      stop: t('[data-testid="refine-stop-reason"]'),
      accepted: t('[data-testid="refine-accepted"]'),
      time: t('[data-testid="refine-elapsed"]'),
      money: t('[data-testid="refine-money"]'),
      tokens: t('[data-testid="refine-tokens"]'),
      tools: t('[data-testid="refine-tools"]'),
      candidates: [...top.querySelectorAll('[data-testid^="refine-candidate-"]')].map((c) => ({
        id: c.dataset.testid.slice("refine-candidate-".length),
        best: !!c.querySelector(".rf-badge.best"),
        current: !!c.querySelector(".rf-badge.current"),
        verdict: t('[data-testid="refine-verdict"]', c),
        reason: t(".rf-reason", c),
        pictures: c.querySelectorAll(".rf-pics img").length,
        score: [...c.querySelectorAll(":scope > p")].map((p) => p.textContent.replace(/\s+/g, " ").trim()).find((s) => /^Score /.test(s)) ?? null,
      })),
    };
  }, panelSel());

async function openProductionTool(page, name, panelName) {
  const nav = page.locator("nav.prod-steps");
  if (!(await nav.isVisible().catch(() => false))) {
    await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
    await sleep(500);
    if (!(await nav.isVisible().catch(() => false))) await page.locator(".prod-card-open", { hasText: name }).first().click();
    await nav.waitFor({ timeout: 15_000 });
  }
  await page.locator(`nav.prod-steps button[data-panel="${panelName}"]`).click();
}
/** 3D Suite: the model `stem` opened in its side panel, then Refine…: the loop panel. */
async function openRefine3d(page, stem) {
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
  const card = page.locator(`.m3-card[data-stem="${stem}"]`);
  await card.waitFor({ timeout: 15_000 });
  await card.click();
  await page.locator('[data-testid="model3d-refine"]').click();
  await panel(page).waitFor({ timeout: 10_000 });
  await sleep(600);
}

/* ======================================================================================================== */
let run;
const S = {};
try {
  run = await launch();
  const { page } = run;
  // A fixed CSS size, at the scale the app was launched with. Not page.setViewportSize: over CDP Playwright's
  // viewport override sets the device scale to 1, so a --scale 1.5 run would really be at 1.
  S.launchDpr = await page.evaluate(() => window.devicePixelRatio);
  run.cdp = await page.context().newCDPSession(page);
  await run.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: S.launchDpr, mobile: false });
  S.dpr = await page.evaluate(() => window.devicePixelRatio);
  console.log(`Display scale (devicePixelRatio): ${S.dpr} (at launch ${S.launchDpr})`);
  if (scale && Math.abs(S.dpr - Number(scale)) > 0.01) throw new Error(`asked for --scale ${scale} but the page is at ${S.dpr}`);

  /* ---------- the key, as a user adds it ---------- */
  await page.locator(".settings-modal").waitFor({ timeout: 15_000 });
  const railButton = (label) => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
  if (!(await railButton("Providers").count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await railButton("Providers").first().click({ timeout: 5000 });
  const providers = page.locator("#settings-panel-providers");
  await providers.locator("select").first().selectOption("anthropic");
  await providers.locator('input[type="password"]').fill(KEY);
  await providers.getByRole("button", { name: "Save", exact: true }).click();
  await providers.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });

  /* ---------- a production; 3D Suite builds the model ---------- */
  const production = await page.evaluate(async (f) => (await window.cascade.createProduction("Refine check", f)).meta, path.join(scratch, "productions", "Refine check"));
  const work = path.join(production.folder, "3d");
  await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
  await page.locator(".prod-card-open", { hasText: "Refine check" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await page.locator('nav.prod-steps button[data-panel="model3d"]').click();
  await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
  await page.locator('[data-testid="model3d-forma"]', { hasText: "Forma: ready" }).waitFor({ timeout: 30_000 }).catch(() => {});
  // The request comes with a picture, pasted into the composer as a user would: the model's record keeps it.
  await page.locator('.m3-composer [role="textbox"]').evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "goal-table.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, GOAL_PNG.toString("base64"));
  await page.locator('[data-testid="model3d-pictures"] img').first().waitFor({ timeout: 10_000 });
  await typeIn(page, page.locator('.m3-composer [role="textbox"]'), ASK);
  await page.locator(".m3-composer .send").click();
  const approval = page.locator(".modal", { has: page.locator(".approval-detail") });
  await approval.waitFor({ timeout: 60_000 });
  await approval.getByRole("button", { name: "Allow all forma tools this session" }).click();
  await page.locator(`.m3-card[data-stem="${STEM}"]`).waitFor({ timeout: 120_000 });
  await page.locator(".m3-composer .send").waitFor({ timeout: 60_000 });
  await sleep(800);
  const galleryBefore = hashes(work, STEM);
  console.log(`gallery model: ${JSON.stringify(Object.keys(galleryBefore))}`);

  /* ---------- 1. the setup ---------- */
  await openRefine3d(page, STEM);
  const intro = await text(panel(page).locator('[data-testid="refine-intro"]'));
  await panel(page).locator('[data-testid="refine-setup-open"]').click();
  const setup = panel(page).locator('[data-testid="refine-setup"]');
  await setup.waitFor({ timeout: 5000 });
  await setup.locator('[data-testid="refine-same-judge"]').waitFor({ timeout: 10_000 }).catch(() => {});
  await sleep(400);
  const field = (k) => setup.locator(`[data-testid="refine-limit-${k}"]`).inputValue();
  const defaults = {};
  for (const k of ["maxPasses", "maxMinutes", "maxUsd", "maxTokens", "maxToolCalls", "maxPaidJobs", "targetScore"]) defaults[k] = await field(k);
  const startBtn = setup.locator('[data-testid="refine-start"]');
  // What was asked: the brief starts from the 3D chat's message, and the pasted picture is a goal picture (2026-12-08).
  await setup.locator('[data-testid="refine-goal-picture"] img').first().waitFor({ timeout: 10_000 }).catch(() => {});
  const goalShown = {
    brief: await setup.locator('[data-testid="refine-brief"] [role="textbox"]').evaluate((el) => el.textContent),
    pictures: await setup.locator('[data-testid="refine-goal-picture"] .rf-goal-name').allTextContents(),
    loaded: await setup.locator('[data-testid="refine-goal-picture"] img').evaluateAll((imgs) => imgs.map((i) => i.complete && i.naturalWidth > 0)),
    note: await text(setup.locator('[data-testid="refine-goal-note"]')),
  };
  const shotGoal = await shot(page, "01g-forma-setup-goal");
  const setupShown = {
    subject: await text(setup.locator('[data-testid="refine-setup-subject"]')),
    estimate: await text(setup.locator('[data-testid="refine-estimate"] > p').first()),
    binding: await text(setup.locator('[data-testid="refine-binding"]')),
    costs: (await setup.locator(".rf-costs li").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim()),
    sameJudge: await text(setup.locator('[data-testid="refine-same-judge"]')),
    start: await text(startBtn),
    startTitle: await startBtn.getAttribute("title"),
    startEnabled: await startBtn.isEnabled(),
  };
  await layout(page, "forma setup");
  const shotSetup = await shot(page, "01-forma-setup");
  await setup.locator(".rf-estimate").scrollIntoViewIfNeeded();
  const shotSetup2 = await shot(page, "01b-forma-setup-estimate");
  const wantDefaults = { maxPasses: "3", maxMinutes: "20", maxUsd: "2", maxTokens: "1500000", maxToolCalls: "150", maxPaidJobs: "0", targetScore: "8.5" };
  check(
    "1",
    "Forma model, Refine…: the setup shows the defaults (3 passes, 20 min, $2.00, 1,500,000 tokens, 150 tool calls, 0 paid jobs, target 8.5), the estimate, how each cost is known and the same-model judge note; Start states the passes and the budget",
    JSON.stringify(defaults) === JSON.stringify(wantDefaults) &&
      /^If every pass runs: about .+ tokens/.test(setupShown.estimate ?? "") &&
      setupShown.costs.length === 6 &&
      setupShown.costs.every((c) => /measured exactly|estimated|not reported: capped by count|free: capped by time and tool calls/.test(c)) &&
      setupShown.sameJudge === "The judge is the builder's own model, so it grades its own work." &&
      setupShown.start === "Start: 3 passes, up to $2.00" &&
      setupShown.startTitle === "At most 3 passes, 20 min, $2.00, 1.5M tokens, 150 tool calls and 0 paid jobs." &&
      setupShown.startEnabled,
    JSON.stringify({ intro: intro?.slice(0, 80), defaults, ...setupShown }),
    [shotSetup, shotSetup2]
  );

  const wantBrief = `Match what was asked in the 3D chat:\n- ${ASK}\nKeep the model “${STEM}” at its size, fix what looks wrong or unfinished, and keep every part a closed, valid solid.`;
  check(
    "1g",
    "the setup starts from what was asked in the 3D chat: the brief is its message, and the picture pasted with it is a goal picture (shown), sent to the builder and the judge with every pass",
    goalShown.brief === wantBrief && JSON.stringify(goalShown.pictures) === JSON.stringify(["goal-table.png"]) && goalShown.loaded.length === 1 && goalShown.loaded[0] && goalShown.note === "Sent to the builder and the judge with every pass.",
    JSON.stringify(goalShown),
    [shotGoal]
  );

  /* ---------- 2. the loop runs ---------- */
  await writeBrief(setup, FORMA_BRIEF);
  phase = "forma1";
  await watchPanel(page);
  await startBtn.click();
  await panel(page).locator('[data-testid="refine-loop"]').waitFor({ timeout: 15_000 });
  const runShots = [];
  const shotAt = new Set();
  let loop1 = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 8 * 60_000) {
    const loops = await loopsOf(page, production.id);
    loop1 = loops.find((l) => l.backend === "forma") ?? null;
    if (!loop1) {
      await sleep(300);
      continue;
    }
    const last = loop1.candidates.at(-1);
    if (loop1.status === "running" && last?.verdict === "pending" && last.pass >= 1 && !shotAt.has(last.pass)) {
      shotAt.add(last.pass);
      await sleep(250);
      runShots.push(await shot(page, `02-forma-running-pass${last.pass}`));
      // Pass 1 acts on the starting point's critique (the long one): the wrap is measured then.
      if (last.pass === 1) await layout(page, "forma running");
      if (last.pass === 2) {
        await layout(page, "forma running 2");
        S.runningHistory = (await shownState(page)).candidates;
        await panel(page).locator('[data-testid="refine-history"]').scrollIntoViewIfNeeded().catch(() => {});
        runShots.push(await shot(page, "02b-forma-running-history"));
        await panel(page).locator('[data-testid="refine-loop"]').evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
      }
    }
    if (loop1.status !== "running") break;
    await sleep(200);
  }
  await panel(page).locator('[data-testid="refine-end"]').waitFor({ timeout: 30_000 }).catch(() => {});
  await sleep(800);
  const seen1 = await seenTexts(page);
  const after1 = await shownState(page);
  await layout(page, "forma ended");
  const shotEnd = await shot(page, "03-forma-ended");
  const pics = {};
  for (const c of loop1?.candidates ?? []) pics[c.id] = await picturesOf(page, c.id);
  await panel(page).locator('[data-testid="refine-candidate-c3"]').scrollIntoViewIfNeeded().catch(() => {});
  const shotHist = await shot(page, "03b-forma-history-worse-and-best");
  await panel(page).locator('[data-testid="refine-candidate-c0"]').scrollIntoViewIfNeeded().catch(() => {});
  const shotHist2 = await shot(page, "03c-forma-history-start");
  const verdicts = Object.fromEntries((loop1?.candidates ?? []).map((c) => [c.id, c.verdict]));
  const c3 = after1.candidates.find((c) => c.id === "c3");
  const bestCard = after1.candidates.filter((c) => c.best).map((c) => c.id);
  const judged1 = judgeCalls.filter((j) => j.kind === "forma" && j.phase === "forma1");
  const allFour = Object.values(pics).every((p) => p.length === 4 && p.every((x) => x.w > 0) && p.map((x) => x.label).join(",") === "front,right,top,three-quarter");
  const has = (k, re) => (seen1[k] ?? []).some((s) => re.test(s));
  const runningSeen = {
    pass: (seen1["refine-pass"] ?? []).filter((s) => /^Pass \d of 3$/.test(s)),
    elapsed: has("refine-elapsed", /^\d+:\d\d of 20 min$/),
    money: (seen1["refine-money"] ?? []).filter((s) => /^\S+ of \$2\.00 \((?!nothing).+\)$/.test(s)).slice(-1)[0] ?? null,
    checks: (seen1["refine-checks"] ?? []).slice(-1)[0] ?? null,
    score: (seen1["refine-score"] ?? []).filter((s) => /against the best/.test(s)),
    historyScoresDuringPass2: (S.runningHistory ?? []).map((c) => `${c.id}: ${c.score ?? "-"}`),
    critique: (seen1["refine-critique"] ?? []).map((s) => s.slice(0, 70)),
    correcting: seen1["refine-correcting"] ?? [],
  };
  check(
    "2",
    "the loop runs: Pass n of 3, elapsed time, money with its kind, checks, the score change, the main critique and the part corrected are shown while it runs; it stops at 3 passes with its reason; the history has the starting point, the best (Best) and the worse pass kept (the best was put back); every candidate's four Forma views load",
    !!loop1 &&
      loop1.usage.passes === 3 &&
      loop1.stopReason === "worse" &&
      JSON.stringify(verdicts) === JSON.stringify({ c0: "original", c1: "promoted", c2: "promoted", c3: "worse" }) &&
      loop1.bestId === "c2" &&
      ["Pass 1 of 3", "Pass 2 of 3", "Pass 3 of 3"].every((p) => runningSeen.pass.includes(p)) &&
      runningSeen.elapsed &&
      !!runningSeen.money &&
      !!runningSeen.checks &&
      (runningSeen.score.length > 0 || (S.runningHistory ?? []).some((c) => /against the best/.test(c.score ?? ""))) &&
      runningSeen.critique.length > 0 &&
      runningSeen.correcting.includes("Correcting: post") &&
      /^A pass was worse\. Pass 3 was worse than the best, so the best was put back and the loop stopped\./.test(after1.stop ?? "") &&
      JSON.stringify(bestCard) === '["c2"]' &&
      !!c3 &&
      /the best was put back/.test(c3.verdict ?? "") &&
      /the best was put back/.test(c3.reason ?? "") &&
      after1.candidates.some((c) => c.id === "c0" && c.pictures === 4) &&
      allFour &&
      judged1.length === 4 &&
      judged1.every((j) => j.messages === 1 && j.tools === 0 && j.images === (j.two ? 8 : 4) + 1),
    JSON.stringify({
      verdicts,
      best: loop1?.bestId,
      passes: loop1?.usage.passes,
      stop: after1.stop,
      bestCard,
      c3,
      seenWhileRunning: runningSeen,
      pictures: Object.fromEntries(Object.entries(pics).map(([k, v]) => [k, v.map((p) => `${p.label} ${p.w}x${p.h}`).join(", ")])),
      judge: judged1.map((j) => `${j.two ? "2 sets" : "1 set"}, ${j.images} pictures, candidate ${j.cand}, units ${j.units.join("/")}, categories ${j.cats.join("/")}`),
      builder: calls.filter((c) => c.phase === "forma1").map((c) => `pass ${c.pass} [${c.units}] k${c.k}`),
    }),
    [...runShots, shotEnd, shotHist, shotHist2]
  );
  S.loop1 = loop1?.id;

  // The goal picture went with every revision and every judge call, and the loop keeps its own copy.
  const builder1 = calls.filter((c) => c.role === "forma-builder" && c.phase === "forma1");
  const goalCopy = loop1 ? path.join(production.folder, "refine", loop1.id, "goal", "1-goal-table.png") : "";
  check(
    "2g",
    "the goal picture goes with every call of every revision (attached, with the line saying what it is for) and comes first in every judge call (with the rule; not scored); the loop keeps its own copy in its folder",
    builder1.length >= 6 &&
      builder1.every((c) => c.shas.includes(GOAL_SHA) && c.goalLine) &&
      judged1.length === 4 &&
      judged1.every((j) => j.shas[0] === GOAL_SHA && j.goalText && j.goalRule && j.firstGoal) &&
      JSON.stringify(loop1?.goal) === JSON.stringify({ pictures: [{ name: "goal-table.png", file: "goal/1-goal-table.png" }] }) &&
      fs.existsSync(goalCopy) &&
      sha(goalCopy) === GOAL_SHA,
    JSON.stringify({ builderCalls: builder1.map((c) => `pass ${c.pass} k${c.k}: ${c.shas.includes(GOAL_SHA) ? "goal" : "no goal"}${c.goalLine ? " + line" : ""}`), judge: judged1.map((j) => `${j.shas[0] === GOAL_SHA ? "goal first" : "no goal first"}, text ${j.goalText}, rule ${j.goalRule}`), goal: loop1?.goal })
  );

  /* ---------- 3. the gallery model is the user's: unchanged until Accept; Restore; Save as new ---------- */
  const galleryAfterLoop = hashes(work, STEM);
  await panel(page).locator('[data-testid="refine-candidate-c1"] [data-testid="refine-restore"]').click();
  await waitLoop(page, production.id, (ls) => ls.find((l) => l.id === loop1.id && l.currentId === "c1"), 60_000, "c1 restored");
  await panel(page).locator('[data-testid="refine-candidate-c1"] .rf-badge.current').waitFor({ timeout: 10_000 }).catch(() => {});
  await panel(page).locator('[data-testid="refine-candidate-c1"]').scrollIntoViewIfNeeded().catch(() => {});
  const shotRestore = await shot(page, "04-forma-restored-c1");
  const restored = await shownState(page);
  const galleryAfterRestore = hashes(work, STEM);
  await panel(page).locator('[data-testid="refine-candidate-c2"] [data-testid="refine-accept-new"]').click();
  const acc = await waitLoop(page, production.id, (ls) => ls.find((l) => l.id === loop1.id && l.accepted), 60_000, "the accept");
  const newStem = `${STEM}-refined`;
  await page.locator(`.m3-card[data-stem="${newStem}"]`).waitFor({ timeout: 15_000 }).catch(() => {});
  await sleep(500);
  await panel(page).locator('[data-testid="refine-accepted"]').scrollIntoViewIfNeeded().catch(() => {});
  const shotAccept = await shot(page, "05-forma-accepted-save-as-new");
  const newFiles = filesOf(work, newStem);
  const loopC2Glb = path.join(production.folder, "refine", loop1.id, "c2", `${STEM}.glb`);
  const sameAsBest = fs.existsSync(path.join(work, `${newStem}.glb`)) && fs.existsSync(loopC2Glb) && sha(path.join(work, `${newStem}.glb`)) === sha(loopC2Glb);
  const galleryAfterAccept = hashes(work, STEM);
  const acceptedText = await text(panel(page).locator('[data-testid="refine-accepted"]'));
  check(
    "3",
    "the gallery model's files are byte for byte the same after the loop (and after a Restore); Restore puts an older candidate in the working copy (Current); Accept Save as new writes a new gallery model, the best's .glb, and the original stays as it was",
    Object.keys(galleryBefore).length === 3 &&
      JSON.stringify(galleryAfterLoop) === JSON.stringify(galleryBefore) &&
      JSON.stringify(galleryAfterRestore) === JSON.stringify(galleryBefore) &&
      restored.candidates.find((c) => c.id === "c1")?.current === true &&
      restored.candidates.find((c) => c.id === "c2")?.best === true &&
      acc.accepted.candidateId === "c2" &&
      acc.accepted.how === "new" &&
      acc.accepted.target === newStem &&
      JSON.stringify(newFiles) === JSON.stringify([`${newStem}.forma`, `${newStem}.glb`, `${newStem}.png`]) &&
      sameAsBest &&
      JSON.stringify(galleryAfterAccept) === JSON.stringify(galleryBefore),
    JSON.stringify({
      gallery: Object.fromEntries(Object.entries(galleryBefore).map(([f, h]) => [f, h.slice(0, 12)])),
      unchangedAfterLoop: JSON.stringify(galleryAfterLoop) === JSON.stringify(galleryBefore),
      unchangedAfterRestore: JSON.stringify(galleryAfterRestore) === JSON.stringify(galleryBefore),
      current: restored.candidates.filter((c) => c.current).map((c) => c.id),
      accepted: acc.accepted,
      acceptedText,
      newFiles,
      newGlbIsTheBest: sameAsBest,
      originalUnchangedAfterAccept: JSON.stringify(galleryAfterAccept) === JSON.stringify(galleryBefore),
    }),
    [shotRestore, shotAccept]
  );
  // The copy saved as new was asked for as its model was: a loop of the copy starts from the same request and picture.
  const askedNew = await page.evaluate(({ id, stem }) => window.cascade.model3dAsked(id, stem), { id: production.id, stem: newStem });
  const askedPic = askedNew?.[0]?.pictures?.[0]?.path ? path.join(production.folder, askedNew[0].pictures[0].path) : "";
  check(
    "3g",
    "the model saved as new keeps what was asked for its model: the 3D chat's message and the pasted picture (saved in 3d/pictures, the same bytes)",
    askedNew?.length === 1 && askedNew[0].text === ASK && askedNew[0].pictures.length === 1 && askedNew[0].pictures[0].name === "goal-table.png" && /^3d\/pictures\/attached-[0-9a-f]{12}\.png$/.test(askedNew[0].pictures[0].path ?? "") && fs.existsSync(askedPic) && sha(askedPic) === GOAL_SHA,
    JSON.stringify(askedNew)
  );

  /* ---------- 4. Continue with a new loop; Stop while its first pass runs ---------- */
  await panel(page).locator('[data-testid="refine-candidate-c2"] [data-testid="refine-continue"]').click();
  const contSetup = panel(page).locator('[data-testid="refine-setup"]');
  await contSetup.waitFor({ timeout: 5000 });
  await contSetup.locator('[data-testid="refine-judge-kept"]').waitFor({ timeout: 5000 }).catch(() => {});
  const contWords = await text(contSetup.locator('[data-testid="refine-setup-subject"]'));
  await sleep(500);
  const shotCont = await shot(page, "06-forma-continue-setup");
  phase = "forma-stop";
  await contSetup.locator('[data-testid="refine-start"]').click();
  const loop2 = await waitLoop(page, production.id, (ls) => ls.find((l) => l.id !== loop1.id && l.backend === "forma"), 30_000, "the second loop");
  const tb = Date.now();
  while (Date.now() - tb < 120_000 && builderCalls("forma-stop") === 0) await sleep(200);
  await sleep(1200);
  const during = await shownState(page);
  const shotMid = await shot(page, "07-forma-stop-mid-pass");
  const midLoop = (await loopsOf(page, production.id)).find((l) => l.id === loop2.id);
  await panel(page).locator('[data-testid="refine-stop"]').click();
  const stoppedLoop = await waitLoop(page, production.id, (ls) => ls.find((l) => l.id === loop2.id && l.status === "stopped"), 90_000, "the stop");
  const builderAtStop = builderCalls();
  const judgeAtStop = judgeCalls.length;
  await panel(page).locator('[data-testid="refine-stop-reason"]').waitFor({ timeout: 10_000 }).catch(() => {});
  await sleep(6000);
  const builderLater = builderCalls();
  const afterStop = await shownState(page);
  const shotStopped = await shot(page, "08-forma-stopped-by-you");
  await layout(page, "forma stopped");
  check(
    "4",
    "Continue with a new loop, then Stop while its first pass runs: the loop shows Stopped by you, the best (its starting point) is kept, the pass is marked as stopped, and the stand-in gets no further builder call",
    /continuing from pass 2 \(c2\)/.test(contWords ?? "") &&
      midLoop?.status === "running" &&
      midLoop.candidates.at(-1)?.verdict === "pending" &&
      /^Pass 1 of 3$/.test(during.pass ?? "") &&
      stoppedLoop.stopReason === "cancelled" &&
      stoppedLoop.stopText === "The best so far is kept." &&
      stoppedLoop.bestId === "c0" &&
      stoppedLoop.currentId === "c0" &&
      stoppedLoop.continuedFrom === loop1.id &&
      stoppedLoop.candidates.find((c) => c.id === "c1")?.reason === "Stopped during this pass." &&
      // The reason's label, then its words: said once.
      /^Stopped by you\. The best so far is kept\.$/.test(afterStop.stop ?? "") &&
      afterStop.candidates.find((c) => c.id === "c0")?.best === true &&
      builderCalls("forma-stop") === 1 &&
      builderLater === builderAtStop &&
      judgeCalls.length === judgeAtStop,
    JSON.stringify({ continuing: contWords, duringPass: during.pass, duringStatus: during.status, stop: afterStop.stop, best: stoppedLoop.bestId, c1: stoppedLoop.candidates.find((c) => c.id === "c1")?.reason, builderCallsThisLoop: builderCalls("forma-stop"), builderCallsAtStop: builderAtStop, sixSecondsLater: builderLater }),
    [shotCont, shotMid, shotStopped]
  );

  /* ---------- 5. a reload keeps everything ---------- */
  const before = {};
  await panel(page).locator('[data-testid="refine-pick-loop"]').waitFor({ timeout: 5000 });
  for (const id of [loop2.id, loop1.id]) {
    await panel(page).locator('[data-testid="refine-pick-loop"]').selectOption(id);
    await sleep(500);
    before[id] = await shownState(page);
  }
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await sleep(2000);
  S.dprAfterReload = await page.evaluate(() => window.devicePixelRatio);
  if (Math.abs(S.dprAfterReload - S.dpr) > 0.01) {
    await run.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: S.launchDpr, mobile: false });
    problems.push(`the size override was lost on reload (devicePixelRatio ${S.dprAfterReload}); set again`);
  }
  await openProductionTool(page, "Refine check", "model3d");
  await openRefine3d(page, STEM);
  const afterReload = {};
  const reloadShots = [];
  afterReload.first = (await shownState(page)).status;
  for (const id of [loop2.id, loop1.id]) {
    await panel(page).locator('[data-testid="refine-pick-loop"]').selectOption(id);
    await sleep(700);
    afterReload[id] = await shownState(page);
    reloadShots.push(await shot(page, `09-after-reload-${id === loop1.id ? "loop1" : "loop2"}`));
  }
  await panel(page).locator('[data-testid="refine-history"]').scrollIntoViewIfNeeded().catch(() => {});
  reloadShots.push(await shot(page, "09b-after-reload-loop1-history"));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check(
    "5",
    "after a reload of the window both loops are listed with their history, budget used, best and stop reason exactly as before",
    same(before[loop1.id], afterReload[loop1.id]) &&
      same(before[loop2.id], afterReload[loop2.id]) &&
      afterReload[loop1.id].candidates.length === 4 &&
      afterReload[loop1.id].candidates.find((c) => c.best)?.id === "c2" &&
      /^A pass was worse/.test(afterReload[loop1.id].stop ?? "") &&
      /Accepted pass 2 \(c2\): saved as side-table-refined/.test(afterReload[loop1.id].accepted ?? "") &&
      /^Stopped by you/.test(afterReload[loop2.id].stop ?? "") &&
      !!afterReload[loop1.id].tokens &&
      !!afterReload[loop1.id].money,
    JSON.stringify({ loop1: afterReload[loop1.id], loop2: { status: afterReload[loop2.id].status, stop: afterReload[loop2.id].stop, tokens: afterReload[loop2.id].tokens, money: afterReload[loop2.id].money, tools: afterReload[loop2.id].tools }, sameAsBefore: { loop1: same(before[loop1.id], afterReload[loop1.id]), loop2: same(before[loop2.id], afterReload[loop2.id]) } }),
    reloadShots
  );
  await layout(page, "forma after reload");

  /* ---------- 6. Mograph: a video's Refine tab ---------- */
  phase = "mograph";
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-start"], [data-testid="mograph-root"]').first().waitFor({ timeout: 20_000 });
  const spec = {
    version: 1,
    kind: "2d",
    approach: { id: "explainer", reason: "A title and a tagline, to refine." },
    meta: { title: "Opening card", width: 1280, height: 720, fps: 30, durationMs: 3000, background: "#0d1117" },
    elements: [
      { id: "title", type: "text", folder: "Title", text: "Northwind Rail", fontWeight: 700, align: "center", props: { x: 140, y: 200, width: 1000, fontSize: 88, color: "#f0f6fc" } },
      { id: "tagline", type: "text", folder: "Tagline", text: "Every stop, on time.", align: "center", props: { x: 240, y: 400, width: 800, fontSize: 30, color: "#8b949e" } },
    ],
    tracks: [
      { target: "title", property: "opacity", keyframes: [{ t: 0, value: 0.2 }, { t: 600, value: 1 }] },
      { target: "tagline", property: "y", keyframes: [{ t: 300, value: 440 }, { t: 1200, value: 400, ease: "outCubic" }] },
    ],
  };
  const videoId = await openNew(page, spec);
  const savedBefore = await page.evaluate(async (id) => {
    const v = await window.cascade.openMograph(id);
    return { rev: v.rev, spec: JSON.stringify(v.spec) };
  }, videoId);
  scopeSel = IN_MOGRAPH;
  await page.locator(".mg-side-tab", { hasText: "Refine" }).click();
  await panel(page).waitFor({ timeout: 10_000 });
  await panel(page).locator('[data-testid="refine-setup-open"]').click();
  const mgSetup = panel(page).locator('[data-testid="refine-setup"]');
  await mgSetup.waitFor({ timeout: 5000 });
  await writeBrief(mgSetup, MOGRAPH_BRIEF);
  await mgSetup.locator('[data-testid="refine-limit-maxPasses"]').fill("2");
  await mgSetup.locator('[data-testid="refine-same-judge"]').waitFor({ timeout: 10_000 }).catch(() => {});
  await sleep(500);
  const mgStart = await text(mgSetup.locator('[data-testid="refine-start"]'));
  await layout(page, "mograph setup");
  const shotMgSetup = await shot(page, "10-mograph-setup");
  await watchPanel(page);
  await mgSetup.locator('[data-testid="refine-start"]').click();
  const mgShots = [];
  let mgLoop = null;
  let mgDuring = null;
  const tm = Date.now();
  while (Date.now() - tm < 8 * 60_000) {
    mgLoop = (await loopsOf(page, production.id)).find((l) => l.backend === "mograph") ?? null;
    if (mgLoop?.status === "running" && mgLoop.candidates.at(-1)?.pass === 2 && mgLoop.candidates.at(-1)?.verdict === "pending" && !mgDuring) {
      mgDuring = await page.evaluate(async (id) => JSON.stringify((await window.cascade.openMograph(id)).spec), videoId);
      mgShots.push(await shot(page, "11-mograph-running-pass2"));
      await layout(page, "mograph running");
    }
    if (mgLoop && mgLoop.status !== "running") break;
    await sleep(300);
  }
  await panel(page).locator('[data-testid="refine-end"]').waitFor({ timeout: 30_000 }).catch(() => {});
  await sleep(800);
  const savedAfterLoop = await page.evaluate(async (id) => {
    const v = await window.cascade.openMograph(id);
    return { rev: v.rev, spec: JSON.stringify(v.spec) };
  }, videoId);
  const mgPics = {};
  for (const c of mgLoop?.candidates ?? []) mgPics[c.id] = await picturesOf(page, c.id);
  const mgState = await shownState(page);
  await layout(page, "mograph ended");
  await panel(page).locator('[data-testid="refine-candidate-c2"]').scrollIntoViewIfNeeded().catch(() => {});
  mgShots.push(await shot(page, "12-mograph-ended-frames"));
  // Accept: Replace the video… asks on a card first; allowed once.
  await panel(page).locator(`[data-testid="refine-candidate-${mgLoop?.bestId ?? "c2"}"] [data-testid="refine-accept-replace"]`).click();
  const card = page.locator(".modal", { has: page.locator(".approval-detail") });
  await card.waitFor({ timeout: 15_000 });
  const cardTitle = await text(card.locator("h3"));
  mgShots.push(await shot(page, "13-mograph-accept-card"));
  await card.getByRole("button", { name: "Allow once" }).click();
  const mgAccepted = await waitLoop(page, production.id, (ls) => ls.find((l) => l.id === mgLoop.id && l.status === "accepted"), 60_000, "the Mograph accept");
  await sleep(800);
  const savedAfterAccept = await page.evaluate(async (id) => {
    const v = await window.cascade.openMograph(id);
    return { rev: v.rev, tagline: v.spec.elements.find((e) => e.id === "tagline")?.props.fontSize, title: JSON.stringify(v.spec.elements.find((e) => e.id === "title")) };
  }, videoId);
  await panel(page).locator('[data-testid="refine-accepted"]').scrollIntoViewIfNeeded().catch(() => {});
  mgShots.push(await shot(page, "14-mograph-accepted"));
  const mgVerdicts = Object.fromEntries((mgLoop?.candidates ?? []).map((c) => [c.id, c.verdict]));
  const mgFramesOk = Object.values(mgPics).length === 3 && Object.values(mgPics).every((p) => p.length >= 3 && p.every((x) => x.w > 0));
  const titleBefore = JSON.stringify(spec.elements[0]);
  const mgBuilder = calls.filter((c) => c.phase === "mograph");
  check(
    "6",
    "Mograph: the video's Refine tab runs a 2-pass loop whose builder patches the spec; its frames show as thumbnails; the video's saved spec is untouched while the loop runs and after it, until Accept (Replace the video…, asked on a card), which writes the best",
    mgStart === "Start: 2 passes, up to $2.00" &&
      !!mgLoop &&
      mgLoop.usage.passes === 2 &&
      mgLoop.stopReason === "max-passes" &&
      JSON.stringify(mgVerdicts) === JSON.stringify({ c0: "original", c1: "promoted", c2: "promoted" }) &&
      mgBuilder.some((c) => c.k === 1) &&
      mgFramesOk &&
      mgDuring === savedBefore.spec &&
      savedAfterLoop.spec === savedBefore.spec &&
      savedAfterLoop.rev === savedBefore.rev &&
      mgAccepted.accepted?.how === "replace" &&
      savedAfterAccept.rev > savedBefore.rev &&
      savedAfterAccept.tagline === 52 &&
      savedAfterAccept.title === titleBefore,
    JSON.stringify({
      start: mgStart,
      verdicts: mgVerdicts,
      stop: mgState.stop,
      frames: Object.fromEntries(Object.entries(mgPics).map(([k, v]) => [k, v.map((p) => `${p.w}x${p.h}`).join(", ")])),
      frameLabels: (mgPics.c0 ?? []).map((p) => p.label),
      specUnchangedWhileRunning: mgDuring === savedBefore.spec,
      specUnchangedAfterLoop: savedAfterLoop.spec === savedBefore.spec,
      rev: { before: savedBefore.rev, afterLoop: savedAfterLoop.rev, afterAccept: savedAfterAccept.rev },
      card: cardTitle,
      taglineAfterAccept: savedAfterAccept.tagline,
      builder: mgBuilder.map((c) => `pass ${c.pass} [${c.units}] k${c.k}`),
      judge: judgeCalls.filter((j) => j.kind === "mograph").map((j) => `${j.two ? "2 sets" : "1 set"}, ${j.images} frames, units ${j.units.join("/")}`),
    }),
    [shotMgSetup, ...mgShots]
  );

  /* ---------- 7. layout ---------- */
  const want = ["forma setup", "forma running", "forma ended", "forma stopped", "mograph setup", "mograph ended"];
  const got = want.map((w) => layouts.find((l) => l.label === w));
  const wraps = layouts.find((l) => l.label === "forma running")?.critiques ?? [];
  check(
    "7",
    `layout at ${S.dpr}x: in the 3D side panel and Mograph's Refine tab (set up, running, ended, stopped) the panel and its sections do not scroll sideways, every button lies inside the panel, and the long critique wraps`,
    got.every((l) => !!l) && layouts.every(layoutOk) && wraps.length > 0 && wraps.every((c) => c.fits && c.lines >= 3),
    JSON.stringify(layouts.map((l) => ({ label: l.label, dpr: l.dpr, width: l.panelWidth, over: l.over, badButtons: l.badButtons, buttons: l.buttons, critiques: l.critiques }))),
    [shotSetup, ...runShots.filter((f) => /pass2/.test(f)), shotEnd, shotStopped, shotMgSetup, ...mgShots.filter((f) => /ended/.test(f))]
  );
} catch (e) {
  check("run", "the run finished", false, e instanceof Error ? (e.stack ?? e.message) : String(e));
  if (run) await shot(run.page, "zz-failure").catch(() => {});
} finally {
  if (run) {
    await quit(run);
    let left = formaProcesses(run.child.pid);
    for (let i = 0; i < 20 && left.length; i++) {
      await sleep(250);
      left = formaProcesses(run.child.pid);
    }
    if (left.length) problems.push(`Forma processes left after the app quit: ${left.join(", ")}`);
  }
  await stub.close?.();
}

/* ---------- 8. no errors logged ---------- */
const mainLog = [userData, path.join(userData, "logs")].map((d) => path.join(d, "main.log")).find((f) => fs.existsSync(f));
const logLines = mainLog ? fs.readFileSync(mainLog, "utf8").split(/\r?\n/) : [];
// A Stop ends the run with the Stop as its "error": the controller logs that one line (and its stack) on purpose.
const stopLine = (l) => /^\S*\s*refine \S+: Error: Stopped by you\./.test(l) || /refine \S+: Error: Stopped by you\./.test(l);
// main.log mirrors console.error as "ERROR ..." and console.warn as "WARN ..." (index.ts); crashes are reported too.
// Errors fail the check; WARN lines are listed apart (reported, not failed).
const warnLine = (l) => /^\[[^\]]+\] WARN /.test(l);
const errorLines = logLines.filter((l) => !warnLine(l) && /\berror\b|exception|unhandled|uncaught|render-process-gone|MaxListeners/i.test(l));
const unexpected = errorLines.filter((l) => !stopLine(l) && !/^\s+at /.test(l));
const warnings = logLines.filter(warnLine);
const outLines = processOutput.join("").split(/\r?\n/).filter((l) => /\berror\b|exception|unhandled|uncaught|MaxListeners/i.test(l) && !/Anthropic requests are redirected/.test(l));
// Chromium's own internal log lines ("[pid:tid/time:ERROR:file.cc(n)]") are the browser's, not the app's: reported, not failed.
const chromiumLine = (l) => /^\[\d+:\d+\/[\d.]+:(ERROR|WARNING):[\w./]+\(\d+\)\]/.test(l);
// What the app printed is in main.log too: a printed line that main.log has as a warning is that warning.
const stderrErrors = outLines.filter((l) => !chromiumLine(l) && !warnings.some((w) => l.trim() && w.includes(l.trim())));
check(
  "8",
  "no errors logged by the app: no console error or page error in the window, no ERROR or crash in main.log or the app's output but the Stop's own line",
  problems.length === 0 && unexpected.length === 0 && stderrErrors.length === 0,
  JSON.stringify({ console: problems, mainLogErrors: unexpected.slice(0, 20), expectedStopLines: errorLines.filter(stopLine).length, stderr: stderrErrors.slice(0, 20), warnings: warnings.slice(0, 10), chromiumInternal: outLines.filter(chromiumLine).slice(0, 10) }),
  []
);

const report = {
  at: new Date().toISOString(),
  app: launchDir,
  forma: formaMcp,
  scale: scale ?? "display",
  displayScale: S.dpr ?? null,
  launchScale: S.launchDpr ?? null,
  scaleAfterReload: S.dprAfterReload ?? null,
  checks,
  problems,
  shots,
  layouts,
  standIn: { calls, judgeCalls },
  mainLog: logLines.filter((l) => /refine|model3d|forma|mograph|error/i.test(l)).slice(-120),
  stderr: processOutput.join("").split(/\r?\n/).filter(Boolean).slice(-60),
};
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed${problems.length ? `, ${problems.length} problems logged` : ""}. Report: ${path.join(outDir, "report.json")}`);
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

/**
 * Bug #44: Cast & Sets review → "Write prompts" with every entry left unmarked, in the BUILT app.
 *
 * A stand-in for the Anthropic API answers the two Magic Prompt requests: the Story Bible (whose entries all
 * need the user: no reference matched, or a model guess still to confirm) and the per-scene prompt writing (one
 * prompt per shot it is asked for, quoting what the request said about that shot). Everything else is the real
 * app: the Magic Prompt button, the Cast & Sets review, its Write action, the real IPC and the real save.
 *
 * Seeded production: two scenes, four shots (written in the document, as ingestion needs a model), three
 * picture references. Every shot already has a prompt of its own before Magic runs.
 *
 * Checks (each also in report.json):
 *   1. Magic Prompt reads the script and opens Cast & Sets with every entry still to review (none marked).
 *   2. Write prompts, nothing marked: a prompt is written for EVERY shot (saved, from this run, not the old text).
 *   3. Entries with no reference are written as text only: no @[tag] for them, the request asked for none, and
 *      the choice is saved on them (the review lists them as text only; only the model's guess is left to review).
 *   4. The run's progress and completion say what was marked and how many prompts were written.
 *   5. The prompts and the text-only entries are still there after a restart.
 *   6. A writing failure (the model fails for scene 2): the shots left unwritten are named in the Activity log at
 *      error level, keep their previous text, and Regenerate all → Write fills them in.
 *   7. No errors logged by the page.
 *
 *   npx electron-vite build --outDir _verify-build   (then add _verify-build/package.json, see tasks/lessons.md)
 *   node scripts/cast-text-only-verify.mjs --app _verify-build --scale 1   [--out ../tasks/screenshots] [--port 9363]
 *
 * Output: <out>/<timestamp>-cast-text-only-scale<s>/*.png, requests.json and report.json. Exit 1 if a check fails.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9363"));
const scale = arg("--scale", null);
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-cast-text-only-scale${scale ?? "display"}`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build first (see the header) or pass --app.`);
  process.exit(2);
}
if (!scale) console.warn("No --scale given: the run is at the display's own scale (pass --scale 1 and --scale 1.5).");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-cast-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-cast-scratch-"));
fs.mkdirSync(outDir, { recursive: true });

const checks = [];
const problems = [];
const processOutput = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ---------- the story ---------- */
const SHOTS = [
  { scene: 1, id: "shot-0100", number: "0100", visual: "Ada steps out of a matchbox door into the alley at dawn.", old: "OLD 0100: a girl by a door." },
  { scene: 1, id: "shot-0200", number: "0200", visual: "The paperclip gang blocks the end of the alley.", old: "OLD 0200: some clips." },
  { scene: 2, id: "shot-0300", number: "0300", visual: "Ada grabs the rusty key from a thimble on the shelf.", old: "OLD 0300: a key." },
  { scene: 2, id: "shot-0400", number: "0400", visual: "Ada holds the rusty key up to the light.", old: "OLD 0400: a hand." },
];
const BIBLE = {
  synopsis: "Ada slips out into a junk-drawer city, faces the paperclip gang and takes back the rusty key.",
  worldPremise: "A miniature city inside a kitchen junk drawer, its streets built from matchboxes and spools.",
  assumptions: ["Dawn light through the drawer gap."],
  scenes: [
    { number: 1, title: "Alley", location: "Matchbox Alley", timeOfDay: "dawn", beat: "Ada sets out; the gang appears.", settingAnchor: "A narrow alley of stacked matchboxes inside the junk drawer." },
    { number: 2, title: "Shelf", location: "Thimble Shelf", beat: "Ada takes the key.", settingAnchor: "A shelf of thimbles and spools inside the junk drawer." },
  ],
  entities: [
    // No reference can depict these: the review shows them as "No reference matched".
    { name: "Ada", kind: "character", descriptor: "small girl in a yellow raincoat" },
    { name: "Matchbox Alley", kind: "location", descriptor: "narrow alley of stacked matchboxes" },
    { name: "Rusty Key", kind: "prop", descriptor: "an old iron key, orange with rust" },
    // A model guess over two references: medium confidence, waiting for "Looks right".
    { name: "Paperclip Gang", kind: "character", descriptor: "a gang of bent paperclips", refNames: ["Clip One", "Clip Two"], bindReason: "Paperclip references for the gang" },
  ],
  shotPlans: [
    { number: "0100", purpose: "establish Ada", framing: "wide", present: ["Ada", "Matchbox Alley"], mustCite: [] },
    { number: "0200", purpose: "threat", framing: "medium", present: ["Paperclip Gang", "Matchbox Alley"], mustCite: ["Clip One"] },
    { number: "0300", purpose: "the grab", framing: "close", present: ["Ada", "Rusty Key"], mustCite: [] },
    { number: "0400", purpose: "payoff", framing: "close", present: ["Ada", "Rusty Key"], mustCite: [] },
  ],
};

/* ---------- the stand-in model ---------- */
const KEY = `sk-ant-api03-${randomBytes(54).toString("base64url")}-${randomBytes(3).toString("base64url")}`;
const sent = [];
/** Which Write this is (stamped into each prompt), and the shots whose writing request fails. */
let round = 1;
let failShots = new Set();
const textOf = (body) =>
  (body?.messages ?? [])
    .flatMap((m) => (typeof m.content === "string" ? [m.content] : (m.content ?? []).map((b) => b.text ?? "")))
    .join("\n");
function respond(body) {
  const user = textOf(body);
  if (user.includes("Build the STORY BIBLE")) {
    sent.push({ kind: "bible" });
    return { blocks: [{ type: "text", text: JSON.stringify(BIBLE) }] };
  }
  if (user.includes("CONTENT-ONLY prompt")) {
    // Only the shots to write (context lines carry no "AUTHORITATIVE" marker).
    const rows = [...user.matchAll(/^(\d{4}) \| script audio:.*?script visual \(AUTHORITATIVE\): (.*?)(?: \| plan: (.*?))? \| reference tags previously cited/gm)];
    sent.push({ kind: "write", round, shots: rows.map((r) => r[1]), lines: rows.map((r) => r[0]) });
    if (rows.some((r) => failShots.has(r[1]))) return { status: 529, error: { type: "overloaded_error", message: "Overloaded" } };
    const prompts = rows.map(([, number, visual, plan]) => {
      const must = [...(plan ?? "").matchAll(/MUST cite: ([^|]+)/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()));
      return { number, prompt: `WRITTEN ${number} (write ${round}): ${visual} ${must.join(" ")}`.trim() };
    });
    return { blocks: [{ type: "text", text: JSON.stringify({ prompts }) }] };
  }
  sent.push({ kind: "other", head: user.slice(0, 120) });
  return { blocks: [{ type: "text", text: "ok" }] };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const flags = [offline];
  if (scale) flags.push(`--force-device-scale-factor=${scale}`);
  const child = spawnCascade(electronPath, [...flags, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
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
async function shot(page, name) {
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
}

/* ---------- the saved production, read from disk (not from the page) ---------- */
let prodId;
const prodDoc = () => path.join(userData, "productions", `${prodId}.json`);
const saved = () => JSON.parse(fs.readFileSync(prodDoc(), "utf8"));

async function openProduction(page) {
  await page.getByRole("tab", { name: "Production Assistant" }).click();
  await sleep(800);
  // After a restart the app reopens the production it had open.
  if (!(await page.locator("nav.prod-steps").count())) await page.locator(".prod-card-open", { hasText: "Cast text only" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await page.locator("nav.prod-steps button.prod-step", { hasText: "Storyboard" }).first().click();
  await page.locator(".prod-magic-btn").waitFor({ timeout: 10_000 });
}
const magicIdle = (page) => page.waitForFunction(() => {
  const b = document.querySelector(".prod-magic-btn");
  return !!b && !b.textContent.includes("…");
}, null, { timeout: 60_000 });
const castRows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".prod-cast-modal .prod-cast-row")].map((r) => ({
      name: r.querySelector(".prod-cast-title strong")?.textContent?.trim(),
      status: r.querySelector(".prod-cast-status")?.textContent?.trim(),
      ok: r.querySelector(".prod-cast-status")?.classList.contains("ok") ?? false,
    })),
  );
const logLines = (page) => page.evaluate(() => [...document.querySelectorAll(".prod-log-line")].map((e) => ({ text: e.textContent?.trim() ?? "", error: e.classList.contains("error") })));
const castButton = (page) => page.locator(".prod-magic-refresh", { hasText: "Cast & sets" }).first();
async function reviewRows(page) {
  await castButton(page).click();
  await page.locator(".prod-cast-modal").waitFor({ timeout: 5000 });
  const toggle = page.locator(".prod-cast-ready-toggle");
  if ((await toggle.count()) && (await toggle.textContent())?.startsWith("▸")) await toggle.click();
  return castRows(page);
}
/** Write prompts from Cast & Sets, reached by "Regenerate all magic prompts" (Magic is on). */
async function regenerateAll(page) {
  await page.locator(".prod-magic-refresh", { hasText: "Regenerate all magic prompts" }).click();
  await page.locator(".prod-cast-modal").waitFor({ timeout: 30_000 });
  await magicIdle(page);
  await page.locator(".prod-cast-modal .modal-actions button.primary").click();
  await page.locator(".prod-cast-modal").waitFor({ state: "detached", timeout: 5000 });
  await sleep(300);
  await magicIdle(page);
  await sleep(800);
}

/* ---------- the run ---------- */
let run;
let exitCode = 0;
try {
  run = await launch();
  let { page } = run;
  if (scale) check("setup", `the window is at the asked scale (${scale})`, Math.abs((await page.evaluate(() => devicePixelRatio)) - Number(scale)) < 0.01);

  // First launch opens Settings: a provider key, as a person adds it.
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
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

  /* ---------- the production: three picture references, four shots with prompts of their own ---------- */
  const px = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    c.getContext("2d").fillRect(0, 0, 8, 8);
    return c.toDataURL("image/png");
  });
  prodId = await page.evaluate(
    async ({ folder, px }) => {
      const p = await window.cascade.createProduction("Cast text only", folder);
      const refs = [];
      for (const [id, name] of [["ref-clip1", "Clip One"], ["ref-clip2", "Clip Two"], ["ref-lamp", "Desk Lamp"]]) {
        const r = await window.cascade.addReferenceImage(p.meta.id, `${name}.png`, px);
        refs.push({ id, name, imagePath: r.path, purpose: "subject", shotIds: [] });
      }
      p.references = refs;
      await window.cascade.saveProduction(p);
      return p.meta.id;
    },
    { folder: path.join(scratch, "Cast text only"), px },
  );
  // Shots come from script ingestion, which needs a model: written in the document here.
  const doc = saved();
  doc.scenes = [1, 2].map((n) => ({
    number: n,
    title: n === 1 ? "Alley" : "Shelf",
    shots: SHOTS.filter((s) => s.scene === n).map((s) => ({ id: s.id, number: s.number, audio: "", visual: s.visual, prompt: s.old, promptManual: true })),
  }));
  doc.currentStep = 3;
  fs.writeFileSync(prodDoc(), JSON.stringify(doc, null, 2));
  await sleep(200);

  await openProduction(page);
  await shot(page, "01-storyboard-before");

  /* 1. Magic Prompt → Story Bible → Cast & Sets, nothing marked */
  await page.locator(".prod-magic-btn").click();
  await page.locator(".prod-cast-modal").waitFor({ timeout: 30_000 });
  await magicIdle(page);
  const before = await castRows(page);
  await shot(page, "02-cast-review-unmarked");
  check("1", "Cast & Sets opens with every entry still to review (none marked)", before.length === 4 && before.every((r) => !r.ok), JSON.stringify(before));
  const writeLabel = (await page.locator(".prod-cast-modal .modal-actions button.primary").textContent())?.trim();
  check("1", "the Write button says unmarked entries go text only where unmapped", /text only where unmapped/.test(writeLabel ?? ""), writeLabel);
  const writesBefore = sent.filter((s) => s.kind === "write").length;

  /* 2. Write prompts with nothing marked */
  await page.locator(".prod-cast-modal .modal-actions button.primary").click();
  await page.locator(".prod-cast-modal").waitFor({ state: "detached", timeout: 5000 });
  await sleep(300);
  await magicIdle(page);
  await sleep(800);
  await shot(page, "03-after-write");
  const writes = sent.filter((s) => s.kind === "write").slice(writesBefore);
  const asked = [...new Set(writes.flatMap((w) => w.shots))];
  check("2", "the writer was asked for every shot", SHOTS.every((s) => asked.includes(s.number)), `asked: ${asked.join(", ") || "(nothing)"}; requests: ${JSON.stringify(sent.map((s) => s.kind))}`);
  const after = saved();
  const prompts = after.magicPrompts ?? {};
  for (const s of SHOTS) {
    check("2", `shot ${s.number}: a prompt from this run is saved`, String(prompts[s.id] ?? "").startsWith(`WRITTEN ${s.number} (write 1):`), JSON.stringify(prompts[s.id] ?? null));
  }
  check("2", "Magic Prompt is on (the written prompts are the ones used)", after.magicEnabled === true);
  check("2", "the shots' own prompts are kept underneath (Magic off restores them)", SHOTS.every((s) => after.scenes.flatMap((sc) => sc.shots).find((x) => x.id === s.id)?.prompt === s.old));

  /* 3. text only for entries with no reference */
  const tags = Object.values(prompts).flatMap((t) => [...String(t).matchAll(/@\[([^\]]+)\]/g)].map((m) => m[1]));
  check("3", "no @[tag] for an entry without a reference (Ada, Matchbox Alley, Rusty Key)", !tags.some((t) => ["Ada", "Matchbox Alley", "Rusty Key"].includes(t)), `tags: ${tags.join(", ") || "(none)"}`);
  const lines = writes.flatMap((w) => w.lines);
  check("3", "the writer was not told to cite anything for Ada's text-only shots (0300, 0400)", lines.filter((l) => /^(0300|0400) /.test(l)).every((l) => !/MUST cite/.test(l)), lines.filter((l) => /^(0300|0400) /.test(l)).join(" // "));
  const TEXT_ONLY = ["Ada", "Matchbox Alley", "Rusty Key"];
  const decided = Object.values(after.magicRefDecisions ?? {}).filter((d) => d?.textOnly).map((d) => d.entityName).sort();
  check("3", "the text-only choice is saved on each entry with no reference", JSON.stringify(decided) === JSON.stringify(TEXT_ONLY), JSON.stringify(after.magicRefDecisions ?? null));
  check("3", "…and the model's guess (Paperclip Gang) is left for the user to confirm", !Object.values(after.magicRefDecisions ?? {}).some((d) => d?.entityName === "Paperclip Gang"));
  const badge = (await castButton(page).textContent())?.trim();
  check("3", "the Cast & sets badge counts only the guess still to review", badge === "Cast & sets · 1 to review", badge);
  const reviewAfter = await reviewRows(page);
  await shot(page, "04-cast-review-after-write");
  const status = Object.fromEntries(reviewAfter.map((r) => [r.name, r.status]));
  check("3", "the reopened review lists them as text only", TEXT_ONLY.every((n) => status[n] === "Text only — no reference will upload."), JSON.stringify(status));
  check("3", "…and the guess as it was", /^Using @\[Clip One\], @\[Clip Two\]/.test(status["Paperclip Gang"] ?? ""), status["Paperclip Gang"]);
  await page.locator(".prod-cast-modal .modal-actions button", { hasText: "Review later" }).click();

  /* 4. progress and completion */
  const log = await logLines(page);
  const said = (re) => log.some((l) => re.test(l.text));
  check("4", "the log names each entry marked text only", TEXT_ONLY.every((n) => said(new RegExp(`Cast & Sets: ${n} marked text-only`))), log.map((l) => l.text).slice(-8).join(" | "));
  check("4", "the log says all four prompts were written", said(/Magic Prompt updated 4 of 4 prompt/));

  /* 5. after a restart */
  const shown = await page.evaluate(async (id) => {
    const p = await window.cascade.loadProduction(id);
    const out = {};
    for (const sc of p.scenes) for (const s of sc.shots) out[s.number] = await window.cascade.getBoardPrompt(id, s.id);
    return out;
  }, prodId);
  check("5", "every shot's board prompt is the written one", SHOTS.every((s) => String(shown[s.number] ?? "").includes(`WRITTEN ${s.number} (write 1):`)), JSON.stringify(shown));
  await quit(run);
  run = await launch();
  page = run.page;
  await openProduction(page);
  await sleep(800);
  await shot(page, "05-after-restart");
  const restarted = saved();
  check("5", "after a restart the written prompts are still saved and Magic is on", restarted.magicEnabled === true && SHOTS.every((s) => String(restarted.magicPrompts?.[s.id] ?? "").startsWith(`WRITTEN ${s.number} (write 1):`)));
  const restartedRows = Object.fromEntries((await reviewRows(page)).map((r) => [r.name, r.status]));
  await page.locator(".prod-cast-modal .modal-actions button", { hasText: "Review later" }).click();
  check("5", "after a restart the entries are still text only", TEXT_ONLY.every((n) => restartedRows[n] === "Text only — no reference will upload."), JSON.stringify(restartedRows));

  /* 6. a writing failure: the model fails for scene 2 (0300, 0400) */
  round = 2;
  failShots = new Set(["0300", "0400"]);
  await regenerateAll(page);
  const failedRun = saved();
  await page.locator(".prod-log-line.error").last().scrollIntoViewIfNeeded().catch(() => {});
  await shot(page, "06-write-failed");
  const failLog = await logLines(page);
  const summary = failLog.filter((l) => /Magic Prompt wrote 2 of 4 prompt/.test(l.text)).at(-1);
  check("6", "the run is reported as not a success, naming the shots left unwritten", !!summary?.error && /0300, 0400/.test(summary.text) && /Regenerate/.test(summary.text), summary?.text ?? failLog.map((l) => l.text).slice(-6).join(" | "));
  check("6", "each failed shot has its own error line", ["0300", "0400"].every((n) => failLog.some((l) => l.error && l.text.includes(`shot ${n} failed`))));
  check("6", "the shots that worked have this run's prompt", ["shot-0100", "shot-0200"].every((id) => String(failedRun.magicPrompts?.[id]).includes("(write 2)")));
  check("6", "the failed shots kept their previous prompt", ["shot-0300", "shot-0400"].every((id) => String(failedRun.magicPrompts?.[id]).includes("(write 1)")));
  check("6", "the log line for the failure is on screen", await page.locator(".prod-log-line.error").last().isVisible());

  round = 3;
  failShots = new Set();
  await regenerateAll(page);
  const retried = saved();
  check("6", "Regenerate all → Write fills them in", SHOTS.every((s) => String(retried.magicPrompts?.[s.id]).includes("(write 3)")), JSON.stringify(retried.magicPrompts));
  check("6", "…and says so", (await logLines(page)).at(-1)?.text.includes("Magic Prompt updated 4 of 4 prompt"));
  await shot(page, "07-retried");

  check("7", "no page errors", problems.length === 0, problems.join(" | "));
} catch (e) {
  check("run", "the run finished", false, String(e?.stack ?? e));
  try {
    if (run?.page) await shot(run.page, "zz-failure");
  } catch {
    /* ignore */
  }
} finally {
  if (run) await quit(run).catch(() => {});
  await stub.close?.();
  fs.writeFileSync(path.join(outDir, "requests.json"), JSON.stringify(sent, null, 2));
  fs.writeFileSync(path.join(outDir, "main.log"), Buffer.concat(processOutput).toString("utf8"));
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ checks, problems }, null, 2));
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed} of ${checks.length} passed. Report: ${path.join(outDir, "report.json")}`);
  exitCode = failed ? 1 : 0;
}
process.exit(exitCode);

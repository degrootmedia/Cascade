// Live check, PAID (about 95 Higgsfield credits): in the built app, one 5 s Seedance 2.5 draft at 480p
// with a reference image, then its upgrade to 1080p. The real, signed-in Higgsfield CLI that comes
// with Cascade is used (app/resources/higgsfield), with a profile and project of this check's own.
//
// It can be run again after any interruption and never pays twice:
//   - the profile and project are kept between runs (in the temp folder, under cascade-draft-live);
//   - a draft is sent only when the project has none AND Higgsfield's list of recent jobs holds no job
//     with this check's prompt. If it does, the script stops and says which job, and sends nothing;
//   - an upgrade is sent only when the project has no final and no upgrade on record as rendering
//     (and Cascade itself asks Higgsfield for an existing upgrade of the draft before it sends one).
//
//   npx electron-vite build --outDir _verify-build ; put { "main": "main/index.js" } in _verify-build/package.json
//   node scripts/draft-upgrade-live.mjs --app _verify-build          (add --fresh to start over with a new project)
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const ffmpeg = require("ffmpeg-static");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : d; };
const port = Number(arg("--port", "9395"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const hf = path.join(appDir, "resources", "higgsfield", process.platform === "win32" ? "hf.exe" : "hf");
if (!fs.existsSync(hf)) { console.error(`The Higgsfield CLI that comes with Cascade was not found at ${hf}.`); process.exit(2); }
const base = path.join(os.tmpdir(), "cascade-draft-live");
if (process.argv.includes("--fresh")) fs.rmSync(base, { recursive: true, force: true });
const userData = path.join(base, "profile"), folder = path.join(base, "ws");
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-draft-live`);
fs.mkdirSync(outDir, { recursive: true });

const PROD = "draftlive";
const M = "higgsfield-cli:seedance_2_5";
const PROMPT = "The red paper boat drifts slowly to the right across the calm pond, gentle ripples, locked-off camera.";
const doc = path.join(userData, "productions", `${PROD}.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, every = 1000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(every); } return false; };
const cli = (args) => { const r = spawnSync(hf, args, { encoding: "utf8", timeout: 120_000 }); if (r.status !== 0) throw new Error(`hf ${args.join(" ")} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 400)}`); return r.stdout; };
const balance = () => JSON.parse(cli(["account", "status", "--json"])).credits;
const recentVideoJobs = () => { const j = JSON.parse(cli(["generate", "list", "--video", "--size", "30", "--json"])); return Array.isArray(j) ? j : j.items ?? []; };

/* ---------- the project: one shot with a frame (the reference image) ---------- */
if (!fs.existsSync(doc)) {
  fs.mkdirSync(path.join(userData, "productions"), { recursive: true });
  for (const d of ["boards", "videos", "out", "references"]) fs.mkdirSync(path.join(folder, d), { recursive: true });
  // A plain picture made here: a blue pond, a red boat shape. Nothing of the user's is sent.
  execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "gradients=s=1280x720:c0=0x9fd3f5:c1=0x1e5aa8:x0=640:y0=0:x1=640:y1=720:d=1",
    "-vf", "drawbox=x=560:y=330:w=160:h=46:color=0xc81e1e:t=fill,drawbox=x=628:y=250:w=8:h=80:color=0x5a3a1a:t=fill,drawbox=x=636:y=256:w=60:h=44:color=0xf2f2f2:t=fill", "-frames:v", "1", path.join(folder, "boards/s1.jpg")]);
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: hf, mediaProvider: "higgsfield-cli" }));
  fs.writeFileSync(doc, JSON.stringify({
    meta: { id: PROD, name: "Draft live check", folder, createdAt: now, updatedAt: now }, currentStep: 3,
    visualStyle: "", styles: [], scenes: [{ number: 1, title: "Scene 1", shots: [{ id: "s1", number: "0100", audio: "", visual: "A red paper boat on a pond", durationSec: 5, graphMigrated: true,
      graphImageGens: [{ path: "boards/s1.jpg", prompt: "the frame", model: "m", at: now }], graphImageGenIndex: 0, graphOutputSource: "imagegen" }] }], characters: [], products: [], references: [],
    openArt: { model: "auto", resolution: "1k" }, status: {}, magicPrompts: {},
    assets: { scriptMd: "script.md", boardsDir: "boards", voiceoverDir: "voiceover", musicDir: "music", videosDir: "videos", outDir: "out", referencesDir: "references", assemblyDir: "assembly", modelsDir: "models" },
  }));
  console.log(`New project at ${folder}`);
} else console.log(`Continuing with the project at ${folder}`);

const shotDoc = () => JSON.parse(fs.readFileSync(doc, "utf8")).scenes[0].shots[0];
const takes = () => (shotDoc().graphVideoNodes ?? []).flatMap((n) => n.gens ?? []).concat(shotDoc().graphVideoGens ?? []);
const draftTake = () => takes().find((t) => t.draft) ?? takes().flatMap((t) => t.versions ?? []).find((t) => t.draft);
const finalTake = () => takes().find((t) => t.fromDraft);
const rows = () => { try { const j = JSON.parse(fs.readFileSync(path.join(userData, "generations", `${PROD}.json`), "utf8")); return Array.isArray(j) ? j : j.rows ?? []; } catch { return []; } };
const rendering = () => rows().filter((r) => r.state === "rendering");

const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
delete env.ELECTRON_RUN_AS_NODE; delete env.CASCADE_HIGGSFIELD_BUNDLED;
let child, page, failed = 0;
const say = (ok, name, got) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${got !== undefined ? `  ${JSON.stringify(got).slice(0, 900)}` : ""}`); };
const launch = async () => {
  child = spawnCascade(require("electron"), ["--force-device-scale-factor=1", launchDir], { cwd: base, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await sleep(500); } }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  for (let i = 0; i < 60 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools")); if (!page) await sleep(250); }
  await sleep(2500);
  await page.addStyleTag({ content: ".modal-backdrop:not(:has(.prod-graph-modal)):not(:has(.prod-video-panel)):not(:has(.prod-export-drafts)){display:none !important}" });
  await page.getByText("Production Assistant", { exact: true }).first().click();
  if (!(await page.locator(".prod-step").count())) await page.locator(".prod-card-open").first().click();
  await sleep(2000);
};
const card = () => page.locator(".prod-board").first();
const markText = () => card().locator(".draft-mark").first().evaluate((el) => el.textContent.replace(/\s+/g, " ").trim()).catch(() => null);
const shoot = (name) => page.screenshot({ path: path.join(outDir, name) });
const probe = (rel) => { const r = spawnSync(ffmpeg, ["-hide_banner", "-i", path.join(folder, rel)], { encoding: "utf8" }); const v = /Video: .*?(\d{3,5})x(\d{3,5})/.exec(r.stderr ?? ""), d = /Duration: ([\d:.]+)/.exec(r.stderr ?? ""); return v ? { width: Number(v[1]), height: Number(v[2]), duration: d?.[1], bytes: fs.statSync(path.join(folder, rel)).size } : null; };

try {
  const before = balance();
  console.log(`Credits before this run: ${before}`);
  await launch();

  /* ---- 1. The draft ---- */
  if (!draftTake() && !finalTake()) {
    if (rendering().length) {
      console.log(`A job of this project is on record as still rendering (${rendering().map((r) => r.receipt?.historyId).join(", ")}): waiting for it, sending nothing.`);
    } else {
      const twin = recentVideoJobs().find((j) => typeof j.params?.prompt === "string" && j.params.prompt.startsWith(PROMPT) && !/fail|cancel|nsfw/i.test(j.status ?? ""));
      if (twin) throw new Error(`Higgsfield already holds a job with this check's prompt (${twin.id}, ${twin.status}, made ${twin.created_at}) that this project does not have. Nothing was sent. Bring it in with "Find lost generations", or run with --fresh after deciding it is not wanted.`);
      await card().locator(".prod-board-video").click();
      await page.locator(".prod-video-panel").waitFor({ timeout: 15000 });
      await until(async () => (await page.locator(`.prod-video-panel select[title="Video model"] option[value="${M}"]`).count()) === 1, 60000);
      await page.locator('.prod-video-panel select[title="Video model"]').selectOption(M);
      const res = page.locator(".prod-video-panel .prod-video-row select").first();
      await until(async () => (await res.locator('option[value="480p"]').count()) === 1, 60000);
      await res.selectOption("480p");
      const labels = await res.locator("option").evaluateAll((os) => os.map((o) => `${o.value}=${o.textContent.trim()}`));
      say(labels.includes("480p=480p Draft"), "live schema: the dialog offers 480p as \"480p Draft\"", labels);
      await page.locator(".prod-video-prompt").click(); await page.keyboard.press("Control+A"); await page.keyboard.type(PROMPT);
      const go = page.locator(".prod-video-panel .prod-edit-go");
      await until(async () => /\d/.test((await go.textContent()) ?? "") && !/Updating/.test((await page.locator(".prod-video-cost").textContent().catch(() => "")) ?? ""), 60000);
      await sleep(2500);
      console.log(`Generate button, live: "${(await go.textContent()).replace(/\s+/g, " ").trim()}"   ${(await page.locator(".prod-video-cost").textContent().catch(() => "")).replace(/\s+/g, " ").trim()}`);
      await shoot("01-dialog-live-cost.png");
      console.log(`Prompt in the dialog: "${(await page.locator(".prod-video-prompt").first().evaluate((el) => (el.value ?? el.textContent ?? "").replace(/\s+/g, " ").trim())).slice(0, 300)}"`);
      if (process.argv.includes("--dry")) throw new Error("Dry run (--dry): stopped before the first paid step. Nothing was sent.");
      console.log("Sending the draft (this is the first paid step)…");
      await go.click();
    }
    const got = await until(() => !!draftTake(), 25 * 60_000, 3000);
    if (!got) throw new Error(`No draft landed within 25 minutes. Rows on record: ${JSON.stringify(rows().map((r) => ({ state: r.state, job: r.receipt?.historyId })))}. Run again to keep waiting: nothing will be sent again.`);
  } else console.log("The project already has its draft: not sent again.");
  const d = draftTake();
  const afterDraft = balance();
  if (!finalTake()) {
    say(!!d && /^seedance/.test(d.draft.submitted?.model ?? "") && d.draft.submitted.args.includes("--draft"), "the clip is recorded as a draft with what was sent", d && { path: d.path, jobId: d.draft.jobId, createdAt: d.draft.createdAt, expiresAt: d.draft.expiresAt, args: d.draft.submitted?.args, media: d.draft.submitted?.media, credits: d.draft.credits, size: d.size });
    say(probe(d.path)?.height === 480, "the draft file on disk", probe(d.path));
    await until(async () => /Draft/i.test((await markText()) ?? ""), 20000);
    console.log(`Mark on the storyboard card: "${await markText()}"   credits now ${afterDraft} (draft took ${Math.round((before - afterDraft) * 100) / 100} in this run)`);
    await shoot("02-draft-on-card.png");
  }

  /* ---- 2. The upgrade ---- */
  if (!finalTake()) {
    const out = rows().find((r) => r.state === "rendering" && r.receipt?.finalizesDraft === d.draft.jobId);
    if (out) console.log(`An upgrade of this draft is on record as rendering (${out.receipt.historyId}): waiting for it, sending nothing.`);
    else {
      await card().locator(".draft-bar-btn, .draft-chip").first().click();
      await page.locator("[data-draft-panel]").waitFor({ timeout: 15000 });
      const label = async () => (await page.locator("[data-draft-confirm]").textContent()).trim();
      await until(async () => !/Checking/.test(await label()), 90000);
      const rowsShown = await page.evaluate(() => [...document.querySelectorAll("[data-draft-panel] [data-choice]")].map((el) => `${el.dataset.choice} | ${el.textContent.replace(/\s+/g, " ").trim()}`));
      say(/^Upgrade to 1080p · [\d.,]+ credits$/.test(await label()), "the panel, with live prices", { button: await label(), rows: rowsShown });
      await shoot("03-panel-live-prices.png");
      if (!/^Upgrade to 1080p · /.test(await label())) throw new Error("The panel does not offer the 1080p upgrade: nothing was sent.");
      console.log("Sending the upgrade (the second and last paid step)…");
      await page.locator("[data-draft-confirm]").click();
      await sleep(4000);
      console.log(`Mark while it runs: "${await markText()}"`);
      await shoot("04-upgrading.png");
    }
    const got = await until(() => !!finalTake(), 30 * 60_000, 3000);
    if (!got) throw new Error(`No final landed within 30 minutes. Rows on record: ${JSON.stringify(rows().map((r) => ({ state: r.state, job: r.receipt?.historyId, finalizes: r.receipt?.finalizesDraft })))}. Run again to keep waiting: nothing will be sent again.`);
  } else console.log("The project already has its final: not sent again.");

  /* ---- 3. What is there now ---- */
  await sleep(3000);
  const f = finalTake(), kept = f.versions?.[0], s = shotDoc();
  // A classic generation keeps no `videoPath`: the shot's clip is the take
  // its output node points at (`graphOutputVideoNodeId` + that node's `genIndex`).
  const outNode = (s.graphVideoNodes ?? []).find((n) => n.id === (s.graphOutputVideoNodeId ?? "vid0"));
  const shown = outNode?.gens?.[outNode.genIndex ?? 0]?.path;
  say(s.graphOutputSource === "videogen" && shown === f.path && takes().length === 1, "the final is the shot's clip, in the draft's slot (one take on the node)", { output: s.graphOutputSource, node: outNode?.id, shown, takes: takes().length });
  say(!!kept?.draft?.replacedBy && kept.draft.replacedBy.path === f.path && f.fromDraft.jobId === kept.draft.jobId, "lineage both ways", { final: { path: f.path, jobId: f.jobId, fromDraft: f.fromDraft, size: f.size }, draft: { path: kept?.path, jobId: kept?.draft?.jobId, replacedBy: kept?.draft?.replacedBy } });
  const pd = probe(kept.path), pf = probe(f.path);
  say(pd?.width === 854 && pd?.height === 480 && pf?.width === 1920 && pf?.height === 1080, "files on disk: draft 854x480, final 1920x1080", { draft: pd, final: pf });
  for (const [name, rel] of [["draft", kept.path], ["final", f.path]]) for (const t of ["0.5", "2.5", "4.5"])
    execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-ss", t, "-i", path.join(folder, rel), "-frames:v", "1", "-vf", "scale=960:540", path.join(outDir, `frame-${name}-${t}s.png`)]);
  execFileSync(ffmpeg, ["-y", "-loglevel", "error", ...["0.5", "2.5", "4.5"].flatMap((t) => ["-i", path.join(outDir, `frame-draft-${t}s.png`), "-i", path.join(outDir, `frame-final-${t}s.png`)]),
    "-filter_complex", "[0][1]hstack[a];[2][3]hstack[b];[4][5]hstack[c];[a][b][c]vstack=inputs=3,scale=1280:-1", "-frames:v", "1", path.join(outDir, "compare-draft-left-final-right.png")]);
  await until(async () => (await card().locator(".draft-mark").count()) === 0, 20000);
  say((await card().locator(".draft-mark").count()) === 0, "the storyboard card shows the final, with no draft mark");
  await shoot("05-final-on-card.png");
  const jobsNow = recentVideoJobs().filter((j) => j.id === kept.draft.jobId || j.params?.draft_job_id === kept.draft.jobId);
  say(jobsNow.filter((j) => j.params?.draft_job_id === kept.draft.jobId).length === 1, "Higgsfield holds exactly one upgrade of this draft", jobsNow.map((j) => ({ id: j.id, status: j.status, draft: j.params?.draft, draft_job_id: j.params?.draft_job_id, resolution: j.params?.resolution, size: `${j.params?.width}x${j.params?.height}`, medias: (j.params?.medias ?? []).length })));
  const after = balance();
  console.log(`Credits: before this run ${before}, after the draft ${afterDraft}, now ${after} (this run took ${Math.round((before - after) * 100) / 100}).`);
  await page.evaluate(() => window.close()).catch(() => {});
} catch (e) { failed++; console.log("STOPPED:", String(e?.message ?? e).slice(0, 1200)); try { await shoot("99-stopped.png"); } catch { /* no page */ } } finally {
  // Close the window as a user does, so whatever is being written is finished; kill only if that does not end it.
  const gone = child ? new Promise((r) => child.once("exit", r)) : Promise.resolve();
  try { await page?.evaluate(() => window.close()); } catch { /* already closed */ }
  if (!(await Promise.race([gone.then(() => true), sleep(12000).then(() => false)]))) { try { child?.kill(); } catch { /* gone */ } }
}
console.log(outDir);
console.log(`Project kept at ${base}`);
process.exit(failed ? 1 : 0);

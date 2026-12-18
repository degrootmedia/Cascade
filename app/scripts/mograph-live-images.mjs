/**
 * Live check of Mograph Suite's images, on the REAL profile: the user's
 * own model, art generator and accounts. SPENDS REAL CREDITS. Close Cascade
 * first (two clients refreshing one OAuth token would sign each other out).
 *
 *   npm run build
 *   node scripts/mograph-live-images.mjs [photos] [software] [--port 9347]
 *
 *   photos     a 5 second script with two photo shots, which never says to generate
 *              anything: the assistant must make the photos itself, without a question
 *   software   a 5 second demo of real software, with nothing to show of it: the
 *              assistant must not generate an image
 *
 * Storyboard first (#53): each brief goes to a new video, so it first gets a
 * storyboard; the script approves it in the Storyboard tab, as the artist does,
 * and then waits for the build. Every permission the app asks for is refused, and written down. Mograph Suite is a
 * tool of a production: the videos go into the user's production "Live checks" (made in
 * tasks/live-productions/ when they have none of that name) and stay there. Output:
 * tasks/screenshots/<timestamp>-mograph-live/.
 */
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { composerBox, liveProduction, openInProduction, typeIn, waitTitle } from "./mograph-verify-objects.mjs";
import { approveInUi } from "./mograph-verify-storyboard.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const at = process.argv.indexOf("--port");
const port = at > 0 ? process.argv[at + 1] : "9347";

const SCENARIOS = {
  photos: {
    title: "Live check: photos",
    prompt: `Make this 5 second video:
Shot 1 (0 to 2.5 s): photo of a misty pine forest at dawn. Text: "Get out there."
Shot 2 (2.5 to 5 s): photo of a hiker on a ridge at sunrise. Text: "Trailhead Coffee"`,
    judge: (r) => [
      ["it generated the photos itself", r.images.length >= 2],
      ["without asking for permission, or for photos", r.refused.length === 0 && r.images.length > 0],
      ["both shots of the video show a generated image", r.shown.length >= 2],
      ["the video is 5 seconds long", r.spec.meta.durationMs === 5000],
      ["the cost readout has the images' credits", /\d images?, [\d.,]+ credits? billed by/.test(r.cost)],
    ],
  },
  software: {
    title: "Live check: software",
    prompt: "Make a 5 second demo video of the billing page of our app, Ledgerly: zoom to the Upgrade button and click it.",
    judge: (r) => [["it generated no image of the software", r.images.length === 0 && !r.tools.includes("mograph_generate_images")]],
  },
};

const wanted = process.argv.slice(2).filter((a) => SCENARIOS[a]);
if (!wanted.length) {
  console.error(`Say what to check: ${Object.keys(SCENARIOS).join(", ")}. This spends real credits.`);
  process.exit(2);
}
const outDir = path.resolve(appDir, "../tasks/screenshots", `${new Date().toISOString().replace(/[:.]/g, "-")}-mograph-live`);
/** The production the videos go into (Mograph Suite's videos belong to one). */
const PRODUCTION = "Live checks";
/** Where it is made (in a folder of its name) when the user has none of that name. */
const productionParent = path.resolve(appDir, "../tasks/live-productions");
fs.mkdirSync(outDir, { recursive: true });

const env = { ...process.env, CASCADE_DEBUG_PORT: port };
delete env.ELECTRON_RUN_AS_NODE;
delete env.CASCADE_USER_DATA;
const child = spawnCascade(require("electron"), [appDir], { env, stdio: "ignore", realProfile: true });
const exited = new Promise((r) => child.once("exit", r));
let failed = 0;
let page;
try {
  let browser;
  for (let i = 0; i < 60 && !browser; i++) browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => sleep(500));
  for (let i = 0; i < 60 && !page; i++) {
    page = browser?.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  await page.waitForLoadState("domcontentloaded");
  // The generator counts as connected once it has listed its tools.
  let models = [];
  for (let i = 0; i < 60 && !models.length; i++) {
    models = await page.evaluate(() => window.cascade.listOpenArtModels());
    if (!models.length) await sleep(1000);
  }
  if (!models.length) throw new Error("The art generator selected in Settings is not connected.");
  console.log(`Art generator connected, ${models.length} models.`);

  for (const key of wanted) {
    const { title, prompt, judge } = SCENARIOS[key];
    const production = await liveProduction(page, PRODUCTION, productionParent);
    const id = (await page.evaluate(({ p, t }) => window.cascade.createMograph(p, t), { p: production.id, t: title })).id;
    await openInProduction(page, production.id, "mograph", id);
    await waitTitle(page, title, 15_000);
    const box = composerBox(page);
    const refused = [];
    const started = Date.now();
    /** Wait for the request just started to end (at most 12 minutes), refusing every permission it asks for. */
    const finish = async () => {
      await page.locator(".mg-composer .stop").waitFor({ timeout: 15_000 });
      const from = Date.now();
      while (Date.now() - from < 12 * 60_000 && !(await page.locator(".mg-composer .send").count())) {
        const ask = page.locator(".approval-detail");
        if (await ask.count()) {
          refused.push(await ask.first().textContent());
          await page.locator("button.danger", { hasText: /deny/i }).first().click();
        }
        await sleep(1000);
      }
    };
    await typeIn(page, box, prompt);
    await box.press("Enter");
    await finish();
    // Storyboard first (#53): a new video's brief gets a storyboard and stops. Approve it in the Storyboard tab, as
    // the artist does (scripts/mograph-verify-storyboard.mjs), and wait for the build that starts.
    const proposed = (await page.evaluate((pid) => window.cascade.openMograph(pid), id)).storyboard;
    const boarded = proposed?.status === "proposed";
    if (boarded) {
      await approveInUi(page);
      await finish();
    }
    const p = await page.evaluate((pid) => window.cascade.openMograph(pid), id);
    const images = p.assets.filter((a) => a.prompt);
    const result = {
      scenario: key, id, seconds: Math.round((Date.now() - started) / 1000), prompt, refused, spec: p.spec,
      storyboard: { proposed: boarded, shots: proposed?.revisions.at(-1)?.shots.map((s) => `${s.id} ${s.startMs}-${s.endMs}`) ?? [], built: p.storyboard?.built?.rev ?? null },
      tools: p.display.filter((d) => d.kind === "tool").map((d) => d.name),
      images: images.map((a) => ({ rel: a.rel, size: `${a.width}x${a.height}`, prompt: a.prompt })),
      shown: p.spec.elements.filter((e) => images.some((a) => a.rel === e.src)).map((e) => e.id),
      reply: p.display.filter((d) => d.kind === "assistant" || d.kind === "notice").map((d) => d.text),
      cost: (await page.locator('[data-testid="mograph-cost"]').textContent().catch(() => "")) ?? "",
    };
    fs.writeFileSync(path.join(outDir, `${key}.json`), JSON.stringify(result, null, 2));
    await page.screenshot({ path: path.join(outDir, `${key}.png`) });
    for (const ms of [1200, 3800]) {
      const ruler = await page.locator('[data-testid="mograph-ruler"]').boundingBox();
      await page.mouse.click(ruler.x + (ms / p.spec.meta.durationMs) * ruler.width, ruler.y + ruler.height / 2);
      await sleep(800);
      await page.screenshot({ path: path.join(outDir, `${key}-at-${ms}ms.png`) });
    }
    console.log(`\n${key}: ${result.seconds} s, tools: ${result.tools.join(", ")}\n  ${result.cost}`);
    const board = ["it proposed a storyboard first (approved here before the build)", boarded];
    for (const [name, ok] of [board, ...judge(result)]) {
      if (!ok) failed++;
      console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    }
  }
} catch (e) {
  failed++;
  console.error(`FAIL  ${e.stack ?? e}`);
} finally {
  // Close it as a user would: a kill can lose what Chromium has not written yet.
  await page?.evaluate(() => window.close()).catch(() => undefined);
  if ((await Promise.race([exited.then(() => "exited"), sleep(20_000)])) !== "exited") {
    console.error("The app did not close by itself and was stopped.");
    child.kill();
  }
}
console.log(`\n${outDir}`);
process.exit(failed ? 1 : 0);

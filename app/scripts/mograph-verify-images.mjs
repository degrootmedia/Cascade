/**
 * Part of mograph-verify.mjs (run that): images the assistant makes with the
 * user's art generator. The generator is a stand-in that costs no credits:
 * node.exe poses as the Higgsfield CLI and runs the file named after the
 * subcommand in the app's working folder.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

/** Start the stand-in. The app must run in `cwd` with `settings` in its profile. */
export async function startArt(dir, ffmpegBin) {
  fs.mkdirSync(dir, { recursive: true });
  const png = (name, filter) => {
    const made = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", filter, "-frames:v", "1", path.join(dir, name)], { encoding: "utf8" });
    if (made.status !== 0) throw new Error(`Could not make a stand-in picture: ${made.stderr}`);
    return fs.readFileSync(path.join(dir, name));
  };
  // A blue backdrop, and a red square cut out on nothing.
  const pictures = { backdrop: png("backdrop.png", "color=0x2266cc:s=1344x768"), cutout: png("cutout.png", "color=0xdd2233:s=200x200,format=rgba,pad=400:400:100:100:color=black@0") };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(/cutout/.test(req.url) ? pictures.cutout : pictures.backdrop);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const log = path.join(dir, "orders.jsonl");
  const write = (name, code) => fs.writeFileSync(path.join(dir, name), code);
  write("version", `console.log("1.0.0")`);
  write("account", `console.log(JSON.stringify({ status: "ok", email: "x", credits: 50 }))`);
  write(
    "model",
    `const model = { job_type: "stand_in", name: "Stand-in Image", type: "image" };
console.log(JSON.stringify(process.argv[2] === "list" ? (process.argv.includes("--video") ? [] : [model]) : { ...model, parameters: [
  { name: "prompt", type: "string", required: true }, { name: "aspect_ratio", type: "string", enum: ["1:1", "16:9", "9:16"] },
  { name: "resolution", type: "string", enum: ["1k", "2k"] }, { name: "background", type: "string", enum: ["auto", "transparent"] } ], medias: [{ roles: ["image_references"] }] }));`
  );
  // The job's id says which picture it is, and whether it is a slow one.
  write(
    "generate",
    `const [, , what, id] = process.argv; const all = process.argv.join(" ");
if (what === "cost") console.log(JSON.stringify({ credits: 2.5 }));
else if (what === "create") {
  require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(3)) + "\\n");
  console.log(JSON.stringify({ id: (/slow/.test(all) ? "5" : "1") + (/transparent/.test(all) ? "c" : "b") + "111111-2222-4333-8444-" + String(Date.now()).slice(-12), status: "queued" }));
} else setTimeout(() => console.log(JSON.stringify({ id, status: "completed", result_url: "http://127.0.0.1:${server.address().port}/" + (id[1] === "c" ? "cutout" : "backdrop") + ".png" })), id[0] === "5" ? 8000 : 300);`
  );
  return {
    cwd: dir,
    settings: { higgsfieldCliBinary: process.execPath, mediaProvider: "higgsfield-cli" },
    orders: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
    close: () => server.close(),
  };
}

const spec = (backdrop, kite) => ({
  version: 1,
  kind: "2d",
  approach: { id: "pictures", reason: "A mood piece told with two generated pictures and a line of text." },
  meta: { title: "Kites", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "sky", type: "image", src: backdrop, props: { x: 0, y: 0, width: 1280, height: 720 } },
    { id: "kite", type: "image", src: kite, props: { x: 200, y: 120, width: 400, height: 400 } },
    { id: "line", type: "text", text: "Let it fly", fontWeight: 700, props: { x: 700, y: 300, width: 520, fontSize: 88, color: "#ffffff" } },
  ],
  tracks: [
    // The push ends where the storyboard's final hold (the last 0.8 s) begins.
    { target: "sky", property: "scale", keyframes: [{ t: 0, value: 1 }, { t: 3200, value: 1.1 }] },
    { target: "kite", property: "y", keyframes: [{ t: 0, value: 240 }, { t: 3000, value: 120, ease: "inOutSine" }] },
  ],
});

/** The stand-in model's side of the two requests below. */
export const kiteTurns = [];
export function answerKites(turn, use, usage) {
  kiteTurns.push(turn);
  if (/slow/.test(turn.text)) return { blocks: [use("mograph_generate_images", { images: [{ prompt: "a slow sunset", name: "sunset" }] })], usage: usage(5000, 60) };
  if (turn.results.length === 0) {
    const images = [
      { prompt: "a wide blue sky over a beach, room for text on the right", style: "35mm photo", name: "sky", resolution: "2k" },
      { prompt: "a red kite, seen from below", name: "kite", shape: "1:1", transparent: true },
    ];
    return { blocks: [use("mograph_generate_images", { images })], usage: usage(5000, 120) };
  }
  if (turn.results.length === 1) {
    const [backdrop, kite] = turn.results[0].match(/assets\/\S+\.png/g) ?? [];
    return { blocks: [use("mograph_set_spec", { spec: spec(backdrop, kite) })], usage: usage(6000, 500) };
  }
  return { blocks: [{ type: "text", text: "**Approach:** pictures, two of them generated." }], usage: usage(6500, 40) };
}

export async function verifyImages(h) {
  const { page, check, shot, sleep, project, art, sendPrompt, stageFrame, scrubTo } = h;
  await page.evaluate(() => window.cascade.createMograph("Kites"));
  await page.reload();
  await page.locator('.view-tabs [role="tab"]', { hasText: "Mograph Assistant" }).click();
  await page.locator(".mg-project", { hasText: "Kites" }).click();
  await page.waitForFunction(() => document.querySelector(".mg-head h2")?.textContent === "Kites", null, { timeout: 10_000 });
  const id = (await page.evaluate(() => window.cascade.listMographs())).find((p) => p.title === "Kites").id;
  const idle = () => page.locator(".mg-composer .send").waitFor({ timeout: 60_000 });
  const asked = page.locator(".approval-detail");

  await sendPrompt(page, "Make a short film about kites.");
  await page.locator(".mg-composer .stop").waitFor({ timeout: 10_000 });
  await idle();
  const orders = art.orders();
  const flag = (o, name) => o[o.indexOf(`--${name}`) + 1];
  check("10", "the assistant ordered its pictures from the active art generator, in the shape, size and background it wanted", orders.length === 2 && orders.some((o) => flag(o, "aspect_ratio") === "16:9" && flag(o, "resolution") === "2k") && orders.some((o) => flag(o, "aspect_ratio") === "1:1" && flag(o, "background") === "transparent"), orders.map((o) => o.slice(3).join(" ")).join(" | "));
  check("10", "nobody was asked for permission, and the pictures went back to the model to look at", (await asked.count()) === 0 && kiteTurns[1]?.images === 2, `${kiteTurns[1]?.images} attached`);
  const p = await project(page, id);
  check("10", "both are in the project's assets, marked with what was asked for", p.assets.length === 2 && p.assets.every((a) => a.prompt && a.width), p.assets.map((a) => `${a.rel} ${a.width}x${a.height}`).join(", "));
  check("10", "the style it wanted is part of the order", orders.some((o) => /Style: 35mm photo/.test(flag(o, "prompt"))), flag(orders[0], "prompt"));
  check("10", "the cost line counts them, with their price and who bills for them", /2 images, 5 credits billed by Higgsfield/.test((await page.locator('[data-testid="mograph-cost"]').textContent()) ?? ""), (await page.locator('[data-testid="mograph-cost"]').textContent()) ?? "");
  await scrubTo(page, 3000, 4000);
  const drawn = await stageFrame(page).evaluate(() => [...document.querySelectorAll('[data-el="sky"] img, img[data-el="sky"], [data-el="kite"] img, img[data-el="kite"]')].map((i) => i.naturalWidth));
  check("10", "the video shows them", JSON.stringify(drawn) === "[1344,400]", JSON.stringify(drawn));
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  await sleep(600);
  await shot(page, "40-generated-images");
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  await sendPrompt(page, "Now a slow one, with kites at sunset.");
  for (let i = 0; i < 100 && art.orders().length < 3; i++) await sleep(100);
  await sleep(800);
  const before = Date.now();
  await page.locator(".mg-composer .stop").click();
  await idle();
  const took = Date.now() - before;
  const then = (await project(page, id)).assets.length;
  for (let i = 0; i < 60 && (await project(page, id)).assets.length < 3; i++) await sleep(500);
  const late = (await project(page, id)).assets.map((a) => a.name);
  check("10", "Stop works at once while a picture is being made, and the picture, which is paid for, still arrives", took < 2500 && then === 2 && late.includes("sunset.png") && art.orders().length === 3, `stopped in ${took} ms; then ${late.join(", ")}; ${art.orders().length} orders in all`);
}

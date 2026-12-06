/**
 * Part of mograph-verify.mjs (run that): the blocks on the timeline that say when
 * an object, or everything in a folder, is on screen. Trimmed with a real mouse;
 * checked in the spec, the preview and recorded frames.
 */
import { openNew } from "./mograph-verify-objects.mjs";

const card = (id, x, fill, more = {}) => ({ id, type: "shape", shape: "rect", props: { x, y: 260, width: 160, height: 160, fill }, ...more });
const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Cards that come and go, to trim." },
  meta: { title: "Blocks", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    card("red", 100, "#cc3344", { folder: "Pair" }),
    { id: "tick", type: "lottie", src: "lottie:checkmark", folder: "Pair", start: 0, props: { x: 400, y: 260, width: 160, height: 160 } },
    card("blue", 700, "#3366cc"),
  ],
  tracks: [
    { target: "blue", property: "y", keyframes: [{ t: 0, value: 260 }, { t: 1000, value: 300, ease: "outCubic" }, { t: 3500, value: 200 }] },
    { target: "red", property: "rotate", keyframes: [{ t: 0, value: 0 }, { t: 3500, value: 10 }] },
  ],
};

/** The same in 3D: what is trimmed there is not a node of the page. */
const space = {
  ...scene,
  kind: "3d",
  approach: { id: "three", reason: "A cube in space that is trimmed." },
  meta: { ...scene.meta, title: "Blocks 3D" },
  elements: [
    { id: "cam", type: "camera", props: { x: 0, y: 0, z: 4 } },
    { id: "cube", type: "mesh", geometry: "box", props: { color: "#ff2222" } },
  ],
  tracks: [],
};

export async function verifyBlocks(h) {
  const { page, check, shot, sleep, project, stageFrame, centerOf, scrubTo, stillAt } = h;
  let id = await openNew(page, scene);
  const specOf = async () => (await project(page, id)).spec;
  const element = async (name) => (await specOf()).elements.find((e) => e.id === name);
  const undo = async () => {
    await page.locator('[data-testid="mograph-undo"]').click();
    await sleep(1100);
  };
  const end = (key, side) => page.locator(`[data-clip="${key}"] [data-clip-end="${side}"]`);
  const ruler = async () => page.locator('[data-testid="mograph-ruler"]').boundingBox();
  /** Drag an end of a block to an instant, and look before letting go. */
  const drag = async (key, side, ms, look = async () => undefined) => {
    const from = centerOf(await end(key, side).boundingBox());
    const now = await page.locator(`[data-clip="${key}"]`).boundingBox();
    const r = await ruler();
    const to = from.x + (r.x + (ms / 4000) * r.width) - (side === "start" ? now.x : now.x + now.width);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + ((to - from.x) * i) / 8, from.y);
    await sleep(300);
    const seen = await look();
    await page.mouse.up();
    await sleep(1100);
    return seen;
  };
  /** Which objects can be seen in the preview, at the playhead. */
  const seen = () =>
    stageFrame(page).evaluate(() =>
      [...document.querySelectorAll("[data-el]")]
        .filter((e) => {
          for (let n = e; n instanceof Element; n = n.parentElement) if (getComputedStyle(n).opacity === "0") return false;
          return getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).display !== "none";
        })
        .map((e) => e.dataset.el)
        .sort()
        .join(" "),
    );
  const seenAt = async (...times) => {
    const out = [];
    for (const ms of times) {
      await scrubTo(page, ms, 4000);
      out.push(await seen());
    }
    return out.join(" | ");
  };
  /** The color of a pixel of a recorded frame. */
  const pixel = async (ms, x, y) => {
    const png = (await stillAt(id, ms)).toString("base64");
    return page.evaluate(
      async ([data, px, py]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        return [...g.getImageData(Math.round(px * img.width), Math.round(py * img.height), 1, 1).data].slice(0, 3);
      },
      [png, x / 1280, y / 720],
    );
  };

  /* ---------- the blocks ---------- */
  const widths = await page.locator(".mg-clip").evaluateAll((l) => l.map((e) => Math.round(e.getBoundingClientRect().width)));
  const lane = Math.round((await ruler()).width);
  check("19", "every object and folder has a block, as long as the video until it is trimmed", widths.length === 4 && widths.every((w) => Math.abs(w - lane) <= 1), `${widths.join(", ")} px of ${lane}`);

  /* ---------- an object ---------- */
  const tracks = JSON.stringify(scene.tracks);
  await scrubTo(page, 3000, 4000);
  await stageFrame(page).evaluate(() => (document.querySelector('[data-el="blue"]').dataset.mark = "same"));
  const during = await drag("blue", "end", 2000, async () => ({ time: await page.locator('[data-testid="mograph-trim-time"]').textContent(), seen: await seen(), width: (await page.locator('[data-clip="blue"]').boundingBox()).width }));
  await shot(page, "80-block-trimmed");
  const out = (await element("blue")).out;
  check("19", "while the end is dragged, its time, the block and the preview follow", during.time === "0:02.00" && during.seen === "red tick" && Math.abs(during.width - lane / 2) < 2, `${during.time}; block ${Math.round(during.width)} px; on screen at 3 s: ${during.seen}`);
  const after = await seenAt(0, 1900, 2000, 3900);
  const bluePixel = [await pixel(1000, 780, 380), await pixel(3000, 780, 290)];
  check("19", "trimmed at its end, the object is gone from there on, in the preview and in recorded frames", out === 2000 && after === "blue red tick | blue red tick | red tick | red tick" && bluePixel[0].join() === "51,102,204" && bluePixel[1].join() === "13,17,23", `out ${out}; ${after}; recorded ${bluePixel.map((p) => p.join(" ")).join(", then ")}`);
  const idle = await page.locator('[data-object="blue"] .mg-kf.idle').count();
  const kept = JSON.stringify((await specOf()).tracks) === tracks;
  check("19", "its keyframes are all still there; the one outside is dimmed", kept && idle === 1, `${idle} dimmed`);
  await undo();
  check("19", "one undo takes the trim back", (await element("blue")).out === undefined);

  await drag("blue", "end", 2000);
  await drag("blue", "start", 1000);
  const both = await element("blue");
  const inside = await seenAt(0, 900, 1000, 1900, 2100);
  check("19", "its start can be trimmed the same way", both.in === 1000 && both.out === 2000 && inside === "red tick | red tick | blue red tick | blue red tick | red tick", inside);
  await drag("blue", "end", 4100);
  await drag("blue", "start", -100);
  const back = await element("blue");
  const all = await seenAt(0, 2500, 4000);
  const rebuilt = await stageFrame(page).evaluate(() => document.querySelector('[data-el="blue"]').dataset.mark !== "same");
  check("19", "dragged back out, it is there throughout again, with its keyframes", back.in === undefined && back.out === undefined && all === Array(3).fill("blue red tick").join(" | ") && JSON.stringify((await specOf()).tracks) === tracks && !rebuilt, rebuilt ? "the preview was built again" : all);

  /* ---------- a folder ---------- */
  await drag("folder:Pair", "end", 2500);
  await drag("folder:Pair", "start", 500);
  const folder = (await specOf()).folders?.Pair;
  const pair = await seenAt(400, 500, 2400, 2500);
  await shot(page, "81-folder-trimmed");
  check("19", "a trimmed folder hides and shows everything in it together", folder?.in === 500 && folder?.out === 2500 && pair === "blue | blue red tick | blue red tick | blue", `${JSON.stringify(folder)}; ${pair}`);
  await drag("red", "end", 1500);
  await drag("tick", "start", 1000);
  const overlap = await seenAt(400, 900, 1100, 1600, 2600);
  check("19", "an object in it shows where its own time and the folder's overlap", overlap === "blue | blue red | blue red tick | blue tick | blue", overlap);
  // Closed, a folder still has its block, and its keyframes can be told from its ends.
  await page.getByRole("button", { name: "Collapse folder Pair", exact: true }).click();
  await drag("folder:Pair", "start", -100);
  const open = (await specOf()).folders?.Pair;
  check("19", "it works on a closed folder too, next to a keyframe at the very start", open?.in === undefined && open?.out === 2500 && JSON.stringify((await specOf()).tracks) === tracks, JSON.stringify(open));
  await page.getByRole("button", { name: "Expand folder Pair", exact: true }).click();

  /* ---------- a closed object, and the menus that moved ---------- */
  await page.getByRole("button", { name: "Collapse blue", exact: true }).click();
  await drag("blue", "start", 700);
  const closed = await element("blue");
  check("19", "a closed object's start is trimmed, not its first keyframe", closed.in === 700 && JSON.stringify((await specOf()).tracks) === tracks, `in ${closed.in}`);
  const blues = page.locator('[data-object="blue"]');
  const first = centerOf(await blues.locator(".mg-kf-all").nth(1).boundingBox());
  const r = await ruler();
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  await page.mouse.move(first.x + r.width / 16, first.y, { steps: 4 });
  await page.mouse.up();
  await sleep(1100);
  const moved = (await specOf()).tracks[0].keyframes[1].t;
  check("19", "and its keyframes are still moved by dragging them", Math.abs(moved - 1250) < 40 && (await element("blue")).in === 700, `1000 → ${moved} ms`);
  await page.getByRole("button", { name: "Expand blue", exact: true }).click();
  await page.locator('select[aria-label="Animate a property of blue"]').selectOption("scale");
  await sleep(1100);
  check("19", "the menu to animate another property is beside the name", (await specOf()).tracks.some((t) => t.target === "blue" && t.property === "scale"));

  /* ---------- 3D ---------- */
  id = await openNew(page, space);
  await drag("cube", "end", 2000);
  const cube = [await pixel(1000, 640, 360), await pixel(3000, 640, 360)];
  check("19", "a 3D object is trimmed too; a camera has no block", cube[0][0] > 60 && cube[1].join() === "13,17,23" && (await page.locator('[data-clip="cam"]').count()) === 0, `recorded ${cube.map((p) => p.join(" ")).join(", then ")}`);
}

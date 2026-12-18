/**
 * Part of mograph-verify.mjs (run that): drag and drop in the Mograph editor,
 * with the browser's own drag input, so only what a person could do passes.
 * Needs the open project to have pictures the assistant made.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export async function verifyDrops({ page, check, shot, sleep, project, scratch, ffmpegBin }) {
  const cdp = await page.context().newCDPSession(page);
  const id = await page.locator('[data-testid="mograph-root"]').getAttribute("data-project-id"); // the video open in the editor
  const center = async (l) => {
    const b = await l.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const sideTab = (name) => page.locator(".mg-side-tab", { hasText: name });
  const lit = (sel) => page.evaluate((s) => !!document.querySelector(s)?.classList.contains("mg-drop"), sel);
  const rels = async () => (await project(page, id)).assets.map((a) => a.rel);

  const make = (name, ...args) => {
    const file = path.join(scratch, name);
    const r = spawnSync(ffmpegBin, ["-y", "-loglevel", "error", "-f", "lavfi", ...args, file], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`Could not make ${name}: ${r.stderr}`);
    return file;
  };
  const photo = make("From a folder.png", "-i", "color=0x22aa66:s=800x450", "-frames:v", "1");
  const clip = make("Dropped clip.mp4", "-i", "testsrc=s=640x360:r=30:d=1", "-pix_fmt", "yuv420p", "-c:v", "libx264");
  const notes = path.join(scratch, "notes.txt");
  fs.writeFileSync(notes, "not a picture");

  /** A file held over a point, as from a folder window, then let go; `look` runs while it is held there. */
  async function dropFile(file, at, look = async () => undefined) {
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    const send = (type) => cdp.send("Input.dispatchDragEvent", { type, ...at, data });
    await send("dragEnter");
    for (let i = 0; i < 3; i++) {
      await send("dragOver");
      await sleep(120);
    }
    const seen = await look();
    await send("drop");
    return seen;
  }
  /** Drag something in the app past these points, and let go at the last. */
  async function drag(from, ...points) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    let at = from;
    for (const p of points) {
      for (let i = 1; i <= 8; i++) await page.mouse.move(at.x + ((p.x - at.x) * i) / 8, at.y + ((p.y - at.y) * i) / 8);
      await sleep(200);
      at = p;
    }
    return async () => {
      await page.mouse.up();
      await sleep(1100); // the debounced save
    };
  }
  const tile = (name) => page.locator(`.mg-asset[data-asset="assets/${name}"]`);
  const shown = (name) => tile(name).waitFor({ timeout: 60_000 }).then(() => true, () => false);

  // A file from a folder, let go over the empty bottom of the side panel while the assistant's tab is open.
  await sideTab("Assistant").click();
  const side = await page.locator(".mg-side").boundingBox();
  const low = { x: side.x + side.width / 2, y: side.y + side.height - 40 };
  const held = await dropFile(photo, low, async () => {
    await shot(page, "45-file-held-over-the-side-panel");
    return { lit: await lit(".mg-side"), tab: await sideTab("Assets").getAttribute("aria-selected") };
  });
  const photoIn = await shown("From a folder.png");
  check("14", "a file from a folder held over the side panel lights it up and opens Assets; let go, it is imported and shown", held.lit && held.tab === "true" && photoIn && (await tile("From a folder.png").isVisible()) && !(await lit(".mg-side")), JSON.stringify({ ...held, photoIn }));

  await dropFile(notes, low);
  await sleep(300);
  const refusal = (await page.locator(".mg-assets .mg-error").allTextContents()).join(" ");
  check("14", "a file that cannot be used says so instead of doing nothing", /notes\.txt cannot be added/.test(refusal), refusal);

  // A picture the assistant made: from the chat, over the Assets tab, into the panel.
  await sideTab("Assistant").click();
  const picture = page.locator(".mg-chat .tool-images img").first();
  const pictures = await page.locator(".mg-chat .tool-images img").evaluateAll((l) => l.filter((i) => i.naturalWidth > 0).length);
  if (pictures) {
    const rel = await picture.evaluate((i) => decodeURIComponent(i.src.split("/").pop()).split("/").pop());
    const before = await rels();
    await picture.scrollIntoViewIfNeeded();
    const drop = await drag(await center(picture), await center(sideTab("Assets")), low);
    const over = await lit(".mg-side");
    await shot(page, "46-generated-picture-held-over-assets");
    await drop();
    const where = await tile(rel).evaluate((t) => { const r = t.getBoundingClientRect(); const p = t.closest(".mg-side-body").getBoundingClientRect(); return { inView: r.top >= p.top - 1 && r.bottom <= p.bottom + 1, tile: [Math.round(r.top), Math.round(r.bottom)], panel: [Math.round(p.top), Math.round(p.bottom)] }; });
    const inView = where.inView;
    const after = await rels();
    check("14", "a picture the assistant made can be dragged from the chat to Assets: it is there, in view, and not added twice", over && inView && JSON.stringify(after) === JSON.stringify(before), `${pictures} pictures in the chat; dragged ${rel}; panel lit while held: ${over}; tile top/bottom ${where.tile} in panel ${where.panel}; assets before ${before.length}, after ${after.length}`);
  } else check("14", "a picture the assistant made can be dragged from the chat to Assets", false, "the chat shows no pictures");

  // What was dropped goes into the video: onto the timeline, at the moment it was let go.
  await sideTab("Assets").click();
  await dropFile(clip, low);
  const clipIn = await shown("Dropped clip.mp4");
  const length = (await project(page, id)).spec.meta.durationMs;
  const used = async (rel) => (await project(page, id)).spec.elements.filter((e) => e.src === rel);
  if (clipIn && photoIn) {
    const ruler = await page.locator('[data-testid="mograph-ruler"]').boundingBox();
    const view = await page.locator('[data-testid="mograph-timeline"]').boundingBox();
    await tile("Dropped clip.mp4").scrollIntoViewIfNeeded();
    const drop = await drag(await center(tile("Dropped clip.mp4").locator("video")), { x: ruler.x + ruler.width / 4, y: view.y + view.height / 2 });
    const over = await lit(".mg-timeline");
    await shot(page, "47-clip-held-over-the-timeline");
    await drop();
    const [added] = await used("assets/Dropped clip.mp4");
    check("14", "a dropped clip dragged onto the timeline starts where it was let go", over && Math.abs(added?.start - length / 4) < 60, `let go at ${length / 4} ms, starts at ${added?.start}`);

    await tile("From a folder.png").scrollIntoViewIfNeeded();
    const dropPhoto = await drag(await center(tile("From a folder.png").locator("img")), await center(page.locator('[data-testid="mograph-gizmo"]').first()));
    const overStage = await lit(".mg-stages");
    await shot(page, "48-image-held-over-the-preview");
    await dropPhoto();
    const placed = await used("assets/From a folder.png");
    const selected = placed[0] && (await page.locator(`.mg-tl-group.selected[data-object="${placed[0].id}"]`).count());
    check("14", "a dropped image dragged onto the preview is put in the video, and selected on the timeline", overStage && placed.length === 1 && selected === 1);
  } else check("14", "dropped files can be put on the timeline", false, "they were not imported");
  await sideTab("Assistant").click();
}

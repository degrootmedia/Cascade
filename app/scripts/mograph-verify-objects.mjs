/**
 * Part of mograph-verify.mjs (run that): the timeline's closed rows, folders,
 * on/off switches and edits of several keyframes at once, then SVG drawings and
 * 3D models added to a video. `h` holds that script's page and helpers.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as THREE from "three";

const ramp = (target, property, t0, v0, t1, v1) => ({ target, property, keyframes: [{ t: t0, value: v0 }, { t: t1, value: v1 }] });
const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "A small scene with a background of several objects." },
  meta: { title: "Morning", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "sky", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#1d3557" } },
    { id: "sun", type: "shape", shape: "ellipse", props: { x: 900, y: 90, width: 160, height: 160, fill: "#ffd33d" } },
    { id: "hill", type: "shape", shape: "rect", props: { x: 0, y: 560, width: 1280, height: 160, fill: "#2d6a4f" } },
    { id: "heading", type: "text", text: "Good morning", fontWeight: 700, align: "center", props: { x: 0, y: 290, width: 1280, fontSize: 96, color: "#ffffff" } },
  ],
  tracks: [ramp("sky", "opacity", 0, 0.4, 600, 1), ramp("sun", "y", 400, 420, 1600, 90), ramp("sun", "scale", 400, 0.6, 1600, 1), ramp("heading", "opacity", 1200, 0, 2000, 1), ramp("heading", "y", 1200, 330, 2000, 290)],
};

/** A crate as exporters write a .gltf: its shape in a .bin, the paint on it in a folder beside it, and an animation that lifts it. */
function writeCrate(dir, ffmpegBin) {
  fs.mkdirSync(path.join(dir, "textures"), { recursive: true });
  const box = new THREE.BoxGeometry(30, 30, 30);
  const parts = [box.attributes.position.array, box.attributes.normal.array, box.attributes.uv.array, new Uint32Array(box.index.array), new Float32Array([0, 1]), new Float32Array([0, 0, 0, 0, 30, 0])].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  let size = 0;
  const bufferViews = parts.map((b) => ({ buffer: 0, byteOffset: (size += b.length) - b.length, byteLength: b.length }));
  fs.writeFileSync(path.join(dir, "crate.bin"), Buffer.concat(parts));
  spawnSync(ffmpegBin, ["-y", "-f", "lavfi", "-i", "color=0xff6600:s=64x64", "-frames:v", "1", path.join(dir, "textures", "paint.png")]);
  const F32 = 5126;
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "crate", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }],
    textures: [{ source: 0 }],
    images: [{ uri: "textures/paint.png" }],
    animations: [{ name: "Lift", samplers: [{ input: 4, output: 5 }], channels: [{ sampler: 0, target: { node: 0, path: "translation" } }] }],
    buffers: [{ uri: "crate.bin", byteLength: size }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: F32, count: 24, type: "VEC3", min: [-15, -15, -15], max: [15, 15, 15] },
      { bufferView: 1, componentType: F32, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: F32, count: 24, type: "VEC2" },
      { bufferView: 3, componentType: 5125, count: 36, type: "SCALAR" },
      { bufferView: 4, componentType: F32, count: 2, type: "SCALAR", min: [0], max: [1] },
      { bufferView: 5, componentType: F32, count: 2, type: "VEC3" },
    ],
  };
  fs.writeFileSync(path.join(dir, "crate.gltf"), JSON.stringify(gltf));
}

/* ---------- Mograph Suite inside the Production Assistant: its videos belong to the open production ---------- */

/** The production open in the Production Assistant (the one Mograph Suite's videos belong to). */
export const openProductionId = (page) => page.evaluate(() => localStorage.getItem("cascade.lastProduction"));
/** The open production's videos. */
export const videosOf = (page) => page.evaluate(() => window.cascade.listMographs(localStorage.getItem("cascade.lastProduction")));
/** The open video's title, as Mograph Suite's header shows it (the videos menu's button). */
export const titleShown = (page) => page.evaluate(() => document.querySelector('[data-testid="mograph-video-menu"] .mg-video-title')?.textContent ?? "");
/** Wait until the header shows the video `title`. */
export const waitTitle = (page, title, timeout = 10_000) => page.waitForFunction((t) => document.querySelector('[data-testid="mograph-video-menu"] .mg-video-title')?.textContent === t, title, { timeout });
/** One of the header menu's videos, by its whole title. */
const videoItem = (page, title) => page.locator('.mg-video-list [role="menuitemradio"]').filter({ hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });

/**
 * "New video" in Mograph Suite's header (or "Start empty" on the start card of a production with none), named `title`
 * when it asks; the new video's id once the editor shows it.
 */
export async function newVideo(page, title) {
  const had = new Set((await videosOf(page)).map((m) => m.id));
  const start = page.locator('[data-testid="mograph-start-empty"]');
  await ((await start.isVisible()) ? start : page.locator('[data-testid="mograph-new-video"]')).click();
  const form = page.locator('form.modal[aria-label="Name the new video"]');
  await form.locator("input.name-prompt-input").fill(title);
  await form.locator('button[type="submit"]').click();
  await waitTitle(page, title);
  await page.waitForTimeout(500);
  return (await videosOf(page)).find((m) => !had.has(m.id)).id;
}

/** Open the production's video `title` from the header's menu. */
export async function openVideo(page, title) {
  await page.locator('[data-testid="mograph-video-menu"]').click();
  await videoItem(page, title).first().click();
  await waitTitle(page, title);
}

/** Open another of the production's videos than the one shown (the first in the header's menu); its title. */
export async function openAnotherVideo(page) {
  const here = await titleShown(page);
  await page.locator('[data-testid="mograph-video-menu"]').click();
  await page.locator('.mg-video-list [role="menuitemradio"][aria-checked="false"]').first().click();
  await page.waitForFunction((t) => { const s = document.querySelector('[data-testid="mograph-video-menu"] .mg-video-title')?.textContent; return !!s && s !== t; }, here, { timeout: 10_000 });
  return titleShown(page);
}

/** Rename the open video from the header's menu ("Rename this video…"). */
export async function renameVideo(page, title) {
  await page.locator('[data-testid="mograph-video-menu"]').click();
  await page.locator(".mg-video-list button", { hasText: "Rename this video…" }).click();
  const form = page.locator('form.modal[aria-label="Rename video"]');
  await form.locator("input.name-prompt-input").fill(title);
  await form.locator('button[type="submit"]').click();
}

/**
 * For the live scripts, on the user's own profile: their production `name` (made in a folder of that name inside
 * `parent` if they have none of that name), as its meta.
 */
export const liveProduction = (page, name, parent) =>
  page.evaluate(async ({ name, parent }) => (await window.cascade.listProductions()).find((m) => m.name === name) ?? (await window.cascade.createProduction(name, parent)).meta, { name, parent });

/**
 * Open a tool of the production `productionId` in the Production Assistant ("mograph", "model3d"), on a profile that
 * may have had another production open: it is remembered as the open one (with `videoId`, Mograph Suite's video), the
 * window reloads (the picker reads the list as it opens), and the Production Assistant opens on it.
 */
export async function openInProduction(page, productionId, panel, videoId) {
  await page.evaluate(({ productionId, videoId }) => {
    localStorage.setItem("cascade.lastProduction", productionId);
    if (videoId) localStorage.setItem(`cascade.mograph.project.${productionId}`, videoId);
  }, { productionId, videoId });
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.getByRole("tab", { name: "Production Assistant", exact: true }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 15_000 });
  await page.locator(`nav.prod-steps button[data-panel="${panel}"]`).click();
}

/** The Assistant tab's composer box (a contenteditable textbox, not a textarea). */
export const composerBox = (page) => page.locator('.mg-composer [role="textbox"]');
/**
 * Put `text` in a composer box as typed words (replacing what is there); the box keeps the focus. Line by line, with
 * Shift+Enter between, as a person types it: Chromium's insertText makes a newline a paragraph, which the box's text
 * drops.
 */
export async function typeIn(page, box, text) {
  await box.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  for (const [i, line] of text.split("\n").entries()) {
    if (i) await page.keyboard.press("Shift+Enter");
    if (line) await page.keyboard.insertText(line);
  }
}

/** A new project with a spec of ours, opened in the editor. */
export async function openNew(page, spec) {
  const id = await newVideo(page, spec.meta.title);
  await page.evaluate(
    async ({ id, spec }) => {
      const saved = await window.cascade.saveMographSpec(id, (await window.cascade.openMograph(id)).rev, spec);
      if (!saved.ok) throw new Error(saved.error);
      await window.cascade.renameMograph(id, spec.meta.title); // tells the editor what was saved
    },
    { id, spec }
  );
  // (The header has the title from the start: wait for the timeline to list the spec instead of the starter card.)
  const first = spec.elements.find((e) => !e.parent && !["title", "rule"].includes(e.id)) ?? spec.elements[0];
  await page.waitForFunction(({ el, folder }) => !!document.querySelector(folder ? `[data-folder="${folder}"]` : `[data-object="${el}"]`), { el: first.id, folder: first.folder ?? null }, { timeout: 10_000 });
  await page.waitForTimeout(700);
  return id;
}

export async function verifyObjects(h) {
  const { page, check, shot, shots, sleep, project, stageFrame, centerOf, dragMouse, comparePngs, stillAt, dropFiles, scrubTo, outDir, scratch, ffmpegBin } = h;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const specOf = async (id) => (await project(page, id)).spec;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const undo = async (times) => {
    for (let i = 0; i < times; i++) await page.locator('[data-testid="prod-undo"]').click();
    await sleep(1100);
  };

  /* ---------- a tidy timeline ---------- */
  const id = await openNew(page, scene);
  const start = await specOf(id);
  const rowsOf = (object) => page.locator(`[data-object="${object}"] .mg-tl-row`).count();
  const perMs = async () => (await page.locator('[data-testid="mograph-ruler"]').boundingBox()).width / 4000;
  const timesOf = (spec, target) => spec.tracks.filter((tr) => tr.target === target).map((tr) => tr.keyframes.map((k) => Math.round(k.t)));
  const open = await rowsOf("sun");
  await button("Collapse sun").click();
  const combined = page.locator('[data-object="sun"] .mg-kf-all');
  const [closed, markers] = [await rowsOf("sun"), await combined.count()];
  const from = centerOf(await combined.first().boundingBox());
  await dragMouse(page, from, { x: from.x + 300 * (await perMs()), y: from.y });
  const together = timesOf(await specOf(id), "sun");
  check("12", "an object closes to one row, and dragging a keyframe there moves every channel's", open === 3 && closed === 1 && markers === 2 && together.every(([a, b]) => Math.abs(a - 700) < 40 && b === 1600), `${open} rows → ${closed}, ${markers} combined keyframes; after the drag ${JSON.stringify(together)}`);
  await undo(1);

  // Several objects into a folder.
  const nameOf = (object) => page.locator(`[data-object="${object}"] .mg-tl-el`);
  await nameOf("sky").click();
  await nameOf("sun").click({ modifiers: ["Control"] });
  await nameOf("hill").click({ modifiers: ["Shift"] });
  await nameOf("sky").hover(); // (its menus show on the row being pointed at)
  await page.getByLabel("Folder of sky", { exact: true }).selectOption({ label: "New folder…" });
  const dialog = page.getByRole("dialog", { name: "New folder" }).locator("input");
  await dialog.fill("Background");
  await dialog.press("Enter");
  await sleep(1100);
  const filed = await specOf(id);
  await shot(page, "28-timeline-folder");
  await button("Collapse folder Background").click();
  await openAnotherVideo(page);
  await openVideo(page, "Morning");
  await sleep(700);
  const listed = await page.locator("[data-folder], [data-object]").evaluateAll((els) => els.map((el) => el.dataset.folder ?? el.dataset.object));
  const inFolder = filed.elements.filter((e) => e.folder === "Background").map((e) => e.id);
  check("12", "selected objects go into a new folder together; the folder closes to one row and stays closed", inFolder.join() === "sky,sun,hill" && listed.join() === "heading,Background", `in the folder: ${inFolder.join(", ")}; rows after leaving and coming back: ${listed.join(", ")}`);

  // Off: the whole folder, then on again.
  const allOn = await stillAt(id, 3000);
  await button("Turn off folder Background").click();
  await sleep(1100);
  const drawn = await stageFrame(page).evaluate(() => ["sky", "sun", "hill", "heading"].filter((el) => document.querySelector(`[data-el="${el}"]`).getClientRects().length > 0));
  const offDiff = await comparePngs(page, allOn, await stillAt(id, 3000));
  await shot(page, "29-folder-turned-off");
  await button("Turn on folder Background").click();
  await sleep(1100);
  const onDiff = await comparePngs(page, allOn, await stillAt(id, 3000));
  check("12", "what is turned off is gone from the preview and from the recording, and comes back unchanged", drawn.join() === "heading" && offDiff.differing > offDiff.pixels * 0.9 && onDiff.differing === 0 && same(await specOf(id), filed), `drawn: ${drawn.join(", ")}; ${Math.round((offDiff.differing / offDiff.pixels) * 100)}% of the recorded pixels changed, ${onDiff.differing} after turning it on again`);

  // Several keyframes: a box over them, then one ease, one drag and one Delete for all.
  const marker = (name) => page.locator(`[data-kf="${name}"]`);
  const selectedCount = () => page.locator(".mg-kf.selected").count();
  const [first, last] = [centerOf(await marker("3:0").boundingBox()), centerOf(await marker("4:1").boundingBox())];
  await page.mouse.move(first.x - 25, first.y - 8);
  await page.mouse.down();
  await page.mouse.move(last.x - 100, last.y, { steps: 5 });
  await page.mouse.move(last.x + 25, last.y + 8, { steps: 5 });
  await shot(page, "30-box-select");
  await page.mouse.up();
  await sleep(300);
  const boxed = await selectedCount();
  await page.locator('[data-testid="mograph-ease"]').selectOption("inOutCubic");
  await sleep(1100);
  const eased = (await specOf(id)).tracks.filter((tr) => tr.target === "heading");
  const grab = centerOf(await marker("3:1").boundingBox());
  await dragMouse(page, grab, { x: grab.x + 600 * (await perMs()), y: grab.y });
  const dragged = timesOf(await specOf(id), "heading");
  await shot(page, "31-several-keyframes");
  await page.keyboard.press("Delete");
  await sleep(1100);
  const left = timesOf(await specOf(id), "heading").length;
  await undo(3);
  const restored = same(await specOf(id), filed);
  check("12", "a box selects keyframes of several channels, and one ease, one drag and Delete apply to all of them", boxed === 4 && eased.every((tr) => tr.keyframes[0].ease === undefined && tr.keyframes[1].ease === "inOutCubic") && dragged.every(([a, b]) => Math.abs(a - 1800) < 40 && b - a === 800) && left === 0 && restored, `${boxed} selected; eased: ${eased.map((tr) => tr.keyframes[1].ease).join(", ")}; dragged to ${JSON.stringify(dragged)}; ${left} channels left after Delete; three undos restore everything: ${restored}`);
  await marker("3:0").click();
  await marker("4:1").click({ modifiers: ["Shift"] });
  await marker("4:0").click({ modifiers: ["Control"] });
  const three = await selectedCount();
  await marker("4:1").click({ modifiers: ["Control"] });
  const two = await selectedCount();
  await page.keyboard.press("Escape");
  check("12", "Shift- and Ctrl-click add keyframes to the selection and take them out; Escape clears it", three === 3 && two === 2 && (await selectedCount()) === 0, `${three}, then ${two}, then ${await selectedCount()}`);

  /* ---------- an SVG drawing and a 3D model ---------- */
  const artDir = path.join(scratch, "art");
  writeCrate(artDir, ffmpegBin);
  fs.writeFileSync(path.join(artDir, "badge.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#22cc88"/><circle cx="40" cy="45" r="20" fill="#113355"/></svg>');
  const artId = await openNew(page, { ...start, meta: { ...start.meta, title: "Art" }, elements: [start.elements[3]], tracks: [] });
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  await dropFiles(path.join(artDir, "badge.svg"), path.join(artDir, "crate.gltf"));
  await page.waitForFunction(() => document.querySelectorAll(".mg-asset-add").length === 2, null, { timeout: 60_000 });
  const pictures = await page
    .waitForFunction(
      () => {
        const imgs = [...document.querySelectorAll(".mg-assets img")];
        return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0) && imgs.map((i) => `${i.naturalWidth}x${i.naturalHeight}`);
      },
      null,
      { timeout: 10_000 }
    )
    .then((found) => found.jsonValue());
  const art = (await project(page, artId)).assets;
  const [badge, crate] = [art.find((a) => a.name === "badge.svg"), art.find((a) => a.kind === "model")];
  check("13", "an SVG and a .gltf with its files are dropped on the Assets tab and listed with a picture", badge?.width === 160 && badge.height === 90 && pictures.includes("160x90") && crate?.rel === "assets/crate.glb" && crate.animations.join() === "Lift", `${badge?.rel} ${badge?.width} × ${badge?.height}; ${crate?.rel}, animations: ${crate?.animations}; pictures ${pictures}`);

  const add = async (name) => {
    await page.locator(".mg-asset", { hasText: name }).getByRole("button", { name: "Add to video" }).click();
    await sleep(1300);
  };
  /** The colour at a place of a PNG (fractions of its width and height). */
  const colourAt = (png, x, y) => {
    const file = path.join(scratch, "colour.png");
    fs.writeFileSync(file, png);
    return [...spawnSync(ffmpegBin, ["-v", "error", "-i", file, "-vf", `crop=2:2:iw*${x}:ih*${y},scale=1:1,format=rgb24`, "-f", "rawvideo", "-"]).stdout];
  };
  const onScreen = () => page.locator('[data-testid="mograph-stage"]').screenshot();
  const orange = ([r, g, b]) => r > 120 && r > g * 1.4 && g > b;
  await add("badge.svg");
  const svgColour = colourAt(await stillAt(artId, 1000), 0.8, 0.5);
  check("13", "Add to video shows the SVG in its own colours", svgColour.every((v, i) => Math.abs(v - [0x22, 0xcc, 0x88][i]) <= 3), `recorded colour ${svgColour}`);
  await undo(1);
  await add("crate.glb");
  const types = (await specOf(artId)).elements.map((e) => e.type).join();
  await scrubTo(page, 0, 4000);
  await sleep(600);
  const shown = colourAt(await onScreen(), 0.5, 0.62);
  await shot(page, "32-3d-model");
  const low = await stillAt(artId, 0);
  fs.writeFileSync(path.join(outDir, "33-3d-model-recorded.png"), low);
  shots.push(path.join(outDir, "33-3d-model-recorded.png"));
  const [lowColour, highColour] = [colourAt(low, 0.5, 0.62), colourAt(await stillAt(artId, 900), 0.5, 0.62)];
  const repeat = await comparePngs(page, low, await stillAt(artId, 0));
  check("13", "a 3D model is in the preview and the recording with its texture, and its own animation plays on the video's clock", types === "text,camera,model" && orange(shown) && orange(lowColour) && !orange(highColour) && repeat.differing === 0, `preview ${shown}; recorded at 0 s ${lowColour}, at 0.9 s (lifted away) ${highColour}; ${repeat.differing} pixels differ when recorded again`);

  // Its place and animation, by hand. The minus sign is typed first, as a person does.
  const field = (label) => page.locator('[data-testid="mograph-3d"]').getByLabel(label, { exact: true });
  await field("X").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("-1.5");
  await page.keyboard.press("Tab");
  await page.locator('[data-testid="mograph-3d-animation"]').selectOption("none");
  await sleep(1300);
  const placed = (await specOf(artId)).elements.find((e) => e.type === "model");
  const stillFrame = await stillAt(artId, 900);
  await shot(page, "34-3d-model-placed");
  check("13", "its place is typed in (negative numbers too) and its animation can be stopped", placed.props?.x === -1.5 && placed.animation === "none" && orange(colourAt(stillFrame, 0.34, 0.5)) && !orange(colourAt(stillFrame, 0.5, 0.62)), `x ${placed.props?.x}, animation ${placed.animation}`);
  await button("Turn off crate.glb").click();
  await sleep(1100);
  check("13", "and it is turned off like anything else", !orange(colourAt(await stillAt(artId, 0), 0.34, 0.5)) && !orange(colourAt(await onScreen(), 0.34, 0.5)));
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();
}

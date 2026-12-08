/**
 * Part of mograph-verify.mjs (run that): working with the tracks of the timeline.
 * Colors, finding the selected object, picking through a stack in the preview,
 * deselecting, and dragging tracks into another order. Real mouse and keyboard.
 */
import { composerBox, openAnotherVideo, openNew, openVideo, typeIn } from "./mograph-verify-objects.mjs";

const card = (id, x, y, fill, more = {}) => ({ id, type: "shape", shape: "rect", props: { x, y, width: 400, height: 300, fill }, ...more });
/** Three overlapping cards (their shared middle is at 640, 360), two small shapes filed in a folder, and a group with two things in it. */
const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Overlapping cards, to work on the order of layers." },
  meta: { title: "Layers", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    card("red", 360, 130, "#cc3333"),
    card("green", 440, 210, "#33aa55"),
    card("blue", 520, 290, "#3366cc"),
    { id: "dot-a", type: "shape", shape: "ellipse", folder: "Dots", props: { x: 60, y: 60, width: 120, height: 120, fill: "#ffcc00" } },
    { id: "dot-b", type: "shape", shape: "ellipse", folder: "Dots", props: { x: 120, y: 60, width: 120, height: 120, fill: "#00ccff" } },
    { id: "badge", type: "group", props: { x: 980, y: 500, width: 200, height: 120 } },
    { id: "badge-bg", type: "shape", shape: "rect", parent: "badge", props: { width: 200, height: 120, fill: "#884488" } },
    { id: "badge-text", type: "text", parent: "badge", text: "New", props: { x: 20, y: 20, fontSize: 48 } },
  ],
  tracks: [
    { target: "red", property: "opacity", keyframes: [{ t: 0, value: 0.9 }, { t: 400, value: 1 }] },
    { target: "dot-a", property: "y", keyframes: [{ t: 3000, value: 60 }, { t: 3600, value: 80 }] },
  ],
};

export async function verifyLayers(h) {
  const { page, check, shot, sleep, project, comparePngs, stillAt } = h;
  const id = await openNew(page, scene);
  const specOf = async () => (await project(page, id)).spec;
  const saved = () => sleep(1100); // the debounced save
  const row = (object) => page.locator(`[data-object="${object}"]`);
  const header = (object) => row(object).locator(".mg-tl-el-row .mg-tl-label");
  const folder = page.locator('[data-folder="Dots"]');
  const look = (l) => l.evaluate((el) => getComputedStyle(el).backgroundImage);

  /* ---------- colors ---------- */
  const menu = page.locator('[data-testid="mograph-tag-menu"]');
  const choose = async (on, name) => {
    await on.click({ button: "right" });
    await menu.waitFor({ timeout: 3000 });
    await menu.getByRole(name === "Default color" ? "menuitem" : "menuitemradio", { name, exact: true }).click();
    await saved();
  };
  const folderHeader = folder.locator(".mg-tl-label");
  const [plain, plainFolder, before] = [await look(header("green")), await look(folderHeader), await stillAt(id, 1000)];
  await header("green").click({ button: "right" });
  await menu.waitFor({ timeout: 3000 });
  const offered = await menu.getByRole("menuitemradio").evaluateAll((l) => l.map((b) => b.getAttribute("aria-label")));
  await shot(page, "50-color-menu");
  await page.keyboard.press("Escape");
  const escaped = (await menu.count()) === 0;
  await choose(header("green"), "green");
  await choose(folderHeader, "purple");
  const [green, purple, inside] = [await look(header("green")), await look(folderHeader), await row("dot-a").getAttribute("data-tag")];
  const spec = await specOf();
  await shot(page, "51-colored-tracks");
  check("15", "right-click colors a track and a folder: their headers change, what is in the folder takes its color, and the spec holds both", escaped && offered.length === 8 && green !== plain && purple !== plainFolder && inside === "purple" && spec.elements.find((e) => e.id === "green").colorTag === "green" && spec.folders.Dots.colorTag === "purple", `palette: ${offered.join(", ")}; folders: ${JSON.stringify(spec.folders)}`);
  const picture = await comparePngs(page, before, await stillAt(id, 1000));
  check("15", "colors are not in the recorded picture", picture.differing === 0, `${picture.differing} of ${picture.pixels} pixels differ`);
  await page.reload();
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  await row("green").waitFor({ timeout: 10_000 });
  const back = [await look(header("green")), await look(folderHeader)];
  await choose(header("green"), "Default color");
  await choose(folderHeader, "Default color");
  const after = await specOf();
  check("15", "they are there after a reload, and Default color takes them away", back[0] === green && back[1] === purple && (await look(header("green"))) === plain && (await look(folderHeader)) === plainFolder && after.folders === undefined && after.elements.every((e) => e.colorTag === undefined));

  /* ---------- the "." key: where is it on the timeline? ---------- */
  /** A point of the video, on screen. */
  const at = async (x, y) => {
    const g = await page.locator('[data-testid="mograph-gizmo"]').boundingBox();
    return [g.x + (x / 1280) * g.width, g.y + (y / 720) * g.height];
  };
  const cdp = await page.context().newCDPSession(page);
  const numpadPeriod = async () => {
    const key = { key: ".", code: "NumpadDecimal", windowsVirtualKeyCode: 110, location: 3, isKeypad: true };
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: ".", ...key });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await sleep(150);
  };
  const timeline = page.locator('[data-testid="mograph-timeline"]');
  const found = () => page.locator(".mg-tl-group.found").evaluateAll((l) => l.map((e) => e.dataset.object).join());
  const clock = () => page.locator('[data-testid="mograph-time"]').textContent();
  /** Whether all of these are inside the part of the timeline that shows (not under the labels or the ruler). */
  const inView = (selector) =>
    timeline.evaluate((view, sel) => {
      const v = view.getBoundingClientRect();
      const labels = view.querySelector(".mg-tl-label").getBoundingClientRect().width;
      const boxes = [...view.querySelectorAll(sel)].map((e) => e.getBoundingClientRect());
      return boxes.length > 0 && boxes.every((b) => b.top >= v.top + 27 && b.bottom <= v.bottom + 1 && b.left + b.width / 2 > v.left + labels && b.right <= v.right);
    }, selector);
  await page.getByRole("button", { name: "Collapse folder Dots", exact: true }).click();
  await page.getByLabel("Timeline zoom").fill("6");
  await timeline.evaluate((v) => v.scrollTo(0, 0));
  await page.mouse.click(...(await at(85, 120)));
  await sleep(400);
  const [hiddenBefore, timeBefore] = [await row("dot-a").count(), await clock()];
  await numpadPeriod();
  await shot(page, "52-found-in-timeline");
  const [lit, kfInView, picked] = [await found(), await inView('[data-object="dot-a"] .mg-kf'), await page.locator(".mg-kf.selected").count()];
  check("15", "numpad period opens the folder of the object selected in the preview, scrolls to its track and keyframes and points them out", hiddenBefore === 0 && lit === "dot-a" && kfInView, `pointed out: ${lit}; keyframes in view: ${kfInView}`);
  check("15", "it moves neither the playhead nor the selection of keyframes", (await clock()) === timeBefore && picked === 0, await clock());
  await sleep(2100);
  const faded = await found();
  await page.keyboard.press(".");
  check("15", "the highlight goes by itself, and the period beside the letters does the same", faded === "" && (await found()) === "dot-a");
  await sleep(2100);
  const box = composerBox(page);
  await box.click();
  await numpadPeriod();
  await page.keyboard.press(".");
  const typed = [(await box.textContent()) ?? "", await found()];
  await typeIn(page, box, "");
  await page.locator('[data-testid="mograph-facts"]').click();
  await page.keyboard.press("Escape");
  await timeline.evaluate((v) => v.scrollTo(0, 0));
  await numpadPeriod();
  const idle = [await found(), await timeline.evaluate((v) => v.scrollLeft + v.scrollTop)];
  check("15", "in a text field it types a period, and with nothing selected it does nothing", typed.join("|") === "..|" && idle.join("|") === "|0", JSON.stringify({ typed, idle }));
  await page.getByLabel("Timeline zoom").fill("1");
  await page.locator('[data-testid="mograph-facts"]').click();

  /* ---------- clicking the same spot again goes down the pile ---------- */
  const selected = async () => {
    await sleep(350);
    const box = page.locator('[data-testid="mograph-gizmo-box"]');
    const canvas = (await box.count()) ? await box.getAttribute("data-el") : "";
    const tracks = await page.locator(".mg-tl-group.selected[data-object]").evaluateAll((l) => l.map((e) => e.dataset.object).join());
    return canvas === tracks ? canvas : `canvas ${canvas}, timeline ${tracks}`;
  };
  const press = async () => {
    await page.mouse.down();
    await page.mouse.up();
    return selected();
  };
  const middle = await at(640, 360);
  await page.mouse.move(...middle);
  const cycle = [];
  for (let i = 0; i < 5; i++) cycle.push(await press());
  await shot(page, "53-second-object-down");
  check("15", "clicking one spot again and again selects what lies there from top to bottom, then the top again; canvas and timeline agree", cycle.join() === "blue,green,red,blue,green", cycle.join(" → "));
  await page.mouse.move(middle[0] + 2, middle[1]);
  const near = await press();
  await page.mouse.move(middle[0] + 40, middle[1]);
  await page.mouse.move(...middle);
  const reset = await press();
  check("15", "two pixels off still counts as the same spot; moving the mouse away and back starts at the top", near === "red" && reset === "blue", `${near}, then ${reset}`);
  // What was picked from under others is moved like anything else.
  await press();
  await h.dragMouse(page, { x: middle[0], y: middle[1] }, { x: middle[0] + 60, y: middle[1] });
  const was = new Map(scene.elements.map((e) => [e.id, e.props.x]));
  const moved = (await specOf()).elements.filter((e) => e.props.x !== was.get(e.id)).map((e) => e.id).join();
  await page.locator('[data-testid="prod-undo"]').click();
  await saved();
  check("15", "an object picked from under another one is dragged as usual", moved === "green" && (await selected()) === "green", `moved: ${moved}`);
  // Selecting an animation opens its settings, which resizes the preview under a mouse that has not moved.
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  await page.locator(".mg-builtin .mg-btn").first().click();
  await saved();
  const added = (await specOf()).elements.at(-1).id;
  await page.keyboard.press("Escape");
  await sleep(300);
  const spot = await at(640, 360);
  await page.mouse.move(...spot);
  const sizes = [];
  const through = [];
  for (let i = 0; i < 5; i++) {
    through.push(await press());
    sizes.push(Math.round((await page.locator('[data-testid="mograph-gizmo"]').boundingBox()).width));
  }
  await page.locator('[data-testid="prod-undo"]').click();
  await saved();
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();
  check("15", "it also works through objects whose settings open and resize the preview", through.join() === [added, "blue", "green", "red", added].join(), `${through.join(" → ")}; preview width ${sizes.join(", ")}`);

  /* ---------- a click on blank canvas deselects ---------- */
  const inspector = page.locator(".mg-inspector");
  /** An object and one of its keyframes selected, with the keyframe's properties showing. */
  const selectKeyframe = async () => {
    await row("red").locator(".mg-kf").last().click();
    await inspector.waitFor({ timeout: 3000 });
    return `${await selected()}, ${await page.locator(".mg-kf.selected").count()} keyframe`;
  };
  const state = async () => `${await selected()}|${await page.locator(".mg-tl-group.selected").count()}|${await page.locator(".mg-kf.selected").count()}|${await inspector.count()}`;
  const [specBefore, clockBefore] = [JSON.stringify(await specOf()), await clock()];
  await page.mouse.move(0, 0);
  const first = await selectKeyframe();
  await shot(page, "54-keyframe-selected");
  await page.mouse.click(...(await at(1230, 690)));
  const onFrame = await state();
  await shot(page, "55-nothing-selected");
  await selectKeyframe();
  const stage = await page.locator(".mg-stage-wrap").boundingBox();
  await page.mouse.click(stage.x + 6, stage.y + stage.height / 2);
  const beside = await state();
  check("15", "a click on blank canvas, in the frame or beside it, clears the selection on the canvas, the timeline and the keyframe panel", first === "red, 1 keyframe" && onFrame === "|0|0|0" && beside === "|0|0|0", `${first}; then ${onFrame} and ${beside}`);
  check("15", "it moves neither the playhead nor any object", JSON.stringify(await specOf()) === specBefore && (await clock()) === clockBefore);
  await selectKeyframe();
  const [a, b] = [await at(1230, 690), await at(1000, 680)];
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b); // at once: the stage has not answered yet what was pressed
  await page.mouse.up();
  const dragged = await selected();
  await page.mouse.move(stage.x + 6, stage.y + 20);
  await page.mouse.down();
  await page.mouse.move(stage.x + 6, stage.y + 80, { steps: 4 });
  await page.mouse.up();
  check("15", "dragging over blank canvas is not a click: it changes nothing", dragged === "red" && (await selected()) === "red", dragged);
  // The timeline: a track's own lane keeps the object selected, the space under the last track does not.
  await openNew(page, { ...scene, meta: { ...scene.meta, title: "One layer" }, elements: [scene.elements[0]], tracks: [scene.tracks[0]] });
  /** Click at a height of the timeline (from its top, or from its bottom when negative). An open inspector moves it. */
  const clickAt = async (y) => {
    const t = await timeline.boundingBox();
    await page.mouse.click(t.x + t.width - 60, t.y + (y < 0 ? t.height + y : y));
  };
  await selectKeyframe();
  await clickAt(28 + 13);
  const lane = await state();
  await clickAt(-30);
  const under = await state();
  // (Opened again, as a click on it in the old list of videos did: from the header's menu, by way of another video.)
  await openAnotherVideo(page);
  await openVideo(page, "Layers");
  await row("red").waitFor({ timeout: 10_000 });
  check("15", "in the timeline, a click on a track's lane clears its keyframes only; a click under the last track deselects everything", lane === "red|1|0|0" && under === "|0|0|0", `${lane}, then ${under}`);

  /* ---------- dragging tracks: the top one is in front ---------- */
  await page.getByRole("button", { name: "Collapse", exact: true }).click();
  await page.keyboard.press("Escape");
  await sleep(300);
  const outline = () => page.locator("[data-object], [data-folder]").evaluateAll((l) => l.map((e) => e.dataset.folder ?? e.dataset.object).join(" "));
  const landing = page.locator(".mg-tl-landing");
  /** Drag a track by its name to the edge between two others: above `object`, or under it. `look` runs before it is let go. */
  const dragTrack = async (from, to, edge, look = async () => undefined) => {
    const name = from.locator(".mg-tl-el");
    await name.evaluate((el) => el.scrollIntoView({ block: "center" })); // not under the ruler
    const a = h.centerOf(await name.boundingBox());
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    // Near its edge the list scrolls: follow the row, as a person does, until it stands still.
    for (let last = null, i = 0; i < 60; i++) {
      const b = await to.boundingBox();
      const y = edge === "above" ? b.y + 3 : b.y + b.height - 3;
      await page.mouse.move(a.x, y, { steps: i ? 1 : 8 });
      if (y === last) break;
      last = y;
      await sleep(100);
    }
    const seen = await look();
    await page.mouse.up();
    await saved();
    return seen;
  };
  /** The color recorded where the three cards overlap. */
  const front = async () => {
    const png = (await stillAt(id, 1000)).toString("base64");
    return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = new OffscreenCanvas(1, 1).getContext("2d");
      c.drawImage(img, -640, -360);
      const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
      return r > g && r > b ? "red" : g > b ? "green" : "blue";
    }, png);
  };
  /** What the preview draws there. */
  const inPreview = () => h.stageFrame(page).evaluate(() => document.elementsFromPoint(640, 360).map((e) => e.closest("[data-el]")?.dataset.el).filter(Boolean)[0]);
  const start = await specOf();
  const listed = await outline();
  const [frontBefore, previewBefore] = [await front(), await inPreview()];
  const hint = await dragTrack(row("red"), row("badge"), "above", async () => {
    await shot(page, "56-track-held-over-the-top");
    return landing.count();
  });
  const top = await specOf();
  const [listedAfter, frontAfter, previewAfter] = [await outline(), await front(), await inPreview()];
  await shot(page, "57-track-on-top");
  const rest = (s) => JSON.stringify([s.tracks, [...s.elements].sort((x, y) => x.id.localeCompare(y.id))]);
  check("15", "the list is front to back, with what is inside a group under it", listed === "badge badge-text badge-bg Dots dot-b dot-a blue green red", listed);
  check("15", "the bottom track dragged to the top shows where it lands, and is in front in the preview and the recording", hint === 1 && listedAfter.startsWith("red badge ") && [frontBefore, previewBefore, frontAfter, previewAfter].join() === "blue,blue,red,red", `${frontBefore}/${previewBefore} in front before, ${frontAfter}/${previewAfter} after: ${listedAfter}`);
  check("15", "nothing but the order changed: keyframes, timing and parents are the same, and dragging selects nothing", rest(top) === rest(start) && (await selected()) === "");
  await page.locator('[data-testid="prod-undo"]').click();
  await saved();
  check("15", "one undo restores the order", JSON.stringify(await specOf()) === JSON.stringify(start) && (await front()) === "blue");
  await dragTrack(row("dot-a"), row("dot-b"), "above");
  const inFolder = await outline();
  const outside = await dragTrack(row("dot-a"), row("red"), "under", () => landing.evaluateAll((l) => l.length));
  const stillIn = (await specOf()).elements.filter((e) => e.folder === "Dots").map((e) => e.id).join();
  check("15", "a track in a folder is dragged within it, and not out of it", inFolder === "badge badge-text badge-bg Dots dot-a dot-b blue green red" && stillIn.split(",").length === 2, `${inFolder}; dragged far below, it stays in: ${await outline()} (line shown: ${outside})`);
  await dragTrack(row("badge"), row("red"), "under");
  const group = await outline();
  await dragTrack(folder, row("red"), "above");
  const whole = await outline();
  await shot(page, "58-group-and-folder-moved");
  const parents = (await specOf()).elements.filter((e) => e.parent === "badge").map((e) => e.id).join();
  check("15", "a parent takes its children along, and a folder its tracks", group.endsWith("red badge badge-text badge-bg") && /green Dots dot-[ab] dot-[ab] red badge/.test(whole) && parents === "badge-bg,badge-text", `${group}; then ${whole}`);
}

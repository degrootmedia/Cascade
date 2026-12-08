/**
 * Part of mograph-verify.mjs (run that): the timeline's wheel zoom around the playhead (#55), and numpad minus and
 * plus closing and opening every row (#56). Real mouse; the numpad through DevTools key events (Playwright has no
 * numpad keys of its own). Run against a build without them, every check here fails and none throws.
 *
 * Keys sent this way do not reach the main process's own shortcuts (`before-input-event`: Ctrl+minus is the page
 * zoom), so the page zoom on Ctrl+numpad minus is not checked here, only that the page leaves that key alone.
 */
import { composerBox, openNew, typeIn } from "./mograph-verify-objects.mjs";

const DURATION = 8000;
const box = (id, more = {}) => ({ id, type: "shape", shape: "rect", props: { x: 60, y: 60, width: 120, height: 120, fill: "#3366cc" }, ...more });
const moves = (target) => [
  { target, property: "x", keyframes: [{ t: 500, value: 60 }, { t: 7000, value: 600 }] },
  { target, property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 900, value: 1 }] },
];
const ids = ["caption", "badge", "badge-bg", "badge-inner", "badge-star", "dot-a", "dot-b", "title"];
/** Listed front to back: title; the folder Shapes (dot-b, dot-a, the group badge holding badge-inner, which holds badge-star, and badge-bg); the folder Words (caption). Two tracks each: a list taller than the view. */
const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Rows in folders and inside other objects, to zoom and fold the timeline." },
  meta: { title: "Zoom and fold", width: 1280, height: 720, fps: 30, durationMs: DURATION, background: "#0d1117" },
  elements: [
    box("caption", { folder: "Words" }),
    { id: "badge", type: "group", folder: "Shapes", props: { x: 700, y: 400, width: 300, height: 200 } },
    box("badge-bg", { parent: "badge" }),
    { id: "badge-inner", type: "group", parent: "badge", props: { x: 20, y: 20, width: 200, height: 120 } },
    box("badge-star", { parent: "badge-inner" }),
    box("dot-a", { folder: "Shapes" }),
    box("dot-b", { folder: "Shapes" }),
    box("title"),
  ],
  tracks: ids.flatMap(moves),
};
const TRACKS = scene.tracks.length;
const ALL = "title [Shapes] dot-b dot-a badge badge-inner badge-star badge-bg [Words] caption";

export async function verifyZoomFold(h) {
  const { page, check, shot, sleep, scrubTo } = h;
  const id = await openNew(page, scene);
  const timeline = page.locator('[data-testid="mograph-timeline"]');
  const slider = page.getByLabel("Timeline zoom");
  const blur = () => page.locator('[data-testid="mograph-facts"]').click();

  /** Where the playhead is in the view (px from its left edge), how wide the names and the lanes are, and the scroll. */
  const geo = () =>
    timeline.evaluate((v) => {
      const r = v.getBoundingClientRect();
      return {
        x: v.querySelector(".mg-tl-playhead").getBoundingClientRect().left - r.left - v.clientLeft,
        names: v.querySelector(".mg-tl-label").offsetWidth,
        viewW: v.clientWidth,
        lanes: v.querySelector(".mg-tl-ruler").offsetWidth,
        left: v.scrollLeft,
        top: v.scrollTop,
        dpr: window.devicePixelRatio,
      };
    });
  const shows = (g) => g.x >= g.names && g.x < g.viewW;
  const scrollTo = (left, top) => timeline.evaluate((v, [l, t]) => v.scrollTo(l ?? v.scrollLeft, t ?? v.scrollTop), [left, top]);
  /** Over the lanes, away from the playhead: the zoom is around the playhead, not the pointer. */
  const overLanes = async (at = 0.85) => {
    const b = await timeline.boundingBox();
    await page.mouse.move(b.x + b.width * at, b.y + b.height * 0.6);
  };
  /** If something zoomed the page (a build where the timeline does not take Ctrl+wheel), put it back: later checks measure pixels. */
  const pageZoomBack = async (dpr) => {
    const now = await page.evaluate(() => window.devicePixelRatio);
    if (Math.abs(now - dpr) < 1e-6) return;
    await page.evaluate((level) => window.cascade.zoomPageBy(level), -Math.log(now / dpr) / Math.log(1.2));
    await page.waitForFunction((d) => Math.abs(window.devicePixelRatio - d) < 1e-3, dpr, { timeout: 5000 });
    await sleep(300);
  };
  // Every wheel event the page sees, after the timeline had it: what it was and whether the timeline claimed it.
  await page.evaluate(() => {
    window.__wheels = [];
    window.addEventListener("wheel", (e) => window.__wheels.push({ dy: e.deltaY, mode: e.deltaMode, prevented: e.defaultPrevented }), { passive: true });
  });
  const lastWheel = () => page.evaluate(() => window.__wheels.at(-1));
  /** What one wheel event zooms by, with the app's wheel step (`ctrl-wheel-zoom.ts`). */
  const stepOf = (w, innerHeight) => Math.exp(-w.dy * (w.mode === 1 ? 16 : w.mode === 2 ? innerHeight : 1) * 0.0015);
  const wheel = async (dy) => {
    await page.mouse.wheel(0, dy);
    await sleep(150);
  };

  /* ---------- #55: the wheel zooms around the playhead ---------- */
  await scrubTo(page, 3000, DURATION);
  await slider.fill("2");
  await blur();
  await sleep(200);
  await scrollTo(150, 60);
  await sleep(100);
  const start = await geo();
  await overLanes();
  await shot(page, "66-wheel-zoom-before");
  await wheel(-100);
  const inW = await lastWheel();
  const innerHeight = await page.evaluate(() => window.innerHeight);
  const zoomedIn = await geo();
  await shot(page, "66-wheel-zoomed-in");
  await wheel(100);
  const outW = await lastWheel();
  const zoomedOut = await geo();
  const zoomed = Math.abs(zoomedIn.lanes / start.lanes - stepOf(inW, innerHeight)) < 0.01 && Math.abs(zoomedOut.lanes / zoomedIn.lanes - stepOf(outW, innerHeight)) < 0.01;
  check(
    "55",
    "wheel up over the timeline zooms in and wheel down zooms out, by the app's wheel step, and the list does not scroll",
    inW.dy < 0 && outW.dy > 0 && inW.prevented && outW.prevented && zoomed && zoomedIn.top === start.top && zoomedOut.top === start.top,
    `lanes ${start.lanes} → ${zoomedIn.lanes} → ${zoomedOut.lanes} px (step ${stepOf(inW, innerHeight).toFixed(4)}); scrollTop ${start.top} → ${zoomedIn.top} → ${zoomedOut.top}`
  );
  check("55", "after each zoom the playhead is where it was on screen (the pointer was elsewhere)", zoomed && shows(start) && Math.abs(zoomedIn.x - start.x) <= 1 && Math.abs(zoomedOut.x - start.x) <= 1, `playhead at ${start.x.toFixed(2)} → ${zoomedIn.x.toFixed(2)} → ${zoomedOut.x.toFixed(2)} px in the view`);

  // A run of notches, quick ones and both ways, up to the end of the range: from a zoom of 2 up, the view can always
  // scroll far enough, so the playhead does not move at all (the scroll's rounding does not add up from notch to notch).
  const up = [];
  for (const dy of [-100, -100, -100, -100, -100, 100, 100, -100, ...Array(22).fill(-100)]) {
    await page.mouse.wheel(0, dy);
    up.push(await geo());
  }
  await sleep(150);
  const atMax = await geo();
  const drift = Math.max(...up.map((g) => Math.abs(g.x - start.x)));
  check("55", "over a run of 30 quick notches, in and out, the playhead stays where it was on screen", atMax.lanes > zoomedOut.lanes && drift <= 1 && up.every(shows), `lanes ${zoomedOut.lanes} → ${atMax.lanes} px over ${up.length} wheel events; the playhead moved at most ${drift.toFixed(2)} px`);
  // Down to a zoom of 1, where the whole video fits and the view cannot scroll: the playhead goes where the video puts it, in view.
  const down = [];
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, 100);
    down.push(await geo());
  }
  await sleep(150);
  const atMin = await geo();
  const lanesAt1 = atMin.viewW - atMin.names - 16;
  check("55", "the zoom stops at the slider's ends (1 and 8) and the playhead stays in view all the way, at both ends", [...up, ...down].every(shows) && Math.abs(atMax.lanes - Math.round(lanesAt1 * 8)) <= 1 && atMin.lanes === lanesAt1 && Number(await slider.inputValue()) === 1, `lanes ${atMin.lanes} to ${atMax.lanes} px; at a zoom of 1 the playhead is at ${atMin.x.toFixed(1)} px (names end at ${atMin.names}, the view at ${atMin.viewW})`);

  // Out of sight: brought to the middle of the lanes.
  await slider.fill("6");
  await blur();
  await sleep(200);
  await scrollTo(1e6);
  await sleep(100);
  const hidden = await geo();
  await overLanes();
  await wheel(100);
  const brought = await geo();
  await shot(page, "66-offscreen-playhead-brought-in");
  const middle = brought.names + (brought.viewW - brought.names) / 2;
  check("55", "a playhead out of sight when zooming is brought to the middle of the lanes", !shows(hidden) && brought.lanes < hidden.lanes && Math.abs(brought.x - middle) <= 1, `playhead at ${hidden.x.toFixed(1)} px (names end at ${hidden.names}) → ${brought.x.toFixed(1)} px; middle of the lanes ${middle.toFixed(1)} px`);

  // Shift+wheel still scrolls sideways; Ctrl+wheel zooms the timeline, not the page.
  await slider.fill("3");
  await blur();
  await scrollTo(0);
  await sleep(200);
  await overLanes();
  const beforeShift = await geo();
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Shift");
  await sleep(250);
  const shifted = await geo();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await sleep(250);
  const ctrlW = await lastWheel();
  const ctrled = await geo();
  await pageZoomBack(shifted.dpr);
  check("55", "Shift+wheel still scrolls the lanes sideways without zooming, and the scrollbars are there to scroll", shifted.lanes === beforeShift.lanes && shifted.left > beforeShift.left && shifted.top === beforeShift.top && (await timeline.evaluate((v) => v.scrollHeight > v.clientHeight && getComputedStyle(v).overflowY === "auto")), `scrollLeft ${beforeShift.left} → ${shifted.left}, lanes ${beforeShift.lanes} → ${shifted.lanes}`);
  check("55", "Ctrl+wheel over the timeline zooms the timeline, and the page keeps its zoom", ctrlW.prevented && ctrled.lanes > shifted.lanes && ctrled.dpr === shifted.dpr, `lanes ${shifted.lanes} → ${ctrled.lanes}; devicePixelRatio ${shifted.dpr} → ${ctrled.dpr}`);

  /* ---------- #56: numpad minus and plus close and open every row ---------- */
  await slider.fill("1");
  await blur();
  await scrollTo(0, 0);
  await sleep(200);
  const cdp = await page.context().newCDPSession(page);
  const KEYS = { "-": ["NumpadSubtract", 109], "+": ["NumpadAdd", 107], ".": ["NumpadDecimal", 110] };
  /** A numpad key, as the keyboard sends it (modifiers: 2 is Ctrl). */
  const numpad = async (k, modifiers = 0) => {
    const [code, windowsVirtualKeyCode] = KEYS[k];
    const key = { key: k, code, windowsVirtualKeyCode, location: 3, isKeypad: true, modifiers };
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...(modifiers ? {} : { text: k }), ...key });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await sleep(250);
  };
  const rows = () =>
    timeline.evaluate((v) => ({
      listed: [...v.querySelectorAll("[data-object], [data-folder]")].map((e) => e.dataset.object ?? `[${e.dataset.folder}]`).join(" "),
      folds: [...v.querySelectorAll(".mg-tl-fold")].map((b) => b.getAttribute("aria-expanded")),
      tracks: v.querySelectorAll("[data-track]").length,
    }));
  const allOpen = (s) => s.folds.every((f) => f === "true") && s.tracks === TRACKS && s.listed === ALL;
  const allClosed = (s) => s.folds.every((f) => f === "false") && s.tracks === 0 && s.listed === "title [Shapes] [Words]";
  /** Every row open again before the next step, whatever the step before did (on a build without the keys it closes things by hand). */
  const openAgain = async () => {
    if (allOpen(await rows())) return;
    await page.evaluate((p) => localStorage.removeItem(`cascade.mograph.closed.${p}`), id);
    await page.reload();
    await timeline.waitFor({ timeout: 15_000 });
    await page.locator('[data-object="caption"]').waitFor({ timeout: 10_000 });
    await sleep(500);
  };
  const opened = await rows();
  await overLanes(0.5);
  await numpad("-");
  const closed = await rows();
  await shot(page, "67-numpad-minus-closed-all");
  const shapes = page.locator('[data-folder="Shapes"] .mg-tl-fold');
  let inside = { listed: "", folds: [], tracks: -1 };
  if (allClosed(closed)) {
    await shapes.click({ timeout: 5000 });
    await sleep(200);
    inside = await rows();
  }
  check("56", "numpad minus over the timeline closes every object and folder: the objects in the folder, and inside other objects there, are closed too", allOpen(opened) && allClosed(closed) && inside.tracks === 0 && inside.folds.filter((f) => f === "true").length === 1 && inside.listed.includes("badge-star"), `before: ${opened.tracks} tracks; after: ${closed.listed} (${closed.tracks} tracks); the folder opened: ${inside.listed}`);
  // Over the names this time: the whole timeline counts.
  const label = await timeline.locator(".mg-tl-label").nth(1).boundingBox();
  await page.mouse.move(label.x + label.width / 2, label.y + label.height / 2);
  await numpad("+");
  const reopened = await rows();
  await shot(page, "67-numpad-plus-opened-all");
  check("56", "numpad plus over the timeline (here over the names) opens every object and folder again, at every depth", allClosed(closed) && allOpen(reopened), `${reopened.listed} (${reopened.tracks} of ${TRACKS} tracks)`);
  await openAgain();

  // Elsewhere: the preview, the side panel. Nothing changes.
  const stage = await page.locator('[data-testid="mograph-gizmo"]').boundingBox();
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await numpad("-");
  const overStage = await rows();
  const side = await page.locator(".mg-side").boundingBox();
  await page.mouse.move(side.x + side.width / 2, side.y + side.height / 2);
  await numpad("-");
  const overSide = await rows();
  await overLanes(0.5);
  await numpad("-");
  const control = await rows();
  check("56", "with the pointer over the preview or the side panel the keys do nothing (and over the timeline, the same key then does)", allOpen(overStage) && allOpen(overSide) && allClosed(control), `${overStage.tracks} and ${overSide.tracks} tracks still open; over the timeline: ${control.tracks}`);
  await numpad("+");
  await openAgain();

  // Typing in a field, with the pointer over the timeline: they type.
  const field = composerBox(page);
  await field.click();
  await overLanes(0.5);
  await numpad("-");
  await numpad("+");
  const typed = (await field.textContent()) ?? "";
  const whileTyping = await rows();
  await shot(page, "67-numpad-while-typing");
  await typeIn(page, field, "");
  await blur();
  check("56", "while typing in a field they type a minus and a plus, and the timeline stays as it was", typed === "-+" && allOpen(whileTyping), `typed "${typed}"`);
  await openAgain();

  // The zoom slider used just before (it keeps the focus, and takes no minus or plus): they still work.
  await slider.focus();
  await overLanes(0.5);
  await numpad("-");
  const afterSlider = await rows();
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  await numpad("+");
  check("56", "right after the zoom slider was used (the focus still on it) they work", focused === "Timeline zoom" && allClosed(afterSlider) && allOpen(await rows()), `focus on: ${focused}; ${afterSlider.tracks} tracks after numpad minus`);
  await blur();
  await openAgain();

  // A menu open over the editor (here a track's colors) has the keyboard: they do nothing.
  await page.locator('[data-object="title"] .mg-tl-el-row .mg-tl-label').click({ button: "right", timeout: 5000 });
  const menu = page.locator('[data-testid="mograph-tag-menu"]');
  await menu.waitFor({ timeout: 3000 });
  await overLanes(0.5);
  await numpad("-");
  const withMenu = await rows();
  await page.keyboard.press("Escape");
  await sleep(200);
  check("56", "with a menu open they do nothing", allOpen(withMenu) && (await menu.count()) === 0, `${withMenu.tracks} tracks still open`);
  await openAgain();

  // Ctrl with them is the app's page zoom (the main process takes it first): the page leaves the key alone and closes no row.
  // Recorded in the capture phase, after the editor's own listener (added earlier): it sees what the editor did with it.
  await page.evaluate(() => {
    window.__keys = [];
    window.addEventListener("keydown", (e) => window.__keys.push({ code: e.code, ctrl: e.ctrlKey, prevented: e.defaultPrevented }), true);
  });
  await overLanes(0.5);
  const dprBefore = await page.evaluate(() => window.devicePixelRatio);
  await numpad("-", 2);
  const withCtrl = await rows();
  const seenByPage = await page.evaluate(() => window.__keys.at(-1) ?? null);
  const dprAfter = await page.evaluate(() => window.devicePixelRatio);
  await pageZoomBack(dprBefore);
  // (Not seen at all: the main process took it, and then the page must have zoomed out.)
  const leftAlone = seenByPage === null ? dprAfter < dprBefore : seenByPage.code === "NumpadSubtract" && seenByPage.ctrl && !seenByPage.prevented;
  check("56", "Ctrl+numpad minus over the timeline closes no row and the page does not claim it (it stays the app's zoom-out key)", allOpen(withCtrl) && leftAlone, `the page saw ${JSON.stringify(seenByPage)}; devicePixelRatio ${dprBefore} → ${dprAfter}`);
  await openAgain();

  // #42 beside them: numpad period still finds the selected object, also after every row was closed.
  await page.locator('[data-object="dot-a"] .mg-tl-el').click({ timeout: 5000 });
  await sleep(200);
  await overLanes(0.5);
  await numpad("-");
  const hiddenDot = await timeline.locator('[data-object="dot-a"]').count();
  await numpad(".");
  const found = await page.locator(".mg-tl-group.found").evaluateAll((l) => l.map((e) => e.dataset.object).join());
  await shot(page, "67-numpad-period-after-minus");
  check("56", "numpad period (#42) still finds the selected object: after numpad minus it opens its folder and points it out", hiddenDot === 0 && found === "dot-a", `dot-a listed before: ${hiddenDot}; pointed out: ${found}`);
  await numpad("+");
  await page.keyboard.press("Escape");
  await openAgain();
}

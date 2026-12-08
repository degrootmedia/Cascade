/**
 * Part of mograph-verify.mjs (run that): the graph editor, and changing the
 * values of several keyframes at once. Real mouse and keyboard.
 */
import { openNew } from "./mograph-verify-objects.mjs";

/** A card that slides right and back (its `x`), and grows in three keyframes (its `scale`). */
const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "One moving card, to work on its curves." },
  meta: { title: "Curves", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [{ id: "card", type: "shape", shape: "rect", props: { x: 200, y: 260, width: 200, height: 200, fill: "#3366cc" } }],
  tracks: [
    { target: "card", property: "x", keyframes: [{ t: 0, value: 200 }, { t: 2000, value: 800 }, { t: 3500, value: 500, ease: "outCubic" }] },
    { target: "card", property: "scale", keyframes: [{ t: 500, value: 1 }, { t: 1500, value: 1.5 }, { t: 2500, value: 2 }] },
    { target: "card", property: "height", keyframes: [{ t: 500, value: 100 }, { t: 1500, value: 150 }, { t: 2500, value: 200 }] },
  ],
};

export async function verifyCurves(h) {
  const { page, check, shot, sleep, project, stageFrame, centerOf, dragMouse, scrubTo } = h;
  const id = await openNew(page, scene);
  const specOf = async () => (await project(page, id)).spec;
  const keyframes = async (property) => (await specOf()).tracks.find((t) => t.property === property).keyframes;
  const marker = (track, index) => page.locator(`[data-kf="${track}:${index}"]`);
  const point = (index) => page.locator(`[data-graph-kf="${index}"]`);
  const handle = (name) => page.locator(`[data-graph-handle="${name}"]`);
  const at = async (l) => centerOf(await l.boundingBox());
  const undo = async () => {
    await page.locator('[data-testid="prod-undo"]').click();
    await sleep(1100);
  };
  /** Where the card's left edge is drawn in the preview. */
  const drawnX = () => stageFrame(page).evaluate(() => document.querySelector('[data-el="card"]').getBoundingClientRect().left);
  /** The drawn curve as [ms, value] pairs: its pixels, read against the graph's own scale and the length of the video. */
  const curve = () =>
    page.evaluate(() => {
      const side = [...document.querySelectorAll(".mg-graph-side i")].map((e) => [parseFloat(e.style.top), Number(e.textContent)]);
      const [a, b] = [side[0], side[side.length - 1]];
      const lane = document.querySelector('[data-testid="mograph-ruler"]').getBoundingClientRect().width;
      const line = document.querySelector(".mg-graph-line").getAttribute("points").split(" ").map((p) => p.split(",").map(Number));
      return line.map(([x, y]) => [(x / lane) * 4000, a[1] + ((y - a[0]) / (b[0] - a[0])) * (b[1] - a[1])]);
    });
  const near = (points, ms) => points.reduce((best, p) => (Math.abs(p[0] - ms) < Math.abs(best[0] - ms) ? p : best))[1];

  /* ---------- the graph shows the property ---------- */
  const toggle = page.locator('[data-testid="mograph-graph-toggle"]');
  await toggle.click();
  await sleep(300);
  await page.locator(".mg-tl-prop-name", { hasText: /^x$/ }).click();
  await sleep(300);
  const value = await curve();
  const want = [[0, 200], [1000, 500], [2000, 800], [4000, 500]];
  await shot(page, "60-graph-value");
  check("16", "the graph shows the selected property's value over time", want.every(([t, v]) => Math.abs(near(value, t) - v) < 12) && (await page.locator("[data-graph-kf]").count()) === 3, want.map(([t]) => `${t} ms: ${near(value, t).toFixed(0)}`).join(", "));
  await page.locator(".mg-graph-kinds").getByRole("button", { name: "Speed" }).click();
  await sleep(300);
  const speed = await curve();
  await shot(page, "61-graph-speed");
  const fastest = near(speed, 2060);
  check("16", "switched to speed, it shows how fast the value changes: even at first, then a fast start that slows down to a stop", Math.abs(near(speed, 1000) - 300) < 12 && fastest < -450 && Math.abs(near(speed, 3450)) < 40 && Math.abs(near(speed, 3900)) < 12, `300 a second expected at 1 s: ${near(speed, 1000).toFixed(0)}; ${fastest.toFixed(0)} as it turns back, ${near(speed, 3450).toFixed(0)} as it arrives`);
  await page.locator(".mg-graph-kinds").getByRole("button", { name: "Value" }).click();
  await sleep(200);

  /* ---------- the playhead ---------- */
  const heads = () => page.evaluate(() => [".mg-timeline .mg-tl-playhead", ".mg-graph .mg-tl-playhead"].map((s) => document.querySelector(s).getBoundingClientRect().left));
  const apart = [];
  for (const ms of [0, 1300, 3900]) {
    await scrubTo(page, ms, 4000);
    const [a, b] = await heads();
    apart.push(Math.abs(a - b));
  }
  await page.getByLabel("Timeline zoom").fill("4");
  await page.locator('[data-testid="mograph-timeline"]').evaluate((v) => v.scrollTo(700, 0));
  await sleep(300);
  const [zoomed, zoomedGraph] = await heads();
  const lined = Math.abs((await at(marker(0, 1))).x - (await at(point(1))).x);
  await page.keyboard.press("Home");
  await page.keyboard.press(" ");
  await sleep(600);
  const [running, runningGraph] = await heads();
  await page.keyboard.press(" ");
  await page.getByLabel("Timeline zoom").fill("1");
  await sleep(300);
  check("16", "the graph's playhead is at the timeline's: after scrubbing, zoomed and scrolled, and while playing", Math.max(...apart, Math.abs(zoomed - zoomedGraph), Math.abs(running - runningGraph)) < 1 && lined < 1.5, `apart by ${[...apart, zoomed - zoomedGraph, running - runningGraph].map((n) => Math.abs(n).toFixed(2)).join(", ")} px; a keyframe and its marker by ${lined.toFixed(2)} px`);

  /* ---------- dragging a keyframe ---------- */
  await page.locator('[data-testid="mograph-facts"]').click();
  await page.keyboard.press("Escape"); // nothing selected: the graph keeps the property it showed
  await scrubTo(page, 2000, 4000);
  const before = await specOf();
  const x0 = await drawnX();
  const k1 = await at(point(1));
  await dragMouse(page, k1, { x: k1.x + 2, y: k1.y + 30 });
  const lower = (await keyframes("x"))[1];
  const x1 = await drawnX();
  check("16", "a keyframe dragged down in the graph gets a lower value at the same time, in the spec and in the preview", lower.t === 2000 && lower.value < 780 && Math.abs(x0 - x1 - (800 - lower.value)) < 1.5, `800 → ${lower.value} at ${lower.t} ms; drawn at ${x0.toFixed(0)}, then ${x1.toFixed(0)}`);
  await undo();
  const undone = JSON.stringify(await specOf()) === JSON.stringify(before);
  const k1b = await at(point(1));
  await dragMouse(page, k1b, { x: k1b.x - 20, y: k1b.y + 1 });
  const earlier = (await keyframes("x"))[1];
  await undo();
  check("16", "dragged sideways it moves in time only; each drag is one undo step", earlier.t < 1950 && earlier.value === 800 && undone && JSON.stringify(await specOf()) === JSON.stringify(before), `2000 → ${earlier.t} ms, value ${earlier.value}`);

  /* ---------- dragging a handle ---------- */
  await scrubTo(page, 1000, 4000);
  const m0 = await drawnX();
  const out = await at(handle("0:out"));
  const start = await at(point(0));
  await dragMouse(page, out, { x: out.x + 10, y: start.y - 1 });
  const m1 = await drawnX();
  const eased = (await keyframes("x"))[1].ease;
  await shot(page, "62-graph-handle-dragged");
  check("16", "a handle pulled flat eases the move: the spec gets a Bezier ease and the card has come less far halfway", eased?.type === "bezier" && eased.y1 === 0 && eased.x1 > 0.35 && m1 < m0 - 20, `ease ${JSON.stringify(eased)}; at 1 s the card is at ${m0.toFixed(0)}, then ${m1.toFixed(0)}`);
  const into = await at(handle("1:in"));
  await dragMouse(page, into, { x: into.x - 12, y: (await at(point(1))).y });
  const both = (await keyframes("x"))[1].ease;
  check("16", "the handle on the other side eases the arrival, and the first stays as it was", both.x1 === eased.x1 && both.y1 === eased.y1 && both.y2 === 1 && both.x2 < eased.x2, JSON.stringify(both));
  await page.locator(".mg-graph-kinds").getByRole("button", { name: "Speed" }).click();
  await sleep(200);
  const fast = await at(handle("1:in"));
  await dragMouse(page, fast, { x: fast.x, y: fast.y - 25 });
  const sped = (await keyframes("x"))[1].ease;
  check("16", "in the speed graph a handle sets the speed at its keyframe", sped.y2 < 1 && sped.x2 === both.x2 && (await drawnX()) !== m1, JSON.stringify(sped));
  await page.locator(".mg-graph-kinds").getByRole("button", { name: "Value" }).click();
  for (let i = 0; i < 3; i++) await undo();
  check("16", "undo takes the three handle drags back one by one", JSON.stringify(await specOf()) === JSON.stringify(before));

  /* ---------- the spec is the only state ---------- */
  await marker(0, 1).click();
  await page.locator('[data-testid="mograph-ease"]').selectOption("outBounce");
  await sleep(500);
  const bounce = await curve();
  const note = await page.locator(".mg-graph-note").textContent();
  const left = await page.locator("[data-graph-handle]").count();
  await shot(page, "63-graph-bounce");
  await undo();
  check("16", "an ease chosen in the keyframe's properties shows in the graph; one that is no Bezier is drawn without handles", Math.abs(near(bounce, 1000) - 200 - 600 * 0.765625) < 25 && left === 2 && /outBounce/.test(note), `at 1 s ${near(bounce, 1000).toFixed(0)}; ${left} handles left; "${note}"`);

  /* ---------- the values of several keyframes at once ---------- */
  const values = async (property) => (await keyframes(property)).map((k) => k.value).join(", ");
  const drawn = () => stageFrame(page).evaluate(() => Math.round(document.querySelector('[data-el="card"]').getBoundingClientRect().width));
  const propertyName = (name) => page.locator(".mg-tl-prop-name", { hasText: new RegExp(`^${name}$`) });
  /** Drag keyframe `index` in the graph to a value, and look before letting go. */
  const dragTo = async (index, by, look = async () => undefined) => {
    const perPx = await page.evaluate(() => {
      const [a, b] = [...document.querySelectorAll(".mg-graph-side i")].map((e) => [parseFloat(e.style.top), Number(e.textContent)]);
      return (b[1] - a[1]) / (a[0] - b[0]);
    });
    const p = await at(point(index));
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(p.x, p.y - ((by / perPx) * i) / 6);
    await sleep(300);
    const seen = await look();
    await page.mouse.up();
    await sleep(1100);
    return seen;
  };
  await scrubTo(page, 1500, 4000);
  await propertyName("height").click();
  await sleep(300);
  const live = await dragTo(1, 15, async () => stageFrame(page).evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-el="card"]')).height)));
  const grown = await values("height");
  await shot(page, "64-three-keyframes-together");
  const others = JSON.stringify((await specOf()).tracks.filter((t) => t.property !== "height")) === JSON.stringify(before.tracks.filter((t) => t.property !== "height"));
  await undo();
  const restored = await values("height");
  check("17", "100, 150 and 200 selected, the middle one dragged to 165: the others become 110 and 220, live in the preview; no other property changes", grown === "110, 165, 220" && live === 165 && others, `${grown}; drawn ${live} px high during the drag`);
  check("17", "one undo restores all three", restored === "100, 150, 200", restored);
  await page.keyboard.press("Escape");
  await dragTo(1, 15);
  const alone = await values("height");
  await undo();
  check("17", "with one keyframe selected only that one changes", alone === "100, 165, 200", alone);
  await marker(2, 0).click();
  await marker(2, 1).click({ modifiers: ["Control"] });
  await dragTo(1, 15);
  const two = await values("height");
  await undo();
  check("17", "a keyframe that is not selected stays as it was", two === "110, 165, 200", two);

  // The number in the panel: dragged, it changes them by a percentage; typed, all get that number.
  await propertyName("scale").click();
  await sleep(300);
  const label = page.locator(".mg-inspector .mg-drag-number", { hasText: "Value" });
  const shownValue = await page.locator(".mg-inspector .mg-field", { hasText: "Value" }).locator("input").inputValue();
  const l = await at(label);
  await dragMouse(page, l, { x: l.x + 15, y: l.y });
  const scaled = await values("scale");
  const focus = await page.evaluate(() => document.activeElement.tagName);
  await undo();
  check("17", "dragging the number in the panel does the same for the keyframe at the playhead (scale 1, 1.5, 2)", shownValue === "1.5" && scaled === "1.1, 1.65, 2.2" && focus !== "INPUT" && (await values("scale")) === "1, 1.5, 2", `${shownValue} shown; ${scaled}`);

  // In the preview: the playhead is on the middle one.
  const w0 = await drawn();
  const corner = await at(page.locator('[data-testid="mograph-gizmo-scale-se"]'));
  const middle = centerOf(await page.locator('[data-testid="mograph-gizmo-box"]').boundingBox());
  await dragMouse(page, corner, { x: middle.x + (corner.x - middle.x) * 1.1, y: middle.y + (corner.y - middle.y) * 1.1 });
  const [a, b, c] = (await keyframes("scale")).map((k) => k.value);
  const w1 = await drawn();
  await undo();
  check("17", "dragging the object in the preview does too", b > 1.6 && b < 1.7 && Math.abs(a / 1 - b / 1.5) < 0.001 && Math.abs(c / 2 - b / 1.5) < 0.001 && w1 > w0 && (await values("scale")) === "1, 1.5, 2", `scale ${a}, ${b}, ${c}; drawn ${w0} px wide, then ${w1}`);

  // Zero has no percentage.
  await page.keyboard.press("Escape");
  await marker(1, 0).click();
  await page.locator(".mg-inspector .mg-field", { hasText: "Value" }).locator("input").fill("0");
  await page.locator('[data-testid="mograph-facts"]').click();
  await sleep(600);
  await propertyName("scale").click();
  await sleep(300);
  const l2 = await at(label);
  await dragMouse(page, l2, { x: l2.x + 30, y: l2.y });
  const zero = await values("scale");
  await undo();
  await undo();
  check("17", "a selected keyframe at 0 gets the same amount added instead", zero === "0.3, 1.8, 2.4" && (await values("scale")) === "1, 1.5, 2", zero);
  await toggle.click();
}

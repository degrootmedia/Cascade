/**
 * Part of mograph-verify.mjs (run that): the properties panel beside the
 * tracks. It is always there, and nothing moves when the selection changes.
 */
import { openNew } from "./mograph-verify-objects.mjs";

const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Objects of each kind that has properties to show." },
  meta: { title: "Panel", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "card", type: "shape", shape: "rect", props: { x: 200, y: 260, width: 200, height: 200, fill: "#3366cc" } },
    { id: "note", type: "text", text: "Plain text", props: { x: 700, y: 300 } },
    { id: "tick", type: "lottie", src: "lottie:checkmark", start: 500, props: { x: 900, y: 80, width: 100, height: 100 } },
    { id: "dust", type: "particles", preset: "dust" },
  ],
  tracks: [
    { target: "card", property: "x", keyframes: [{ t: 0, value: 200 }, { t: 1500, value: 800, ease: { type: "bezier", x1: 0.3, y1: 0, x2: 0.2, y2: 1 } }, { t: 3500, value: 500, ease: "outCubic" }] },
    { target: "card", property: "fill", keyframes: [{ t: 0, value: "#3366cc" }, { t: 1500, value: "#cc6633" }] },
  ],
};

/** The kind of object with the most numbers. */
const space = {
  version: 1,
  kind: "3d",
  approach: { id: "three", reason: "A cube in space, for its numbers." },
  meta: { title: "Panel 3D", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "cam", type: "camera", props: { x: 0, y: 0, z: 6 } },
    { id: "sun", type: "light", light: "ambient", props: { intensity: 1 } },
    { id: "cube", type: "mesh", geometry: "box", props: { x: -1.25, rotY: -135, color: "#88aaff" } },
  ],
  tracks: [{ target: "cube", property: "rotX", keyframes: [{ t: 0, value: 0 }, { t: 2000, value: 90 }] }],
};

export async function verifyPanel(h) {
  const { page, check, shot, sleep } = h;
  await openNew(page, scene);
  const panel = page.locator('[data-testid="mograph-properties"]');
  const marker = (track, index) => page.locator(`[data-kf="${track}:${index}"]`);
  const name = (id) => page.locator(`[data-object="${id}"] .mg-tl-el`);
  /** Where everything of the editor is that must not move. */
  const layout = () =>
    page.evaluate(() => {
      const box = (e) => {
        const r = e.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height].map((n) => n.toFixed(1)).join(" ");
      };
      return [".mg-timeline", '[data-testid="mograph-ruler"]', ".mg-props", ".mg-stages", ".mg-transport"].map((s) => `${s} ${box(document.querySelector(s))}`).concat([...document.querySelectorAll(".mg-kf")].map(box)).join("\n");
    });
  /** What sticks out, at this size. */
  const sticksOut = () =>
    page.evaluate(() => {
      const out = [];
      const root = document.querySelector(".mg-root");
      if (document.documentElement.scrollWidth > innerWidth + 1 || root.scrollWidth > root.clientWidth + 1) out.push("the editor scrolls sideways");
      const p = document.querySelector(".mg-props");
      const pr = p.getBoundingClientRect();
      if (p.scrollWidth > p.clientWidth + 1) out.push(`the panel's content is ${p.scrollWidth} px in ${p.clientWidth}`);
      for (const e of p.querySelectorAll("input[type=number]")) if (e.scrollWidth > e.clientWidth + 1) out.push(`${e.value} does not fit its field`);
      // In a window too short for the editor's parts, the production's body scrolls to the rest: cut off is what
      // cannot be reached.
      const ws = document.querySelector(".mg-lower").getBoundingClientRect();
      const body = document.querySelector(".prod-body");
      const reach = body ? body.scrollHeight - body.clientHeight - body.scrollTop : 0;
      if (ws.bottom > innerHeight + 1 + reach || document.documentElement.scrollHeight > innerHeight + 1) out.push("the editor is taller than the window, and nothing scrolls to the rest");
      for (const e of p.querySelectorAll("input, select, button, strong, svg")) {
        const r = e.getBoundingClientRect();
        if (r.left < pr.left || r.right > pr.right) out.push(`${e.tagName} ${e.textContent.slice(0, 20)} is cut off`);
      }
      // A row that is pointed at shows its menus: its name is still there to click.
      for (const e of document.querySelectorAll(".mg-tl-el")) if (e.getBoundingClientRect().width < 20) out.push(`the name ${e.textContent} is only ${e.getBoundingClientRect().width} px wide`);
      // (No list of videos on the left any more: they are a menu in the header.)
      const boxes = [".mg-timeline", ".mg-props", ".mg-side"].map((s) => [s, document.querySelector(s).getBoundingClientRect()]);
      for (let i = 1; i < boxes.length; i++) if (boxes[i][1].left < boxes[i - 1][1].right - 1) out.push(`${boxes[i][0]} is over ${boxes[i - 1][0]}`);
      if (boxes[0][1].width < 180) out.push(`the timeline is only ${boxes[0][1].width} px wide`);
      const stage = document.querySelector(".mg-stages").getBoundingClientRect();
      if (stage.height < 90) out.push(`the preview is only ${stage.height} px high`);
      return out;
    });
  const empty = async () => ({ text: (await panel.innerText()).trim(), open: await panel.isVisible() });

  const first = await empty();
  check("18", "the panel is there when the editor opens, with a line saying to select a keyframe", first.open && first.text === "Select a keyframe to see its properties.", first.text);
  await marker(0, 1).click();
  const filled = await panel.innerText();
  const inputs = await panel.locator("input[type=number]").evaluateAll((l) => l.map((e) => e.value));
  check("18", "a selected keyframe's time, value and ease are in it", /card · x/.test(filled) && inputs.slice(0, 2).join() === "1500,800" && (await panel.locator('[data-testid="mograph-ease"]').inputValue()) === "type:bezier" && inputs.length === 6, inputs.join(", "));
  await page.keyboard.press("Escape");
  check("18", "deselected, the line is back", (await empty()).text === first.text);

  const selections = [
    ["a keyframe", () => marker(0, 1).click()],
    ["a first keyframe", () => marker(0, 0).click({ position: { x: 11, y: 8 } })], // (its left half is under the names)
    ["a color", () => marker(1, 1).click()],
    ["two keyframes", () => marker(0, 1).click({ modifiers: ["Control"] })],
    ["an object", () => name("note").click()],
    ["an animation", () => name("tick").click()],
    ["particles", () => name("dust").click()],
    ["nothing", () => page.keyboard.press("Escape")],
  ];
  const original = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  const graphToggle = page.locator('[data-testid="mograph-graph-toggle"]');
  for (const [width, height, graph] of [[1920, 1080], [1366, 768], [1100, 780], [900, 700], [720, 600], [1920, 1080, true], [1100, 780, true], [1078, 698, true], [720, 600, true]]) {
    await page.setViewportSize({ width, height });
    if ((await graphToggle.getAttribute("aria-pressed")) !== String(!!graph)) await graphToggle.click();
    await sleep(500);
    // (The production's body is scrolled back too: in a window too short for the editor it scrolls, like the timeline.)
    const home = () => page.evaluate(() => [document.querySelector('[data-testid="mograph-timeline"]'), document.querySelector(".prod-body")].forEach((v) => v?.scrollTo(0, 0)));
    await home();
    const before = await layout();
    const moved = [];
    const cut = [];
    for (const [what, select] of selections) {
      await select();
      await sleep(250);
      await home();
      if ((await layout()) !== before) moved.push(what);
      for (const c of await sticksOut()) cut.push(`${what}: ${c}`);
      if (what === "a keyframe") await shot(page, `70-panel-${width}${graph ? "-graph" : ""}`);
    }
    const scroll = await panel.evaluate((p) => [p.scrollHeight, p.clientHeight]);
    check("18", `at ${width} × ${height}${graph ? " with the graph open" : ""} nothing moves or changes size when the selection changes, and nothing is cut off`, moved.length === 0 && cut.length === 0, [...moved.map((m) => `moved: ${m}`), ...new Set(cut)].join("; ") || `the panel is ${scroll[1]} px high`);
  }
  await graphToggle.click();

  await openNew(page, space);
  const cut = [];
  for (const [width, height] of [[1920, 1080], [1100, 780], [720, 600]]) {
    await page.setViewportSize({ width, height });
    await sleep(500);
    const before = await layout();
    await name("cube").click();
    await sleep(250);
    for (const c of await sticksOut()) cut.push(`${width}: ${c}`);
    if ((await layout()) !== before) cut.push(`${width}: the timeline moved`);
    await shot(page, `71-panel-3d-${width}`);
    await page.keyboard.press("Escape");
  }
  check("18", "the numbers of a 3D object fit it too", cut.length === 0, cut.join("; "));
  await page.setViewportSize(original);
  await sleep(500);
}

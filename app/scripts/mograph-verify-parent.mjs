/**
 * Part of mograph-verify.mjs (run that): parenting.
 *
 *   - a text label parented in the spec to a moving, turning van follows it,
 *     in the preview and in the exported video; and is drawn exactly as the
 *     same label inside a group that takes the van's motion (the way groups
 *     always worked): the recorded frames are the same pixel for pixel
 *   - the same for parents with no size of their own, turned and scaled: a
 *     text without a width and an image at its own size (where they turn about
 *     is only known once the browser has measured them)
 *   - in the timeline: a row dragged onto another object's name ("Into van")
 *     is listed under it, set in, does not move at the drop and follows its
 *     parent from then on; dragged out ("Out of van") it stays where it is and
 *     moves on its own again; one undo step each
 *   - near the edge of a name a drop reorders, as before; a drop while playing
 *     lands at the stopped playhead
 *   - the Parent picker, and "None"; a parent scaled to 0 (said); a loop by
 *     drag and by the picker, refused with the reason
 *   - removing a parent keeps its child, where it was, and says where it went
 *   - kept in place where it is harder to work out: out of a parent whose own parent is turned off, and a box that
 *     grows from its middle put into a turned, scaled object inside a turned group (at every instant)
 *   - asked for a scene that needs it, the assistant writes `parent`, as its
 *     skill says
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openNew } from "./mograph-verify-objects.mjs";

const W = 1280;

const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Objects that carry others along." },
  meta: { title: "Parents", width: W, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "van", type: "shape", shape: "rect", props: { x: 100, y: 420, width: 240, height: 100, radius: 12, fill: "#2f81f7" } },
    { id: "tag", type: "text", text: "SALE", fontWeight: 700, parent: "van", props: { x: 70, y: -64, fontSize: 40, color: "#ffd33d" } },
    { id: "sign", type: "text", text: "Open", fontWeight: 700, props: { x: 1000, y: 600, fontSize: 44, color: "#3fb950" } },
    // A parent with no width: where it turns about is only known once the text is measured.
    { id: "word", type: "text", text: "Hello", fontWeight: 700, props: { x: 200, y: 110, fontSize: 56, color: "#f0f6fc", rotate: 18, scale: 1.4 } },
    { id: "dot", type: "shape", shape: "ellipse", parent: "word", props: { x: -10, y: -10, width: 22, height: 22, fill: "#ff00ff" } },
    { id: "squash", type: "shape", shape: "rect", props: { x: 600, y: 120, width: 120, height: 60, fill: "#8957e5", scale: 0 } },
  ],
  tracks: [
    { target: "van", property: "x", keyframes: [{ t: 0, value: 100 }, { t: 3000, value: 760, ease: "inOutCubic" }] },
    { target: "van", property: "rotate", keyframes: [{ t: 0, value: 0 }, { t: 3000, value: 24 }] },
  ],
};
/** An image at its own size (160 x 90, made below), turned and scaled, with a pin on it. */
const withPicture = (spec) => ({
  ...spec,
  elements: [
    ...spec.elements,
    { id: "pic", type: "image", src: "assets/badge.png", props: { x: 880, y: 260, rotate: -14, scale: 0.8 } },
    { id: "pin", type: "shape", shape: "ellipse", parent: "pic", props: { x: 140, y: -12, width: 24, height: 24, fill: "#ff7b72" } },
  ],
});

/**
 * The same video with a group standing in for `parent`: as large as it is, turned about the same point, moving the
 * same way, holding its children. The way children were always drawn, before any element could be a parent.
 */
function twin(spec, parent, size) {
  const p = spec.elements.find((e) => e.id === parent);
  const id = `${parent}-twin`;
  const group = { id, type: "group", props: { x: p.props.x ?? 0, y: p.props.y ?? 0, rotate: p.props.rotate ?? 0, scale: p.props.scale ?? 1, width: size[0], height: size[1] } };
  const at = spec.elements.indexOf(p);
  return {
    ...spec,
    elements: [...spec.elements.slice(0, at + 1), group, ...spec.elements.slice(at + 1)].map((e) => (e.parent === parent ? { ...e, parent: id } : e)),
    tracks: [...spec.tracks, ...spec.tracks.filter((t) => t.target === parent).map((t) => ({ ...t, target: id }))],
  };
}

/**
 * Where keeping in place is harder to work out: a dot inside a box inside a turned box (to be turned off), a group
 * holding a turned, scaled plate, and a bar that grows from its middle.
 */
const harder = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Shapes inside shapes." },
  meta: { title: "Parents, harder", width: W, height: 720, fps: 30, durationMs: 2000, background: "#0d1117" },
  elements: [
    { id: "q", type: "shape", shape: "rect", props: { x: 300, y: 150, width: 300, height: 120, rotate: 10, fill: "#30363d" } },
    { id: "p", type: "shape", shape: "rect", parent: "q", props: { x: 60, y: 30, width: 120, height: 60, rotate: -20, fill: "#8957e5" } },
    { id: "c", type: "shape", shape: "ellipse", parent: "p", props: { x: 20, y: 10, width: 30, height: 30, fill: "#ff7b72" } },
    { id: "stack", type: "group", props: { x: 700, y: 380, width: 300, height: 200, rotate: 15 } },
    { id: "plate", type: "shape", shape: "rect", parent: "stack", props: { x: 40, y: 40, width: 200, height: 100, rotate: 30, scale: 1.5, fill: "#2f81f7" } },
    { id: "bar", type: "shape", shape: "rect", props: { x: 100, y: 560, height: 40, fill: "#3fb950" } },
  ],
  tracks: [{ target: "bar", property: "width", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 400 }] }],
};

/** The video the stand-in assistant writes when asked for a tag that rides on a van. */
const vanSpec = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "A simple scene with no real software: a van drives across with a price tag riding on it." },
  meta: { title: "Delivery", width: W, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "road", type: "shape", shape: "rect", props: { x: 0, y: 560, width: 1280, height: 8, fill: "#30363d" } },
    { id: "van", type: "shape", shape: "rect", props: { x: 80, y: 440, width: 260, height: 110, radius: 14, fill: "#2f81f7" } },
    { id: "price", type: "text", text: "$19", parent: "van", fontWeight: 700, props: { x: 90, y: -70, fontSize: 44, color: "#ffd33d" } },
  ],
  tracks: [{ target: "van", property: "x", keyframes: [{ t: 0, value: 80 }, { t: 3200, value: 900, ease: "inOutCubic" }] }],
};

/** What the stand-in assistant saw for each request for a tag on a van: the turn and its instructions. */
export const parentTurns = [];

/** The stand-in assistant, working as the skill says: a label that follows a moving object is its child. */
export function answerParent(turn, use, usage, system) {
  parentTurns.push({ turn, system });
  if (turn.results.length === 0) return { blocks: [{ type: "text", text: "The price tag should ride on the van, so I'll make it the van's child." }, use("mograph_set_spec", { spec: vanSpec })], usage: usage(5200, 700) };
  return { blocks: [{ type: "text", text: "**Approach:** explainer, because there is no real software in it.\n**What it shows:** a van drives across with its price tag riding on it (the tag is the van's child).\n**Length:** 4 s, 1280 × 720, 30 fps.\n**Still wrong:** nothing." }], usage: usage(6000, 60) };
}

/** Two PNGs compared in the app (it has a PNG decoder): how many pixels differ, by how much at most, and where. */
const differ = (page, a, b) =>
  page.evaluate(
    async ({ a64, b64 }) => {
      const load = async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const g = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return { w: img.naturalWidth, h: img.naturalHeight, data: g.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data };
      };
      const [A, B] = [await load(a64), await load(b64)];
      let [differing, maxDiff, box] = [0, 0, null];
      if (A.w === B.w && A.h === B.h)
        for (let i = 0; i < A.data.length; i += 4) {
          const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
          if (!d) continue;
          differing++;
          maxDiff = Math.max(maxDiff, d);
          const [x, y] = [(i / 4) % A.w, Math.floor(i / 4 / A.w)];
          box = box ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
        }
      return { size: A.w === B.w && A.h === B.h ? `${A.w}x${A.h}` : `${A.w}x${A.h} vs ${B.w}x${B.h}`, differing, maxDiff, box };
    },
    { a64: a.toString("base64"), b64: b.toString("base64") }
  );

const elOf = (spec, id) => spec.elements.find((e) => e.id === id);
const fmt = (r) => (r ? `${r.x.toFixed(1)},${r.y.toFixed(1)} ${r.w.toFixed(1)}×${r.h.toFixed(1)}` : "none");
/** Two boxes within `px` on every side. */
const near = (a, b, px = 1) => !!a && !!b && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px && Math.abs(a.w - b.w) <= px && Math.abs(a.h - b.h) <= px;
const mid = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export async function verifyParent(h) {
  const { page, check, shot, sleep, project, stageFrame, sendPrompt, problems, stillAt, comparePngs, scrubTo, outFile, ffmpegBin, scratch } = h;
  const errorsBefore = problems.length;
  const saved = () => sleep(1300); // the stage is asked where things are, then the debounced save

  /** A picture to put in a project, made in the page. */
  const badge = await page.evaluate(() => {
    const c = document.createElement("canvas");
    [c.width, c.height] = [160, 90];
    const g = c.getContext("2d");
    g.fillStyle = "#d29922";
    g.fillRect(0, 0, 160, 90);
    g.fillStyle = "#0d1117";
    g.fillRect(20, 20, 40, 40);
    return c.toDataURL("image/png");
  });
  /** A new project with `spec`, its picture added first. */
  const make = async (spec) => {
    const id = await openNew(page, { ...spec, elements: spec.elements.filter((e) => e.id !== "pic" && e.parent !== "pic" && e.parent !== "pic-twin" && e.id !== "pic-twin") });
    await page.evaluate(({ id, d }) => window.cascade.addMographAssetData(id, "badge.png", d), { id, d: badge });
    await page.evaluate(
      async ({ id, spec }) => {
        const r = await window.cascade.saveMographSpec(id, (await window.cascade.openMograph(id)).rev, spec);
        if (!r.ok) throw new Error(r.error);
        await window.cascade.renameMograph(id, spec.meta.title); // tells the editor what was saved
      },
      { id, spec }
    );
    await sleep(1200);
    return id;
  };
  const specOf = async (id) => (await project(page, id)).spec;
  /** Where the preview draws an element, in stage pixels. */
  const rectOf = (id) =>
    stageFrame(page).evaluate((e) => {
      const r = document.querySelector(`[data-el="${e}"]`).getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    }, id);
  const rects = async (ids) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await rectOf(id)])));
  const kids = ["tag", "dot", "pin"];

  /* ---------- in the spec: preview and export, against the group twin ---------- */
  const pa = await make(withPicture(scene));
  const collapse = page.getByRole("button", { name: "Collapse", exact: true });
  if (await collapse.count()) await collapse.click();
  // The parents with no size, as the browser measured them (to the fraction of a pixel: offsetWidth rounds).
  const sizes = await stageFrame(page).evaluate(() =>
    Object.fromEntries(
      ["word", "pic"].map((id) => {
        const s = getComputedStyle(document.querySelector(`[data-el="${id}"]`));
        return [id, [parseFloat(s.width), parseFloat(s.height)]];
      })
    )
  );
  const times = [0, 1500, 3000];
  const previewA = [];
  for (const t of times) {
    await scrubTo(page, t, 4000);
    previewA.push(await rects([...kids, "van"]));
  }
  await shot(page, "95-parent-in-spec");
  const twinSpec = twin(twin(twin(withPicture(scene), "van", [240, 100]), "word", sizes.word), "pic", sizes.pic);
  const pb = await make({ ...twinSpec, meta: { ...twinSpec.meta, title: "Parents, as groups" } });
  const previewB = [];
  for (const t of times) {
    await scrubTo(page, t, 4000);
    previewB.push(await rects(kids));
  }
  const followed = dist(mid(previewA[0].tag), mid(previewA[2].tag)) > 500 && dist(mid(previewA[0].tag), mid(previewA[0].van)) > 0;
  const samePreview = times.every((_, i) => kids.every((k) => near(previewA[i][k], previewB[i][k], 0.5)));
  check(
    "21",
    "in the preview a label parented to a moving, turning van follows it, exactly where a group taking the van's motion puts it (and the same for a text and an image with no size of their own, turned and scaled)",
    followed && samePreview,
    `tag at 0 / 1.5 / 3 s: ${previewA.map((r) => fmt(r.tag)).join(" → ")}; as a group's child: ${previewB.map((r) => fmt(r.tag)).join(" → ")}; dot ${fmt(previewA[1].dot)} vs ${fmt(previewB[1].dot)}; pin ${fmt(previewA[1].pin)} vs ${fmt(previewB[1].pin)}; measured sizes ${JSON.stringify(sizes)}`
  );
  const diffs = [];
  for (const t of times) diffs.push(await differ(page, await stillAt(pa, t), await stillAt(pb, t)));
  // The twin's group has the size the preview measured the text at; at another display scale the recorder may lay
  // the text out a fraction of a pixel wider or narrower, which moves the twin's dot, not the real one (its holder
  // reads where the text turns about in the recorder itself). So: the same, or barely different inside that dot only.
  const inDot = (d, i) => {
    const r = previewA[i].dot;
    return !!d.box && d.box.x0 >= r.x - 2 && d.box.y0 >= r.y - 2 && d.box.x1 <= r.x + r.w + 2 && d.box.y1 <= r.y + r.h + 2;
  };
  check(
    "21",
    `recorded (at a display scale of ${h.displayScale || "the display's own"}), every frame is the group twin's, pixel for pixel${h.displayScale && h.displayScale !== "1" ? " (or within 3 of 255 inside the dot of the text with no width)" : ""}`,
    diffs.every((d, i) => d.size === "1280x720" && (d.differing === 0 || (h.displayScale !== "1" && d.maxDiff <= 3 && inDot(d, i)))),
    diffs.map((d, i) => `${times[i]} ms: ${d.size}, ${d.differing} pixels differ (largest ${d.maxDiff})${d.box ? ` at x ${d.box.x0}-${d.box.x1}, y ${d.box.y0}-${d.box.y1} (the dot: ${fmt(previewA[i].dot)})` : ""}`).join("; ")
  );
  await page.locator(".mg-project", { hasText: /^Parents$/ }).click();
  await page.waitForFunction(() => document.querySelector(".mg-head h2")?.textContent === "Parents", null, { timeout: 10_000 });
  await sleep(800);
  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  await page.locator('[data-testid="mograph-export"]').click();
  await page.locator('[data-testid="mograph-exports"] li').first().waitFor({ timeout: 300_000 });
  const exp = (await project(page, pa)).exports.at(-1);
  const pulled = path.join(scratch, "parent-1500.png");
  spawnSync(ffmpegBin, ["-y", "-ss", "1.5", "-i", outFile(pa, exp.file), "-frames:v", "1", pulled]);
  const fromVideo = fs.existsSync(pulled) ? await comparePngs(page, await stillAt(pb, 1500), fs.readFileSync(pulled)) : null;
  fs.copyFileSync(outFile(pa, exp.file), path.join(h.outDir, "parent-export.mp4"));
  check("21", "and the exported video shows it so: its frame at 1.5 s is the group twin's (within video compression)", !!fromVideo && fromVideo.meanDiff < 3, fromVideo ? `mean difference ${fromVideo.meanDiff.toFixed(2)} of 255 per pixel, ${fromVideo.b.join("x")}` : "no frame could be read from the video");
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- the timeline: into, out, edge, while playing ---------- */
  const hint = page.locator('[data-testid="mograph-drop-hint"]');
  const row = (id) => page.locator(`[data-object="${id}"]`);
  /** Drag a row by its name to height `y()` (asked once it is held), look, let go. */
  const dragRow = async (id, y, look = async () => undefined) => {
    const name = row(id).locator(".mg-tl-el-row .mg-tl-el").first();
    await name.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const a = h.centerOf(await name.boundingBox());
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await sleep(150);
    // Near its edge the list scrolls: follow the place, as a person does, until it stands still.
    for (let last = null, i = 0; i < 60; i++) {
      const to = await y();
      await page.mouse.move(a.x, to, { steps: i ? 1 : 10 });
      if (to === last) break;
      last = to;
      await sleep(100);
    }
    await sleep(200);
    const seen = await look();
    await page.mouse.up();
    await saved();
    return seen;
  };
  const middleOfName = async (id) => {
    const b = await row(id).locator(".mg-tl-el-row").first().boundingBox();
    return b.y + b.height / 2;
  };
  const depthOf = (id) => row(id).evaluate((e) => e.style.getPropertyValue("--depth"));
  const listed = () => page.locator("[data-object]").evaluateAll((l) => l.map((e) => e.dataset.object).join(" "));

  await scrubTo(page, 1500, 4000);
  const signBefore = await rectOf("sign");
  const tagAt = async () => mid(await rectOf("tag"));
  const pill = await dragRow("sign", () => middleOfName("van"), async () => {
    const text = await hint.textContent();
    const outlined = await row("van").evaluate((e) => e.classList.contains("drop-into"));
    await shot(page, "96-parent-drag-into");
    return { text, outlined };
  });
  const intoSpec = await specOf(pa);
  const signAt1500 = await rectOf("sign");
  const order = await listed();
  check(
    "21",
    'a row dragged onto the middle of another object\'s name says "Into van", goes inside it, is listed under it set in, and does not move on screen',
    pill.text === "Into van" && pill.outlined && elOf(intoSpec, "sign").parent === "van" && (await depthOf("sign")) === "1" && /van sign tag/.test(order) && near(signAt1500, signBefore),
    `pill "${pill.text}" (outlined: ${pill.outlined}); parent ${elOf(intoSpec, "sign").parent}; rows ${order}; depth ${await depthOf("sign")}; on screen ${fmt(signBefore)} → ${fmt(signAt1500)}`
  );
  await shot(page, "97-parent-indented");
  const [s1, t1] = [mid(signAt1500), await tagAt()];
  await scrubTo(page, 3000, 4000);
  const [s2, t2] = [mid(await rectOf("sign")), await tagAt()];
  check("21", "from then on it moves and turns with its parent: it keeps its distance to the van's other child as the van drives and turns", dist(s1, s2) > 100 && Math.abs(dist(s1, t1) - dist(s2, t2)) < 1, `moved ${dist(s1, s2).toFixed(1)} px; distance to the tag ${dist(s1, t1).toFixed(2)} → ${dist(s2, t2).toFixed(2)}`);

  await page.keyboard.press("Control+z");
  await saved();
  const undone = await specOf(pa);
  await page.keyboard.press("Control+Shift+z");
  await saved();
  check("21", "Ctrl+Z takes the drop back in one step, and Ctrl+Shift+Z does it again", elOf(undone, "sign").parent === undefined && elOf(undone, "sign").props.x === 1000 && elOf(await specOf(pa), "sign").parent === "van", `undone: parent ${elOf(undone, "sign").parent}, x ${elOf(undone, "sign").props.x}`);

  await scrubTo(page, 1500, 4000);
  const beforeOut = await rectOf("sign");
  const outPill = await dragRow("sign", async () => (await row("van").boundingBox()).y + 3, async () => hint.textContent());
  const outSpec = await specOf(pa);
  const afterOut = await rectOf("sign");
  await scrubTo(page, 3000, 4000);
  const later = await rectOf("sign");
  check(
    "21",
    'dragged out between the rows around its parent it says "Out of van", comes back to the top level, stays where it is, and no longer moves with the van',
    outPill === "Out of van" && elOf(outSpec, "sign").parent === undefined && (await depthOf("sign")) === "0" && near(afterOut, beforeOut) && near(later, afterOut),
    `pill "${outPill}"; parent ${elOf(outSpec, "sign").parent}; at the drop ${fmt(beforeOut)} → ${fmt(afterOut)}; at 3 s ${fmt(later)}`
  );

  const orderBefore = (await specOf(pa)).elements.map((e) => e.id).join(" ");
  const edge = await dragRow("sign", async () => {
    const b = await row("squash").locator(".mg-tl-el-row").first().boundingBox();
    return b.y + b.height - 3;
  }, async () => (await hint.count()) === 0);
  const edgeSpec = await specOf(pa);
  check("21", "let go near the lower edge of a name, it moves in front of or behind it as before, and does not go inside", edge && elOf(edgeSpec, "sign").parent === undefined && edgeSpec.elements.map((e) => e.id).join(" ") !== orderBefore, `${orderBefore} → ${edgeSpec.elements.map((e) => e.id).join(" ")}`);

  const still = await rectOf("sign");
  await page.locator('[data-testid="mograph-play"]').click();
  await sleep(300);
  await dragRow("sign", () => middleOfName("van"));
  const playing = await page.locator('[data-testid="mograph-play"]').getAttribute("aria-pressed");
  const whilePlaying = await rectOf("sign");
  check("21", "dropped while the video plays, playback stops and it stays where it was drawn at that instant", elOf(await specOf(pa), "sign").parent === "van" && playing === "false" && near(whilePlaying, still), `playing: ${playing}; ${fmt(still)} → ${fmt(whilePlaying)}`);

  /* ---------- the picker, a parent at scale 0, loops ---------- */
  const select = page.locator('[data-testid="mograph-parent-select"]');
  // Texts, one after the other: a text's own inspector sits beside the picker.
  for (const id of ["word", "tag", "van", "sign"]) {
    await row(id).locator(".mg-tl-el").first().click();
    await sleep(150);
  }
  const pickers = await page.locator('[data-testid="mograph-parent"]').evaluateAll((l) => l.map((e) => e.querySelector("select")?.getAttribute("aria-label")));
  check("21", "the properties panel has one Parent picker, for the selected object, after selecting several in turn", pickers.length === 1 && pickers[0] === "Parent of sign", pickers.join(", "));
  await scrubTo(page, 1500, 4000);
  const pickBefore = await rectOf("sign");
  await select.selectOption("");
  await saved();
  const none = { parent: elOf(await specOf(pa), "sign").parent, at: await rectOf("sign") };
  await select.selectOption("word");
  await saved();
  const picked = { parent: elOf(await specOf(pa), "sign").parent, at: await rectOf("sign") };
  await shot(page, "98-parent-picker");
  check("21", 'the Parent picker sets the parent, and "None" takes it away, the object staying where it is each time', none.parent === undefined && picked.parent === "word" && near(none.at, pickBefore) && near(picked.at, pickBefore), `None: ${none.parent} at ${fmt(none.at)}; word: ${picked.parent} at ${fmt(picked.at)}; before ${fmt(pickBefore)}`);

  await select.selectOption("squash");
  await saved();
  const notice = (await page.locator(".mg-notices .mg-warn").first().textContent()) ?? "";
  check("21", "a parent scaled to 0 still takes it, and the notice says it could not be kept in place", elOf(await specOf(pa), "sign").parent === "squash" && notice.includes("could not be kept where it was on screen: a parent is scaled to 0 at the playhead"), notice);
  await page.locator('[data-testid="mograph-undo"]').click();
  await saved();
  const left = await page.locator(".mg-notices .mg-warn").allTextContents();
  check("21", "Undo takes it back to its old parent, and the notice about the change it undid goes with it", elOf(await specOf(pa), "sign").parent === "word" && left.length === 0, `parent ${elOf(await specOf(pa), "sign").parent}; notices left: ${left.join(" | ") || "none"}`);

  await row("van").locator(".mg-tl-el").first().click();
  await sleep(300);
  const option = await select.locator('option[value="tag"]').evaluate((o) => ({ disabled: o.disabled, text: o.textContent, title: o.title }));
  const loopBefore = JSON.stringify(await specOf(pa));
  const loopPill = await dragRow("van", () => middleOfName("tag"), async () => {
    const text = await hint.textContent();
    await shot(page, "99-parent-loop-refused");
    return text;
  });
  const loopNotice = (await page.locator(".mg-notices .mg-warn").first().textContent()) ?? "";
  const reason = 'Can\'t put "van" inside "tag": "tag" is already inside "van".';
  check(
    "21",
    "a loop is refused with the reason: dragged onto what is inside it (the pill, then the notice) and in the picker (that choice is off, and says why); nothing changes",
    option.disabled && option.text === "tag (inside van)" && option.title === reason && loopPill === reason && loopNotice === reason && JSON.stringify(await specOf(pa)) === loopBefore,
    `picker: ${JSON.stringify(option)}; pill "${loopPill}"; notice "${loopNotice}"`
  );

  /* ---------- removing a parent ---------- */
  await scrubTo(page, 1500, 4000);
  const tagBefore = await rectOf("tag");
  const x = page.locator('[aria-label="Remove van from the video"]');
  await row("van").locator(".mg-tl-el-row").first().hover(); // the × shows on the row under the pointer
  const tip = await x.getAttribute("title");
  await x.click();
  await saved();
  const gone = await specOf(pa);
  const goneNotice = (await page.locator(".mg-notices .mg-warn").first().textContent()) ?? "";
  const tagAfter = await rectOf("tag");
  check(
    "21",
    "removing a parent leaves its children in the video, at the top level, where they were on screen, and says so",
    tip === "Remove van (tag stays). Undo brings it back." && !elOf(gone, "van") && elOf(gone, "tag")?.parent === undefined && near(tagAfter, tagBefore) && goneNotice === '"tag" is now at the top level.',
    `× says "${tip}"; tag ${fmt(tagBefore)} → ${fmt(tagAfter)}; notice "${goneNotice}"`
  );
  await page.locator('[data-testid="mograph-undo"]').click();
  await saved();
  check("21", "and Undo brings the parent back with its child inside it", elOf(await specOf(pa), "van") && elOf(await specOf(pa), "tag").parent === "van", JSON.stringify(elOf(await specOf(pa), "tag")));

  /* ---------- harder places: a turned-off grandparent, a box that grows, a group above ---------- */
  const ph = await make(harder);
  // A dot two levels inside a turned box: where it is while that box is on.
  await scrubTo(page, 500, 2000);
  const dotOn = await rectOf("c");
  await row("q").locator(".mg-tl-el-row").first().hover();
  await page.locator('[aria-label="Turn off q"]').click();
  await saved();
  await row("c").locator(".mg-tl-el").first().click();
  await select.selectOption("");
  await saved();
  const dotOut = await rectOf("c");
  check(
    "21",
    "taken out of a parent whose own parent is turned off (and turned), it stays exactly where it was drawn",
    elOf(await specOf(ph), "c").parent === undefined && near(dotOut, dotOn),
    `${fmt(dotOn)} → ${fmt(dotOut)}`
  );
  // A bar that grows from its middle, put into a turned, scaled plate inside a turned group, with the playhead at its end.
  const barAt = async () => {
    const out = [];
    for (const t of [250, 500, 1000]) {
      await scrubTo(page, t, 2000);
      out.push(await rectOf("bar"));
    }
    return out;
  };
  const barBefore = await barAt();
  await row("bar").locator(".mg-tl-el").first().click();
  await select.selectOption("plate");
  await saved();
  const barAfter = await barAt();
  await shot(page, "100a-parent-harder");
  check(
    "21",
    "a box that grows, put into a turned, scaled object inside a turned group: where it was at every instant, not only at the playhead",
    elOf(await specOf(ph), "bar").parent === "plate" && barAfter.every((r, i) => near(r, barBefore[i])),
    `at 0.25 / 0.5 / 1 s: ${barBefore.map(fmt).join(" | ")} → ${barAfter.map(fmt).join(" | ")}`
  );

  /* ---------- the assistant ---------- */
  const had = new Set((await page.evaluate(() => window.cascade.listMographs())).map((m) => m.id));
  await page.locator(".mg-new").click();
  await page.waitForFunction((n) => document.querySelectorAll(".mg-projects li").length === n, had.size + 1, { timeout: 10_000 });
  await sleep(1200);
  const did = (await page.evaluate(() => window.cascade.listMographs())).find((m) => !had.has(m.id)).id;
  const turnsBefore = parentTurns.length;
  await sendPrompt(page, "Make a short scene: a price tag that follows a moving van");
  for (let i = 0; i < 120 && !elOf(await specOf(did), "price"); i++) await sleep(250);
  await page.locator(".mg-composer .send").waitFor({ timeout: 60_000 });
  await sleep(800);
  const made = await specOf(did);
  const turns = parentTurns.slice(turnsBefore);
  const taught = turns.length > 0 && turns.every((t) => t.system.includes("- `parent` (an id of the same kind, 2D or 3D;"));
  const result = turns[1]?.turn.results[0] ?? "";
  await scrubTo(page, 0, 4000);
  const p0 = mid(await rectOf("price"));
  await scrubTo(page, 3200, 4000);
  const p1 = mid(await rectOf("price"));
  await shot(page, "100-parent-assistant");
  check(
    "21",
    "asked for a scene where a tag follows a moving van, the (stand-in) assistant, with the parent rule in its instructions, makes the tag the van's child; it is saved, passes the render check and rides along",
    made && elOf(made, "price").parent === "van" && taught && /Render check passed/.test(result) && dist(p0, p1) > 500,
    `parent ${made && elOf(made, "price").parent}; the rule in its instructions: ${taught}; ${result.split("\n")[0]}; the tag moved ${dist(p0, p1).toFixed(0)} px`
  );

  check("21", "no console, page or renderer error while parenting", problems.length === errorsBefore, problems.slice(errorsBefore).join("; "));
}

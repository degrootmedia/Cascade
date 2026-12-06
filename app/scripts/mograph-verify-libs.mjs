/**
 * Part of mograph-verify.mjs (run that): the animation libraries in the real
 * app. GSAP (letters, drawn lines, a path, a morph, a layout change), Lottie,
 * particle presets, three.js post-processing, draft and final quality, and
 * that the same instant is always the same picture. `h` holds that script's
 * page and helpers.
 *
 * The two "Metro" scenes are stand-ins written here: a 2D grunge title with a
 * map route, and a 3D rust tunnel with a bare bulb. They go through the
 * assistant with the stand-in model, so the tools, the render check, the
 * fix-pass loop and the export are the app's own.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";
import { holdStill } from "./mograph-verify-storyboard.mjs";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LETTERS = "METRO 2033";

/** The 2D scene. `fault` puts the caption half out of the frame, for the render check to find. */
export function metro2d({ durationMs = 10_000, fault = false } = {}) {
  return {
    version: 1,
    kind: "2d",
    approach: { id: "explainer", reason: "A title, a map route and atmosphere, told with text and shapes." },
    meta: { title: "Metro 2D", width: 1280, height: 720, fps: 30, durationMs, background: "#14110d" },
    elements: [
      { id: "wall", type: "shape", shape: "rect", props: { x: 0, y: 0, width: 1280, height: 720, fill: "#1c1812" } },
      { id: "title", type: "text", text: LETTERS, fontWeight: 800, align: "center", props: { x: 0, y: 90, width: 1280, fontSize: 120, letterSpacing: 8, color: "#d8c8a0" } },
      { id: "rule", type: "lottie", src: "lottie:underline", tint: "#c8502a", start: 1200, props: { x: 390, y: 235, width: 500 } },
      { id: "route", type: "shape", shape: "path", d: "M 0 0 C 180 -140 320 160 520 20 S 800 -120 960 40", props: { x: 160, y: 480, stroke: "#c8502a", strokeWidth: 6 } },
      { id: "train", type: "shape", shape: "rect", props: { x: 140, y: 468, width: 40, height: 24, radius: 6, fill: "#f2e6c4" } },
      { id: "spark", type: "lottie", src: "lottie:sparkle", tint: "#ffd27a", start: 3900, length: 1500, props: { x: 1050, y: 450, width: 140 } },
      { id: "caption", type: "text", text: "The last line still runs", props: { x: fault ? 1000 : 80, y: 640, fontSize: 30, color: "#b8ad9e" } },
      { id: "dust", type: "particles", preset: "dust", seed: 7 },
    ],
    tracks: [],
    gsap: {
      labels: { map: 1.6 },
      tweens: [
        { target: "title", split: "chars", from: { opacity: 0, y: 60, rotate: -12 }, duration: 0.6, ease: "back.out(1.7)", stagger: 0.07, position: 0.2 },
        { target: "route", from: { drawSVG: "0%" }, duration: 2.2, ease: "power2.inOut", position: "map" },
        { target: "train", from: { opacity: 0 }, duration: 0.3, position: "<" },
        { target: "train", to: { motionPath: { path: "route", autoRotate: true } }, duration: 2.2, ease: "power2.inOut", position: "map" },
        { target: "caption", from: { opacity: 0, y: 660 }, duration: 0.6, ease: "power2.out", position: 4.2 },
      ],
    },
  };
}

/** The 3D scene: a tunnel of rusted ribs, a bare bulb, a slow camera. `post` and `layers` (embers, a caption) can be left out. */
export function tunnel({ durationMs = 10_000, post = {}, layers = true, title = "Rust tunnel" } = {}) {
  const k = durationMs / 10_000;
  const mesh = (id, geometry, size, props) => ({ id, type: "mesh", geometry, size, props });
  return {
    version: 1,
    kind: "3d",
    approach: { id: "three", reason: "A tunnel with depth and a camera drifting through it." },
    meta: { title, width: 1280, height: 720, fps: 30, durationMs, background: "#070605" },
    elements: [
      { id: "cam", type: "camera", props: { x: 0, y: 0.1, z: 7.5, targetX: 0, targetY: 0.2, targetZ: -4, fov: 55 } },
      { id: "fill", type: "light", light: "ambient", props: { intensity: 0.1, color: "#8a6a50" } },
      { id: "lamp", type: "light", light: "point", props: { x: 0, y: 1.25, z: 0.5, intensity: 2.4, color: "#ffb060" } },
      mesh("floor", "plane", [6, 30], { y: -1.6, z: -6, rotX: -90, color: "#2a211a", roughness: 0.95 }),
      mesh("left", "box", [0.3, 5, 30], { x: -2.7, y: 0.4, z: -6, color: "#4a2a18", roughness: 0.9, metalness: 0.3 }),
      mesh("right", "box", [0.3, 5, 30], { x: 2.7, y: 0.4, z: -6, color: "#4a2a18", roughness: 0.9, metalness: 0.3 }),
      mesh("roof", "box", [6, 0.3, 30], { y: 2.6, z: -6, color: "#3a2416", roughness: 0.9 }),
      ...[2, -0.6, -3.2, -5.8, -8.4].map((z, i) => mesh(`rib${i}`, "torus", [2.6, 0.14], { y: -0.2, z, color: "#7a3b1c", roughness: 0.85, metalness: 0.5 })),
      mesh("cord", "cylinder", [0.02, 1.1], { y: 2, z: 0.5, color: "#1a1410" }),
      mesh("bulb", "sphere", [0.16], { y: 1.4, z: 0.5, color: "#ffd9a0", glow: 3 }),
      ...(layers
        ? [
            { id: "embers", type: "particles", preset: "embers", seed: 3 },
            { id: "caption", type: "text", text: "SECTOR 7", fontWeight: 700, align: "center", props: { x: 0, y: 620, width: 1280, fontSize: 40, letterSpacing: 10, color: "#d8c8a0", opacity: 0.85 } },
          ]
        : []),
    ],
    tracks: [
      { target: "cam", property: "z", keyframes: [{ t: 0, value: 7.5 }, { t: durationMs, value: 5.2, ease: "inOutSine" }] },
      { target: "lamp", property: "intensity", keyframes: [{ t: 0, value: 2.4 }, { t: 3000 * k, value: 1.6 }, { t: 3200 * k, value: 2.6 }, { t: durationMs, value: 2.4 }] },
    ],
    ...(post ? { post } : {}),
  };
}

/** Every kind of gsap tween the Metro scene does not use: lines behind a mask, a morph, a line inside markup, a layout change, several targets. */
const kinds = {
  version: 1,
  kind: "2d",
  approach: { id: "recreate-html", reason: "A board of parts, to show a layout change and the other tween kinds." },
  meta: { title: "Tween kinds", width: 1280, height: 720, fps: 30, durationMs: 6000, background: "#101418" },
  elements: [
    { id: "lines", type: "text", text: "First line of the text\nSecond line follows\nThird and last", fontWeight: 700, props: { x: 60, y: 40, fontSize: 44, color: "#ffffff" } },
    { id: "blob", type: "shape", shape: "path", d: "M 0 0 L 160 0 L 160 160 L 0 160 Z", props: { x: 700, y: 60, fill: "#2f81f7", stroke: "#ffffff", strokeWidth: 3 } },
    {
      id: "board",
      type: "html",
      html: '<div class="row"><div class="card" data-part="a">A</div><div class="card" data-part="b">B</div><div class="card" data-part="c">C</div></div><svg class="tick" viewBox="0 0 100 40"><path data-part="wave" d="M 5 20 Q 25 0 50 20 T 95 20" fill="none" stroke="#3fb950" stroke-width="4"/></svg>',
      css: ".row{display:flex;gap:16px;padding:16px}.card{width:120px;height:80px;border-radius:10px;background:#30363d;color:#fff;font-size:32px;display:flex;align-items:center;justify-content:center}.open .row{flex-direction:column}.open .card{width:260px}.tick{position:absolute;right:16px;top:16px;width:200px;height:80px}",
      props: { x: 60, y: 280, width: 700, height: 400 },
    },
    ...[900, 960, 1020].map((x, i) => ({ id: `d${i + 1}`, type: "shape", shape: "ellipse", props: { x, y: 400, width: 40, height: 40, fill: "#f85149" } })),
  ],
  tracks: [],
  gsap: {
    defaults: { duration: 0.6, ease: "power2.out" },
    // Eases of the spec's own: a curve that overshoots and settles, and a wiggle (5 swings in 0.8 s: 4.8 frames each at 30 fps).
    eases: { settle: { custom: "M0,0 C0.3,0 0.4,1.12 0.6,1.04 0.75,0.98 0.85,1 1,1" }, shake: { wiggle: { wiggles: 5, type: "easeOut" } } },
    tweens: [
      { target: "lines", split: "lines", mask: true, from: { y: 50, opacity: 0 }, stagger: 0.15, position: 0.2 },
      { target: "blob", to: { morphSVG: "M 80 0 C 140 0 160 60 160 80 C 160 140 100 160 80 160 C 20 160 0 100 0 80 C 0 20 60 0 80 0 Z" }, duration: 1.2, ease: "settle", position: 1 },
      { target: "board", part: "wave", from: { drawSVG: "0%" }, duration: 1, position: 1 },
      { target: "board", flip: { parts: ["a", "b", "c"], className: "open" }, duration: 1, ease: "power2.inOut", position: 3 },
      { target: ["d1", "d2", "d3"], to: { y: 520 }, duration: 0.4, ease: "sine.inOut", stagger: { each: 0.1, from: "center" }, repeat: 3, yoyo: true, position: 2 },
      // After everything else has stopped (4.4 s): the middle dot shakes and comes back to where it was.
      { target: "d2", to: { x: 990 }, duration: 0.8, ease: "shake", position: 4.6 },
    ],
  },
};

/** Everything that ships, side by side: the five starter animations, and each particle preset in its own quarter. */
const shelf = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Every built-in animation and particle preset, to see that each loads." },
  meta: { title: "Shelf", width: 1280, height: 720, fps: 30, durationMs: 3000, background: "#000000" },
  elements: [
    ...["dust", "embers", "snow", "ash"].map((preset, i) => ({ id: preset, type: "particles", preset, density: 2, seed: 11 + i, props: { x: (i % 2) * 640, y: Math.floor(i / 2) * 260 + 200, width: 640, height: 260 } })),
    ...["loader", "checkmark", "sparkle", "arrow", "underline"].map((name, i) => ({ id: name, type: "lottie", src: `lottie:${name}`, ...(name === "loader" ? { loop: true } : {}), props: { x: 40 + i * 250, y: 20, height: 160 } })),
  ],
  tracks: [],
};
const shelfBox = (id) => {
  const el = shelf.elements.find((e) => e.id === id);
  const p = el.props;
  return el.type === "particles" ? { x: p.x, y: p.y, w: p.width, h: p.height } : { x: p.x, y: p.y, w: id === "underline" ? 800 : 160, h: 160 };
};

/** A text whose box narrows while its lines come in one by one. */
const narrowing = {
  version: 1,
  kind: "explainer",
  approach: { id: "explainer", reason: "A paragraph revealed line by line while its box narrows." },
  meta: { title: "Narrowing", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#101014" },
  elements: [{ id: "words", type: "text", text: "one two three four five six seven eight nine ten", props: { x: 80, y: 100, width: 1100, fontSize: 56, color: "#ffffff" } }],
  tracks: [{ target: "words", property: "width", keyframes: [{ t: 0, value: 1100 }, { t: 2000, value: 260 }] }],
  gsap: { tweens: [{ target: "words", split: "lines", from: { opacity: 0, y: 30 }, duration: 0.4, stagger: 0.4, position: 0.2 }] },
};

/** A Lottie over a moving shape, three seconds long. */
const overlay = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "A check mark over a moving bar." },
  meta: { title: "Lottie overlay", width: 1280, height: 720, fps: 30, durationMs: 3000, background: "#0d1117" },
  elements: [
    { id: "bar", type: "shape", shape: "rect", props: { x: 0, y: 500, width: 200, height: 40, fill: "#30363d" } },
    { id: "tick", type: "lottie", src: "lottie:checkmark", tint: "#3fb950", start: 600, props: { x: 440, y: 120, width: 400 } },
  ],
  tracks: [{ target: "bar", property: "x", keyframes: [{ t: 0, value: 0 }, { t: 2400, value: 1080, ease: "inOutSine" }] }],
};

/** A paper-like texture as PNG bytes: soft blotches and a fine grain, the same on every run. */
function paperTexture(width = 640, height = 360) {
  let seed = 12345;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const cell = 16;
  const across = Math.ceil(width / cell) + 2;
  const grid = Array.from({ length: across * (Math.ceil(height / cell) + 2) }, rnd);
  const blotch = (x, y) => {
    const [gx, gy] = [Math.floor(x / cell), Math.floor(y / cell)];
    const [fx, fy] = [x / cell - gx, y / cell - gy];
    const at = (i, j) => grid[(gy + j) * across + gx + i];
    const top = at(0, 0) + (at(1, 0) - at(0, 0)) * fx;
    const bottom = at(0, 1) + (at(1, 1) - at(0, 1)) * fx;
    return top + (bottom - top) * fy;
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const byte = (v) => Math.max(0, Math.min(255, v));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = blotch(x, y) * 40 + (rnd() - 0.5) * 24;
      const o = y * (width * 3 + 1) + 1 + x * 3;
      [raw[o], raw[o + 1], raw[o + 2]] = [byte(190 + n), byte(160 + n * 0.9), byte(120 + n * 0.8)];
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 2; // RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * A title card over a paper texture that fills the frame, scaled up a little as a backdrop often is (`paper`: its asset
 * path; null leaves it out). The title, its rule and the subtitle arrive, then everything holds from 0.9 s.
 */
const paperCard = (paper) => ({
  version: 1,
  kind: "2d",
  approach: { id: "pictures", reason: "A title card over a paper texture." },
  meta: { title: "Paper title card", width: 1280, height: 720, fps: 30, durationMs: 3000, background: "#0e0b08" },
  elements: [
    ...(paper ? [{ id: "paper", type: "image", src: paper, props: { x: 0, y: 0, width: 1280, height: 720, scale: 1.08 } }] : []),
    { id: "title", type: "text", text: LETTERS, fontFamily: "Impact, 'Arial Black', sans-serif", fontWeight: 900, align: "center", props: { x: 0, y: 220, width: 1280, fontSize: 132, letterSpacing: 8, color: "#1c1712" } },
    { id: "rule", type: "shape", shape: "rect", props: { x: 430, y: 395, width: 420, height: 6, radius: 2, fill: "#8f1d14" } },
    { id: "subtitle", type: "text", text: "Twenty years below. One way out.", fontFamily: "'Courier New', monospace", fontWeight: 700, align: "center", props: { x: 0, y: 430, width: 1280, fontSize: 34, color: "#3a2a1a" } },
  ],
  tracks: [
    { target: "title", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 150, value: 1, ease: "outCubic" }] },
    { target: "title", property: "scale", keyframes: [{ t: 0, value: 1.3 }, { t: 350, value: 1, ease: "outBack" }] },
    { target: "rule", property: "scaleX", keyframes: [{ t: 400, value: 0 }, { t: 800, value: 1, ease: "outCubic" }] },
    { target: "subtitle", property: "opacity", keyframes: [{ t: 500, value: 0 }, { t: 900, value: 1, ease: "outCubic" }] },
    { target: "subtitle", property: "y", keyframes: [{ t: 500, value: 450 }, { t: 900, value: 430, ease: "outCubic" }] },
  ],
});

/**
 * The 2D scene as the stand-in assistant writes it: the faulty first spec, with the route dimming slowly from 5 s to
 * 9 s, so it moves until the storyboard's final hold (its last 1 s) instead of standing still from 5.4 s. metro2d's
 * own output is unchanged (the A1 checks and others use it as it is).
 */
function metro2dAsked() {
  const spec = metro2d({ fault: true });
  spec.gsap.tweens.push({ target: "route", to: { opacity: 0.8 }, duration: 4, ease: "sine.inOut", position: 5 });
  return spec;
}
const metroTurns = { "2d": [], "3d": [] };
/** The stand-in model's script for the two Metro requests: read the reference, write the spec, fix what the render check finds, report. */
export function answerMetro(turn, use, usage) {
  const reply = (approach, tools, shows) =>
    ({ blocks: [{ type: "text", text: `**Approach:** ${approach}\n**Tools:** ${tools}\n**What it shows:** ${shows}\n**Length:** 10 s, 1280 × 720, 30 fps.\n**Still wrong:** nothing.\nYou can drag keyframes, ask for changes, or export.` }], usage: usage(7000, 90) });
  if (/\b3D\b/.test(turn.text)) {
    metroTurns["3d"].push(turn);
    if (turn.results.length === 0) return { blocks: [use("read_skill", { name: "mograph", file: "references/spec-3d.md" })], usage: usage(5300, 40) };
    if (turn.results.length === 1) return { blocks: [use("read_skill", { name: "mograph", file: "references/animation-tools.md" })], usage: usage(7300, 40) };
    if (turn.results.length === 2) return { blocks: [use("mograph_set_spec", { spec: holdStill(tunnel({ title: "Metro 3D" }), 1000) })], usage: usage(9000, 1400) };
    return reply("three, because the tunnel needs depth and a camera move.", "three.js for the scene; post-processing (bloom on the bulb, grain, vignette) for the filmed look; an embers particle layer for atmosphere.", "a rusted tunnel, a bare bulb that glows, embers rising while the camera drifts in.");
  }
  metroTurns["2d"].push(turn);
  if (turn.results.length === 0) return { blocks: [use("read_skill", { name: "mograph", file: "references/animation-tools.md" })], usage: usage(5300, 40) };
  if (turn.results.length === 1) return { blocks: [use("mograph_set_spec", { spec: metro2dAsked() })], usage: usage(7600, 1200) };
  if (turn.results.length === 2) return { blocks: [use("mograph_patch_spec", { ops: [{ op: "replace", path: "/elements/6/props/x", value: 80 }] })], usage: usage(8200, 60) };
  return reply("explainer, because this is a title and a map with no real software.", "the gsap block for the letter-by-letter title, the route drawing on and the marker riding it (one sequence); Lottie for the underline and the sparkle; a dust particle layer for atmosphere.", "the title arrives letter by letter, an underline is drawn, the route draws across the map with a marker on it, a sparkle lands.");
}

export async function verifyLibs(h) {
  const { page, check, shot, sleep, project, stageFrame, sendPrompt, stillAt, dropFiles, scrubTo, outDir, scratch, ffmpegBin, userData, problems } = h;
  const titleIs = (title) => page.waitForFunction((t) => document.querySelector(".mg-head h2")?.textContent === t, title, { timeout: 15_000 });
  const openNew = async (spec) => {
    const had = new Set((await page.evaluate(() => window.cascade.listMographs())).map((m) => m.id));
    await page.locator(".mg-new").click();
    await page.waitForFunction((n) => document.querySelectorAll(".mg-projects li").length === n, had.size + 1, { timeout: 10_000 });
    await sleep(500);
    const id = (await page.evaluate(() => window.cascade.listMographs())).find((m) => !had.has(m.id)).id;
    const saved = await page.evaluate(
      async ({ id, spec }) => {
        const saved = await window.cascade.saveMographSpec(id, (await window.cascade.openMograph(id)).rev, spec);
        if (saved.ok) await window.cascade.renameMograph(id, spec.meta.title);
        return saved.ok ? null : saved.error;
      },
      { id, spec }
    );
    if (saved) throw new Error(`"${spec.meta.title}" was not accepted: ${saved}`);
    await titleIs(spec.meta.title);
    await sleep(900);
    return id;
  };
  const stage = () => stageFrame(page);
  const info = () => stage().evaluate(() => window.__mographStage.info());
  /** Go to an instant in the preview, and wait until it is drawn. */
  const show = async (ms, durationMs) => {
    await scrubTo(page, ms, durationMs);
    await stage().evaluate(() => window.__mographStage.settle?.());
    await sleep(200);
  };
  const exportOf = (id, quality) => page.evaluate(({ id, quality }) => window.cascade.exportMograph(id, quality), { id, quality });
  const fileOf = (id, file) => path.join(userData, "mographs", id, "out", file);
  /** One line per frame of a video: the fingerprint of its decoded picture. */
  const frameHashes = (file) => (spawnSync(ffmpegBin, ["-v", "error", "-i", file, "-f", "framemd5", "-"], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout ?? "").split("\n").filter((l) => /^\d/.test(l)).map((l) => l.split(",").pop().trim());
  /**
   * Where two exports of one video differ, for the report: which frames, and in the first of them how many
   * pixels and where. Both files are kept beside the screenshots so the difference can be looked at.
   */
  const whereDiffer = (name, fileA, fileB, hashesA, hashesB, width) => {
    const off = hashesA.map((h, i) => (h === hashesB[i] ? -1 : i)).filter((i) => i >= 0);
    if (!off.length) return "0 differ";
    fs.copyFileSync(fileA, path.join(outDir, `${name}-first.mp4`));
    fs.copyFileSync(fileB, path.join(outDir, `${name}-second.mp4`));
    const raw = (file) => spawnSync(ffmpegBin, ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${off[0]})`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 28 }).stdout ?? Buffer.alloc(0);
    const [a, b] = [raw(fileA), raw(fileB)];
    let count = 0;
    let most = 0;
    const box = { x0: Infinity, x1: -1, y0: Infinity, y1: -1 };
    for (let i = 0; i < Math.min(a.length, b.length); i += 3) {
      const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
      if (!d) continue;
      count++;
      most = Math.max(most, d);
      const x = (i / 3) % width;
      const y = Math.floor(i / 3 / width);
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y);
      box.y1 = Math.max(box.y1, y);
    }
    return `${off.length} differ (frames ${off[0]} to ${off[off.length - 1]}); in frame ${off[0]}, ${count} pixels differ by up to ${most} of 255, within x ${box.x0}-${box.x1}, y ${box.y0}-${box.y1}; both videos kept as ${name}-first.mp4 and ${name}-second.mp4`;
  };
  /**
   * How alike two exports of one video are: Infinity when every frame is the same picture, else the
   * signal-to-noise ratio (dB) of the least alike pair of frames. What the app draws is fixed by the
   * timeline's time, and the page's state at a frame is the same whatever was shown before; how the
   * browser draws the antialiased edge of a small turned shape is not always (about one export in
   * five at a display scale of 1.5, fewer at 1: the edge pixels of one shape in one to three frames,
   * a few percent off, which the video codec then carries to its next keyframe; switching GPU
   * rasterization off does not change it). So two exports must be the
   * same frame for frame, or as near as that: SAME_ENOUGH_DB is far beyond what an eye can tell
   * (a visibly different frame is under 40 dB), and the report says which of the two it was.
   * (Found 2026-12-06: that was Chromium redrawing only the changed part of a tile over what earlier
   * frames had left. The app turns it off, RECORDER_SWITCHES in src/main/mograph/stage-window.ts;
   * since then both exports are the same frame for frame at scales 1 and 1.5.)
   */
  const SAME_ENOUGH_DB = 60;
  const likeness = (fileA, fileB) => {
    const out = spawnSync(ffmpegBin, ["-v", "error", "-i", fileA, "-i", fileB, "-lavfi", "psnr=stats_file=-", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout ?? "";
    const each = [...out.matchAll(/psnr_avg:(\S+)/g)].map((m) => (m[1] === "inf" ? Infinity : Number(m[1])));
    return each.length ? Math.min(...each) : 0;
  };
  const frameFromVideo = (file, seconds) => spawnSync(ffmpegBin, ["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"], { maxBuffer: 1 << 26 }).stdout;
  /**
   * What is in parts of a picture. For each box: `ink`, how many pixels are not the background;
   * `light`, their mean brightness (0 to 255); `noise`, the mean difference between neighbors.
   */
  const look = (png, boxes, bg = [0, 0, 0]) =>
    page.evaluate(
      async ({ b64, boxes, bg }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return boxes.map(({ x, y, w, h }) => {
          const d = g.getImageData(x, y, w, h).data;
          let ink = 0;
          let light = 0;
          let noise = 0;
          let before = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2])) > 24) ink++;
            const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
            light += l;
            if ((i / 4) % w) noise += Math.abs(l - before);
            before = l;
          }
          return { ink, light: light / (w * h), noise: noise / (w * h) };
        });
      },
      { b64: png.toString("base64"), boxes, bg }
    );
  const stageLog = () => {
    try {
      return fs.readFileSync(path.join(userData, "main.log"), "utf8").split("\n").filter((l) => l.includes("[mograph-stage]"));
    } catch {
      return [];
    }
  };
  const same = (a, b) => Buffer.compare(a, b) === 0;
  const round = (n) => Math.round(n * 100) / 100;

  /* ---------- A7: nothing comes from the network ---------- */
  const logged = problems.length;
  const reached = await page.evaluate(() => fetch("https://example.com/", { mode: "no-cors" }).then(() => "reached", (e) => String(e)));
  await sleep(300);
  // The page logs the failed lookup this check asked for; that one line is expected.
  for (let i = problems.length - 1; i >= logged; i--) if (/ERR_NAME_NOT_RESOLVED/.test(problems[i])) problems.splice(i, 1);
  check("A7", "the app's pages are offline for this whole run (name lookups fail), so every library must come from the app itself", reached !== "reached", reached);

  /* ---------- A1: GSAP on the Metro 2D scene ---------- */
  const m2 = await openNew(metro2d());
  const D = 10_000;
  const inf = await info();
  check("A1", "a spec with a gsap block loads GSAP into the stage, as one paused timeline driven by the playhead", inf.gsap === true && inf.loaded === true, JSON.stringify(inf));
  const lettersAt = () =>
    stage().evaluate(() => {
      const title = document.querySelector('[data-el="title"]');
      // The innermost nodes that hold exactly one letter.
      const chars = [...title.querySelectorAll("div, span")].filter((n) => n.childElementCount === 0 && n.textContent.length === 1 && n.textContent.trim());
      return chars.map((n) => Math.round(Number(getComputedStyle(n).opacity) * 100) / 100);
    });
  await show(450, D);
  const early = await lettersAt();
  await show(1600, D);
  const late = await lettersAt();
  const wanted = LETTERS.replace(/\s/g, "").length;
  const partly = early.filter((o) => o > 0.99).length;
  check("A1", "SplitText: the title is split into its letters and they arrive one after another", early.length === wanted && early[0] > 0.3 && early[early.length - 1] === 0 && early.every((o, i) => i === 0 || o <= early[i - 1] + 0.001) && late.every((o) => o === 1), `${early.length} letters; at 0.45 s their opacity is ${early.join(" ")} (${partly} fully in); at 1.6 s all are 1`);
  const drawn = async (ms) => {
    await show(ms, D);
    return stage().evaluate(() => {
      const line = document.querySelector('[data-el="route"] path');
      const train = document.querySelector('[data-el="train"]').getBoundingClientRect();
      const total = line.getTotalLength();
      const style = getComputedStyle(line);
      const dash = style.strokeDasharray.split(/[ ,]+/).map(parseFloat);
      const m = line.getScreenCTM();
      const center = { x: train.x + train.width / 2, y: train.y + train.height / 2 };
      let nearest = Infinity;
      let along = 0;
      for (let i = 0; i <= 400; i++) {
        const p = line.getPointAtLength((total * i) / 400).matrixTransform(m);
        const dist = Math.hypot(p.x - center.x, p.y - center.y);
        if (dist < nearest) [nearest, along] = [dist, i / 400];
      }
      const zoom = parseFloat(document.documentElement.style.zoom) || 1;
      return { shown: dash.length >= 2 && Number.isFinite(dash[0]) ? dash[0] / total : style.strokeDasharray === "none" ? 1 : 0, offPath: nearest / zoom, along, transform: getComputedStyle(document.querySelector('[data-el="train"]')).transform };
    });
  };
  const [r0, r1, r2, r3] = [await drawn(1500), await drawn(2300), await drawn(2900), await drawn(4000)];
  check("A1", "DrawSVG: the map route draws on, from nothing to all of it", r0.shown < 0.02 && r1.shown > 0.05 && r1.shown < r2.shown && r2.shown < 0.99 && r3.shown > 0.99, `shown: ${[r0, r1, r2, r3].map((r) => `${Math.round(r.shown * 100)}%`).join(" → ")}`);
  const turned = (t) => {
    const m = /matrix\(([^)]+)\)/.exec(t);
    const [a, b] = m ? m[1].split(",").map(Number) : [1, 0];
    return Math.round((Math.atan2(b, a) * 180) / Math.PI);
  };
  check("A1", "MotionPath: the marker travels along that curve, on the line and turned to face along it", [r1, r2, r3].every((r) => r.offPath < 3) && r1.along > 0.02 && r1.along < r2.along && r2.along < 0.98 && r3.along > 0.98 && turned(r1.transform) !== turned(r2.transform), `distance from the line ${[r1, r2, r3].map((r) => `${round(r.offPath)} px`).join(", ")}; ${Math.round(r1.along * 100)}% → ${Math.round(r2.along * 100)}% → ${Math.round(r3.along * 100)}% along; turned ${turned(r1.transform)}° then ${turned(r2.transform)}°`);
  const bars = await page.locator('[data-testid="mograph-gsap-rows"] .mg-gsap-bar').count();
  check("A1", "the editor's timeline shows the sequence: one bar per tween, where it plays", bars === metro2d().gsap.tweens.length, `${bars} bars`);
  await show(2600, D);
  await shot(page, "50-metro-2d");

  /* ---------- A9 (2D): the same instant is the same picture ---------- */
  const times2 = [0, 700, 2600, 4400, 6000, 9990];
  const first2 = [];
  for (const t of times2) first2.push(await stillAt(m2, t));
  const again2 = new Map();
  for (const t of [4400, 0, 9990, 700, 6000, 2600]) again2.set(t, await stillAt(m2, t));
  const diff2 = times2.filter((t, i) => !same(first2[i], again2.get(t)));
  check("A9", "2D: six instants recorded twice, the second time in another order, are byte-for-byte the same pictures", diff2.length === 0 && new Set(first2.map((b) => b.toString("base64"))).size === times2.length, diff2.length ? `differ at ${diff2.join(", ")} ms` : `${times2.join(", ")} ms; ${first2.map((b) => b.length).join(", ")} bytes`);
  fs.writeFileSync(path.join(outDir, "metro-2d-2600ms.png"), first2[2]);
  const e2a = await exportOf(m2);
  const e2b = await exportOf(m2);
  const [h2a, h2b] = [frameHashes(fileOf(m2, e2a.file)), frameHashes(fileOf(m2, e2b.file))];
  const off2 = h2a.filter((x, i) => x !== h2b[i]).length;
  const alike2 = off2 === 0 ? Infinity : likeness(fileOf(m2, e2a.file), fileOf(m2, e2b.file));
  check("A9", `2D: the 10-second scene exported twice gives the same 300 frames, or frames at least ${SAME_ENOUGH_DB} dB alike where the browser shaded an edge pixel another way`, h2a.length === 300 && h2b.length === 300 && alike2 >= SAME_ENOUGH_DB, `${h2a.length} and ${h2b.length} frames, ${whereDiffer("twice-2d", fileOf(m2, e2a.file), fileOf(m2, e2b.file), h2a, h2b, 1280)}${off2 ? `; the least alike pair of frames: ${round(alike2)} dB` : ""}; rendered in ${round(e2a.renderMs / 1000)} s and ${round(e2b.renderMs / 1000)} s`);
  check("A1", "the Metro 2D scene exports, and the export reports its render time", e2a.renderMs > 0 && e2a.framesMs > 0 && e2a.framesMs <= e2a.renderMs && new Set(h2a).size > 100, `${round(e2a.framesMs / 1000)} s for the frames, ${round(e2a.renderMs / 1000)} s in all; ${new Set(h2a).size} different frames`);
  fs.copyFileSync(fileOf(m2, e2a.file), path.join(outDir, "metro-2d.mp4"));

  /* ---------- the other tween kinds, and a reload in between ---------- */
  const kid = await openNew(kinds);
  const board = (ms) =>
    show(ms, 6000).then(() =>
      stage().evaluate(() => {
        const zoom = parseFloat(document.documentElement.style.zoom) || 1;
        const root = document.querySelector('[data-el="board"]').shadowRoot;
        const box = (n) => {
          const r = n.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height].map((v) => Math.round(v / zoom));
        };
        const lines = document.querySelector('[data-el="lines"]');
        const tops = [...new Set([...lines.querySelectorAll("div")].filter((n) => n.childElementCount === 0 && n.textContent.trim()).map((n) => Math.round(n.getBoundingClientRect().top / zoom / 10)))];
        return { cards: ["a", "b", "c"].map((p) => box(root.querySelector(`[data-part="${p}"]`))), lineRows: tops.length, blob: document.querySelector('[data-el="blob"] path').getAttribute("d").length, dots: ["d1", "d2", "d3"].map((id) => box(document.querySelector(`[data-el="${id}"]`))[1]) };
      })
    );
  const [b0, bMid, b1] = [await board(2400), await board(3500), await board(4600)];
  const inRow = b0.cards[0][1] === b0.cards[1][1] && b0.cards[1][0] > b0.cards[0][0] && b0.cards[0][2] === 120;
  const inColumn = b1.cards[0][0] === b1.cards[1][0] && b1.cards[1][1] > b1.cards[0][1] && b1.cards[0][2] === 260;
  const between = bMid.cards[1][0] < b0.cards[1][0] && bMid.cards[1][0] > b1.cards[1][0] && bMid.cards[1][1] > b0.cards[1][1] && bMid.cards[1][1] < b1.cards[1][1];
  check("A1", "Flip: the cards go from a row to a column, and halfway they are in between", inRow && inColumn && between, `card B at ${b0.cards[1].slice(0, 2)} → ${bMid.cards[1].slice(0, 2)} → ${b1.cards[1].slice(0, 2)}; width ${b0.cards[0][2]} → ${bMid.cards[0][2]} → ${b1.cards[0][2]}`);
  check("A1", "SplitText by lines keeps the text's own line breaks; MorphSVG reshapes the path; several targets start from the middle one", b1.lineRows === 3 && b1.blob !== kinds.elements[1].d.length && bMid.blob > 0 && b0.dots[1] !== b0.dots[0] && b0.dots[0] === b0.dots[2], `${b1.lineRows} lines; dots at y ${b0.dots.join(", ")}`);
  // 1.6 s: the blob in its own "settle" curve; 4.9 s: the middle dot in its "shake" wiggle.
  const kTimes = [500, 1600, 3500, 4200, 4900];
  const kFirst = [];
  for (const t of kTimes) kFirst.push(await stillAt(kid, t));
  // Reaching back to before the layout change, after having been past it.
  const kBack = [];
  for (const t of kTimes) kBack.push(await stillAt(kid, t));
  check("A9", "going back to before a layout change gives the same picture as the first time (nothing is left over from later)", kTimes.every((_, i) => same(kFirst[i], kBack[i])), `${kTimes.join(", ")} ms: ${kFirst.map((b) => b.length).join(", ")} bytes both times`);
  // A wiggle comes back to where it started: before it (4.5 s) and after it (5.6 s) are the same picture.
  const [kBefore, kAfter, kShaking] = [await stillAt(kid, 4500), await stillAt(kid, 5600), kFirst[kTimes.indexOf(4900)]];
  check("A9", "a wiggle ease ends where it started: 4.5 s and 5.6 s are byte-for-byte the same picture, and 4.9 s, during the wiggle, is not", same(kBefore, kAfter) && !same(kBefore, kShaking), `${kBefore.length} and ${kAfter.length} bytes`);
  // A text whose box narrows over time, revealed line by line: where its lines break is measured when the
  // timeline is built. That must be at the video's first instant, not wherever the playhead was at that moment.
  const nid = await openNew(narrowing);
  const nFirst = await stillAt(nid, 900);
  await stillAt(nid, 2500);
  const nAgain = await stillAt(nid, 900);
  fs.writeFileSync(path.join(outDir, "narrowing-900ms.png"), nFirst);
  check("A9", "a frame does not depend on where the playhead was before: 0.9 s is the same picture first and after a visit to 2.5 s, where the text wraps into more lines", same(nFirst, nAgain), `${nFirst.length} and ${nAgain.length} bytes`);
  await page.locator(".mg-project", { hasText: "Tween kinds" }).first().click();
  await titleIs("Tween kinds");
  await show(3500, 6000);
  await shot(page, "51-tween-kinds");

  // Over a still picture only small boxes change from one instant to the next. Chromium used to redraw just those boxes
  // over what earlier frames had left, and the paper along their edges came out one level off: the held frame had a
  // version for every way of reaching it, by the reload each still starts with as much as by the instant before it
  // (the Metro 2033 live check, 2026-12-06; RECORDER_SWITCHES in src/main/mograph/stage-window.ts). The paper is added
  // before the spec names it, so the stage never tries to load a file that is not there.
  const cardId = await openNew(paperCard(null));
  const paperData = `data:image/png;base64,${paperTexture().toString("base64")}`;
  const paperRel = (await page.evaluate(({ id, d }) => window.cascade.addMographAssetData(id, "paper.png", d), { id: cardId, d: paperData })).find((a) => /paper/.test(a.rel))?.rel;
  const cardRefused = await page.evaluate(
    async ({ id, spec }) => {
      const saved = await window.cascade.saveMographSpec(id, (await window.cascade.openMograph(id)).rev, spec);
      return saved.ok ? null : saved.error;
    },
    { id: cardId, spec: paperCard(paperRel ?? "assets/paper.png") }
  );
  const ways = [0, 300, 450, 700, 850, 1500, 0, 700];
  const held = [];
  const firstOf = new Map();
  const notAgain = [];
  for (const t of ways) {
    const before = await stillAt(cardId, t);
    if (!firstOf.has(t)) firstOf.set(t, before);
    else if (!same(firstOf.get(t), before)) notAgain.push(t);
    held.push(await stillAt(cardId, 2000));
  }
  fs.writeFileSync(path.join(outDir, "paper-card-2000ms.png"), held[0]);
  const versions = new Set(held.map((b) => b.toString("base64"))).size;
  check("A9", "over a still picture with small parts moving, the held frame (2 s) is byte-for-byte the same picture whatever still was taken before it (0, 0.3, 0.45, 0.7, 0.85, 1.5 s, then 0 and 0.7 s again), and those repeat too", !cardRefused && !!paperRel && versions === 1 && notAgain.length === 0, cardRefused ?? `${held.length} stills of 2 s: ${versions} different picture${versions === 1 ? "" : "s"}${notAgain.length ? `; taken again, ${notAgain.join(" and ")} ms differ` : ""}; paper ${paperRel ?? "not added"}`);

  /* ---------- A8, A2, A3: everything that ships ---------- */
  const sid = await openNew(shelf);
  const names = { lottie: ["loader", "checkmark", "sparkle", "arrow", "underline"], particles: ["dust", "embers", "snow", "ash"] };
  const all = [...names.lottie, ...names.particles];
  const boxes = all.map(shelfBox);
  const at = async (ms) => look(await stillAt(sid, ms), boxes);
  const [s1, s2] = [await at(750), await at(1750)];
  const stillMid = await stillAt(sid, 750);
  fs.writeFileSync(path.join(outDir, "shelf-750ms.png"), stillMid);
  const li = (name) => all.indexOf(name);
  const missing = names.lottie.filter((n) => s1[li(n)].ink < 150);
  check("A8", "each of the five starter animations loads and draws", missing.length === 0, names.lottie.map((n) => `${n} ${s1[li(n)].ink} px`).join(", "));
  const quiet = names.particles.filter((n) => s1[li(n)].ink < 40 || s2[li(n)].ink < 40);
  check("A8", "each of the four particle presets loads and draws", quiet.length === 0, names.particles.map((n) => `${n} ${s1[li(n)].ink} px`).join(", "));
  const parts = async (ms) => look(await stillAt(sid, ms), boxes.slice(names.lottie.length));
  // Moving: the picture of each quarter changes from one second to the next.
  const pA = await stillAt(sid, 1000);
  const pB = await stillAt(sid, 2000);
  /** In each box, how many pixels of two pictures differ by more than `over` (the sum over red, green and blue). */
  const pixelsChanged = (a, b, boxes, over) => page.evaluate(
    async ({ a, b, boxes, over }) => {
      const load = async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return g;
      };
      const [A, B] = [await load(a), await load(b)];
      return boxes.map(({ x, y, w, h }) => {
        const [da, db] = [A.getImageData(x, y, w, h).data, B.getImageData(x, y, w, h).data];
        let n = 0;
        for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > over) n++;
        return n;
      });
    },
    { a: a.toString("base64"), b: b.toString("base64"), boxes, over }
  );
  const particleBoxes = boxes.slice(names.lottie.length);
  const moved = await pixelsChanged(pA, pB, particleBoxes, 30);
  void parts;
  check("A3", "every preset is visible and moving: its picture changes between 1 s and 2 s", moved.every((n) => n > 40), names.particles.map((n, i) => `${n} ${moved[i]} px changed`).join(", "));
  const seekBack = await stillAt(sid, 1000);
  // Pixel for pixel, in the four particle layers. (The whole picture is compared as bytes in the A9 checks; this one is about the particles.
  // The row of animations above them is drawn by the browser's shape rasterizer, which has once given a few edge pixels of one star another shade.)
  const backDiff = await pixelsChanged(pA, seekBack, particleBoxes, 0);
  const elsewhere = same(pA, seekBack) ? 0 : (await pixelsChanged(pA, seekBack, [{ x: 0, y: 0, w: 1280, h: 720 }], 0))[0] - backDiff.reduce((a, n) => a + n, 0);
  check("A3", "particles are seeded and stepped by the video's time: 1 s again, after 2 s, is the same picture of every layer", backDiff.every((n) => n === 0), `${names.particles.map((n, i) => `${n} ${backDiff[i]} px differ`).join(", ")}; outside the particle layers ${elsewhere} px differ`);
  const eS = await exportOf(sid);
  const hS = frameHashes(fileOf(sid, eS.file));
  check("A3", "the 3-second clip with all four presets exports in reasonable time", hS.length === 90 && eS.renderMs < 90_000, `${hS.length} frames in ${round(eS.renderMs / 1000)} s (${Math.round(eS.framesMs / 90)} ms a frame)`);
  await show(1500, 3000);
  await shot(page, "52-shelf");

  // A Lottie at the middle of its run: the circle is drawn, the check is on its way.
  const oid = await openNew(overlay);
  // The check mark's own square, less the strip the moving bar passes through.
  const tickBox = [{ x: 440, y: 120, w: 400, h: 370 }];
  const bgO = [13, 17, 23];
  const ink = async (ms) => (await look(await stillAt(oid, ms), tickBox, bgO))[0].ink;
  const [iBefore, iStart, iMid, iEnd, iHeld] = [await ink(300), await ink(640), await ink(600 + 750), await ink(600 + 1480), await ink(2900)];
  check("A2", "a Lottie animation goes to the frame its moment asks for: nothing before its start, partly drawn in the middle, complete at the end, and it holds its last frame", iBefore === 0 && iStart < iMid && iMid < iEnd && iMid > 500 && Math.abs(iHeld - iEnd) < iEnd * 0.05, `ink: ${iBefore} before, ${iStart} at the start, ${iMid} in the middle, ${iEnd} at the end, ${iHeld} held`);
  fs.writeFileSync(path.join(outDir, "lottie-middle.png"), await stillAt(oid, 600 + 750));
  const eO = await exportOf(oid);
  const hO = frameHashes(fileOf(oid, eO.file));
  const fromVideo = frameFromVideo(fileOf(oid, eO.file), 1.35);
  const inVideo = fromVideo?.length ? (await look(fromVideo, tickBox, bgO))[0].ink : 0;
  check("A2", "a 3-second clip with a Lottie overlay exports, and the animation is in the video at its middle pose", hO.length === 90 && Math.abs(inVideo - iMid) < iMid * 0.15, `${hO.length} frames; ${inVideo} px of the check mark in the video frame at 1.35 s, ${iMid} in the still`);

  /* ---------- a Lottie file of the user's ---------- */
  const mine = path.join(scratch, "My arrow.json");
  fs.copyFileSync(path.join(appDir, "src/shared/mograph/library/lottie/arrow.json"), mine);
  const notOne = path.join(scratch, "settings.json");
  fs.writeFileSync(notOne, JSON.stringify({ theme: "dark" }));
  await page.locator(".mg-side-tab", { hasText: "Assets" }).click();
  // The page was reloaded since the main script made its file input.
  await page.evaluate(() => document.getElementById("verify-file") || document.body.insertAdjacentHTML("beforeend", '<input type="file" id="verify-file" multiple style="position:fixed;opacity:0">'));
  await dropFiles(mine);
  await page.getByRole("button", { name: "Add to video" }).waitFor({ timeout: 30_000 });
  const asset = (await project(page, oid)).assets.find((a) => a.kind === "lottie");
  const thumb = await page.locator(".mg-asset img").first().evaluate((img) => img.decode().then(() => img.naturalWidth, () => 0));
  check("A2", "a Lottie file (JSON) dropped on the Assets tab is listed as an animation, with a picture of it", asset?.rel === "assets/My arrow.lottie.json" && asset.width === 200 && asset.durationMs > 1000 && thumb > 0, asset ? `${asset.rel}, ${asset.width}x${asset.height}, ${asset.durationMs} ms, picture ${thumb} px wide` : "not listed");
  await dropFiles(notOne);
  await page.locator(".mg-assets .mg-error").waitFor({ timeout: 15_000 });
  const refusal = await page.locator(".mg-assets .mg-error").innerText();
  check("A2", "a JSON file that is not an animation is refused in plain words, and nothing is added", /not a Lottie animation/.test(refusal) && (await project(page, oid)).assets.length === 1, refusal);
  // The app writes every refusal to its log; this one was asked for.
  h.expectedLog.push(/'mograph:addAssetFiles': Error: .*This is not a Lottie animation/);
  await page.getByRole("button", { name: "Add to video" }).click();
  await sleep(900);
  const added = (await project(page, oid)).spec.elements.find((e) => e.src === "assets/My arrow.lottie.json");
  const inspector = await page.locator('[data-testid="mograph-lottie"]').isVisible();
  check("A2", "it goes into the video at the playhead as a lottie element, with its own inspector (speed, repeat, color)", added?.type === "lottie" && inspector, added ? JSON.stringify({ type: added.type, start: added.start, length: added.length }) : "not added");

  /* ---------- built-in effects from the Assets tab ---------- */
  await page.locator('[data-testid="mograph-builtin"] button', { hasText: "snow" }).click();
  await sleep(900);
  const snow = (await project(page, oid)).spec.elements.find((e) => e.type === "particles");
  await page.locator('[data-testid="mograph-particles-preset"]').selectOption("embers");
  await page.locator('[data-testid="mograph-particles-direction"]').selectOption("up-left");
  await sleep(1300);
  const changed = (await project(page, oid)).spec.elements.find((e) => e.type === "particles");
  const canvas = await stage().evaluate(() => document.querySelectorAll('[data-el] canvas').length);
  check("A3", "a particle preset is added from the Assets tab and set in its inspector, with no model call", snow?.preset === "snow" && changed?.preset === "embers" && changed.direction === "up-left" && canvas === 1, `${snow?.preset} → ${changed?.preset}, heading ${changed?.direction}; ${canvas} particle canvas on the stage`);
  await shot(page, "53-assets-built-in");
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- A4: post-processing on the tunnel ---------- */
  const plainId = await openNew(tunnel({ durationMs: 3000, post: null, layers: false, title: "Tunnel plain" }));
  const postInfoPlain = await info();
  const plain = await stillAt(plainId, 2000);
  const postId = await openNew(tunnel({ durationMs: 3000, layers: false, title: "Tunnel post" }));
  const postInfo = await info();
  const post = await stillAt(postId, 2000);
  fs.writeFileSync(path.join(outDir, "tunnel-plain.png"), plain);
  fs.writeFileSync(path.join(outDir, "tunnel-post.png"), post);
  check("A4", "without a post block nothing is added; with one the whole chain runs, the output pass last", postInfoPlain.post.length === 0 && postInfo.post.join(" → ") === "render → bloom → grain → vignette → output", `plain: [${postInfoPlain.post.join(", ")}]; post: ${postInfo.post.join(" → ")}`);
  // Where things are in this scene at 2 s: the bulb, the air around it, a corner, a flat piece of wall.
  const spots = [{ x: 560, y: 150, w: 160, h: 160 }, { x: 0, y: 0, w: 120, h: 90 }, { x: 1160, y: 630, w: 120, h: 90 }, { x: 60, y: 300, w: 120, h: 120 }, { x: 440, y: 200, w: 100, h: 100 }];
  const [lp, lq] = [await look(plain, spots), await look(post, spots)];
  check("A4", "bloom: the bare bulb glows into the air around it", lq[0].light > lp[0].light * 1.15, `brightness around the bulb ${round(lp[0].light)} → ${round(lq[0].light)}`);
  check("A4", "vignette: the corners are darker than without", lq[1].light < lp[1].light * 0.85 && lq[2].light < lp[2].light * 0.85, `top-left ${round(lp[1].light)} → ${round(lq[1].light)}, bottom-right ${round(lp[2].light)} → ${round(lq[2].light)}`);
  check("A4", "film grain is there, and it is not noisy", lq[3].noise > lp[3].noise + 0.5 && lq[3].noise < 9, `difference between neighboring pixels on a flat wall: ${round(lp[3].noise)} → ${round(lq[3].noise)} of 255`);
  const postAgain = await stillAt(postId, 2000);
  const postOther = await stillAt(postId, 1000);
  check("A9", "3D with post: the same instant is the same picture (the grain comes from the frame number, not from a clock), and another instant has other grain", same(post, postAgain) && !same(post, postOther), `${post.length} bytes both times`);
  await show(2000, 3000);
  await shot(page, "54-tunnel-post");

  /* ---------- draft and final ---------- */
  await page.locator('[data-testid="mograph-draft"]').check();
  await sleep(1500);
  const draftInfo = await info();
  check("A4", "Draft preview draws without bloom and keeps the rest", draftInfo.quality === "draft" && draftInfo.post.join(" → ") === "render → grain → vignette → output", `${draftInfo.quality}: ${draftInfo.post.join(" → ")}`);
  await shot(page, "55-tunnel-draft-preview");
  await page.locator('[data-testid="mograph-draft"]').uncheck();
  await sleep(1200);
  const finalInfo = await info();
  await page.locator(".mg-side-tab", { hasText: "Export" }).click();
  await page.locator('[data-testid="mograph-export-quality"]').selectOption("draft");
  await page.locator('[data-testid="mograph-export"]').click();
  await page.waitForFunction(() => /draft/.test(document.querySelector('[data-testid="mograph-exports"]')?.textContent ?? ""), null, { timeout: 180_000 });
  const eDraft = (await project(page, postId)).exports.at(-1);
  const eFinal = await exportOf(postId, "final");
  const row = await page.locator('[data-testid="mograph-exports"] li').first().innerText();
  const [dFrame, fFrame] = [frameFromVideo(fileOf(postId, eDraft.file), 2), frameFromVideo(fileOf(postId, eFinal.file), 2)];
  const [ld, lf] = [(await look(dFrame, spots))[0].light, (await look(fFrame, spots))[0].light];
  check("A4", "a draft export has no bloom, a final export has the whole chain, and each reports its render time", finalInfo.quality === "final" && eDraft.quality === "draft" && eFinal.quality !== "draft" && eDraft.renderMs > 0 && eFinal.renderMs > 0 && lf > ld * 1.1 && /rendered in [\d.]+ s/.test(row), `draft ${round(eDraft.renderMs / 1000)} s, final ${round(eFinal.renderMs / 1000)} s for 90 frames; brightness around the bulb ${round(ld)} (draft) and ${round(lf)} (final); the list says "${row.replace(/\s+/g, " ").slice(0, 90)}"`);
  await shot(page, "56-export-draft-final");
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();

  /* ---------- A5: all four at once, and an old spec ---------- */
  const everything = tunnel({ durationMs: 4000, title: "All four" });
  everything.elements.push({ id: "tick", type: "lottie", src: "lottie:checkmark", start: 1500, props: { x: 1100, y: 40, width: 120 } });
  everything.gsap = { tweens: [{ target: "caption", split: "chars", from: { opacity: 0, y: 20 }, duration: 0.5, stagger: 0.05, position: 0.5 }, { target: "bulb", to: { glow: 5 }, duration: 0.4, ease: "sine.inOut", repeat: 3, yoyo: true, position: 1.5 }] };
  const allId = await openNew(everything);
  const allInfo = await info();
  // What this stage page fetched to draw all four (asked now: each project gets a fresh stage page).
  // The files the stage page pulled in: the page lists each library chunk it fetched in its head.
  // (A page opened from a file keeps no resource timings, so those cannot be asked.)
  const pulled = await stage().evaluate(() => [...document.querySelectorAll("link[href], script[src]")].map((n) => n.href || n.src));
  const loaded = pulled.map((u) => u.split("/").pop());
  const fromWeb = pulled.filter((u) => /^https?:/.test(u) && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(u));
  const eAll = await exportOf(allId);
  const allStill = await look(await stillAt(allId, 2600), [{ x: 1100, y: 40, w: 120, h: 120 }, { x: 0, y: 600, w: 1280, h: 80 }]);
  check("A5", "one spec with a gsap block, a Lottie, particles and post-processing renders and exports", allInfo.gsap && allInfo.post.includes("bloom") && frameHashes(fileOf(allId, eAll.file)).length === 120 && allStill[0].ink > 300 && allStill[1].ink > 2000, `gsap ${allInfo.gsap}, post ${allInfo.post.join(" → ")}; ${Math.round(eAll.renderMs / 100) / 10} s for 120 frames`);
  const starterId = await openNew({ version: 1, kind: "explainer", approach: { id: "explainer", reason: "A plain card with tracks only, as before the libraries." }, meta: { title: "Old card", width: 1280, height: 720, fps: 30, durationMs: 2000, background: "#0d1117" }, elements: [{ id: "word", type: "text", text: "Before", props: { x: 100, y: 300, fontSize: 96, opacity: 0 } }], tracks: [{ target: "word", property: "opacity", keyframes: [{ t: 0, value: 0 }, { t: 1000, value: 1 }] }] });
  const oldInfo = await info();
  const [o1, o2] = [await stillAt(starterId, 1500), await stillAt(starterId, 1500)];
  check("A5", "a spec with none of the new fields is drawn as before: no GSAP timeline, no post chain, the draft switch is not offered", oldInfo.gsap === false && oldInfo.post.length === 0 && (await page.locator('[data-testid="mograph-draft"]').count()) === 0 && same(o1, o2), `gsap ${oldInfo.gsap}, post [${oldInfo.post.join(", ")}]`);
  const libs = loaded.filter((n) => /MotionPath|MorphSVG|Flip|lottie|mograph-stage/.test(n));
  check("A7", "the stage page loaded its libraries from the app's own files, none from a web address", fromWeb.length === 0 && libs.some((n) => /MotionPath/.test(n)) && libs.some((n) => /lottie/.test(n)), `${loaded.length} files loaded by the stage page (${libs.join(", ")}); from the web: ${fromWeb.length}`);

  /* ---------- A9 (3D): the 10-second scene twice ---------- */
  const t3 = await openNew(tunnel({ title: "Tunnel 10 s" }));
  const times3 = [0, 2000, 5000, 9990];
  const first3 = [];
  for (const t of times3) first3.push(await stillAt(t3, t));
  const again3 = new Map();
  for (const t of [5000, 0, 9990, 2000]) again3.set(t, await stillAt(t3, t));
  const diff3 = times3.filter((t, i) => !same(first3[i], again3.get(t)));
  check("A9", "3D: four instants recorded twice, the second time in another order, are byte-for-byte the same pictures (scene, bloom, grain and embers)", diff3.length === 0, diff3.length ? `differ at ${diff3.join(", ")} ms` : `${times3.join(", ")} ms; ${first3.map((b) => b.length).join(", ")} bytes`);
  const e3a = await exportOf(t3);
  const e3b = await exportOf(t3);
  const [h3a, h3b] = [frameHashes(fileOf(t3, e3a.file)), frameHashes(fileOf(t3, e3b.file))];
  const off3 = h3a.filter((x, i) => x !== h3b[i]).length;
  check("A9", "3D: the 10-second scene exported twice gives the same 300 frames", h3a.length === 300 && h3b.length === 300 && off3 === 0, `${h3a.length} and ${h3b.length} frames, ${whereDiffer("twice-3d", fileOf(t3, e3a.file), fileOf(t3, e3b.file), h3a, h3b, 1280)}; rendered in ${round(e3a.renderMs / 1000)} s and ${round(e3b.renderMs / 1000)} s`);

  /* ---------- A10: both Metro scenes through the assistant ---------- */
  const idle = () => page.locator(".mg-composer .send").waitFor({ timeout: 120_000 });
  const ask = async (title, prompt) => {
    await page.evaluate((t) => window.cascade.createMograph(t), title);
    await page.reload();
    await page.locator('.view-tabs [role="tab"]', { hasText: "Mograph Assistant" }).click();
    await page.locator(".mg-project", { hasText: title }).click();
    await titleIs(title);
    const id = (await page.evaluate(() => window.cascade.listMographs())).find((p) => p.title === title).id;
    await sendPrompt(page, prompt);
    await page.locator(".mg-composer .stop").waitFor({ timeout: 10_000 });
    await idle();
    await sleep(600);
    return id;
  };
  const a2 = await ask("Metro two", "Metro 2033, the 2D script: a grunge title card. The title arrives letter by letter, a map route draws itself with a marker travelling along it, a small flourish, dust in the air.");
  const t2 = metroTurns["2d"];
  const p2 = await project(page, a2);
  check("A10", "2D through the assistant: it read the animation-tools reference before writing, and the reference is not carried in every request", /## 2\. The gsap block/.test(t2[1]?.results[0] ?? "") && t2.length === 4, `${t2.length} model calls; the reference came back as ${(t2[1]?.results[0] ?? "").length} characters`);
  check("A10", "the render check found the fault in its first spec, and one fix pass repaired it", /^Saved \(first version of this request\)/.test(t2[2]?.results[1] ?? "") && /Text "caption" is cut off/.test(t2[2]?.results[1] ?? "") && /^Saved \(fix pass 1 of 3\)/.test(t2[3]?.results[2] ?? "") && /Render check passed/.test(t2[3]?.results[2] ?? ""), (t2[3]?.results[2] ?? "").split("\n")[0]);
  const has2 = (type) => p2.spec.elements.filter((e) => e.type === type).length;
  check("A10", "what it saved is the 2D scene: a SplitText title, a DrawSVG route, a Lottie flourish, dust", p2.spec.gsap?.tweens.some((t) => t.split === "chars") && p2.spec.gsap.tweens.some((t) => t.from?.drawSVG) && has2("lottie") === 2 && p2.spec.elements.some((e) => e.preset === "dust"), `${p2.spec.gsap?.tweens.length} tweens, ${has2("lottie")} Lottie, ${has2("particles")} particle layer`);
  const eA2 = await exportOf(a2);
  check("A10", "and it exports", frameHashes(fileOf(a2, eA2.file)).length === 300, `300 frames in ${round(eA2.renderMs / 1000)} s`);
  const transcript2 = await page.locator(".mg-chat, .mg-side").first().innerText();
  check("A10", "its reply names the tools it picked, with reasons", /gsap block for the letter-by-letter title/.test(transcript2) && /dust particle layer for atmosphere/.test(transcript2));
  await shot(page, "57-metro-2d-assistant");

  const a3 = await ask("Metro three", "Metro 2033, the 3D script: a rusted tunnel with a bare bulb, the camera drifting in, embers in the air. Make it look filmed.");
  const t3d = metroTurns["3d"];
  const p3 = await project(page, a3);
  check("A10", "3D through the assistant: it read the 3D and the animation-tools references, and its spec passed the render check first time", /## Space/.test(t3d[1]?.results[0] ?? "") && /## 5\. Post-processing/.test(t3d[2]?.results[1] ?? "") && /^Saved \(first version of this request\)/.test(t3d[3]?.results[2] ?? "") && /Render check passed/.test(t3d[3]?.results[2] ?? ""), (t3d[3]?.results[2] ?? "").split("\n").slice(0, 2).join(" | ").slice(0, 200));
  check("A10", "what it saved is the 3D scene: a glowing bulb, post-processing, an ember layer", !!p3.spec.post && p3.spec.elements.some((e) => e.id === "bulb" && e.props.glow > 0) && p3.spec.elements.some((e) => e.preset === "embers"), `post ${JSON.stringify(p3.spec.post)}`);
  await show(2000, 10_000);
  const inf3 = await info();
  const eA3 = await exportOf(a3);
  const still3 = frameFromVideo(fileOf(a3, eA3.file), 2);
  fs.writeFileSync(path.join(outDir, "metro-3d-2s.png"), still3);
  fs.copyFileSync(fileOf(a3, eA3.file), path.join(outDir, "metro-3d.mp4"));
  const l3 = await look(still3, [spots[0], spots[1]]);
  check("A10", "and it exports with the whole chain: the bulb glows, the corners are dark", frameHashes(fileOf(a3, eA3.file)).length === 300 && inf3.post.join(" → ") === "render → bloom → grain → vignette → output" && l3[0].light > 90 && l3[0].light > l3[1].light * 2, `300 frames in ${round(eA3.renderMs / 1000)} s; brightness around the bulb ${round(l3[0].light)}, in the corner ${round(l3[1].light)}`);
  await shot(page, "58-metro-3d-assistant");

  const errors = stageLog();
  check("A10", "the recorder's stage page logged no warning or error through all of this", errors.length === 0, errors.length ? errors.slice(0, 4).join(" | ").slice(0, 400) : "nothing logged");
}

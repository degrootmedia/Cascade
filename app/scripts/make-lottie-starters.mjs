#!/usr/bin/env node
/**
 * Writes the starter Lottie animations the Mograph renderer ships with
 * (src/shared/mograph/library/lottie/*.json). They are drawn here, by this
 * script, so they carry no third-party licence: see library/manifest.json.
 *
 *   node scripts/make-lottie-starters.mjs
 *
 * Shape layers, strokes, fills and trim paths only: what the light Lottie
 * player (no expressions) draws. White, so an element's `tint` recolors them.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const out = resolve(dirname(fileURLToPath(import.meta.url)), "../src/shared/mograph/library/lottie");
const WHITE = [1, 1, 1, 1];
const FPS = 30;

const fixed = (k) => ({ a: 0, k });
const EASE_OUT = { i: { x: [0.2], y: [1] }, o: { x: [0.3], y: [0] } };
const EASE_IN_OUT = { i: { x: [0.3], y: [1] }, o: { x: [0.7], y: [0] } };
const LINEAR = { i: { x: [0.833], y: [0.833] }, o: { x: [0.167], y: [0.167] } };
/** Keyframes [[frame, value], ...]: every move between two of them uses `ease`. */
const keyed = (points, ease = EASE_OUT) => ({
  a: 1,
  k: points.map(([t, v], i) => ({ t, s: Array.isArray(v) ? v : [v], ...(i < points.length - 1 ? ease : {}) })),
});

const transform = (o = {}) => ({ ty: "tr", p: fixed(o.p ?? [0, 0]), a: fixed([0, 0]), s: fixed(o.s ?? [100, 100]), r: fixed(o.r ?? 0), o: fixed(o.o ?? 100), sk: fixed(0), sa: fixed(0) });
const stroke = (width, opacity = 100) => ({ ty: "st", nm: "stroke", c: fixed(WHITE), o: fixed(opacity), w: fixed(width), lc: 2, lj: 2, ml: 4 });
const fill = () => ({ ty: "fl", nm: "fill", c: fixed(WHITE), o: fixed(100), r: 1 });
const trim = (end, offset = fixed(0), start = fixed(0)) => ({ ty: "tm", nm: "trim", s: start, e: end, o: offset, m: 1 });
/** A path through `points` ([x, y] or [x, y, inX, inY, outX, outY]); straight unless tangents are given. */
const path = (points, closed = false) => ({
  ty: "sh",
  nm: "path",
  ks: fixed({ c: closed, v: points.map((p) => [p[0], p[1]]), i: points.map((p) => [p[2] ?? 0, p[3] ?? 0]), o: points.map((p) => [p[4] ?? 0, p[5] ?? 0]) }),
});
const ellipse = (size) => ({ ty: "el", nm: "ellipse", d: 1, p: fixed([0, 0]), s: fixed([size, size]) });
const group = (nm, items) => ({ ty: "gr", nm, it: [...items, transform()], np: items.length, cix: 2, bm: 0 });

let nextIndex = 1;
const layer = (nm, frames, shapes, ks = {}) => ({
  ddd: 0,
  ind: nextIndex++,
  ty: 4,
  nm,
  sr: 1,
  ks: { o: ks.o ?? fixed(100), r: ks.r ?? fixed(0), p: ks.p ?? fixed([0, 0, 0]), a: fixed([0, 0, 0]), s: ks.s ?? fixed([100, 100, 100]) },
  ao: 0,
  shapes,
  ip: 0,
  op: frames,
  st: 0,
  bm: 0,
});

function animation(nm, w, h, frames, layers) {
  nextIndex = 1;
  return { v: "5.7.4", fr: FPS, ip: 0, op: frames, w, h, nm, ddd: 0, assets: [], layers: layers() };
}

const center = fixed([100, 100, 0]);

const starters = {
  // A quarter of a ring that turns once: the offset runs a full circle, so a loop has no seam.
  loader: animation("loader", 200, 200, 60, () => [
    layer("arc", 60, [group("arc", [ellipse(130), trim(fixed(26), keyed([[0, 0], [60, 360]], LINEAR)), stroke(14)])], { p: center }),
    layer("ring", 60, [group("ring", [ellipse(130), stroke(14, 18)])], { p: center }),
  ]),
  checkmark: animation("checkmark", 200, 200, 45, () => [
    layer("check", 45, [group("check", [path([[-36, 2], [-12, 27], [38, -25]]), trim(keyed([[16, 0], [34, 100]])), stroke(14)])], { p: center }),
    layer("circle", 45, [group("circle", [ellipse(148), trim(keyed([[0, 0], [22, 100]], EASE_IN_OUT)), stroke(12)])], { p: center, r: fixed(-90) }),
  ]),
  sparkle: animation("sparkle", 200, 200, 45, () => {
    const star = (R) => {
      const r = R * 0.2;
      return path([[0, -R], [r, -r], [R, 0], [r, r], [0, R], [-r, r], [-R, 0], [-r, -r]], true);
    };
    const pop = (nm, x, y, R, from) =>
      layer(nm, 45, [group(nm, [star(R), fill()])], {
        p: fixed([x, y, 0]),
        s: keyed([[from, [0, 0, 100]], [from + 9, [100, 100, 100]], [from + 14, [100, 100, 100]], [from + 24, [0, 0, 100]]]),
        r: keyed([[from, -30], [from + 24, 40]], LINEAR),
      });
    return [pop("large", 96, 104, 62, 0), pop("small", 154, 52, 30, 8), pop("tiny", 48, 156, 22, 14)];
  }),
  arrow: animation("arrow", 200, 200, 40, () => [
    layer("head", 40, [group("head", [path([[22, -42], [66, 0], [22, 42]]), trim(keyed([[13, 0], [30, 100]])), stroke(14)])], { p: center }),
    layer("shaft", 40, [group("shaft", [path([[-70, 0], [62, 0]]), trim(keyed([[0, 0], [18, 100]], EASE_IN_OUT)), stroke(14)])], { p: center }),
  ]),
  // One stroke of a marker pen: out to the right, with a slight wave.
  underline: animation("underline", 400, 80, 36, () => [
    layer("stroke", 36, [group("stroke", [path([[18, 46, 0, 0, 44, -9], [150, 36, -44, -3, 44, 5], [286, 44, -44, 5, 32, -5], [382, 34, -30, 3, 0, 0]]), trim(keyed([[2, 0], [26, 100]], EASE_IN_OUT)), stroke(9)])]),
  ]),
};

mkdirSync(out, { recursive: true });
for (const [name, data] of Object.entries(starters)) {
  writeFileSync(resolve(out, `${name}.json`), `${JSON.stringify(data)}\n`);
  console.log(`${name}.json  ${data.w}x${data.h}  ${data.op} frames`);
}

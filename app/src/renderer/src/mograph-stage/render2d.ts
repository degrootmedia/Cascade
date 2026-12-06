/**
 * The 2D renderer: builds the DOM for a spec once, then `apply(state)` writes
 * the timeline's current values onto it. It never interpolates and never runs
 * anything from the spec: markup inside an `html` element is sanitized and
 * lives in a shadow root, so its CSS cannot reach the rest of the stage.
 *
 * The editor preview and the recorder both run exactly this code.
 */
import DOMPurify from "dompurify";
import { is3dElement, splitUnits, type MographElement, type MographSpec, type PropValue } from "../../../shared/mograph/spec.js";
import { partKey, unitKey, type TimelineState } from "../../../shared/mograph/timeline.js";
import { iconSvg } from "../../../shared/mograph/icons.js";
import { particleOptions, particleRegion, type ParticleRegion } from "../../../shared/mograph/particles.js";
import type { RenderQuality } from "../../../shared/mograph/post.js";
import { createClipPlayer, type ClipPlayer } from "./clip-player.js";
import type { GsapDom } from "./gsap-timeline.js";
import { createLottieLayer, lottieData, type LottieLayer } from "./lottie-layer.js";
import { createParticleLayer, particlePreset, type ParticleLayer } from "./particle-layer.js";

export interface Stage2d {
  root: HTMLElement;
  /** Element id -> its outer node. */
  nodes: Map<string, HTMLElement>;
  apply(state: TimelineState): void;
  /** Resolves when every image, video clip, Lottie animation and particle layer has loaded (or failed) and fonts are ready. */
  ready: Promise<string[]>;
  /** The nodes GSAP animates directly (the letters of a text, a line being drawn, the parts of an html element). */
  dom: GsapDom;
  /** Video clips run by themselves while the preview plays (see clip-player.ts). */
  setPlaying(on: boolean): void;
  /** Resolves when every video clip and particle layer shows the applied instant. */
  settle(): Promise<void>;
  /** New words for these texts. Each keeps its node (its place, its entry in `nodes`); only what is inside is made again. */
  retext(elements: MographElement[]): void;
  /** Hide one text while the editor types over it (null: show it again). */
  setEditing(id: string | null): void;
  /** How a text is drawn at the applied state, for a copy laid exactly over it; null if it is not a text. */
  textLook(id: string, state: TimelineState): TextLook | null;
  dispose(): void;
}

/** What a copy of a text needs to sit exactly on it: everything in the text's own space (its group's space is the stage's business). */
export interface TextLook {
  /** Its transform as the stage writes it, and the point it turns and scales about. */
  transform: string;
  origin: string;
  /** Its width; null: as wide as its longest line. */
  width: number | null;
  fontFamily: string;
  fontWeight: number;
  italic: boolean;
  align: "left" | "center" | "right";
  /** Times the font size. */
  lineHeight: number;
  fontSize: number;
  letterSpacing: number;
  color: string;
  split: "none" | "words" | "chars" | "lines";
}

export interface Stage2dOptions {
  /** Turns a project asset path ("assets/a.png") into a loadable URL. */
  assetUrl: (rel: string) => string;
  /** Drawn pixels per spec pixel: a particle layer is drawn that much finer, so a video recorded larger stays sharp. */
  pixels?: number;
  /** "draft" halves the particles (particles.ts). */
  quality?: RenderQuality;
}

/** What building an element needs besides the element. */
interface BuildContext extends Stage2dOptions {
  frame: { width: number; height: number };
  pending: Array<Promise<string | null>>;
  /** Set when the stage is thrown away: what finishes loading after that is thrown away too. */
  life: { gone: boolean };
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Any CSS color as 0..1 red, green and blue (the browser does the parsing). */
function rgbOf(doc: Document, color: string): { r: number; g: number; b: number } {
  const ctx = doc.createElement("canvas").getContext("2d");
  if (!ctx) return { r: 1, g: 1, b: 1 };
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return { r: r / 255, g: g / 255, b: b / 255 };
}

const DEFAULT_FONT = 'Inter, "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif';
const num = (v: PropValue | undefined, fallback = 0): number => (typeof v === "number" ? v : fallback);
const px = (v: number): string => `${Math.round(v * 1000) / 1000}px`;

const CURSORS: Record<string, string> = {
  arrow:
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M2 2 L2 22 L7.5 17 L11.2 25.5 L14.6 24 L10.9 15.6 L18.5 15.6 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>',
  pointer:
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M9 1.5 c1.4 0 2.4 1 2.4 2.4 V11 l7.6 1.4 c1.7 0.3 2.8 1.8 2.6 3.5 l-0.9 6.4 c-0.2 1.7 -1.7 3 -3.4 3 H11.5 c-1.2 0 -2.3 -0.6 -2.9 -1.6 L3.4 16 c-0.7 -1.1 -0.2 -2.5 1 -3 c0.9 -0.3 1.8 0 2.4 0.7 L6.6 14 V3.9 C6.6 2.5 7.6 1.5 9 1.5 Z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  dot: '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="-14 -14 28 28" style="margin:-14px 0 0 -14px"><circle r="9" fill="rgba(255,255,255,0.92)" stroke="#111" stroke-width="2"/></svg>',
};

function sanitizeMarkup(html: string, assetUrl: (rel: string) => string): string {
  const clean = DOMPurify.sanitize(html, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "link", "meta", "base", "form", "audio", "video"],
    ADD_ATTR: ["data-part"],
    ALLOW_DATA_ATTR: true,
  });
  // Project images inside the markup: rewrite assets/ paths to loadable URLs.
  return clean.replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])(assets\/[^"']+)\2/gi, (_m, pre: string, q: string, rel: string) => `${pre}${q}${assetUrl(rel)}${q}`);
}

interface Built {
  el: MographElement;
  node: HTMLElement;
  /** Where the visual of this element lives (same as node for most types). */
  inner?: HTMLElement | SVGElement;
  units?: HTMLElement[];
  hidden?: HTMLElement;
  parts?: Map<string, HTMLElement>;
  clip?: ClipPlayer;
  lottie?: LottieLayer;
  particles?: ParticleLayer;
  /** particles: the box the layer fills, and whether the element gave it one. */
  region?: ParticleRegion;
  sized?: boolean;
  /** A path that a gsap drawSVG tween draws: its dashes are GSAP's, not the `draw` property's. */
  drawn?: boolean;
  last: Record<string, string>;
}

/** Where the children of an element that is not a group are put: a node that takes only that element's transform. */
interface Holder {
  node: HTMLElement;
  of: Built;
  last: Record<string, string>;
}

function setStyle(b: { last: Record<string, string> }, key: string, target: { style: CSSStyleDeclaration }, prop: string, value: string): void {
  if (b.last[key] === value) return;
  b.last[key] = value;
  target.style.setProperty(prop, value);
}

function transformOf(bag: Record<string, PropValue>): string {
  const sx = num(bag.scale, 1) * num(bag.scaleX, 1);
  const sy = num(bag.scale, 1) * num(bag.scaleY, 1);
  return `translate(${px(num(bag.x))}, ${px(num(bag.y))}) rotate(${num(bag.rotate)}deg) scale(${sx}, ${sy})`;
}

/** What is inside a text node: its words, as units to animate or as the shown and the not-yet-typed part. Used by the build and by `retext`. */
function fillText(doc: Document, b: Built, el: MographElement): void {
  const { node } = b;
  const text = el.text ?? "";
  if (el.split && el.split !== "none") {
    b.units = [];
    const tokens = el.split === "words" ? text.split(/(\s+)/).filter((t) => t.length > 0) : splitUnits(text, el.split);
    for (const token of tokens) {
      if (el.split === "words" && /^\s+$/.test(token)) {
        node.appendChild(doc.createTextNode(token));
        continue;
      }
      const span = doc.createElement("span");
      span.className = "m-unit";
      // A line break is a letter of its own when split into chars: inline, so it does break the line (inside an
      // inline-block it would not). An empty line keeps its height, as it has without a split.
      const display = el.split === "lines" ? "block" : token === "\n" ? "inline" : "inline-block";
      span.style.cssText = `display:${display};white-space:pre;${el.split === "lines" && token === "" ? "min-height:1lh;" : ""}`;
      span.textContent = token;
      node.appendChild(span);
      b.units.push(span);
    }
  } else {
    const shown = doc.createElement("span");
    const hidden = doc.createElement("span");
    hidden.style.visibility = "hidden";
    shown.textContent = text;
    node.append(shown, hidden);
    b.inner = shown;
    b.hidden = hidden;
  }
}

function buildElement(doc: Document, el: MographElement, opts: BuildContext): Built {
  const { pending } = opts;
  const node = doc.createElement("div");
  node.dataset.el = el.id;
  node.className = `m-el m-${el.type}`;
  node.style.cssText = "position:absolute;left:0;top:0;box-sizing:border-box;";
  node.style.transformOrigin = el.origin ?? (el.type === "cursor" || (el.type === "shape" && el.shape === "path") ? "top left" : "center");
  const built: Built = { el, node, last: {} };
  switch (el.type) {
    case "text": {
      node.style.fontFamily = el.fontFamily ?? DEFAULT_FONT;
      node.style.fontWeight = String(el.fontWeight ?? 400);
      if (el.italic) node.style.fontStyle = "italic";
      node.style.textAlign = el.align ?? "left";
      node.style.lineHeight = String(el.lineHeight ?? 1.2);
      node.style.whiteSpace = "pre-wrap";
      // A plain text with a width keeps inside it: a word longer than the width breaks rather than sticking out.
      // (A split text wraps between its units, as it always has: its units are boxes of their own.)
      if (!el.split || el.split === "none") node.style.overflowWrap = "break-word";
      fillText(doc, built, el);
      break;
    }
    case "shape": {
      if (el.shape === "path") {
        const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("width", "1");
        svg.setAttribute("height", "1");
        svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;";
        const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", el.d ?? "");
        path.setAttribute("pathLength", "1");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        svg.appendChild(path);
        node.appendChild(svg);
        built.inner = path;
      }
      break;
    }
    case "image": {
      const img = doc.createElement("img");
      img.draggable = false;
      img.style.cssText = "display:block;max-width:none;";
      const src = el.src ?? "";
      pending.push(
        new Promise((resolve) => {
          img.onload = () => resolve(null);
          img.onerror = () => resolve(`Image "${el.id}" could not load ${src.startsWith("data:") ? "its inline data" : src}.`);
        })
      );
      img.src = src.startsWith("data:") ? src : opts.assetUrl(src);
      node.appendChild(img);
      built.inner = img;
      break;
    }
    case "video": {
      const src = el.src ?? "";
      const clip = createClipPlayer(doc, opts.assetUrl(src), `Video "${el.id}" could not load ${src}.`);
      clip.node.style.cssText = "display:block;max-width:none;";
      pending.push(clip.ready);
      node.appendChild(clip.node);
      built.inner = clip.node;
      built.clip = clip;
      break;
    }
    case "lottie": {
      const holder = doc.createElement("div");
      holder.style.cssText = "width:100%;height:100%;";
      node.appendChild(holder);
      built.inner = holder;
      const src = el.src ?? "";
      pending.push(
        lottieData(src, opts.assetUrl)
          .then((data) => createLottieLayer(holder, data, el.tint ? rgbOf(doc, el.tint) : undefined))
          .then((layer) => {
            if (opts.life.gone) layer.dispose();
            else built.lottie = layer;
            return null;
          })
          .catch((e: unknown) => `Lottie animation "${el.id}" could not load ${src}: ${why(e)}`)
      );
      break;
    }
    case "particles": {
      // A layer of atmosphere: it never takes a click, and nothing of it shows outside its box.
      node.style.pointerEvents = "none";
      node.style.overflow = "hidden";
      node.style.transformOrigin = "top left";
      const values = el.props ?? {};
      const region = particleRegion(opts.frame, values);
      built.region = region;
      built.sized = Number(values.width) > 0 && Number(values.height) > 0;
      node.style.width = px(region.width);
      node.style.height = px(region.height);
      // Drawn `pixels` times finer and shown that much smaller: one canvas pixel per pixel of the recording.
      const pixels = opts.pixels ?? 1;
      const holder = doc.createElement("div");
      holder.style.cssText = `position:absolute;left:0;top:0;width:${px(region.width * pixels)};height:${px(region.height * pixels)};transform-origin:0 0;transform:scale(${1 / pixels});`;
      node.appendChild(holder);
      built.inner = holder;
      pending.push(
        particlePreset(el.preset ?? "")
          .then((preset) => createParticleLayer(holder, particleOptions(preset, el, region, pixels, opts.quality ?? "final"), el.seed ?? 1))
          .then((layer) => {
            if (opts.life.gone) layer.dispose();
            else built.particles = layer;
            return null;
          })
          .catch((e: unknown) => `Particle layer "${el.id}" could not start: ${why(e)}`)
      );
      break;
    }
    case "html": {
      node.style.overflow = "hidden";
      const shadow = node.attachShadow({ mode: "open" });
      const style = doc.createElement("style");
      style.textContent = `:host{all:initial}.m-html-root{width:100%;height:100%;box-sizing:border-box;font-family:${DEFAULT_FONT};color:#111;overflow:hidden;position:relative}.m-html-root *{box-sizing:border-box}\n${el.css ?? ""}`;
      const rootDiv = doc.createElement("div");
      rootDiv.className = "m-html-root";
      rootDiv.innerHTML = sanitizeMarkup(el.html ?? "", opts.assetUrl);
      shadow.append(style, rootDiv);
      built.parts = new Map();
      for (const part of Array.from(rootDiv.querySelectorAll<HTMLElement>("[data-part]"))) built.parts.set(part.dataset.part ?? "", part);
      for (const img of Array.from(rootDiv.querySelectorAll("img"))) {
        pending.push(
          new Promise((resolve) => {
            if (img.complete) return resolve(null);
            img.onload = () => resolve(null);
            img.onerror = () => resolve(`An image inside "${el.id}" could not load.`);
          })
        );
      }
      break;
    }
    case "group":
      if (el.clip) node.style.overflow = "hidden";
      break;
    case "cursor": {
      node.style.pointerEvents = "none";
      const ring = doc.createElement("div");
      ring.dataset.nobox = ""; // decoration: not part of the cursor's measured box
      ring.style.cssText = "position:absolute;left:-22px;top:-22px;width:44px;height:44px;border-radius:50%;border:3px solid rgba(255,255,255,0.9);box-shadow:0 0 0 1.5px rgba(0,0,0,0.45);opacity:0;";
      const art = doc.createElement("div");
      art.style.cssText = "position:absolute;left:0;top:0;transform-origin:top left;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.35));";
      art.innerHTML = CURSORS[el.style ?? "arrow"];
      node.append(ring, art);
      built.inner = art;
      built.hidden = ring;
      break;
    }
    case "highlight":
      node.style.pointerEvents = "none";
      break;
    case "icon": {
      node.innerHTML = iconSvg(el.icon ?? "");
      const svg = node.querySelector("svg");
      if (svg) built.inner = svg as SVGElement;
      break;
    }
    default:
      break;
  }
  return built;
}

/** Outside its time an element is see-through, with everything inside it. It keeps its place: motion can be measured from it. */
const opacityOf = (bag: Record<string, PropValue>): number => (bag.shown === 0 ? 0 : num(bag.opacity, 1));

function applyElement(b: Built, bag: Record<string, PropValue>, state: TimelineState): void {
  const { el, node } = b;
  if (el.type === "particles") {
    // Never `display: none`: the layer's canvas takes its size from its box, also while the layer is turned off.
    setStyle(b, "off", node, "visibility", bag.off ? "hidden" : "inherit");
    setStyle(b, "transform", node, "transform", b.sized ? `translate(${px(num(bag.x))}, ${px(num(bag.y))})` : "none");
    setStyle(b, "opacity", node, "opacity", String(opacityOf(bag)));
    if (!bag.off && bag.shown !== 0) b.particles?.seek(num(bag.time));
    return;
  }
  setStyle(b, "off", node, "display", bag.off ? "none" : "block");
  setStyle(b, "transform", node, "transform", transformOf(bag));
  setStyle(b, "opacity", node, "opacity", String(opacityOf(bag)));
  if ("blur" in bag) setStyle(b, "filter", node, "filter", num(bag.blur) > 0 ? `blur(${px(num(bag.blur))})` : "none");
  const w = num(bag.width);
  const h = num(bag.height);
  switch (el.type) {
    case "text": {
      setStyle(b, "width", node, "width", w > 0 ? px(w) : "max-content");
      setStyle(b, "fontSize", node, "font-size", px(num(bag.fontSize, 48)));
      setStyle(b, "letterSpacing", node, "letter-spacing", px(num(bag.letterSpacing)));
      setStyle(b, "color", node, "color", String(bag.color));
      if (b.inner && b.hidden) {
        const text = el.text ?? "";
        const n = num(bag.chars, -1);
        const cut = n < 0 ? text.length : Math.max(0, Math.min(text.length, Math.round(n)));
        if (b.last.chars !== String(cut)) {
          b.last.chars = String(cut);
          b.inner.textContent = text.slice(0, cut);
          b.hidden.textContent = text.slice(cut);
        }
      }
      b.units?.forEach((span, i) => {
        const u = state[unitKey(el.id, i)];
        if (!u) return;
        const s = num(u.scale, 1);
        setStyle(b, `u${i}t`, span, "transform", `translate(${px(num(u.x))}, ${px(num(u.y))}) rotate(${num(u.rotate)}deg) scale(${s})`);
        if ("opacity" in u) setStyle(b, `u${i}o`, span, "opacity", String(num(u.opacity, 1)));
        if ("blur" in u) setStyle(b, `u${i}f`, span, "filter", num(u.blur) > 0 ? `blur(${px(num(u.blur))})` : "none");
        if ("color" in u) setStyle(b, `u${i}c`, span, "color", String(u.color));
      });
      break;
    }
    case "shape": {
      if (el.shape === "path" && b.inner) {
        const path = b.inner as SVGElement;
        const attrs: Record<string, string> = {
          fill: String(bag.fill),
          stroke: String(bag.stroke),
          "stroke-width": String(num(bag.strokeWidth)),
          ...(b.drawn ? {} : { "stroke-dasharray": "1", "stroke-dashoffset": String(1 - Math.max(0, Math.min(1, num(bag.draw, 1)))) }),
        };
        for (const [k, v] of Object.entries(attrs)) {
          if (b.last[k] === v) continue;
          b.last[k] = v;
          path.setAttribute(k, v);
        }
        break;
      }
      setStyle(b, "width", node, "width", px(w));
      setStyle(b, "height", node, "height", px(h));
      setStyle(b, "background", node, "background-color", String(bag.fill));
      setStyle(b, "border", node, "border", num(bag.strokeWidth) > 0 ? `${px(num(bag.strokeWidth))} solid ${String(bag.stroke)}` : "none");
      setStyle(b, "radius", node, "border-radius", el.shape === "ellipse" ? "50%" : px(num(bag.radius)));
      break;
    }
    case "image":
    case "video": {
      const img = b.inner as HTMLElement;
      setStyle(b, "width", img, "width", w > 0 ? px(w) : "auto");
      setStyle(b, "height", img, "height", h > 0 ? px(h) : "auto");
      setStyle(b, "radius", img, "border-radius", px(num(bag.radius)));
      if (b.clip) {
        const shown = num(bag.shown) > 0 && !bag.off;
        setStyle(b, "shown", node, "visibility", shown ? "inherit" : "hidden");
        b.clip.show({ shown, timeMs: num(bag.time), speed: num(bag.speed, 1), volume: num(bag.volume) });
      }
      break;
    }
    case "lottie": {
      // With one side given the other follows the animation's shape; with neither it has its own size.
      const info = b.lottie;
      const lw = w > 0 ? w : info ? (h > 0 ? (h * info.width) / info.height : info.width) : 0;
      const lh = h > 0 ? h : info ? (w > 0 ? (w * info.height) / info.width : info.height) : 0;
      setStyle(b, "width", node, "width", px(lw));
      setStyle(b, "height", node, "height", px(lh));
      const shown = num(bag.shown) > 0 && !bag.off;
      setStyle(b, "shown", node, "visibility", shown ? "inherit" : "hidden");
      if (shown) info?.show(num(bag.time), el.loop === true);
      break;
    }
    case "html": {
      setStyle(b, "width", node, "width", px(w));
      setStyle(b, "height", node, "height", px(h));
      b.parts?.forEach((part, name) => {
        const p = state[partKey(el.id, name)];
        if (!p) return;
        if ("x" in p || "y" in p || "scale" in p || "scaleX" in p || "scaleY" in p || "rotate" in p) setStyle(b, `p:${name}:t`, part, "transform", transformOf(p));
        if ("opacity" in p) setStyle(b, `p:${name}:o`, part, "opacity", String(num(p.opacity, 1)));
        if ("width" in p) setStyle(b, `p:${name}:w`, part, "width", px(num(p.width)));
        if ("height" in p) setStyle(b, `p:${name}:h`, part, "height", px(num(p.height)));
        if ("color" in p) setStyle(b, `p:${name}:c`, part, "color", String(p.color));
        if ("fill" in p) setStyle(b, `p:${name}:f`, part, "background-color", String(p.fill));
      });
      break;
    }
    case "group":
      if (w > 0) setStyle(b, "width", node, "width", px(w));
      if (h > 0) setStyle(b, "height", node, "height", px(h));
      break;
    case "cursor": {
      const press = Math.max(0, Math.min(1, num(bag.press)));
      if (b.inner) setStyle(b, "press", b.inner as HTMLElement, "transform", `scale(${1 - 0.14 * press})`);
      if (b.hidden) {
        setStyle(b, "ringO", b.hidden, "opacity", String(press > 0 ? 1 - press * 0.35 : 0));
        setStyle(b, "ringT", b.hidden, "transform", `scale(${0.35 + 0.65 * press})`);
      }
      break;
    }
    case "highlight": {
      setStyle(b, "width", node, "width", px(w));
      setStyle(b, "height", node, "height", px(h));
      setStyle(b, "radius", node, "border-radius", px(num(bag.radius)));
      const mode = el.mode ?? "outline";
      setStyle(b, "border", node, "border", mode === "fill" ? "none" : `${px(num(bag.strokeWidth))} solid ${String(bag.stroke)}`);
      setStyle(b, "background", node, "background-color", mode === "fill" ? String(bag.fill) : "transparent");
      setStyle(b, "shadow", node, "box-shadow", mode === "spotlight" ? `0 0 0 9999px rgba(0,0,0,${Math.max(0, Math.min(1, num(bag.dim, 0.6)))})` : "none");
      break;
    }
    case "icon": {
      setStyle(b, "width", node, "width", px(w));
      setStyle(b, "height", node, "height", px(h));
      setStyle(b, "color", node, "color", String(bag.color));
      if (b.inner) {
        const svg = b.inner as SVGElement;
        const sw = String(num(bag.strokeWidth, 2));
        if (b.last.sw !== sw) {
          b.last.sw = sw;
          svg.setAttribute("stroke-width", sw);
        }
        const off = String(1 - Math.max(0, Math.min(1, num(bag.draw, 1))));
        if (b.last.draw !== off) {
          b.last.draw = off;
          svg.style.setProperty("--m-draw", off);
        }
      }
      break;
    }
    default:
      break;
  }
}

export function createStage2d(doc: Document, host: HTMLElement, spec: MographSpec, opts: Stage2dOptions): Stage2d {
  const root = doc.createElement("div");
  root.className = "m-stage";
  root.style.cssText = `position:absolute;left:0;top:0;width:${spec.meta.width}px;height:${spec.meta.height}px;overflow:hidden;`;
  // The text the editor types over is hidden by a rule, not by its own style: a gsap autoAlpha writes that style.
  const rules = doc.createElement("style");
  rules.textContent = ".m-el[data-editing]{visibility:hidden !important}";
  root.appendChild(rules);
  const pending: Array<Promise<string | null>> = [];
  const life = { gone: false };
  const context: BuildContext = { ...opts, frame: { width: spec.meta.width, height: spec.meta.height }, pending, life };
  const built = new Map<string, Built>();
  for (const el of spec.elements) {
    if (is3dElement(el)) continue;
    built.set(el.id, buildElement(doc, el, context));
  }
  // What moves with an element that is not a group goes into a holder of its own, right after that element (so it is
  // drawn just in front of it). The holder takes the element's transform and nothing else: its children turn and
  // scale with it, but its opacity, blur and look do not reach them. (A group's children are inside the group's node.)
  const holders = new Map<string, Holder>();
  for (const b of built.values()) {
    const parent = b.el.parent ? built.get(b.el.parent) : undefined;
    if (!parent || parent.el.type === "group" || holders.has(parent.el.id)) continue;
    const node = doc.createElement("div");
    node.className = "m-hold";
    node.dataset.hold = parent.el.id;
    node.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;";
    holders.set(parent.el.id, { node, of: parent, last: {} });
  }
  // Attach in spec order (later = in front), each into its group, its parent's holder, or the stage.
  for (const b of built.values()) {
    const parent = b.el.parent ? built.get(b.el.parent) : undefined;
    (parent ? (parent.el.type === "group" ? parent.node : holders.get(parent.el.id)!.node) : root).appendChild(b.node);
    const own = holders.get(b.el.id);
    if (own) b.node.after(own.node);
  }
  host.appendChild(root);
  const fonts = (doc as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
  const ready = Promise.all([...pending, fonts ? fonts.ready.then(() => null) : Promise.resolve(null)]).then((r) => r.filter((x): x is string => typeof x === "string"));
  const clips = [...built.values()].flatMap((b) => (b.clip ? [b.clip] : []));
  /** The text the editor is typing over. */
  let editing: HTMLElement | null = null;
  const dom: GsapDom = {
    text(id) {
      const b = built.get(id);
      if (!b || b.el.type !== "text" || !b.inner) return undefined;
      // Its own block, so its lines can be told apart.
      const holder = b.inner as HTMLElement;
      holder.style.display = "block";
      return holder;
    },
    path(id, drawn) {
      const b = built.get(id);
      if (!b || b.el.type !== "shape" || b.el.shape !== "path" || !b.inner) return undefined;
      if (!drawn) return b.inner as SVGElement;
      // From here on GSAP owns this line's dashes, in the line's real length.
      b.drawn = true;
      for (const attr of ["pathLength", "stroke-dasharray", "stroke-dashoffset"]) {
        b.inner.removeAttribute(attr);
        delete b.last[attr];
      }
      return b.inner as SVGElement;
    },
    part: (id, name) => built.get(id)?.parts?.get(name),
    root: (id) => (built.get(id)?.node.shadowRoot?.querySelector(".m-html-root") as HTMLElement | null) ?? undefined,
    size(id) {
      // In the node's own pixels: the page's zoom (stage.ts setZoom) does not reach offsetWidth and offsetHeight.
      const node = built.get(id)?.node;
      return node ? { w: node.offsetWidth, h: node.offsetHeight } : { w: 0, h: 0 };
    },
  };
  return {
    root,
    nodes: new Map([...built].map(([id, b]) => [id, b.node])),
    ready,
    dom,
    setPlaying(on) {
      for (const c of clips) c.setPlaying(on);
    },
    async settle() {
      await Promise.all([...clips.map((c) => c.settle()), ...[...built.values()].map((b) => b.particles?.settle())]);
    },
    apply(state) {
      for (const [id, b] of built) {
        const bag = state[id];
        if (bag) applyElement(b, bag, state);
      }
      if (!holders.size) return;
      // Then the holders: each takes its element's transform, about the point the browser has resolved its origin
      // to (from its box, its stroke, the page zoom: a text without a width is only measured now). All reads come
      // after all writes, so this costs one layout.
      const view = doc.defaultView;
      const origins = [...holders.values()].map((h) => view?.getComputedStyle(h.of.node).transformOrigin ?? "");
      [...holders.values()].forEach((h, i) => {
        setStyle(h, "transform", h.node, "transform", h.of.node.style.transform || "none");
        setStyle(h, "origin", h.node, "transform-origin", origins[i] || h.of.node.style.transformOrigin);
      });
    },
    retext(elements) {
      for (const el of elements) {
        const b = built.get(el.id);
        if (!b || b.el.type !== "text" || el.type !== "text") continue;
        b.node.replaceChildren();
        b.units = b.inner = b.hidden = undefined;
        b.el = el;
        fillText(doc, b, el);
        // Every value is written again: what was cached (how many letters showed, where each unit stood) was for other words.
        b.last = {};
      }
    },
    setEditing(id) {
      const b = id ? built.get(id) : undefined;
      const node = b?.el.type === "text" ? b.node : null;
      if (editing && editing !== node) delete editing.dataset.editing;
      editing = node;
      if (node) node.dataset.editing = "";
    },
    textLook(id, state) {
      const b = built.get(id);
      const bag = state[id];
      if (!b || b.el.type !== "text" || !bag) return null;
      const { el, node } = b;
      const w = num(bag.width);
      return {
        transform: node.style.transform || "none",
        origin: node.style.transformOrigin || "center",
        width: w > 0 ? w : null,
        fontFamily: el.fontFamily ?? DEFAULT_FONT,
        fontWeight: el.fontWeight ?? 400,
        italic: el.italic === true,
        align: el.align ?? "left",
        lineHeight: el.lineHeight ?? 1.2,
        fontSize: num(bag.fontSize, 48),
        letterSpacing: num(bag.letterSpacing),
        color: String(bag.color ?? "#ffffff"),
        split: el.split ?? "none",
      };
    },
    dispose() {
      life.gone = true;
      for (const c of clips) c.dispose();
      for (const b of built.values()) {
        b.lottie?.dispose();
        b.particles?.dispose();
      }
      root.remove();
    },
  };
}

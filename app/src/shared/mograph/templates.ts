/**
 * Explainer templates: a short list of scenes becomes a complete timeline
 * spec. The agent supplies words and picks a template per scene; layout,
 * timing and motion come from here, so an explainer is well formed even from
 * a model that is weak at laying out pixels. The result is an ordinary spec:
 * every element and keyframe can then be edited by the agent or the artist.
 *
 * Each scene is a `group` named s1, s2, ... that fades in at its start and out
 * at its end; its children are named after it (s2-step1-label), so a patch can
 * address them. Each scene is one folder of the timeline: "Scene 2: steps", or
 * the scene's `folder` (a storyboard shot's id), which is then only on screen
 * from the scene's start to its end.
 */
import { ICON_NAMES } from "./icons.js";
import { MOGRAPH_SPEC_VERSION, validateSpec, type MographElement, type MographSpec, type MographTrack } from "./spec.js";

export const EXPLAINER_TEMPLATES = ["title", "steps", "bullets", "stat", "statement"] as const;
export type ExplainerTemplate = (typeof EXPLAINER_TEMPLATES)[number];

export interface ExplainerScene {
  template: ExplainerTemplate;
  heading?: string;
  sub?: string;
  steps?: Array<{ icon?: string; label: string; text?: string }>;
  bullets?: string[];
  value?: string;
  label?: string;
  text?: string;
  /** Narration spoken over this scene. */
  say?: string;
  durationMs?: number;
  /** The timeline folder for the scene, with the scene's in and out. Absent: "Scene N: template", for the whole video. */
  folder?: string;
}

export interface ExplainerInput {
  title: string;
  reason?: string;
  theme?: "dark" | "light";
  accent?: string;
  width?: number;
  height?: number;
  fps?: number;
  scenes: ExplainerScene[];
  /**
   * A storyboard's final hold, in ms: the last scene keeps moving gently (a
   * slow push) until this long before the end, and nothing moves after. An
   * entrance that would run into the hold plays faster to end where it begins.
   */
  holdMs?: number;
}

export const EXPLAINER_LIMITS = { maxScenes: 8, minSceneMs: 1500, maxSceneMs: 20_000, heading: 60, sub: 110, stepLabel: 22, stepText: 70, bullet: 90, value: 12, label: 60, statement: 130, say: 400 };

const DEFAULT_MS: Record<ExplainerTemplate, number> = { title: 3000, steps: 4500, bullets: 4500, stat: 3500, statement: 3500 };
const THEMES = {
  dark: { background: "#0d1117", text: "#f0f6fc", muted: "#8b949e", accent: "#a371f7" },
  light: { background: "#ffffff", text: "#0d1117", muted: "#57606a", accent: "#6639ba" },
};
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type ExplainerResult = { ok: true; spec: MographSpec } | { ok: false; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Check the scene list and say, with a path, what to fix. */
function inputErrors(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return ["The explainer must be an object with title and scenes."];
  const text = (v: unknown, at: string, max: number, required: boolean): void => {
    if (v === undefined || v === null || v === "") {
      if (required) errors.push(`${at} is required.`);
      return;
    }
    if (typeof v !== "string") errors.push(`${at} must be text.`);
    else if (v.trim().length > max) errors.push(`${at} is ${v.trim().length} characters; the limit is ${max}. Shorten it or split the scene.`);
  };
  text(raw.title, "title", 80, true);
  if (raw.reason !== undefined && (typeof raw.reason !== "string" || raw.reason.trim().length < 8)) errors.push("reason must say in a sentence why an explainer fits the request.");
  if (raw.theme !== undefined && raw.theme !== "dark" && raw.theme !== "light") errors.push('theme must be "dark" or "light".');
  if (raw.accent !== undefined && (typeof raw.accent !== "string" || !COLOR_RE.test(raw.accent))) errors.push('accent must be a color like "#a371f7".');
  if (raw.holdMs !== undefined && (typeof raw.holdMs !== "number" || !Number.isFinite(raw.holdMs) || raw.holdMs < 0)) errors.push("holdMs must be the final hold in ms.");
  const scenes = raw.scenes;
  if (!Array.isArray(scenes) || scenes.length === 0) return [...errors, "scenes must be a list of 1 or more scenes."];
  if (scenes.length > EXPLAINER_LIMITS.maxScenes) errors.push(`scenes has ${scenes.length} entries; the limit is ${EXPLAINER_LIMITS.maxScenes}.`);
  const folders = new Map<string, number>();
  scenes.slice(0, EXPLAINER_LIMITS.maxScenes).forEach((s, i) => {
    const at = `scenes[${i}]`;
    if (!isObj(s)) return void errors.push(`${at} must be an object.`);
    if (s.folder !== undefined) {
      if (typeof s.folder !== "string" || !s.folder.trim()) errors.push(`${at}.folder must be a folder name.`);
      else if (folders.has(s.folder)) errors.push(`${at}.folder "${s.folder}" is also the folder of scenes[${folders.get(s.folder)}]: one folder per scene.`);
      else folders.set(s.folder, i);
    }
    if (!EXPLAINER_TEMPLATES.includes(s.template as ExplainerTemplate)) return void errors.push(`${at}.template must be one of: ${EXPLAINER_TEMPLATES.join(", ")}.`);
    if (s.durationMs !== undefined && (typeof s.durationMs !== "number" || s.durationMs < EXPLAINER_LIMITS.minSceneMs || s.durationMs > EXPLAINER_LIMITS.maxSceneMs)) errors.push(`${at}.durationMs must be from ${EXPLAINER_LIMITS.minSceneMs} to ${EXPLAINER_LIMITS.maxSceneMs}.`);
    text(s.say, `${at}.say`, EXPLAINER_LIMITS.say, false);
    switch (s.template as ExplainerTemplate) {
      case "title":
        text(s.heading, `${at}.heading`, EXPLAINER_LIMITS.heading, true);
        text(s.sub, `${at}.sub`, EXPLAINER_LIMITS.sub, false);
        break;
      case "steps": {
        text(s.heading, `${at}.heading`, EXPLAINER_LIMITS.heading, false);
        if (!Array.isArray(s.steps) || s.steps.length < 2 || s.steps.length > 4) {
          errors.push(`${at}.steps must have 2 to 4 steps.`);
          break;
        }
        s.steps.forEach((step, j) => {
          if (!isObj(step)) return void errors.push(`${at}.steps[${j}] must be an object with label.`);
          text(step.label, `${at}.steps[${j}].label`, EXPLAINER_LIMITS.stepLabel, true);
          text(step.text, `${at}.steps[${j}].text`, EXPLAINER_LIMITS.stepText, false);
          if (step.icon !== undefined && !ICON_NAMES.includes(step.icon as string)) errors.push(`${at}.steps[${j}].icon must be a built-in icon name (${ICON_NAMES.join(", ")}).`);
        });
        break;
      }
      case "bullets":
        text(s.heading, `${at}.heading`, EXPLAINER_LIMITS.heading, true);
        if (!Array.isArray(s.bullets) || s.bullets.length < 1 || s.bullets.length > 5) errors.push(`${at}.bullets must have 1 to 5 lines.`);
        else s.bullets.forEach((b, j) => text(b, `${at}.bullets[${j}]`, EXPLAINER_LIMITS.bullet, true));
        break;
      case "stat":
        text(s.value, `${at}.value`, EXPLAINER_LIMITS.value, true);
        text(s.label, `${at}.label`, EXPLAINER_LIMITS.label, true);
        break;
      case "statement":
        text(s.text, `${at}.text`, EXPLAINER_LIMITS.statement, true);
        break;
    }
  });
  return errors;
}

/** Build the spec. Sizes are designed at 1280 wide and scale with the frame. */
export function buildExplainer(raw: unknown): ExplainerResult {
  const errors = inputErrors(raw);
  if (errors.length) return { ok: false, errors };
  const input = raw as ExplainerInput;
  const W = input.width ?? 1280;
  const H = input.height ?? 720;
  const theme = { ...THEMES[input.theme ?? "dark"], ...(input.accent ? { accent: input.accent } : {}) };
  const u = (n: number): number => Math.round((n * W) / 1280);
  const v = (n: number): number => Math.round((n * H) / 720);
  const margin = u(96);

  const elements: MographElement[] = [];
  const tracks: MographTrack[] = [];
  const narration: Array<{ t: number; text: string }> = [];
  const folders: NonNullable<MographSpec["folders"]> = {};

  /** An element that rises 24 px and fades in at `at`. */
  const enter = (el: MographElement, at: number, rise = u(24)): void => {
    const y = (el.props?.y as number) ?? 0;
    elements.push({ ...el, props: { ...el.props, opacity: 0 } });
    tracks.push({ target: el.id, property: "opacity", keyframes: [{ t: at, value: 0 }, { t: at + 500, value: 1, ease: "outCubic" }] });
    if (rise) tracks.push({ target: el.id, property: "y", keyframes: [{ t: at, value: y + rise }, { t: at + 500, value: y, ease: "outCubic" }] });
  };

  let t0 = 0;
  /** Where the last scene starts. */
  let lastStart = 0;
  input.scenes.forEach((scene, index) => {
    lastStart = t0;
    const id = `s${index + 1}`;
    const dur = Math.round(scene.durationMs ?? DEFAULT_MS[scene.template]);
    const t1 = t0 + dur;
    const last = index === input.scenes.length - 1;
    const name = scene.folder ?? `Scene ${index + 1}: ${scene.template}`;
    const firstPart = elements.length;
    elements.push({ id, type: "group", name, props: { x: 0, y: 0, width: W, height: H, opacity: 0 } });
    tracks.push({
      target: id,
      property: "opacity",
      keyframes: [{ t: t0, value: 0 }, { t: t0 + 350, value: 1, ease: "outCubic" }, ...(last ? [] : [{ t: t1 - 300, value: 1 }, { t: t1, value: 0, ease: "inCubic" as const }])],
    });
    const say = scene.say?.trim();
    if (say) narration.push({ t: t0 + 300, text: say });
    const start = t0 + 250;

    switch (scene.template) {
      case "title": {
        const hasSub = !!scene.sub?.trim();
        const top = v(hasSub ? 228 : 268);
        enter({ id: `${id}-heading`, type: "text", parent: id, text: scene.heading!.trim(), fontWeight: 700, align: "center", lineHeight: 1.1, props: { x: margin, y: top, width: W - margin * 2, fontSize: u(84), color: theme.text } }, start);
        elements.push({ id: `${id}-rule`, type: "shape", parent: id, shape: "rect", origin: "center", props: { x: Math.round(W / 2 - u(120)), y: top + u(132), width: u(240), height: u(6), radius: u(3), fill: theme.accent, scaleX: 0 } });
        tracks.push({ target: `${id}-rule`, property: "scaleX", keyframes: [{ t: start + 350, value: 0 }, { t: start + 1050, value: 1, ease: "outExpo" }] });
        if (hasSub) enter({ id: `${id}-sub`, type: "text", parent: id, text: scene.sub!.trim(), align: "center", lineHeight: 1.3, props: { x: margin, y: top + u(172), width: W - margin * 2, fontSize: u(36), color: theme.muted } }, start + 600);
        break;
      }
      case "steps": {
        const steps = scene.steps!;
        const hasHeading = !!scene.heading?.trim();
        if (hasHeading) enter({ id: `${id}-heading`, type: "text", parent: id, text: scene.heading!.trim(), fontWeight: 700, align: "center", props: { x: margin, y: v(84), width: W - margin * 2, fontSize: u(48), color: theme.text } }, start);
        const col = (W - margin * 2) / steps.length;
        const top = v(hasHeading ? 236 : 196);
        const icon = u(84);
        steps.forEach((step, j) => {
          const at = start + (hasHeading ? 400 : 0) + j * 450;
          const cx = margin + col * j + col / 2;
          const sid = `${id}-step${j + 1}`;
          elements.push({ id: `${sid}-icon`, type: "icon", parent: id, icon: step.icon ?? "check", props: { x: Math.round(cx - icon / 2), y: top, width: icon, height: icon, color: theme.accent, strokeWidth: 2, draw: 0 } });
          tracks.push({ target: `${sid}-icon`, property: "draw", keyframes: [{ t: at, value: 0 }, { t: at + 700, value: 1, ease: "outCubic" }] });
          enter({ id: `${sid}-label`, type: "text", parent: id, text: step.label.trim(), fontWeight: 600, align: "center", props: { x: Math.round(cx - col / 2 + u(12)), y: top + icon + u(28), width: Math.round(col - u(24)), fontSize: u(34), color: theme.text } }, at + 200);
          if (step.text?.trim()) enter({ id: `${sid}-text`, type: "text", parent: id, text: step.text.trim(), align: "center", lineHeight: 1.3, props: { x: Math.round(cx - col / 2 + u(16)), y: top + icon + u(84), width: Math.round(col - u(32)), fontSize: u(24), color: theme.muted } }, at + 350);
        });
        break;
      }
      case "bullets": {
        enter({ id: `${id}-heading`, type: "text", parent: id, text: scene.heading!.trim(), fontWeight: 700, props: { x: margin, y: v(96), width: W - margin * 2, fontSize: u(52), color: theme.text } }, start);
        const bullets = scene.bullets!;
        const pitch = Math.min(v(92), Math.round((H - v(232) - v(48)) / bullets.length));
        bullets.forEach((line, j) => {
          const at = start + 450 + j * 350;
          const y = v(232) + j * pitch;
          const bid = `${id}-bullet${j + 1}`;
          elements.push({ id: `${bid}-dot`, type: "shape", parent: id, shape: "ellipse", props: { x: margin, y: y + u(14), width: u(14), height: u(14), fill: theme.accent, scale: 0 } });
          tracks.push({ target: `${bid}-dot`, property: "scale", keyframes: [{ t: at, value: 0 }, { t: at + 400, value: 1, ease: "outBack" }] });
          enter({ id: bid, type: "text", parent: id, text: line.trim(), lineHeight: 1.25, props: { x: margin + u(40), y, width: W - margin * 2 - u(40), fontSize: u(32), color: theme.text } }, at, u(16));
        });
        break;
      }
      case "stat": {
        elements.push({ id: `${id}-value`, type: "text", parent: id, text: scene.value!.trim(), fontWeight: 800, align: "center", lineHeight: 1, props: { x: margin, y: v(190), width: W - margin * 2, fontSize: u(168), color: theme.accent, opacity: 0, scale: 0.8 } });
        tracks.push({ target: `${id}-value`, property: "opacity", keyframes: [{ t: start, value: 0 }, { t: start + 400, value: 1, ease: "outCubic" }] });
        tracks.push({ target: `${id}-value`, property: "scale", keyframes: [{ t: start, value: 0.8 }, { t: start + 700, value: 1, ease: "outBack" }] });
        enter({ id: `${id}-label`, type: "text", parent: id, text: scene.label!.trim(), align: "center", lineHeight: 1.3, props: { x: margin, y: v(190) + u(196), width: W - margin * 2, fontSize: u(38), color: theme.text } }, start + 500);
        break;
      }
      case "statement": {
        const width = Math.round(W * 0.78);
        enter({ id: `${id}-text`, type: "text", parent: id, text: scene.text!.trim(), fontWeight: 600, align: "center", lineHeight: 1.25, props: { x: Math.round((W - width) / 2), y: v(236), width, fontSize: u(56), color: theme.text } }, start);
        break;
      }
    }
    // One folder of the timeline per scene. A named one is only there for the scene's time (the first from the start, the last to the end).
    for (const el of elements.slice(firstPart)) el.folder = name;
    if (scene.folder !== undefined) folders[name] = { ...(index > 0 ? { in: t0 } : {}), ...(last ? {} : { out: t1 }) };
    t0 = t1;
  });

  // A final hold: the last scene's entrance ends by the time the hold begins (faster, if it must), a slow push of the
  // scene carries on until then, and nothing moves after.
  if (input.holdMs) {
    const index = input.scenes.length - 1;
    const id = `s${index + 1}`;
    const stop = t0 - Math.round(input.holdMs);
    const mine = tracks.filter((t) => t.target === id || t.target.startsWith(`${id}-`));
    const end = Math.max(lastStart, ...mine.flatMap((t) => t.keyframes.map((k) => k.t)));
    if (end > stop) {
      const f = (stop - lastStart) / (end - lastStart);
      if (!(f >= 0.5)) {
        // Its entrance at half speed, then the hold. A scene that is a storyboard's shot takes the shot's length.
        const secs = (ms: number): string => `${Math.round(ms / 100) / 10} s`;
        const need = Math.ceil((input.holdMs + (end - lastStart) / 2) / 100) * 100;
        const shot = input.scenes[index].folder;
        const ways = shot === undefined ? "Make it longer, shorten the hold, or put less in it." : "Propose the storyboard again with that shot longer or the hold shorter, put less in the scene, or write the video with mograph_set_spec.";
        return { ok: false, errors: [`scenes[${index}]${shot === undefined ? "" : ` (shot "${shot}")`} lasts ${secs(t0 - lastStart)}: too short for its entrance and the final hold of ${secs(input.holdMs)}; as it is, it needs at least ${secs(need)}. ${ways}`] };
      }
      for (const t of mine) t.keyframes = t.keyframes.map((k) => ({ ...k, t: lastStart + Math.round((k.t - lastStart) * f) }));
    }
    // Played faster, the entrance itself ends where the hold begins. Otherwise a slow push of the whole scene runs
    // from the end of its fade-in to the hold, so the video never stands still for longer than the hold.
    if (end < stop) tracks.push({ target: id, property: "scale", keyframes: [{ t: lastStart + 350, value: 1 }, { t: stop, value: 1.03, ease: "inOutSine" }] });
  }

  const spec: MographSpec = {
    version: MOGRAPH_SPEC_VERSION,
    kind: "explainer",
    approach: { id: "explainer", reason: input.reason?.trim() || "An idea told in short scenes with words, shapes and icons." },
    meta: { title: input.title.trim(), width: W, height: H, fps: input.fps ?? 30, durationMs: t0, background: theme.background },
    elements,
    tracks,
    ...(Object.keys(folders).length ? { folders } : {}),
    ...(narration.length ? { narration } : {}),
  };
  const checked = validateSpec(spec);
  return checked.ok ? { ok: true, spec: checked.spec } : { ok: false, errors: checked.errors };
}

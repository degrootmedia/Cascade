/**
 * The Mograph agent's tools, over a small host seam (the test surface).
 *
 * The agent has no file-write and no command tool. The only thing it can
 * change is the project's spec, and every write goes the same way:
 *
 *   validate -> save as a version -> render -> measure (+ screenshots) -> report
 *
 * The fix-pass loop is enforced here, not asked for in the prompt: after the
 * first saved spec of a request the agent gets at most MAX_FIX_PASSES more
 * writes, then the spec tools refuse and tell it to report to the user.
 *
 * Storyboard first (when the host has a storyboard): a new video starts with a
 * shot list the user approves. Until they do, the tools that write the spec or
 * make pictures refuse, and the render check compares the video with the
 * approved board. The board itself is refused until the two motion skills it is
 * planned from have been read in the project's conversation (BOARD_SKILLS).
 */
import type { AgentTool, ToolRunResult } from "@core";
import type { ImageGenAspectRatio } from "../../shared/ipc.js";
import { formatReport, type RenderReport } from "../../shared/mograph/check.js";
import { keepFiling } from "../../shared/mograph/elements.js";
import { LIBRARY, LOTTIE_PREFIX } from "../../shared/mograph/library.js";
import { keepResolution } from "../../shared/mograph/output.js";
import { MODEL3D_PICTURES, madeByWords, type Model3dMode, type Model3dModel } from "../../shared/model3d.js";
import { applyPatch } from "../../shared/mograph/patch.js";
import { formatTime } from "../../shared/mograph/playback.js";
import { describeSpec, validateSpec, type MographSpec } from "../../shared/mograph/spec.js";
import {
  STORYBOARD_LIMITS,
  approvedDraft,
  boardSkillsGate,
  boardToBuild,
  builtToApproved,
  currentRevision,
  sameDraft,
  shotPrints,
  storyboardChangeLines,
  storyboardGate,
  storyboardSummary,
  validateStoryboard,
  type MographStoryboard,
  type StoryboardRevision,
  type StoryboardScope,
  type StoryboardToolHost,
} from "../../shared/mograph/storyboard.js";
import { boardIssues } from "../../shared/mograph/storyboard-check.js";
import { EXPLAINER_LIMITS, EXPLAINER_TEMPLATES, buildExplainer } from "../../shared/mograph/templates.js";
import { MAX_FIX_PASSES, type MographAsset } from "../../shared/mograph/types.js";

/** Progress of one request to the agent (reset on every user message). */
export interface GenerationState {
  /** Specs saved so far in this request. */
  writes: number;
  /** Specs refused by validation in this request. */
  rejected: number;
  lastIssues: string[];
  /** Images ordered from the art generator in this request, and how many of those were made. */
  imagesOrdered: number;
  imagesMade: number;
  /** Of those made: how many have a known price, and what they cost in the generator's credits. */
  imagesPriced: number;
  imageCredits: number;
  /** Storyboards proposed (and saved) in this request. */
  proposals: number;
  /** Tripo Studio jobs 3D Suite ran for this request (model3d_make). */
  tripoJobs: number;
  /** After an approved change: the shots it leaves alone, which a write must not alter. */
  scope?: StoryboardScope;
  /**
   * The approved board this request builds the video to, taken at its first
   * check or write: null when there is none, or the video is already built to
   * it (then the board is a record and the artist's own timing stands).
   * Undefined until then.
   */
  board?: StoryboardRevision | null;
}

export const newGenerationState = (): GenerationState => ({ writes: 0, rejected: 0, lastIssues: [], imagesOrdered: 0, imagesMade: 0, imagesPriced: 0, imageCredits: 0, proposals: 0, tripoJobs: 0 });
export const fixPassesUsed = (g: GenerationState): number => Math.max(0, g.writes - 1);

/** How many invalid specs in a row are tolerated before the tools stop the loop. */
export const MAX_REJECTED = 6;

/** Images cost the user credits and are made without asking: this many at once, and for one request. */
export const IMAGES_AT_ONCE = 4;
export const MAX_IMAGES = 8;
export const IMAGE_SHAPES = ["16:9", "4:3", "1:1", "3:4", "9:16"] as const satisfies readonly ImageGenAspectRatio[];

export interface ImageRequest {
  /** What to show, with the style it should have. */
  prompt: string;
  /** File name for the asset, without an extension. */
  name: string;
  shape: ImageGenAspectRatio;
  resolution: string;
  transparent: boolean;
  /** Assets the generator should look at. */
  references: string[];
}

/** What became of one request: a new asset, an image that arrives later, or the reason there is none. `credits` is its price, when that is known. */
export type MadeImage = { rel: string; credits?: number } | { later: true; credits?: number } | { error: string };

export interface MographToolHost {
  getSpec(): MographSpec;
  /** Make a validated spec current and record it as a version. */
  commitSpec(spec: MographSpec, label: string): void;
  listAssets(): MographAsset[];
  /** Render the spec and judge it. `images` are data URLs for a vision model (empty when not wanted). */
  renderCheck(spec: MographSpec, wantImages: boolean): Promise<{ report: RenderReport; images: string[] }>;
  /** Tell the UI how a check went. */
  onCheck(pass: number, issues: string[]): void;
  /** An asset image, or a video asset at `atMs`, as a data URL for a vision model, no longer than `longEdge` pixels, with the factor it was shrunk by (1 = full size). */
  viewAsset?(rel: string, atMs: number, longEdge?: number): Promise<{ dataUrl: string; scale: number } | null>;
  /** Make images with the user's art generator, one outcome each. Throws when none could be ordered. */
  generateImages?(requests: ImageRequest[], model?: string): Promise<MadeImage[]>;
  /** Where the chat can show an asset from. */
  assetUrl?(rel: string): string;
  /** Ask the user whether these files of theirs may be sent to the art generator. */
  mayShare?(files: string[]): Promise<boolean>;
  /** Screenshot a web page into the assets. Returns the asset. */
  captureUrl?(args: { url: string; width: number; height: number; name: string; waitMs: number; fullPage: boolean }): Promise<MographAsset>;
  /** Screenshot the primary display into the assets. */
  captureScreen?(name: string): Promise<MographAsset>;
  /** Add a file another program saved in the project's working folder to the assets, as a drag-in does. The assets it added; throws with the reason when it added none. Present only when the agent has tools of MCP servers. */
  importFile?(file: string): Promise<MographAsset[]>;
  /** The project's storyboard. Absent: no storyboard step, no gate (tests and older hosts). */
  storyboard?: StoryboardToolHost;
  /** 3D Suite: its gallery and its models. Absent: no 3D tools. */
  model3d?: Model3dToolHost;
  /**
   * Ask the page to open the refinement loop's setup for this video, pre-filled ("keep improving this"). It never
   * starts a loop: the user checks the brief, the limits and the cost there, and starts it. Absent: no such tool.
   */
  openRefinement?(o: { brief: string; maxPasses?: number }): void;
}

/** 3D Suite as the Mograph tools reach it. */
export interface Model3dToolHost {
  /**
   * Ask 3D Suite for a model: it works with the suite's mode, tools and gallery, and each of its steps asks
   * the user. `pictures`: image assets of the video. What it made or changed in the gallery, newest first.
   */
  make(req: { brief: string; name?: string; engine?: Model3dMode; pictures?: string[] }): Promise<{ ok: boolean; text: string; models: Model3dModel[]; fresh: string[] }>;
  /** The gallery's models, newest first. */
  gallery(): Model3dModel[];
  /** Add a gallery model's .glb to the video's assets, as 3D Suite's "Add to Mograph video" does. Throws with the reason. */
  add(stem: string): Promise<MographAsset>;
}

/** A gallery model's name from what the agent wrote: "crate", "crate.glb". */
const stemOf = (v: unknown): string => String(v ?? "").trim().replace(/\.(glb|gltf)$/i, "");
const hasGlb = (m: Model3dModel): boolean => m.files.some((f) => f.ext === "glb");

const def = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): AgentTool["definition"] => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});

const assetLine = (a: MographAsset): string => `${a.rel}${a.width && a.height ? `  ${a.width}x${a.height}` : ""}${a.kind === "video" && a.durationMs ? `  ${a.durationMs} ms, ${a.hasAudio ? "with sound" : "no sound"}` : ""}${a.kind === "lottie" && a.durationMs ? `  ${a.durationMs} ms` : ""}${a.animations?.length ? `  animations: ${a.animations.join(", ")}` : ""}  (${a.kind === "model" ? "3D model" : a.kind === "lottie" ? "Lottie animation" : a.prompt ? "generated image" : a.kind})`;
const assetList = (assets: MographAsset[]): string => (assets.length ? assets.map(assetLine).join("\n") : "(no assets yet)");
/** What every project has without a file: the starter animations and the particle presets (library/manifest.json). */
const BUILT_IN = `Built in, no file needed:\n  Lottie animations (white; "tint" colors them): ${LIBRARY.lottie.map((e) => `${LOTTIE_PREFIX}${e.id}`).join(", ")}\n  Particle presets: ${LIBRARY.particles.map((e) => e.id).join(", ")}`;

/** Some models send a JSON document as a string; accept that. */
function asObject(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

export function makeMographTools(host: MographToolHost, gen: () => GenerationState, opts: { vision: boolean }): Record<string, AgentTool> {
  /**
   * A call refused before it reached the write path (a patch that does not
   * apply, a scene list that does not build). These count toward the same
   * limit as invalid specs, so a model that keeps sending them is told to stop
   * instead of spending the whole request on refused calls.
   */
  const refuse = (message: string): string => {
    const g = gen();
    g.rejected = Math.min(MAX_REJECTED, g.rejected + 1);
    return g.rejected >= MAX_REJECTED ? `${message}\nThat makes ${MAX_REJECTED} refused calls for this request. Stop calling the spec tools and tell the user what could not be done.` : message;
  };

  /**
   * Why the spec tools and pictures are refused now: no storyboard yet on a new
   * video, or one that waits for the user's approval. Counted like any refused
   * call, so a model that keeps trying is told to stop. Null when they are not.
   */
  const gated = (prefix: string): string | null => {
    const sb = host.storyboard;
    const why = sb ? storyboardGate(sb.get(), sb.needs()) : null;
    return why ? refuse(`${prefix} ${why}`) : null;
  };

  /** The approved board this request builds the video to (see GenerationState.board), taken at its first check or write. */
  const boardOf = (g: GenerationState): StoryboardRevision | null => (g.board === undefined ? (g.board = boardToBuild(host.storyboard?.get())) : g.board);

  /**
   * The render check, plus what does not follow the approved storyboard the
   * request builds to (the shots an approved change leaves alone are not
   * checked against it) and what that change should have left alone.
   * `follows`: the request builds to a board, and the spec has none of these.
   */
  async function checkSpec(spec: MographSpec): Promise<{ report: RenderReport; images: string[]; follows: boolean }> {
    const { report, images } = await host.renderCheck(spec, opts.vision);
    const g = gen();
    const board = boardOf(g);
    const extra: string[] = [];
    const scope = g.scope;
    if (board) {
      const assets = host.listAssets();
      const file = (src: string): MographAsset | undefined => assets.find((a) => a.rel === src);
      extra.push(...boardIssues(spec, board, (src) => file(src)?.durationMs, { animations: (src) => file(src)?.animations, skip: scope?.shots }));
    }
    if (scope?.shots.length) {
      const now = shotPrints(spec, scope.shots);
      for (const id of scope.shots) if (now.get(id) !== scope.prints.get(id)) extra.push(`This change also altered shot ${id}, which the approved change does not touch. Put it back as it was.`);
    }
    const follows = !!board && !extra.length;
    return extra.length ? { report: { ...report, issues: [...report.issues, ...extra] }, images, follows } : { report, images, follows };
  }

  /** The one path every spec write takes. */
  async function write(candidate: unknown): Promise<string | ToolRunResult> {
    const g = gen();
    if (g.writes >= 1 + MAX_FIX_PASSES) {
      return `Not saved: this request has used its ${MAX_FIX_PASSES} fix passes. Do not call the spec tools again. Tell the user what the video shows now and what is still wrong${g.lastIssues.length ? `:\n${g.lastIssues.map((m) => `- ${m}`).join("\n")}` : "."}`;
    }
    const current = host.getSpec();
    const raw = asObject(candidate);
    // The voiceover belongs to the app: a write keeps the one the project has.
    const withVoice = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>), voiceover: current.voiceover } : raw;
    if (withVoice && typeof withVoice === "object" && (withVoice as Record<string, unknown>).voiceover === undefined) delete (withVoice as Record<string, unknown>).voiceover;
    const checked = validateSpec(withVoice);
    const errors = checked.ok ? [] : [...checked.errors];
    if (checked.ok) {
      const have = new Set(host.listAssets().map((a) => a.rel));
      for (const el of checked.spec.elements) {
        // (A built-in animation, "lottie:<name>", is not a project file: the validator has already checked its name.)
        if ((el.type === "image" || el.type === "video" || el.type === "model" || el.type === "lottie") && el.src && !el.src.startsWith("data:") && !el.src.startsWith(LOTTIE_PREFIX) && !have.has(el.src)) errors.push(`Element "${el.id}" uses ${el.src}, which is not in this video. Assets:\n${assetList(host.listAssets())}`);
      }
    }
    if (!checked.ok || errors.length) {
      g.rejected += 1;
      if (g.rejected >= MAX_REJECTED) return `Not saved, and this was invalid spec number ${g.rejected} for this request. Stop calling the spec tools and tell the user the spec could not be made valid. Last errors:\n${errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`;
      return `Not saved: the spec is invalid. Fix every item and call the tool again (an invalid spec does not use a fix pass).\n${errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`;
    }
    const spec = checked.spec;
    // The video is built to a board only by a write that passes its checks: one building to a board leaves the
    // board it was built to before it is saved, so a write that fails (or a request that ends) leaves it built to none.
    const board = boardOf(g);
    if (board) host.storyboard?.building?.();
    // Named for the versions list: the first write of a request, then each fix pass.
    host.commitSpec(spec, g.writes === 0 ? "Agent version" : `Agent fix pass ${g.writes}`);
    g.writes += 1;
    const pass = fixPassesUsed(g);
    const { report, images, follows } = await checkSpec(spec);
    if (board && follows) host.storyboard?.built?.(board);
    g.lastIssues = report.issues;
    host.onCheck(pass, report.issues);
    const left = MAX_FIX_PASSES - pass;
    const header = pass === 0 ? "Saved (first version of this request)." : `Saved (fix pass ${pass} of ${MAX_FIX_PASSES}).`;
    const seen = images.length ? ` ${images.length} screenshots of the render are attached: compare them with what the user asked for.` : "";
    const next =
      report.issues.length === 0
        ? `${seen} If the render matches the request, stop and tell the user what you made (approach, length, what happens). Change it again only for a real mismatch; ${left} fix pass${left === 1 ? "" : "es"} left.`
        : left > 0
          ? `${seen} Fix these with mograph_patch_spec (small changes) or mograph_set_spec; ${left} fix pass${left === 1 ? "" : "es"} left.`
          : `${seen} No fix passes are left. Do not call the spec tools again; tell the user what the video shows and which problems remain.`;
    const text = `${header}\n${describeSpec(spec)}\n\n${formatReport(report)}\n\n${next.trim()}`;
    return images.length ? { text, modelImages: images } : text;
  }

  /**
   * Explainer scenes that name a storyboard shot: each takes the shot's length
   * and is filed in a folder named by the shot's id. With one shot named, every
   * scene names one, in the board's order, so the scenes' times are the shots'.
   * The board's final hold comes with them: the last scene holds still for it.
   */
  function shotScenes(raw: unknown): { scenes: unknown; holdMs?: number } | { errors: string[] } {
    if (!Array.isArray(raw) || !raw.some((s) => s && typeof s === "object" && "shot" in s)) return { scenes: raw };
    const scenes = raw as Array<Record<string, unknown>>;
    const board = approvedDraft(host.storyboard?.get());
    const at = scenes.findIndex((s) => s && typeof s === "object" && "shot" in s);
    if (!board) return { errors: [`scenes[${at}].shot "${String(scenes[at].shot)}": there is no approved storyboard to take it from. Leave "shot" out.`] };
    const ids = board.shots.map((s) => s.id);
    const errors: string[] = [];
    const used = new Map<string, number>();
    const out = scenes.map((scene, i) => {
      if (!scene || typeof scene !== "object" || scene.shot === undefined) return scene;
      const id = scene.shot;
      const shot = board.shots.find((s) => s.id === id);
      if (typeof id !== "string" || !shot) {
        errors.push(`scenes[${i}].shot "${String(id)}" is not a shot of the approved storyboard (${ids.join(", ")}).`);
        return scene;
      }
      if (used.has(id)) {
        errors.push(`scenes[${i}].shot "${id}" is also the shot of scenes[${used.get(id)}]: one scene per shot.`);
        return scene;
      }
      used.set(id, i);
      const ms = shot.endMs - shot.startMs;
      if (ms < EXPLAINER_LIMITS.minSceneMs) errors.push(`scenes[${i}].shot "${id}" lasts ${formatTime(ms)}; explainer scenes are at least ${EXPLAINER_LIMITS.minSceneMs / 1000} s. Merge it, or write the video with mograph_set_spec.`);
      else if (ms > EXPLAINER_LIMITS.maxSceneMs) errors.push(`scenes[${i}].shot "${id}" lasts ${formatTime(ms)}; explainer scenes are at most ${EXPLAINER_LIMITS.maxSceneMs / 1000} s. Write the video with mograph_set_spec.`);
      const { shot: _shot, ...rest } = scene;
      return { ...rest, durationMs: ms, folder: id };
    });
    const shown = scenes.map((s) => (s && typeof s === "object" && typeof s.shot === "string" ? s.shot : "no shot"));
    if (!errors.length && shown.join("\n") !== ids.join("\n")) errors.push(`The scenes must show the approved storyboard's shots in its order, one scene each: ${ids.join(", ")} (they show ${shown.join(", ")}).`);
    return errors.length ? { errors } : { scenes: out, holdMs: board.holdMs };
  }

  const tools: Record<string, AgentTool> = {
    mograph_get_spec: {
      definition: def("mograph_get_spec", "Read the video's current timeline spec (JSON) and its assets. Call this before changing an existing video: the artist may have edited it since your last version.", {}),
      requiresApproval: false,
      run: async () => `Current spec:\n${JSON.stringify(host.getSpec())}\n\nAssets:\n${assetList(host.listAssets())}`,
    },
    mograph_list_assets: {
      definition: def("mograph_list_assets", "List the video's files: images (screenshots, logos, drawings) with their pixel sizes, video clips with their lengths, 3D models with their animations, Lottie animations with their lengths. An element's src must be one of these paths. Also lists what is built in: the starter Lottie animations and the particle presets.", {}),
      requiresApproval: false,
      run: async () => `${assetList(host.listAssets())}\n${BUILT_IN}`,
    },
    mograph_set_spec: {
      definition: def(
        "mograph_set_spec",
        "Replace the video's timeline spec with a complete new one. It is validated, saved as a version, rendered and checked; the result lists any problems to fix. Use for the first version of a video or a large change.",
        { spec: { type: "object", description: "The complete timeline spec (version, kind, approach, meta, elements, tracks, narration)." } },
        ["spec"]
      ),
      requiresApproval: false,
      run: async (args) => gated("Not saved:") ?? write(keepFiling(host.getSpec(), keepResolution(host.getSpec(), asObject(args.spec)))),
    },
    mograph_patch_spec: {
      definition: def(
        "mograph_patch_spec",
        'Change parts of the current spec with JSON Patch operations instead of resending all of it. Paths are JSON Pointers into the spec, for example "/tracks/2/keyframes/1/t" or "/elements/0/props/x"; "/elements/-" appends. An element can also be named by its id instead of its place: "/elements/title/text" is the words of the text with id "title". The patched spec is validated, saved, rendered and checked like mograph_set_spec.',
        {
          ops: {
            type: "array",
            description: "Operations applied in order.",
            items: {
              type: "object",
              properties: { op: { type: "string", enum: ["add", "replace", "remove"] }, path: { type: "string" }, value: { description: "The new value (add, replace)." } },
              required: ["op", "path"],
            },
          },
        },
        ["ops"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const refused = gated("Not saved:");
        if (refused) return refused;
        const patched = applyPatch(host.getSpec(), asObject(args.ops));
        if (!patched.ok) return refuse(`Not saved: ${patched.error}`);
        return write(patched.doc);
      },
    },
    mograph_build_explainer: {
      definition: def(
        "mograph_build_explainer",
        `Build a complete explainer video from a short list of scenes: you give the words and choose a template per scene (${EXPLAINER_TEMPLATES.join(", ")}); the app does the layout, timing and motion. The result is saved, rendered and checked like any spec, and can then be changed with mograph_patch_spec (elements are named s1-heading, s2-step1-label, ...).`,
        {
          title: { type: "string", description: "The video's title." },
          reason: { type: "string", description: "One sentence: why an explainer is the right approach for this request." },
          theme: { type: "string", enum: ["dark", "light"] },
          accent: { type: "string", description: 'Accent color, for example "#a371f7".' },
          scenes: {
            type: "array",
            description: "The scenes, in order. Fields used depend on the template (see references/explainer.md).",
            items: {
              type: "object",
              properties: {
                template: { type: "string", enum: [...EXPLAINER_TEMPLATES] },
                heading: { type: "string" },
                sub: { type: "string" },
                steps: { type: "array", items: { type: "object", properties: { icon: { type: "string" }, label: { type: "string" }, text: { type: "string" } }, required: ["label"] } },
                bullets: { type: "array", items: { type: "string" } },
                value: { type: "string" },
                label: { type: "string" },
                text: { type: "string" },
                say: { type: "string", description: "Narration spoken over this scene." },
                durationMs: { type: "number" },
                shot: { type: "string", description: "With an approved storyboard: the id of the shot this scene shows. Give every scene its shot, in the storyboard's order; the scene takes the shot's length, and its folder is the shot's id with the shot's in/out." },
              },
              required: ["template"],
            },
          },
        },
        ["title", "reason", "scenes"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const refused = gated("Not saved:");
        if (refused) return refused;
        const shots = shotScenes(asObject(args.scenes));
        if ("errors" in shots) return refuse(`Not built: fix these and call the tool again (nothing was saved, no fix pass used).\n${shots.errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
        const built = buildExplainer({ fps: host.getSpec().meta.fps, ...args, scenes: shots.scenes, holdMs: shots.holdMs });
        if (!built.ok) return refuse(`Not built: fix these and call the tool again (nothing was saved, no fix pass used).\n${built.errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
        return write(keepResolution(host.getSpec(), built.spec));
      },
    },
    mograph_render_check: {
      definition: def("mograph_render_check", "Render the current spec again and report problems, without changing anything. Does not use a fix pass.", {}),
      requiresApproval: false,
      run: async () => {
        const { report, images } = await checkSpec(host.getSpec());
        const text = formatReport(report);
        return images.length ? { text: `${text}\n${images.length} screenshots are attached.`, modelImages: images } : text;
      },
    },
  };

  if (host.storyboard) {
    const sb = host.storyboard;
    const L = STORYBOARD_LIMITS;
    tools.mograph_propose_storyboard = {
      definition: def(
        "mograph_propose_storyboard",
        "Propose the storyboard (the shot list) for the user's approval. Required before the first spec or picture of a video, and before any change to the order, timing or reads of an approved one. Keep the ids of shots that stay. The user approves it in the Storyboard tab; until then the spec tools and mograph_generate_images are refused. Read `motion:motion-graphics` and `motion:motion-design` with read_skill first: it is refused until both are read.",
        {
          shots: {
            type: "array",
            description: `The shots in order (1 to ${L.maxShots}), one after another from 0 with no gap.`,
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: 'Lower-case id such as "intro" (a-z, 0-9 and -, up to 24 characters). It becomes the shot\'s folder in the timeline.' },
                startMs: { type: "integer", description: "Where the shot starts, in ms: 0 for the first, then where the shot before ends." },
                endMs: { type: "integer", description: `Where it ends, in ms. A shot lasts at least ${L.minShotMs} ms.` },
                read: { type: "string", description: `The one thing the viewer takes from the shot, on one line (at most ${L.maxRead} characters).` },
                visual: { type: "string", description: `What is on screen (at most ${L.maxVisual} characters).` },
                say: { type: "string", description: `What the voice says over it (at most ${L.maxSay} characters).` },
              },
              required: ["id", "startMs", "endMs", "read"],
            },
          },
          hookMs: { type: "integer", description: `By when the hook is on screen, in ms: 0 to ${L.maxHookMs}, inside the first shot.` },
          holdMs: { type: "integer", description: `How long the final frame is held still, in ms: ${L.minHoldMs} to ${L.maxHoldMs}, inside the last shot.` },
          style: { type: "string", description: `The look in numbers, one paragraph of at most ${L.maxStyle} characters: hex colours, type sizes, durations in ms, ease names.` },
          note: { type: "string", description: `Anything else the user should know about it (at most ${L.maxNote} characters).` },
        },
        ["shots", "hookMs", "holdMs"]
      ),
      requiresApproval: false,
      run: async (args) => {
        // The board is planned from the motion skills: until both are read in this project's conversation, nothing is
        // saved. Counted as a refused call, not as one of the request's proposals.
        const unread = boardSkillsGate(sb.skillsRead());
        if (unread) return refuse(`Not saved: ${unread}`);
        const g = gen();
        if (g.proposals >= L.maxProposalsPerRequest) return refuse(`Not saved: you proposed ${L.maxProposalsPerRequest} storyboards in this request. Stop and tell the user.`);
        const { draft, errors, warnings } = validateStoryboard({ ...args, shots: asObject(args.shots) });
        if (!draft) return refuse(`Not saved: the storyboard is invalid. Fix every item and propose it again.\n${errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
        const before = sb.get();
        if (before && sameDraft(currentRevision(before), draft)) {
          const n = currentRevision(before).rev;
          return refuse(
            before.status === "approved"
              ? `Not saved: this is the storyboard the user approved (revision ${n}). Build to it, or change what the user asked for.`
              : `Not saved: this is the same as revision ${n}, which already waits for the user's approval in the Storyboard tab. Stop and tell the user.`
          );
        }
        let board: MographStoryboard;
        try {
          board = sb.propose(draft);
        } catch (e) {
          return `Not saved: ${e instanceof Error ? e.message : String(e)}`;
        }
        g.proposals += 1;
        const cur = currentRevision(board);
        // The same video as the approved board (a new note only, or back to it): approved as it is, nothing waits.
        if (board.status === "approved") {
          return [
            `Storyboard revision ${cur.rev} saved: ${storyboardSummary(cur)}. It asks the same of the video as approved revision ${before?.approved?.rev ?? cur.rev}, so it counts as approved: nothing waits for the user's approval.`,
            builtToApproved(board) ? "The video is already built to it: do not change the video for it. Tell the user so in one line." : "Build the video to it.",
            ...(warnings.length ? [`Check these (it was saved as it is):\n${warnings.map((w) => `- ${w}`).join("\n")}`] : []),
          ].join("\n\n");
        }
        const changes = board.approved ? storyboardChangeLines(board.approved, cur) : [];
        return [
          `Storyboard revision ${cur.rev} saved: ${storyboardSummary(cur)}. It is shown to the user in the Storyboard tab.`,
          ...(board.approved && changes.length ? [`Changes against approved revision ${board.approved.rev}:\n${changes.map((l) => `- ${l}`).join("\n")}`] : []),
          ...(warnings.length ? [`Check these (it was saved as it is):\n${warnings.map((w) => `- ${w}`).join("\n")}`] : []),
          "Stop here: do not write the spec, patch it, build an explainer or make images. The app refuses those until the user presses Approve in the Storyboard tab. Reply in one or two lines: what the storyboard does, and that it waits for their approval there.",
        ].join("\n\n");
      },
    };
  }

  if (host.viewAsset) {
    const viewAsset = host.viewAsset;
    tools.mograph_view_asset = {
      definition: def(
        "mograph_view_asset",
        "Look at one image asset (a screenshot), one moment of a video asset, or a 3D model from the front, so you can find where things are in it before placing highlights, cursor moves and zooms. Only useful if you can see images.",
        {
          path: { type: "string", description: 'The asset path from mograph_list_assets, e.g. "assets/dashboard.png".' },
          timeMs: { type: "number", description: "Video assets only: which moment of the file to look at, in ms (default 0)." },
        },
        ["path"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const rel = String(args.path ?? "");
        const asset = host.listAssets().find((a) => a.rel === rel && a.kind !== "audio");
        if (!asset) return `There is no asset "${rel}". Assets:\n${assetList(host.listAssets())}`;
        // The last moment of a file has no frame after it: stop just short.
        const atMs = asset.kind === "video" || asset.kind === "lottie" ? Math.max(0, Math.min(Number(args.timeMs) || 0, (asset.durationMs ?? 0) - 50)) : 0;
        if (!opts.vision) return `This model cannot see images. ${assetLine(asset)}. Ask the user where the controls are (in pixels from the top-left of the image), or keep the camera on the whole screenshot.`;
        const seen = await viewAsset(rel, atMs);
        if (!seen) return `"${rel}" could not be read.`;
        const note = asset.kind === "model" ? "This is the side that faces the viewer (toward positive z) before you turn the model." : seen.scale === 1 ? "It is shown at full size: positions you read from it are the pixel positions to use." : `It is shown at ${(seen.scale * 100).toFixed(0)}% of its size: multiply positions you read from it by ${(1 / seen.scale).toFixed(3)} to get pixel positions in the asset.`;
        return { text: `${assetLine(asset)}${asset.kind === "video" ? ` at ${atMs} ms` : ""} is attached. ${note}`, modelImages: [seen.dataUrl] };
      },
    };
  }

  if (host.generateImages) {
    const generateImages = host.generateImages;
    tools.mograph_generate_images = {
      definition: def(
        "mograph_generate_images",
        `Make pictures with the art generator the user has set up in Cascade, and add them to the video's assets: photos, backgrounds, illustrations, textures, characters, objects. For scenes only: never software, an interface, a screenshot or a logo. Up to ${IMAGES_AT_ONCE} per call, made side by side in up to a few minutes, and ${MAX_IMAGES} per request. Every image costs the user credits. Still images only: it cannot make video.`,
        {
          images: {
            type: "array",
            items: {
              type: "object",
              properties: {
                prompt: { type: "string", description: "What the picture shows, in full: subject, composition, colors, light, and where to leave empty room for text. The generator knows nothing about the video." },
                style: { type: "string", description: 'How it looks, e.g. "documentary photo, 35mm, soft morning light". Give pictures that belong together the same style.' },
                name: { type: "string", description: 'Short file name, e.g. "city-at-night".' },
                shape: { type: "string", enum: [...IMAGE_SHAPES], description: "Aspect ratio, width to height (default 16:9)." },
                resolution: { type: "string", enum: ["1k", "2k"], description: "1k (default), or 2k for a picture that fills the frame or is zoomed into; 2k can cost more." },
                transparent: { type: "boolean", description: "Cut out on a transparent background, for an object that moves over the scene." },
                references: { type: "array", items: { type: "string" }, description: "Image assets the generator should look at, to keep a style or a subject the same. A file of the user's own is sent only if they agree." },
              },
              required: ["prompt", "style", "name"],
            },
          },
          model: { type: "string", description: "Only when the user names an image model. Otherwise leave it out: the app uses the one they chose." },
        },
        ["images"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const refused = gated("Nothing was made:");
        if (refused) return refused;
        const g = gen();
        const asked = asObject(args.images);
        const requests = (Array.isArray(asked) ? asked : []).map((raw, i): ImageRequest => {
          const r = (raw ?? {}) as Record<string, unknown>;
          const name = String(r.name ?? "").replace(/\.(png|jpe?g|webp)$/i, "").replace(/[^A-Za-z0-9 _()-]+/g, " ").trim();
          const prompt = String(r.prompt ?? "").trim();
          const style = String(r.style ?? "").trim();
          return {
            prompt: prompt && style ? `Style: ${style}\n\n${prompt}` : prompt,
            name: name.slice(0, 60) || `image ${i + 1}`,
            shape: IMAGE_SHAPES.find((s) => s === r.shape) ?? "16:9",
            resolution: r.resolution === "2k" ? "2k" : "1k",
            transparent: r.transparent === true,
            references: Array.isArray(r.references) ? r.references.map(String) : [],
          };
        });
        if (!requests.length || requests.some((r) => !r.prompt)) return "Nothing was made: give at least one image, each with a prompt.";
        if (requests.length > IMAGES_AT_ONCE) return `Nothing was made: ask for at most ${IMAGES_AT_ONCE} images at once.`;
        if (g.imagesOrdered + requests.length > MAX_IMAGES) return `Nothing was made: ${g.imagesOrdered} of the ${MAX_IMAGES} images for this request are used. Work with the assets you have, or ask the user whether to make more.`;

        const assets = host.listAssets();
        const references = [...new Set(requests.flatMap((r) => r.references))];
        const missing = references.filter((rel) => !assets.some((a) => a.rel === rel));
        if (missing.length) return `Nothing was made: ${missing.join(", ")} is not in this video. Assets:\n${assetList(assets)}`;
        const own = references.filter((rel) => !assets.find((a) => a.rel === rel)?.prompt);
        if (own.length && !(await host.mayShare?.(own))) return `Nothing was made: the user did not agree to send ${own.join(", ")} to the art generator. Describe the picture in words instead.`;

        g.imagesOrdered += requests.length;
        let made: MadeImage[];
        try {
          made = await generateImages(requests, typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined);
        } catch (e) {
          g.imagesOrdered -= requests.length; // nothing was ordered
          return `Nothing was made: ${e instanceof Error ? e.message : String(e)}`;
        }
        for (const m of made) {
          if ("error" in m) continue;
          g.imagesMade += 1;
          if (m.credits === undefined) continue;
          g.imagesPriced += 1;
          g.imageCredits += m.credits;
        }
        const now = host.listAssets();
        const lines = made.map((m, i) =>
          "rel" in m
            ? assetList(now.filter((a) => a.rel === m.rel))
            : "later" in m
              ? `"${requests[i].name}" is still being made and will appear in the assets by itself. Do not order it again. Finish what does not need it, and tell the user it is on its way; if the video needs it, ask them to tell you to continue once it is there.`
              : `"${requests[i].name}" was not made: ${m.error} Order it again only if you can change what was wrong; it may have cost credits.`
        );
        const views = opts.vision && host.viewAsset ? await Promise.all(made.map((m) => ("rel" in m ? host.viewAsset!(m.rel, 0, 768).catch(() => null) : null))) : [];
        const modelImages = views.flatMap((v) => (v ? [v.dataUrl] : []));
        const look = modelImages.length ? `\n${modelImages.length === 1 ? "The picture is" : `${modelImages.length} pictures are`} attached, reduced in size. Check them before you use them; make one again only if it is unusable.` : "";
        // For the user to see in the chat, and drag from there into the video.
        const images = made.flatMap((m) => ("rel" in m && host.assetUrl ? [host.assetUrl(m.rel)] : []));
        return { text: lines.join("\n") + look, ...(images.length ? { images } : {}), ...(modelImages.length ? { modelImages } : {}) };
      },
    };
  }

  if (host.captureUrl) {
    const capture = host.captureUrl;
    tools.mograph_capture_url = {
      definition: def(
        "mograph_capture_url",
        "Take a real screenshot of a web page and add it to the video's assets, for a demo video built from real pixels. Opens the page in a private window that keeps no logins. Returns the asset path and pixel size.",
        {
          url: { type: "string", description: "The http(s) address to capture." },
          width: { type: "number", description: "Browser width in pixels (default 1440)." },
          height: { type: "number", description: "Browser height in pixels (default 900)." },
          name: { type: "string", description: 'File name for the asset, e.g. "pricing-page.png".' },
          waitMs: { type: "number", description: "Extra time to let the page settle after it loads (default 1500, max 15000)." },
          fullPage: { type: "boolean", description: "Capture the whole scrolling page instead of one screen." },
        },
        ["url"]
      ),
      requiresApproval: true,
      describe: (args) => ({ tool: "mograph_capture_url", summary: `Open ${String(args.url)} and save a screenshot to this video`, detail: `URL: ${String(args.url)}\nSize: ${Number(args.width) || 1440} x ${Number(args.height) || 900}${args.fullPage ? " (full page)" : ""}` }),
      run: async (args) => {
        const url = String(args.url ?? "");
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return `Not captured: "${url}" is not a web address.`;
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "Not captured: only http and https pages can be captured.";
        const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d);
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : `${parsed.hostname}.png`;
        const asset = await capture({ url: parsed.toString(), width: clamp(args.width, 320, 3840, 1440), height: clamp(args.height, 240, 2160, 900), name: /\.png$/i.test(name) ? name : `${name}.png`, waitMs: clamp(args.waitMs, 0, 15000, 1500), fullPage: args.fullPage === true });
        return `Captured ${assetLine(asset)}. Use it as an image element's src at its natural size.`;
      },
    };
  }
  if (host.captureScreen) {
    const capture = host.captureScreen;
    tools.mograph_capture_screen = {
      definition: def("mograph_capture_screen", "Take a screenshot of the user's primary display (for a desktop app demo) and add it to the video's assets. Ask the user to put the app in view first.", { name: { type: "string", description: 'File name for the asset, e.g. "editor-window.png".' } }),
      requiresApproval: true,
      describe: () => ({ tool: "mograph_capture_screen", summary: "Take a screenshot of your screen and save it to this video", detail: "Captures the primary display as it is right now." }),
      run: async (args) => {
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "screen.png";
        const asset = await capture(/\.png$/i.test(name) ? name : `${name}.png`);
        return `Captured ${assetLine(asset)}. Use it as an image element's src at its natural size.`;
      },
    };
  }
  if (host.importFile) {
    const importFile = host.importFile;
    tools.mograph_import_file = {
      definition: def(
        "mograph_import_file",
        "Add a file that another program (one of the user's MCP servers, such as Blender) saved in the video's working folder to the video's assets, so the video can use it: a picture, a video, a 3D model (.glb, or .gltf with its files) or a Lottie animation (.json). It is checked and converted as a file the user drags in. Only files in the working folder can be added.",
        { path: { type: "string", description: 'The file\'s path in the working folder, e.g. "logo.glb" or "renders/title.png". An absolute path inside the folder works too.' } },
        ["path"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const file = String(args.path ?? "").trim();
        if (!file) return "Nothing was added: give the path of a file in the working folder.";
        let added: MographAsset[];
        try {
          added = await importFile(file);
        } catch (e) {
          return `Nothing was added: ${e instanceof Error ? e.message : String(e)}`;
        }
        if (!added.length) return `Nothing was added from "${file}".`;
        return `Added to the assets:\n${assetList(added)}\nUse the asset path as an element's src.`;
      },
    };
  }
  if (host.openRefinement) {
    const open = host.openRefinement;
    tools.mograph_open_refinement = {
      definition: def(
        "mograph_open_refinement",
        'Open the refinement loop\'s setup for this video, filled in, when the user asks you to keep improving the video until it is right ("keep improving this", "refine it", "iterate on it"). The loop renders the video, checks it, has it judged against a brief and corrects only the shots that fail, within limits of passes, time and money. This tool never starts it: the user reads the brief, the limits and the cost estimate in the setup and starts it there.',
        {
          brief: { type: "string", description: "What the finished video must be, one requirement per line, taken from what the user asked and the approved storyboard: what each shot must show or say, the look, the pace. Only what the user wants; nothing they did not ask for." },
          passes: { type: "integer", description: "How many refinement passes to suggest (1 to 10). Leave it out for the usual 3." },
        },
        ["brief"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const brief = String(args.brief ?? "").trim();
        if (!brief) return "Nothing was opened: write the brief (what the finished video must be, one requirement per line).";
        const passes = Number(args.passes);
        open({ brief, ...(Number.isInteger(passes) && passes >= 1 && passes <= 10 ? { maxPasses: passes } : {}) });
        return "The refinement setup is open, filled in with your brief. Nothing has run: the user checks the brief, the limits and the cost there and starts the loop. Tell them so in one line.";
      },
    };
  }
  if (host.model3d) {
    const m3 = host.model3d;
    /** The gallery's models with a .glb, as the agent reads them: "crate (Forma), chest (Tripo)". */
    const galleryWords = (): string => {
      const list = m3.gallery().filter(hasGlb).slice(0, 20);
      return list.length ? list.map((m) => `${m.stem}${m.made ? ` (${madeByWords(m.made)})` : ""}`).join(", ") : "none yet";
    };
    tools.model3d_make = {
      definition: def(
        "model3d_make",
        "Ask Cascade's 3D Suite to make a 3D model, or to change one of its gallery (texture, rig or animate it). It builds with Forma (exact shapes to size, made locally) or Tripo Studio (models from words or a picture, textures, rigging, animation; spends the user's Tripo Studio credits). Each of its steps asks the user; it takes minutes. The finished .glb is added to this video's assets, and stays in 3D Suite's gallery.",
        {
          brief: { type: "string", description: "Everything it needs, as it cannot ask you: the object, its look and style, its real size in metres, any animation, and how the video uses it (seen from where, how close)." },
          name: { type: "string", description: 'The gallery name for it: short, lowercase, hyphens ("treasure-chest"). To change a gallery model, name that model in the brief.' },
          engine: { type: "string", enum: ["forma", "tripo"], description: "Who builds it. Leave it out unless the user named Forma or Tripo: 3D Suite's toggle decides." },
          pictures: { type: "array", items: { type: "string" }, description: 'PNG, JPEG or WebP image assets of this video to model from or match, by asset path ("assets/logo.png").' },
        },
        ["brief"]
      ),
      // 3D Suite's own steps ask the user (a Forma call, a Tripo job), as in the suite itself.
      requiresApproval: false,
      run: async (args) => {
        const brief = String(args.brief ?? "").trim();
        if (!brief) return "Nothing was asked: give the brief (what to make, its look, its size, how the video uses it).";
        const name = stemOf(args.name) || undefined;
        if (name && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) return `Not asked: the name "${name}" must be short, lowercase letters, digits and hyphens ("treasure-chest").`;
        const engine = args.engine === "forma" || args.engine === "tripo" ? args.engine : undefined;
        if (args.engine !== undefined && !engine) return 'Not asked: engine is "forma" or "tripo", or left out (3D Suite\'s toggle decides).';
        const pictures = Array.isArray(args.pictures) ? args.pictures.map((p) => String(p)) : [];
        const images = new Set(host.listAssets().filter((a) => a.kind === "image").map((a) => a.rel));
        const unknown = pictures.filter((p) => !images.has(p));
        if (unknown.length) return `Not asked: ${unknown.join(", ")} ${unknown.length === 1 ? "is not an image asset" : "are not image assets"} of this video. Image assets: ${[...images].join(", ") || "none"}.`;
        const untaken = pictures.filter((p) => !MODEL3D_PICTURES[/\.([^./]+)$/.exec(p)?.[1].toLowerCase() ?? ""]);
        if (untaken.length) return `Not asked: 3D Suite takes PNG, JPEG or WebP pictures, not ${untaken.join(", ")}.`;
        const r = await m3.make({ brief, ...(name ? { name } : {}), ...(engine ? { engine } : {}), ...(pictures.length ? { pictures } : {}) });
        // The models whose .glb this request wrote (a gallery model only given a new picture is not one), newest first.
        const made = r.models.filter((m) => m.files.some((f) => f.ext === "glb" && r.fresh.includes(f.name))).sort((a, b) => b.mtimeMs - a.mtimeMs);
        const lines = [r.ok ? `3D Suite answered: ${r.text}` : `3D Suite did not finish: ${r.text}`];
        if (!r.ok) {
          // Stopped, or it failed: what it saved stays in the gallery, and the video is not changed.
          if (made.length) lines.push("It did not finish, so nothing was added to the assets (mograph_add_model adds a model of the gallery).");
        } else if (made.length) {
          // The newest is what the request ended with (a textured, rigged or animated copy comes after its model).
          const [last, ...earlier] = made;
          try {
            lines.push(`Added to the assets:\n${assetList([await m3.add(last.stem)])}\nUse the asset path as a model element's src.`);
          } catch (e) {
            lines.push(`Not added: ${last.stem}.glb: ${e instanceof Error ? e.message : String(e)}`);
          }
          if (earlier.length) lines.push(`Also new in the 3D gallery, not added: ${earlier.map((m) => m.stem).join(", ")} (mograph_add_model adds one).`);
        } else {
          lines.push(r.models.length ? "It wrote no .glb, so nothing was added to the assets." : "Nothing new is in the 3D gallery, so nothing was added to the assets.");
        }
        if (r.models.length) lines.push(`In 3D Suite's gallery: ${r.models.map((m) => m.stem).join(", ")}.`);
        return lines.join("\n");
      },
    };
    tools.mograph_add_model = {
      definition: def(
        "mograph_add_model",
        "Add a model of 3D Suite's gallery (its .glb) to this video's assets, as 3D Suite's \"Add to Mograph video\" does. The state with each message lists the gallery's newest models.",
        { model: { type: "string", description: 'The model\'s name in the gallery, e.g. "treasure-chest".' } },
        ["model"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const stem = stemOf(args.model);
        const found = stem ? m3.gallery().find((m) => m.stem === stem && hasGlb(m)) : undefined;
        if (!found) return `Nothing was added: there is no model "${stem}" with a .glb in 3D Suite's gallery. Its models: ${galleryWords()}.`;
        try {
          return `Added to the assets:\n${assetList([await m3.add(found.stem)])}\nUse the asset path as a model element's src.`;
        } catch (e) {
          return `Nothing was added: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
    };
  }
  return tools;
}

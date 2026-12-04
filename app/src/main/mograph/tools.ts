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
 */
import type { AgentTool, ToolRunResult } from "@core";
import type { ImageGenAspectRatio } from "../../shared/ipc.js";
import { formatReport, type RenderReport } from "../../shared/mograph/check.js";
import { keepFiling } from "../../shared/mograph/elements.js";
import { LIBRARY, LOTTIE_PREFIX } from "../../shared/mograph/library.js";
import { keepResolution } from "../../shared/mograph/output.js";
import { applyPatch } from "../../shared/mograph/patch.js";
import { describeSpec, validateSpec, type MographSpec } from "../../shared/mograph/spec.js";
import { EXPLAINER_TEMPLATES, buildExplainer } from "../../shared/mograph/templates.js";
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
}

export const newGenerationState = (): GenerationState => ({ writes: 0, rejected: 0, lastIssues: [], imagesOrdered: 0, imagesMade: 0 });
export const fixPassesUsed = (g: GenerationState): number => Math.max(0, g.writes - 1);

/** How many invalid specs in a row are tolerated before the tools stop the loop. */
export const MAX_REJECTED = 6;

/** Images cost the user credits and are made without asking: this many at once, and for one request. */
export const IMAGES_AT_ONCE = 4;
export const MAX_IMAGES = 8;
export const IMAGE_SHAPES = ["16:9", "4:3", "1:1", "3:4", "9:16"] as const satisfies readonly ImageGenAspectRatio[];

export interface ImageRequest {
  prompt: string;
  /** File name for the asset, without an extension. */
  name: string;
  shape: ImageGenAspectRatio;
  resolution: string;
  transparent: boolean;
  /** Assets the generator should look at. */
  references: string[];
}

/** What became of one request: a new asset, an image that arrives later, or the reason there is none. */
export type MadeImage = { rel: string } | { later: true } | { error: string };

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
  /** Ask the user whether these files of theirs may be sent to the art generator. */
  mayShare?(files: string[]): Promise<boolean>;
  /** Screenshot a web page into the assets. Returns the asset. */
  captureUrl?(args: { url: string; width: number; height: number; name: string; waitMs: number; fullPage: boolean }): Promise<MographAsset>;
  /** Screenshot the primary display into the assets. */
  captureScreen?(name: string): Promise<MographAsset>;
}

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
        if ((el.type === "image" || el.type === "video" || el.type === "model" || el.type === "lottie") && el.src && !el.src.startsWith("data:") && !el.src.startsWith(LOTTIE_PREFIX) && !have.has(el.src)) errors.push(`Element "${el.id}" uses ${el.src}, which is not in this project. Assets:\n${assetList(host.listAssets())}`);
      }
    }
    if (!checked.ok || errors.length) {
      g.rejected += 1;
      if (g.rejected >= MAX_REJECTED) return `Not saved, and this was invalid spec number ${g.rejected} for this request. Stop calling the spec tools and tell the user the spec could not be made valid. Last errors:\n${errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`;
      return `Not saved: the spec is invalid. Fix every item and call the tool again (an invalid spec does not use a fix pass).\n${errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`;
    }
    const spec = checked.spec;
    // Named for the versions list: the first write of a request, then each fix pass.
    host.commitSpec(spec, g.writes === 0 ? "Agent version" : `Agent fix pass ${g.writes}`);
    g.writes += 1;
    const pass = fixPassesUsed(g);
    const { report, images } = await host.renderCheck(spec, opts.vision);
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

  const tools: Record<string, AgentTool> = {
    mograph_get_spec: {
      definition: def("mograph_get_spec", "Read the project's current timeline spec (JSON) and its assets. Call this before changing an existing video: the artist may have edited it since your last version.", {}),
      requiresApproval: false,
      run: async () => `Current spec:\n${JSON.stringify(host.getSpec())}\n\nAssets:\n${assetList(host.listAssets())}`,
    },
    mograph_list_assets: {
      definition: def("mograph_list_assets", "List the project's files: images (screenshots, logos, drawings) with their pixel sizes, video clips with their lengths, 3D models with their animations, Lottie animations with their lengths. An element's src must be one of these paths. Also lists what is built in: the starter Lottie animations and the particle presets.", {}),
      requiresApproval: false,
      run: async () => `${assetList(host.listAssets())}\n${BUILT_IN}`,
    },
    mograph_set_spec: {
      definition: def(
        "mograph_set_spec",
        "Replace the project's timeline spec with a complete new one. It is validated, saved as a version, rendered and checked; the result lists any problems to fix. Use for the first version of a video or a large change.",
        { spec: { type: "object", description: "The complete timeline spec (version, kind, approach, meta, elements, tracks, narration)." } },
        ["spec"]
      ),
      requiresApproval: false,
      run: (args) => write(keepFiling(host.getSpec(), keepResolution(host.getSpec(), asObject(args.spec)))),
    },
    mograph_patch_spec: {
      definition: def(
        "mograph_patch_spec",
        'Change parts of the current spec with JSON Patch operations instead of resending all of it. Paths are JSON Pointers into the spec, for example "/tracks/2/keyframes/1/t" or "/elements/0/props/x"; "/elements/-" appends. The patched spec is validated, saved, rendered and checked like mograph_set_spec.',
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
              },
              required: ["template"],
            },
          },
        },
        ["title", "reason", "scenes"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const built = buildExplainer({ fps: host.getSpec().meta.fps, ...args, scenes: asObject(args.scenes) });
        if (!built.ok) return refuse(`Not built: fix these and call the tool again (nothing was saved, no fix pass used).\n${built.errors.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
        return write(keepResolution(host.getSpec(), built.spec));
      },
    },
    mograph_render_check: {
      definition: def("mograph_render_check", "Render the current spec again and report problems, without changing anything. Does not use a fix pass.", {}),
      requiresApproval: false,
      run: async () => {
        const { report, images } = await host.renderCheck(host.getSpec(), opts.vision);
        const text = formatReport(report);
        return images.length ? { text: `${text}\n${images.length} screenshots are attached.`, modelImages: images } : text;
      },
    },
  };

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
        `Make pictures with the art generator the user has set up in Cascade, and add them to the project's assets: backgrounds, illustrations, textures, characters, objects. Up to ${IMAGES_AT_ONCE} per call, made side by side in up to a few minutes, and ${MAX_IMAGES} per request. Every image costs the user credits. Still images only: it cannot make video.`,
        {
          images: {
            type: "array",
            items: {
              type: "object",
              properties: {
                prompt: { type: "string", description: "The picture in full: subject, composition, style, colors, light, and where to leave empty room for text. The generator knows nothing about the video." },
                name: { type: "string", description: 'Short file name, e.g. "city-at-night".' },
                shape: { type: "string", enum: [...IMAGE_SHAPES], description: "Width to height (default 16:9)." },
                resolution: { type: "string", enum: ["1k", "2k"], description: "1k (default), or 2k for a picture that fills the frame or is zoomed into; 2k can cost more." },
                transparent: { type: "boolean", description: "Cut out on a transparent background, for an object that moves over the scene." },
                references: { type: "array", items: { type: "string" }, description: "Image assets the generator should look at, to keep a style or a subject the same. A file of the user's own is sent only if they agree." },
              },
              required: ["prompt", "name"],
            },
          },
          model: { type: "string", description: "Only when the user names an image model. Otherwise leave it out: the app uses the one they chose." },
        },
        ["images"]
      ),
      requiresApproval: false,
      run: async (args) => {
        const g = gen();
        const asked = asObject(args.images);
        const requests = (Array.isArray(asked) ? asked : []).map((raw, i): ImageRequest => {
          const r = (raw ?? {}) as Record<string, unknown>;
          const name = String(r.name ?? "").replace(/\.(png|jpe?g|webp)$/i, "").replace(/[^A-Za-z0-9 _()-]+/g, " ").trim();
          return {
            prompt: String(r.prompt ?? "").trim(),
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
        if (missing.length) return `Nothing was made: ${missing.join(", ")} is not in this project. Assets:\n${assetList(assets)}`;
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
        g.imagesMade += made.filter((m) => !("error" in m)).length;
        const now = host.listAssets();
        const lines = made.map((m, i) =>
          "rel" in m
            ? assetList(now.filter((a) => a.rel === m.rel))
            : "later" in m
              ? `"${requests[i].name}" is still being made and will appear in the assets by itself. Do not ask for it again: finish the video without it and tell the user.`
              : `"${requests[i].name}" was not made: ${m.error} Order it again only if you can change what was wrong; it may have cost credits.`
        );
        const views = opts.vision && host.viewAsset ? await Promise.all(made.map((m) => ("rel" in m ? host.viewAsset!(m.rel, 0, 768).catch(() => null) : null))) : [];
        const modelImages = views.flatMap((v) => (v ? [v.dataUrl] : []));
        const look = modelImages.length ? `\n${modelImages.length === 1 ? "The picture is" : `${modelImages.length} pictures are`} attached, reduced in size. Check them before you use them; make one again only if it is unusable.` : "";
        return { text: lines.join("\n") + look, ...(modelImages.length ? { modelImages } : {}) };
      },
    };
  }

  if (host.captureUrl) {
    const capture = host.captureUrl;
    tools.mograph_capture_url = {
      definition: def(
        "mograph_capture_url",
        "Take a real screenshot of a web page and add it to the project's assets, for a demo video built from real pixels. Opens the page in a private window that keeps no logins. Returns the asset path and pixel size.",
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
      describe: (args) => ({ tool: "mograph_capture_url", summary: `Open ${String(args.url)} and save a screenshot to this project`, detail: `URL: ${String(args.url)}\nSize: ${Number(args.width) || 1440} x ${Number(args.height) || 900}${args.fullPage ? " (full page)" : ""}` }),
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
      definition: def("mograph_capture_screen", "Take a screenshot of the user's primary display (for a desktop app demo) and add it to the project's assets. Ask the user to put the app in view first.", { name: { type: "string", description: 'File name for the asset, e.g. "editor-window.png".' } }),
      requiresApproval: true,
      describe: () => ({ tool: "mograph_capture_screen", summary: "Take a screenshot of your screen and save it to this project", detail: "Captures the primary display as it is right now." }),
      run: async (args) => {
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "screen.png";
        const asset = await capture(/\.png$/i.test(name) ? name : `${name}.png`);
        return `Captured ${assetLine(asset)}. Use it as an image element's src at its natural size.`;
      },
    };
  }
  return tools;
}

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
import { formatReport, type RenderReport } from "../../shared/mograph/check.js";
import { keepFiling } from "../../shared/mograph/elements.js";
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
}

export const newGenerationState = (): GenerationState => ({ writes: 0, rejected: 0, lastIssues: [] });
export const fixPassesUsed = (g: GenerationState): number => Math.max(0, g.writes - 1);

/** How many invalid specs in a row are tolerated before the tools stop the loop. */
export const MAX_REJECTED = 6;

export interface MographToolHost {
  getSpec(): MographSpec;
  /** Make a validated spec current and record it as a version. */
  commitSpec(spec: MographSpec, label: string): void;
  listAssets(): MographAsset[];
  /** Render the spec and judge it. `images` are data URLs for a vision model (empty when not wanted). */
  renderCheck(spec: MographSpec, wantImages: boolean): Promise<{ report: RenderReport; images: string[] }>;
  /** Tell the UI how a check went. */
  onCheck(pass: number, issues: string[]): void;
  /** An asset image, or a video asset at `atMs`, as a data URL for a vision model, with the factor it was shrunk by (1 = full size). */
  viewAsset?(rel: string, atMs: number): Promise<{ dataUrl: string; scale: number } | null>;
  /** Screenshot a web page into the assets. Returns the asset. */
  captureUrl?(args: { url: string; width: number; height: number; name: string; waitMs: number; fullPage: boolean }): Promise<MographAsset>;
  /** Screenshot the primary display into the assets. */
  captureScreen?(name: string): Promise<MographAsset>;
}

const def = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): AgentTool["definition"] => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});

const assetLine = (a: MographAsset): string => `${a.rel}${a.width && a.height ? `  ${a.width}x${a.height}` : ""}${a.kind === "video" && a.durationMs ? `  ${a.durationMs} ms, ${a.hasAudio ? "with sound" : "no sound"}` : ""}${a.animations?.length ? `  animations: ${a.animations.join(", ")}` : ""}  (${a.kind === "model" ? "3D model" : a.kind})`;
const assetList = (assets: MographAsset[]): string => (assets.length ? assets.map(assetLine).join("\n") : "(no assets yet)");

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
        if ((el.type === "image" || el.type === "video" || el.type === "model") && el.src && !el.src.startsWith("data:") && !have.has(el.src)) errors.push(`Element "${el.id}" uses ${el.src}, which is not in this project. Assets:\n${assetList(host.listAssets())}`);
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
      definition: def("mograph_list_assets", "List the project's files: images (screenshots, logos, drawings) with their pixel sizes, video clips with their lengths, 3D models with their animations. An element's src must be one of these paths.", {}),
      requiresApproval: false,
      run: async () => assetList(host.listAssets()),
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
        const atMs = asset.kind === "video" ? Math.max(0, Math.min(Number(args.timeMs) || 0, (asset.durationMs ?? 0) - 50)) : 0;
        if (!opts.vision) return `This model cannot see images. ${assetLine(asset)}. Ask the user where the controls are (in pixels from the top-left of the image), or keep the camera on the whole screenshot.`;
        const seen = await viewAsset(rel, atMs);
        if (!seen) return `"${rel}" could not be read.`;
        const note = asset.kind === "model" ? "This is the side that faces the viewer (toward positive z) before you turn the model." : seen.scale === 1 ? "It is shown at full size: positions you read from it are the pixel positions to use." : `It is shown at ${(seen.scale * 100).toFixed(0)}% of its size: multiply positions you read from it by ${(1 / seen.scale).toFixed(3)} to get pixel positions in the asset.`;
        return { text: `${assetLine(asset)}${asset.kind === "video" ? ` at ${atMs} ms` : ""} is attached. ${note}`, modelImages: [seen.dataUrl] };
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

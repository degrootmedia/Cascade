/**
 * Rendering a spec for two purposes, both through a `StageDriver`:
 *   - the render check (measure + a few screenshots) behind the fix-pass loop;
 *   - the export: every frame as a PNG, then ffmpeg assembles the MP4 and,
 *     when the project has one, mixes the voiceover in.
 *
 * Nothing here imports Electron: the stage and ffmpeg are passed in, so the
 * argv builders and the frame loop are tested with fakes.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { analyzeLayout, sampleTimes, screenshotTimes, type RenderReport } from "../../shared/mograph/check.js";
import { outputSize } from "../../shared/mograph/output.js";
import type { MographSpec } from "../../shared/mograph/spec.js";
import type { StageDriver } from "./stage-window.js";

export interface RenderCheck {
  report: RenderReport;
  /** PNG screenshots at `shotTimes`, when asked for. */
  shots: Buffer[];
  shotTimes: number[];
}

export async function renderCheck(stage: StageDriver, spec: MographSpec, assetBase: string, wantShots: boolean): Promise<RenderCheck> {
  const loaded = await stage.load(spec, assetBase);
  if (!loaded.ok) return { report: { issues: loaded.errors.map((e) => `The renderer rejected the spec: ${e}`), times: [] }, shots: [], shotTimes: [] };
  const samples = await stage.measure(sampleTimes(spec));
  const report = analyzeLayout(spec, samples, loaded.warnings);
  const shots: Buffer[] = [];
  const shotTimes = wantShots ? screenshotTimes(spec) : [];
  for (const t of shotTimes) {
    await stage.seek(t);
    shots.push(await stage.screenshotPng());
  }
  return { report, shots, shotTimes };
}

export const frameCount = (spec: MographSpec): number => Math.max(1, Math.round((spec.meta.durationMs / 1000) * spec.meta.fps));
/** The instant frame `i` shows: the middle of nothing, just its start time. */
export const frameTimeMs = (spec: MographSpec, i: number): number => (i * 1000) / spec.meta.fps;
export const frameName = (i: number): string => `f-${String(i).padStart(6, "0")}.png`;

export interface RecordOptions {
  isCancelled?: () => boolean;
  onFrame?: (done: number, total: number) => void;
}

/** Seek, render and save every frame of the video into `dir`. Returns the frame count. */
export async function recordFrames(stage: StageDriver, spec: MographSpec, assetBase: string, dir: string, opts: RecordOptions = {}): Promise<number> {
  const loaded = await stage.load(spec, assetBase, outputSize(spec));
  if (!loaded.ok) throw new Error(`The spec could not be rendered: ${loaded.errors.join("; ")}`);
  if (loaded.warnings.length) throw new Error(`Export stopped: ${loaded.warnings.join(" ")}`);
  const total = frameCount(spec);
  for (let i = 0; i < total; i++) {
    if (opts.isCancelled?.()) throw new Error("Export cancelled");
    await stage.seek(frameTimeMs(spec, i));
    await fs.promises.writeFile(path.join(dir, frameName(i)), await stage.screenshotPng());
    opts.onFrame?.(i + 1, total);
  }
  return total;
}

/** One frame of the video as PNG bytes, rendered exactly as the recorder renders it. */
export async function captureFrame(stage: StageDriver, spec: MographSpec, assetBase: string, timeMs: number): Promise<Buffer> {
  const loaded = await stage.load(spec, assetBase, outputSize(spec));
  if (!loaded.ok) throw new Error(`The spec could not be rendered: ${loaded.errors.join("; ")}`);
  if (loaded.warnings.length) throw new Error(loaded.warnings.join(" "));
  // The frame the video shows at that moment: time snapped down to a whole frame.
  const frame = Math.min(frameCount(spec) - 1, Math.max(0, Math.floor((timeMs * spec.meta.fps) / 1000 + 1e-6)));
  await stage.seek(frameTimeMs(spec, frame));
  return stage.screenshotPng();
}

/** PNG frames -> H.264 MP4. yuv420p for players everywhere; near-lossless quality. */
export function buildEncodeArgs(o: { dir: string; fps: number; outAbs: string }): string[] {
  return ["-y", "-framerate", String(o.fps), "-start_number", "0", "-i", path.join(o.dir, "f-%06d.png"), "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-pix_fmt", "yuv420p", "-r", String(o.fps), "-movflags", "+faststart", o.outAbs];
}

/**
 * Add the voiceover to a finished video without touching the picture. The
 * audio is padded with silence or cut so the result is exactly as long as the
 * video (`-t`), never longer.
 */
export function buildVoiceoverArgs(o: { videoAbs: string; audioAbs: string; durationSec: number; outAbs: string }): string[] {
  return ["-y", "-i", o.videoAbs, "-i", o.audioAbs, "-filter_complex", "[1:a]apad[a]", "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", o.durationSec.toFixed(3), "-movflags", "+faststart", o.outAbs];
}

export interface ExportDeps {
  ffmpegBin: string;
  runFfmpeg: (bin: string, argv: string[], emit?: (line: string) => void, opts?: { isCancelled?: () => boolean }) => Promise<void>;
  tempRoot?: string;
  isCancelled?: () => boolean;
  onProgress?: (phase: "frames" | "encode", done: number, total: number) => void;
}

export interface ExportResult {
  outAbs: string;
  frames: number;
  hasAudio: boolean;
}

const EXPORT_DIR_PREFIX = "cascade-mograph-";

/**
 * Remove frame folders left by an export that never finished (the app was
 * closed or crashed mid-export; a long video is gigabytes of PNG frames).
 * Only folders untouched for a day go: a newer one may belong to an export
 * that is running right now in another window. Returns how many were removed.
 */
export async function sweepStaleExportDirs(tempRoot: string = os.tmpdir(), olderThanMs = 24 * 3600_000, now = Date.now()): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await fs.promises.readdir(tempRoot);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!name.startsWith(EXPORT_DIR_PREFIX)) continue;
    const dir = path.join(tempRoot, name);
    try {
      const st = await fs.promises.stat(dir);
      if (!st.isDirectory() || now - st.mtimeMs < olderThanMs) continue;
      await fs.promises.rm(dir, { recursive: true, force: true });
      removed += 1;
    } catch {
      /* in use or already gone: leave it for the next start */
    }
  }
  return removed;
}

/** Record every frame and assemble the MP4 at `outAbs` (written to a temp name, renamed on success). */
export async function exportVideo(stage: StageDriver, spec: MographSpec, assetBase: string, outAbs: string, voiceoverAbs: string | null, deps: ExportDeps): Promise<ExportResult> {
  const dir = await fs.promises.mkdtemp(path.join(deps.tempRoot ?? os.tmpdir(), EXPORT_DIR_PREFIX));
  const silent = path.join(dir, "video.mp4");
  const final = path.join(dir, "final.mp4");
  try {
    const frames = await recordFrames(stage, spec, assetBase, dir, { isCancelled: deps.isCancelled, onFrame: (d, t) => deps.onProgress?.("frames", d, t) });
    deps.onProgress?.("encode", 0, 1);
    await deps.runFfmpeg(deps.ffmpegBin, buildEncodeArgs({ dir, fps: spec.meta.fps, outAbs: silent }), undefined, { isCancelled: deps.isCancelled });
    let result = silent;
    if (voiceoverAbs) {
      await deps.runFfmpeg(deps.ffmpegBin, buildVoiceoverArgs({ videoAbs: silent, audioAbs: voiceoverAbs, durationSec: frames / spec.meta.fps, outAbs: final }), undefined, { isCancelled: deps.isCancelled });
      result = final;
    }
    await fs.promises.mkdir(path.dirname(outAbs), { recursive: true });
    await fs.promises.copyFile(result, outAbs);
    deps.onProgress?.("encode", 1, 1);
    return { outAbs, frames, hasAudio: !!voiceoverAbs };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

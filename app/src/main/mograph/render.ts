/**
 * Rendering a spec for two purposes, both through a `StageDriver`:
 *   - the render check (measure + a few screenshots) behind the fix-pass loop;
 *   - the export: every frame as a PNG, then ffmpeg assembles the MP4 and mixes
 *     in the sound: the voiceover and the video clips, when there are any.
 *
 * Nothing here imports Electron: the stage and ffmpeg are passed in, so the
 * argv builders and the frame loop are tested with fakes.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { analyzeLayout, sampleTimes, screenshotTimes, type RenderReport } from "../../shared/mograph/check.js";
import { clipTiming } from "../../shared/mograph/clip.js";
import { liveSpans } from "../../shared/mograph/span.js";
import { outputSize } from "../../shared/mograph/output.js";
import type { RenderQuality } from "../../shared/mograph/post.js";
import { offElements, type MographSpec } from "../../shared/mograph/spec.js";
import type { MographAsset } from "../../shared/mograph/types.js";
import type { StageDriver } from "./stage-window.js";

export interface RenderCheck {
  report: RenderReport;
  /** PNG screenshots at `shotTimes`, when asked for. */
  shots: Buffer[];
  shotTimes: number[];
}

export async function renderCheck(stage: StageDriver, spec: MographSpec, assetBase: string, wantShots: boolean): Promise<RenderCheck> {
  const loaded = await stage.load(spec, assetBase);
  if (!loaded.ok) {
    const issues = loaded.errors.map((e) => `The renderer rejected the spec: ${e}`);
    return { report: { issues, times: [], findings: issues.map((text) => ({ code: "stage-error", ids: [], text })) }, shots: [], shotTimes: [] };
  }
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
  /** "draft": no bloom, half the particles (post.ts). Left out: everything. */
  quality?: RenderQuality;
}

/** Seek, render and save every frame of the video into `dir`. Returns the frame count. */
export async function recordFrames(stage: StageDriver, spec: MographSpec, assetBase: string, dir: string, opts: RecordOptions = {}): Promise<number> {
  const loaded = await stage.load(spec, assetBase, outputSize(spec), opts.quality);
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
  return (await captureFrames(stage, spec, assetBase, [timeMs]))[0];
}

/**
 * Frames of the video at `times` (ms) as PNG bytes, rendered exactly as the recorder renders them, with one load for
 * all of them. `signal`: checked before each frame (a Stop ends it with an error, never a short list).
 */
export async function captureFrames(stage: StageDriver, spec: MographSpec, assetBase: string, times: readonly number[], signal?: AbortSignal): Promise<Buffer[]> {
  const loaded = await stage.load(spec, assetBase, outputSize(spec));
  if (!loaded.ok) throw new Error(`The spec could not be rendered: ${loaded.errors.join("; ")}`);
  if (loaded.warnings.length) throw new Error(loaded.warnings.join(" "));
  const out: Buffer[] = [];
  for (const timeMs of times) {
    signal?.throwIfAborted();
    // The frame the video shows at that moment: time snapped down to a whole frame.
    const frame = Math.min(frameCount(spec) - 1, Math.max(0, Math.floor((timeMs * spec.meta.fps) / 1000 + 1e-6)));
    await stage.seek(frameTimeMs(spec, frame));
    out.push(await stage.screenshotPng());
  }
  return out;
}

/** PNG frames -> H.264 MP4. yuv420p for players everywhere; near-lossless quality. */
export function buildEncodeArgs(o: { dir: string; fps: number; outAbs: string }): string[] {
  return ["-y", "-framerate", String(o.fps), "-start_number", "0", "-i", path.join(o.dir, "f-%06d.png"), "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-pix_fmt", "yuv420p", "-r", String(o.fps), "-movflags", "+faststart", o.outAbs];
}

/** One sound in the video: the voiceover, or the sound of a video clip. */
export interface SoundTrack {
  abs: string;
  /** When it starts in the video. */
  startMs?: number;
  /** How far into the file it begins, and how long it is heard (in video time). Absent: all of it. */
  part?: { trimMs: number; playMs: number };
  speed?: number;
  volume?: number;
}

/** The sound of every video clip that has any, cut and timed like its picture (also where its folder or group is trimmed). */
export function clipSound(spec: MographSpec, assets: MographAsset[], abs: (rel: string) => string | null): SoundTrack[] {
  const off = offElements(spec);
  const spans = liveSpans(spec);
  return spec.elements.flatMap((el) => {
    const { start, trim, speed, volume } = clipTiming(el);
    if (el.type !== "video" || volume <= 0 || off.has(el.id) || !assets.some((a) => a.rel === el.src && a.hasAudio)) return [];
    const file = abs(el.src!);
    const { from, to } = spans.get(el.id)!;
    return file && to > from ? [{ abs: file, startMs: from, part: { trimMs: trim + (from - start) * speed, playMs: to - from }, speed, volume }] : [];
  });
}

function soundFilters(t: SoundTrack): string[] {
  const out: string[] = [];
  const speed = t.speed ?? 1;
  const sec = (ms: number): string => (ms / 1000).toFixed(3);
  if (t.part) out.push(`atrim=start=${sec(t.part.trimMs)}:duration=${sec(t.part.playMs * speed)}`, "asetpts=PTS-STARTPTS");
  // atempo goes down to half speed at a time; the pitch stays, as in the preview.
  for (let left = speed; left !== 1; ) {
    const step = Math.max(0.5, left);
    out.push(`atempo=${step}`);
    left /= step;
  }
  if (t.volume !== undefined && t.volume !== 1) out.push(`volume=${t.volume}`);
  if (t.startMs) out.push(`adelay=${Math.round(t.startMs)}:all=1`);
  return out;
}

/**
 * Add the sound to a finished video without touching the picture. It is padded
 * with silence or cut so the result is exactly as long as the video (`-t`),
 * never longer. Several sounds are mixed at their own loudness; the limiter
 * only acts where together they would be too loud to store.
 */
export function buildSoundArgs(o: { videoAbs: string; tracks: SoundTrack[]; durationSec: number; outAbs: string }): string[] {
  const chain = (i: number, filters: string[], out: string): string => `[${i + 1}:a]${filters.join(",")}[${out}]`;
  const graph =
    o.tracks.length === 1
      ? chain(0, [...soundFilters(o.tracks[0]), "apad"], "a")
      : [...o.tracks.map((t, i) => chain(i, [...soundFilters(t), "anull"], `s${i}`)), `${o.tracks.map((_, i) => `[s${i}]`).join("")}amix=inputs=${o.tracks.length}:duration=longest:normalize=0,alimiter=level=false,apad[a]`].join(";");
  const inputs = o.tracks.flatMap((t) => ["-i", t.abs]);
  return ["-y", "-i", o.videoAbs, ...inputs, "-filter_complex", graph, "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", o.durationSec.toFixed(3), "-movflags", "+faststart", o.outAbs];
}

export interface ExportDeps {
  ffmpegBin: string;
  runFfmpeg: (bin: string, argv: string[], emit?: (line: string) => void, opts?: { isCancelled?: () => boolean }) => Promise<void>;
  tempRoot?: string;
  isCancelled?: () => boolean;
  onProgress?: (phase: "frames" | "encode", done: number, total: number) => void;
  quality?: RenderQuality;
  /** The clock render time is measured with (tests pass their own). */
  now?: () => number;
}

export interface ExportResult {
  outAbs: string;
  frames: number;
  hasAudio: boolean;
  /** How long the whole export took, and how much of that went into drawing and capturing the frames. */
  renderMs: number;
  framesMs: number;
}

/** Also the prefix of the folder a video is converted in (register.ts), so the sweep below covers both. */
export const EXPORT_DIR_PREFIX = "cascade-mograph-";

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
export async function exportVideo(stage: StageDriver, spec: MographSpec, assetBase: string, outAbs: string, sound: SoundTrack[], deps: ExportDeps): Promise<ExportResult> {
  const dir = await fs.promises.mkdtemp(path.join(deps.tempRoot ?? os.tmpdir(), EXPORT_DIR_PREFIX));
  const silent = path.join(dir, "video.mp4");
  const final = path.join(dir, "final.mp4");
  const now = deps.now ?? Date.now;
  const began = now();
  try {
    const frames = await recordFrames(stage, spec, assetBase, dir, { isCancelled: deps.isCancelled, onFrame: (d, t) => deps.onProgress?.("frames", d, t), quality: deps.quality });
    const framesMs = now() - began;
    deps.onProgress?.("encode", 0, 1);
    await deps.runFfmpeg(deps.ffmpegBin, buildEncodeArgs({ dir, fps: spec.meta.fps, outAbs: silent }), undefined, { isCancelled: deps.isCancelled });
    let result = silent;
    if (sound.length) {
      await deps.runFfmpeg(deps.ffmpegBin, buildSoundArgs({ videoAbs: silent, tracks: sound, durationSec: frames / spec.meta.fps, outAbs: final }), undefined, { isCancelled: deps.isCancelled });
      result = final;
    }
    await fs.promises.mkdir(path.dirname(outAbs), { recursive: true });
    await fs.promises.copyFile(result, outAbs);
    deps.onProgress?.("encode", 1, 1);
    return { outAbs, frames, hasAudio: sound.length > 0, renderMs: now() - began, framesMs };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

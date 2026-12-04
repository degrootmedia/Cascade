/**
 * Adding a video file to a Mograph project. Every file is converted to one kind
 * of MP4, whatever it was: a phone's HEVC, a ProRes master and a screen
 * recording with an uneven frame rate all play in the stage, at an even frame
 * rate, with keyframes close together so that scrubbing and recording can jump
 * to any frame quickly.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { probeMedia, probeVideoSize, runFfmpeg } from "../ffmpeg.js";

export interface ClipInfo {
  width: number;
  height: number;
  durationMs: number;
  hasAudio: boolean;
}

export const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "webm", "mkv", "avi", "wmv", "mpg", "mpeg"];
export const isVideoFile = (file: string): boolean => VIDEO_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase());

/** A Mograph video is at most 10 minutes; this leaves room to pick a part of a longer recording. */
const MAX_MINUTES = 30;
/** Longest side kept. More than a 4K frame can never be seen. */
const MAX_SIDE = 3840;

export function buildClipArgs(srcAbs: string, outAbs: string): string[] {
  return [
    "-y", "-protocol_whitelist", "file", "-i", srcAbs,
    "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", `scale=w='min(iw,${MAX_SIDE})':h='min(ih,${MAX_SIDE})':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p`,
    "-fps_mode", "cfr", "-fpsmax", "60",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-g", "15", "-bf", "0",
    // The sound is made exactly as long as the picture, so the file's length is the picture's.
    "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-af", "apad", "-shortest",
    "-movflags", "+faststart", outAbs,
  ];
}

export async function convertClip(bin: string, srcAbs: string, outAbs: string, isCancelled?: () => boolean): Promise<ClipInfo> {
  const name = path.basename(srcAbs);
  if (!path.isAbsolute(srcAbs) || !fs.statSync(srcAbs).isFile()) throw new Error(`${name} is not a file.`);
  const [source, sourceSize] = await Promise.all([probeMedia(bin, srcAbs), probeVideoSize(bin, srcAbs)]);
  if (!sourceSize) throw new Error(`${name} has no video that can be read.`);
  if ((source.durationSec ?? 0) > MAX_MINUTES * 60) throw new Error(`${name} is longer than ${MAX_MINUTES} minutes. Cut out the part you need first.`);
  await runFfmpeg(bin, buildClipArgs(srcAbs, outAbs), undefined, { isCancelled });
  const [made, size] = await Promise.all([probeMedia(bin, outAbs), probeVideoSize(bin, outAbs)]);
  if (!size || !made.durationSec) throw new Error(`${name} could not be converted.`);
  return { ...size, durationMs: Math.round(made.durationSec * 1000), hasAudio: made.hasAudio };
}

/** The picture at one moment of a clip, as a PNG file. */
export const buildStillArgs = (clipAbs: string, atMs: number, outAbs: string): string[] => ["-y", "-ss", (Math.max(0, atMs) / 1000).toFixed(3), "-i", clipAbs, "-frames:v", "1", outAbs];

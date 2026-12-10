/**
 * Clips wired straight from a video node into a video prompt's reference
 * sockets (no saved reference), and their 720p working copies.
 *
 * A wired clip uploads at its own size. With the generating node's
 * "Downsample reference video to 720p" ticked, each one over 720p is
 * transcoded to a working file, and that file is uploaded in its place for
 * that submission. Nothing is shrunk unless the tick is on.
 *
 * The working file is not a reference and is kept outside the production (the
 * system temp folder), so Fetch, the media registry and References never see
 * it. It is named from the take's path, size and modified time: the same take
 * is transcoded once, a file that changed is transcoded again.
 *
 * Pure node apart from the injected probe and transcode (main wires ffmpeg;
 * tests fake them).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WiredClip } from "../shared/ipc.js";
import { VIDEO_REF_MAX_HEIGHT } from "./video-ref.js";

/** A wired clip (`wiredClips` in shared/ipc/graph.ts lists a node's) with its
 *  measured height (null when it cannot be read). */
export interface ProbedWiredClip extends WiredClip {
  height: number | null;
}

/** Measure each wired clip. A file that cannot be read keeps height null: it
 *  is never called oversize and never shrunk. */
export async function probeWiredClips(
  clips: WiredClip[],
  abs: (relPath: string) => string,
  probe: (absPath: string) => Promise<{ width: number; height: number } | null>
): Promise<ProbedWiredClip[]> {
  const out: ProbedWiredClip[] = [];
  for (const clip of clips) {
    let height: number | null = null;
    try {
      const size = await probe(abs(clip.relPath));
      height = size ? size.height : null;
    } catch {
      height = null;
    }
    out.push({ ...clip, height });
  }
  return out;
}

/** The working file's name for one take: it changes when the take's file does. */
export function clip720pFileName(absSrc: string, size: number, mtimeMs: number): string {
  const key = `${path.resolve(absSrc)}\n${size}\n${Math.round(mtimeMs)}`;
  return `clip-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 24)}-720p.mp4`;
}

export interface WiredClip720Deps {
  /** Folder the working files are kept in (created on first use). */
  dir: string;
  abs: (relPath: string) => string;
  probe: (absPath: string) => Promise<{ width: number; height: number } | null>;
  /** Write a 720p MP4 of `absSrc` to `absDest` (an `.mp4` path); throws on failure. */
  transcode: (absSrc: string, absDest: string) => Promise<void>;
}

/**
 * The 720p working file for every wired clip over 720p: take path → the
 * file to upload in its place. A clip at or under 720p, or one that cannot be
 * measured, is left out and uploads as it is (the proven-oversize rule the
 * reference downsample uses). A failed transcode throws: with the tick on,
 * nothing is submitted rather than uploaded at full size against it.
 */
export async function wiredClips720p(clips: WiredClip[], deps: WiredClip720Deps): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const probed = await probeWiredClips(clips, deps.abs, deps.probe);
  for (const clip of probed) {
    if (out.has(clip.relPath) || clip.height === null || clip.height <= VIDEO_REF_MAX_HEIGHT) continue;
    const src = deps.abs(clip.relPath);
    const stat = fs.statSync(src);
    const dest = path.join(deps.dir, clip720pFileName(src, stat.size, stat.mtimeMs));
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(deps.dir, { recursive: true });
      // Written under another name and renamed when whole: a file at `dest`
      // is always a finished transcode, also after a crash or a second job.
      const part = path.join(deps.dir, `part-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`);
      try {
        await deps.transcode(src, part);
        fs.renameSync(part, dest);
      } catch (e) {
        try { fs.unlinkSync(part); } catch { /* nothing was written */ }
        throw e;
      }
    }
    out.set(clip.relPath, dest);
  }
  return out;
}

/**
 * After a failed submission with the tick off: the wired clips proven over
 * 720p, for the log line that names the tick. None while this job is still
 * pending (it belongs to Fetch), and none on the OpenArt CLI, which carries
 * no video reference at any size.
 */
export function oversizeWiredClips(args: { clips: ProbedWiredClip[]; hasPending: boolean; providerId: string }): ProbedWiredClip[] {
  if (args.hasPending || args.providerId === "openart-cli") return [];
  return args.clips.filter((c) => c.height !== null && c.height > VIDEO_REF_MAX_HEIGHT);
}

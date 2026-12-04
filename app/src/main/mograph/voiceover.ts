/**
 * AI voiceover from the spec's narration, through ElevenLabs.
 *
 * Each narration cue is spoken as its own clip, then ffmpeg lays the clips on
 * one track at their cue times, so the words land where the spec says. The key
 * is passed in by the caller (it lives in the OS keychain, see settings.ts) and
 * never leaves this function except in the request header; error text is built
 * from the HTTP status, never from the request.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { MographSpec } from "../../shared/mograph/spec.js";
import { replaceFile } from "../replace-file.js";
import type { TtsVoice } from "../../shared/mograph/types.js";

let API = "https://api.elevenlabs.io";

/**
 * Point the voice requests at a local stand-in (scripts/mograph-verify.mjs).
 * Only a loopback address is accepted, so nothing can make the app send a real
 * key anywhere but ElevenLabs; the caller also limits this to unpackaged builds.
 */
export function overrideTtsEndpoint(url: string): void {
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") throw new Error("The voice endpoint override only accepts a loopback address.");
  API = url.replace(/\/+$/, "");
}
export const TTS_MODEL = "eleven_multilingual_v2";
export const MAX_NARRATION_CHARS = 5000;

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

function httpError(status: number, what: string): Error {
  if (status === 401) return new Error("ElevenLabs rejected the API key. Check it in the voiceover settings.");
  if (status === 402 || status === 429) return new Error("ElevenLabs refused the request: the account is out of credits or is being rate-limited. Try again later.");
  return new Error(`ElevenLabs could not ${what} (HTTP ${status}).`);
}

export async function listVoices(apiKey: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<TtsVoice[]> {
  const res = await fetchImpl(`${API}/v1/voices`, { method: "GET", headers: { "xi-api-key": apiKey }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw httpError(res.status, "list voices");
  const body = (await res.json()) as { voices?: Array<{ voice_id?: unknown; name?: unknown }> };
  return (body.voices ?? [])
    .filter((v): v is { voice_id: string; name: string } => typeof v.voice_id === "string" && typeof v.name === "string")
    .map((v) => ({ id: v.voice_id, name: v.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function speak(apiKey: string, voiceId: string, text: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<Buffer> {
  if (!/^[A-Za-z0-9]{8,64}$/.test(voiceId)) throw new Error("That voice id is not valid.");
  const res = await fetchImpl(`${API}/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: TTS_MODEL }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw httpError(res.status, "generate the voiceover");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < 200) throw new Error("ElevenLabs returned an empty audio file.");
  return bytes;
}

/** The cues to speak, in order, trimmed. */
export function narrationCues(spec: MographSpec): Array<{ t: number; text: string }> {
  return [...(spec.narration ?? [])].map((n) => ({ t: n.t, text: n.text.trim() })).filter((n) => n.text).sort((a, b) => a.t - b.t);
}

/** Clips placed at their cue times and mixed to one AAC track as long as the video. */
export function buildNarrationMixArgs(o: { clips: Array<{ abs: string; atMs: number }>; durationSec: number; outAbs: string }): string[] {
  const inputs = o.clips.flatMap((c) => ["-i", c.abs]);
  const delayed = o.clips.map((c, i) => `[${i}:a]aresample=44100,adelay=${Math.round(c.atMs)}:all=1[a${i}]`);
  const mix = `${o.clips.map((_, i) => `[a${i}]`).join("")}amix=inputs=${o.clips.length}:normalize=0:dropout_transition=0,apad[out]`;
  return ["-y", ...inputs, "-filter_complex", [...delayed, mix].join(";"), "-map", "[out]", "-c:a", "aac", "-b:a", "192k", "-t", o.durationSec.toFixed(3), o.outAbs];
}

export interface VoiceoverDeps {
  apiKey: string;
  ffmpegBin: string;
  runFfmpeg: (bin: string, argv: string[]) => Promise<void>;
  probeDurationSec: (abs: string) => Promise<number | null>;
  fetchImpl?: FetchLike;
  tempRoot?: string;
}

export interface VoiceoverResult {
  /** Characters sent to ElevenLabs (what it bills by). */
  characters: number;
  /** Plain-language timing problems, e.g. a cue still speaking when the next one starts. */
  warnings: string[];
  text: string;
}

/** Speak every cue and write the mixed track to `outAbs` (.m4a). */
export async function generateVoiceover(spec: MographSpec, voiceId: string, outAbs: string, deps: VoiceoverDeps): Promise<VoiceoverResult> {
  const cues = narrationCues(spec);
  if (cues.length === 0) throw new Error("This video has no narration yet. Ask the Mograph Assistant to write narration, then generate the voiceover.");
  const characters = cues.reduce((n, c) => n + c.text.length, 0);
  if (characters > MAX_NARRATION_CHARS) throw new Error(`The narration is ${characters} characters; the limit for one voiceover is ${MAX_NARRATION_CHARS}.`);
  const dir = await fs.promises.mkdtemp(path.join(deps.tempRoot ?? os.tmpdir(), "cascade-mograph-vo-"));
  try {
    const clips: Array<{ abs: string; atMs: number; durMs: number }> = [];
    for (let i = 0; i < cues.length; i++) {
      const abs = path.join(dir, `cue-${i}.mp3`);
      await fs.promises.writeFile(abs, await speak(deps.apiKey, voiceId, cues[i].text, deps.fetchImpl));
      const sec = await deps.probeDurationSec(abs);
      clips.push({ abs, atMs: cues[i].t, durMs: Math.round((sec ?? 0) * 1000) });
    }
    const warnings: string[] = [];
    clips.forEach((c, i) => {
      const end = c.atMs + c.durMs;
      const next = clips[i + 1];
      const secs = (ms: number) => (ms / 1000).toFixed(1);
      if (next && end > next.atMs + 50) warnings.push(`Narration line ${i + 1} is still speaking for ${secs(end - next.atMs)} s when line ${i + 2} starts. Move line ${i + 2} later or shorten line ${i + 1}.`);
      if (!next && end > spec.meta.durationMs + 50) warnings.push(`The last narration line runs ${secs(end - spec.meta.durationMs)} s past the end of the video and is cut off. Make the video longer or the line shorter.`);
    });
    // Mixed beside the clips, then moved into place in one step: the voiceover
    // the video already has is only replaced by a complete new one.
    const mixed = path.join(dir, "voiceover.m4a");
    await deps.runFfmpeg(deps.ffmpegBin, buildNarrationMixArgs({ clips, durationSec: spec.meta.durationMs / 1000, outAbs: mixed }));
    await fs.promises.mkdir(path.dirname(outAbs), { recursive: true });
    const staged = `${outAbs}.part`;
    try {
      await fs.promises.copyFile(mixed, staged);
      replaceFile(staged, outAbs);
    } finally {
      await fs.promises.rm(staged, { force: true }).catch(() => undefined);
    }
    return { characters, warnings, text: cues.map((c) => c.text).join("\n") };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

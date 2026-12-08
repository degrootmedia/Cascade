/**
 * The refinement panel's words and figures, kept pure so the tests read them without a page: what a cap is called,
 * how time and money read, what the Start button approves, where a loop's pictures are served, and how a candidate's
 * score compares with the best.
 */
import { DEFAULT_LIMITS, LIMIT_RANGES } from "../../../../shared/refine/limits.js";
import type { Model3dAsk } from "../../../../shared/model3d.js";
import type { Candidate, RefineBackendKind, RefineGoalPicture, RefineLimits, RefineLoop } from "../../../../shared/refine/types.js";
import { formatTokens, formatUsd } from "../../../../shared/usage.js";

/** The numbers of a loop's limits, as the setup lists them. */
export type NumberLimit = keyof typeof LIMIT_RANGES;

/** Each number the user sets before Start, in the order the setup shows them, with what it means. */
export const LIMIT_FIELDS: ReadonlyArray<{ key: NumberLimit; label: string; hint: string }> = [
  { key: "maxPasses", label: "Passes", hint: "Revisions the loop may make. Judging the starting point is not a pass." },
  { key: "maxMinutes", label: "Time (minutes)", hint: "All passes together, resumes included." },
  { key: "maxUsd", label: "Money (US$)", hint: "Model money, reported by the provider or estimated from list prices." },
  { key: "maxTokens", label: "Tokens", hint: "In and out, every model call (builder and judge). This limit always applies, even when no price is known." },
  { key: "maxToolCalls", label: "Tool calls", hint: "Every call to the suite's tools, the loop's own included." },
  { key: "maxPaidJobs", label: "Paid jobs", hint: "Tripo jobs, Blender's paid generators, Mograph art images: no provider reports their cost, so they are counted. 0: none." },
  { key: "targetScore", label: "Target score (of 10)", hint: "Stop when the best passes every check and scores at least this." },
  { key: "minImprovement", label: "Least improvement that counts", hint: "In points of 10: a smaller gain is no meaningful improvement." },
  { key: "maxAttemptsPerUnit", label: "Corrections per part", hint: "Corrections one part (a model part, an object, a shot) may get before the loop stops and says why." },
  { key: "maxSameFailures", label: "Same failure in a row", hint: "The same kind of failure (a tool, the renderer, the Blender link, the judge) this many times in a row stops the loop." },
];

/** Money, as the panel shows it: "$0.00" for nothing, cents otherwise (fractions of a cent below one cent). */
export const usd = (n: number): string => (n <= 0 ? "$0.00" : formatUsd(n));

/** Elapsed time: "4:05", "1:02:09". */
export function clockWords(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What the Start button approves, in its own words: "Start: 3 passes, up to $2.00". */
export const startLabel = (l: Pick<RefineLimits, "maxPasses" | "maxUsd">): string => `Start: ${plural(l.maxPasses, "pass", "passes")}, up to ${usd(l.maxUsd)}`;

/** The rest of what Start approves, for its tooltip. */
export const startDetail = (l: RefineLimits): string =>
  `At most ${plural(l.maxPasses, "pass", "passes")}, ${l.maxMinutes} min, ${usd(l.maxUsd)}, ${formatTokens(l.maxTokens)} tokens, ${plural(l.maxToolCalls, "tool call")} and ${plural(l.maxPaidJobs, "paid job")}.`;

/**
 * A picture of a loop, as the page loads it: a production file at `refine/<loop>/<file>`, served by the production's
 * own `cascade-media` host. `thumb`: the small JPEG the protocol makes for lists.
 */
export function refinePictureUrl(productionId: string, loopId: string, file: string, thumb = false): string {
  return `cascade-media://${productionId}/${encodeURIComponent(`refine/${loopId}/${file}`)}${thumb ? "?thumb=1" : ""}`;
}

/** A unit's name in the loop ("*": the whole subject). */
export const unitWords = (loop: Pick<RefineLoop, "units">, id: string): string => (id === "*" ? "the whole subject" : (loop.units.find((u) => u.id === id)?.label ?? id));

/** A candidate's name in the history: "Starting point", "Pass 2". */
export const candidateTitle = (c: Pick<Candidate, "id" | "pass">): string => (c.id === "c0" || c.pass === 0 ? "Starting point" : `Pass ${c.pass}`);

/** A score: "7.4". */
export const scoreWords = (n: number): string => n.toFixed(1);

/**
 * A candidate's score and its change against the best it was compared with: the best's score from the same judge call
 * when there was one (what the promotion rule compares), else the best's own score.
 */
export function scoreChange(loop: Pick<RefineLoop, "candidates" | "bestId">, c: Candidate): { score: number | null; delta: number | null } {
  const score = c.evaluation?.score ?? null;
  if (score === null || c.id === "c0") return { score, delta: null };
  const incumbent = c.evaluation?.incumbentScore;
  const best = loop.candidates.find((x) => x.id === loop.bestId);
  const base = typeof incumbent === "number" ? incumbent : best && best.id !== c.id ? (best.evaluation?.score ?? null) : null;
  return { score, delta: base === null ? null : Math.round((score - base) * 100) / 100 };
}

/** "+0.60", "-1.20", "±0.00". */
export const deltaWords = (d: number): string => (d > 0 ? `+${d.toFixed(2)}` : d < 0 ? `-${Math.abs(d).toFixed(2)}` : "±0.00");

/** What the newest candidate's checks came to: "12 passed, 2 failed". */
export function checksWords(c: Candidate): string | null {
  const checks = c.evaluation?.checks;
  if (!checks?.length) return null;
  const failed = checks.filter((k) => !k.pass).length;
  return `${checks.length - failed} passed, ${failed} failed`;
}

/** Which cap binds first if every pass runs, in a sentence. */
export function bindingWords(binding: "passes" | "money" | "tokens", l: RefineLimits): string {
  if (binding === "money") return `The money limit (${usd(l.maxUsd)}) is likely to stop it before every pass runs.`;
  if (binding === "tokens") return `The token limit (${formatTokens(l.maxTokens)}) is likely to stop it before every pass runs.`;
  return `All ${plural(l.maxPasses, "pass", "passes")} fit within the money and token limits.`;
}

/** The brief the setup opens with when nothing better is known (the suites' agents pre-fill a real one). */
export function defaultBrief(backend: RefineBackendKind, label: string): string {
  if (backend === "forma") return `Improve the model “${label}”: keep its size and proportions, fix what looks wrong or unfinished, and keep every part a closed, valid solid.`;
  if (backend === "blender") return "Improve the open Blender scene: keep what is already right, fix what looks wrong or unfinished, and keep every object clean (no loose geometry, scale applied).";
  return `Improve the video “${label}”: keep its length, words and storyboard, and fix anything that is hard to read, off frame, or does not move well.`;
}

/**
 * A Forma model's brief from what was asked for it in the 3D chat (2026-12-08): each message on its own line, its @
 * tags as written, then the size line (no "keep its proportions": the goal decides those). Null when nothing was kept.
 */
export function askedBrief(asked: readonly Model3dAsk[], label: string): string | null {
  const lines = asked.map((a) => a.text.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!lines.length) return null;
  return ["Match what was asked in the 3D chat:", ...lines.map((l) => `- ${l}`), `Keep the model “${label}” at its size, fix what looks wrong or unfinished, and keep every part a closed, valid solid.`].join("\n");
}

/** The pictures attached to what was asked (its tagged references are in the brief's words), each once. */
export function askedPictures(asked: readonly Model3dAsk[]): RefineGoalPicture[] {
  const seen = new Set<string>();
  return asked.flatMap((a) => a.pictures).filter((p) => !!p.path && !seen.has(p.path) && !!seen.add(p.path));
}

/** One goal picture's identity: its file, or the reference it names. */
export const goalKey = (p: RefineGoalPicture): string => (p.path ? `path:${p.path}` : `ref:${p.name.trim().toLowerCase()}`);

/**
 * Whether a production reference can be a goal picture: its picture is a PNG, JPEG or WebP, as main sends it (an audio
 * reference has none; a GIF is refused at Start). A video's picture is its still.
 */
export const goalReference = (r: { artwork: string; media?: "video" | "audio" }): boolean =>
  !!r.artwork && r.media !== "audio" && (/^data:image\/(?:png|jpeg|webp)[;,]/i.test(r.artwork) || /\.(?:png|jpe?g|webp)(?:[?#]|$)/i.test(r.artwork));

/** What Accept's "replace" overwrites, on its button. */
export const REPLACE_WORDS: Record<RefineBackendKind, string> = {
  forma: "Replace the gallery model…",
  blender: "Save over the original .blend…",
  mograph: "Replace the video…",
};

/** The limits as the setup's fields hold them (text, so a number can be typed through). */
export const limitText = (l: RefineLimits): Record<NumberLimit, string> =>
  Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, String(l[f.key])])) as Record<NumberLimit, string>;

/** The limits a field set gives, and the fields that are not usable (out of range or not a number), with why. */
export function readLimits(text: Record<NumberLimit, string>, choices: Pick<RefineLimits, "approval" | "onWorse" | "allowDestructive">): { limits: RefineLimits; problems: Partial<Record<NumberLimit, string>> } {
  const limits: RefineLimits = { ...DEFAULT_LIMITS, ...choices };
  const problems: Partial<Record<NumberLimit, string>> = {};
  for (const f of LIMIT_FIELDS) {
    const r = LIMIT_RANGES[f.key];
    const raw = text[f.key]?.trim() ?? "";
    const v = Number(raw);
    if (!raw || !Number.isFinite(v) || v < r.min || v > r.max) {
      problems[f.key] = `${f.label}: between ${r.min.toLocaleString("en-US")} and ${r.max.toLocaleString("en-US")}.`;
      continue;
    }
    limits[f.key] = v;
  }
  return { limits, problems };
}

/** What went wrong, without Electron's wrapping of an IPC error. */
export const errorWords = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** A date and time, short. */
export const whenWords = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

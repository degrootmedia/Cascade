/**
 * Seedance 2.5 drafts - the one home for "is this a draft, how long can it
 * still be upgraded, and what does its upgrade send". Main (submit, landing)
 * and the renderer (labels, the mark on a preview, the Upgrade panel) both
 * read this so the two cannot drift.
 *
 * A draft is the ordinary Seedance 2.5 model sent with `draft:true` through
 * the Higgsfield CLI. It comes back at 480p, and for seven days the provider
 * can finalize it as the same shot at a higher resolution: the draft's own
 * request sent again with `draft_job_id` and without `draft`. A plain 480p
 * generation is not a draft and can never be finalized, which is why Cascade
 * sends every Seedance 2.5 480p job as a draft (`submitsAsDraft`).
 */
import type { DraftMediaInput, DraftSubmission, GraphGenItem, Production, ProductionShot, TakeDraft } from "./ipc.js";
import { DRAFT_RESOLUTION, isSeedance25Model, effectiveTimeline } from "./ipc.js";
import { mediaPathForId } from "./media-registry.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** How long after a draft was made the provider still finalizes it. Higgsfield
 *  documents seven days and returns no expiry of its own (`generate get`,
 *  read 2026-12-11), so the end is counted from the job's `created_at`. */
export const DRAFT_UPGRADE_WINDOW_MS = 7 * DAY_MS;

/** The oldest Higgsfield CLI that can finalize a draft. 1.1.25 refuses the
 *  request itself: `Unsupported validation rule for seedance_2_5:
 *  !params.draft || params.draft_job_id == null`. */
export const DRAFT_FINALIZE_MIN_CLI = "1.2.3";

/** The resolutions a draft has been seen to finalize at, by a real job whose
 *  file was measured. A resolution is offered as "finalize the same take"
 *  only when it is here AND the model lists it AND the provider prices it for
 *  that draft (`finalizeResolutions`). The price check alone proves nothing:
 *  it also prices 720p, and a draft id that does not exist.
 *  1080p: draft c1bf1b9d, final a95bb5fe, 1920x1080 (2026-12-11).
 *  4k: draft af5b88bf, final 2a280123, 3840x2160 (2026-12-11). */
export const PROVEN_FINALIZE_RESOLUTIONS: readonly string[] = ["1080p", "4k"];

const HIGGSFIELD_CLI_PREFIX = "higgsfield-cli:";

const sameResolution = (a: string | undefined, b: string): boolean =>
  String(a ?? "").replace(/\s+/g, "").toLowerCase() === b.toLowerCase();

/** Whether a model id (as the pickers and takes carry it, with its provider
 *  in front) is Seedance 2.5 on the Higgsfield CLI: the one model with a
 *  draft that can be upgraded. */
export function isDraftCapableModel(model: string): boolean {
  return typeof model === "string" && model.startsWith(HIGGSFIELD_CLI_PREFIX) && isSeedance25Model(model);
}

/** The rule, in one place: Seedance 2.5 on the Higgsfield CLI at 480p is sent
 *  as a draft. There is no way around it and no switch. */
export function submitsAsDraft(model: string, resolution: string | undefined): boolean {
  return isDraftCapableModel(model) && sameResolution(resolution, DRAFT_RESOLUTION);
}

/** What a resolution choice is called in a picker: "480p Draft" where picking
 *  it makes a draft, the plain value everywhere else. */
export function resolutionLabel(model: string, resolution: string): string {
  return submitsAsDraft(model, resolution) ? `${resolution} Draft` : resolution;
}

/** The resolutions a draft can be finalized at, out of the ones its model
 *  lists (spelled as the model spells them). */
export function finalizeResolutions(modelResolutions: string[]): string[] {
  return modelResolutions.filter((r) => PROVEN_FINALIZE_RESOLUTIONS.some((p) => sameResolution(r, p)));
}

/** The resolutions that can only be had as a new generation: every listed
 *  one that is not the draft's own and cannot be finalized (all of them once
 *  the draft's window has ended). */
export function regenerateResolutions(modelResolutions: string[], expired: boolean): string[] {
  const finals = expired ? [] : finalizeResolutions(modelResolutions);
  return modelResolutions.filter((r) => !sameResolution(r, DRAFT_RESOLUTION) && !finals.includes(r));
}

/** A resolution as people say it: "4k" is "4K", the rest as given. */
export function resolutionName(resolution: string): string {
  return /^\d+k$/i.test(resolution.trim()) ? resolution.trim().toUpperCase() : resolution.trim();
}

/** A measured picture size as a resolution name: 854x480 is "480p",
 *  3840x2160 is "4K". */
export function sizeName(size: { width: number; height: number } | undefined): string | undefined {
  if (!size || !(size.width > 0) || !(size.height > 0)) return undefined;
  const short = Math.min(size.width, size.height);
  if (short >= 2160) return "4K";
  return `${short}p`;
}

/** When a draft made at `createdAt` can no longer be finalized. The
 *  provider's own expiry wins when it ever sends one. */
export function draftExpiresAt(createdAt: string, providerExpiry?: string): string {
  const own = providerExpiry ? Date.parse(providerExpiry) : NaN;
  if (Number.isFinite(own)) return new Date(own).toISOString();
  const made = Date.parse(createdAt);
  return new Date((Number.isFinite(made) ? made : Date.now()) + DRAFT_UPGRADE_WINDOW_MS).toISOString();
}

/** Whether a draft's upgrade window has ended. An end that cannot be read
 *  counts as ended, here as in `draftCountdown`: nothing is paid for on a
 *  guess, and every surface agrees. */
export function draftExpired(expiresAt: string, now: number): boolean {
  const end = Date.parse(expiresAt);
  return !Number.isFinite(end) || now >= end;
}

/** The draft data of a take, or undefined when it is not a draft. A take from
 *  before 2026-12-11 carries only the job id: its window counts from when the
 *  clip was recorded and it has no copy of what was sent. */
export function takeDraft(item: GraphGenItem | undefined): TakeDraft | undefined {
  if (!item) return undefined;
  if (item.draft) return item.draft;
  if (!item.draftJobId) return undefined;
  return { provider: "higgsfield-cli", jobId: item.draftJobId, createdAt: item.at, expiresAt: draftExpiresAt(item.at) };
}

/** The draft kept under a final ("Original 480p draft"), when it has one. */
export function originalDraftOf(item: GraphGenItem | undefined): GraphGenItem | undefined {
  return item?.fromDraft ? item.versions?.find((v) => v.path === item.fromDraft!.path) : undefined;
}

/** The final kept under a draft that was put back, when it has one. */
export function finalOfDraft(item: GraphGenItem | undefined): GraphGenItem | undefined {
  const replaced = takeDraft(item)?.replacedBy;
  return replaced ? item?.versions?.find((v) => v.path === replaced.path) : undefined;
}

export interface DraftCountdown {
  expired: boolean;
  msLeft: number;
  /** For the bar on a preview: "6d left", "7h left", "Upgrade expired". */
  label: string;
  /** For a small thumbnail: "6d", "7h", "expired". */
  short: string;
  /** For the panel: "Expires in 6d 4h". */
  detail: string;
  /** For a hover: "480p draft — 6 days left to upgrade." */
  tooltip: string;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How long a draft can still be upgraded, in the words every surface shows.
 *  More than a day left counts whole days; the last day counts hours (never
 *  "0h": the last hour reads "1h left"); after the end it says so. */
export function draftCountdown(expiresAt: string, now: number): DraftCountdown {
  const end = Date.parse(expiresAt);
  const msLeft = Number.isFinite(end) ? end - now : 0;
  if (msLeft <= 0) {
    return {
      expired: true, msLeft: 0, label: "Upgrade expired", short: "expired",
      detail: "The upgrade window has ended.", tooltip: "480p draft — the upgrade window has ended.",
    };
  }
  if (msLeft > DAY_MS) {
    const days = Math.floor(msLeft / DAY_MS);
    const hours = Math.floor((msLeft % DAY_MS) / HOUR_MS);
    return {
      expired: false, msLeft, label: `${days}d left`, short: `${days}d`,
      detail: `Expires in ${days}d${hours ? ` ${hours}h` : ""}`,
      tooltip: `480p draft — ${plural(days, "day")} left to upgrade.`,
    };
  }
  const hours = Math.max(1, Math.ceil(msLeft / HOUR_MS));
  const wholeHours = Math.floor(msLeft / HOUR_MS);
  const minutes = Math.max(1, Math.floor((msLeft % HOUR_MS) / 60_000));
  return {
    expired: false, msLeft, label: `${hours}h left`, short: `${hours}h`,
    detail: wholeHours ? `Expires in ${wholeHours}h ${minutes}m` : `Expires in ${minutes} min`,
    tooltip: `480p draft — ${plural(hours, "hour")} left to upgrade.`,
  };
}

// ---- what an upgrade sends -------------------------------------------------

/** The CLI flags that carry a reference (a file path when first sent, the
 *  provider's upload id when sent again). */
const MEDIA_FLAGS = new Set([
  "--image-references", "--video-references", "--audio-references",
  "--start-image", "--end-image", "--image", "--video", "--audio",
]);

/** A flag's parameter name: `--draft-job-id` and `--draft_job_id` are both
 *  `draft_job_id` (the CLI takes either spelling). */
const flagParam = (flag: string): string => flag.replace(/^--/, "").replace(/-/g, "_").toLowerCase();

/** Take the copy of a draft's request out of the arguments it was sent with
 *  (`[model, --flag, value, ...]`, as handed to `generate create`). Returns
 *  null when the arguments are not flag and value pairs: the draft is then
 *  recorded without a copy and upgraded from the provider's record. */
export function draftSubmissionFromArgs(argv: string[]): DraftSubmission | null {
  const [model, ...rest] = argv;
  if (!model || rest.length % 2 !== 0) return null;
  const args: string[] = [];
  const media: DraftMediaInput[] = [];
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    if (!flag.startsWith("--")) return null;
    if (MEDIA_FLAGS.has(flag)) media.push({ flag });
    else args.push(flag, rest[i + 1]);
  }
  return { model, args, media };
}

/** The arguments of a job made from a draft's request. With `draftJobId` it
 *  is the upgrade: the same request, `draft` left out, the final resolution,
 *  and the draft named. Without it, it is a new generation of the same
 *  request at another resolution. The references ride as the uploads the
 *  provider already holds, so nothing is read from the project again. */
export function buildFromDraftArgs(sub: DraftSubmission, opts: { resolution: string; draftJobId?: string }): string[] {
  const out: string[] = [sub.model];
  let resolutionSent = false;
  for (let i = 0; i + 1 < sub.args.length; i += 2) {
    const flag = sub.args[i];
    const param = flagParam(flag);
    if (param === "draft" || param === "draft_job_id") continue;
    if (param === "resolution") {
      out.push(flag, opts.resolution);
      resolutionSent = true;
      continue;
    }
    out.push(flag, sub.args[i + 1]);
  }
  if (!resolutionSent) out.push("--resolution", opts.resolution);
  if (opts.draftJobId) out.push("--draft_job_id", opts.draftJobId);
  for (const m of sub.media) {
    if (!m.uploadId) throw new Error("A reference of this draft has no upload at Higgsfield on record.");
    out.push(m.flag, m.uploadId);
  }
  return out;
}

type MediaClass = "image" | "video" | "audio" | "start" | "end";

function flagClass(flag: string): MediaClass {
  if (flag === "--start-image") return "start";
  if (flag === "--end-image") return "end";
  if (flag.includes("video")) return "video";
  if (flag.includes("audio")) return "audio";
  return "image";
}

function roleClass(role: string): MediaClass {
  const r = role.toLowerCase();
  if (/start|first/.test(r)) return "start";
  if (/end|last/.test(r)) return "end";
  if (r.includes("video")) return "video";
  if (r.includes("audio")) return "audio";
  return "image";
}

/** Give each reference of a draft the upload the provider recorded for it
 *  (`params.medias` of the job: `{role, data:{id}}`, in the order sent). Each
 *  reference takes the next upload of its own kind; references left over take
 *  the uploads left over, in order. Returns null when the provider's record
 *  does not hold as many uploads as were sent: nothing is guessed. */
export function matchDraftUploads(media: DraftMediaInput[], uploads: { role: string; id: string }[]): DraftMediaInput[] | null {
  if (media.length !== uploads.length) return null;
  const left = uploads.map((u) => ({ ...u, used: false }));
  const out: DraftMediaInput[] = media.map((m) => {
    const hit = left.find((u) => !u.used && roleClass(u.role) === flagClass(m.flag));
    if (hit) hit.used = true;
    return hit ? { flag: m.flag, uploadId: hit.id } : { flag: m.flag };
  });
  for (const m of out) {
    if (m.uploadId) continue;
    const next = left.find((u) => !u.used);
    if (!next) return null;
    next.used = true;
    m.uploadId = next.id;
  }
  return out;
}

/** A draft's request rebuilt from the provider's own record of the job, for a
 *  draft that has no copy of what Cascade sent. Only what the record states
 *  is used. */
export function draftSubmissionFromRecord(model: string, params: Record<string, unknown>, uploads: { role: string; id: string }[]): DraftSubmission | null {
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  if (!model || !prompt) return null;
  const args: string[] = ["--prompt", prompt];
  if (uploads.length) args.push("--mode", "omni_reference");
  if (Number(params.duration) > 0) args.push("--duration", String(Math.round(Number(params.duration))));
  if (typeof params.aspect_ratio === "string" && params.aspect_ratio) args.push("--aspect_ratio", params.aspect_ratio);
  if (typeof params.generate_audio === "boolean") args.push("--generate_audio", String(params.generate_audio));
  const media: DraftMediaInput[] = uploads.map((u) => {
    const kind = roleClass(u.role);
    const flag = kind === "start" ? "--start-image" : kind === "end" ? "--end-image" : kind === "video" ? "--video-references" : kind === "audio" ? "--audio-references" : "--image-references";
    return { flag, uploadId: u.id };
  });
  return { model, args, media };
}

/** Whether a CLI's `version` line names a version at or above `min`
 *  (`higgsfield 1.2.3 (4cdf...) built ...`). An unreadable line is "no". */
export function cliVersionAtLeast(versionLine: string | undefined, min: string): boolean {
  const m = String(versionLine ?? "").match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const have = [Number(m[1]), Number(m[2]), Number(m[3])];
  const want = min.split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    if (have[i] !== (want[i] ?? 0)) return have[i] > (want[i] ?? 0);
  }
  return true;
}

// ---- where the drafts are --------------------------------------------------

/** Names one take wherever it lives: on a shot's video node or in-betweener
 *  block, or on a sequence canvas's video node. `rel` is the take's file. */
export interface TakeRef {
  shotId?: string;
  sequenceId?: string;
  nodeId?: string;
  blockId?: string;
  rel: string;
}

export interface DraftTakeHit {
  item: GraphGenItem;
  draft: TakeDraft;
  ref: TakeRef;
  /** "Shot 0200", or the sequence's name: for lists the user reads. */
  where: string;
}

/** Every take that is a draft now, by its file. A surface that only knows a
 *  path (the storyboard's clip, a timeline strip) finds its draft here. The
 *  draft kept under a final is not in it: that take is no longer a draft. */
export function draftTakeIndex(p: Production): Map<string, DraftTakeHit> {
  const out = new Map<string, DraftTakeHit>();
  const scan = (owner: { shotId?: string; sequenceId?: string }, g: ProductionShot | undefined, where: string): void => {
    const add = (item: GraphGenItem, part: { nodeId?: string; blockId?: string }): void => {
      const draft = takeDraft(item);
      if (draft && !out.has(item.path)) out.set(item.path, { item, draft, ref: { ...owner, ...part, rel: item.path }, where });
    };
    for (const node of g?.graphVideoNodes ?? []) for (const item of node.gens ?? []) add(item, { nodeId: node.id });
    for (const block of g?.graphTweenBlocks ?? []) for (const item of block.gens ?? []) add(item, { blockId: block.id });
  };
  for (const scene of p.scenes ?? []) for (const shot of scene.shots ?? []) scan({ shotId: shot.id }, shot, `Shot ${shot.number}`);
  for (const seq of p.shotSequences ?? []) scan({ sequenceId: seq.id }, seq.graph, seq.name || "Shot sequence");
  return out;
}

/** What an export says about the drafts it carries, in one sentence for the
 *  build log, the manifest and the agent's tool: how many, which, and for
 *  which the upgrade window has ended. Empty when it carries none. The
 *  picture itself is never marked. */
export function exportDraftWarning(p: Production, now: number): string {
  const drafts = draftsInExport(p);
  if (!drafts.length) return "";
  const open = drafts.filter((d) => !draftCountdown(d.draft.expiresAt, now).expired);
  const ended = drafts.filter((d) => draftCountdown(d.draft.expiresAt, now).expired);
  const parts = [`${drafts.length} clip${drafts.length === 1 ? "" : "s"} in this export ${drafts.length === 1 ? "is a 480p draft" : "are 480p drafts"}.`];
  if (open.length) parts.push(`Can still be upgraded: ${open.map((d) => `${d.where} (${draftCountdown(d.draft.expiresAt, now).label})`).join(", ")}.`);
  if (ended.length) parts.push(`Upgrade expired, only a new take can raise the resolution: ${ended.map((d) => d.where).join(", ")}.`);
  parts.push("Upgrade them in Cascade before delivering, or deliver knowing these clips are 480p.");
  return parts.join(" ");
}

export interface UpgradedTakeHit {
  /** The final, in the take's place. */
  item: GraphGenItem;
  /** The draft it was made from, kept under it. */
  original: GraphGenItem;
  ref: TakeRef;
  where: string;
}

/** Every final that still has its original draft under it, by the final's
 *  file: what a take's history shows as "Original 480p draft". */
export function upgradedTakeIndex(p: Production): Map<string, UpgradedTakeHit> {
  const out = new Map<string, UpgradedTakeHit>();
  const scan = (owner: { shotId?: string; sequenceId?: string }, g: ProductionShot | undefined, where: string): void => {
    const add = (item: GraphGenItem, part: { nodeId?: string; blockId?: string }): void => {
      const original = originalDraftOf(item);
      if (original && !out.has(item.path)) out.set(item.path, { item, original, ref: { ...owner, ...part, rel: item.path }, where });
    };
    for (const node of g?.graphVideoNodes ?? []) for (const item of node.gens ?? []) add(item, { nodeId: node.id });
    for (const block of g?.graphTweenBlocks ?? []) for (const item of block.gens ?? []) add(item, { blockId: block.id });
  };
  for (const scene of p.scenes ?? []) for (const shot of scene.shots ?? []) scan({ shotId: shot.id }, shot, `Shot ${shot.number}`);
  for (const seq of p.shotSequences ?? []) scan({ sequenceId: seq.id }, seq.graph, seq.name || "Shot sequence");
  return out;
}

/** The drafts an export would carry, each once: first the clips, in timeline
 *  order, then the selects exported beside them. It follows what the export
 *  gathers (`assemblyPlanFromTimeline`), not what a strip names:
 *  - a shot whose output is the in-betweener ships each block's selected
 *    take, never the stitched preview its strip shows, and no selects;
 *  - any other clip ships its own file;
 *  - selects ship for a shot that is on the timeline, from its video nodes
 *    only (not from in-between blocks, not from a sequence canvas). */
export function draftsInExport(p: Production, index: Map<string, DraftTakeHit> = draftTakeIndex(p)): DraftTakeHit[] {
  if (!index.size) return [];
  const seen = new Set<string>();
  const out: DraftTakeHit[] = [];
  const take = (rel: string | undefined): void => {
    const hit = rel ? index.get(rel) : undefined;
    if (hit && !seen.has(hit.item.path)) {
      seen.add(hit.item.path);
      out.push(hit);
    }
  };
  const shotById = new Map((p.scenes ?? []).flatMap((sc) => sc.shots ?? []).map((s) => [s.id, s]));
  const withSelects: ProductionShot[] = [];
  for (const clip of effectiveTimeline(p).clips ?? []) {
    const shot = clip.shotId ? shotById.get(clip.shotId) : undefined;
    const blockTakes = shot?.graphOutputSource === "tween"
      ? (shot.graphTweenBlocks ?? []).flatMap((b) => b.gens?.[b.genIndex ?? 0]?.path ?? [])
      : [];
    if (blockTakes.length) {
      for (const rel of blockTakes) take(rel);
      continue;
    }
    take(mediaPathForId(p.media, clip.mediaId) ?? clip.srcRel);
    if (shot && !withSelects.includes(shot)) withSelects.push(shot);
  }
  for (const shot of withSelects) {
    for (const node of shot.graphVideoNodes ?? []) for (const g of node.gens ?? []) if (g.select) take(g.path);
  }
  return out;
}

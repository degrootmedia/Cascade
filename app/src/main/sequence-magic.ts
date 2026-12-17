/**
 * Magic Sequence Prompt writer: one video prompt for a whole shot sequence,
 * its scenes separated by timecodes that run from 0:00 to the length the
 * person chose, citing only the general references wired into the prompt.
 *
 * The model call is injected (`complete`), so this module is plain logic: the
 * context it reads from the production, the instruction it sends, the finish
 * it gives the reply (reference chips limited to the wired references, every
 * wired reference cited), and the timing check (`checkSequenceTimecodes`).
 * A reply that misses the timing is sent back once with what was wrong; a
 * second miss is an error, and nothing is replaced (the renderer only applies
 * a result).
 */
import type { Production, ProductionShot, ShotSequence } from "../shared/ipc.js";
import { normalizeSequenceSegments, sequenceGraphShot, sequenceTotalDuration } from "../shared/ipc.js";
import { refTagMatches } from "../shared/prompt-grammar.js";
import { buildRefNameIndex, refLookupKey } from "../shared/ref-names.js";
import { resolveNodeStyleText } from "../shared/graph/render.js";
import { checkSequenceTimecodes, formatSequenceLength, SEQUENCE_LENGTH_MAX_SEC, SEQUENCE_LENGTH_MIN_SEC } from "../shared/sequence-magic.js";

export interface SequenceMagicMessage {
  role: "system" | "user" | "assistant";
  content: string;
}
/** One model call: the reply's text. */
export type SequenceMagicComplete = (messages: SequenceMagicMessage[], maxTokens: number) => Promise<string>;

/** A general reference the prompt may cite. */
export interface SequenceMagicRef {
  id: string;
  name: string;
  aliases?: string[];
  /** "Character", "Product", or the reference's category / purpose. */
  kind: string;
  /** What it shows (character key, visual summary), when known. */
  note: string;
  /** Style-tagged: look only, never uploaded. */
  styleOnly?: boolean;
}

/** What the writer is told about the sequence. */
export interface SequenceMagicContext {
  sequenceName: string;
  targetSec: number;
  /** The sequence's style text (context; the Style section is sent with the video). */
  style: string;
  /** The member shots in order, with their Scene References timing. */
  scenes: { shot: string; seconds: number; description: string; dialogue: string }[];
  references: SequenceMagicRef[];
}

/** A failure the person can act on (shown as is, not as an API error). */
export class SequenceMagicError extends Error {}

/** Sequences whose Magic Sequence Prompt is being written now (`<production>:<sequence>`). */
const writingNow = new Set<string>();

/**
 * Claim a sequence for one Magic Sequence Prompt write: returns the release,
 * or null when a write for it is already running. Main keeps this (not the
 * canvas) so a second canvas, a detached window, can't start a second write
 * whose later reply would replace the first.
 */
export function claimSequenceMagicWrite(productionId: string, sequenceId: string): (() => void) | null {
  const key = `${productionId}:${sequenceId}`;
  if (writingNow.has(key)) return null;
  writingNow.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    writingNow.delete(key);
  };
}

/**
 * Scene References numbers each member frame by its place in the upload (the
 * timeline lines' `<<<image_K>>>`, counted in the canvas). A frame whose file
 * can't be read would upload nothing and shift every later number onto the
 * wrong image, so the run stops and names the frames. Null when all read.
 */
export function unreadableFramesRefusal(frames: { shot: string; rel: string }[]): string | null {
  if (!frames.length) return null;
  const names = frames.map((f) => `Shot ${f.shot}`);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const files = frames.map((f) => f.rel).join(", ");
  return frames.length === 1
    ? `${list}'s frame can't be read (${files} is missing or damaged). Generate or import it again, then try once more. Nothing was submitted.`
    : `The frames of ${list} can't be read (${files} are missing or damaged). Generate or import them again, then try once more. Nothing was submitted.`;
}

/**
 * Scene References' inputs: the member frames (in timeline order), then the
 * Visuals' reference chips (the provider resolves those from the text). With
 * no member frame yet the chips alone go out, with no source frame; with
 * neither there is nothing to animate.
 */
export function sceneSubmissionPlan(frameInputs: number, chipRefs: number): { refusal: string | null; withoutSource: boolean } {
  if (frameInputs > 0) return { refusal: null, withoutSource: false };
  if (chipRefs > 0) return { refusal: null, withoutSource: true };
  return { refusal: "Nothing to animate yet — generate the member frames first (or wire references in).", withoutSource: false };
}

/**
 * Why a Magic Sequence Prompt can't be submitted as it stands, or null. A
 * Magic run sends the prompt and its general references only — never the
 * scene frames, never a source frame — so it is refused, before anything is
 * sent, when the prompt cites a member frame, cites `@[source]`, cites a
 * reference with nothing to read, or has no reference to send at all (no
 * provider path makes a video from text alone). `sendable` is what the
 * provider's own resolver (`resolvePromptRefs`) would upload, in order.
 */
export function magicSubmissionRefusal(q: {
  prompt: string;
  memberFrameNames: readonly string[];
  sendable: readonly string[];
  unsendable: readonly string[];
}): string | null {
  const names = refTagMatches(q.prompt).map((m) => m.name);
  const frames = q.memberFrameNames.filter((f) => names.some((n) => refLookupKey(n) === refLookupKey(f)));
  if (frames.length) {
    return `A Magic Sequence Prompt sends no scene frames, but it cites ${frames.map((n) => `@[${n}]`).join(", ")}. Remove ${frames.length > 1 ? "those chips" : "that chip"}, or switch the sequence prompt to Scene References. Nothing was submitted.`;
  }
  if (names.some((n) => n.trim().toLowerCase() === "source")) {
    return "The Magic Sequence Prompt cites @[source], but a Magic prompt has no source frame for it to stand for. Remove the chip. Nothing was submitted.";
  }
  if (q.unsendable.length) {
    const many = q.unsendable.length > 1;
    return `${q.unsendable.map((n) => `"${n}"`).join(", ")} ${many ? "are" : "is"} in the Magic Sequence Prompt but ${many ? "have" : "has"} no image, clip or sound Cascade can read (the file is missing). Re-import ${many ? "them" : "it"} or remove the chip${many ? "s" : ""}. Nothing was submitted.`;
  }
  if (!q.sendable.length) {
    return "A Magic Sequence Prompt sends its references, not the scene frames, and this one has no reference to send (a style reference is prompt text only). Add a character sheet, location, prop or other reference to it, or switch to Scene References. Nothing was submitted.";
  }
  return null;
}

/** A length main accepts (the renderer validates first; this is the guard). */
export function validSequenceTarget(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= SEQUENCE_LENGTH_MIN_SEC && raw <= SEQUENCE_LENGTH_MAX_SEC ? raw : null;
}

/**
 * Read the writer's context from the production: the member shots in timeline
 * order (each segment's own prompt, else the shot's effective prompt via
 * `shotPrompt`), the sequence's style, and the given references (unknown ids
 * and member frames are skipped).
 */
export function sequenceMagicContext(
  p: Production,
  seq: ShotSequence,
  referenceIds: readonly string[],
  targetSec: number,
  shotPrompt: (shot: ProductionShot) => string,
): SequenceMagicContext {
  const shots = [...p.scenes.flatMap((s) => s.shots), ...(p.outdatedShots ?? [])];
  const segments = normalizeSequenceSegments(seq.graph?.graphSequence?.segments);
  const order = segments.length ? segments : seq.shotIds.map((shotId) => ({ shotId, durationSec: 0, prompt: "" }));
  const scenes = order.flatMap((seg) => {
    const shot = shots.find((s) => s.id === seg.shotId);
    if (!shot) return [];
    return [{
      shot: `Shot ${shot.number}`,
      seconds: seg.durationSec,
      description: (seg.prompt ?? "").trim() || shotPrompt(shot).trim() || (shot.visual ?? "").trim(),
      dialogue: (shot.audio ?? "").trim(),
    }];
  });
  const cats = new Map((p.referenceCategories ?? []).map((c) => [c.id, c]));
  const references: SequenceMagicRef[] = [];
  for (const id of new Set(referenceIds)) {
    const c = (p.characters ?? []).find((x) => x.id === id);
    if (c) {
      references.push({ id, name: c.name, aliases: c.aliases, kind: "Character", note: (c.key || c.builder?.description || "").trim() });
      continue;
    }
    const pr = (p.products ?? []).find((x) => x.id === id);
    if (pr) {
      references.push({ id, name: pr.name, aliases: pr.aliases, kind: "Product", note: "" });
      continue;
    }
    const r = (p.references ?? []).find((x) => x.id === id);
    if (r) {
      const cat = r.categoryId ? cats.get(r.categoryId) : undefined;
      const styleOnly = r.styleOnly === true || r.purpose === "style" || cat?.kind === "style";
      references.push({
        id,
        name: r.name,
        aliases: r.aliases,
        kind: cat?.name ?? (r.purpose ? r.purpose[0].toUpperCase() + r.purpose.slice(1) : r.media === "video" ? "Video" : r.media === "audio" ? "Audio" : "Reference"),
        note: (r.visualSummary ?? "").trim(),
        ...(styleOnly ? { styleOnly } : {}),
      });
    }
  }
  return {
    sequenceName: seq.name,
    targetSec,
    style: resolveNodeStyleText(p, sequenceGraphShot(seq)),
    scenes,
    references: references.filter((r) => r.name),
  };
}

/** The instruction and the request. The timing rule is stated as a hard rule
 *  with the exact end time, and the reference rule names the only tags allowed. */
export function sequenceMagicMessages(ctx: SequenceMagicContext): SequenceMagicMessage[] {
  const end = formatSequenceLength(ctx.targetSec);
  const system = [
    "You write ONE prompt for a video model that renders a whole multi-shot sequence as a single continuous clip.",
    "",
    "Timing (required):",
    "- Split the sequence into scenes. Start every scene on a new line with its time range in square brackets, written m:ss–m:ss, for example [0:00–0:04].",
    "- The first scene starts at 0:00. Each scene starts exactly where the one before it ends: no gaps and no overlaps. Whole seconds only.",
    `- The last scene ends exactly at ${end}. The scenes add up to exactly ${ctx.targetSec} seconds (${end}): not shorter, not longer.`,
    "",
    "Writing:",
    "- After each time range, describe what is seen: subjects, action, framing and camera movement, how it cuts or moves into the next scene, light. Present tense, concrete and visual.",
    "- Keep the story and the order of the shots given. Re-pace them to the length asked for; scenes may be merged or split, but nothing is skipped without reason.",
    "- Do not restate the style: it is sent alongside the prompt. No music, no captions, no on-screen text.",
    "",
    "References:",
    ctx.references.length
      ? "- The reference images are listed in the request. Cite one by writing its tag exactly as given (for example @[Name]) where it appears in the action. Cite every listed reference at least once. Never write any other @[...] tag."
      : "- There are no reference images: write no @[...] tags.",
    "",
    "Reply with the prompt only: no title, no introduction, no notes, no code fences.",
  ].join("\n");
  const timeline = sequenceTotalDuration(ctx.scenes.map((s) => ({ shotId: s.shot, durationSec: s.seconds, prompt: "" })));
  const lines: string[] = [`Sequence: ${ctx.sequenceName}`, `Length: ${end} (${ctx.targetSec} seconds). The last time range ends at ${end}.`];
  if (ctx.style.trim()) lines.push("", `Style (context only, do not restate): ${ctx.style.trim()}`);
  lines.push("", `Shots, in order${timeline > 0 ? ` (their storyboard timing adds up to ${formatSequenceLength(timeline)}; re-pace them to ${end})` : ""}:`);
  ctx.scenes.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.shot}${s.seconds > 0 ? ` (${s.seconds}s)` : ""}: ${s.description || "(no description)"}`);
    if (s.dialogue) lines.push(`   Dialogue / sound: ${s.dialogue}`);
  });
  if (ctx.references.length) {
    lines.push("", "Reference images (cite with the tag shown):");
    for (const r of ctx.references) {
      lines.push(`- @[${r.name}] (${r.kind}${r.styleOnly ? ", look only" : ""})${r.note ? `: ${r.note}` : ""}`);
    }
  }
  return [
    { role: "system", content: system },
    { role: "user", content: lines.join("\n") },
  ];
}

/** Reply length budget: room for about one line per few seconds, capped. */
export function sequenceMagicMaxTokens(targetSec: number): number {
  return Math.min(6000, 1200 + Math.ceil(targetSec / 3) * 80);
}

/**
 * Give a reply its final form: code fences off; a chip naming one of the
 * given references (or an alias) becomes that reference's exact tag; any
 * other chip becomes its plain name (a reference the person did not wire is
 * never cited, so never uploaded); a given reference the text never cites is
 * appended as a chip, so no wired reference is dropped. Returns the prompt and
 * the cited reference ids in chip order (the order they upload).
 */
export function finishSequenceMagicPrompt(reply: string, refs: readonly SequenceMagicRef[]): { prompt: string; referenceIds: string[] } {
  let text = String(reply ?? "").trim();
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  const index = buildRefNameIndex(refs);
  let out = "";
  let at = 0;
  for (const m of refTagMatches(text)) {
    const ref = index.get(refLookupKey(m.name));
    out += text.slice(at, m.index) + (ref ? `@[${ref.name}]` : m.name);
    at = m.index + m.tag.length;
  }
  out += text.slice(at);
  const cited = new Set(refTagMatches(out).map((m) => refLookupKey(m.name)));
  for (const r of refs) {
    if (cited.has(refLookupKey(r.name))) continue;
    out = `${out.trimEnd()}\n\n@[${r.name}]`;
    cited.add(refLookupKey(r.name));
  }
  const referenceIds: string[] = [];
  for (const m of refTagMatches(out)) {
    const ref = index.get(refLookupKey(m.name));
    if (ref && !referenceIds.includes(ref.id)) referenceIds.push(ref.id);
  }
  return { prompt: out.trim(), referenceIds };
}

/**
 * Write the prompt. One retry when the timing is off (quoting what was
 * wrong); a second miss throws a `SequenceMagicError` naming the problem.
 */
export async function writeSequenceMagicPrompt(
  ctx: SequenceMagicContext,
  complete: SequenceMagicComplete,
): Promise<{ prompt: string; referenceIds: string[]; attempts: number }> {
  const messages = sequenceMagicMessages(ctx);
  const maxTokens = sequenceMagicMaxTokens(ctx.targetSec);
  const end = formatSequenceLength(ctx.targetSec);
  const first = await complete(messages, maxTokens);
  let done = finishSequenceMagicPrompt(first, ctx.references);
  let check = checkSequenceTimecodes(done.prompt, ctx.targetSec);
  if (check.ok) return { ...done, attempts: 1 };
  const retry = [
    ...messages,
    { role: "assistant" as const, content: first || "(empty)" },
    {
      role: "user" as const,
      content: `The timing is off: ${check.issues.join(" ")} Rewrite the whole prompt so the time ranges start at 0:00, follow on with no gaps or overlaps, and the last one ends exactly at ${end}. Reply with the prompt only.`,
    },
  ];
  const second = await complete(retry, maxTokens);
  done = finishSequenceMagicPrompt(second, ctx.references);
  check = checkSequenceTimecodes(done.prompt, ctx.targetSec);
  if (check.ok) return { ...done, attempts: 2 };
  throw new SequenceMagicError(
    String(second ?? "").trim()
      ? `The model's prompt didn't keep to ${end} after two tries (${check.issues[0]}). Nothing was replaced; try again.`
      : "The model wrote nothing. Nothing was replaced; try again.",
  );
}

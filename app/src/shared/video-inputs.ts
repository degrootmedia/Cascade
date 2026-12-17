/**
 * What a video generation is made from: the one rule the storyboard's
 * "Generate video" dialog (classic) and the video node (node view) share.
 * Main decides with it before anything is sent; both views word their hints
 * from it, so the two can't disagree about the same shot.
 *
 * - A source frame is sent whenever there is one: the node's wired Source,
 *   else the shot's own frame (the node says "Source: shot frame"). This is
 *   unchanged.
 * - With no source frame, the references plugged into the prompt are the
 *   whole input ("references only"). No frame is invented for it, and no
 *   reference is moved into a source/start-frame slot to stand in for one:
 *   they upload in their own order, and the prompt's labels follow that order
 *   (`citePrompt` numbers from what was actually sent).
 * - Refused before anything is sent: a Source that is wired but has nothing
 *   to send, a plugged reference with nothing to send, an `@[source]` chip
 *   with no source behind it, and nothing at all to send (no provider path in
 *   Cascade makes video from text alone, so that refusal is the existing one).
 *
 * Whether the chosen MODEL can work from references alone is the provider's
 * to say (it reads the model's schema): see `withoutSource` on
 * `VideoGenOptions`.
 */
import { SOURCE_TAG_NAME, hasRefTag, refTagNames } from "./prompt-grammar.js";

/** Which view asked: only the wording differs. */
export type VideoInputSurface = "node" | "classic";

export interface VideoInputQuery {
  surface: VideoInputSurface;
  /** A source frame will be sent: the node's wired Source resolved to a
   *  file, or (nothing wired) the shot's own frame. */
  hasSource: boolean;
  /** Node view: something is wired into the Source socket, whether or not
   *  it resolved to a frame. */
  sourceWired?: boolean;
  /** The prompt as it will be submitted; its `@[name]` chips are the
   *  prompt's references. */
  prompt: string;
  /** References plugged into the prompt that carry no chip and resolved to
   *  media (node view: clips wired in from another video node). */
  wiredReferences?: number;
  /** References plugged into the prompt that have nothing to send (a wired
   *  node with no take yet, a reference whose file is gone), by name. */
  unsentReferences?: readonly string[];
  /** Counts a chip only when it names a reference (the renderer passes its
   *  reference list; main leaves it out and lets the provider resolve). */
  isReference?: (name: string) => boolean;
}

export type VideoInputPlan =
  | { mode: "source" }
  | { mode: "references" }
  | { mode: "refused"; message: string };

/** The prompt's reference chips, in order, without the pinned `@[source]`
 *  tag (it stands for the source, not a reference). */
export function promptReferenceChips(prompt: string, isReference?: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of refTagNames(prompt ?? "")) {
    if (name.trim().toLowerCase() === SOURCE_TAG_NAME) continue;
    if (isReference && !isReference(name)) continue;
    if (!out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

const NOTHING_SENT = "Nothing was submitted.";

function listNames(names: readonly string[]): string {
  return names.map((n) => `"${n}"`).join(", ");
}

/** Decide what a video generation is made from (see the module comment). */
export function planVideoInputs(q: VideoInputQuery): VideoInputPlan {
  if (q.hasSource) return { mode: "source" };
  const node = q.surface === "node";
  if (node && q.sourceWired) {
    return {
      mode: "refused",
      message: `The video node's Source is wired, but it has no frame to send yet. Generate the wired frame first, or unplug Source to make the video from the prompt's references alone. ${NOTHING_SENT}`,
    };
  }
  const unsent = [...new Set(q.unsentReferences ?? [])];
  if (unsent.length) {
    return {
      mode: "refused",
      message: `Nothing to send for ${listNames(unsent)} (a wired node with no take yet, or a reference whose file is missing). With no source frame, the references plugged into the prompt are the whole input, so each one has to send: generate or re-import ${unsent.length === 1 ? "it" : "them"}, or unplug ${unsent.length === 1 ? "it" : "them"}. ${NOTHING_SENT}`,
    };
  }
  if (hasRefTag(q.prompt ?? "", SOURCE_TAG_NAME)) {
    return {
      mode: "refused",
      message: node
        ? `The prompt still has the red @[source] chip, but nothing is wired into the video node's Source and the shot has no frame. Delete the chip to make the video from the prompt's references alone, or wire a source in. ${NOTHING_SENT}`
        : `The video prompt cites @[source], but this shot has no frame for it to stand for. Remove @[source] to make the video from the prompt's references alone, or generate or import a frame first. ${NOTHING_SENT}`,
    };
  }
  const references = (q.wiredReferences ?? 0) + promptReferenceChips(q.prompt, q.isReference).length;
  if (!references) {
    return {
      mode: "refused",
      message: node
        ? `No source frame — pipe a frame into the video node or generate one first, or plug a reference into its prompt to make the video from references alone. ${NOTHING_SENT}`
        : `Generate or import a frame for this shot first — the frame is the video's source — or add a reference (@) to the prompt to make the video from references alone. ${NOTHING_SENT}`,
    };
  }
  return { mode: "references" };
}

/** A shot sequence's video node in Scene References: what its next clip is
 *  made from — the member frames (uploaded first) and the references the
 *  Visuals cite or the node carries. A sequence has no single shot frame, so
 *  the shot line ("No source frame…") doesn't apply. */
export function sequenceSourceLine(s: { frames: number; references: number }): { text: string; warn: boolean } {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (s.frames > 0) {
    return { text: `Made from ${count(s.frames, "scene frame")}${s.references > 0 ? ` and ${count(s.references, "reference")}` : ""}`, warn: false };
  }
  if (s.references > 0) {
    return { text: `No scene frames yet: made from the Visuals' ${s.references === 1 ? "reference" : `${s.references} references`}`, warn: false };
  }
  return { text: "Nothing to animate yet: generate the member frames, or plug a reference into the Visuals", warn: true };
}

/** The video node's source line: what its next generation is made from. */
export function videoSourceLine(s: { sourceWired: boolean; hasShotFrame: boolean; promptReferences: number }): { text: string; warn: boolean } {
  if (s.sourceWired) return { text: "Source: piped frame", warn: false };
  if (s.hasShotFrame) return { text: "Source: shot frame", warn: false };
  if (s.promptReferences > 0) {
    return { text: `No source frame: made from the prompt's ${s.promptReferences === 1 ? "reference" : `${s.promptReferences} references`}`, warn: false };
  }
  return { text: "No source frame: wire one in, or plug a reference into the prompt", warn: true };
}

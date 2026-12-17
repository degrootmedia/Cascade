/**
 * The sequence prompt node's mode toggle, as graph-document patches.
 *
 * The SHOWING mode's prompt is always the prompt node itself — vid0's text and
 * its `in-ref-N` reference wires (plus vid0's legacy plain `refIds` in Scene
 * References) — so chips, sockets, the @ menu and the canvas wires work the way
 * they do everywhere. The other mode's prompt waits in
 * `graphSequence.parked[mode]`. A switch is one patch that parks the live
 * prompt and puts the other one back; nothing else moves (the timeline, the
 * member-frame wires, the generator and its Frame Output wire, the takes).
 *
 * Each function returns a `Partial<ProductionShot>` for the host's
 * `onGraphField` updater, computed from the freshest document.
 */
import type { ProductionShot, SequencePromptMode, SequencePromptSlot } from "../ipc.js";
import { videoPromptNodeId } from "../ipc.js";
import { promptRefSlots, withPromptRefWires } from "./connect.js";
import { sequencePromptMode } from "../sequence-magic.js";

/** The sequence prompt node (vid0's prompt node, the bare legacy id). */
const SEQ_PROMPT = videoPromptNodeId("vid0");
const SEQ_FRAME_PREFIX = "ref:seqframe:";

/** The prompt node's live content as a slot. Its wires keep their places:
 *  an empty place is parked as "" so it is still empty when the mode
 *  shows again. */
function liveSlot(g: ProductionShot): SequencePromptSlot {
  const vid0 = (g.graphVideoNodes ?? []).find((n) => n.id === "vid0");
  const refIds = vid0?.refIds ?? [];
  return {
    prompt: vid0?.prompt ?? "",
    wires: g.graph ? promptRefSlots(g.graph, SEQ_PROMPT).map((s) => s ?? "") : [],
    ...(refIds.length ? { refIds: [...refIds] } : {}),
  };
}

/** vid0 with a slot's text and plain reference ids, everything else kept. */
function withVid0(g: ProductionShot, s: SequencePromptSlot): ProductionShot["graphVideoNodes"] {
  const nodes = g.graphVideoNodes ?? [];
  const cur = nodes.find((n) => n.id === "vid0") ?? { id: "vid0", prompt: "" };
  const { refIds: _old, ...rest } = cur;
  const next = { ...rest, prompt: s.prompt, ...(s.refIds?.length ? { refIds: [...s.refIds] } : {}) };
  return nodes.some((n) => n.id === "vid0") ? nodes.map((n) => (n.id === "vid0" ? next : n)) : [next, ...nodes];
}

/**
 * Switch the sequence prompt node to `to`: park what shows, put `to`'s prompt
 * back. The first time Magic shows it starts from Scene References' own
 * reference chips (copied, never moved; member frames left out, they are
 * per-scene). Returns `{}` when already in that mode.
 */
export function switchSequencePromptMode(g: ProductionShot, to: SequencePromptMode): Partial<ProductionShot> {
  const from = sequencePromptMode(g.graphSequence);
  if (from === to) return {};
  const live = liveSlot(g);
  const parked = { ...(g.graphSequence?.parked ?? {}) };
  const incoming: SequencePromptSlot = parked[to]
    ?? (to === "magic"
      ? { prompt: "", wires: live.wires.filter((w) => w.startsWith("ref:") && !w.startsWith(SEQ_FRAME_PREFIX)) }
      : { prompt: "", wires: [] });
  parked[from] = live;
  delete parked[to];
  return {
    graphVideoNodes: withVid0(g, incoming),
    graphSequence: { ...g.graphSequence, mode: to, parked },
    ...(g.graph ? { graph: withPromptRefWires(g.graph, SEQ_PROMPT, incoming.wires) } : {}),
  };
}

/** The Magic Sequence Prompt's content wherever it is (showing or parked), or
 *  undefined when Magic has never shown. */
export function sequenceMagicSlot(g: ProductionShot): SequencePromptSlot | undefined {
  return sequencePromptMode(g.graphSequence) === "magic" ? liveSlot(g) : g.graphSequence?.parked?.magic;
}

/** A written Magic Sequence Prompt. */
export interface SequenceMagicResult {
  prompt: string;
  targetSec: number;
  writtenAt: string;
  /** The references the prompt cites, in the order its chips appear. */
  referenceIds: string[];
}

/**
 * The reference ids Magic is wired to once a written prompt lands: the ones
 * its chips cite, in chip order (as if the person had typed the text), then
 * any other reference wired now — one wired in while the prompt was being
 * written is kept, and its chip shows at the end as any uncited wired
 * reference's does.
 */
function landedRefIds(wiredNow: readonly string[], cited: readonly string[]): string[] {
  const wired = wiredNow.filter((w) => w.startsWith("ref:")).map((w) => w.slice(4));
  return [...cited, ...wired.filter((id) => !cited.includes(id))];
}

/**
 * Land a written Magic Sequence Prompt: it replaces Magic's prompt text,
 * wires its chips in text order, keeps every other reference wired now (see
 * `landedRefIds`) and the node's plain reference ids, and records the
 * length. When Scene References is showing by then (the person
 * switched back while it was being written), it lands in Magic's parked slot
 * and the Scene prompt is untouched.
 */
export function applySequenceMagicResult(g: ProductionShot, r: SequenceMagicResult): Partial<ProductionShot> {
  const magic = { targetSec: r.targetSec, writtenAt: r.writtenAt };
  if (sequencePromptMode(g.graphSequence) === "magic") {
    const live = liveSlot(g);
    // A written prompt replaces Magic's text wholesale, so its chips are
    // wired afresh in the order they appear (no earlier places to keep).
    const wires = [...landedRefIds(live.wires, r.referenceIds).map((id) => `ref:${id}`), ...live.wires.filter((w) => w && !w.startsWith("ref:"))];
    return {
      graphVideoNodes: withVid0(g, { ...live, prompt: r.prompt }),
      graphSequence: { ...g.graphSequence, magic },
      ...(g.graph ? { graph: withPromptRefWires(g.graph, SEQ_PROMPT, wires) } : {}),
    };
  }
  const prev = g.graphSequence?.parked?.magic;
  const before = prev?.wires ?? [];
  const wires = [...landedRefIds(before, r.referenceIds).map((id) => `ref:${id}`), ...before.filter((w) => w && !w.startsWith("ref:"))];
  return {
    graphSequence: {
      ...g.graphSequence,
      magic,
      parked: { ...g.graphSequence?.parked, magic: { ...prev, prompt: r.prompt, wires } },
    },
  };
}

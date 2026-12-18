/**
 * The shot sequence canvas — literally the node graph (`NodeGraphModal`),
 * hosted on the sequence's shot-shaped `graph` state. There is no special
 * canvas: every node, shelf, and control is the same one every shot uses.
 * The only differences are its pre-population (a video-generation node citing
 * the member frames as image nodes) and that its output node's binding is what
 * replaces the encompassed frames in the animatic and the export.
 *
 * This module is the host adapter: it builds the facade shot, supplies the
 * member frames as locked references, and implements the graph's host-computed
 * callbacks (output pipes, take selection, prompt/style/brand) as local
 * patches onto `seq.graph`. Generators a sequence has no home for yet are
 * disabled with a hint.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mergeGraphLayoutPatch } from "../../../../shared/graph/layout.js";
import type { GenParams, GenerationRow, GenerationSnapshot, GraphLayout, GraphLayoutPatch, GraphVideoNode, OpenArtModelChoice, Production, ProductionShot, SequencePromptMode, SequenceSegment, ShotSequence } from "../../../../shared/ipc.js";
import { citeSequenceFrameTags, isVideoGenRef, modelOnSurface, normalizeSequenceSegments, sequenceSelectedTake, sequenceSegmentLine, sequenceTotalDuration } from "../../../../shared/ipc.js";
import { resolveShotDisplay } from "../../../../shared/selected-output.js";
import {
  removeRefTag,
  refTagNames,
} from "../../../../shared/prompt-grammar.js";
import { promptRefsFor, reconcileRefTags, renderPromptText, stripSharedSections } from "../../../../shared/graph/render.js";
import { setBrandEdge, setStyleEdge } from "../../../../shared/graph/connect.js";
import { applySequenceFrames } from "../../../../shared/graph/connect.js";
import { applySequenceMagicResult, sequenceMagicSlot, switchSequencePromptMode } from "../../../../shared/graph/sequence-mode.js";
import { modelMaxDurationSec, sequencePromptMode } from "../../../../shared/sequence-magic.js";
import { NodeGraphModal, type GraphRef, type SequenceMagicHost } from "../NodeGraphModal.js";
import { SequenceLengthDialog } from "./sequence-length-dialog.js";
import { runSequenceMagicWrite, sequenceMagicWrite, sequenceMagicWriteKey, useSequenceMagicWrite } from "./sequence-magic-writes.js";
import { getMediaDefault } from "./media-defaults.js";
import { promptRefsForShot } from "./references.js";
import { cascadeMedia } from "./animatic.js";
import { getPromptTemplate } from "./prompt-templates.js";
import { sequenceRowNode } from "./generation-rows.js";

/** The generators a sequence canvas hides entirely: image generation (with
 *  its composer prompt node) and the shot-only generator nodes. Only video
 *  generation and video editing remain, plus the frames/refs and the output. */
export const SEQUENCE_HIDDEN_TOOLS = ["imagegen", "edit", "tween", "cameraGrid", "upscale", "brand", "genjutsu-motion", "genjutsu-swap"] as const;

/** The sequence's member frames as locked reference inputs: image nodes exactly
 *  like reference nodes, live-linked to each shot's current output frame
 *  (resolved through the shared display helper — pipe, else legacy). */
export function sequenceFrameRefs(prod: Production, seq: ShotSequence): GraphRef[] {
  const shots = [...prod.scenes.flatMap((s) => s.shots), ...(prod.outdatedShots ?? [])];
  return seq.shotIds.flatMap((id) => {
    const shot = shots.find((s) => s.id === id);
    if (!shot) return [];
    const display = resolveShotDisplay(shot);
    const frame = display.media === "still" ? display.path : display.stillPath;
    return [{
      id: `seqframe:${id}`,
      name: `Shot ${shot.number}`,
      artwork: frame ? cascadeMedia(prod.meta.id, frame) : "",
      locked: true,
    }];
  });
}

/** The ordered wired inputs (member shot ids and/or reference ids) a video
 *  node cites: explicit legacy `refIds` first, then any `@[name]` prompt
 *  citations resolved against member frames and real references. */
export function sequenceVideoInputIds(prod: Production, seq: ShotSequence, nodeId: string): { ids: string[]; frameNames: string[] } {
  const shots = [...prod.scenes.flatMap((s) => s.shots), ...(prod.outdatedShots ?? [])];
  const members = seq.shotIds.map((id) => shots.find((s) => s.id === id)).filter((s): s is ProductionShot => !!s);
  const node = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === nodeId);
  const ids: string[] = [];
  const frameNames: string[] = [];
  const add = (id: string) => { if (id && !ids.includes(id)) ids.push(id); };
  for (const id of node?.refIds ?? []) add(id);
  for (const name of refTagNames(node?.prompt ?? "")) {
    const frame = members.find((s) => `Shot ${s.number}` === name);
    if (frame) {
      add(frame.id);
      if (!frameNames.includes(name)) frameNames.push(name);
      continue;
    }
    const ref = [
      ...(prod.characters ?? []).map((c) => ({ id: c.id, name: c.name })),
      ...(prod.products ?? []).map((p) => ({ id: p.id, name: p.name })),
      ...(prod.references ?? []).map((r) => ({ id: r.id, name: r.name })),
    ].find((r) => r.name === name);
    if (ref) add(ref.id);
  }
  return { ids, frameNames };
}

/** What the host submits for one of the sequence's video nodes. */
export interface SequenceVideoGenOpts {
  nodeId: string;
  prompt: string;
  model: string;
  resolution: string;
  durationSec: number;
  refIds: string[];
  params?: Record<string, string>;
  /** "magic": the Magic Sequence Prompt and its references alone (no frames). */
  mode?: SequencePromptMode;
  /** Magic: the length its timecodes were written for. */
  targetSec?: number;
}

/** An error's words alone (Electron prefixes an invoke failure). */
export const errorWords = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "");

/** What the host submits to edit one of the sequence's edit-video nodes. */
export interface SequenceEditVideoGenOpts {
  nodeId: string;
  prompt: string;
  model: string;
  resolution: string;
  durationSec: number;
  sourcePath?: string;
  sourceRefId?: string;
  refIds: string[];
  params?: Record<string, string>;
}

/** Statement of what the sequence's graph can host. */
export function SequenceGraphModal({ prod, seq, imageModels, videoModels, endFrameModelIds, videoEditUnavailable, busyNodeIds, readOnly, framePromptFor, onClose, onGraphField, onDocUndo, onDocRedo, canUndo, canRedo, historyRestoreTick, onGenerate, onGenerateEditVideo, onDropFile, onPasteFiles, onRenameRef, onWaveformColorRef, onSaveGenerationAsReference, onVideoStillSaved, onDeleteGeneration, onDetach, generations, onFetchRows, onStopRow, onAcknowledgeRows }: {
  prod: Production;
  seq: ShotSequence;
  imageModels: OpenArtModelChoice[];
  videoModels: OpenArtModelChoice[];
  endFrameModelIds?: string[] | null;
  /** The active provider has no video-edit path — its tile is disabled. */
  videoEditUnavailable?: boolean;
  /** Video node ids with a clip generation in flight. */
  busyNodeIds: string[];
  readOnly?: boolean;
  /** The effective storyboard prompt for a member shot (Magic when on, else
   *  the frame prompt), used to seed each timeline row's prompt. */
  framePromptFor?: (shotId: string) => Promise<string>;
  onClose: () => void;
  /** Patch the sequence's canvas state (`seq.graph`, the shot-shaped document
   *  the graph reads). Accepts a value or an updater — the host evaluates an
   *  updater against the FRESHEST state, so a burst of writes (add a node,
   *  then save its layout) can't clobber each other. */
  onGraphField: (patch: Partial<ProductionShot> | ((graph: ProductionShot) => Partial<ProductionShot>), meta?: import("../../../../shared/ipc.js").HistoryCommitMeta) => void;
  onDocUndo?: () => void;
  onDocRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  historyRestoreTick?: number;
  onGenerate: (opts: SequenceVideoGenOpts) => void;
  /** Submit an edit for one of the sequence's edit-video nodes. */
  onGenerateEditVideo?: (opts: SequenceEditVideoGenOpts) => void;
  onDropFile: (file: File) => Promise<GraphRef | null> | void;
  onPasteFiles?: (files: File[]) => Promise<GraphRef[]>;
  onRenameRef?: (refId: string, name: string) => void | Promise<unknown>;
  onWaveformColorRef?: (refId: string, colorId: string) => void;
  onSaveGenerationAsReference?: (rel: string) => Promise<GraphRef | null>;
  /** A video lightbox's saved still comes back here (the workspace applies it). */
  onVideoStillSaved?: (next: Production) => void;
  onDeleteGeneration?: (rel: string) => void;
  onDetach?: () => void;
  /** The production's generation log as this window has it. The sequence's
   *  own rows (their receipt names `sequence:<this id>:<nodeId>`) show on
   *  the video node that asked: Fetch while still rendering, a "new take"
   *  chip when a result came in without being selected. */
  generations?: GenerationSnapshot | null;
  /** Ask the provider about these rows, oldest first, and land each clip on
   *  the sequence's node. A row is fetched by its own id: the member shot it
   *  ran against (its anchor) is not needed. */
  onFetchRows?: (rowIds: string[]) => Promise<void>;
  /** Stop tracking one row (it stays in the log as stopped). */
  onStopRow?: (rowId: string) => Promise<void>;
  /** The user has seen these arrived takes: take the mark off the rows. */
  onAcknowledgeRows?: (rowIds: string[]) => Promise<void>;
}) {
  const gshot = useMemo(() => {
    const base: ProductionShot = { id: seq.id, number: seq.name, audio: "", visual: "" };
    return { ...(seq.graph ?? {}), ...base };
  }, [seq]);
  // A row of this sequence belongs to the video node its receipt names;
  // every other row (another sequence's, a member shot's own) is not this
  // canvas's.
  const generationNodeOf = useCallback((row: GenerationRow) => sequenceRowNode(row, seq.id), [seq.id]);

  // Per-member effective prompts (fetched by the workspace), seeded into each
  // timeline row and restored by Revert.
  const [framePrompts, setFramePrompts] = useState<Record<string, string>>({});
  const loadFramePrompt = useCallback(async (shotId: string) => {
    if (!framePromptFor) return;
    try {
      // The frame's effective prompt carries the shared Style/Brand sections;
      // a timeline row is the shot's own description, so omit them.
      const text = stripSharedSections(await framePromptFor(shotId)).trim();
      setFramePrompts((p) => (p[shotId] === text ? p : { ...p, [shotId]: text }));
    } catch { /* leave unseeded */ }
  }, [framePromptFor]);
  const shotIdsKey = seq.shotIds.join(",");
  useEffect(() => {
    for (const id of seq.shotIds) void loadFramePrompt(id);
  }, [seq.id, shotIdsKey, loadFramePrompt]);

  /** Replace the sequence's timeline segments (and keep the canvas's frame
   *  edges in step). */
  const setSegments = useCallback((segments: SequenceSegment[]) => {
    onGraphField((g) => ({
      // Only the timeline changes: the prompt mode and its parked prompt stay.
      graphSequence: { ...g.graphSequence, segments },
      ...(g.graph ? { graph: applySequenceFrames(g.graph, segments) } : {}),
    }));
  }, [onGraphField]);

  /** Clear a segment's override so it follows the frame prompt again. */
  const revertFramePrompt = useCallback((shotId: string) => {
    setSegments(normalizeSequenceSegments(gshot.graphSequence?.segments).map((s) => (s.shotId === shotId ? { ...s, prompt: "" } : s)));
    void loadFramePrompt(shotId);
  }, [setSegments, loadFramePrompt, gshot.graphSequence]);

  // ---- Magic Sequence Prompt / Scene References ---------------------------
  // The toggle parks one mode's prompt and puts the other back in one graph
  // update (`switchSequencePromptMode`). Choosing Magic with no Magic prompt
  // yet asks for the length first; Cancel changes nothing. Confirm shows
  // Magic at once and writes; a written prompt replaces Magic's only on
  // success, and a failure keeps the previous prompt and length with the
  // error and Try again. Regenerate asks again, prefilled. A write's state
  // lives outside this canvas (`sequence-magic-writes`): the write outlives a
  // canvas closed mid-write, and the reopened one must see it.
  const seqRef = useRef(seq);
  seqRef.current = seq;
  const [lengthAsk, setLengthAsk] = useState<null | "enter" | "regenerate">(null);
  const writeKey = sequenceMagicWriteKey(prod.meta.id, seq.id);
  const magicWrite = useSequenceMagicWrite(writeKey);

  /** Magic's general references (its wires, member frames left out). */
  const magicRefIds = (g: ProductionShot): string[] =>
    (sequenceMagicSlot(g)?.wires ?? []).filter((w) => w.startsWith("ref:") && !w.startsWith("ref:seqframe:")).map((w) => w.slice(4));

  const writeMagic = useCallback((targetSec: number, referenceIds: string[]) => runSequenceMagicWrite(
    writeKey,
    targetSec,
    async () => {
      const res = await window.cascade.writeSequenceMagicPrompt(prod.meta.id, seq.id, { targetSec, referenceIds });
      onGraphField((g) => applySequenceMagicResult(g, res));
    },
    (e) => errorWords(e) || "The Magic Sequence Prompt couldn't be written.",
  ), [writeKey, prod.meta.id, seq.id, onGraphField]);

  const onMagicMode = useCallback((mode: SequencePromptMode) => {
    const g = seqRef.current.graph;
    if (!g) return;
    if (mode === "scenes") {
      onGraphField((cur) => switchSequencePromptMode(cur, "scenes"));
      return;
    }
    // A Magic prompt already there (or being written) just shows again.
    if (sequenceMagicWrite(writeKey).writing || (sequenceMagicSlot(g)?.prompt ?? "").trim()) {
      onGraphField((cur) => switchSequencePromptMode(cur, "magic"));
      return;
    }
    setLengthAsk("enter");
  }, [onGraphField, writeKey]);

  const confirmLength = useCallback((sec: number) => {
    const purpose = lengthAsk;
    setLengthAsk(null);
    const g = seqRef.current.graph;
    if (!g) return;
    if (purpose === "enter") {
      const shown = { ...g, ...switchSequencePromptMode(g, "magic") };
      onGraphField((cur) => switchSequencePromptMode(cur, "magic"));
      void writeMagic(sec, magicRefIds(shown));
      return;
    }
    void writeMagic(sec, magicRefIds(g));
  }, [lengthAsk, onGraphField, writeMagic]);

  const onMagicRetry = useCallback(() => {
    const g = seqRef.current.graph;
    const sec = sequenceMagicWrite(writeKey).targetSec ?? g?.graphSequence?.magic?.targetSec;
    if (!g || !sec) { setLengthAsk("regenerate"); return; }
    void writeMagic(sec, magicRefIds(g));
  }, [writeMagic, writeKey]);
  const onMagicRegenerate = useCallback(() => setLengthAsk("regenerate"), []);

  // The Sequence node's model (as that node resolves it) and its longest
  // clip, for the length warnings.
  const vid0 = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === "vid0");
  const genModels = useMemo(() => videoModels.filter((m) => modelOnSurface(m, "video:generate")), [videoModels]);
  const picked = vid0?.model ?? getMediaDefault("video")?.model;
  const seqModel = genModels.find((m) => m.id === picked) ?? genModels[0];
  const [modelLimit, setModelLimit] = useState<{ model: string; maxSec: number } | null>(null);
  useEffect(() => {
    let live = true;
    setModelLimit(null);
    if (!seqModel) return;
    void Promise.resolve(window.cascade.videoModelOptions(seqModel.id, true)).then((o) => {
      const max = modelMaxDurationSec(o);
      if (live) setModelLimit(max !== null ? { model: seqModel.displayName || seqModel.id, maxSec: max } : null);
    }).catch(() => {});
    return () => { live = false; };
  }, [seqModel?.id, seqModel?.displayName]);

  const sequenceMagic = useMemo<SequenceMagicHost>(() => ({
    writing: magicWrite.writing,
    error: magicWrite.error,
    pendingSec: magicWrite.targetSec,
    modelLimit,
    onMode: onMagicMode,
    onRegenerate: onMagicRegenerate,
    onRetry: onMagicRetry,
  }), [magicWrite, modelLimit, onMagicMode, onMagicRegenerate, onMagicRetry]);
  const lengthPrefill = gshot.graphSequence?.magic?.targetSec ?? magicWrite.targetSec ?? (sequenceTotalDuration(normalizeSequenceSegments(gshot.graphSequence?.segments)) || undefined);

  /** Patch one video node's fields in the freshest graph. */
  const patchVideoNode = useCallback((nodeId: string, p: Partial<GraphVideoNode>) => {
    onGraphField((g) => {
      const nodes = g.graphVideoNodes ?? [];
      return {
        graphVideoNodes: nodes.some((n) => n.id === nodeId)
          ? nodes.map((n) => (n.id === nodeId ? { ...n, ...p } : n))
          : [...nodes, { id: nodeId, prompt: "", ...p }],
      };
    });
  }, [onGraphField]);

  /** Render the video prompt and resolve what to upload. The pre-populated
   *  node cites member frames as `@[Shot NNNN]`; those are host inputs, not
   *  references, so they are removed from the vendor prompt and uploaded as
   *  visual references alongside any real reference cited. (Reads happen at
   *  click time, after every earlier write has re-rendered.) */
  const runVideoGen = useCallback(async (nodeId: string, model: string, resolution: string, durationSec: number, params?: Record<string, string>) => {
    const node = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === nodeId);
    // A shot sequence submits its timed multi-shot timeline: the rendered
    // Visuals body (Style/Brand + reference tags) followed by one numbered
    // seconds line per member shot, with every member frame uploaded in order.
    if (gshot.graphSequence) {
      const segments = normalizeSequenceSegments(gshot.graphSequence.segments);
      // The sequence prompt has no brand section: render Style + its text only.
      const renderRefs = promptRefsFor(prod, gshot, { videoprompt: nodeId });
      const withParams = params && Object.keys(params).length ? { params } : {};
      // Magic Sequence Prompt: the written prompt alone, its chips (as wired)
      // the references, and no member frame and no per-scene line. Main sends
      // it references-only; the provider labels each chip by what it uploads.
      if (nodeId === "vid0" && sequencePromptMode(gshot.graphSequence) === "magic") {
        const targetSec = gshot.graphSequence.magic?.targetSec;
        const prompt = reconcileRefTags(prod, gshot, { videoprompt: nodeId }, renderPromptText(node?.prompt ?? "", { ...renderRefs, brandAttached: false, brand: "" }));
        onGenerate({
          nodeId,
          prompt,
          model,
          resolution,
          durationSec: durationSec || targetSec || sequenceTotalDuration(segments),
          refIds: [],
          mode: "magic",
          ...(targetSec ? { targetSec } : {}),
          ...withParams,
        });
        return;
      }
      // Scene References: the rendered Visuals body followed by one numbered
      // seconds line per member shot, with every member frame uploaded in
      // order. The Visuals chips upload after the frames, from the prompt
      // text itself (the provider resolves them), so they are not listed as
      // inputs too — listed, a reference uploaded twice.
      // The frame token's number is the frame's position in the upload: the
      // frames go first, in timeline order, and a member with no frame yet
      // uploads nothing (so it gets no framing reference).
      const frameRefs = sequenceFrameRefs(prod, seq);
      const framed = new Set(frameRefs.filter((f) => f.artwork).map((f) => f.id.slice("seqframe:".length)));
      const imageByFrameName = new Map<string, number>();
      let imageNumber = 0;
      const lines = segments.map((s, i) => {
        const k = framed.has(s.shotId) ? ++imageNumber : undefined;
        const name = frameRefs.find((f) => f.id === `seqframe:${s.shotId}`)?.name;
        if (k !== undefined && name) imageByFrameName.set(name.toLowerCase(), k);
        return sequenceSegmentLine({ ...s, prompt: s.prompt.trim() || (framePrompts[s.shotId] ?? "") }, i + 1, k);
      });
      // A member frame cited in the Visuals (`@[Shot 0100]`) names its own
      // upload, numbered as above; it is not a reference the provider knows.
      const visuals = citeSequenceFrameTags(
        renderPromptText(node?.prompt ?? "", { ...renderRefs, brandAttached: false, brand: "" }),
        (name) => imageByFrameName.get(name.toLowerCase()),
      );
      const body = [visuals, ...lines].filter((t) => t && t.trim()).join("\n\n");
      // Legacy plain reference ids stored on the node still ride as inputs
      // (after the frames).
      const legacy = (node?.refIds ?? []).filter((id) => !isVideoGenRef(id));
      onGenerate({
        nodeId,
        prompt: body,
        model,
        resolution,
        // The selector (seeded to the timeline total) wins; fall back to the
        // total when it is somehow unset.
        durationSec: durationSec || sequenceTotalDuration(segments),
        refIds: [...new Set([...segments.map((s) => s.shotId), ...legacy])],
        ...withParams,
      });
      return;
    }
    const { ids, frameNames } = sequenceVideoInputIds(prod, seq, nodeId);
    let promptText = (node?.prompt ?? "").trim() ? node!.prompt : getPromptTemplate("videoMotion");
    for (const name of frameNames) promptText = removeRefTag(promptText, name);
    const prompt = renderPromptText(promptText, promptRefsFor(prod, gshot, { videoprompt: nodeId }));
    onGenerate({ nodeId, prompt, model, resolution, durationSec, refIds: ids, ...(params && Object.keys(params).length ? { params } : {}) });
  }, [prod, seq, gshot, onGenerate, framePrompts]);

  /** Render one edit-video node's prompt and resolve the source clip it edits
   *  (a wired sequence take, a video reference, or the sequence's own take). */
  const runEditVideo = useCallback(async (nodeId: string, model: string, resolution: string, durationSec: number, prompt: string, params?: GenParams) => {
    const node = (seq.graph?.graphVideoNodes ?? []).find((n) => n.id === nodeId);
    const src = node?.source;
    let sourcePath: string | undefined;
    let sourceRefId: string | undefined;
    if (src?.kind === "ref") {
      sourceRefId = src.refId;
      sourcePath = (prod.references ?? []).find((r) => r.id === src.refId)?.mediaPath;
    } else if (src?.kind === "video") {
      sourcePath = sequenceSelectedTake(seq, src.nodeId);
    }
    if (!sourcePath) sourcePath = sequenceSelectedTake(seq);
    const rendered = renderPromptText(
      (node?.prompt ?? "").trim() ? node!.prompt : prompt,
      promptRefsFor(prod, gshot, { editvideoprompt: nodeId })
    );
    onGenerateEditVideo?.({
      nodeId,
      prompt: rendered,
      model,
      resolution: resolution || node?.resolution || "",
      durationSec: durationSec > 0 ? durationSec : (node?.durationSec ?? 0),
      ...(sourcePath ? { sourcePath } : {}),
      ...(sourceRefId ? { sourceRefId } : {}),
      refIds: node?.refIds ?? [],
      ...(params && Object.keys(params).length ? { params } : {}),
    });
  }, [prod, seq, gshot, onGenerateEditVideo]);

  const selectGen = useCallback((kind: "image" | "video" | "edit" | "editvideo" | "upscale", index: number, nodeId?: string) => {
    onGraphField((g) => {
      if (kind === "upscale") {
        return g.graphUpscale?.gens?.[index] ? { graphUpscale: { ...g.graphUpscale, genIndex: index } } : {};
      }
      if (kind === "video") {
        const node = (g.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? g.graphVideoNodes?.[0];
        if (!node?.gens?.[index]) return {};
        return { graphVideoNodes: (g.graphVideoNodes ?? []).map((n) => (n.id === node.id ? { ...n, genIndex: index } : n)) };
      }
      if (kind === "edit") {
        const node = (g.graphEditNodes ?? []).find((n) => n.id === nodeId);
        if (!node?.gens?.[index]) return {};
        return { graphEditNodes: (g.graphEditNodes ?? []).map((n) => (n.id === node.id ? { ...n, genIndex: index } : n)) };
      }
      return g.graphImageGens?.[index] ? { graphImageGenIndex: index } : {};
    });
  }, [onGraphField]);

  const cycleGen = useCallback((kind: "image" | "video" | "edit" | "editvideo" | "upscale", dir: 1 | -1, nodeId?: string) => {
    onGraphField((g) => {
      let items: unknown[] | undefined;
      let cur = 0;
      if (kind === "upscale") { items = g.graphUpscale?.gens; cur = g.graphUpscale?.genIndex ?? 0; }
      else if (kind === "video") {
        const node = (g.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? g.graphVideoNodes?.[0];
        items = node?.gens; cur = node?.genIndex ?? 0;
      } else if (kind === "edit") {
        const node = (g.graphEditNodes ?? []).find((n) => n.id === nodeId);
        items = node?.gens; cur = node?.genIndex ?? 0;
      } else { items = g.graphImageGens; cur = g.graphImageGenIndex ?? 0; }
      if (!items || !items.length) return {};
      const next = (cur + dir + items.length) % items.length;
      if (kind === "upscale") return { graphUpscale: { ...g.graphUpscale!, genIndex: next } };
      if (kind === "video") {
        const node = (g.graphVideoNodes ?? []).find((n) => n.id === nodeId) ?? g.graphVideoNodes?.[0];
        return { graphVideoNodes: (g.graphVideoNodes ?? []).map((n) => (n.id === node!.id ? { ...n, genIndex: next } : n)) };
      }
      if (kind === "edit") {
        const node = (g.graphEditNodes ?? []).find((n) => n.id === nodeId);
        return { graphEditNodes: (g.graphEditNodes ?? []).map((n) => (n.id === node!.id ? { ...n, genIndex: next } : n)) };
      }
      return { graphImageGenIndex: next };
    });
  }, [onGraphField]);

  const frameRefs = useMemo(() => sequenceFrameRefs(prod, seq), [prod, seq]);
  const references = useMemo(
    () => [...(promptRefsForShot(prod, seq.shotIds[0] ?? "") as unknown as GraphRef[]), ...frameRefs],
    [prod, seq.shotIds, frameRefs],
  );

  return (
    <>
    {lengthAsk && (
      <SequenceLengthDialog
        title={lengthAsk === "enter" ? "Magic Sequence Prompt" : "Regenerate the Magic Sequence Prompt"}
        initialSec={lengthPrefill}
        modelLimit={modelLimit}
        confirmLabel={lengthAsk === "enter" ? "Write prompt" : "Regenerate"}
        onConfirm={confirmLength}
        onCancel={() => setLengthAsk(null)}
      />
    )}
    <NodeGraphModal
      prod={prod}
      shot={gshot}
      bust={0}
      prompt={gshot.prompt ?? ""}
      references={references}
      styles={prod.styles ?? []}
      styleValue={gshot.style ?? ""}
      includeBrand={gshot.includeBrandIdentity === true}
      hiddenTools={SEQUENCE_HIDDEN_TOOLS}
      hidePalette
      videoEditUnavailable={videoEditUnavailable}
      subjectLabel={seq.name}
      initialLayout={gshot.graphLayout}
      imageModels={imageModels}
      videoModels={videoModels}
      endFrameModelIds={endFrameModelIds}
      defaultImageModel={prod.openArt?.model ?? "auto"}
      defaultImageResolution={prod.openArt?.resolution ?? "1k"}
      videoBusyNodeIds={busyNodeIds}
      editVideoBusyNodeIds={busyNodeIds}
      readOnly={readOnly}
      onClose={onClose}
      onPromptChange={(value) => onGraphField({ prompt: value })}
      onStyleChange={(style) => onGraphField((g) => ({
        style: style || undefined,
        styleNone: !style,
        ...(g.graph ? { graph: setStyleEdge(g.graph, "composer", !!style) } : {}),
      }))}
      onToggleBrand={(include) => onGraphField((g) => ({
        includeBrandIdentity: include,
        ...(g.graph ? { graph: setBrandEdge(g.graph, "composer", include) } : {}),
      }))}
      onStyleDetached={() => onGraphField((g) => ({
        styleNone: true,
        ...(g.graph ? { graph: setStyleEdge(g.graph, "composer", false) } : {}),
      }))}
      onDropFile={onDropFile}
      onPasteFiles={onPasteFiles}
      onRenameRef={onRenameRef}
      onWaveformColorRef={onWaveformColorRef}
      onGraphField={onGraphField}
      onDocUndo={onDocUndo}
      onDocRedo={onDocRedo}
      canUndo={canUndo}
      canRedo={canRedo}
      historyRestoreTick={historyRestoreTick}
      sequenceFramePrompts={framePrompts}
      sequenceMagic={sequenceMagic}
      onSequenceSegments={setSegments}
      onRevertFramePrompt={revertFramePrompt}
      onSaveLayout={(layout: GraphLayoutPatch, meta) => onGraphField((g) => ({ graphLayout: mergeGraphLayoutPatch(g.graphLayout, layout) }), meta)}
      onRunImageGen={async () => {}}
      onRunVideoGen={runVideoGen}
      onRunEditVideo={runEditVideo}
      generations={generations}
      generationNodeOf={generationNodeOf}
      onFetchRows={onFetchRows}
      onStopRow={onStopRow}
      onAcknowledgeRows={onAcknowledgeRows}
      onRunEditGen={async () => {}}
      onSelectGraphGen={(kind, index, nodeId) => selectGen(kind, index, nodeId)}
      onCycleGraphGen={(kind, dir, nodeId) => cycleGen(kind, dir, nodeId)}
      onDeleteGeneration={onDeleteGeneration ?? (() => {})}
      onSaveGenerationAsReference={onSaveGenerationAsReference ?? (async () => undefined)}
      onVideoStillSaved={onVideoStillSaved}
      onSaveAsReference={(rel) => { void onSaveGenerationAsReference?.(rel); }}
      // ---- Pipes: the output binding is what replaces the span in the
      // animatic/export, so it is persisted on the sequence's graph state.
      onPipeImageToVideo={(nodeId) => patchVideoNode(nodeId, { source: { kind: "imagegen" } })}
      onPipeRefToVideo={(nodeId, refId) => patchVideoNode(nodeId, { source: { kind: "ref", refId } })}
      onUnpipeImageToVideo={(nodeId) => patchVideoNode(nodeId, { source: undefined })}
      onPipeImageToOutput={() => onGraphField({ graphOutputSource: "imagegen", graphOutputRefId: undefined, graphOutputVideoNodeId: undefined, graphOutputEditNodeId: undefined })}
      onPipeVideoToOutput={(nodeId) => onGraphField({ graphOutputSource: "videogen", graphOutputVideoNodeId: nodeId, graphOutputRefId: undefined, graphOutputEditNodeId: undefined })}
      onPipeEditToOutput={(nodeId) => onGraphField({ graphOutputSource: "editgen", graphOutputEditNodeId: nodeId, graphOutputRefId: undefined, graphOutputVideoNodeId: undefined })}
      onPipeRefToOutput={(refId) => onGraphField({ graphOutputSource: "ref", graphOutputRefId: refId, graphOutputVideoNodeId: undefined, graphOutputEditNodeId: undefined })}
      onUnpipeOutput={() => onGraphField({ graphOutputSource: undefined, graphOutputRefId: undefined, graphOutputVideoNodeId: undefined, graphOutputEditNodeId: undefined })}
      onUnpipeImageGen={() => onGraphField((g) => ({
        // The image node's output may feed video nodes; the output feed clears.
        graphVideoNodes: (g.graphVideoNodes ?? []).map((n) => (n.source?.kind === "imagegen" ? { ...n, source: undefined } : n)),
        ...(g.graphOutputSource === "imagegen" ? { graphOutputSource: undefined } : {}),
      }))}
      onUnpipeVideoGen={() => onGraphField((g) => (
        g.graphOutputSource === "videogen" ? { graphOutputSource: undefined, graphOutputVideoNodeId: undefined } : {}
      ))}
      onUnpipeEditGen={(nodeId: string) => onGraphField((g) => ({
        graphVideoNodes: (g.graphVideoNodes ?? []).map((n) => (n.source?.kind === "editgen" && n.source.nodeId === nodeId ? { ...n, source: undefined } : n)),
        ...(g.graphOutputSource === "editgen" && g.graphOutputEditNodeId === nodeId ? { graphOutputSource: undefined, graphOutputEditNodeId: undefined } : {}),
      }))}
      onDetach={onDetach}
    />
    </>
  );
}

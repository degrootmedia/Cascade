/** The Mograph side panels: the assistant chat, the project's images and videos, and export with voiceover. */
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { AssistantComposer, type ComposerCost } from "../components/AssistantComposer.js";
import type { PromptContentHandle } from "../components/PromptContentEditor.js";
import type { PromptReference } from "../components/production/references.js";
import { REF_TAG_SURFACES } from "../components/production/ref-tag-menu.js";
import { Transcript } from "../components/Transcript.js";
import { confirmDestructive } from "../components/ConfirmDialog.js";
import { showImageMenuAt } from "../components/image-context-menu.js";
import { LIBRARY } from "../../../shared/mograph/library.js";
import { outputSize } from "../../../shared/mograph/output.js";
import type { RenderQuality } from "../../../shared/mograph/post.js";
import type { MographSpec } from "../../../shared/mograph/spec.js";
import { currentRevision } from "../../../shared/mograph/storyboard.js";
import { formatCost, imageCost, tripoCost, type GenerationCost, type MographAsset, type MographExport, type ProductionMediaItem, type TtsStatus, type TtsVoice } from "../../../shared/mograph/types.js";
import { dragAsset, dragProductionFile } from "./asset-drag.js";
import type { AssetImport } from "./useAssetImport.js";
import type { MographController } from "./useMographProject.js";
import { ShotPicker, type PickableShot } from "../components/production/ShotPicker.js";
import { ResultActionBar, resultMenuItems, type ResultActionSpec } from "../components/production/ResultActions.js";
import { GenerationMenu, useGenerationMenu } from "../components/generation-menu.js";
import { askReferenceSave } from "../components/NamePromptDialog.js";
import { referenceCategoryCreator } from "../components/reference-category-create.js";
import { openImageSuite } from "../features/suite/suite-handoff.js";
import { collisionFreeRefName, sanitizeReferenceName } from "../../../shared/ref-names.js";
import { ExampleText, exampleRefNames, mographExamples } from "../components/production/reference-examples.js";

const EXAMPLES = [
  "A 6-second title card for a product called Northwind: dark background, the name builds in word by word, a thin accent line draws under it.",
  "A 10-second demo from my screenshot: open on the whole screen, zoom to the main button, highlight it and click it.",
  "A 12-second explainer in three steps: Connect, Automate, Ship. One icon and one short line per step.",
];

const n = (v: number): string => v.toLocaleString("en-US");
/** How long an export took, as a person says it: "8.4 s", "2 min 05 s". */
export const renderTime = (ms: number): string => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")} s`);

/** What a request cost, short: "$0.04 · 2 images billed by OpenArt". */
export function costMoney(c: GenerationCost): string {
  const usd = c.costUsd !== undefined ? `$${c.costUsd < 0.01 ? c.costUsd.toFixed(4) : c.costUsd.toFixed(2)}` : null;
  const money = usd ? (c.estimated ? `about ${usd} (estimate)` : usd) : c.credits ? `${n(c.credits)} credits` : "price not reported";
  return `${money}${imageCost(c)}${tripoCost(c)}`;
}

/**
 * A production with no video: one card to start the first, by describing it (the message goes to the assistant once
 * the video has its name) or empty. `onStart` resolves false when the person cancelled the name.
 */
export function StartCard({ model, references, notice, onStart }: { model: string; references: PromptReference[]; /** Why the last start failed. */ notice: string | null; onStart(text: string | null): Promise<boolean> }) {
  const [text, setText] = useState("");
  const boxRef = useRef<PromptContentHandle>(null);
  const starting = useRef(false);
  // The examples name this production's references when it has some.
  const examples = useMemo(() => mographExamples(references, EXAMPLES), [references]);
  const [firstRef] = exampleRefNames(references, { videos: true }, 1);
  const start = async (message: string | null): Promise<void> => {
    if (starting.current) return;
    starting.current = true;
    try {
      // Started, the editor takes the card's place; cancelled, what was typed stays.
      await onStart(message);
    } finally {
      starting.current = false;
    }
  };
  return (
    <div className="mg-root mg-start" data-testid="mograph-start">
      <div className="mg-start-card">
        <h2>Make a video for this production</h2>
        <p>Describe it and the assistant answers with a storyboard first: the shots, their timing, and what each one shows and says. Once you approve it, the assistant writes the video. You can then fine-tune it by hand and export an MP4.</p>
        <p className="mg-dim">
          Type @ to tag one of the production's references{firstRef ? <>, like <ExampleText text={`@[${firstRef}]`} /></> : ""}: its picture or video goes into the video's assets.
        </p>
        <AssistantComposer
          className="mg-composer"
          value={text}
          onChange={setText}
          references={references}
          tagSurface={REF_TAG_SURFACES.mographChat}
          contentRef={boxRef}
          placeholder="Describe the video. @ tags a reference."
          ariaLabel="Message to Mograph Suite"
          busy={false}
          onSend={() => {
            const t = text.trim();
            if (t) void start(t);
          }}
          onStop={() => undefined}
          model={model}
        />
        <div className="mg-examples">
          {examples.map((ex) => (
            <button
              key={ex}
              className="mg-example"
              onClick={() => {
                setText(ex);
                boxRef.current?.focus();
              }}
            >
              <ExampleText text={ex} />
            </button>
          ))}
        </div>
        <div className="mg-start-empty">
          <button className="mg-btn" data-testid="mograph-start-empty" onClick={() => void start(null)}>
            Start empty
          </button>
          <span className="mg-dim">A blank video, to build by hand or describe later.</span>
        </div>
        {notice && <p className="mg-warn">{notice}</p>}
      </div>
    </div>
  );
}

export function ChatPanel({ ctl, model, references, onAttach, onReviewStoryboard }: { ctl: MographController; model: string; /** The production's references, for @ tags. */ references: PromptReference[]; /** Add files to the video's assets. */ onAttach(): void; onReviewStoryboard(): void }) {
  const [text, setText] = useState("");
  const boxRef = useRef<PromptContentHandle>(null);
  const last = ctl.costs[ctl.costs.length - 1];
  /** The storyboard revision waiting for the user's approval, if one is. */
  const waiting = ctl.storyboard && ctl.storyboard.status !== "approved" ? currentRevision(ctl.storyboard).rev : null;
  const send = (): void => {
    const t = text.trim();
    if (!t || ctl.busy) return;
    setText("");
    void ctl.send(t);
  };
  const cost: ComposerCost | null =
    last && !ctl.busy ? { line: costMoney(last), detail: `${formatCost(last)} via ${last.provider}` } : null;
  return (
    <div
      className="mg-chat"
      onDragStart={(e) => {
        // A generated picture is an asset of the project already.
        const src = (e.target as Element).getAttribute?.("src") ?? "";
        const base = ctl.meta?.assetBase;
        if (base && src.startsWith(base)) dragAsset(e.dataTransfer, decodeURIComponent(src.slice(base.length)), "chat");
      }}
    >
      {ctl.display.length === 0 ? (
        <div className="mg-chat-empty">
          <h3>Describe the video</h3>
          <p>The assistant first answers with a storyboard: the shots, their timing and what each one shows and says. Approve it in the Storyboard tab and the assistant writes the timeline, which you can then fine-tune by hand: drag keyframes, change easing, loop a section, and export an MP4.</p>
          <p className="mg-dim">For a demo of real software, add screenshots or recordings in the Assets tab first. The assistant animates those real pixels; it does not draw the software.</p>
          <div className="mg-examples">
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                className="mg-example"
                onClick={() => {
                  setText(ex);
                  boxRef.current?.focus();
                }}
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <Transcript items={ctl.display} pictures references={references} />
      )}
      {(ctl.check || waiting !== null || (ctl.busy && ctl.progress)) && (
        <div className="mg-status" data-testid="mograph-status">
          {ctl.busy && ctl.progress && (
            <div className="mg-progress" data-testid="mograph-progress" aria-live="polite">
              {ctl.progress}
            </div>
          )}
          {waiting !== null && (
            <div className="mg-board-waiting" data-testid="mograph-storyboard-waiting">
              {`Storyboard revision ${waiting} waits for your approval · `}
              <button className="mg-link" onClick={onReviewStoryboard}>
                Review
              </button>
            </div>
          )}
          {ctl.check && (
            <div className={"mg-check" + (ctl.check.issues.length ? " warn" : " ok")} title={ctl.check.issues.join("\n")}>
              {ctl.check.issues.length === 0 ? "Render check passed" : `Render check: ${ctl.check.issues.length} problem${ctl.check.issues.length === 1 ? "" : "s"}`}
              {" · "}
              {ctl.check.pass === 0 ? "first version" : `fix pass ${ctl.check.pass} of ${ctl.check.maxFixPasses}`}
            </div>
          )}
        </div>
      )}
      <AssistantComposer
        className="mg-composer"
        value={text}
        onChange={setText}
        references={references}
        tagSurface={REF_TAG_SURFACES.mographChat}
        contentRef={boxRef}
        placeholder={ctl.busy ? "The assistant is working…" : "Describe a video or a change. @ tags a reference."}
        ariaLabel="Message to Mograph Suite"
        busy={ctl.busy}
        onSend={send}
        onStop={ctl.stop}
        attach={{ title: "Add pictures, videos or 3D models to this video's assets", disabled: !ctl.meta, onClick: onAttach }}
        cost={cost}
        costTestId="mograph-cost"
        model={model}
      />
    </div>
  );
}

/** Assets that are drawn, not decoded: the app keeps a picture of each beside the project's files. */
const hasThumb = (a: MographAsset): boolean => a.kind === "model" || a.kind === "lottie";

/** An asset's picture is its handle. (Not the whole tile: its file name can be selected.) */
const dragOf = (a: MographAsset) => ({ draggable: true, title: "Drag onto the timeline or the preview to put it in the video", onDragStart: (e: DragEvent) => dragAsset(e.dataTransfer, a.rel, "assets") });

const FROM_GROUPS: Array<[ProductionMediaItem["group"], string]> = [
  ["references", "References"],
  ["models", "3D models"],
  ["images", "Image Suite"],
];

/**
 * The production's own files the video can use: its references' pictures and videos, 3D Suite's models, Image
 * Suite's pictures. Each drags onto the timeline or the preview (or "Add to video" puts it in at the playhead); it
 * is copied into the video's assets first, once per file.
 */
function FromProduction({ id, busy, onInsert }: { id: string; busy: boolean; onInsert(key: string): void }) {
  const [items, setItems] = useState<ProductionMediaItem[] | null>(null);
  useEffect(() => {
    let alive = true;
    window.cascade
      .listMographProductionMedia(id)
      .then((v) => alive && setItems(v))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [id]);
  if (!items) return null;
  return (
    <section className="mg-from" data-testid="mograph-from-production">
      <h4>From this production</h4>
      {items.length === 0 ? (
        <p className="mg-dim">Nothing yet. The production's references, 3D Suite's models and Image Suite's pictures show here, ready to drag into the video.</p>
      ) : (
        FROM_GROUPS.map(([group, label]) => {
          const list = items.filter((i) => i.group === group);
          if (!list.length) return null;
          return (
            <div key={group} className="mg-from-group">
              <h5>{label}</h5>
              <div className="mg-from-grid">
                {list.map((i) => (
                  <figure key={i.key} className="mg-from-tile" data-key={i.key}>
                    <div className="mg-from-pic" draggable title={`Drag ${i.name} onto the timeline or the preview to put it in the video`} onDragStart={(e) => dragProductionFile(e.dataTransfer, i.key)}>
                      {i.thumb ? <img src={i.thumb} alt={i.name} loading="lazy" draggable={false} /> : <span className="mg-from-glyph">{i.kind === "model" ? "3D" : i.kind === "video" ? "Video" : "Picture"}</span>}
                      {i.kind !== "image" && <span className="mg-from-kind">{i.kind === "model" ? "3D" : "Video"}</span>}
                    </div>
                    <figcaption title={i.name}>{i.name}</figcaption>
                    <button className="mg-btn mg-asset-add" disabled={busy} title={i.kind === "video" ? "Put this video in at the playhead" : "Put this in the video, in the middle of the frame"} onClick={() => onInsert(i.key)}>
                      Add to video
                    </button>
                  </figure>
                ))}
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}

export function AssetsPanel({ ctl, files, onInsert, onInsertBuiltIn, onInsertFromProduction }: { ctl: MographController; files: AssetImport; onInsert(asset: MographAsset): void; onInsertBuiltIn(kind: "lottie" | "particles", name: string): void; /** A file of the production into the video (copied into its assets first). */ onInsertFromProduction(key: string): void }) {
  const gridRef = useRef<HTMLDivElement>(null);
  const { error, run, show, addFiles, found, setFound } = files;
  const id = ctl.meta?.id;
  const base = ctl.meta?.assetBase ?? "";
  // Bring what was just dropped or added into view, and mark it for a moment.
  useEffect(() => {
    const tile = found ? Array.from(gridRef.current?.children ?? []).find((t) => (t as HTMLElement).dataset.asset === found) : undefined;
    if (!tile) return;
    tile.scrollIntoView({ block: "nearest" });
    tile.animate?.([{ boxShadow: "0 0 0 2px var(--accent)" }, { boxShadow: "0 0 0 2px transparent" }], { duration: 1800, easing: "ease-in" });
    setFound(null);
  }, [found, setFound, ctl.assets]);
  if (!id) return null;
  const shown = ctl.assets.filter((a) => a.kind !== "audio");
  return (
    <div
      className="mg-assets"
      tabIndex={0}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          addFiles(e.clipboardData.files);
        }
      }}
    >
      <div className="mg-panel-head">
        <button className="mg-btn primary" onClick={() => run(show(window.cascade.addMographAssets(id)))}>
          Add files
        </button>
        <span className="mg-dim">or paste / drop them here</span>
      </div>
      <p className="mg-dim">Images (SVG too), videos, 3D models (GLB, GLTF) and Lottie animations (JSON). Real screenshots and recordings of your product go here. The assistant animates them as they are: pan, zoom, highlight and a cursor on top. Pictures it makes with your art generator appear here too.</p>
      {ctl.importing && (
        <p role="status" data-testid="mograph-importing">
          Preparing {ctl.importing}… A long video can take a few minutes.
        </p>
      )}
      {error && <p className="mg-error">{error}</p>}
      <div className="mg-builtin" data-testid="mograph-builtin">
        <span className="mg-dim">Built in:</span>
        {LIBRARY.lottie.map((e) => (
          <button key={e.id} className="mg-btn" disabled={ctl.busy} title={`${e.what} Added at the playhead, in the middle of the frame.`} onClick={() => onInsertBuiltIn("lottie", e.id)}>
            {e.id}
          </button>
        ))}
        <span className="mg-dim">Particles:</span>
        {LIBRARY.particles.map((e) => (
          <button key={e.id} className="mg-btn" disabled={ctl.busy} title={`${e.what} Added over the whole frame.`} onClick={() => onInsertBuiltIn("particles", e.id)}>
            {e.id}
          </button>
        ))}
      </div>
      {shown.length === 0 && !ctl.importing && <p className="mg-dim">No files yet.</p>}
      <div className="mg-asset-grid" ref={gridRef}>
        {shown.map((a) => (
          <figure key={a.rel} className="mg-asset" data-asset={a.rel}>
            {a.kind === "video" ? (
              // Half a second in: many videos start on black.
              <video src={`${base}${encodeURIComponent(a.rel)}#t=0.5`} aria-label={a.name} preload="metadata" muted {...dragOf(a)} />
            ) : hasThumb(a) ? (
              // The app's picture of the model or animation: the right-click menu saves or copies the picture, and
              // "Open file folder" shows the file itself (pictures and videos get the same menu from main directly).
              <img
                src={`${base}${encodeURIComponent(`thumbs/${a.name}.png`)}`}
                alt={a.name}
                loading="lazy"
                {...dragOf(a)}
                onContextMenu={(e) => showImageMenuAt(e, { src: e.currentTarget.src, previewOf: `${base}${encodeURIComponent(a.rel)}` })}
              />
            ) : (
              <img src={`${base}${encodeURIComponent(a.rel)}`} alt={a.name} loading="lazy" {...dragOf(a)} />
            )}
            <button className="mg-btn mg-asset-add" disabled={ctl.busy} title={a.kind === "video" ? "Put this video in at the playhead" : "Put this in the video, in the middle of the frame"} onClick={() => onInsert(a)}>
              Add to video
            </button>
            <figcaption>
              <span className="mg-asset-name" title={a.rel}>
                {a.rel}
              </span>
              <span className="mg-dim" title={a.prompt}>
                {[a.width && a.height ? `${a.width} × ${a.height}` : "", a.durationMs ? `${(a.durationMs / 1000).toFixed(1)} s` : "", a.kind === "model" ? "3D model" : "", a.kind === "lottie" ? "Lottie animation" : "", a.prompt ? "generated" : ""].filter(Boolean).join(" · ")}
              </span>
              <button
                className="mg-tl-x"
                aria-label={`Remove ${a.name}`}
                title="Remove this file from the video"
                onClick={() =>
                  void confirmDestructive({ title: `Remove ${a.name}?`, body: "The file is deleted from this video.", confirmLabel: "Remove" }).then((ok) => {
                    if (ok) run(window.cascade.deleteMographAsset(id, a.rel));
                  })
                }
              >
                ×
              </button>
            </figcaption>
          </figure>
        ))}
      </div>
      <FromProduction id={id} busy={ctl.busy} onInsert={onInsertFromProduction} />
    </div>
  );
}

const narrationOf = (spec: MographSpec): string =>
  [...(spec.narration ?? [])]
    .sort((a, b) => a.t - b.t)
    .map((c) => c.text.trim())
    .filter(Boolean)
    .join("\n");

/** Where the Export tab's files are, in the production folder (main's `store.outDir`). */
const exportRel = (file: string): string => `out/mograph/${file}`;
const NO_SHOTS_YET = "This production has no shots yet: they come from the script.";

/**
 * The Export tab. An export and a saved frame offer what a result offers in every suite (ResultActions), as buttons
 * and on right-click: an export as a shot's clip, a frame as a shot's frame; Save as reference…; a frame in Image
 * Suite; Show in folder; an export's Delete….
 */
export function ExportPanel({
  ctl,
  spec,
  clock,
  shots = [],
  productionId,
  references = [],
  categories = [],
}: {
  ctl: MographController;
  spec: MographSpec;
  clock: { get(): number };
  /** The production's shots, for "Use as clip for shot…" and "Use as frame for shot…". */
  shots?: PickableShot[];
  productionId: string;
  /** The production's references (their names) and categories, for "Save as reference…". */
  references?: PromptReference[];
  categories?: Array<{ id: string; name: string }>;
}) {
  const id = ctl.meta?.id;
  const [error, setError] = useState<string | null>(null);
  /** A shot is being chosen: for an export (its clip) or the saved frame (its frame). */
  const [placing, setPlacing] = useState<{ clip: MographExport } | { frame: string } | null>(null);
  /** What the last action on an export or the frame did. */
  const [done, setDone] = useState<string | null>(null);
  const [still, setStill] = useState<string | null>(null);
  const genMenu = useGenerationMenu();
  const [starting, setStarting] = useState(false);
  /** "draft": a quick export with no bloom and half the particles. */
  const [quality, setQuality] = useState<RenderQuality>("final");
  const [tts, setTts] = useState<TtsStatus | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [voices, setVoices] = useState<TtsVoice[] | null>(null);
  const [voiceId, setVoiceId] = useState(() => {
    try {
      return localStorage.getItem("cascade.mograph.voice") ?? "";
    } catch {
      return "";
    }
  });
  const [voBusy, setVoBusy] = useState(false);
  const [voNote, setVoNote] = useState<{ characters: number; warnings: string[] } | null>(null);
  const clean = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));

  useEffect(() => {
    void window.cascade.getMographTts().then(setTts);
  }, []);
  useEffect(() => {
    if (!tts?.hasKey || voices) return;
    window.cascade
      .listMographVoices()
      .then((v) => {
        setVoices(v);
        setVoiceId((cur) => (cur && v.some((x) => x.id === cur) ? cur : (v[0]?.id ?? "")));
      })
      .catch((e: unknown) => setError(clean(e)));
  }, [tts, voices]);

  if (!id) return null;
  const media = (file: string): string => `cascade-media://${productionId}/${encodeURIComponent(exportRel(file))}`;
  const noShots = shots.length ? null : NO_SHOTS_YET;

  const saveAsReference = async (file: string): Promise<void> => {
    const names = references.map((r) => r.name);
    const base = sanitizeReferenceName(file.replace(/\.[a-z0-9]+$/i, "")) || "Mograph";
    let saved: string | null = null;
    await askReferenceSave({
      title: "Save as reference",
      label: `${/\.mp4$/i.test(file) ? "The video" : "The frame"} becomes a reference. This name is how prompts cite it (@[name]).`,
      initialName: collisionFreeRefName(names, base),
      confirmLabel: "Save reference",
      categories,
      existingNames: names,
      onCreateCategory: referenceCategoryCreator(productionId),
      onConfirm: async (c) => {
        try {
          saved = (await window.cascade.saveProductionFileAsReference(productionId, exportRel(file), { name: c.name, categoryId: c.categoryId })).reference.name;
          return null;
        } catch (e) {
          return clean(e);
        }
      },
    });
    if (saved) setDone(`Saved as the reference @[${saved}]: prompts can tag it.`);
  };
  const deleteExport = async (e: MographExport): Promise<void> => {
    const ok = await confirmDestructive({
      title: `Delete ${e.file}?`,
      body: "The video goes to the Recycle Bin. Shots and references that use it keep their own copy.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      ctl.setExports(await window.cascade.deleteMographExport(id, e.file));
      setDone(null);
    } catch (err) {
      setError(clean(err));
    }
  };
  const exportActions = (e: MographExport): ResultActionSpec => ({
    use: [
      {
        label: "Use as clip for shot…",
        onClick: () => setPlacing({ clip: e }),
        disabled: !!noShots,
        title: noShots ?? "Put this video on a shot: Animatic plays it and Assembly takes it.",
        testId: "mograph-use-in-storyboard",
      },
    ],
    reference: { onClick: () => void saveAsReference(e.file), title: "Copy this video into the production's references", testId: "mograph-export-reference" },
    folder: { onClick: () => void window.cascade.revealMographExport(id, e.file), title: "Show this video's file in the production folder" },
    remove: { onClick: () => void deleteExport(e), title: "Move this video to the Recycle Bin", testId: "mograph-export-delete" },
  });
  const stillActions = (file: string): ResultActionSpec => ({
    use: [
      {
        label: "Use as frame for shot…",
        onClick: () => setPlacing({ frame: file }),
        disabled: !!noShots,
        title: noShots ?? "Make this frame a shot's frame on the storyboard",
        testId: "mograph-still-use-as-frame",
      },
    ],
    reference: { onClick: () => void saveAsReference(file), title: "Copy this frame into the production's references", testId: "mograph-still-reference" },
    edit: { onClick: () => openImageSuite(productionId, { mode: "edit", sourcePath: exportRel(file) }), title: "Start an edit in Image Suite from this frame", testId: "mograph-still-edit" },
    folder: { onClick: () => void window.cascade.revealMographExport(id, file), title: "Show this frame's file in the production folder" },
  });
  /** The right-click's actions: the export's or the frame's, by the file clicked. */
  const menuFile = genMenu.menu?.rel.replace(/^out\/mograph\//, "") ?? null;
  const menuExport = menuFile ? ctl.exports.find((e) => e.file === menuFile) : undefined;
  const menuActions = menuExport ? exportActions(menuExport) : menuFile && menuFile === still ? stillActions(menuFile) : null;

  const st = ctl.exportState;
  const running = st?.phase === "frames" || st?.phase === "encode";
  const narration = narrationOf(spec);
  const stale = !!spec.voiceover && spec.voiceover.text !== narration;
  const frames = Math.max(1, Math.round((spec.meta.durationMs / 1000) * spec.meta.fps));
  /** What "draft" leaves out is only there with post-processing or particles. */
  const hasHeavy = !!spec.post || spec.elements.some((e) => e.type === "particles");

  return (
    <div className="mg-export">
      <section>
        <h4>Export</h4>
        <p className="mg-dim">
          Records the preview frame by frame ({frames} frames at {outputSize(spec).width} × {outputSize(spec).height}, {spec.meta.fps} fps) and assembles an MP4{spec.voiceover ? " with the voiceover" : ""}.
        </p>
        <div className="mg-panel-head">
          {running ? (
            <button className="mg-btn" onClick={() => window.cascade.cancelMographExport(id)}>
              Cancel
            </button>
          ) : (
            <button
              className="mg-btn primary"
              data-testid="mograph-export"
              disabled={ctl.busy || starting}
              onClick={() => {
                setError(null);
                // Off at once: the first progress event arrives a moment later, and a second click must not start a second export.
                setStarting(true);
                void ctl
                  .flush()
                  .then(() => window.cascade.exportMograph(id, hasHeavy ? quality : "final"))
                  .catch((e: unknown) => setError(clean(e)))
                  .finally(() => setStarting(false));
              }}
            >
              Export MP4
            </button>
          )}
          {!running && hasHeavy && (
            <label className="mg-field mg-inline" title="Final: everything. Draft: no glow (bloom) and half the particles, for a quicker look.">
              <span>Quality</span>
              <select value={quality} data-testid="mograph-export-quality" onChange={(e) => setQuality(e.target.value === "draft" ? "draft" : "final")}>
                <option value="final">Final</option>
                <option value="draft">Draft (faster)</option>
              </select>
            </label>
          )}
          {!running && (
            <button
              className="mg-btn"
              data-testid="mograph-export-frame"
              title="Save the frame at the playhead as a PNG"
              onClick={() => {
                setError(null);
                void ctl
                  .flush()
                  .then(() => window.cascade.exportMographFrame(id, clock.get()))
                  .then((r) => {
                    setStill(r.file);
                    setDone(null);
                  })
                  .catch((e: unknown) => setError(clean(e)));
              }}
            >
              Save this frame
            </button>
          )}
          {running && (
            <span className="mg-progress" role="status">
              {st?.phase === "frames" ? `Recording frame ${st.done ?? 0} of ${st.total ?? frames}` : "Assembling the video…"}
            </span>
          )}
        </div>
        {running && <progress className="mg-bar" max={st?.total ?? 1} value={st?.phase === "frames" ? (st.done ?? 0) : (st?.total ?? 1)} />}
        {error && <p className="mg-error">{error}</p>}
        {still && (
          <div className="mg-still" data-testid="mograph-still">
            <img
              src={media(still)}
              alt={still}
              title="Right-click for what can be done with it"
              onContextMenu={(e) => genMenu.open(e, exportRel(still), { src: media(still), media: "image" })}
            />
            <span className="mg-dim">Saved {still}.</span>
            <ResultActionBar spec={stillActions(still)} buttonClass="mg-btn" className="mg-export-actions" />
          </div>
        )}
        {ctl.exports.length > 0 && (
          <ul className="mg-exports" data-testid="mograph-exports">
            {[...ctl.exports].reverse().map((e) => (
              <li key={e.file + e.at} data-file={e.file} title="Right-click for what can be done with it" onContextMenu={(ev) => genMenu.open(ev, exportRel(e.file), { src: media(e.file), media: "video" })}>
                <span title={e.file}>{e.file}</span>
                <span className="mg-dim">
                  {(e.durationMs / 1000).toFixed(1)} s · {(e.bytes / 1024 / 1024).toFixed(1)} MB{e.hasAudio ? " · voiceover" : ""}
                  {e.quality === "draft" ? " · draft" : ""}
                  {e.renderMs !== undefined ? ` · rendered in ${renderTime(e.renderMs)}` : ""}
                </span>
                <ResultActionBar spec={exportActions(e)} buttonClass="mg-btn" className="mg-export-actions" />
              </li>
            ))}
          </ul>
        )}
        {done && (
          <p className="mg-dim" role="status" data-testid="mograph-export-status">
            {done}
          </p>
        )}
        <GenerationMenu menu={genMenu.menu} onClose={genMenu.close} extra={menuActions ? resultMenuItems(menuActions, genMenu.close) : undefined} hideFolder={!!menuActions?.folder} />
        {placing && "clip" in placing && (
          <ShotPicker
            title="Use as clip for shot"
            note={`${placing.clip.file} becomes the shot's clip. What the shot showed stays in its node graph.`}
            shots={shots}
            onCancel={() => setPlacing(null)}
            onPick={async (shot) => {
              const r = await window.cascade.useMographInStoryboard(id, placing.clip.file, shot.id);
              setDone(`Shot ${r.shot} plays ${r.reference} now, in Animatic and Assembly.`);
              setPlacing(null);
            }}
          />
        )}
        {placing && "frame" in placing && (
          <ShotPicker
            title="Use as frame for shot"
            note="The frame becomes the shot's frame. What the shot showed before stays in its node graph."
            shots={shots}
            onCancel={() => setPlacing(null)}
            onPick={async (shot) => {
              const r = await window.cascade.useProductionFileAsFrame(productionId, exportRel(placing.frame), shot.id);
              setDone(`Shot ${r.shotNumber} shows this frame now, on the storyboard and in the animatic.`);
              setPlacing(null);
            }}
          />
        )}
      </section>

      <section>
        <h4>Voiceover</h4>
        {narration ? <pre className="mg-narration">{narration}</pre> : <p className="mg-dim">This video has no narration yet. Ask the assistant to "write narration for this video".</p>}
        {tts && !tts.hasKey && (
          <div className="mg-key">
            <p className="mg-dim">Voiceover uses ElevenLabs. Paste an ElevenLabs API key; it is stored in your system keychain and never shown again.</p>
            <div className="mg-panel-head">
              <input type="password" value={keyDraft} placeholder="ElevenLabs API key" aria-label="ElevenLabs API key" autoComplete="off" onChange={(e) => setKeyDraft(e.target.value)} />
              <button
                className="mg-btn primary"
                disabled={!keyDraft.trim()}
                onClick={() => {
                  setError(null);
                  window.cascade
                    .setMographTtsKey(keyDraft.trim())
                    .then((s) => {
                      setKeyDraft("");
                      setVoices(null);
                      setTts(s);
                    })
                    .catch((e: unknown) => setError(clean(e)));
                }}
              >
                Save key
              </button>
            </div>
          </div>
        )}
        {tts?.hasKey && (
          <>
            <div className="mg-panel-head">
              <label className="mg-field">
                <span>Voice</span>
                <select
                  value={voiceId}
                  onChange={(e) => {
                    setVoiceId(e.target.value);
                    try {
                      localStorage.setItem("cascade.mograph.voice", e.target.value);
                    } catch {
                      /* storage unavailable */
                    }
                  }}
                >
                  {!voices && <option value="">Loading voices…</option>}
                  {voices?.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="mg-btn primary"
                disabled={!narration || !voiceId || voBusy || ctl.busy}
                onClick={() => {
                  setError(null);
                  setVoNote(null);
                  setVoBusy(true);
                  void ctl
                    .flush()
                    .then(() => window.cascade.generateMographVoiceover(id, voiceId))
                    .then((r) => setVoNote({ characters: r.characters, warnings: r.warnings }))
                    .catch((e: unknown) => setError(clean(e)))
                    .finally(() => setVoBusy(false));
                }}
              >
                {voBusy ? "Generating…" : spec.voiceover ? "Generate again" : "Generate voiceover"}
              </button>
              {spec.voiceover && (
                <button className="mg-btn" disabled={voBusy} onClick={() => void window.cascade.removeMographVoiceover(id).catch((e: unknown) => setError(clean(e)))}>
                  Remove
                </button>
              )}
            </div>
            <p className="mg-dim">
              Key ending in {tts.keyHint}.{" "}
              <button
                className="mg-link"
                onClick={() =>
                  void window.cascade.setMographTtsKey(null).then((s) => {
                    setVoices(null);
                    setTts(s);
                  })
                }
              >
                Forget this key
              </button>
            </p>
            {spec.voiceover && !stale && <p className="mg-ok">This video has a voiceover. It plays in the preview and is included in the export.</p>}
            {stale && <p className="mg-warn">The narration changed after the voiceover was made. Generate it again to match.</p>}
            {voNote && (
              <p className="mg-dim" data-testid="mograph-vo-cost">
                Voiceover cost: {n(voNote.characters)} characters sent to ElevenLabs (it bills by character).
              </p>
            )}
            {voNote?.warnings.map((w) => (
              <p key={w} className="mg-warn">
                {w}
              </p>
            ))}
          </>
        )}
      </section>

    </div>
  );
}

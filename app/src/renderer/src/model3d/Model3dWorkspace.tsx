/**
 * 3D Suite (beta): a chat with the 3D agent on the left, the models its tools wrote on the right. The models
 * are the files of the working folder, grouped by name (`valve.glb` + `valve.png` is one model, `valve`); a model's
 * picture is the preview its tool rendered. A message can carry pictures for reference (attach, paste or drop them
 * anywhere on the suite) and production references (@, or the attach menu's "Production reference…").
 *
 * One strip across the top holds the setup: the Forma/Tripo toggle, whether Forma is set up and whether Tripo is
 * signed in, each with what to do about it. A model opens in a side panel beside the gallery: its picture, who made
 * it, and what can be done with it, as in the other suites (ResultActions): use it in a Mograph video or its picture
 * as a shot's frame, save its picture as a reference, edit its picture in Image Suite, show it in the folder, rename
 * it, delete it. Picture or 3D: a model with a file three.js reads can be turned and zoomed in 3D.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssistantComposer } from "../components/AssistantComposer.js";
import { confirmDestructive } from "../components/ConfirmDialog.js";
import { askName, askReferenceSave } from "../components/NamePromptDialog.js";
import { referenceCategoryCreator } from "../components/reference-category-create.js";
import { Transcript } from "../components/Transcript.js";
import { XIcon } from "../components/icons.js";
import type { PromptContentHandle } from "../components/PromptContentEditor.js";
import type { PromptReference } from "../components/production/references.js";
import { REF_TAG_SURFACES } from "../components/production/ref-tag-menu.js";
import { ResultActionBar, resultMenuItems, type ResultActionSpec } from "../components/production/ResultActions.js";
import { MographVideoPicker } from "../components/production/MographVideoPicker.js";
import { ShotPicker, type PickableShot } from "../components/production/ShotPicker.js";
import { GenerationMenu, useGenerationMenu } from "../components/generation-menu.js";
import { openImageSuite } from "../features/suite/suite-handoff.js";
import { ExampleText, model3dExamples } from "../components/production/reference-examples.js";
import { hasDraggedFiles } from "../drag-files.js";
import { applyEvent, clearStreaming } from "../../../shared/chat-events.js";
import type { ChatAttachment, DisplayItem } from "../../../shared/ipc.js";
import { MODEL3D_DIR, MODEL3D_MAX_PICTURES, viewableFileOf, blenderUvSteps, fileSize, madeByWords, model3dCostLine, model3dCostMoney, modelNameError, originWords, type Model3dCost, type Model3dExternal, type Model3dAsk, type Model3dMade, type Model3dMode, type Model3dModel, type Model3dOwner, type Model3dServer, type Model3dTexturing, type Model3dTripo, type Model3dViewable } from "../../../shared/model3d.js";
import type { MographMeta } from "../../../shared/mograph/types.js";
import { collisionFreeRefName, sanitizeReferenceName } from "../../../shared/ref-names.js";
import { SegmentedToggle } from "../components/SegmentedToggle.js";
import { RefinePanel, useRefineOpenSetup } from "../components/refine/RefinePanel.js";
import { askedBrief, askedPictures, defaultBrief } from "../components/refine/refine-format.js";
import type { RefineSetupPrefill } from "../../../shared/refine/types.js";
import { isPictureType, toPicture } from "./pictures.js";
import { Viewer3d } from "./Viewer3d.js";
import { usePictureRedraw } from "./picture-redraw.js";
import "./model3d.css";

const NO_REFERENCES: PromptReference[] = [];
const NO_CATEGORIES: Array<{ id: string; name: string }> = [];
const NO_SHOTS: PickableShot[] = [];
/** How the side panel shows a model: its preview picture, or the model itself in 3D. */
type Look = "picture" | "3d";
const LOOKS = [
  { id: "picture" as const, label: "Picture", title: "The preview picture its tool made" },
  { id: "3d" as const, label: "3D", title: "The model itself: drag to turn it, scroll to zoom" },
];
/** The file of a model the viewer shows (a .glb first), or null when it has none three.js reads. */
function viewableFile(model: Model3dModel): { name: string; kind: Model3dViewable; mtimeMs: number } | null {
  const f = viewableFileOf(model);
  return f ? { name: f.name, kind: f.ext, mtimeMs: f.mtimeMs } : null;
}

const EXAMPLES: Record<Model3dMode, string[]> = {
  forma: [
    "A rusted valve wheel from a Soviet-era metro tunnel: five spokes, a thick rim, a hub on a short stem, about 40 cm across.",
    "A heavy metro car door, about 2 m tall: a riveted steel panel with a small round window and a recessed handle.",
    "A product mock-up of a ceramic diffuser bottle with a rounded shoulder and a wooden cap, about 18 cm tall.",
  ],
  tripo: [
    "A weathered wooden treasure chest with iron bands and a brass lock, about 60 cm wide.",
    "A vintage brass desk lamp with a green glass shade.",
    "A stylised cartoon fox sitting upright, orange fur with a white chest.",
  ],
};

/**
 * The modes as the toggle shows them. The toggle decides who builds (2026-12-08): in Forma mode Forma builds every model
 * and Tripo only textures, when the user asks; Tripo mode has all of Tripo Studio.
 */
const MODES = [
  { id: "forma" as const, label: "Forma", title: "Forma builds every model, to exact sizes, locally. Texturing with Tripo waits for you (Tripo Studio credits)" },
  { id: "tripo" as const, label: "Tripo", title: "Tripo Studio does it all: models from words or pictures, textures, rigs, animation, remeshing (Tripo Studio credits)" },
];

/** How Forma gets set up, where the strip and the empty chat say it. */
const FORMA_HOW = "Click “Set up Forma”: Cascade fetches it and adds it for you (once, about a megabyte, over the internet).";
/** What signing in to Tripo means, where the strip and the empty chat say it. */
const TRIPO_HOW = "Sign in with your Tripo Studio account (jobs spend its credits); there is nothing to install.";

type Tone = "ok" | "warn" | "dim";

/** The "Set up Forma" button: under way, or why it did not work. */
export interface FormaSetupState {
  busy: boolean;
  error: string | null;
}

/**
 * Forma's state in the setup strip: its words, its colour, the detail on hover, and the buttons beside it: `setup`
 * has Cascade set Forma up, `settings` opens Settings. A server that is there but failed gets both: Cascade can set
 * its own Forma up again (a fetch that was cut short, a Cascade moved to another folder), and a server of the
 * user's own is theirs to look at.
 */
export function formaStatus(servers: Model3dServer[], setup: FormaSetupState = { busy: false, error: null }): { words: string; tone: Tone; title: string; settings: string | null; setup: string | null } {
  if (setup.busy) return { words: "Forma: setting up…", tone: "dim", title: "Cascade is fetching Forma. This takes a moment, once.", settings: null, setup: null };
  const on = servers.filter((s) => s.connected);
  if (servers.length === 0) return { words: "Forma: not set up", tone: "warn", title: setup.error ?? FORMA_HOW, settings: null, setup: "Set up Forma" };
  if (on.length) return { words: "Forma: ready", tone: "ok", title: on.map((s) => `${s.name} · ${s.toolCount} tools`).join(", "), settings: null, setup: null };
  const failed = servers.find((s) => s.error);
  if (failed) {
    const again = servers.some((s) => s.name === "forma") ? "Set up again" : "Set up Forma";
    return { words: "Forma: error", tone: "warn", title: setup.error ?? failed.error!, settings: "Open Settings", setup: again };
  }
  return { words: "Forma: starting…", tone: "dim", title: "The 3D tools start in the background.", settings: null, setup: null };
}

/** Tripo's state in the setup strip. In Tripo mode a missing sign-in is a warning; in Forma mode Tripo is optional. */
export function tripoStatus(t: Model3dTripo, mode: Model3dMode): { words: string; tone: Tone; title: string } {
  const why = mode === "tripo" ? "Tripo makes the models and their textures, rigs and animation." : "In Forma mode Tripo only textures models, when you ask.";
  switch (t.state) {
    case "connected":
    case "signed-in":
      return { words: "Tripo: signed in", tone: "ok", title: "Tripo Studio, with your own Tripo account" };
    case "connecting":
      return { words: "Tripo: connecting…", tone: "dim", title: "Tripo Studio, with your own Tripo account" };
    case "signing-in":
      return { words: "Tripo: waiting for the browser…", tone: "dim", title: "Sign in to Tripo in the browser, then come back." };
    case "error":
      return { words: "Tripo: error", tone: "warn", title: t.message };
    default:
      return { words: "Tripo: signed out", tone: mode === "tripo" ? "warn" : "dim", title: `${why} ${TRIPO_HOW}${t.message ? ` ${t.message}` : ""}` };
  }
}

/** Who made a gallery model and where it was asked for, as chips: "Tripo", "Mograph Suite · Cave". */
function MadeChips({ made }: { made: Model3dMade }) {
  return (
    <span className="m3-card-made" data-testid="model3d-made-chips">
      <span className={`m3-chip ${made.by}`} title={madeByWords(made)}>
        {made.by === "tripo" ? "Tripo" : "Forma"}
      </span>
      {made.for && (
        <span className="m3-chip for" title={`Asked for by Mograph Suite for “${made.for.projectName}”`}>
          {originWords(made.for)}
        </span>
      )}
    </span>
  );
}

/** A file's address in the page: its mtime keeps the browser from showing an older picture under the same name. */
const fileUrl = (base: string, name: string, mtimeMs: number): string => `${base}${encodeURIComponent(name)}?v=${Math.round(mtimeMs)}`;
const clean = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
/** Escape closes the side panel, but not from a field being typed in (the refinement setup has several). */
const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  // A prompt box (the loop's brief) is a contenteditable; its tag chips are elements inside it.
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || !!el.closest?.('[contenteditable="true"]'));
};
/** The open Blender scene, as a refinement loop names it (one per production: the scene Blender has open). */
const BLENDER_SCENE = { id: "blender-scene", label: "Blender scene" };

/** Why a model changed outside Cascade has Add UVs and Refine off. */
const OUTSIDE_WHY = "Its .glb was changed outside Cascade after its Forma script was saved, so the script no longer builds it.";

/** Packing UVs by hand, where the panel says it (the route for a model Forma cannot unwrap). */
const blenderSteps = (stem: string): string => `${blenderUvSteps(stem)} Cascade checks it again when you come back to this window.`;

/**
 * A model's texturing (2026-12-08): its UVs as checked (Tripo paints onto them, and Cascade sends a model for texturing
 * only with packed ones), how to get them (Add UVs with Forma, or Blender), and "Texture with Tripo…", which starts a
 * message for the user to finish: a texture is always the user's request, and each Tripo job asks first.
 */
function TextureBlock({
  stem,
  texturing,
  checked,
  busy,
  adding,
  tripoReady,
  onAddUvs,
  onTexture,
}: {
  stem: string;
  texturing: Model3dTexturing | null;
  checked: boolean;
  busy: boolean;
  adding: boolean;
  tripoReady: boolean;
  onAddUvs(): void;
  onTexture(): void;
}) {
  const t = texturing;
  /** Forma can add them: a script that still builds the .glb. */
  const canAdd = !!t && t.uvs !== "ready" && t.script && !t.outside;
  return (
    <section className="m3-texture" data-testid="model3d-texture" aria-label="Texture">
      <h5 className="m3-detail-sub">Texture</h5>
      {!t ? (
        <p className="m3-dim">{checked ? "Its UVs cannot be checked now." : "Checking its UVs…"}</p>
      ) : (
        <>
          <p className={`m3-uvs ${t.uvs}`} data-testid="model3d-uvs" title={t.detail || undefined}>
            <span className="m3-uvs-label">UVs</span>
            {t.words}
          </p>
          {t.outside && (
            <p className="m3-dim" data-testid="model3d-outside" title={OUTSIDE_WHY}>
              Changed outside Cascade{t.outside.by ? ` (written by ${t.outside.by})` : ""}.
            </p>
          )}
          {t.uvs === "ready" ? (
            <div className="m3-texture-row">
              <button
                className="m3-texture-go"
                onClick={onTexture}
                disabled={!tripoReady || busy}
                data-testid="model3d-texture-tripo"
                title={!tripoReady ? "Sign in to Tripo first (at the top of 3D Suite)." : busy ? "Wait until the assistant is done." : "Start a message to texture it with Tripo: say the materials and colours, then send. Tripo asks before each job (Tripo Studio credits)."}
              >
                Texture with Tripo…
              </button>
              <span className="m3-dim">{tripoReady ? "Tripo Studio credits; it asks first." : "Needs the Tripo sign-in."}</span>
            </div>
          ) : canAdd ? (
            <>
              <div className="m3-texture-row">
                <button
                  className="m3-texture-go"
                  onClick={onAddUvs}
                  disabled={busy || adding}
                  data-testid="model3d-add-uvs"
                  title={
                    busy && !adding
                      ? "Wait until the assistant is done."
                      : t.uvs === "parts"
                        ? "Cascade packs the UVs of parts that share a material together into one square, so that material's texture lands on each part once. Each material keeps a square of its own. The .glb is replaced only once the shape checks out exactly the same."
                        : "Forma rebuilds the model from its script and unwraps every part, then Cascade packs the parts that share a material together into one square. The .glb is replaced only once the shape checks out exactly the same and the UVs are packed."
                  }
                >
                  {t.uvs === "parts" ? (adding ? "Packing UVs…" : "Pack UVs together") : adding ? "Adding UVs…" : "Add UVs"}
                </button>
                <span className="m3-dim">{t.uvs === "parts" ? "Free. Only the UVs change." : "With Forma, free. The shape stays exactly as it is."}</span>
              </div>
              <details className="m3-blender-hint">
                <summary>Or pack them in Blender</summary>
                <p className="m3-dim">{blenderSteps(stem)} Refine is off for it afterwards, as its Forma script no longer builds it.</p>
              </details>
            </>
          ) : t.uvs === "unreadable" ? (
            <p className="m3-dim m3-blender-hint" data-testid="model3d-blender-hint">
              Export it again as glTF Binary (.glb) with Compression off, over {stem}.glb.
            </p>
          ) : (
            <p className="m3-dim m3-blender-hint" data-testid="model3d-blender-hint">
              {t.script ? "" : "It has no Forma script, so Forma cannot add UVs. "}
              {blenderSteps(stem)}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** "Refresh picture" in a model picture's right-click menu: draw it again from its model file, as that is now. */
function RefreshPictureItem({ stem, file, onClick, close }: { stem: string; file: string; onClick(): void; close(): void }) {
  return (
    <button
      className="ctx-item"
      title={`Draw the picture of ${stem} again from ${file}, as it is now`}
      data-testid="model3d-refresh-picture"
      onClick={() => {
        close();
        onClick();
      }}
    >
      Refresh picture
    </button>
  );
}

/**
 * A model, beside the gallery: its picture, who made it, what can be done with it (the result actions of every
 * suite, also on the picture's right-click), and its files. `locked`: a request of this production is running (it
 * may be writing the model's files), so Rename and Delete wait. A Forma model with its script (`.forma`) can be refined
 * in a loop: Refine shows the loop panel in its place.
 */
/**
 * A Forma model's refinement panel. Its setup opens with what was asked for the model in the 3D chat (the messages as
 * the brief, their attached pictures as goal pictures), read when the panel opens; a model with no record gets the
 * generic brief.
 */
function RefineModel({ productionId, stem, references, prefill }: { productionId: string; stem: string; references: PromptReference[]; prefill: RefineSetupPrefill | null }) {
  const [asked, setAsked] = useState<Model3dAsk[] | null>(null);
  useEffect(() => {
    let live = true;
    setAsked(null);
    const read = typeof window.cascade.model3dAsked === "function" ? window.cascade.model3dAsked(productionId, stem) : Promise.resolve([]);
    read.then(
      (a) => live && setAsked(a),
      () => live && setAsked([])
    );
    return () => {
      live = false;
    };
  }, [productionId, stem]);
  const brief = useMemo(() => (asked ? askedBrief(asked, stem) : null) ?? defaultBrief("forma", stem), [asked, stem]);
  const pictures = useMemo(() => (asked ? askedPictures(asked) : []), [asked]);
  if (!asked) return <p className="rf-dim">Loading…</p>;
  return <RefinePanel productionId={productionId} backend="forma" subject={{ id: stem, label: stem }} defaultBrief={brief} goalPictures={pictures} references={references} prefill={prefill} />;
}

function ModelDetail({
  model,
  mediaBase,
  productionId,
  locked,
  references,
  categories,
  shots,
  look,
  onLook,
  onClose,
  onModels,
  refining,
  onRefine,
  refinePrefill,
  busy,
  tripoReady,
  onTexture,
  redraw,
}: {
  model: Model3dModel;
  mediaBase: string;
  productionId: string;
  locked: boolean;
  /** Its picture drawn again from its model file: being drawn now, why it could not be, and "Refresh picture". */
  redraw: { drawing: boolean; failed?: string; refresh(): void };
  /** A request holds the 3D Suite (any production's): Add UVs and texturing wait. */
  busy: boolean;
  /** Tripo Studio is signed in: the model can go for texturing. */
  tripoReady: boolean;
  /** "Texture with Tripo…": start a message about this model, for the user to finish. */
  onTexture(stem: string): void;
  /** Picture or 3D: the suite keeps the choice from model to model. */
  look: Look;
  onLook(look: Look): void;
  references: PromptReference[];
  categories: Array<{ id: string; name: string }>;
  /** The production's shots, for "Use as frame for shot…". */
  shots: PickableShot[];
  onClose(): void;
  /** The gallery after a rename or delete, and the model to show (null: none). */
  onModels(models: Model3dModel[], show: string | null): void;
  /** The refinement loop panel is showing for this model. */
  refining: boolean;
  onRefine(on: boolean): void;
  /** 3D Suite's agent asked for a loop of this model: the setup opens with what it said. */
  refinePrefill: RefineSetupPrefill | null;
}) {
  // (Keyed by the model's name: another model, or a renamed one, starts with no note.)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** The picker open: a shot for the model's picture, or a Mograph video for the model. */
  const [picking, setPicking] = useState<"shot" | "video" | null>(null);
  const genMenu = useGenerationMenu();
  const main = model.files.find((f) => f.ext === "glb") ?? model.files[0];
  /** The file a Mograph video takes. */
  const glb = model.files.find((f) => f.ext === "glb") ?? model.files.find((f) => f.ext === "gltf");
  /** The picture, as a file of the production. */
  const pictureRel = model.preview ? `${MODEL3D_DIR}/${model.preview}` : null;
  const viewable = viewableFile(model);
  const in3d = look === "3d" && viewable !== null;
  const glbFile = model.files.find((f) => f.ext === "glb");
  const formaFile = model.files.find((f) => f.ext === "forma");
  /** Whether it can be textured: read again whenever its .glb or its script changes (Add UVs, an export from Blender). */
  const [texturing, setTexturing] = useState<Model3dTexturing | null>(null);
  const [checked, setChecked] = useState(false);
  const [addingUvs, setAddingUvs] = useState(false);
  const filesKey = `${glbFile?.mtimeMs ?? 0}:${glbFile?.bytes ?? 0}:${formaFile?.mtimeMs ?? 0}`;
  useEffect(() => {
    let live = true;
    setChecked(false);
    if (!glbFile) {
      setTexturing(null);
      setChecked(true);
      return;
    }
    window.cascade.model3dTexturing(productionId, model.stem).then(
      (t) => {
        if (!live) return;
        setTexturing(t);
        setChecked(true);
      },
      () => {
        if (!live) return;
        setTexturing(null);
        setChecked(true);
      }
    );
    return () => {
      live = false;
    };
    // filesKey stands for the files' state: a change of the .glb or the script reads it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productionId, model.stem, filesKey]);
  const addUvs = async (): Promise<void> => {
    setAddingUvs(true);
    setNote(null);
    // Parts that share a material overlapped each other: only the packing ran ("Pack UVs together").
    const packing = texturing?.uvs === "parts";
    try {
      setTexturing(await window.cascade.addModel3dUvs(productionId, model.stem));
      setNote({
        ok: true,
        text: packing
          ? `Packed together the UVs of ${model.stem}'s parts that share a material. Its shape is unchanged: it can be textured now.`
          : `Added packed UVs to ${model.stem} with Forma. Its shape is unchanged: it can be textured now.`,
      });
    } catch (e) {
      setNote({ ok: false, text: clean(e) });
    } finally {
      setAddingUvs(false);
    }
  };

  const rename = async (): Promise<void> => {
    const name = await askName({ title: "Rename model", initial: model.stem, label: "Its files are renamed too.", confirmLabel: "Rename", validate: modelNameError });
    if (name === null || name.trim() === model.stem) return;
    try {
      onModels(await window.cascade.renameModel3d(productionId, model.stem, name.trim()), name.trim());
    } catch (e) {
      setNote({ ok: false, text: clean(e) });
    }
  };
  const remove = async (): Promise<void> => {
    const n = model.files.length;
    const ok = await confirmDestructive({
      title: `Delete ${model.stem}?`,
      body: `Its ${n === 1 ? "file goes" : `${n} files go`} to the Recycle Bin. Mograph videos that use it keep their own copy.`,
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      onModels(await window.cascade.deleteModel3d(productionId, model.stem), null);
    } catch (e) {
      setNote({ ok: false, text: clean(e) });
    }
  };
  const saveAsReference = async (): Promise<void> => {
    const names = references.map((r) => r.name);
    const base = sanitizeReferenceName(model.stem) || "Model";
    let saved: string | null = null;
    const choice = await askReferenceSave({
      title: "Save as reference",
      label: "The model's picture becomes a reference. This name is how prompts cite it (@[name]).",
      initialName: collisionFreeRefName(names, base),
      confirmLabel: "Save reference",
      categories,
      existingNames: names,
      onCreateCategory: referenceCategoryCreator(productionId),
      onConfirm: async (c) => {
        try {
          saved = (await window.cascade.saveModel3dAsReference(productionId, model.stem, c.name, c.categoryId)).name;
          return null;
        } catch (e) {
          return clean(e);
        }
      },
    });
    if (choice && saved) setNote({ ok: true, text: `Saved as the reference @[${saved}]: storyboard prompts can tag it.` });
  };
  /** The shot picked: the picker stays open (showing any error) until the shot has the picture. */
  const frameShot = async (shotId: string): Promise<void> => {
    if (!pictureRel) return;
    const r = await window.cascade.useProductionFileAsFrame(productionId, pictureRel, shotId);
    setPicking(null);
    setNote({ ok: true, text: `Shot ${r.shotNumber} shows the picture of ${model.stem} now, on the storyboard and in the animatic.` });
  };
  /** The video picked: the model goes into its assets through Mograph Suite's own import (checked, packed, drawn). */
  const addToVideo = async (video: MographMeta): Promise<void> => {
    if (!glb) return;
    const r = await window.cascade.addModel3dToMograph(productionId, video.id, glb.name);
    if (!r.ok) throw new Error(r.error);
    setPicking(null);
    setNote({ ok: true, text: `${model.stem} is in the assets of the Mograph video “${video.title}” now, ready to place.` });
  };

  const noPicture = "This model has no picture yet.";
  const wait = locked ? "Wait until the assistant is done." : undefined;
  const actions: ResultActionSpec = {
    use: [
      {
        label: "Use as frame for shot…",
        onClick: () => setPicking("shot"),
        disabled: !pictureRel || !shots.length,
        title: !pictureRel ? noPicture : !shots.length ? "This production has no shots yet: they come from the script." : "Make the model's picture a shot's frame on the storyboard",
        testId: "model3d-use-as-frame",
      },
      {
        label: "Add to Mograph video…",
        onClick: () => setPicking("video"),
        disabled: !glb,
        title: glb ? "Put the model in a Mograph video's assets, to place as a 3D object" : "Only a .glb or .gltf model can go into a Mograph video.",
        testId: "model3d-to-mograph",
      },
    ],
    reference: { onClick: () => void saveAsReference(), disabled: !pictureRel, title: pictureRel ? "Its picture becomes a production reference, for storyboard prompts to tag" : noPicture, testId: "model3d-save-reference" },
    edit: { onClick: () => pictureRel && openImageSuite(productionId, { mode: "edit", sourcePath: pictureRel }), disabled: !pictureRel, title: pictureRel ? "Start an edit in Image Suite from the model's picture" : noPicture, testId: "model3d-edit" },
    ...(main ? { folder: { onClick: () => void window.cascade.revealModel3dFile(productionId, main.name), title: "Show the model's files in the production folder" } } : {}),
    rename: { onClick: () => void rename(), disabled: locked, title: wait, testId: "model3d-rename" },
    remove: { onClick: () => void remove(), disabled: locked, title: wait, testId: "model3d-delete" },
  };
  /** Forma's script beside the model: a loop can rebuild and revise it. */
  const script = model.files.some((f) => f.ext === "forma");
  /** Its .glb was changed outside Cascade (UVs packed in Blender): its script no longer builds it. */
  const outside = texturing?.outside ?? null;

  if (refining && script) {
    return (
      <aside
        className="m3-detail m3-refining"
        data-testid="model3d-detail"
        aria-label={`Refine ${model.stem}`}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !typing(e.target)) onClose();
        }}
      >
        <header className="m3-detail-head">
          <strong title={model.stem}>Refine {model.stem}</strong>
          <button className="m3-link" onClick={() => onRefine(false)} data-testid="model3d-refine-back">
            Back to the model
          </button>
          <button className="m3-icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
            ×
          </button>
        </header>
        <RefineModel key={`refine:forma:${model.stem}`} productionId={productionId} stem={model.stem} references={references} prefill={refinePrefill} />
      </aside>
    );
  }

  return (
    <aside
      className="m3-detail"
      data-testid="model3d-detail"
      aria-label={`Model ${model.stem}`}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !typing(e.target)) onClose();
      }}
    >
      <header className="m3-detail-head">
        <strong title={model.stem}>{model.stem}</strong>
        <button className="m3-icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </header>
      {viewable && <SegmentedToggle className="m3-look" ariaLabel="Show the model as" testId="model3d-look" choices={LOOKS} active={in3d ? "3d" : "picture"} onSelect={onLook} />}
      {in3d ? (
        <Viewer3d url={fileUrl(mediaBase, viewable.name, viewable.mtimeMs)} kind={viewable.kind} name={model.stem} />
      ) : model.preview ? (
        <div className="m3-detail-picture">
          <img
            className="m3-detail-img"
            src={fileUrl(mediaBase, model.preview, model.mtimeMs)}
            alt={`Preview of ${model.stem}`}
            title="Right-click for what can be done with it"
            onContextMenu={(e) => pictureRel && genMenu.open(e, pictureRel, { src: `${mediaBase}${encodeURIComponent(model.preview!)}`, media: "image" })}
          />
          {redraw.drawing && <span className="m3-redrawing" data-testid="model3d-redrawing">Updating the picture…</span>}
        </div>
      ) : (
        <div className="m3-noimg">
          {redraw.drawing ? (
            "Drawing a picture…"
          ) : viewable ? (
            <button className="m3-link" onClick={redraw.refresh} disabled={locked} title={locked ? wait : `Draw a picture of ${model.stem} from ${viewable.name}`} data-testid="model3d-draw-picture">
              Draw a picture
            </button>
          ) : (
            "No preview"
          )}
        </div>
      )}
      {redraw.failed && (
        <p className="m3-error" role="status" data-testid="model3d-redraw-failed">
          The picture could not be drawn again: {redraw.failed}
        </p>
      )}
      {model.made && (
        <span className="m3-dim m3-detail-made" data-testid="model3d-made">
          Made by {madeByWords(model.made)}
          {model.made.for ? `, asked for by Mograph Suite for “${model.made.for.projectName}”` : ""}
          {model.made.at ? `, ${new Date(model.made.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}
        </span>
      )}
      <ResultActionBar spec={actions} className="m3-detail-actions" />
      {script && (
        <div className="m3-refine-entry">
          <button
            className="m3-refine-open"
            onClick={() => onRefine(true)}
            disabled={!!outside}
            data-testid="model3d-refine"
            title={outside ? `${OUTSIDE_WHY} A refinement loop rebuilds the model from that script, so it would undo the change.` : "Keep improving this model in bounded passes: Cascade works on a copy, and the gallery model changes only when you accept a result"}
          >
            Refine…
          </button>
          <span className="m3-dim">{outside ? "Off: the model was changed outside Cascade." : "Keep improving it in bounded passes, on a copy."}</span>
        </div>
      )}
      {glbFile && (
        <TextureBlock
          stem={model.stem}
          texturing={texturing}
          checked={checked}
          busy={busy}
          adding={addingUvs}
          tripoReady={tripoReady}
          onAddUvs={() => void addUvs()}
          onTexture={() => onTexture(model.stem)}
        />
      )}
      {note && (
        <p className={note.ok ? "m3-dim" : "m3-error"} role="status" data-testid="model3d-note">
          {note.text}
        </p>
      )}
      <h5 className="m3-detail-sub">Files</h5>
      <ul className="m3-files">
        {model.files.map((f) => (
          <li key={f.name}>
            <button className="m3-link" onClick={() => void window.cascade.revealModel3dFile(productionId, f.name)} title="Show in folder">
              {f.name}
            </button>
            <span className="m3-dim">{fileSize(f.bytes)}</span>
          </li>
        ))}
      </ul>
      <GenerationMenu
        menu={genMenu.menu}
        onClose={genMenu.close}
        extra={
          <>
            {resultMenuItems(actions, genMenu.close)}
            {viewable && !locked && !redraw.drawing && (
              <>
                <RefreshPictureItem stem={model.stem} file={viewable.name} onClick={redraw.refresh} close={genMenu.close} />
                <div className="ctx-sep" />
              </>
            )}
          </>
        }
        hideFolder={!!actions.folder}
      />
      {picking === "shot" && (
        <ShotPicker
          title="Use as frame for shot"
          note="The model's picture becomes the shot's frame. What the shot showed before stays in its node graph."
          shots={shots}
          onPick={(shot) => frameShot(shot.id)}
          onCancel={() => setPicking(null)}
        />
      )}
      {picking === "video" && <MographVideoPicker productionId={productionId} what={model.stem} onPick={addToVideo} onCancel={() => setPicking(null)} />}
    </aside>
  );
}

/** `canSee`: whether the chosen model takes pictures (undefined while unknown). */
export function Model3dWorkspace({
  productionId,
  active,
  model,
  canSee,
  references = NO_REFERENCES,
  categories = NO_CATEGORIES,
  shots = NO_SHOTS,
  onOpenSettings,
}: {
  /** The production whose 3D Suite this is. */
  productionId: string;
  active: boolean;
  model: string;
  canSee?: boolean;
  /** The production's references, for the chat's @ tags. */
  references?: PromptReference[];
  /** The production's reference categories, for "Save as reference". */
  categories?: Array<{ id: string; name: string }>;
  /** The production's shots, for "Use as frame for shot…". */
  shots?: PickableShot[];
  onOpenSettings(): void;
}) {
  const [display, setDisplay] = useState<DisplayItem[]>([]);
  const [costs, setCosts] = useState<Model3dCost[]>([]);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<Model3dModel[]>([]);
  const [servers, setServers] = useState<Model3dServer[]>([]);
  const [formaSetup, setFormaSetup] = useState<FormaSetupState>({ busy: false, error: null });
  const [mediaBase, setMediaBase] = useState("");
  const [work, setWork] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [text, setText] = useState("");
  const [pictures, setPictures] = useState<ChatAttachment[]>([]);
  const [pictureNote, setPictureNote] = useState<string | null>(null);
  const [mode, setMode] = useState<Model3dMode>("forma");
  const [tripo, setTripo] = useState<Model3dTripo>({ state: "signed-out" });
  /** A Mograph Suite request that 3D Suite is working on (its own context: not in this chat). */
  const [external, setExternal] = useState<Model3dExternal | null>(null);
  /** The production whose request holds the 3D Suite (one at a time, for every production), or null. */
  const [owner, setOwner] = useState<Model3dOwner | null>(null);
  /** Picture or 3D in the side panel, kept from model to model. */
  const [look, setLook] = useState<Look>("picture");
  /** The model whose refinement loop panel is showing (in its side panel), or null. */
  const [refineStem, setRefineStem] = useState<string | null>(null);
  /** The open Blender scene's loop panel is showing in the side panel (instead of a model). */
  const [sceneOpen, setSceneOpen] = useState(false);
  /** 3D Suite's agent asked for a loop ("keep improving this"): the setup opens with what it said. */
  const [refinePrefill, setRefinePrefill] = useState<RefineSetupPrefill | null>(null);
  useRefineOpenSetup(productionId, ["forma", "blender"], (setup) => {
    if (setup.backend === "blender") {
      setSelected(null);
      setSceneOpen(true);
    } else {
      setSceneOpen(false);
      setSelected(setup.subject.id);
      setRefineStem(setup.subject.id);
    }
    setRefinePrefill(setup);
  });
  /** Files are being dragged over the suite: it says what a drop does. */
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  /** Another production's request holds the 3D Suite: this one waits, and may stop it. */
  const elsewhere = busy && owner !== null && owner.productionId !== productionId ? owner : null;
  const boxRef = useRef<PromptContentHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    try {
      const v = await window.cascade.openModel3d(productionId);
      // During a request the transcript here is the live one, built from its events (the suite stays mounted when
      // hidden); the saved copy would end the reply being streamed and start the rest in a second bubble.
      setDisplay((prev) => (v.busy && prev.length > 0 ? prev : clearStreaming(v.display)));
      setCosts(v.costs);
      setBusy(v.busy);
      setModels(v.models);
      setServers(v.servers);
      setMediaBase(v.mediaBase);
      setWork(v.work);
      setMode(v.mode);
      setTripo(v.tripo);
      setExternal(v.external);
      setOwner(v.owner);
      setLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [productionId]);

  // Read everything again whenever the suite is shown: servers connect in the background.
  useEffect(() => {
    if (active) void reload();
  }, [active, reload]);
  // The window came back (from Blender, say, where a model was exported over its .glb): the gallery as it is on disk.
  useEffect(() => {
    if (!active) return;
    const back = (): void => {
      window.cascade.listModel3dModels(productionId).then(setModels, () => {});
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [active, productionId]);

  useEffect(
    () =>
      window.cascade.onModel3dEvent((event) => {
        // Another production's chat and gallery are not this suite's.
        if ("productionId" in event && event.productionId !== productionId) return;
        switch (event.type) {
          case "agent":
            setDisplay((prev) => applyEvent(prev, event.event));
            break;
          case "busy":
            setBusy(event.busy);
            setOwner(event.owner);
            // The saved conversation is the whole truth once a request ends.
            if (!event.busy) void reload();
            break;
          case "models":
            setModels(event.models);
            break;
          case "cost":
            setCosts((prev) => [...prev, event.cost]);
            break;
          case "notice":
            void reload();
            break;
          case "servers":
            setServers(event.servers);
            break;
          case "tripo":
            setTripo(event.tripo);
            break;
          case "external":
            setExternal(event.external);
            break;
        }
      }),
    [reload, productionId]
  );

  /** Add pictures for reference: only picture files, at most MODEL3D_MAX_PICTURES per message, each shrunk to send. */
  const addPictures = async (files: Iterable<File>): Promise<void> => {
    const list = [...files];
    const usable = list.filter((f) => isPictureType(f.type));
    const notes: string[] = [];
    if (usable.length < list.length) notes.push("Only pictures (PNG, JPEG, WebP or GIF) can be attached.");
    const room = MODEL3D_MAX_PICTURES - pictures.length;
    if (usable.length > room) notes.push(`At most ${MODEL3D_MAX_PICTURES} pictures per message.`);
    const added: ChatAttachment[] = [];
    for (const f of usable.slice(0, Math.max(0, room))) {
      try {
        const p = await toPicture(f);
        if (p) added.push(p);
      } catch (e) {
        notes.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setPictures((prev) => [...prev, ...added].slice(0, MODEL3D_MAX_PICTURES));
    setPictureNote(notes.length ? notes.join(" ") : null);
  };

  const send = (): void => {
    const t = text.trim();
    if ((!t && pictures.length === 0) || busy) return;
    const sent = pictures;
    setText("");
    setPictures([]);
    setPictureNote(null);
    setError(null);
    // Shown at once; the saved conversation replaces it when the request ends.
    setDisplay((prev) => [...prev, { kind: "user", text: t || "Use the attached pictures as reference.", ...(sent.length ? { attachments: sent } : {}) }]);
    void window.cascade.sendModel3d(productionId, t, sent).then((started) => {
      if (!started) void reload();
    });
  };

  /**
   * "Texture with Tripo…" in a model's panel: a message the user finishes with the materials and colours, then sends.
   * What is typed already stays, after it.
   */
  const textureWith = (stem: string): void => {
    const start = `Texture ${stem} with Tripo: `;
    const next = text.trim() ? `${start}${text.trim()}` : start;
    setText(next);
    requestAnimationFrame(() => {
      boxRef.current?.focus();
      boxRef.current?.setSelectionRange(start.length, start.length);
    });
  };

  const newChat = async (): Promise<void> => {
    const ok = await confirmDestructive({ title: "Start a new chat?", body: "The conversation is cleared. The models stay in the gallery and in the folder.", confirmLabel: "New chat", danger: false });
    if (!ok) return;
    try {
      const v = await window.cascade.clearModel3d(productionId);
      setDisplay(v.display);
      setCosts(v.costs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const switchMode = async (next: Model3dMode): Promise<void> => {
    if (next === mode) return;
    setMode(next);
    try {
      const v = await window.cascade.setModel3dMode(productionId, next);
      setMode(v.mode);
      setTripo(v.tripo);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  /** "Set up Forma": when it is done, the suite's servers say so themselves (a `servers` event). */
  const setUpForma = async (): Promise<void> => {
    setFormaSetup({ busy: true, error: null });
    let error: string | null = null;
    try {
      const out = await window.cascade.setupForma();
      if (!out.ok) error = out.error;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    setFormaSetup({ busy: false, error });
  };
  const signIn = async (): Promise<void> => {
    setTripo({ state: "signing-in" });
    setTripo(await window.cascade.signInTripo());
  };
  const signOut = async (): Promise<void> => {
    const ok = await confirmDestructive({ title: "Sign out of Tripo?", body: "Cascade forgets your Tripo sign-in on this computer. The models stay in the gallery.", confirmLabel: "Sign out", danger: false });
    if (!ok) return;
    try {
      setTripo(await window.cascade.signOutTripo());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const formaReady = servers.some((s) => s.connected);
  /** A Blender MCP server is connected: the open scene can be refined in a loop. */
  const blenderReady = servers.some((s) => s.connected && s.kind === "blender");
  const tripoReady = tripo.state === "connected" || tripo.state === "signed-in" || tripo.state === "connecting";
  const last = costs[costs.length - 1];
  const chosen = models.find((m) => m.stem === selected) ?? null;
  /** A request of this production holds the suite: it may be writing the gallery's files. */
  const locked = busy && owner?.productionId === productionId;
  // A picture older than its model file (a .glb exported over it) is drawn again; "Refresh picture" draws one now.
  const redraw = usePictureRedraw({ productionId, mediaBase, models, enabled: active && loaded && !locked, onModels: setModels });
  /** The gallery card whose picture's right-click menu is open (by name). */
  const [cardMenuStem, setCardMenuStem] = useState<string | null>(null);
  const cardMenu = useGenerationMenu();
  const cardMenuModel = cardMenu.menu ? models.find((m) => m.stem === cardMenuStem) ?? null : null;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? models.filter((m) => m.stem.toLowerCase().includes(q)) : models;
  }, [models, query]);
  const forma = formaStatus(servers, formaSetup);
  const tripoNow = tripoStatus(tripo, mode);
  const formaMissing = formaSetup.busy ? "Cascade is setting Forma up…" : formaSetup.error ? `Forma could not be set up. ${formaSetup.error}` : `Forma is not set up yet. ${FORMA_HOW}`;
  /** What is missing before the chosen mode can model, for the empty chat; null when it can. */
  const missing = !loaded ? null : mode === "forma" ? (formaReady ? null : servers.length === 0 ? formaMissing : null) : tripoReady ? null : `Sign in to Tripo first (in the strip above). ${TRIPO_HOW}`;

  return (
    <div
      className="m3-workspace"
      data-testid="model3d-workspace"
      // Pictures dropped anywhere on the suite are attached to the next message. A file dropped here is always taken
      // from the browser (left to it, the window would open the file), and added only when the assistant is free.
      onDragEnter={(e) => {
        if (!hasDraggedFiles(e.dataTransfer)) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!hasDraggedFiles(e.dataTransfer)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDragOver={(e) => {
        if (!hasDraggedFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = busy ? "none" : "copy";
      }}
      onDrop={(e) => {
        dragDepth.current = 0;
        setDragging(false);
        if (!hasDraggedFiles(e.dataTransfer)) return;
        e.preventDefault();
        if (!busy) void addPictures(e.dataTransfer.files);
      }}
    >
      <header className="m3-bar" data-testid="model3d-setup">
        <SegmentedToggle className="m3-mode" ariaLabel="How 3D Suite models" testId="model3d-mode" choices={MODES} active={mode} disabled={busy} onSelect={(m) => void switchMode(m)} />
        {loaded && mode === "forma" && (
          <span className={`m3-state ${forma.tone}`} data-testid="model3d-forma" title={forma.title}>
            {forma.words}
            {forma.setup && (
              <button className="m3-link" data-testid="model3d-forma-setup" onClick={() => void setUpForma()} title={forma.title}>
                {forma.setup}
              </button>
            )}
            {forma.settings && (
              <button className="m3-link" onClick={onOpenSettings} title={forma.title}>
                {forma.settings}
              </button>
            )}
          </span>
        )}
        {loaded && (
          <span className={`m3-state ${tripoNow.tone}`} data-testid="model3d-tripo" title={tripoNow.title}>
            {tripoNow.words}
            {tripo.state === "signing-in" ? (
              <button className="m3-link" onClick={() => window.cascade.cancelTripoSignIn()}>
                Cancel
              </button>
            ) : tripoReady ? (
              <button className="m3-link" onClick={() => void signOut()} disabled={busy} title="Forget the Tripo sign-in on this computer">
                Sign out
              </button>
            ) : (
              <button className={"m3-link" + (mode === "tripo" ? " strong" : "")} onClick={() => void signIn()} data-testid="model3d-tripo-signin" title={TRIPO_HOW}>
                Sign in
              </button>
            )}
          </span>
        )}
        <span className="m3-spacer" />
        <button className="m3-link" onClick={() => void newChat()} disabled={busy || display.length === 0}>
          New chat
        </button>
      </header>
      <div className="m3-main">
        <section className="m3-chat" aria-label="3D Suite chat">
          {elsewhere && (
            <div className="m3-external" data-testid="model3d-elsewhere" role="status">
              <strong>3D Suite is working for {elsewhere.productionName}</strong>
              <span className="m3-external-line">One request runs at a time. This chat can send when it is done.</span>
              <button className="m3-link" onClick={() => window.cascade.stopModel3d()} title={`Stop the request of ${elsewhere.productionName}`}>
                Stop
              </button>
            </div>
          )}
          {external && !elsewhere && (
            <div className="m3-external" data-testid="model3d-external" role="status">
              <strong>Working for {external.from}</strong>
              <span className="m3-external-line" title={`In ${external.mode === "tripo" ? "Tripo" : "Forma"} mode, in a context of its own: this chat does not show it.`}>
                {external.line}
              </span>
              <button className="m3-link" onClick={() => window.cascade.stopModel3d()} title={`Stop: ${external.from}`}>
                Stop
              </button>
            </div>
          )}
          {display.length === 0 ? (
            <div className="m3-empty">
              <h3>Describe a 3D model</h3>
              {missing && (
                <p className="m3-missing" data-testid="model3d-missing">
                  {missing}
                </p>
              )}
              {mode === "tripo" ? (
                <p>Tripo Studio makes the model from your words or a picture and textures it; it can also rig, animate, remesh or export it. The .glb and a preview picture land in the gallery on the right. Each job spends your Tripo Studio credits.</p>
              ) : (
                <p>The assistant builds it with Forma, to exact sizes, and checks that it is a closed, valid solid. The .glb and a preview picture land in the gallery on the right. When you are happy with the shape, texture it with Tripo from the model’s panel (Tripo Studio credits). For a character, a creature or a model made from a picture, switch to Tripo.</p>
              )}
              <p className="m3-dim">Use a preview as a storyboard reference or start frame; open the .glb in Blender or add it to a Mograph video. Mograph Suite can ask for models too: they land in the same gallery.</p>
              <div className="m3-examples">
                {model3dExamples(references, EXAMPLES[mode], mode).map((ex) => (
                  <button
                    key={ex}
                    className="m3-example"
                    onClick={() => {
                      setText(ex);
                      boxRef.current?.focus();
                    }}
                  >
                    <ExampleText text={ex} />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <Transcript items={display} pictures references={references} />
          )}
          {error && (
            <div className="m3-status">
              <div className="m3-error">{error}</div>
            </div>
          )}
          {(pictures.length > 0 || pictureNote) && (
            <div className="attachments m3-pictures" data-testid="model3d-pictures">
              {pictures.map((p, i) => (
                <div key={i} className="attachment" title={p.name}>
                  <img src={p.dataUrl} alt={p.name} />
                  <button aria-label={`Remove ${p.name}`} onClick={() => setPictures((prev) => prev.filter((_, j) => j !== i))}>
                    <XIcon size={11} />
                  </button>
                </div>
              ))}
              {pictures.length > 0 && canSee === false && <span className="attach-warning">{model} can't see pictures: pick a model with image input</span>}
              {pictureNote && <span className="m3-dim">{pictureNote}</span>}
            </div>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            data-testid="model3d-picture-input"
            onChange={(e) => {
              if (e.target.files) void addPictures(e.target.files);
              e.target.value = "";
            }}
          />
          <AssistantComposer
            className="m3-composer"
            value={text}
            onChange={setText}
            references={references}
            tagSurface={REF_TAG_SURFACES.model3dChat}
            contentRef={boxRef}
            placeholder={elsewhere ? `3D Suite is working for ${elsewhere.productionName}…` : external ? `The assistant is working for ${external.from}…` : busy ? "The assistant is working…" : "Describe a model or a change. @ tags a reference."}
            ariaLabel="Message to 3D Suite"
            busy={busy}
            canSendEmpty={pictures.length > 0}
            onSend={send}
            onStop={() => window.cascade.stopModel3d()}
            attach={{ title: "Attach pictures or a production reference", disabled: busy, onClick: () => fileRef.current?.click(), menuLabel: "Pictures from this computer…" }}
            onPaste={(e) => {
              // A pasted picture (a screenshot, a copied image) is attached; pasted text goes in as usual.
              const files = [...e.clipboardData.files].filter((f) => isPictureType(f.type));
              if (!files.length) return;
              e.preventDefault();
              void addPictures(files);
            }}
            cost={last && !busy ? { line: model3dCostMoney(last), detail: `${model3dCostLine(last)} via ${last.provider}` } : null}
            costTestId="model3d-cost"
            model={model}
          />
        </section>

        <section className="m3-gallery" aria-label="3D models">
          <header className="m3-head">
            <strong>Models</strong>
            <span className="m3-dim">{models.length ? `${models.length}` : ""}</span>
            {models.length > 0 && <input className="m3-search" type="search" value={query} placeholder="Find a model" aria-label="Find a model" onChange={(e) => setQuery(e.target.value)} />}
            <span className="m3-spacer" />
            <button className="m3-link" onClick={() => void window.cascade.openModel3dFolder(productionId)} title={work}>
              Open folder
            </button>
          </header>
          <div className="m3-gallery-body">
            <div className="m3-grid-scroll">
              {(blenderReady || sceneOpen) && (
                <button
                  className={"m3-scene" + (sceneOpen ? " selected" : "")}
                  aria-pressed={sceneOpen}
                  data-testid="model3d-blender-scene"
                  title="Refine the scene Blender has open, in bounded passes: Cascade works on a copy of the .blend file"
                  onClick={() => {
                    setSceneOpen(!sceneOpen);
                    setSelected(null);
                  }}
                >
                  <strong>Blender scene</strong>
                  <span className="m3-dim">{blenderReady ? "The scene open in Blender. Refine it in a loop, on a copy." : "Blender is not connected now. Its loops stay here."}</span>
                </button>
              )}
              {models.length === 0 ? (
                <div className="m3-gallery-empty m3-dim">The models the assistant makes appear here.</div>
              ) : shown.length === 0 ? (
                <div className="m3-gallery-empty m3-dim">No model matches “{query.trim()}”.</div>
              ) : (
                <div className="m3-grid" data-testid="model3d-grid">
                  {shown.map((m) => (
                    <button
                      key={m.stem}
                      className={"m3-card" + (m.stem === selected ? " selected" : "")}
                      aria-pressed={m.stem === selected}
                      onClick={() => {
                        setSceneOpen(false);
                        setSelected(m.stem === selected ? null : m.stem);
                      }}
                      data-stem={m.stem}
                      title={redraw.failed[m.stem] ? `The picture could not be drawn again: ${redraw.failed[m.stem]}` : undefined}
                      onContextMenu={(e) => {
                        // The picture's menu: what is done with any picture, and "Refresh picture" from the model file.
                        if (!m.preview && !viewableFileOf(m)) return;
                        setCardMenuStem(m.stem);
                        cardMenu.open(e, `${MODEL3D_DIR}/${m.preview ?? m.stem}`, m.preview ? { src: `${mediaBase}${encodeURIComponent(m.preview)}`, media: "image" } : undefined);
                      }}
                    >
                      {m.preview ? (
                        <span className="m3-card-picture">
                          <img src={fileUrl(mediaBase, m.preview, m.mtimeMs)} alt="" loading="lazy" />
                          {redraw.drawing === m.stem && <span className="m3-redrawing">Updating the picture…</span>}
                        </span>
                      ) : (
                        <span className="m3-noimg">{redraw.drawing === m.stem ? "Drawing a picture…" : "No preview"}</span>
                      )}
                      <span className="m3-card-name">{m.stem}</span>
                      {m.made && <MadeChips made={m.made} />}
                      <span className="m3-card-files">{m.files.map((f) => f.ext).join(" · ")}</span>
                    </button>
                  ))}
                </div>
              )}
              <GenerationMenu
                menu={cardMenu.menu}
                onClose={cardMenu.close}
                extra={
                  cardMenuModel && viewableFileOf(cardMenuModel) && !locked && redraw.drawing !== cardMenuModel.stem ? (
                    <>
                      <RefreshPictureItem stem={cardMenuModel.stem} file={viewableFileOf(cardMenuModel)!.name} onClick={() => redraw.refresh(cardMenuModel.stem)} close={cardMenu.close} />
                      <div className="ctx-sep" />
                    </>
                  ) : undefined
                }
              />
            </div>
            {sceneOpen ? (
              <aside
                className="m3-detail m3-refining"
                data-testid="model3d-scene-detail"
                aria-label="Refine the Blender scene"
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !typing(e.target)) setSceneOpen(false);
                }}
              >
                <header className="m3-detail-head">
                  <strong>Refine the Blender scene</strong>
                  <button className="m3-icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => setSceneOpen(false)}>
                    ×
                  </button>
                </header>
                <RefinePanel key="refine:blender" productionId={productionId} backend="blender" subject={BLENDER_SCENE} defaultBrief={defaultBrief("blender", BLENDER_SCENE.label)} references={references} prefill={refinePrefill?.backend === "blender" ? refinePrefill : null} />
              </aside>
            ) : (
              chosen && (
                <ModelDetail
                  key={chosen.stem}
                  model={chosen}
                  mediaBase={mediaBase}
                  productionId={productionId}
                  locked={locked}
                  redraw={{ drawing: redraw.drawing === chosen.stem, failed: redraw.failed[chosen.stem], refresh: () => redraw.refresh(chosen.stem) }}
                  references={references}
                  categories={categories}
                  shots={shots}
                  look={look}
                  onLook={setLook}
                  onClose={() => {
                    setSelected(null);
                    setRefineStem(null);
                  }}
                  onModels={(next, show) => {
                    setModels(next);
                    setSelected(show);
                  }}
                  busy={busy}
                  tripoReady={tripoReady}
                  onTexture={textureWith}
                  refining={refineStem === chosen.stem}
                  onRefine={(on) => setRefineStem(on ? chosen.stem : null)}
                  refinePrefill={refinePrefill?.backend === "forma" && refinePrefill.subject.id === chosen.stem ? refinePrefill : null}
                />
              )
            )}
          </div>
        </section>
      </div>
      {dragging && (
        <div className="m3-drop" aria-hidden="true">
          <span>{busy ? "Wait until the assistant is done to add pictures." : "Drop pictures to send them with your next message"}</span>
        </div>
      )}
    </div>
  );
}

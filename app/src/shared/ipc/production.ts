/**
 * Production-domain types (master plan step 06 T1).
 *
 * Domain module of `shared/ipc.ts`; the barrel re-exports everything, so
 * `../shared/ipc.js` import paths are unchanged.
 */
import type {
  CameraGridData,
  GenParams,
  GraphLayout,
  Graph,
  GraphEditNode,
  GraphGenItem,
  GraphVideoNode,
  TweenBlock,
  PendingImageGen,
  PendingVideoGen,
  SequenceGraphData,
  UpscaleData,
} from "./graph.js";
import type { ShotSequence } from "./shot-sequence.js";
import type { ProductionTimeline } from "./timeline.js";
import type { MediaEntry } from "../media-registry.js";

export interface ProductionMeta {
  id: string;
  name: string;
  /** Absolute path of the production's own folder. */
  folder: string;
  createdAt: string;
  updatedAt: string;
  /** Highest pipeline step that has produced output (0 = nothing run yet). */
  stepDone: number;
  shotCount: number;
}

/** A storyboard frame's border color tag (right-click menu): a user-managed
 *  status signal painted around the frame. Marker only — no pipeline effect. */
export type ShotColorTag = "green" | "yellow" | "red";

export interface ProductionShot {
  /** Stable identity — survives renumbering and reordering. */
  id: string;
  /** Displayed 4-digit number ("0100"), derived, never the identity. */
  number: string;
  /** Column A: dialogue, VO, or SFX. */
  audio: string;
  /** Column B: what we see. */
  visual: string;
  /** Workspace-relative artwork path once boards exist. */
  artwork?: string;
  /** Previous frames for this shot (workspace-relative paths), newest first,
   * capped at BOARD_HISTORY_CAP. The active frame is always `artwork`. */
  artworkHistory?: string[];
  /** Step 4: workspace-relative path to a generated video for this shot. When
   *  present, the animatic timeline plays it for this shot's duration window. */
  videoPath?: string;
  /** Step 4: mute the clip's own embedded audio in the animatic preview
   *  (speaker button on its timeline block). VO and music are unaffected. */
  muted?: boolean;
  /** Step 4: slip offset into the clip in seconds — the timeline window
   *  stays put while the source frame it opens on shifts (right-drag a
   *  timeline block). Clamped to what the source length allows; absent = 0. */
  videoOffsetSec?: number;
  /** Step 4: planned screen time in seconds (animatic). */
  durationSec?: number;
  /** Optional per-shot render-style override: the id of a ProductionStyle
   *  from the Step 2 set (legacy productions may store raw prompt text —
   *  resolved by name/prompt at generation time). When absent, the master
   *  style (styles[0]) applies. */
  style?: string;
  /** True when the user picked "None" for this shot's render style: the Style
   *  paragraph is suppressed entirely, even though a master style exists. */
  styleNone?: boolean;
  /** Character/product reference ids explicitly attached to this frame in
   *  Step 3 — beyond those auto-matched by name from the shot's text. */
  refIds?: string[];
  /** Auto-matched (by name) character/product ids the user unchecked for this
   *  frame. The entry stays visible so it can be re-checked later; excluded
   *  ids are skipped at generation/export time too. */
  refExcluded?: string[];
  /** The board generation prompt, editable in Step 3. When empty/absent the
   *  prompt is derived from the master/per-shot style, brand, and references;
   *  when set, this exact text drives the shot's generation. */
  prompt?: string;
  /** True once the user has edited `prompt` by hand: a manual prompt survives
   *  script re-ingestion and design changes (it never auto-regenerates). */
  promptManual?: boolean;
  /** Whether the generated prompt includes the production brand identity.
   *  Opt-in: brand identity is excluded by default and only appears when this
   *  is explicitly true. */
  includeBrandIdentity?: boolean;
  /** Per-reference prompt overrides for this frame, keyed by reference id
   *  (character, product, or custom reference). A non-blank entry replaces
   *  that reference's Design-page description in this shot's prompts; an
   *  empty/absent entry falls back to the Design-page text. */
  refPromptOverrides?: Record<string, string>;
  /** Step 3 node graph: last saved node positions + canvas viewport. */
  graphLayout?: GraphLayout;
  /** Step 3 node graph: the persisted wiring (nodes + typed edges). Absent on
   *  legacy shots until the one-time migration (or first connect) builds it;
   *  reads fall back to materializing from flags/text while absent. */
  graph?: Graph;
  /** Step 3 node graph: stored outputs of the image generation node (newest
   *  first), plus the cycled selection index. */
  graphImageGens?: GraphGenItem[];
graphImageGenIndex?: number;
  /** Schema-driven advanced/variant params for the image gen node (keyed by
   *  canonical flag). Optional/additive. */
  graphImageParams?: GenParams;
  /** The image gen node's own model pick (workspace model id). Saved per shot
   *  so the node remembers its choice; falls back to the storyboard master
   *  selector / media default when unset. Optional/additive. */
  graphImageModel?: string;
  /** The image gen node's own resolution pick (e.g. "1k"/"2k"/"4k"). */
  graphImageResolution?: string;
  /** Node graph video generation node: stored clips (newest first) + index.
   *  @deprecated Migrated into `graphVideoNodes[0]` (id "vid0"). */
  graphVideoGens?: GraphGenItem[];
  /** @deprecated Migrated into `graphVideoNodes[0]`. */
  graphVideoGenIndex?: number;
  /** The video-prompt node's text (motion prompt for the video gen node).
   *  @deprecated Migrated into `graphVideoNodes[0].prompt`. */
  graphVideoPrompt?: string;
  /** Per-shot video-gen selections (the classic modal and the graph's video
   *  node both read/write them; they win over the global media-default, so a
   *  change in one shot never propagates to the others).
   *  @deprecated Migrated into `graphVideoNodes[0].*`. */
  graphVideoModel?: string;
  /** @deprecated Migrated into `graphVideoNodes[0].resolution`. */
  graphVideoResolution?: string;
  /** @deprecated Migrated into `graphVideoNodes[0].durationSec`. */
  graphVideoDurationSec?: number;
  /** Schema-driven advanced/variant params for the video gen node (keyed by
   *  canonical flag). Optional/additive — absent on old documents.
   *  @deprecated Migrated into `graphVideoNodes[0].params`. */
  graphVideoParams?: GenParams;
  /** Node graph video-generation nodes (zero or more). The list is the source
   *  of truth; the legacy flat `graphVideo*` fields above migrate into a single
   *  `vid0` entry on load. */
  graphVideoNodes?: GraphVideoNode[];
  /** Which video node feeds the output when `graphOutputSource === "videogen"`. */
  graphOutputVideoNodeId?: string;
  /** Node graph edit-image nodes (zero or more, daisy-chainable). The list is
   *  the source of truth; the legacy flat `graphEdit*` fields below migrate
   *  into a single `edit0` entry on load. */
  graphEditNodes?: GraphEditNode[];
  /** Which edit node feeds the output when `graphOutputSource === "editgen"`. */
  graphOutputEditNodeId?: string;
  /** Which edit node feeds the video node's image input when
   *  `graphEditToVideo` is set.
   *  @deprecated Migrated into `graphVideoNodes[*].source`. */
  graphVideoSourceEditNodeId?: string;
  /** @deprecated Migrated into `graphEditNodes[0].gens`. */
  graphEditGens?: GraphGenItem[];
  /** @deprecated Migrated into `graphEditNodes[0].genIndex`. */
  graphEditGenIndex?: number;
  /** The classic Edit-frame popup's draft prompt. Seeds `graphEditNodes[0]`
   *  on migration; afterwards it is the text for the NEXT classic edit, which
   *  appends a new node to the chain. */
  graphEditPrompt?: string;
  /** @deprecated Migrated into `graphEditNodes[0].source`. */
  graphEditImageSource?: boolean;
  /** @deprecated Migrated into `graphEditNodes[0].source`. */
  graphEditSourceRefId?: string;
  /** Reference ids feeding the video gen node's extra reference inputs (beyond
   *  the main image pipe), in connection order. Only image refs connect.
   *  @deprecated Migrated into `graphVideoNodes[*].refIds`. */
  graphVideoRefIds?: string[];
  /** Whether the image generation node's output also feeds the video node's
   *  image input. Independent of the output feed — the image node can pipe to
   *  the video node AND the output simultaneously.
   *  @deprecated Migrated into `graphVideoNodes[*].source`. */
  graphImageToVideo?: boolean;
  /** Whether an edit-image node's output feeds the video node's image input
   *  (the frame the clip is animated from). Which node is named by
   *  `graphVideoSourceEditNodeId`. Mutually exclusive with `graphImageToVideo`
   *  — the video node's source input accepts any image output, and connecting
   *  one replaces the other.
   *  @deprecated Migrated into `graphVideoNodes[*].source`. */
  graphEditToVideo?: boolean;
  /** A reference feeding the video node's image input (the frame the clip is
   *  animated from). Mutually exclusive with `graphImageToVideo` /
   *  `graphEditToVideo` — the source input accepts one image at a time.
   *  @deprecated Migrated into `graphVideoNodes[*].source`. */
  graphVideoSourceRefId?: string;
  /** Keyframe source ids wired into the in-betweener node's keyframe sockets,
   *  in timeline order (2–5). Each is a bare reference id OR a generation-node
   *  sentinel (`TWEEN_KEY_IMGGEN` / `TWEEN_KEY_EDITGEN`), so keyframes can be
   *  reference images, the image node's selected frame, or the edit node's
   *  selected edit. Each adjacent pair forms an action block (see
   *  `graphTweenBlocks`). */
  graphTweenRefIds?: string[];
  /** Action blocks derived from `graphTweenRefIds` (one per adjacent pair).
   *  Prompts and per-block generation history survive re-derivation when
   *  keyframes are reordered. */
  graphTweenBlocks?: TweenBlock[];
  /** The in-betweener node's video model id ("auto" when Cascade picks). */
  graphTweenModel?: string;
  /** The in-betweener node's output resolution label (e.g. "1080p"). */
  graphTweenResolution?: string;
  /** Node-graph edit-video node: stored edited clips (newest first) + index.
   *  @deprecated Migrated into `graphVideoNodes` (an `ev0` edit-mode entry) by
   *  `migrateEditVideoNodes`; never written any more. */
  graphEditVideoGens?: GraphGenItem[];
  /** @deprecated Migrated into `graphVideoNodes` (`ev0`). */
  graphEditVideoGenIndex?: number;
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.prompt`). */
  graphEditVideoPrompt?: string;
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.model`). */
  graphEditVideoModel?: string;
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.resolution`). */
  graphEditVideoResolution?: string;
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.params`). */
  graphEditVideoParams?: GenParams;
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.refIds`). */
  graphEditVideoRefIds?: string[];
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.source`). */
  graphEditVideoSourceRefId?: string;
  /** @deprecated Migrated into `graphVideoNodes` (`ev0.source`). */
  graphVideoToEditVideo?: boolean;
  /** Schema-driven advanced/variant params for the in-betweener (keyed by
   *  canonical flag; `aspect_ratio` lives here). Optional/additive. */
  graphTweenParams?: GenParams;
  /** The 16-panel camera-grid node's state (sheet path + grid geometry). A
   *  self-contained tool node with no ports; absent until the user drags one
   *  out and generates. Optional/additive. */
  graphCameraGrid?: CameraGridData;
  /** The upscale node's state (source wiring, model picks, output history).
   *  A generator node with a source-image input and an image output; absent
   *  until the user drags one out. Optional/additive. */
  graphUpscale?: UpscaleData;
  /** The shot-sequence canvas's timed timeline. Present only on a sequence's
   *  shot-shaped facade; it turns the canvas's video generator + prompt node
   *  into the timed multi-shot Sequence node (`segments`, one per member shot).
   *  Optional/additive — a normal shot never carries one. */
  graphSequence?: SequenceGraphData;
  /** Workspace-relative path of the last stitched tween output (the single
   *  continuous clip previewed by the output node and the animatic). */
  graphTweenOutput?: string;
  /** True when the stitched preview clip was re-encoded (block codecs
   *  differed, so lossless `-c copy` concat failed). The assembly package
   *  always uses the original per-block clips regardless. */
  graphTweenReencoded?: boolean;
  /** Whether the style node is plugged into the image prompt (composer). When
   *  false the Style paragraph is absent from that prompt but the plug is
   *  remembered — switching the style to None removes the paragraph without
   *  disconnecting. */
  graphStyleConnected?: boolean;
  /** Whether the style node is plugged into the video-prompt node.
   *  @deprecated Migrated into `graphVideoNodes[*].styleConnected`. */
  graphVideoStyleConnected?: boolean;
  /** @deprecated Migrated into the edit node's `styleConnected`. */
  graphEditStyleConnected?: boolean;
  /** Which node is piped into the output (becomes the shot's primary
   *  artwork/videoPath): an image/video generation node, the in-betweener
   *  node, or a reference. The `"editvideo"` member is migration-only — an
   *  edit-video output now rides `"videogen"` + `graphOutputVideoNodeId`
   *  (migrated by `migrateEditVideoNodes`). */
  graphOutputSource?: "imagegen" | "videogen" | "editgen" | "editvideo" | "tween" | "ref" | "upscale";
  /** The reference feeding the output when `graphOutputSource === "ref"`. */
  graphOutputRefId?: string;
  /** One-time marker: classic generations were moved into the gen nodes. */
  graphMigrated?: boolean;
  /** Not written since 2026-12-10. Until then: the one receipt a shot kept
   *  for a picture job that outlived its wait. The next job on the shot took
   *  its place, so an earlier result could no longer be fetched. Receipts
   *  now live in the generation log, one row per job (`ipc/generations.ts`);
   *  one still found here is moved there when the production is opened. */
  pendingImageGen?: PendingImageGen;
  /** The same for a video job. Not written since 2026-12-10. */
  pendingVideoGen?: PendingVideoGen;
  /** True when the shot is disabled in the storyboard (right-click menu):
   *  it stays visible but faded, and is excluded from the animatic timeline
   *  and the Step 5 export. Generation, numbering, and media are untouched,
   *  so re-enabling restores it exactly. */
  disabled?: boolean;
  /** The frame's color tag in the storyboard (right-click menu), painted as
   *  a border in the tag color. A marker only — generation, the animatic,
   *  and export are all unaffected. Absent = untagged. (The short-lived
   *  boolean `complete` marker it replaced reads back as `"green"` via the
   *  read-repair in productions.ts.) */
  colorTag?: ShotColorTag;
  /** True once a re-ingest moved this shot out of the active storyboard into
   *  `Production.outdatedShots`. Its media was relocated to
   *  `boards/outdated/<id>/` so a fresh shot re-using its number can't
   *  overwrite it. Outdated shots keep every field and can be restored. */
  outdated?: boolean;
  /** ISO timestamp of when the shot was moved to the outdated bucket. */
  outdatedAt?: string;
}

export interface ProductionScene {
  /** Scene ordinal 1..N (display only). */
  number: number;
  title: string;
  shots: ProductionShot[];
}

/** Populated by Step 2 (later milestone). */
export interface CharacterSheet {
  id: string;
  name: string;
  /** Script/model names this reference also answers to: an `@[Alias]` tag resolves to this entry (see `resolveRefByTagName` in ref-names.ts). */
  aliases?: string[];
  /** Canonical descriptor prepended to every prompt using this character. */
  key: string;
  /** Reference image (data URL) attached in Step 2. */
  artwork?: string;
  /** Workspace-relative path of the reference image on disk (the modern
   *  storage — images live in referencesDir, not as inline data URLs). */
  imagePath?: string;
  /** Step 2 character builder: the last description + generation settings used
   *  for this character's sheet, so the builder panel can recall them. Re-running
   *  the builder overwrites — no history is kept. */
  builder?: CharacterSheetBuilder;
}

/** The character builder's last-used form state for one character. */
export interface CharacterSheetBuilder {
  /** The character description (as typed/refined) that produced the sheet. */
  description: string;
  /** View layout of the last sheet (front, or front + back). */
  view: CharacterSheetView;
  /** OpenArt model id used ("auto" when Cascade picked). */
  model: string;
  /** Output resolution bucket used. */
  resolution: string;
  /** Schema-driven model options used (absent = vendor defaults). */
  params?: Record<string, string | number | boolean | string[]>;
}

/** A product whose look must stay consistent (label, packaging, hero item). Aliases: script/model names an `@[Alias]` tag may use for it. */
export interface ProductRef {
  id: string;
  name: string;
  /** Reference image (data URL) attached in Step 2. */
  artwork?: string;
  /** Script/model names this reference also answers to (`@[Alias]` → this). */
  aliases?: string[];
  /** Workspace-relative path of the reference image on disk. */
  imagePath?: string;
}

/** What a reference is FOR — governs whether Magic may cast/cite it:
 *  - `subject`: a character, product, or prop that appears in frame.
 *  - `environment`: a set/location/backdrop.
 *  - `style`: look only; prompt/LLM context, never uploaded, never a subject.
 *  - `layout`: blockouts/composition plates; generation inputs, never cast.
 *  - `inspiration`: mood only; never uploaded as a subject.
 *  Absent = infer from name/category (strong signals only), else `subject`. */
export type ReferencePurpose = "subject" | "environment" | "style" | "layout" | "inspiration";

/** A user-added reference (material, texture, mood, hero prop) that must be
 *  applied to specific shots. Created in Step 2; associated to shots in Step 3. */
export interface CustomRef {
  /** Stable identity. */
  id: string;
  /** User label, e.g. "Gondola Interior". */
  name: string;
  /** Reference image (data URL) attached in Step 2. Legacy storage — modern
   *  references keep their image in `imagePath` instead. */
  artwork?: string;
  /** Workspace-relative path of the reference image on disk (referencesDir). */
  imagePath?: string;
  /** Non-image media kind when the reference is a dropped video/audio file. */
  media?: "video" | "audio";
  /** Workspace-relative path of the dropped video/audio file (on disk, not in
   *  the JSON — data URLs are only used for images). */
  mediaPath?: string;
  /** Shot ids this reference applies to. Empty until toggled on specific shots. */
  shotIds?: string[];
  /** User-created category; absent means uncategorized. */
  categoryId?: string;
  /** Script/model names this reference also answers to (`@[Alias]` → this). */
  aliases?: string[];
  /** Style-only override: style-tagged (context only, never uploaded).
   *  Kept in sync with an explicit `purpose` on read. */
  styleOnly?: boolean;
  /** What this reference is for (Magic casting/citation). See ReferencePurpose. */
  purpose?: ReferencePurpose;
  /** One-line "what this image shows" card for Magic binding and tooltips.
   *  User-editable; may be auto-drafted by vision. NOT prompt direction. */
  visualSummary?: string;
  /** Waveform color for an audio reference: a `SEQUENCE_ACCENT_COLORS`
   *  palette id (hex is presentation only). Absent = the `blue` default.
   *  Set from the audio node's right-click menu; follows the file. */
  waveformColor?: string;
}

export interface ReferenceCategory {
  id: string;
  name: string;
  /** "style" refs are style-tagged: prompt context only, never uploaded. */
  kind?: "content" | "style";
  /** Design-step reference tile size for this category: the grid's minimum
   *  tile width in px (the header "Reference size" slider). Absent — the
   *  shape in older projects — renders at the 140px default. */
  tileSize?: number;
}

/** User-chosen name/category from the save-reference popup. Both optional:
 *  an omitted name keeps the caller's auto-generated default, and an
 *  omitted (or unknown) category means uncategorized. */
export interface ReferenceSaveOptions {
  name?: string;
  categoryId?: string;
}

/** The save-reference popup's "New category" answer: the category to save
 *  into, whether it was already there (same name, any letter case — nothing
 *  was added then), and the production as it now stands. */
export interface ReferenceCategoryCreated {
  category: ReferenceCategory;
  existed: boolean;
  production: Production;
}

/** One reference in the project Trash (`<project>/trash/references`). */
export interface ReferenceTrashItem {
  /** The Trash item's id (its folder name) — not the reference's id. */
  id: string;
  refId: string;
  name: string;
  kind: "image" | "video" | "audio" | "none";
  /** ISO time it was trashed. */
  deletedAt: string;
  /** "picture": the reference is still in the panel; this is a picture it
   *  showed before another one replaced it. */
  reason: "delete" | "purge" | "picture";
  /** Bytes its files take in the Trash (0 when it had no file on disk). */
  sizeBytes: number;
  /** Project-relative path of its picture inside the Trash, for a thumbnail. */
  picturePath?: string;
}

export interface ReferenceTrashListing {
  /** The Trash folder, relative to the project folder. */
  dir: string;
  /** Newest first. */
  items: ReferenceTrashItem[];
  totalBytes: number;
}

/** What "Purge unused references" would take, shown before anything moves. */
export interface ReferencePurgePreview {
  /** The references with no use anywhere, in panel order. */
  items: Array<{ id: string; name: string; kind: ReferenceTrashItem["kind"]; category: string; sizeBytes: number }>;
  totalBytes: number;
  /** How many references are kept because something uses them. */
  usedCount: number;
  /** Kept references that carry no in-use icon: the wider check found a use
   *  the icon does not track. Named with the reason, so the panel's Unused
   *  filter and this list never disagree silently. */
  keptWithoutIcon: Array<{ id: string; name: string; reasons: string[] }>;
  /** Unused cards with no picture or media: left alone, since purging them
   *  frees nothing. */
  emptyCards: Array<{ id: string; name: string }>;
}

export interface ReferencePurgeResult {
  production: Production;
  purged: Array<{ id: string; name: string }>;
  /** Previewed references left alone: in use since the preview, or a file that would not move. */
  skipped: Array<{ id: string; name: string; reason: string }>;
  trash: ReferenceTrashListing;
}

/** What happened to one reference in a save to disk ("Save image as…", "Save N references…"). */
export interface ReferenceSaveItem {
  id: string;
  /** The reference's name (empty when it is no longer in the project). */
  name: string;
  /** `saved`: a file was written. `already`: the same file was there, nothing was written. `failed`: see `reason`. */
  status: "saved" | "already" | "failed";
  /** The file's name where it was saved (the reference's name, numbered when another file had it). */
  file?: string;
  /** Why it could not be saved, in words that follow "<name>: ". */
  reason?: string;
}

export interface ReferenceSaveResult {
  /** The folder the files went to. Null: the person closed the dialog, and nothing was saved. */
  folder: string | null;
  /** One entry per reference asked for, in the order asked. */
  items: ReferenceSaveItem[];
}

/** "Rename N references…": what changed, and the project after it. */
export interface ReferenceBulkRenameResult {
  production: Production;
  /** Each reference whose name changed, in the order asked: `to` is the name it has now. */
  renamed: Array<{ id: string; from: string; to: string }>;
}

/** "Delete N references": what went to the Trash, what could not, and the project after it. */
export interface ReferenceBulkDeleteResult {
  production: Production;
  deleted: Array<{ id: string; name: string }>;
  /** Still in the project: the file would not move. Named with the reason. */
  failed: Array<{ id: string; name: string; reason: string }>;
  trash: ReferenceTrashListing;
}

export interface ReferenceRestoreResult {
  production: Production;
  /** The restored reference's id and its name now (renamed if the old name was taken). */
  refId: string;
  name: string;
  trash: ReferenceTrashListing;
}

export interface ReferenceTrashEmptied {
  removed: number;
  /** Names of items that could not be removed (a file held open). */
  failed: string[];
  trash: ReferenceTrashListing;
}

/** A character or prop found during ingest, awaiting explicit user approval. */
export interface SuggestedReference {
  id: string;
  name: string;
  kind: "character" | "product";
  key?: string;
}

/** OpenArt generation choices made on the Step 3 board controls. */
export interface OpenArtBoardConfig {
  /** OpenArt model id, or "auto" for Cascade to pick per run. */
  model: string;
  /** Output resolution bucket fed to the generate tool's sizing param: a tier
   *  the model lists ("1k", "2k", "4k", "8k" on Nano Banana 3). The provider
   *  sends a pick the model does not list as its closest tier. */
  resolution: string;
  /** Quality tier fed to the generate tool's quality param (Higgsfield models
   *  that declare one, e.g. Seedream basic/high). Omitted when the model
   *  declares no quality options — the vendor default then applies. */
  quality?: string;
  /**
   * Per-model, schema-driven option values keyed by canonical flag name
   * (see `CliModelSchema`). Optional and additive — old configs load with
   * `params` undefined and unknown keys from newer schemas are ignored by
   * older readers. The generic arg builder drops values the active model's
   * schema doesn't allow, so switching models never carries stale keys
   * into the next submission.
   */
  params?: Record<string, string | number | boolean | string[]>;
}

/** One named visual style in the Step 2 style set. A production keeps up to 5.
 *  The first entry is the master/fallback style; the named styles populate the
 *  per-shot style dropdown in Storyboard (Step 3). */
export interface ProductionStyle {
  /** Stable identity. */
  id: string;
  /** 1-based display position (1..5). */
  index: number;
  /** Short human label appended after the number (e.g. "Heroic 3D"). */
  name: string;
  /** The full generation prompt for this style. */
  prompt: string;
  /** Workspace-relative path of the style frame (the look anchor reused on
   *  every shot that resolves to this style). Absent = text-only behavior. */
  imagePath?: string;
  /** The seed reused for the board (defaults to the production lookSeed). */
  seed?: number;
  /** How the frame was authored — the UI only auto-regenerates generated frames. */
  frameSource?: "upload" | "generated" | "reference" | "anchor";
  /** Per-style image-model override for style-frame generation. Absent (or
   *  "auto") = inherit the production default (`prod.openArt`). */
  model?: string;
  /** Per-style resolution override for style-frame generation. Absent =
   *  inherit the production default. */
  resolution?: string;
  /** Per-style schema-driven model options (variant, seed, …) for
   *  style-frame generation. Absent/empty = vendor defaults. */
  params?: Record<string, string | number | boolean | string[]>;
  /** An async style-frame job that outlived the generating call (the wait timed
   *  out or a transient transport error hit, but the job keeps rendering
   *  server-side). Kept so the finished frame can be reclaimed via
   *  `production:recheckStyleFrame` instead of paying for a second generation. */
  pendingImageGen?: PendingImageGen;
}

/** One shot whose frames were found in a differently-numbered board folder
 *  (the drift the repair fixes): applying renames `foundFolder` to
 *  `expectedFolder`, rewrites the shot's stored paths, and restores the
 *  output pipe from the node graph when it was lost. */
export interface BoardRelinkProposal {
  shotId: string;
  /** The shot's current number (the folder it should live in). */
  number: string;
  foundFolder: string;
  expectedFolder: string;
  /** The on-disk frame that proved the association (pre-rename path). */
  framePath: string;
}

/** One shot whose output pipe is missing/stale while the node graph still
 *  holds its frame — applying rewires the pipe to the owning node, exactly
 *  what a manual canvas disconnect/reconnect does. No folder move needed. */
export interface BoardPipeRestore {
  shotId: string;
  number: string;
  kind: "imagegen" | "editgen" | "upscale";
  nodeId?: string;
  framePath: string;
}

/** The repair scan over a production whose shot numbers and board folders
 *  drifted apart. Nothing is applied (or deleted) until the user confirms. */
export interface BoardRepairReport {
  relinks: BoardRelinkProposal[];
  pipeRestores: BoardPipeRestore[];
  /** Shots that reference frames, none of which exist anywhere on disk. */
  missing: Array<{ shotId: string; number: string }>;
  /** `boards/<NNNN>` folders no shot in the production owns (and no relink
   *  claims) — surfaced for cleanup, never touched by the repair. */
  orphans: string[];
  /** Shots the scan could not safely propose a relink for (e.g. the expected
   *  folder is already another live shot's). */
  conflicts: Array<{ shotId: string; number: string; reason: string }>;
}

/** True when a shot carries anything worth confirming before delete: written
 *  text/prompts or visible media/generations. Blank shots delete immediately;
 *  anything with Audio/Visual direction, a custom prompt, a frame/history, a
 *  video clip, node-graph generations, tween wiring/output, or a pending frame
 *  job asks first. */
export function shotHasContent(s: ProductionShot): boolean {
  if (s.audio?.trim() || s.visual?.trim()) return true;
  if (s.prompt?.trim() || s.graphVideoPrompt?.trim() || s.graphEditPrompt?.trim()) return true;
  if (s.artwork || (s.artworkHistory?.length ?? 0) > 0) return true;
  if (s.videoPath || s.graphTweenOutput || s.pendingImageGen || s.pendingVideoGen) return true;
  if ((s.graphImageGens?.length ?? 0) > 0) return true;
  if ((s.graphVideoGens?.length ?? 0) > 0) return true;
  if ((s.graphEditGens?.length ?? 0) > 0) return true;
  if (s.graphEditNodes?.some((n) => n.prompt?.trim() || (n.gens?.length ?? 0) > 0 || n.source)) return true;
  if ((s.refIds?.length ?? 0) > 0) return true;
  if ((s.graphTweenRefIds?.length ?? 0) > 0) return true;
  if (s.graphTweenBlocks?.some((b) => b.prompt?.trim() || (b.gens?.length ?? 0) > 0)) return true;
  if (s.graphUpscale?.source || (s.graphUpscale?.gens?.length ?? 0) > 0) return true;
  return false;
}

/** Order a model list by the user's saved arrangement (Settings → Models &
 *  expenses drag-to-reorder). Models missing from the order keep their
 *  relative discovery order after the known ones, so a fresh model appends
 *  instead of jumping. Stable sort — ties never reshuffle. */
export function sortByModelOrder<T>(items: T[], order: string[], id: (t: T) => string): T[] {
  if (!order || !order.length) return items;
  const rank = new Map(order.map((mid, i) => [mid, i]));
  return [...items].sort((a, b) => (rank.get(id(a)) ?? Infinity) - (rank.get(id(b)) ?? Infinity));
}

/** Aspect ratios an image can be asked for (Design's references, Image Suite, Mograph's pictures). */
export type ImageGenAspectRatio = "1:1" | "4:3" | "16:9" | "4:5" | "3:4" | "9:16";

/** Every aspect ratio an image form can offer, in the order it lists them: the three every model is offered, then the upright ones. */
export const IMAGE_ASPECT_RATIOS: readonly ImageGenAspectRatio[] = ["1:1", "4:3", "16:9", "4:5", "3:4", "9:16"];
const UPRIGHT: readonly ImageGenAspectRatio[] = ["4:5", "3:4", "9:16"];

/**
 * The aspect ratios to offer for a model: 1:1, 4:3 and 16:9 always (a model without them gets its own shape), and the
 * upright ones only when the model lists them (`listed`, from its options; unknown lists none).
 */
export function offeredAspectRatios(listed?: readonly string[] | null): ImageGenAspectRatio[] {
  return IMAGE_ASPECT_RATIOS.filter((a) => !UPRIGHT.includes(a) || !!listed?.includes(a));
}

/** An untrusted value as an aspect ratio an image can be asked for, or undefined. */
export function imageAspectRatio(v: unknown): ImageGenAspectRatio | undefined {
  return typeof v === "string" && (IMAGE_ASPECT_RATIOS as readonly string[]).includes(v) ? (v as ImageGenAspectRatio) : undefined;
}

/** Choices made in the reference-image generation/edit modal (Step 2). */
export interface ReferenceImageGenOptions {
  /** OpenArt model id, or "auto" for Cascade to pick. */
  model: string;
  /** Output resolution bucket fed to the generate tool's sizing param. */
  resolution: string;
  /** The desired aspect ratio for the generated image. */
  aspectRatio: ImageGenAspectRatio;
  /** Generation/edit prompt (may contain @[name] reference tags). */
  prompt: string;
  /** Name for a freshly generated reference (ignored when editing). */
  name?: string;
  /** Category the generated reference lands in (ignored when editing). */
  categoryId?: string;
  /** When set, the reference's current image is edited in place. */
  sourceRefId?: string;
  /** Schema-driven advanced/variant params (keyed by canonical flag). */
  params?: GenParams;
}

/** The view layout a character-sheet generation produces: front view only, or
 *  front + back views (both with a face-closeup inset). */
export type CharacterSheetView = "front" | "front-back";

/** Choices made in the Step 2 character-builder panel. The generated image is
 *  attached to a character reference (`prod.characters`), creating the
 *  character when one with that name doesn't exist yet. Sheets are always
 *  generated 16:9. */
export interface CharacterSheetGenOptions {
  /** OpenArt model id, or "auto" for Cascade to pick. */
  model: string;
  /** Output resolution bucket fed to the generate tool's sizing param. */
  resolution: string;
  /** Character name — the sheet is attached to this character. */
  name: string;
  /** The user's description of the character. May cite references with
   *  `@[name]` tags (typed via the editor's @ autocomplete or dropped in from
   *  the references panel); each cited reference is uploaded as a visual input.
   *  The generation prompt always wraps it in the character-sheet framing:
   *  full body shot + face-closeup inset, neutral pose/expression/lighting on a
   *  plain gray background. */
  description: string;
  /** Front only, or front + back (both with the face inset). */
  view: CharacterSheetView;
  /** Schema-driven model options (variant, seed, …); absent = defaults. */
  params?: Record<string, string | number | boolean | string[]>;
}

/** Step 5 assembly configuration + last-run bookkeeping.
 *  `fps`/`width`/`height` describe the exported timeline and the MP4 render;
 *  `exportDir` is workspace-relative (defaults to `<outDir>/assembly`). */
/** Result of a proxy-generation pass (Animatic Expansion Item 6). */
export interface ProxyGenerationResult {
  /** Proxies newly encoded this pass. */
  generated: number;
  /** Sources whose proxy was already up to date. */
  fresh: number;
  /** Source rel paths that failed to encode (originals still preview). */
  failed: string[];
  /** Ready proxies after the pass: source rel → proxy rel. */
  proxies: Record<string, string>;
}

export interface ProductionAssembly {
  fps: number;
  width: number;
  height: number;
  /** Workspace-relative export folder (media + EDL + AEScript + manifest + render). */
  exportDir: string;
  /** ISO timestamp of the last package build (gather + EDL + AEScript + manifest). */
  assembledAt?: string;
  /** Workspace-relative path of the last rendered MP4. */
  renderPath?: string;
  /** ISO timestamp of the last successful render. */
  renderedAt?: string;
  /** Total runtime of the assembled timeline in seconds. */
  totalSec?: number;
  /** Shot numbers rendered as black slots at the last build (no frame, no clip). */
  skippedShots?: string[];
}

/** A free-text card pinned to the reference moodboard. `text` is markdown,
 *  sanitized at render time (never trusted as HTML). */
export interface MoodboardNote {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

/** One reference's placement on the Reference Moodboard canvas. */
export interface MoodboardNodeLayout {
  /** CustomRef id. Layouts whose reference no longer exists are pruned. */
  refId: string;
  /** World coordinates, px. */
  x: number;
  y: number;
  /** Node size, px. Height is stored (not derived) so a node keeps its box
   *  before the media's real aspect is known. */
  w: number;
  h: number;
  /** Stacking order. */
  z: number;
  /** Hidden from the board — the reference itself still exists. */
  hidden?: boolean;
  /** Rotation in degrees (snapped to 15° when Shift is held). */
  rotation?: number;
}

/** A colored, labeled container that groups moodboard references. Created by
 *  multi-selecting nodes and grouping them (Ctrl/Cmd+G); the frame is a region
 *  whose `refIds` travel with it when the frame is dragged. */
export interface MoodboardFrame {
  id: string;
  /** World coordinates of the frame's top-left (header included). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Editable label shown in the frame's header. */
  label: string;
  /** Accent color key (see `MOODBOARD_FRAME_COLORS` in moodboard-layout.ts). */
  color: string;
  /** Member reference ids. Empty frames are pruned on reconcile. */
  refIds: string[];
}

/** PureRef-style reference moodboard layout, persisted per production. Additive
 *  and optional: older documents load with `moodboard` undefined and the board
 *  auto-places every reference it sees. */
export interface MoodboardLayout {
  version: 1;
  nodes: MoodboardNodeLayout[];
  /** Saved viewport so reopening restores the exact view. */
  viewport: { x: number; y: number; zoom: number };
  /** Plain solid or tiled background. */
  background?: "dark" | "mid" | "grid";
  /** Free-text cards pinned to the board. */
  notes?: MoodboardNote[];
  /** Labeled colored groups of references. */
  frames?: MoodboardFrame[];
}

/** One entity in the Magic Prompt Story Bible: a character, product,
 *  location, or prop the whole storyboard must describe consistently.
 *  `refName` binds it to the user's reference (canonical citable name);
 *  absent means the script needs it but no reference exists yet. */
export interface MagicBibleEntity {
  name: string;
  kind: "character" | "product" | "location" | "prop" | "other";
  /** Canonical one-line visual descriptor every shot reuses verbatim. */
  descriptor: string;
  refName?: string;
  /** Every roster reference depicting this entity (groups bind several,
   *  e.g. a gang → Villain 1/2/3). `refName` mirrors the first entry. */
  refNames?: string[];
  /** Who bound this entity: the user (Cast & Sets review), the bible model,
   *  or deterministic auto-binding. User bindings are never overridden. */
  boundBy?: "user" | "model" | "auto";
  confidence?: "high" | "medium" | "low";
  /** Plain-language why ("Matched Villains category", "You mapped this"). */
  bindReason?: string;
  /** The user explicitly confirmed this mapping ("Looks right"). Mapping
   *  edits alone do NOT confirm — the row stays in review until then. */
  confirmed?: boolean;
  /** Other names the script uses for this entity. */
  aliases?: string[];
}

/** Per-scene beat in the Magic Prompt Story Bible. */
export interface MagicBibleScene {
  number: number;
  title: string;
  location?: string;
  timeOfDay?: string;
  beat: string;
  /** Compressed standalone setting sentence for this scene (where we are,
   *  what the surroundings are made of, at what scale) — restated in every
   *  shot prompt so the image model needs no other context. */
  settingAnchor?: string;
}

/** Per-shot storytelling plan in the Magic Prompt Story Bible. */
export interface MagicBibleShotPlan {
  /** Displayed 4-digit shot number ("0100"). */
  number: string;
  /** What this shot does in the story (establish / reveal / payoff / …). */
  purpose: string;
  /** Framing intent (wide/medium/closeup, angle) for rhythm across cuts. */
  framing?: string;
  /** Entity names (bible names) visible in frame. */
  present?: string[];
  /** Canonical reference names this shot MUST cite as `@[Name]`. */
  mustCite: string[];
}

/** The whole-script analysis Magic Prompt generation is grounded in.
 *  Main-owned (generated main-side in one bounded pass over the full
 *  breakdown; whole-document renderer saves never overwrite it). */
export interface MagicBible {
  version: 1;
  synopsis: string;
  /** One-sentence world/setting premise (scale, place, what the world is
   *  made of) that EVERY shot prompt restates — the image model sees one
   *  prompt at a time and has no memory of this bible. */
  worldPremise?: string;
  /** Fill-ins the model chose where the script was silent — user-visible. */
  assumptions: string[];
  scenes: MagicBibleScene[];
  entities: MagicBibleEntity[];
  shotPlans: MagicBibleShotPlan[];
  /** Hash of the inputs (shots + reference roster); mismatch = stale. */
  inputHash: string;
  generatedAt: string;
  model?: string;
}

/** A user's Cast & Sets decision for one bible entity, keyed in
 *  `Production.magicRefDecisions` by normalized entity name. Reapplied
 *  deterministically on every bible regeneration before any model binding. */
export interface MagicRefDecision {
  entityName: string;
  /** Mapped reference ids (empty when text-only or pending creation). */
  refIds: string[];
  textOnly?: boolean;
  /** Explicitly confirmed via "Looks right". Absent on legacy decisions
   *  (treated as confirmed); mapping edits write `false` until confirmed. */
  confirmed?: boolean;
  /** User went off to create this reference (suite/RefGen) — resumable. */
  pendingCreate?: boolean;
  updatedAt: string;
}

/** One cited name no reference resolves (Magic Prompt reconciliation). */
export interface MagicUnresolvedRef {
  /** The name as cited, e.g. "MainCharacter" from `@[MainCharacter]`. */
  citedName: string;
  /** Shot numbers (display) citing it, in storyboard order. */
  shotNumbers: string[];
  /** Deterministically suggested existing reference (canonical name). */
  suggestedRefName?: string;
}

export interface Production {
  meta: ProductionMeta;
  /** Pipeline step the user is focused on (1..5). */
  currentStep: 1 | 2 | 3 | 4 | 5;
  /** Master visual style applied to all generation prompts. */
  visualStyle: string;
  /** Step 2 style set (up to 5 named styles). styles[0] doubles as the master;
   *  when empty, `visualStyle` back-fills the master for older productions. */
  styles: ProductionStyle[];
  scenes: ProductionScene[];
  /**
   * Panels preserved from previous script ingestions: moved to the end of the
   * storyboard, marked `outdated`, and kept fully intact (frames, node graphs,
   * clips, history). They are NOT part of `scenes`, so numbering, generation,
   * animatic, assembly, and `script.md` all ignore them; the Storyboard renders
   * them as a trailing read-only section with restore/delete. Batches
   * accumulate across repeated re-ingests until removed.
   */
  outdatedShots?: ProductionShot[];
  /**
   * Manual board prompts carried across re-ingestion, keyed by shot number.
   * When a re-ingested shot lands on a number that has an entry here (and the
   * user had edited that prompt by hand), the manual text is restored instead
   * of being lost with the old shot list. Cleared per-shot by "refresh".
   */
  promptOverrides?: Record<string, string>;
  characters: CharacterSheet[];
  products: ProductRef[];
  /** User-added per-shot references (materials, textures, hero props). */
  references?: CustomRef[];
  /** Script discoveries shown for approval at the end of Step 1. */
  suggestedReferences?: SuggestedReference[];
  /** User-created groups for manual reference images. */
  referenceCategories?: ReferenceCategory[];
  /** Tile size (px) for the synthesized Uncategorized group, which has no
   *  category record of its own to carry `tileSize`. Same slider semantics
   *  as `ReferenceCategory.tileSize`; absent renders at the 140px default. */
  uncategorizedTileSize?: number;
  /** Step 3 OpenArt generation preferences. */
  openArt?: OpenArtBoardConfig;
  /** @deprecated Legacy one-voiceover model. Audio lives on timeline
   *  audio tracks now; main's load migration turns this into a track
   *  clip and clears the field. Kept so older documents still parse. */
  voiceoverPath?: string;
  /** @deprecated Legacy voiceover volume; migrated onto the bed clip. */
  voiceoverVolume?: number;
  /** @deprecated Legacy background-music slot; migrated to a track clip like voiceoverPath. */
  musicPath?: string;
  /** @deprecated Legacy music volume; migrated onto the bed clip. */
  musicVolume?: number;
  /**
   * Global brand look applied to every frame: up to 5 palette swatches plus an
   * optional font. Set in Design (Step 2); appended to every board prompt.
   */
  brand?: { colors: string[]; font?: string };
  /** Magic Prompt: alternate content-only prompts generated for the full storyboard.
   *  When `magicEnabled` is true the storyboard prompt editors show `magicPrompts`
   *  content instead of the normal/manual prompts; style and brand paragraphs
   *  remain separate. The original prompts stay in `shot.prompt` untouched. */
  magicPrompts?: Record<string, string>;
  magicEnabled?: boolean;
  /** Magic Prompt Story Bible: the whole-script analysis (synopsis,
   *  entities, assumptions, per-shot plans) the bulk Magic pass writes and
   *  per-scene/per-shot generation is grounded in. Main-owned like
   *  `magicPrompts`; absent on productions that never ran the new pass. */
  magicBible?: MagicBible;
  /** Cast & Sets review decisions (user mappings / text-only / pending
   *  creates), keyed by normalized entity name. Main-owned like the bible. */
  magicRefDecisions?: Record<string, MagicRefDecision>;
  /** Cited names the user dismissed in Magic reconciliation ("plain noun,
   *  not a reference") — stored lowercased; renderer-owned via saves. */
  magicDismissedRefs?: string[];
  /** Board-wide storyboard seed: fixed once per production so the same style
   *  frame + frozen model/resolution repeats as closely as the vendor allows. */
  lookSeed?: number;
  /** The approved hero frame the look was locked to (its file backs a style frame). */
  anchorShotId?: string;
  status: Record<number, "todo" | "running" | "done" | "error">;
  /** The source last ingested — a Google Docs URL or a local file path —
   *  refilled into the Step 1 controls so re-ingesting is one click. */
  scriptSource?: string;
  /** Step 5 assembly configuration + last-run bookkeeping. */
  assembly?: ProductionAssembly;
  /**
   * Step 3 storyboard-PDF export settings, remembered per production: the
   * last-used version label + panel layout, and the workspace-relative logo
   * asset (`logoRel`, copied into the production folder on pick) printed in
   * the lower-right corner of every page.
   */
  storyboardPdf?: StoryboardPdfSettings;
  /** The Reference Moodboard (PureRef-style canvas of every custom reference):
   *  node placements, viewport, background, and notes. Optional/additive —
   *  absent on documents that never opened the board. */
  moodboard?: MoodboardLayout;
  /**
   * Shot Sequences: spans of storyboard shots played as one generated clip
   * (each with its own node canvas). Optional/additive — absent on documents
   * that never created one. Renderer-owned except the per-entry video-node
   * generation history (see `applyRendererState`).
   */
  shotSequences?: ShotSequence[];
  /**
   * The multi-track animatic timeline (Animatic Editor Expansion): tracks
   * and non-destructive clips referencing media-registry entries. Optional/
   * additive — absent on documents that predate it, in which case readers
   * derive the equivalent single-track timeline from the shot projection
   * (`seedTimelineFromProduction`) until a timeline-native edit persists
   * one. Renderer-owned via ordinary saves (the moodboard deal); repaired
   * on read by `normalizeTimeline`.
   */
  timeline?: ProductionTimeline;
  /**
   * The media registry (architecture hardening, brief recommendation 1):
   * one stable identity per generated/adopted/imported media file — its
   * current workspace-relative path, kind, origin, and lifecycle state
   * (present/missing/deleted). MAIN-OWNED (fresh-wins in the renderer save
   * merge, like `promptOverrides`); maintained by the media service
   * (`main/media.ts`) and re-bootstrapped from the referenced fields on load.
   * Optional/additive — older documents open with an empty registry and it
   * fills on the first load.
   */
  media?: MediaEntry[];
  assets: { scriptMd: string; boardsDir: string; voiceoverDir: string; musicDir: string; outDir: string; referencesDir: string; assemblyDir: string; /** @deprecated Legacy 3D-model folder (the 3D generator was removed); kept optional so older documents still load. */ modelsDir?: string; /** @deprecated Legacy flat video folder; clips now live in each shot's board folder under `video/`. Read only by the one-time relocation migration. */ videosDir?: string };
  /** Schema version gating the one-time board-artwork migrations (perf 1.2):
   *  when >= PRODUCTION_SCHEMA_VERSION, loadProduction skips the board walk
   *  entirely. Missing/older runs the idempotent migrations once, then stamps. */
  schemaVersion?: number;
  /** Monotonic write revision stamped by saveProduction. Never set by the
   *  renderer — the renderer's applySnapshot guard uses it to reject stale
   *  whole-object snapshots (a prompt-save response produced before an
   *  insert/delete must not overwrite the newer structural state). */
  rev?: number;
}

/** Remembered Step 3 storyboard-PDF export settings (see `Production.storyboardPdf`). */
export interface StoryboardPdfSettings {
  /** Last-used version label (free-typed, e.g. "v3"). */
  version?: string;
  /** 1-panel or 3-panels-per-page layout. */
  panelsPerPage?: 1 | 3;
  /** Workspace-relative logo image copied into the production folder. */
  logoRel?: string;
}

/** Options the renderer passes for one storyboard-PDF export. */
export interface StoryboardPdfExportOptions {
  panelsPerPage: 1 | 3;
  version: string;
}

/** Result of a storyboard-PDF export: saved path (null when cancelled) + updated production. */
export interface StoryboardPdfExportResult {
  filePath: string | null;
  production: Production;
}

/** Options for one style-frame deck export: the selected shots, any order. */
export interface StyleFramePdfExportOptions {
  /** Selected shot ids; the export re-orders them into storyboard order. */
  shotIds: string[];
}

/** Result of a style-frame deck export (selected panels, one frame per page). */
export interface StyleFramePdfExportResult {
  /** Saved path, or null when the Save dialog was cancelled. */
  filePath: string | null;
  /** Pages written (selected panels that have a frame). */
  exported: number;
  /** Selected panels skipped because they have no frame yet. */
  skipped: number;
}

/** Offer attached to a log line after a video generation failed with an
 *  oversize (>720p) video reference attached: one click creates a reusable
 *  `<name>_720p` duplicate reference per ref and retries the submission
 *  with the duplicates swapped in. `mayHaveBilled` is true when a vendor
 *  job was created before the failure, so the retry (a new submission) is
 *  confirmed before it spends. */
export interface Retry720pAction {
  kind: "retry720p";
  shotId: string;
  nodeId?: string;
  surface: "classic" | "videoNode" | "editVideoNode";
  refs: { refId: string; name: string; height: number }[];
  mayHaveBilled: boolean;
}

/** Log line streamed to the Production UI while a step runs. */
export interface ProductionEvent {
  id: string;
  message: string;
  level: "info" | "error" | "done";
  /** Optional user action rendered on the log line (see Retry720pAction). */
  action?: Retry720pAction;
}

/** A reference file was saved over outside Cascade. `shotIds` are the shots
 *  whose frame output copies that reference and were just refreshed. */
export interface ReferencesExternalUpdate {
  productionId: string;
  refId: string;
  refRel: string;
  shotIds: string[];
}

/** A file attached to a chat message (image, PDF, document, etc.). */

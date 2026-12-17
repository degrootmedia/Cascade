# Animatic: several clips (takes) from one shot. Research and recommendation

Status: research done 2026-12-15. **Waiting for the UX direction to be approved. Nothing is built.**

Ask: "add a way for multiple clips from one shot to be added to the animatic in case the user wants to cut between
them. This needs research in the best UX way to implement."

## 1. What Cascade has today (read from code)

The animatic is already a small NLE. Step 4's editor (`components/production/timeline-editor.tsx`) edits a
multi-track `ProductionTimeline` (`shared/ipc/timeline.ts`). Each `TimelineClip` is independent: source in/out,
position, trim/roll/slide/slip, split, speed and ramps, reverse, fades, volume, linked audio, and centred dissolves.
Every edit is one step in the app-wide undo history, which lives in main (`main/production-history.ts`, saved
through `production:save`).

| Fact | Where | Why it matters here |
|---|---|---|
| A clip carries `shotId` as provenance; the strip reads `Shot <number>` | `clipStripLabel` timeline.ts:2098 | Shot identity already exists on the clip |
| An unedited animatic is derived live from the storyboard; the first edit saves it | `effectiveTimeline` timeline.ts:2060 | Old animatics need no migration |
| **Upkeep re-points every clip with a `shotId` to that shot's current Frame Output** (only Step 4/5, saved with `suppress`, so outside undo) | `reconcileTimelineShotMedia` timeline.ts:2116, called at ProductionWorkspace.tsx:1108 | **The blocker.** A clip deliberately showing take B is switched back to the Frame Output |
| "Add clip from shot…" toolbar picker places a shot's **Frame Output** only | timeline-editor.tsx:863-910 | The same take can already be placed twice, but never a different take |
| Split copies every field to both halves (`shotId`, `mediaId`, …) | `splitClipInPlace` timeline.ts:1170 | Two ranges of one take already work |
| No clip context menu: right-click is blocked and **right-drag = slip** | timeline-editor.tsx:691, 1041 | A take menu can't simply go on right-click |
| No drop targets on the timeline; take tiles aren't draggable | boards/NodeGraph/timeline | Drag-and-drop would be new plumbing |
| Takes: `graphVideoNodes[].gens`, **newest first, capped at 20**; tile numbers are `index+1`, so **"take 3" changes every time a new take lands** | pipeline.ts:2772, NodeGraphModal.tsx:2834 | Take labels need a stable identity |
| Durable take identity is `GraphGenItem.mediaId` (paths are renamed on renumber) | graph.ts:683, media-registry | Pin a clip by `mediaId` (+ `srcRel` transport) |
| `select` tag ("Tag as select (export with assembly)") exists on video takes, menu-only, no badge; it exports the take to `clips/selects/` | generation-menu.tsx:100, assembly.ts:478 | The only existing "approved take" signal |
| **No thumbs-up/down or any rating exists** on takes (only a shot-level `colorTag`) | none | Ratings would be new (decision D2) |
| `GenerationMenu` has an unused `extra` slot on production surfaces | generation-menu.tsx:64 | Easy home for "Add to animatic…" |
| Deletion guard (`generationInUse`) is shot-scoped and doesn't know the timeline | generations.ts:102 | A pinned take could be deleted from under the cut |
| `productionMediaRefs` doesn't list timeline clip paths; renumber/delete/outdated moves don't patch `clip.srcRel` | pipeline.ts:3433, 3743 | Pinned clips need both, or they go stale after a renumber or reload |
| **Feature #21 (Refresh from Storyboard) is not built.** Saved timelines never pick up added, removed or reordered shots; a deleted shot's clip keeps a dangling `shotId` and stale path | progress.md 2026-12-03, index.ts:3275-3390 | The refresh rules have to be designed here, not borrowed |

**Export bugs this feature would expose (from `main/assembly.ts`):**
- Two different takes of one shot are both copied to `clips/<number>.mp4`. The copy loop overwrites when the sizes
  differ (1374-1389), and the probe step reads whichever file survived. The EDL `FROM CLIP NAME`, the AE footage
  and the manifest rows then name the same file for both events.
- A shot whose output is the in-betweener expands **every** timeline clip of that shot into the full block series,
  ignoring the clip's range (454-473). This already affects a split tween clip today.
- FCPXML/Premiere take an asset's duration from the first clip that uses it (fcpxml.ts:84, premiere-xml.ts:64). A
  later use of the same file with a later out-point can run past it.
- `suspiciousStills` and `skippedShots` repeat a shot's number once per segment.
- Single-clip shots are unaffected. The torture goldens and `assembly.test.ts` have one clip per shot.

## 2. Outside models looked at

- **Final Cut Pro Auditions** and **DaVinci Resolve Take Selector**: one timeline slot holds several alternates,
  one active ("pick"). Switching keeps the slot (Resolve can ripple). These are for *choosing* a take, not *cutting
  between* takes. Cascade's Frame Output already works this way for a shot.
- **Premiere selects/stringouts and pancake timelines**: a source sequence of selects; ranges are pulled into the
  edit with In/Out + insert/overwrite. Powerful, but a second timeline plus a source monitor and marks.
- **Logic take folders / Quick Swipe Comping**: takes stacked in lanes; swiping picks sections. This relies on takes
  of **the same performance in sync**.
- **Multicam (Premiere, Resolve, FCP)**: angles must be synchronized (timecode, audio, in-point) before you
  switch angles at cut points.
- **AI video tools (Google Flow Scenebuilder, LTX Studio)**: a clip view of generations plus "Add to scene", then
  trim handles and arrange on a flat timeline. The add action starts from the generation.

What carries over: generated takes from one shot share at most their first frame. Action, timing and camera
diverge, so sync-based models (comping, multicam) promise something AI takes can't deliver. The models that fit
are flat segments plus audition-style swapping.

## 3. Comparison

| | 1 Extra segments | 2 Selects tray | 3 Comp lanes | 4 Multicam switch | 5 Cascade-native (1 + entry points) |
|---|---|---|---|---|---|
| Add another take | Takes picker on a clip | Drag/insert from a tray with In/Out | Add lane under the slot | Add angle to the slot | Node/history "Add to animatic…", clip toolbar **Takes (T)**, Add-clip picker gets a take level |
| Ratings / selects | Sort selects first | Tray shows selects only, plus "all takes" | Lanes ordered by selects | n/a | Selects first, rejected dimmed, all addable |
| Labels | 0300A / 0300B + take | Same as 1 | One slot label, lane names | One slot, angle names | 0300A / 0300B, 📌 + take in strip and tooltip |
| Trim/speed/reverse/dissolve | All existing per-clip ops | Same as 1 | Needs lane-aware versions of every op | Switch points only; per-angle retime is awkward | All existing per-clip ops |
| Total duration | Insert grows it; Cut-at-playhead keeps it | Insert or overwrite | Slot length fixed | Slot length fixed | Both: **Insert after** (grows, preview shows "+5.0 s") or **Cut to it at playhead** (unchanged) |
| Refresh / reorder | Group by `shotId`; move groups | Same as 1 | Easiest: one slot per shot | Easy: one slot per shot | Group by `shotId`; intercut runs move as one block |
| Export | Flat clips; exporters unchanged once naming is fixed | Same as 1 | New container through 5 exporters | Flatten switch points per exporter | Same as 1 |
| Screen space | None | A third panel on Step 4 | Taller slots everywhere | Angle viewer | One popover |
| Learnability | High ("it's another clip") | Medium (marks, insert vs overwrite) | Low | Low; misleading without sync | High |
| Scales to many takes | Picker scrolls; timeline only holds what you use | Good for ranges | Poor (lanes × shots) | Poor | Picker scrolls |
| Complexity | Low–medium | Medium–high (new monitor + marks) | High (data model + every op + exporters) | High | Low–medium |
| Main risk | Refresh grouping when intercut | UI weight, NLE creep | Rewrites the timeline model | Wrong mental model for AI takes | Same as 1 |

## 4. Recommendation: "take segments" (model 1 data, model 5 entry points)

Every extra take is an ordinary timeline clip that carries **both** its shot (`shotId`) and a **pinned take**.
Clips without a pin follow the Frame Output as today. Three actions, all in one take picker:

- **Cut to it at playhead**: split the shot's segment at the playhead; the right part plays the chosen take
  from its own start. Total length unchanged, VO stays in sync. This gives the multicam/comp "switch at a cut
  point" without lanes or sync.
- **Insert after**: a new segment after the shot's last segment (ripple insert). The total grows; the
  confirmation names the shift ("+5.0 s, 0400 onward").
- **Swap this segment**: audition-style replacement. Keeps position, length, trims where possible, speed and
  transitions; clamps to the new source.

Why this fits Cascade:
1. The timeline already does per-clip trim/split/slip/roll/speed/reverse/dissolve/undo/export. Segments reuse all of
   it. Lanes or multicam would mean reworking every op and five exporters.
2. The data change is one optional field. Every existing animatic opens unchanged with no migration.
3. Storyboard and node graph stay authoritative for "the shot's pick" (Frame Output). The animatic only adds
   editorial extras, so the two views can't disagree.
4. It is honest about AI takes: no implied sync.
5. No new panel on Step 4; one popover. The selects tray (model 2) can come later as a picker upgrade (In/Out ranges)
   without changing the data model.

## 5. Interaction flow

(Wireframe rendered in the research reply; source kept in the session scratchpad.)

1. **Today**: `Shot 0200 | Shot 0300 | Shot 0400`, VO underneath. Opens unchanged.
2. **Add**: select the Shot 0300 strip, press **Takes (T)** in the clip toolbar. Or right-click a take tile in the
   node graph or history and choose **Add to animatic…**. The picker shows the shot's takes with thumbnail, model,
   date and length. Select-tagged takes come first (★). The Frame Output take and takes already in the cut are
   marked ("in cut · A").
3. **See both**: `0300A | 📌 0300B · T7`. Letters appear only once a shot has 2+ segments; a lone segment still
   reads `Shot 0300`. The tooltip shows node, take, model, date and source range.
4. **Cut between them**: existing gestures. Alt+drag the A|B edge rolls the cut, right-drag slips B, the Cut/Dissolve
   picker adds a dissolve. Same take twice: split, then slip one half.
5. **Remove one**: select B, Delete (ripple closes the gap if Ripple is on). A reads `Shot 0300` again. One Ctrl+Z
   restores B.
6. **Refresh from Storyboard**: a preview lists each change. "Shot 0300 moved after 0400: its 2 segments move
   together". "0350 is new: add 1 segment". "0200 deleted: remove 1 segment / keep as loose clip". "0300B's take is
   missing: follow Frame Output / keep as missing". Apply = one undo step.

## 6. Data model

```ts
interface TimelineClip {
  // existing, unchanged
  id: string;                    // segment identity
  shotId?: string;               // SHOT identity: label, grouping, refresh
  mediaId?: string;              // TAKE/media identity (durable; the registry re-points moves)
  srcRel?: string;               // path transport, resolved after mediaId
  sourceInSec?: number;          // this segment's own range, so the same take can appear
  sourceOutSec?: number;         //   twice with different ranges as two clips
  // NEW
  /** Plays its own take (mediaId/srcRel) instead of following the shot's
   *  Frame Output. Absent = follows (every existing clip). */
  pinned?: true;
}
```

Derived, never stored: the segment letter (order among the shot's clips on video tracks), the take label (via
`findGeneration` on the resolved path), and missing state.

Rules:
- `reconcileTimelineShotMedia` skips pinned clips, except to refresh `srcRel` from `mediaId` after a move.
- Split copies `pinned` (already true, since split spreads the clip). `normalizeTimeline` keeps `pinned` only when
  it is `true` on a video/still clip.
- `productionMediaRefs` includes pinned clips' paths, so the registry keeps their ids across loads. Renumber,
  delete-to-outdated and restore moves re-point pinned `srcRel` too.
- A pinned take must not silently disappear. The 20-take history cap skips takes pinned in the timeline, and the
  deletion guard reports "used by N animatic segments" (see D4).
- Shot sequences are unchanged (a sequence clip is its own group).

## 7. Export rules (Step 5)

- A shot with one segment keeps today's names (`0300`, `clips/0300.mp4`, reel `SHOT0300`), so the goldens don't
  change.
- A shot with 2+ segments: events are numbered `0300A`, `0300B`, … Uppercase, because lowercase `0300a` already
  means a tween block and maps to a `TW` reel.
- Each distinct source file gets a unique media name and a distinct ≤8-character reel. The same source used twice
  is one file with two events and their own source windows.
- The tween expansion only covers the range the clip actually spans. A pinned segment plays its own file.
- FCPXML/Premiere asset durations cover the widest use (or the probed length).
- Warnings name each shot once. The manifest lists one row per event with its take label.
- Missing pinned media is a hard warning that renders a slate and keeps the timing. Never drop the segment.

## 8. Refresh from Storyboard (Feature #21), segment-aware

A pure planner, `planStoryboardRefresh(timeline, production) → changes[]`, shown as a preview and applied as **one**
undo step. "Up to date" when there are no changes.
- **Group** = a shot's segments on the storyboard track (V1), in cut order, with their gaps and internal dissolves.
  Clips on other video tracks with the same `shotId`, or linked to a group clip, ride along. Audio beds never move.
- **Reorder**: groups are sorted by storyboard order. Segments interleaved between two shots form one block, kept
  in the user's order and placed at its first shot. A dissolve across a moved boundary is dropped and listed in the
  preview.
- **New shot**: one segment that follows the Frame Output, at its storyboard place, with the storyboard duration.
- **Deleted / outdated / disabled shot**: listed with its segment count. Default: remove (ripple). Per row: "keep as
  loose clip" (shot link cleared, name `Shot 0300 (deleted) · B`, media kept).
- **Renumbered**: nothing to do (labels follow `shotId`; paths follow `mediaId`).
- **Pinned take gone**: listed. Choices: follow Frame Output / keep as missing slate (holds its length) / remove.
- Storyboard duration changes are listed, not applied (editorial owns timing).

## 9. Undo, persistence, missing media, duplicates

- Each action (cut-to, insert, swap, pin/unpin, add from node) is one `onTimelineChange` commit = one undo step.
  Upkeep stays suppressed and never touches pinned clips.
- Persistence is the normal whole-document save; `pinned` round-trips through `normalizeTimeline`.
- Missing media: the timeline strip and picker show the existing "missing" state (today the strip shows nothing).
- Duplicates are allowed. The picker marks "in cut · A, C" so they are visible.

## 10. Open decisions for the user

- **D1.** Once a shot has extra takes, should its first segment keep following the Frame Output? Recommended: yes,
  so the storyboard stays the pick and the user can pin it. Alternative: pin every segment of a shot as soon as it
  has two, so a later Frame Output change never alters the cut.
- **D2.** Ratings. None exist. (a) Use the existing select tag as the "approved" signal now, and add a ★ badge to
  tiles (recommended). (b) Add thumbs up/down in this feature: a new take field, UI on tiles, history and picker;
  thumbs-down only dims. (c) Thumbs as a separate feature later.
- **D3.** Take labels. Tile numbers today count from the newest take and shift with every new take.
  (a) A stable take number per node (T1 = oldest), backfilled by date, shown on tiles, history, picker, strips and
  export names (recommended; needs a schema-version bump). (b) Keep tile numbers; segments show letter plus
  model/date in the tooltip only.
- **D4.** Deleting a take that a segment is pinned to. (a) Block it with the existing "in use" message
  (recommended, matches today). (b) Allow it; the segment falls back to the Frame Output.
- **D5.** Order relative to Feature #21. (a) Build segments first (P0–P2), then Refresh from Storyboard as P3 with
  these rules (recommended). (b) Feature #21 first. (c) Ship segments, leave Refresh for later.

The implementer decides: picker layout and sorting beyond selects-first, keyboard key, toast wording, exact media
and reel naming, the intercut rule details, still takes (they work the same way as held stills), and whether a
right-click without movement also opens a clip menu (it must not break right-drag slip).

## 11. Phased plan

- **P0 Export correctness** (fixes today's latent bugs; no UI). Distinct media/reel/event names per source within a
  shot, tween expansion per clip range, asset durations, warnings once per shot.
  *Accept:* two clips with the same shot and different files give two files, two EDL clip names and two AE
  footage items. The same file twice with different ranges gives one file and two correct source windows. Existing
  goldens are unchanged.
- **P1 Pinned clips**. The field, normalize, reconcile skip, media refs, renumber/outdated re-pointing, history cap
  and deletion guard (D4).
  *Accept:* a pinned clip survives upkeep, a Frame Output change, renumber, reload, undo/redo. An old production
  opens byte-identical.
- **P2 Entry points and labels**. Take picker (clip toolbar, T, "Add to animatic…" in node/preview/history menus,
  take level in the Add-clip picker); Cut-at-playhead, Insert-after, Swap, Pin/Follow; letters, 📌, tooltip;
  D2/D3 outcomes.
  *Accept:* built-app script adds B from the node graph and from the timeline, rolls the cut, adds a dissolve,
  deletes B, undoes. Screenshots. Export folder checked.
- **P3 Refresh from Storyboard** (Feature #21) with section 8's planner, preview and one-step apply.
  *Accept:* reorder moves groups intact, an intercut block holds, delete/keep-loose works, a missing take is offered
  choices, one undo reverts.
- **P4 (later, optional)**. Selects tray with In/Out ranges, drag take tiles onto the timeline.

**Back-compat:** no migration for the timeline (`pinned` absent = today). Single-segment shots keep their labels and
export names. The unedited animatic is still derived live. Only D3(a) needs a `PRODUCTION_SCHEMA_VERSION` bump
(lessons: a new one-time migration must bump it).

**Regression tests** (each failing first where it is a bug): multiple segments per shot (labels, letters, ordering),
repeated take ranges, pinned vs. upkeep, refresh reconciliation (reorder/intercut/delete/new/missing),
persistence round-trip, undo/redo of each action, export ordering and naming across EDL / per-track EDL / AE / FCPXML /
Premiere / manifest / render.

## 12. As built (2026-12-15), and where it differs from the plan

Approved with every recommended option (D1a, D2a, D3a, D4a, D5a). P0–P3 are built.

- **Code.** `shared/animatic-takes.ts` (a shot's takes, labels, add-to-animatic, the delete guard),
  `shared/take-numbers.ts` (stable T numbers), the take ops at the end of `shared/ipc/timeline.ts` (`swapClipTake`,
  `cutToTakeAt`, `insertTakeAfter`, `setClipsPinned`, plus `seedClipForItem` shared by the seed and refresh),
  `shared/storyboard-refresh.ts` (the planner), and in the renderer `take-picker.tsx`, `storyboard-refresh-panel.tsx`,
  `toolbar-popover.ts`.
- **D3 without a schema bump.** Take numbers are a read-repair in `normalize` (every decode and save), so there is no
  one-time migration. A take without a number gets the next one, oldest first. If the newest take is deleted, its
  number can be given to the next new take. Numbers are never shared at the same time.
- **The 20-take history cap is unchanged.** A pinned take that drops out of the history keeps playing:
  `productionMediaRefs` keeps its registry entry, and D4 blocks deleting it.
- **The picker lists video takes only.** The take level in the Add-clip picker was not built: Takes (T) and "Add to
  animatic" cover it.
- **Refresh, detailed rules.**
  - "Missing" means the media registry marks the file missing or deleted. The default is **Keep**, which changes
    nothing. **Remove** is offered only while the shot has another segment, because removing its last one would
    take the shot out of the cut.
  - Disabled shots, shots folded into a sequence, and shots replaced by a re-import are listed as gone, like
    deleted ones. A sequence new to the storyboard gets one segment.
  - Clips on locked tracks are left alone.
  - A loose clip moves with the clip before it. Loose clips at the head stay at the head.
  - Only the blocks outside the longest run that keeps its order are reported as "moves".
  - A picture leaves room at the head for a sound or overlay that starts before it (a J-cut).
  - A clip that rides along but would land on another clip stays where it is, and so does every clip linked to
    it. Each such clip is listed.
  - A linked sound is removed only when every picture it is linked to is removed. A picture is only ever removed
    by its own row.
  - If the result would lose a clip, the refresh changes nothing and says why.
  - Storyboard lengths that differ from the cut are shown as one note line.
- **Deleted shots keep their picture.** `normalize` now re-points a clip whose shot left the storyboard through its
  registry id, as it already did for pinned clips. A deleted shot's clips therefore follow its files into
  `boards/outdated/<id>/`, and "Keep as loose clip" keeps a clip that still shows its frame.
- **Strip tooltips** now read: label · file · length · take facts and pin state · gestures.

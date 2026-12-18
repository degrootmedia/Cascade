# Progress log

Append a few lines at the end of every session: completed, blocked, next.

## 2026-10-31 - harness-improvements
- Completed: H1 (stop gate, auto-format, lint), H2 (rules in CASCADE.md + tasks/batch-preamble.md), H3 (lessons split; guards in app/test/lessons-guards.test.ts).
- Blocked: nothing. Two lessons (magicPrompts single-writer, model capability classification) still have no automated check.
- Next: finish H4 (scoreboard), then H5 reviewer, then H6 UI verification kit.

## 2026-11-02 - graphite theme + icon sets (user request, outside batch-state)
- Completed: third theme "Graphite" (neutral #151517/#1b1b1c/#2c2c2e, white text) and switchable icon sets in Settings → Appearance: original set named "Colorful", new "Minimal" single-color outline set (25 glyphs in assets/icons/minimal/, CSS-mask tinted by --icon-tint: white on dark/graphite, #333 on Light XSI). iconSet persisted like theme (settings.json + localStorage boot cache + detached window). Tests: theme/theme-css/icons/settings-panel extended, all green; full app suite 2117 passed with only the 2 pre-existing lessons-guards failures (group node equality, magicDismissedRefs rebase) already red at session start; ui:verify clean + live probe of graphite/minimal/light tint and persistence.
- Blocked: nothing.
- Next: H5 fresh-eyes reviewer remains the open batch item.

## 2026-11-02 - animatic-expansion A1
- Completed: A1 multi-track timeline data model (shared/ipc/timeline.ts), Production.timeline field + persistence seams, assemblyPlanFromTimeline with fixture plan/EDL equality; batch reseeded to animatic-expansion (A1 passing). Gate: tsc clean; full vitest 2141 passed, 2 failures both A/B-proven pre-existing on HEAD (lessons-guards: `group` node equality left for its own batch; rebase copy-list fixed by registering timeline + magicDismissedRefs).
- Blocked: nothing.
- Next: A2 — split/trim/slip/roll/slide/ripple + linked clips as pure ops on the model.

## 2026-11-02 - animatic-expansion A2
- Completed: A2 pure edit ops in shared/ipc/timeline.ts (split/playhead-split, trim+ripple, slip, roll, slide, move, delete+ripple, link/unlink; linkId + singleton pruning). Tests: timeline-ops.test.ts 27 (red-first). Gate: tsc clean; full vitest 2164 passed / 1 failed (pre-existing `group` guard); prompt-focus-switch + tween failed to collect in the full run (sandbox EPERM, known flake) and pass alone 54/54.
- Blocked: nothing.
- Next: A3 — timeline UI essentials (track headers, gestures, snapping, selection, waveforms/filmstrips, undo/redo), then the Phase 1 fresh-eyes reviewer gate.

## 2026-11-02 - animatic-expansion A3
- Completed: A3 TimelineEditor (production/timeline-editor.tsx) mounted in Step 4: track headers, frame-grid playhead, zoom, selection (click/shift/marquee), A2 ops behind drags with live clamped previews, snapping toggle, ripple toggle+scope, S split, Delete, undo/redo via saveField, add track/clip-from-shot, filmstrips + waveform canvases. Tests: timeline-editor.test.ts 5/5. Gate: tsc clean; full vitest 2174 passed / 1 failed (pre-existing `group` guard); build clean; ui:verify exit 0 no renderer errors (tasks/screenshots/2026-11-02T14-43-28-695Z; first attempt hit a harness screenshot timeout with a clean app, retry passed).
- Blocked: Phase 1 reviewer gate needs GAB_API_KEY (absent in agent env; attempted, exits 1 by design). Operator: `cd core && npm run review -- --spec <expansion spec>` before Phase 2.
- Next: A4 — per-clip constant speed + reverse (shared timing lands here).

## 2026-11-02 - animatic-expansion A4
- Completed: A4 constant speed + reverse end to end: speed/reversed model fields, derived durations via clipSpeed, shared source-time mapping, A2 ops speed-aware, setClipSpeed op, assembly speed carriage (setpts/atempo/reverse in buildNormalizeArgs, EDL notes, manifest flags, JSX comments, renderTimelineAnimatic), editor Speed presets + Reverse + labels. Tests: timeline-speed.test.ts 14, timeline-render-ffmpeg.test.ts 2 (real FFmpeg, ASSEMBLY_E2E=1: exact 10s + reverse pixel order), editor +1. Gate: tsc clean; full vitest 2182 passed / 1 failed (pre-existing `group` guard).
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A5 — speed ramps as keyframed curves + ramp editor UI.

## 2026-11-02 - animatic-expansion A5
- Completed: A5 speed ramps: speedCurve model with closed-form integral timing (duration/source mapping exact), curve-aware split/slip/trim/roll/slide, setClipSpeedCurve, piecewise setpts render expression + average-tempo audio + opt-in minterpolate, ramp editor on the clip (dots, double-click add, alt-click delete, presets per keyframe). Tests: timeline-ramp 12, ramp E2E 2 (real FFmpeg integral duration + pixels), editor 7. Gate: tsc clean; full vitest 2153/1 (pre-existing group guard; editor suite collection-flaked in-run, passes alone).
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A6

## 2026-11-02 - animatic-expansion A6
- Completed: A6 proxies + preview rewire: 720p proxies under `out/proxies` (short GOP, faststart, mtime freshness, ledger-recorded generation job), provably never consumed by render (assembly plan pinned to originals while proxies exist on disk). Preview now reads `resolveTimeline` via an `AnimaticTimeline` override mode: proxies preferred, `sourceAt` maps through speed/reverse/ramps exactly, playback rate follows the source curve, legacy gestures inert in timeline mode. VO/music preview beds come from timeline role clips (first audible each until A7/A9); legacy bed paths preserved. Gate: tsc clean; full vitest 2213 (1 pre-existing `group` guard; one run had a 2nd collection flake, passed on rerun); build + ui:verify pass.
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A7 — audio editing basics (gain, fades, meters, pitch).

## 2026-11-02 - animatic-expansion A7
- Completed: A7 audio basics: clip fades/pitchMode + track volume in the model with one shared `clipGainAt`; pure `setClipAudio`/`setTrackVolume`; split/trim fade integrity. Render encodes gain/fades post-retime (default args byte-identical), preserve-pitch via atempo and opt-in natural via asetrate; beds fade in the mix. Preview plays the same gain curves (beds + embedded video audio) with a transport meter from decoded bed buffers. Editor gains volume line, corner fade handles, track slider, and a Pitch preserved/shifted toggle. Gate: tsc clean; full vitest 2236 (1 pre-existing `group` guard); ASSEMBLY_E2E 7/7 (fade-end near silence; 440 Hz kept at 2x preserve, ~880 Hz natural); build + ui:verify pass.
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A8 cross-dissolve transitions as timeline data.

## 2026-11-02 - animatic-expansion A8
- Completed: A8 cross-dissolves as timeline data (centered convention): handle-aware set/remove op (refuses past known handles, editor clamps and states the max), resolver blend spans, ops prune/remap integrity, plan blend events rendered via dual Pass-A segments + xfade/acrossfade, EDL `D` transitions, JSX opacity crossfade layers, manifest flags. Preview stacks the outgoing clip under a fading-in incoming (video↔video; stills cut in preview only). Removal restores the exact prior timeline. Gate: tsc clean; full vitest 2254 (1 pre-existing `group` guard, name-verified); ASSEMBLY_E2E 9/9 (dissolve midpoint measures both sources, duration unchanged); build + ui:verify pass.
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A9 assembly/render integration (progress, cancel, ledger; shipping path onto the timeline).

## 2026-11-02 - animatic-expansion A9
- Completed: A9 render integration: shipping assemble/render read the unified timeline plan (seeded in-memory for legacy productions); one render pipeline with a generalized audio mix (every audible clip, not just beds); renders are ledger jobs with progress and cooperative cancel (ffmpeg killed mid-flight); tmp-then-rename output so cancels never present a partial render.mp4. Gate: tsc clean; full vitest 2262 (1 pre-existing `group` guard); ASSEMBLY_E2E 11/11 incl. every-feature acceptance render; build + ui:verify pass. Two existing tests updated for the intended contracts (additive plan audioEvents; tmp output path).
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A10 FCPXML export + export report.

## 2026-11-02 - animatic-expansion A10
- Completed: A10 FCPXML 1.10 export from the timeline model (spine/lanes, timeMaps with exact end frames, dissolves, levels/fades) + saved/logged export report, wired into assemble(). Gate: tsc clean; full vitest 2267 (sole failure = pre-existing `group` guard); build + ui:verify pass. Manual FCP/Resolve import remains operator-side (A14).
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A11 Premiere XML (xmeml) export + report.

## 2026-11-02 - animatic-expansion A11
- Completed: A11 Premiere XML (xmeml v5) from the timeline model: frame-exact clipitems, time-remap speeds (negative reverse), average-speed ramps (stated), centered dissolves, audio level/fade keyframes, saved + logged export report via assemble(). Gate: tsc clean; full vitest 2272 (sole pre-existing `group` failure); build + ui:verify pass.
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A12 EDL per track + ramp baking.

## 2026-11-02 - animatic-expansion A12
- Completed: A12 per-video-track CMX3600 EDLs with M2 motion lines and ramp baking (keyframe-split constant-speed segments; exact total duration and source consumption), flattened EDL gains M2 too, saved + logged EDL report via assemble(). Gate: tsc clean; full vitest 2277 (sole pre-existing `group` guard, name-verified); build + ui:verify pass.
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A13 After Effects JSX native time remapping for ramps.

## 2026-11-02 - animatic-expansion A13
- Completed: A13 JSX native time remapping: ramped layers get ADBE Time Remapping keyframes from the curve integral (endpoints exact, reversed descending), dissolve layers included; constant speeds unchanged. Gate: tsc clean; full vitest 2280 (sole pre-existing `group` guard); build + ui:verify pass.
- Blocked: reviewer gate still pending operator GAB_API_KEY run.
- Next: A14 torture-test fixture + manual round-trip checklist (final item).

## 2026-11-02 - animatic-expansion A14 (batch complete)
- Completed: A14 torture fixture + golden exports for every format + gated golden render + `docs/animatic-export-roundtrip.md` manual checklist. The fixture caught and fixed a real render hang (muted+reversed areverse over infinite silence). Final gate: tsc clean; full vitest 2284 (sole pre-existing `group` guard failure, present before the batch); ASSEMBLY_E2E 16/16; build + ui:verify pass. **Batch `animatic-expansion` A1–A14 complete.**
- Blocked (operator-side, unchanged): Phase 1 fresh-eyes reviewer (`GAB_API_KEY`), manual FCP/Premiere/Resolve/AE round-trips per the checklist.
- Next: none in this batch.

## 2026-11-03 - old animatic strip replaced by the multi-track timeline
- Completed: the deprecated shot-strip `AnimaticTimeline` is deleted. Step 4 is now one surface: `TimelinePreview` (extracted monitor: pooled videos, dissolve blend layer, beds, transport, meter, VO waveform) above `TimelineEditor`, sharing one playhead owned by the Step 4 `TimelineSection` (preview playback moves the editor playhead; editor scrubs seek + pause the preview). Timeline materializes (seed + save) on Step 4 open; `reconcileTimelineShotMedia` follows regenerated shot/sequence media kind-for-kind; `syncTimelineBeds` follows VO/music import/replace/remove (path-change gated so editor bed deletions stay deleted). Parity: `scaleTimelineToDuration` powers editor "Fit to VO" / "Fit total" and the VO-panel Fit button; per-clip mute toggle via `setClipAudio {muted}`. Removed: strip JSX/gestures/zoom/waveform-scroll, workspace shot-edit callbacks (`updateDurations`, offsets, sequence variants, `fitShotsToTotal`, `removeShotVideo`, shot/sequence mute toggles), helper modules `animatic-slip/edit/snap.ts` + their tests, 38 dead CSS rules, dead `videoStillSrc` thumb path. New/updated tests: timeline-scale-reconcile (12), timeline-preview-component (4), timeline-editor +3 (13), animatic-video-thumb rewritten. Gates: tsc clean; full vitest 2271 passed / 1 failed (sole pre-existing `group` guard; deleted strip tests account for the count delta vs 2284); ASSEMBLY_E2E 16/16; build + ui:verify pass (harness cannot reach Step 4 in a fresh profile - layout proven by component tests, manual visual check still worthwhile). Not committed.

## 2026-11-08 - Item 1: finished generations reopening their project of origin
- Completed: a finished generation's snapshot is now rejected when its production is not the one currently open (`isForCurrentProduction` in `snapshot-freshness.ts`, enforced in `ProductionWorkspace.applySnapshot`), and the generation handlers that bypassed the guard with a direct `setProd` (boards/regen, tween, image/video/edit nodes, draft upgrade, board edit, classic video) now route through `applySnapshot`. Regression test: `app/test/generation-finish-project.test.ts` (14 tests; 14 failed pre-fix, all pass post-fix). Gates: typecheck clean; full vitest 2378 passed / 1 failed (sole pre-existing `group` guard, also failing at session start) / 15 skipped; build clean. Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (unavailable, same as prior batches).
- Next: none in this batch.

## 2026-11-03 - Notion Bugs 2 and 4 (magic prompt on style change; suite prompt sticking)
- Completed: Item 1 (#2): `setGraphStyle`/`updateShotStyle` re-rendered the composer via `renderShotPrompt` (reads stored `shot.prompt`), swapping Magic text back to the original on every style change; new `rerenderComposerForStyle` in ProductionWorkspace preserves the displayed/magic content and re-derives only the Style paragraph. Item 2 (#4): earlier fix only covered generation-landing resync; the remaining cause was echo suppression in `TriplePrompt`/`PromptContentEditor` (+ graph `usePromptNodeDraft`) treating any previously-emitted text as an echo forever, so re-selecting a history entry whose prompt was typed in the same panel never updated the box. Suppression is now focus-gated (caret protection only while focused; unfocused = genuine navigation). Regression tests: graph-style-live +1 (magic + graph style change, refetch held back, stored magic entry survives blur-commit), suite-prompt-display +1 (type two prompts, click E1/E2/E1, panel+caption exact each time). Gates: typecheck clean for touched files (sole error pre-existing in untracked timeline-preview-component.test.ts, A/B-proven via stash); full vitest 2274 passed / 1 failed (sole pre-existing `group` guard) / 15 skipped; build clean. Not committed.
- Blocked: nothing.
- Next: none in this batch.

## 2026-11-08 - Item 1: export selected panels as a style frame PDF
- Completed: storyboard panels now multi-select with Ctrl/Cmd+click toggle on top of the existing Shift+click range (pure transitions in `shared/board-selection.ts`; only contiguous selections still offer shot-sequence creation). New "Export selected frames (N)" button in Step 3 exports just the selection via `production:exportStyleFramePdf` — one frame image per landscape A4 page, contain-fitted (never cropped), storyboard order, frameless selections skipped + counted in the log line, clear errors for empty/all-frameless selections. Asked the operator layout/entry/frameless questions first; no answer arrived, so the recommended defaults shipped (image-only pages, toolbar button, skip frameless). Tests: board-selection (10, new), storyboard-pdf +6 (containRect, file name, panel resolution order/skip/dedupe, 1 page per frame via pdf-lib + pdf-parse), shot-sequence-ui +2 (ctrl-toggle keeps prompt focus, gappy selection gets no sequence strip, export sends storyboard-ordered ids); red-first 8 failed/37 passed, then 55/55. Gates: tsc clean; full vitest 2396 passed / 1 failed (sole pre-existing `group` guard, also failing at session start) / 15 skipped; build + ui:verify pass (tasks/screenshots/2026-11-09T00-45-36-099Z; fresh profile cannot reach Step 3, so button behavior rests on the component tests). Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches).
- Next: none in this batch.

## 2026-11-10 - Node shelf organized into collapsible categories
- Completed: every `GraphNodeKind` in `NODE_KIND_REGISTRY` (`shared/graph/kinds.ts`) declares one shelf category (Image / Video / Text & Prompts / Inputs & References / Output / Layout & Utility; undeclared falls back to Layout & Utility via `nodeCategoryFor`). The right "Nodes" palette is now `components/graph/node-shelf.tsx`: collapsible sections in category order with counts, collapse persisted per user (global localStorage `cascade.graph.nodeShelf.*`, same mechanism as the reference shelf), search box filtering by name across all categories (force-expands matches; clearing restores stored collapse states). Grouping model in `shared/graph/node-shelf.ts` (`PALETTE_TOOLS` maps each drag tool to its primary registry kind; Genjutsu -> editvideo -> Video). Tiles keep identical drag payloads, provider gates, counts, hiddenTools/hidePalette behavior. Categories with no draggable tile today (Text & Prompts, Inputs & References, Output, Layout & Utility) render no empty section; reroute/frames are layout constructs, not registry kinds, so Layout & Utility is currently only the fallback home. Tests: `app/test/node-shelf.test.ts` (14, red-first) + registry assertion in `node-registry.test.ts`. Gates: tsc clean; targeted 103/103; full vitest 2512 passed / 1 failed (sole pre-existing `group` guard, proven present at HEAD) / 15 skipped; build clean; ui:verify exit 0 (tasks/screenshots/2026-11-11T02-27-29-144Z; fresh profile cannot reach the node graph, shelf behavior proven by component tests). Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches).
- Next: none in this batch.

## 2026-11-11 - App-wide undo/redo + Feature #12 scene delete
- Completed: one document-layer undo system in main. Pure core (`app/src/shared/production-history.ts`: structural-sharing reconcile, Item 4 projection, 100-step coalescing stack) + service (`app/src/main/production-history.ts`) fed by a hook on the `saveProduction` write funnel, so every renderer save / narrow / structural / agent / rebased generation commit is a transaction. Restores reconcile board folders (archive/un-archive/renumber/outdated park) and rehydrate session-trashed media; deletions deferred via `boards/undo-trash/` + `boards/outdated-removed/` (purged per production at session start); generation undo unregisters only (files/credits/ledger untouched). Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y + Edit menu + header buttons; prompt typing = one step per blur-committed edit; per-view graph/timeline stacks retired. Scene delete (Feature #12) shipped on top: `shotter.deleteScene` + `production:deleteScene` + ShotTable trash button (always-confirm naming scene + shot count). Tests: production-history 20 (invariants exact both directions, per-area round-trips, sharing bound, cap), production-undo-restore 8 (real folders/ledger), production-undo-wiring 7; timeline harness now hosts history. Gates: tsc clean; full vitest 2570 passed / 1 failed (sole pre-existing `group` guard) / 15 skipped; core check:fast exit 0 (warnings only); build clean; ui:verify exit 0 (tasks/screenshots/2026-11-11T13-57-16-087Z) + live CDP probe 8/8 (rename undo/redo via keyboard + header, scene delete restored; screenshot read). Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent). Judgment calls flagged for Chuck (snapshot over inverses; session-only v1; generation entries undoable, world never; ~100 cap) — see top of tasks/todo.md.
- Next: none in this batch.

## 2026-11-08 - Item 1: Settings toggle to auto-append 'no music' to video prompts
- Completed: new global setting `appendNoMusicToVideoPrompts` (ON by default, `!== false` read so older settings.json files count as ON) in `main/settings.ts` + IPC (`settings:get/setAppendNoMusicToVideoPrompts`), toggle in Settings → Media & Storage → "Video audio" with the exact approved label. Pure `shared/no-music.ts` (`NO_MUSIC_INSTRUCTION` + idempotent append: disabled/empty/already-present prompts unchanged) applied to the per-submit `clean.prompt` copy in all six video submit handlers in `index.ts` (classic, video node, sequence, sequence edit, edit-video node, tween) — every backend rides these handlers, image submits untouched, stored prompts never rewritten (take history records what was sent, like the 720p swaps). Draft-finalize excluded (it sends no prompt); empty Genjutsu prompts stay empty. Spec file at `~/workspace/your_files/cascade-no-music-toggle/` was not present on this machine — implemented from the item text, including both flagged judgment calls (dialogue-allowing wording; no per-generation override). Tests: `app/test/no-music.test.ts` 13 (red-first: module missing, then green), settings-panel +1 (toggle loads ON, persists both ways). Gates: tsc clean; full vitest 2410 passed / 1 failed (sole pre-existing `group` guard) / 15 skipped; build clean; ui:verify exit 0; built-app probe (fresh profile, CDP) toggled real control: loaded checked, settings.json recorded false then true (tasks/screenshots/2026-11-09T03-04-53-721Z-nomusic/). Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches); a live vendor video submit was not exercised (no API key/credits in this env — append proven by unit + wiring tests, toggle/default proven in the built app).
- Next: none in this batch.

## 2026-11-10 - Items 1-3: OpenArt MCP connected but model-less (50k truncation) + self-healing discovery
- Completed: root cause live-probed — the real `openart_model_list` reply exceeds 50,000 chars and `resultContentText` (`main/mcp.ts`) sliced host-side MCP result text at exactly 50,000, cutting the JSON mid-document so discovery parsed to zero models in every picker and the Model Customizer while Settings showed the transport-level "connected". Host cap raised to 16M (model-facing `processContent` cap untouched). Discovery hardened in `OpenArtClient`: 10-min TTL cache + in-flight dedupe, retry with backoff (600ms/1.8s), empty parse treated as failure, last-good list kept and marked stale, `modelDiscovery()` state (idle/loading/ok/empty/error + count/stale/error). `McpManager.onReloaded` re-runs discovery after every (re)connect and broadcasts `media:modelsChanged`; `mcp:status` enriches the openart row with discovery truth and kicks idle discovery; `modelCustomizer:refresh` now awaits real re-discovery. Settings → MCP Servers shows "Connected · N models" / "Connected — no models loaded" (amber dot) / "(may be out of date)" with a Refresh models / Retry button per media-backed server. No model names hardcoded. Tests (red first, then green): `app/test/mcp-discovery.test.ts` (real McpManager seam, >50k reply; failed at old cap, passes now), `openart.test.ts` +7 (retry, empty-keeps-last-good, failure-keeps-last-good, state transitions, both picker pools), `app/test/mcp-section-status.test.ts` (6 label/retry cases). Gates: tsc clean; core check:fast clean; full vitest 2434 passed / 2 failed at first run (theme-css stray-hex from my CSS fallbacks — fixed, re-run green; sole remaining pre-existing `group` guard) / 15 skipped; build clean; ui:verify exit 0. Live verification (no paid generation): Electron probe through the real OpenArtClient — 40 models (18 image / 22 video), state ok; config-copy break/restore — disabled → truthful error state, re-enabled → 40 models back without restart. Built app on the real profile (CDP): Settings row renders "Connected · 40 models" + Refresh models button; Model Customizer OpenArt tab lists 40 models; picker IPC `listOpenArtModels` returns 32 visible (40 − 8 user-hidden), `probeModels` 40/no error. Screenshots: tasks/screenshots/2026-11-10T15-34-39-780Z-openart-live/. Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches); spec left at tasks/openart-discovery-spec.md. GUI picker screenshot inside a real production not taken (would open/mutate a real production document); picker surface proven via its exact IPC in the live app + shared-list tests.
- Next: none in this batch.

## 2026-11-11 - Ctrl+Mouse Wheel zoom in all views, panel-aware
- Completed: window-level Ctrl+wheel page zoom (renderer entry, both windows) stepping the Electron zoom level via new `window:zoomPageBy` send IPC (sender-window aware, shared ±5 range with Ctrl+=/-/0 in `nextPageZoomLevel`). Panels with their own zoom claim the wheel first: slider panels opt in via `useCtrlWheelZoom` (Script zoom 80–180, Storyboard frame size 180–440, each Design reference category's tile size 80–320 through its existing persist path); wheel-owning canvases (moodboard, timeline, lightbox, node graph) are detected by their `preventDefault` when the event bubbles to the window, so neither page nor outer panel double-zooms. Every Ctrl+wheel is claimed (no scroll); plain wheel untouched. Tests (red first): `app/test/ctrl-wheel-zoom.test.ts` (12). Gates: tsc clean; full vitest 2540 passed / 1 failed (pre-existing `group` guard) / 15 skipped; build clean; ui:verify exit 0 (tasks/screenshots/2026-11-11T03-21-42-437Z). Live built-app CDP probe: page preventDefault cancels native zoom; plain wheel scrollTop 0→240 no zoom; Ctrl+wheel zoomed DPR ×1.162 (exactly one step, no double) with scrollTop staying 0; wheel-down restored toward baseline (tasks/screenshots/ctrl-wheel-zoomed.png). Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches). A seeded-production live probe of the Design category panel was not run (fresh ui:verify profile has no production); that panel is covered by the component test against the real `ReferenceCategorySection`.
- Next: none in this batch.

## 2026-11-12 - Higgsfield workflow support (adapter) proven with image_decompose
- Completed: general workflow discovery/cost/submit/wait/recheck in `higgsfield-cli.ts` (ids `higgsfield-cli:workflow:<name>`; cost emits cost_params only — media on the workflow cost form fails live with "Model does not accept media inputs."; structured `result_json` assets merged from `generate get` after the live run proved the wait output omits the background plate). Results land registered via `pipeline.writeWorkflowResults` (`out/workflows/<name>/<jobTag>/`), expenses ledger records sent params, job ledger door `production:generateWorkflow` added for the future node. One approved live `image_decompose` run (granular, 2cr: 1024.64 -> 1022.64, job a548dc30) through the adapter: 4 cropped RGBA layers + 1024x1024 background plate (evidence `tasks/higgsfield-workflow-verify/run1/`, harness `app/scripts/verify-higgsfield-workflow.ts`). Tests: `app/test/higgsfield-workflow.test.ts` (18) + job-ledger channel cases. Gates: tsc clean; full vitest 2625 passed / 1 failed (sole pre-existing `group` guard, re-verified stashed) / 15 skipped; core check:fast 0 errors; build clean. Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches).
- Next: Decompose node (separate item, designed against the run1 output inventory).

## 2026-11-09 - Item 1: image paste with Ctrl+V sometimes took several attempts
- Completed: both window-level image-paste listeners (Design page in `ProductionWorkspace.tsx`, node graph in `NodeGraphModal.tsx`) bailed whenever the paste target was any text field, including image-only clipboards a text field cannot accept, so registration depended on which field held focus. The guard now bails only when the clipboard actually carries text for that field (`clipboardText`), scoped to fields inside the surface's own DOM (`.prod-workspace` / `.prod-graph-overlay`) so hidden-workspace pastes into Chat/Settings keep prior behavior. Regression tests (red first, then green): `app/test/image-paste-focus.test.ts` (3: first-attempt from focused field, outside-workspace ignored, text-carrying paste untouched), `app/test/node-helpers.test.ts` +1. Gates: tsc clean; full vitest 2414 passed / 1 failed (sole pre-existing `group` guard) / 15 skipped; build clean; ui:verify exit 0 (tasks/screenshots/2026-11-09T11-01-36-756Z; fresh profile cannot reach paste surfaces, behavior proven by component tests). Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches).
- Next: none in this batch.

## 2026-11-25 - Folder skills (Agent Skills format) in the skills loader
- Completed: `app/src/main/skills.ts` loads folder skills (SKILL.md + references on demand via read_skill `file`, per-file 20k cap, Agent Skills + Cascade frontmatter, folder-aware seeding/dedup, README migration); flat skills byte-identical to the pre-change loader (golden `app/test/skills-golden.test.ts` over a byte-exact copy of the real folder). Fixed: a namespace folder with a space (`ux audit`) read another folder's file. Scripts rule: listed by read_skill, run only via run_command (approval-gated), never on load (`docs/skills.md`). production:film converted (tool table -> references/tools.md, lossless) in app/skills and the user folder; user folder: film.md backed up to `_backup-2026-11-25/`, duplicate `ux audit\` deleted, topview-3d-cli skill installed byte-exact (upstream 631c08c). Gates: tsc clean; full vitest 2672 passed / 1 failed (pre-existing `group` guard) / 15 skipped; core check:fast 0 errors, 205 passed; build clean; ui:verify exit 0 (tasks/screenshots/2026-11-26T01-00-25-745Z, Settings help copy shots). Not committed.
- Blocked: live agent checks (`app/scripts/skills-live-check.mjs`): the configured LLM provider returned HTTP 402 (no balance); operator chose to skip rather than use the Gab key. Reviewer needs `GAB_API_KEY`. Installed Cascade.exe (old loader) mis-lists the folder skills until updated.
- Next: run the live checks when the provider has balance; install a build with this change; Feature #32 should gate the longer folder-skill descriptions.

## 2026-12-02 - OpenArt video with a video input stored the INPUT as the take
- Completed: root cause proven on the reported job (shot 0700, Seedance 2.5 Draft, three takes = the reference clip). The finished-job reply echoes every upload under `inputImages` (videos included) BEFORE the output under `resources`; `openArtCreationResultUrls` knew neither key, so it returned `[INPUT.mp4, OUTPUT.mp4]` and `creationResult` downloaded the first. The video wait passed no input exclusion (the image path does), and a last-resort regex over the whole reply reached the same input whenever the output was missing. Not draft-specific: any OpenArt MCP video job with a VIDEO reference. Fix: reply grammar (`input*` keys are inputs, `resources` is the authoritative result key, preview keys are never results); video wait + recheck exclude the submission's inputs by identity (uploaded URLs + SHA-1, persisted on `PendingVideoGen.refUrls/refHashes`); candidates tried one by one, an input is skipped never returned; blind text scan removed; a finished job with no fetchable output throws `ResultUnavailableError` ("The generated video could not be downloaded from OpenArt ... it is visible on the OpenArt website. Use Fetch ...") after a 30 s grace, receipt kept; `production:recheckVideo` keeps the receipt for that error and the bulk Fetch summary tallies it separately. Generation request untouched. Tests (red on a pristine pre-fix checkout: 10 failed / 2 controls passed; green: 12 passed): `app/test/openart.test.ts` (+10), `app/test/recheck-refresh-guards.test.ts` (+2). Live (harness `app/scripts/openart-video-live.ts`, evidence `tasks/openart-live/2026-12-02-video-input/`): the reported job replayed through `recheckPendingVideo` - pre-fix build stored the input (1,195,365 B, ebf3c954), fixed build stored the website output (3,480,628 B, f4c74ce9); two paid 4 s drafts on a throwaway production in the "0000_Junk Drawer" OpenArt project (video input 280 credits, image-to-video control 240): both stored files byte-identical to an independent copy of the CDN output, video-input result 854x480 / 4.042 s / 97 frames / AAC vs input 1280x720 / 4.000 s / 96 frames / silent, input URL never downloaded; failure rehearsal (output URL answering 403) - pre-fix stored the input, fixed raised the visible error; a real finished IMAGE job replayed through `recheckPendingImage` still downloads its output (shared parser). Gates: tsc clean; full vitest 2684 passed / 1 failed (sole pre-existing `group` guard) / 15 skipped; core check:fast 0 errors, 205 passed; build clean. Not committed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (absent, same as prior batches). Not exercised inside the Cascade window (no UI-driven generation: it would spend credits in, and add takes to, a real production) - the live runs call the same provider method and check the file it writes. A text-to-video control was not run: Cascade's OpenArt video path refuses to run without a source frame, and the account holds no reference-less job to replay; covered by a unit test on a reply that echoes no inputs.
- Shot 0700 repaired (operator asked, same day): the three wrong takes (`shot-0700-mx6epezf1qr` / `mx6et3u15jy` / `mx6ex9cwxxq`.mp4) were replaced IN PLACE with the real outputs of their jobs (QwgQrOuZ / mgJakHVa / FSQsc68J; paired by landing time 76-93 s after exactly one job, and by prompt text), so take records, media registry and the selected take are unchanged (production document not edited, rev 6178). Each file is the website clip after the same lossless faststart remux the app applies when a clip lands (audio/video stream hashes identical to a fresh CDN download; 854x480, 6.042 s, 145 frames, AAC). Cascade was not running. Replaced files backed up to `tasks/openart-live/2026-12-02-video-input/shot-0700-replaced-takes/`.
- Next: none in this batch. Seen, not touched: two identical takes + two ledger rows at 11:47:40 on shot 0700; the evidence folder holds ~29 MB of media (client footage included) - trim before committing it.

## 2026-12-03 - Anthropic as a direct model provider
- Completed: Anthropic is a fourth selectable LLM provider, called on the Messages API through `@anthropic-ai/sdk` 1.16.0 (added to core/ and app/ dependencies). `ChatClient` stays the one client and delegates by endpoint, so the agent loop, tools, skills, compaction, titles and the pipeline call sites are unchanged; history stays in the provider-neutral format. New core files: `anthropic.ts`, `anthropic-rates.ts` (the one rates table, list prices checked against the pricing page 2026-12-03), `llm-error.ts`, `redact.ts`. Every response returns input/output/cache token counts plus `cost_usd`. Caching: none sent; the seam is `ChatClientOptions.anthropic.shapeRequest`. Settings -> Providers: key masked once saved (`sk-ant-` + dots + last four, by an allowlist of public prefixes), Replace, Clear (with confirm), the Console / Claude Max credits note, Test connection, and a test run automatically when an Anthropic key is saved; failures are plain sentences (rejected key, no credits, spend limit, rate limit, no network, model unavailable...). Default model = newest active Sonnet from the Models API (`claude-sonnet-5-5` today, also the offline fallback). Provider name now shows in front of the model in the header and follows a switch at once. Two pre-existing Settings bugs found by the built-app run and fixed with reproduction tests: a provider switch could overwrite that provider's saved model; replacing a key did not reload the model list. Tests (final, after the review fixes below): core 259 pass (54 in `test/anthropic.test.ts`), app 2715 pass (31 in `test/anthropic-provider.test.ts`) + the sole pre-existing `group` guard failure. Built app, throwaway profile, local stand-in for the API through the real SDK (`app/scripts/anthropic-verify.mjs`): 30/30, acceptance (a)-(e), screenshots in `tasks/screenshots/2026-12-03T18-41-36-259Z-anthropic/`. Real API with a made-up key: 401 -> "Your Anthropic API key was rejected...". Not committed.
- Blocked: no Anthropic key on this machine, so "Test Connection passes with a valid key" and "a full turn with a tool call" are proven against the stand-in only - the operator needs to run them once with a real Console key. Fresh-eyes reviewer needs `GAB_API_KEY` (absent); an independent subagent review ran instead. `npm run build` / `npm run ui:verify` were not run as written because `npm run dev` was running out of `app/out`; the build went to `app/_verify-build` (deleted afterwards). The spec's "OpenRouter" and "Bug #27 auto-retry" do not exist in the repo (existing providers are Gab.ai, Cheaper Inference, OpenAI; no turn-level retry was added).
- Review follow-up (same day): the independent review found no key leak and seven defects, all fixed with tests proven to fail without the fix (environment header could replace the saved key; tool history sent with no tools after "no folder"; invisible character in a pasted key; thinking retry on any 400; thinking replay lost after one repair; helper model filed under the wrong provider; root-level union tool schemas). Also from its notes: the model shown follows a newer recommended Sonnet at once (`selected` in the list result). The built-app run now also covers a key pasted with invisible characters, the same chat after its folder is removed, and a newer Sonnet appearing in the list. Left by choice: no 60 s stream idle timeout (the SDK hides keep-alive pings; the runtime's 5-minute no-bytes timeout applies), model list not refetched when the identical key is re-saved, the Models fallback write has no provider guard. Seen, not touched: a page reload mid-chat (dev only) leaves the current chat's view empty and the next reply saves that shortened view. Temporary side build and superseded screenshot folders deleted.
- Next: Feature #32 (cost readout + cache breakpoints) can build on `Usage.cost_usd` and `shapeRequest`; it must pass the option through `AgentConfig`. Restart the dev app to pick up the new main/preload (its renderer hot-reloaded, main did not). The `group` node equality guard is still red.

## 2026-12-03 - Animatic follows the storyboard's primary shots/videos
- Completed: saved timeline clips now follow their frame's current primary across kinds (still -> video was never handled); rounding no longer drops frames from seeded or rescaled timelines; opening Step 4 no longer saves (and freezes) an unedited timeline; upkeep also covers Step 5 and stays out of undo; the preview monitor shows the clip's own still. Tests: `app/test/animatic-storyboard.test.ts`, `timeline-scale-reconcile.test.ts`; app 2727 pass + the old `group` failure. Screenshots: `tasks/screenshots/2026-12-03T20-43-57-743Z-animatic/`. Not committed.
- Blocked: fresh-eyes reviewer (no `GAB_API_KEY`); `npm run build` / `ui:verify` wait until the dev app is closed.
- Next: Feature #21 (Refresh from Storyboard) for order / missing / removed frames on saved timelines; `reconcileTimelineShotMedia` already handles the media half.

## 2026-12-03 - Finished videos appear in their storyboard frame (also Bug #29)
- Completed: job results and pending receipts are now announced to every window (`saveJobResult` -> `production:changed`), and the workspace re-reads the project. Real app with a fake vendor: 0/7 before, 7/7 after; node view 17/17. App tests 2733 pass + the old `group` failure. Not committed.
- Blocked: fresh-eyes reviewer (no `GAB_API_KEY`); `npm run build` / `ui:verify` wait until the dev app is closed.
- Next: restart `npm run dev` to load the main-process half of the fix.

## 2026-12-03 - Mograph Assistant (third assistant surface), phases 1-3
- Completed: on branch `feature/mograph-assistant` (local commits, not pushed; nothing on master). Phase 1 `919aff9`: timeline spec v1 (`app/src/shared/mograph/spec.ts`), surface skill (`app/surface-skills/mograph/`), 2D HTML renderer on one shared timeline core, screenshot-animation path, timeline editor (retime, easing, scrub, loop a section, undo), hidden-window recorder + ffmpeg MP4, ElevenLabs voiceover, cost readout, host-enforced fix-pass loop (first write + 3). Phase 2 `ff5afdf`: three.js renderer on the same timeline. Phase 3 `7909290`: explainer templates (`mograph_build_explainer`), transform gizmo (2D), versions with compare / go back. OpenRouter added to the existing provider registry; no provider logic of its own.
- Review follow-up (same day): no `GAB_API_KEY`, so an independent read-only review of the branch diff was run instead. 15 defects, all fixed (list in `tasks/todo.md`, "Review follow-up"). While verifying, the end-to-end check exposed a sixteenth: the recorder resampled odd-sized elements on a display scaled above 100%. Fixed in `app/src/main/mograph/stage-fit.ts` / `stage-window.ts`; frames are now the same at scales 1 to 2.5.
- Evidence: app 276 files passed + 2 skipped, 2,931 tests passed; core 264 passed; `check:fast` 0 errors; `mograph-verify.mjs` 58/58 at `--scale 1.5` and at `--scale 1` (`tasks/screenshots/2026-12-04T00-56-39-104Z-mograph/`, `...00-58-02-942Z-mograph/`); `ui-verify` on Chat, Production Assistant, Mograph Assistant with no errors (`...00-59-55-854Z/`).
- Blocked: no Anthropic, OpenRouter or ElevenLabs key on this machine, so "a real model generates a matching animation" and "GPT via OpenRouter writes a valid spec" are proven with a stand-in model and an OpenAI-format stand-in server only; live ElevenLabs not called (real ffmpeg mixing was). Fresh-eyes reviewer needs `GAB_API_KEY`.
- Later the same day: the operator ran it with a real Claude model and reported cropped review frames. Cause: the recorder's hidden window took on Cascade's own zoom (142%). Fixed by giving it its own session. Added Resolution and Frame rate controls (`app/src/shared/mograph/output.ts`, `meta.resolution`). Evidence in `tasks/todo.md`. No ElevenLabs key is saved yet, so there is no audible voiceover.
- Next: run one prompt with Claude and the same prompt with a GPT model through OpenRouter (Settings -> Providers, then the Mograph tab), and one voiceover with a real ElevenLabs key. Restart `npm run dev` to load the new main and preload (the renderer hot-reloaded, main did not). Open ideas, not started: a video-clip element for moving screen recordings; gizmo for turned elements and 3D; `sandbox` on the stage iframe; one-time wording in the capture approval dialog.

## 2026-12-03 - Mograph: video clips, SVG, 3D models, tidy timeline
- Completed: video, SVG, GLB and GLTF files import in the Assets tab and go into the video; objects collapse, turn off and file into folders (by hand or by the assistant); keyframes are box / Shift / Ctrl selected and dragged, eased or deleted together. Local commits on `feature/mograph-assistant`, not pushed. Evidence and limits in `tasks/todo.md`.
- Blocked: nothing new. Live model and ElevenLabs runs still need keys (see above).
- Next: restart Cascade to load the new main and preload. Seen, not touched: `app/test/fixtures/skills-before/_README.md` is git-ignored (`_*`), so `skills.test.ts` fails in a fresh clone.

## 2026-12-04 - Mograph: images from the active art generator
- Completed: the Mograph Assistant has `mograph_generate_images` (images only), over the active `MediaProvider`; up to 8 per request without asking, user files as references only after asking; paid images are collected after a timeout, Stop or restart (`app/src/main/mograph/image-maker.ts`). Evidence in `tasks/todo.md`.
- Blocked: not run against the real generators (each image costs credits). Fresh-eyes reviewer needs `GAB_API_KEY`; an independent read-only review was run instead, nine findings, all fixed.
- Next: restart Cascade, ask the Mograph tab for a video with a generated backdrop. Video generation for Mograph is deliberately left out until the operator asks.

## 2026-12-04 - Mograph: animation libraries (GSAP, Lottie, tsParticles, 3D post-processing)
- Completed: the "animation libraries" spec, on `feature/mograph-assistant` (local commit, not pushed). GSAP 3.15 with SplitText, DrawSVG, MotionPath, MorphSVG and Flip as one paused timeline per video; Lottie elements (five bundled starters, or a project `.lottie.json`); particle layers (dust, embers, snow, ash) stepped from a seed; bloom, grain, vignette and grade for 3D, with a draft quality; export reports its render time; all bundled from npm, no web address at run time; a "which animation tool" section in the skill with `references/animation-tools.md`. Old specs load unchanged (spec stays version 1; every new field is optional).
- Evidence: `mograph-verify.mjs` 133/133 at `--scale 1` (`tasks/screenshots/2026-12-04T17-33-38-516Z-mograph/`), `--scale 1.5` in `tasks/todo.md`; `ui-verify` clean; app 3,046 tests passed, core 264; `check:fast` 0 errors. An independent read-only review (no `GAB_API_KEY`) found twelve defects, all fixed with tests.
- Blocked: no model key was used and the two Metro 2033 scripts are not on this machine, so the acceptance run is shown with stand-in scenes and a stand-in model. One limit not fixed: a 2D export repeated is the same frame for frame in most runs, and in the others one frame differs in a few antialiased edge pixels (Chromium's rasterizer; details in `tasks/todo.md`).
- Next: restart Cascade and run `npm install` in `app/` if it was not run (five new packages); then give the Mograph tab the two Metro scripts with a real model. The gsap block and `post` are read-only in the editor: say so if hand editing is wanted.

## 2026-12-04 - Mograph Assistant goes to master, labelled beta
- Completed: the tab reads "Mograph Assistant (beta)"; `feature/mograph-assistant` pushed and merged into `master` by fast-forward, as the operator asked. Everything going public was scanned first for keys, private addresses and client names: none.
- Next: anyone pulling `master` runs `npm install` in `app/` (new packages). The open points from the Mograph entries above still stand: no run yet with a real model on the Metro scripts.

## 2026-12-04 - Cascade updates itself
- Completed: `app/src/main/updater.ts` (electron-updater) and the "Restart to update" button; written outside this folder and brought in on the operator's request. It waits for chats, the Mograph Assistant, ledger jobs and the requests in `LOST_BY_RESTART`; `build/installer.nsh` no longer closes another open Cascade during an update. The skills fixture `_README.md` was git-ignored, so `skills.test.ts` failed in a fresh clone: it is in Git now.
- Evidence: real updates of a separately named test app on this machine, from a local server (by the button, on closing, and with a second window open). Releases are made with Publisher (`D:\Publisher`), which tests and builds a committed branch in a copy.
- Next: anyone pulling `master` runs `npm install` in `app/` (one new package). The first release is installed by hand; after that Cascade updates itself.

## 2026-12-05 - Mograph: edit a text's words (canvas, panel, assistant)
- Completed: double-click a text in the preview types over it (Enter or click-away keeps, Escape puts back, Shift+Enter new line); Words field in the properties panel; live spec/preview/panel; one undo step per editing; assistant changes words by `/elements/<id>/text` (skill paragraph, patch paths by id); agent edits undoable; wrap rule decided (width: wraps and grows downward, long word breaks; no width: grows sideways). Review: 12 confirmed findings fixed with mutation-checked tests. App 3217 tests, e2e 221/221 at scale 1 and 1.5, ui:verify clean.
- Blocked: nothing.
- Next: object parenting (research and design critique done; plan for approval).

## 2026-12-05 - Mograph: object parenting (spec, renderers, timeline, assistant, guardrails)
- Completed: `parent` widened (any 2D element but particles; 3D mesh/model as before; no 2D/3D mix); a child moves, turns, scales, hides and is trimmed with its parent, only a group also passes on opacity, blur and clip; 2D holder copies the parent's transform in the stage (preview = recorder). Timeline drag "Into X" / "Out of X" with a pill, a Parent picker, × keeps children (moved up in place, the notice says where); every change keeps the child on screen (2D and 3D keyframe math), one undo step. Loops refused with one message in the drag pill, the picker and the validator. SKILL.md bullet (19,995 / 20,000) plus references. Review: 18 confirmed findings fixed, 8 refuted.
- Evidence: app 3323 tests (101 parenting), core 325, build, e2e 241/241 at scale 1 and 1.5, ui:verify clean; see the review in tasks/todo.md.
- Blocked: nothing. The assistant acceptance ran on the local stand-in model (no live key here).
- Next: one live run of "a price tag that follows a moving van" with a real model; nothing committed (not asked).

## 2026-12-06 - Mograph storyboard first (#53) + motion skills (LottieFiles, awesomeclaude, GSAP) + CustomEase
- Completed: #53 storyboard before any spec (separate project artifact, approval pause in a Storyboard tab, spec built shot by shot into per-shot folders, scoped changes); six motion skills under 20k with notices; CustomEase/CustomWiggle in the gsap block; two review rounds (34 + 14 defects fixed red-first); verify scripts adapted (group 22 "storyboard first"); judge + live Metro script. Live: full run 22 PASS / 2 FAIL → fixed (motion-skill read gate; Chromium partial raster made stills depend on visit order) → board-only live 8/8. Gates: app 3581 passed / 0 failed, core 325, mograph-verify 263/263 at 1 and 1.5, brief-verify 22/22, ui:verify clean.
- Blocked: nothing.
- Next: optional second full live Metro run with both fixes (~$1 + ~84 OpenArt credits); commit when the user asks.

## 2026-12-06 - Forma evaluation: 3D Assistant (beta) tab (branch `feature/forma-eval`)
- Completed: Forma (`forma-3d` 0.4.5, GPL-3.0-or-later) installed pinned in `%LOCALAPPDATA%\forma-3d` and wired in the real `mcp.json` as `forma` (node + `forma-mcp.mjs`, On demand; backups `*.bak-forma-eval`). Fourth tab "3D Assistant (beta)" (same tab look), Settings "3D" switch, path guard, gallery, cost per request; skill `app/skills/3d/forma.md` in own words. Props: 3 by hand (CLI), 4 by Claude through the tab on the real profile, all valid solids, all imported into Blender 5.2 intact (0 non-manifold, real size, materials). Bad inputs caught by strict mode; lint gaps recorded. Report: `docs/forma-evaluation.md` (recommendation: adopt as an opt-in external beta).
- Evidence: app 3620 tests, core check:fast 0 errors, model3d-verify 8/8 with the real Forma server, ui:verify four tabs clean, two live runs ($0.47 in all; 0 console or main.log errors).
- Blocked: nothing. Not pushed or merged: merging is Chuck's decision.
- Next: follow-ups in the report (layout-reference action, keep each model's script, own Forma process for the tab).

## 2026-12-06 - 3D tab: scripts beside models + reference pictures (branch `feature/forma-eval`)
- Completed: each model a 3D call writes gets `name.forma` (the evals that built the scene, Forma's undo/rollback/reset mirrored), `model3d_read_script` to rebuild and change a model after New chat or a restart, skill section for it; reference pictures in the 3D chat (attach/paste/drop, at most 6, shrunk to 1568 px, checked in main, kept in history). Report section "Follow-up" added.
- Evidence: app 3,633 tests (13 new), typecheck clean, 11 mutations caught, model3d-verify 11/11 with the real Forma (CLI rebuilds both models byte for byte).
- Blocked: nothing. Not pushed or merged: merging is Chuck's decision.
- Next: "Use as layout reference" action; the 3D tab's own Forma process.

## 2026-12-06 - 3D tab: its own Forma process (branch `feature/forma-eval`)
- Completed: the servers ticked "3D" now run as the tab's own processes (second McpManager limited to them; started on first use; restarted only when their entry or the ticks change or one failed). New chat empties the tab's scene only; each message says what the scene holds; skill step 0 updated. Report section "Follow-up: the 3D tab's own Forma process".
- Evidence: app 3,638 tests (5 new), typecheck clean, 12 mutations caught, model3d-verify 12/12 with the real Forma (process count 1 -> 2, `parts=0` after New chat, nothing left after quit).
- Blocked: nothing. Not pushed or merged: merging is Chuck's decision.
- Next: "Use as layout reference" action.

## 2026-12-06 - Right-click menu on the Mograph Assets tab and the 3D gallery (branch `feature/forma-eval`)
- Completed: "Open file folder" (did nothing) and "Edit externally" ("Production not found.") now work on every Mograph asset and in the 3D gallery; Copy image reads the file instead of hit-testing the page. One host lookup (`appMediaFolder`) shared by the media protocol and the menu. GLB and Lottie tiles pass `previewOf`: their folder item shows the model or animation itself, and the app's preview is not offered for editing.
- Evidence: `app/scripts/assets-menu-verify.mjs` 48/48 on the fix, 29/44 on the unchanged build (15 failures, all Edit externally / Open file folder / preview items); app 3,645 tests, typecheck clean; source guard mutation-checked; independent review found no bugs.
- Bug #32 (drag into the asset panel): a separate cause. Drops worked in the same run on both builds (empty space, over a tile).
- Blocked: nothing. Not committed (not asked).

## 2026-12-06 - Pending generation jobs: keep every receipt, land it on the node that asked (branch `feature/pending-jobs`)
- Completed: only the vendor's FAILED/CANCELLED drops a pending receipt (`GenerationFailedError`; both CLIs, OpenArt MCP, Mograph, the four recheck handlers); a CLI or network error keeps it. A failed or timed-out job's receipt keeps the node that asked (`generateTagged` / `generateTaggedVideo`): edit, upscale and camera-grid images, the classic edit (its node is stored with the receipt), draft finalize (replaces the draft take on Fetch) and shot-sequence clips (`sequence` target, landed in the sequence folder). Fetch on the node-graph image, edit, upscale and camera-grid nodes and on the sequence canvas. A job that fails before it submits no longer wipes another node's receipt. Earlier the same day: the right-click menu fix committed, finished sections archived to `tasks/archive/todo-2026.md`, master pushed.
- Evidence: app 3,691 tests (typecheck clean, `npm run build` clean); 17 mutations caught; two independent review rounds (5 defects + 1 nit, all fixed red-first).
- Not changed (for Chuck): image wait cap stays 150 s (the per-production image queue would stall); one receipt slot per shot; reference images and character sheets keep no receipt. No live runs (need credits).
- Next: merged to master and pushed (asked for).

## 2026-12-06 - OpenArt video download time-limited; todo.md brought up to date (branch `feature/pending-jobs`)
- Completed: the OpenArt MCP transport's direct-URL clip download goes through `downloadBytes` (180 s per attempt, 3 attempts); a stalled transfer now fails and the receipt keeps the URL for a Fetch, where it used to hold the job forever. Source guards in `pending-job-target.test.ts` normalize CRLF (they failed after a checkout). todo.md now lists every open item: the image wait cap decision, a live Fetch check (with a developer-only short-wait setting to build first), the five earlier live runs, and, ready to build, receipts per node, receipts for reference images and character sheets, and time limits on the last three requests without one. Finished sections moved to the archive.
- Evidence: app 3,692 tests (typecheck clean, `npm run build` clean); the new test hung on the old code.
- Blocked: nothing. Not committed (not asked).

## 2026-12-06 - Mograph timeline: wheel zoom around the playhead (#55), numpad minus/plus fold every row (#56) (master)
- Completed: the wheel (and Ctrl+wheel) over the timeline zooms it in the app's wheel steps, 1-8, wheel up closer, with the playhead held at its screen x (out of sight: brought to the middle of the lanes); Shift/sideways wheels, the scrollbars and drags still scroll. Numpad minus/plus close/open every object (any depth) and folder, only with the pointer over the timeline, not into a text field, not with Ctrl/Cmd/Alt; #42 and the page zoom keys unchanged. Review found 4 defects, fixed red-first.
- Evidence: app 3,719 tests (typecheck clean, `npm run build` clean); 27 new unit tests, 5 mutations caught; built app 273/278 at scale 1 (all 15 #55/#56 checks pass; the 5 failures are the same on a build without the change, which fails 11 of the 15), 273/278 at scale 1.5 likewise.
- Blocked: nothing. Not committed (not asked).

## 2026-12-06 - 3D Assistant: Forma/Tripo toggle, Tripo Studio MCP for models and textures (master, uncommitted)
- Completed: Forma/Tripo toggle in the 3D tab's header (the top bar's own `SegmentedToggle`, shared). Tripo Studio's hosted MCP (`msapi.tripo3d.ai/mcp`) as the tab's own connection: OAuth (DCR, PKCE, a 32-character `state` Tripo's Hydra requires, `offline_access`), tokens encrypted, sign in/out, no browser unless the button. Tripo mode: `tripo_make_model` (text or picture, HD v3.1, textured); both modes: `tripo_texture_model` (MCP upload grant + PUT + import + texture; no REST fallback). Meshopt decoded on download, textured copies fitted to the source's size, WebP previews in the gallery, "Add to Mograph project". Cost line counts Tripo jobs (Tripo reports no credits). Chat's MCP sign-ins now send and check `state` too.
- Evidence: live in Cascade with the real account (sign-in 9 s; chest 1 min 40 s; Forma crate import 5 s + texture 37 s at its exact size; both drawn in Mograph; no console errors), built-app check 6/6, app 3,763 tests, core 327 + check:fast, ui:verify clean. Independent review: 5 defects fixed red-first; one more from the live run's main log (SDK abort-listener leak), fixed.
- Blocked: fresh-eyes reviewer needs `GAB_API_KEY` (spec saved as `tasks/tripo-studio-spec.md`). Credit cost per job not readable over the MCP: the job times to look up in Tripo Studio's credit history are in `tasks/todo.md`.
- Next: read the test jobs' credits in Tripo Studio; not committed (not asked).

## 2026-12-06 - All of Tripo for the 3D Assistant; Tripo and the 3D Assistant for the Mograph Assistant (master, uncommitted)
- Completed: both modes offer all 28 of Tripo's jobs and reads once signed in (39 tools sorted: offered, or the app's plumbing). The instructions say Tripo makes models too, and the toggle's tooltips and texts say the same.
- Completed: the Mograph Assistant asks the 3D Assistant through `model3d_make`, and adds gallery models with `mograph_add_model`.
  - The 3D Assistant runs in its own context, one request at a time, waiting while the tab is busy.
  - The 3D tab shows a "Working for Mograph · project" bar with Stop. The Mograph status row shows its steps.
  - The Mograph cost line counts its calls and Tripo jobs.
- Completed: the gallery records who made each model and for which project. Cards show chips for this.
- Completed: review fixes.
  - A run builds on an empty Forma scene of its own. It empties the scene at its first Forma call and again before it frees the tab, so the tab is told the scene is empty.
  - Approvals carry the asking request's Stop signal. Mograph's Stop no longer denies Chat's, the 3D tab's or another project's.
  - Only the newest model a request made is added; the others are named for `mograph_add_model`.
  - Pictures that are not PNG, JPEG or WebP are refused before the run starts.
  - The progress line is in the project view, so a reopened project still shows it.
  - Nothing is added after a Stop.
- Evidence: app 3,798 tests (one earlier run had a 5 s timeout in `llm-model-visibility` while core ran at the same time; it passed 3/3 alone and the full rerun passed); typecheck clean; core 327 and check:fast clean (0 errors); `npm run build` clean; ui:verify clean; built-app check 7/7 (`app/scripts/model3d-tripo-verify.mjs`: a model asked for from Mograph, its chip, the project asset, drawn, no console errors). Five mutation checks caught (origin left out of records; no wait for a busy tab; the scene not taken; Mograph's approval without its Stop; adding without newest-first).
- Blocked: the live run spends Tripo credits and waits for Chuck's go-ahead. `npm run review` needs `GAB_API_KEY`.
- Not changed (pre-existing, for Chuck): the 3D tab's own Stop, like Chat's, still denies every pending approval in the app. After any Stop, the approval card stays on screen until clicked, and the click does nothing. (Fixed in the next entry.)
- Next: the live run once asked; not committed (not asked).

## 2026-12-06 - Approval cards: a Stop withdraws its own card, and no other (master, uncommitted)
- Completed:
  - Core asks `requestApproval(req, signal)` with the running request's Stop.
  - Main keeps its cards in `app/src/main/user-prompts.ts` (approvals and Chat's verification consent). A card withdrawn because its request stopped is denied and taken off the screen (`approval:cancel`, `verification:cancel`).
  - Each Stop withdraws its own cards only: Chat by its agent's signal, plus its verification card by chat; the 3D tab and Mograph by their request's signal. The app-wide `rejectPendingApprovals` and the 3D tab's `releaseApprovals` are gone.
  - The window queues cards (`components/PromptCards.tsx`): a second card waits behind the first instead of replacing it.
- Found: with a card up, its backdrop covers the window (the built app reports the Stop as "covered by the card"). The stale card came from Stops that need no click: a settings or model change, or the window closing. The bigger problem was the second card replacing the first: that request waited unseen until a Stop denied it. Core ran an approved tool without checking for a Stop, so before this change an "Allow" on a card left up after a settings change had stopped its agent could still run that tool. Now that approval is denied.
- Evidence: core 328 tests and check:fast (0 errors); app 3,806 tests (8 new) and typecheck; `npm run build`; ui:verify clean; built-app check 8/8. Its new step 7 runs two cards at once (3D Tripo job, Mograph page capture): in turn, the 3D Stop takes only its own, Mograph's Stop the other, nothing ran. With the take-it-off step removed, step 7 fails; restored, it passes. Mutation checks caught three changes: the queue, take-it-off, and the core signal (failing test first).
- Blocked: nothing new. The Tripo live run still waits for Chuck's go-ahead; `npm run review` needs `GAB_API_KEY`.
- Next: not committed (not asked).

## 2026-12-07 - Animatic audio import: "Refusing to touch outside the production folder" (master, uncommitted)
- Found: not a path escape. `production:importTimelineAudio` copied the file, then re-ran the containment guard on the fresh copy for the probe. In a Dropbox production, a file copied out of Dropbox answers lstat/stat/readlink with EPERM for ~10-15 ms while Dropbox converts it. The guard turned every I/O error other than ENOENT into "Refusing to touch outside the production folder". Both of the user's imports landed in `audio/` (`IMMI Main.mp3`, `IMMI Main (2).mp3`) and then failed, so no clip was placed (main.log 15:43:45Z / 15:44:09Z, stack at the probe line).
- Completed: the handler validates the destination once before the copy and reuses `abs` for copy + probe (`app/src/main/index.ts`). The guard still fails closed on I/O errors, but now says "Couldn't verify <rel> is inside the production folder: <real error>" (`app/src/main/pipeline.ts`). New `app/test/asset-path-io-error.test.ts` (fs-mocked EPERM).
- Evidence: real Dropbox run with the user's source file: the old sequence failed 2/5 with EPERM; the fixed sequence succeeded 5/5 with ffprobe duration 84.51 s (scratch test and temp folder deleted). App typecheck clean; full vitest 3,808 passed.
- Next: the two orphaned copies in the IMMI production's `audio/` are left for the user. Not committed (not asked).

## 2026-12-08 - Team install: everything comes with Cascade, team settings from the storage (worktree `D:\Cascade-team-install`, branch `feature/team-install`, uncommitted; Publisher changed in `D:\Publisher`)
- Completed: T1-T11 of tasks/todo.md. The installer carries whisper.cpp, the Higgsfield and OpenArt CLIs and Node with npm (`tools.lock.json`, `scripts/fetch-tools.mjs`, `main/bundled.ts`; Cascade's Node last on PATH). Team settings: `team.json` beside the updates, read at start and every 4 h (`shared/team-settings.ts`, `main/team-settings.ts`, the team block of `settings.ts`): defaults written once, the Model Customizer's six keys and a per-provider list of chat models locked and never saved; "Set by your team" in the UI. Forma is fetched by a click in 3D Suite with Cascade's Node (`model3d/forma-setup.ts`). Publisher fetches and checks the programs when it builds, and has a Team settings card (`src/team.js`).
- Found by an independent review (the reviewer CLI needs `GAB_API_KEY`): 11 defects, all fixed. The worst: the background model went round the allow-list; a malformed list entry lifted the rule; Publisher could publish a following computer's empty settings over the team's. Lesson added ("A rule on the model…").
- Evidence: app `npm test` 4354 passed, 15 skipped; core 330 passed, check:fast 0 errors; Publisher 36 passed. Built app `scripts/team-verify.mjs` 21/21 (`tasks/screenshots/2026-12-08T23-43-50-760Z-team/`), with a real one-click Forma setup. A real NSIS installer (174 MB) built the way Publisher does; its unpacked `resources` hold and run all four programs; the installed build read `team.json` from its update address, 9/9 (`…T23-43-30-767Z-team-installed/`).
- Blocked: not proven on a Windows computer with nothing installed. `model3d-tripo.test.ts` › "Stop on a picture job…" fails when another heavy job runs beside the suite (2 of 4 full runs); alone and unloaded it passes; untouched by this work.
- Next: commit and merge when asked (Publisher builds committed work only). Then: Storage settings in Publisher for Cascade's bucket if not done, Test and Release, open the new Cascade here once (it records the model list), Publish Team Settings. Follow-ups worth doing: taking over team settings on another computer with the team's values imported; the expense price rules and the Higgsfield credit value as team settings.

## 2026-12-09 - Chat makes pictures through the media provider; the Higgsfield MCP line is gone from Accounts (master, committed)
- Asked: why Chat still used the Higgsfield MCP. A holdover: Cascade's own generation has been CLI-only since 2026-09-16; what was left was the user's own `higgsfield` entry in the MCP list and an Accounts line added 2026-12-08. Chat had no general generate tool on the provider path, which was the one real reason. Decided by the user: images only; no migration of anyone's MCP list; their own entry turned off.
- Completed: C1-C12 of tasks/todo.md.
  - `cascade_generate_images` in every chat with a folder (`main/chat-images.ts`), on the maker Mograph uses, now shared (`main/image-maker.ts`). Up to 4 stills, asked first, saved in `<chat folder>/cascade-images/` never over a file, shown in the chat, in the Expenses of the production the folder is inside (none elsewhere).
  - Accounts: Higgsfield has one line (CLI). MCP Servers: Sign in / Cancel on a signed-out server that has no Accounts line (`mcp:signIn`). `settings.ts` no longer unticks On demand for a server named `higgsfield`.
  - `%APPDATA%\cascade-app\mcp.json`: `higgsfield` set to `disabled: true` (the user's choice).
- Found: installed copies of the film skill would not have got the new sentence (digest added to `PREVIOUS_BUNDLED_SKILLS`); in the built app the pictures were saved and hidden until the tool call was opened (fixed for this tool); an independent review (the reviewer CLI needs `GAB_API_KEY`) found four gaps in Chat's new path and one older one in the maker, all fixed with tests that failed first (see the Review in tasks/todo.md). Two lessons added.
- Evidence: app `npm test` (typecheck + vitest): 4410 passed, 15 skipped on the run after the review fixes; the last run, after the transcript fix, 4411 passed and 1 failed, `model3d-tripo.test.ts` › "Stop on a picture job…" (the known one under load, see 2026-12-08; 3/3 alone, 43 tests; untouched). Core 330 passed, check:fast 0 errors. Side build (`npx electron-vite build --outDir _verify-build`, deleted after): `scripts/chat-images-verify.mjs` 9/9 (`tasks/screenshots/2026-12-09T13-23-17-844Z-chat-images/`: approval card, pictures in the chat, Accounts, MCP Servers; its first run failed 8/9 on the hidden pictures), `scripts/accounts-verify.mjs` 9/9 (`…T13-23-40-658Z-accounts/`), ui:verify clean. Fails-before/passes-after shown for: On demand (2 tests), the review fixes (7 tests), the film skill digest.
- Live (C11, on Chuck's go-ahead): `node scripts/chat-images-live.mjs --app _verify-build` (the side build on its own profile, the real Higgsfield CLI and sign-in, a stand-in model that orders exactly one picture): 8/8. The card asked first, the picture came in 28 seconds, `cascade-images/kite.png` (PNG, 1574 KB) shows in the chat, no receipt left, one order and one file. Credits 3050 before, 3048 after: 2 credits. `tasks/screenshots/2026-12-09T13-49-54-222Z-chat-images-live/`.
- Blocked: nothing. `npm run review` needs `GAB_API_KEY` (an independent review was done in its place).
- Not changed (for Chuck): the card offers "Always allow … this session" like the other `cascade_*` tools (`paid: true` would ask every time); a late picture is announced only in the chat on screen; two Cascades on one profile can fetch one receipt twice (no single-instance lock); the Higgsfield CLI leaves out a shape its model does not list without saying so; the MCP Servers Sign in button is not in the built-app screenshots (the signed-out state needs a real browser sign-in). The flaky Tripo Stop test may be a real gap (Stop between submit and the job id gives the short message) and is worth its own look.
- Next: restart the running dev app to pick this up. Committed on master and pushed at Chuck's request (`2ded531`, this batch's files only; proved alone in a clean checkout: typecheck clean, 4382 passed, the one Tripo Stop test failed under load and passed 3/3 alone). Video from Chat outside a production is a possible later batch (provider work in three files).

## 2026-12-09 - Animatic reversed clips and shot-number strip labels: committed (master)
- Completed: the work of 2026-12-08 (see its section and Review in tasks/todo.md) is committed and pushed to master, when Chuck asked. Nothing in it was changed.
- Evidence: the files are unchanged since that session's last built-app run (`scripts/animatic-verify.mjs`, 50 passed), which was not repeated. Before the commit: `npx tsc --noEmit -p tsconfig.json` exit 0; `npx vitest run test/timeline-strip-label.test.ts test/timeline-preview.test.ts test/timeline-preview-component.test.ts test/timeline-editor.test.ts` 78/78. The full suite ran on this same tree earlier today (4411 passed, the one Tripo Stop test failed under load).
- Blocked: nothing.
- Next: nothing uncommitted is left on master.

## 2026-12-09 - The programs that come with Cascade are updated and tried from Publisher (one commit, merged into master; Publisher changed in `D:\Publisher`)
- Asked (in Publisher's thread): a screen in Publisher that updates and tests the programs Cascade brings along, so that the next release carries them. Both stages built. P1-P8 of tasks/todo.md; the whole plan and Publisher's Review are in `D:\Publisher\tasks\todo.md`.
- Completed:
  - Forma's version is in `app/forma.lock.json` (package, version, npm's fingerprint). `setUpForma` does not set up a download with another fingerprint.
  - A Cascade that names another Forma fetches it by itself at a start, where Cascade set Forma up (`followForma` in `model3d/forma-setup.ts`, wired in `index.ts`). The fetch runs beside the start of Chat's servers; Chat's Forma is started again when both are done; 3D Suite's own Forma and the button wait for the fetch only. Offline, the Forma that is there keeps working.
  - `npm run check:tools` (`scripts/check-tools.ts`, run with `tsx`): tries voice input, Higgsfield, OpenArt, Node and Forma the way Cascade uses them. `--record` and `--compare` are what Publisher's "Update and Test" runs around putting in a newer version. Nothing paid is ordered.
  - `fetch-tools.mjs` moves a tool's folder aside instead of removing it (`swapped`, `restored`), so a fetch while Cascade is open works.
  - Built-app check `scripts/forma-follow-verify.mjs`.
- Found: Forma did not follow its version at all (only the button fetched). A fetch with Cascade open left a tool half removed. An independent review (the reviewer CLI needs `GAB_API_KEY`) found ten gaps in the first version, all fixed with tests (see the Review in tasks/todo.md); two of the new tests passed without the code they protect, and were sharpened. Lesson added ("A before-and-after check…"). Forma's maker renamed it to `sculta-3d`; 0.4.6 is the last `forma-3d`.
- Evidence: app `npm test` 4438 passed, 15 skipped (369 files; the Tripo Stop test passed this time). Core 330 passed, check:fast 0 errors. `npm run --silent check:tools` for real, 25 s: voice input word for word; Higgsfield 1.1.25 gave 102 models, 22 workflows and the options of 12 models; OpenArt not tried (not signed in here); Node 24.23.0 fetched and ran Forma 0.4.5; Forma 0.4.5 built and saved a model of 3 parts. Publisher's real "Update and Test" on a scratch clone of this worktree: done after 408 s with Voice input b5907, Higgsfield 1.2.3, Node 24.24.0 and Forma 0.4.6, each tried and all of Cascade's tests passed in the copy. Built app (side build, removed after): `node scripts/forma-follow-verify.mjs --app _verify-build` 5/5 (a profile with Forma 0.4.4 had 0.4.5 after one start, `main.log`: `forma: now 0.4.5, the version this Cascade names`; a second start fetched nothing). A newer Forma fetched over one that is running: exit 0 in 1.6 s, the running one went on answering.
- Blocked: nothing. OpenArt's reading of models cannot be tried on this computer until it is signed in here.
- Not changed (for Chuck): two Cascades on one profile share the Forma folder; following Forma's new name (`sculta-3d`) is its own piece of work; one paid picture before a release with a new Higgsfield or OpenArt stays by hand.
- Committed and merged (Chuck: "Yes"). Master had moved by 9caaa2a and fff9ddb, so the commit was rebased onto fff9ddb (both sides' text kept in `CONTEXT.md`, `tasks/lessons.md`, `tasks/todo.md`; git merged `index.ts`) and run again there: app 4505 passed, 15 skipped (372 files); core 330; `check:tools` for real, the same five lines; built app `forma-follow-verify.mjs` 5/5.
- Next, in Publisher: Update and Test, Use Them Here for `D:\Cascade`, Test and Release. Not pushed to GitHub (not asked).

## 2026-12-09 - Settings shows Cascade's version beside Done (master, not committed)
- Asked: the version in the lower right corner; then, in its place: in Settings, on the bar that holds Done, at the left, as "Cascade x.xx".
- Completed: `Cascade 0.6.5` at the left of the Settings footer. The number is `app.getVersion()` over a new channel (`app:getVersion`), so it is the running build's. The "Unsaved changes" prompt takes its place while it is asked. Plan and Review in tasks/todo.md.
- Evidence: typecheck exit 0; app `npm test` 4508 passed, 15 skipped (372 files); `npm run ui:verify` failed on the old build ("settings version: shows null, the build is 0.6.5") and passes on the new one; `node scripts/anthropic-verify.mjs` 35/35. Screenshots: `tasks/screenshots/2026-12-10T02-15-55-781Z/first-run-modal.png`, `tasks/screenshots/2026-12-10T02-16-20-373Z-anthropic/03-valid-key-saved-masked-connected.png`.
- Blocked: nothing.
- Next: commit when asked. A running dev app needs a restart to show it (the handler is in main).

## 2026-12-11 - Seedance 2.5 at 480p is a draft, marked everywhere, upgraded in place (master, not committed)
- Asked: Higgsfield Seedance 2.5 at 480p is always sent as a draft; the draft is marked with its days left wherever the take is seen; an Upgrade panel with live prices finalizes the same take in place (4K only if proven); nothing is paid twice; exports warn. Plan S1-S7, decisions D1-D9 and the Review are in tasks/todo.md.
- Completed: the rule in the provider (`applyDraftRule`); draft data and lineage on the take (`GraphGenItem.draft`, `fromDraft`, `versions`, `size`); `shared/draft.ts`; `generateFromDraft` / `draftUpgradeOptions` / `findUpgradeJob` / the CLI 1.2.3 gate; three channels (`production:draftUpgradeOptions`, `upgradeDraft`, `restoreTakeVersion`); landing in place (`landDraftFinal`, `swapTakeVersion`, `draftByJob`); `production/draft-ui.tsx` on every surface; the export dialog with "Upgrade all". The old finalize path is removed.
- Found: 4K finalize is real (3840x2160, 140 credits), so it is offered. Higgsfield returns no expiry: `created_at` + 7 days. A finalize must resend the draft's whole request (`Missing required params: prompt` otherwise). The independent review (no `GAB_API_KEY` here) made twelve findings: ten fixed with tests; one written down as a limit with a message to the user (the stitched in-betweener clip after a block's upgrade); one was the missing tests themselves (the `upgradeDraft` handler is still checked by its source text plus tests of the functions it calls). Also a limit: Higgsfield's expiry refusal does not yet mark the take as expired.
- Evidence: app `npm test` 4999 passed, 15 skipped (383 files). Core 330 passed, check:fast 0 errors. Built app without credits, `node scripts/draft-upgrade-verify.mjs --app _verify-build`: 83/83 at `--scale 1` and `--scale 1.5` on the final build (`tasks/screenshots/2026-12-12T01-52-47-671Z-draft-upgrade-1`, `...T01-56-58-830Z-draft-upgrade-1.5`). Paid: the 4K probe (about 155 credits, `tasks/screenshots/2026-12-11-draft-4k-probe`) and one draft with a reference picture upgraded to 1080p in the built app (95 credits, 1597.5 -> 1502.5, `tasks/screenshots/2026-12-12T00-54-55-873Z-draft-live`).
- Blocked: nothing. What Higgsfield says for an expired draft cannot be seen before 2026-12-18.
- Not changed (for Chuck): "Upgrade all" is 1080p only; a reference saved from a draft carries no mark; the classic video dialog still lists no 4k; a draft made with start and end frames or as a video edit has not been finalized for real.
- Next: commit when asked. A running dev app needs a restart (main and preload changed). No further paid run is approved; `scripts/draft-upgrade-live.mjs --fresh` would spend about 95 credits.

## 2026-12-15 - Bugs #43 (reference card import) and #44 (Cast & Sets text only) (master, not committed)
- Completed: #43 one main-side `production:setReferenceImage` (validates, safe file name, saves, undo trash), Replace on cards with a picture, errors beside the cards and on the Moodboard. #44 Write saves "text only" on every unmapped, unmarked entry in the same run as the prompts; failed shots are named and a partial run no longer ends on "done". Record in tasks/archive/todo-2026.md.
- Evidence: app `npm test` 5024 passed, 15 skipped (387 files), typecheck clean. Built app: `scripts/ref-import-verify.mjs` 35/35 and `scripts/cast-text-only-verify.mjs` 30/30, each at `--scale 1` and `--scale 1.5`.
- Blocked: nothing.
- Next: commit when asked. A running dev app needs a restart (main, preload contract and renderer changed). Open question: should Write also send unconfirmed model guesses as text only (today it keeps them, as its label says)?

## 2026-12-15 - Magic Sequence Prompt / Scene References toggle on the sequence prompt node (master, not committed)
- Asked (written spec, "Implement"): a two-option toggle at the top of the sequence prompt node; Magic writes one timecoded prompt for the whole sequence at a length asked in a popup, with general references only; Scene References unchanged; switching non-destructive; Regenerate prefilled; failures keep the previous prompt; model-limit warnings; each mode submits only its own prompt and references; history records the run. Plan S1-S7 and the Review are in tasks/todo.md.
- Completed: `graphSequence.mode` / `magic` / `parked` (the showing mode is the node itself, the other parked); `shared/sequence-magic.ts` (length parse, timecode check, labels, run caption); `shared/graph/sequence-mode.ts` (switch, landing); `main/sequence-magic.ts` + `production:writeSequenceMagicPrompt` (one retry with the issues, one write per sequence at a time); the toggle, Magic panel, length popup, Sequence-node warnings and history captions; Magic submission references-only. Scene References fixes on the way (chips no longer uploaded twice, framing numbers match upload order, chip-only sequences send again).
- Found: the built app (not jsdom) showed the prompt box holding stale text after a write (Chromium focuses a contenteditable when a caret is put in it); fixed in `PromptContentEditor` and the node. An independent review made six findings, all fixed with tests; a seventh showed up in the built app (the Sequence node warned against the timeline total mid-write) and is fixed. The Anthropic stub's `delayMs` is per streamed event.
- Evidence: app `npm test` typecheck clean, 393 files, 5132 passed, 15 skipped. Built app `scripts/sequence-magic-verify.mjs --app _verify-build` 63/63 at `--scale 1` and `--scale 1.5`, no renderer errors (folders since replaced by the follow-up run in the next entry). Each new regression test failed with its fix taken out.
- Blocked: the project reviewer (`npm run review` needs GAB_API_KEY/CASCADE_API_KEY, not set here); a subagent review stood in.
- Not changed (for Chuck): reference usage counts ignore sequences; `@[Shot NNNN]` chips typed into Visuals go out as text; a member frame missing on disk shifts later framing numbers; the Scene-mode Sequence node's source line still says "No source frame"; load-time adoption of PNG / out-of-folder frames leaves stale paths (seen while seeding, not investigated).
- Next: commit when asked. A running dev app needs a restart (main, preload and renderer changed).

## 2026-12-15 - The five issues left from the Magic Sequence Prompt work (master, not committed)
- Asked: "Please fix the remaining issues you found" (the five listed under "Not changed" in the entry above).
- Completed: R1 reference usage, delete and rename cover sequence graphs (segment and parked prompts, parked wires and ids). R2 a `@[Shot NNNN]` chip in Scene References' Visuals goes out as "Shot NNNN (reference image K)". R3 main refuses a Scene submission whose member frame can't be read, naming it; nothing sent. R4 the Scene-mode Sequence node says "Made from N scene frames and M references". R5 the PNG-frame migration converts frame and history in one pass and repoints every path in the shot (any node's take, the stored graph) and the media registry; the flat-layout relocation uses the same remap. Record in tasks/todo.md.
- Found by the built app: the R3 refusal landed in step 3's error line, behind the open canvas, with Electron's "Error invoking remote method …: Error: Error:" in front. Fixed (R6): that line floats over an open shot or sequence canvas, and the sequence Generate errors are cleaned (`errorWords`).
- Evidence: app `npm test` typecheck clean, 394 files, 5153 passed, 15 skipped. Built app `scripts/sequence-magic-verify.mjs --app _verify-build` 75/75 at `--scale 1` and `--scale 1.5` (12 new checks: PNG frame converted with take and registry on one JPEG, in-use badges, source line, frame chip, missing frame refused over the canvas with nothing sent), no renderer errors (`tasks/screenshots/2026-12-16T00-31-59-555Z-sequence-magic-1`, `...T00-33-03-262Z-sequence-magic-1.5`; `13` is the refusal). Each new regression test failed with its fix taken out.
- Blocked: the project reviewer (`npm run review` needs GAB_API_KEY/CASCADE_API_KEY, not set here).
- Not changed (for Chuck): a shot canvas's Generate errors still keep Electron's "Error invoking remote method …" prefix (they now show over the canvas, but only the sequence paths were cleaned); a typed `@[Shot NNNN]` shows as plain text in the Visuals box (the box's chips are references only), though it goes out correctly.
- Next: commit when asked. A running dev app needs a restart (main and renderer changed).

## 2026-12-15 - animatic: several takes of one shot (P0-P3) + Refresh from Storyboard (Feature #21)
- Completed:
  - **P0 export.** Unique names, reels and asset extents per take segment.
  - **P1 pinned clips.** Normalize, upkeep skip, registry refs, renumber/delete re-point, delete guard. Stable take
    numbers T1 = oldest, with ★ on selects.
  - **P2 editor.** The Takes picker (T) with Cut here / Insert after / Swap / Pin, "Add to animatic" in the node graph
    and history menus, and lettered strip labels.
  - **P3 Refresh from Storyboard.** A pure planner (`shared/storyboard-refresh.ts`) and a toolbar preview panel. Apply
    is one undo step.
  - **Review.** The independent review's 5 planner findings are fixed, with tests.
  - **Gates.** `npm test` 5244 passed / 0 failed. The built-app script passes 22/22
    (`tasks/screenshots/2026-12-16T03-14-04-221Z-animatic-takes/`).
- Blocked: nothing. Not committed (not asked). The working tree also holds the other workstream's uncommitted
  changes.
- Next: commit when asked. A running dev app needs a restart, because main and renderer changed.

## 2026-12-16 - Bugs #45 (reference chips keep their places) and #46 (a generator wired into a prompt gets a chip) (master, not committed)
- Completed:
  - **#45.** Removing a chip leaves its place empty, shown as a dashed "Empty" socket. No other chip moves, renumbers or takes over another chip's words. The places survive reopening.
    - `syncRefTags` now matches chips by identity.
    - Prompt sockets are never compacted (`promptRefSlots`, `withPromptRefWires`, `planPromptWireChange`, `repairPromptRefEdges`).
    - A wire on the open socket goes after the last place. Magic's re-wire fills the empty places first.
    - `citePrompt` now numbers ten or more uploads right.
  - **#46.** Dragging the image generator into the composer or an Edit Image prompt writes its chip at once. The stale `cb.current.references` read after the await is fixed.
    - Into a video or edit-video prompt, the generator gets a chip named for its node (`@[Image node frame]`), cited by the number its selected take uploads as (`citeWiredGenRefs`, `resolvePromptRefs`' `sent`).
    - The storyboard's Generate video dialog sends the same take (`production:generateVideo`, `wiredGenChipNames`).
    - The Genjutsu chips are named after their canvas titles, so the two kinds never collide.
- Evidence:
  - Each new test was seen failing on the code before its fix, then passing.
  - `npm test`: typecheck clean, 405 files, 5284 passed, 0 failed.
  - Built app `scripts/ref-chip-verify.mjs`: 43/43 at `--scale 1` and `--scale 1.5`; screenshots in `tasks/screenshots/2026-12-16T08-50-34-786Z-ref-chips-1/` and `...08-51-28-514Z-ref-chips-1.5/`.
  - Independent review: three findings fixed with tests, one reported.
- Blocked: the project reviewer (`npm run review` needs GAB_API_KEY/CASCADE_API_KEY, not set here); a subagent review was run instead.
- Not changed: `citePrompt` numbers a video upload among the images ("reference image N"), while the Higgsfield CLI sends videos in their own `--video-references` array. This was already true for saved video references; it now also shows on a wired video-node clip's chip. The fix depends on how each vendor binds a video array, so it is left to decide. An older `app/_verify-build` from 2026-12-15, not made by this session, was left in place.
- Next: commit when asked. A running dev app needs a restart (main and renderer changed).

## 2026-12-16: Node view: media colors (#35), resizable prompt nodes (#71), Frame output magnifier (#72)

- Done:
  - #35: nodes are colored by what they output (image blue, video purple, the rest unchanged); wires read the same palette, so the video wire went from fuchsia to the node purple.
  - #71: prompt nodes resize from edges and corners; the text rewraps and scrolls inside; the size is saved in `graphLayout.sizes` and is one undo step per drag.
  - #72: Frame output has the magnifier; all nodes now share one `NodeZoomButton`.
- Evidence:
  - `npm test`: typecheck clean, 409 files, 5341 passed, 0 failed.
  - Built app `scripts/node-view-verify.mjs`: 85/85 at `--scale 1` and `--scale 1.5`; screenshots in `tasks/screenshots/2026-12-17T00-53-06-238Z-node-view-1/` and `...00-54-58-619Z-node-view-1.5/`.
  - Seen failing without their fix: the one-save-per-drag test (3 saves mid-drag) and the Frame output stale-data test.
  - Independent review (subagent): two findings fixed, three reported in `tasks/todo.md`.
- Blocked: the project reviewer (`npm run review` needs GAB_API_KEY/CASCADE_API_KEY, not set here); a subagent review was run instead.
- Next: commit when asked. A running dev app needs a restart (renderer changed).

## 2026-12-17: Image Suite queue: finished generations missing from History; the button hid the cost of queueing another

- Done:
  - Root cause: main and the Image Suite page each wrote the whole session file; a page opened after a job was sent wrote its older list over main's entry. Shared with bug #47 (receipts wiped by the same save; nothing fetched a suite picture without a click).
  - History is main's (`suite:changed`, `saveSuitePageState`); one job's life in `main/suite-generations.ts`; a collector fetches late pictures; nothing the provider accepted is sent again; failed jobs stay in History with their reason and Try again.
  - History shows queued, generating, still rendering, failed and not sent, with counts.
  - Every generate button that queues while running keeps its live price (`GenButtonLabel`).
- Evidence:
  - Unfixed build `scripts/suite-queue-verify.mjs`: 4 pass, 15 fail (`tasks/screenshots/2026-12-17T15-38-50-317Z-suite-queue-1/unfixed-build-run.log`).
  - Fixed build: 26 of 26 at `--scale 1` and `--scale 1.5`; screenshots in `tasks/screenshots/2026-12-17T16-53-40-132Z-suite-queue-1/` and `...16-54-16-335Z-suite-queue-1.5/`.
  - `npm test` (app): 415 files, 5642 passed, exit 0. `core`: `check:fast` exit 0, 330 tests passed.
  - Protections out: 20 and 4 tests fail.
  - Two independent reviews (subagent): their confirmed findings fixed with tests; the rest listed under Left in `tasks/todo.md`.
- Blocked: the project reviewer (`npm run review` needs GAB_API_KEY/CASCADE_API_KEY, not set here).
- Next: commit when asked. A running app needs a restart (main and renderer changed). Decide whether to put `out/suite/Angle 12.png` of production `mvzku671-kpq0mz` back into History (lost to this bug before the fix; the file is on disk).

## 2026-12-17: Design page: dragging a reference to reorder it (regression from `1c47340`) (master, not committed)

- Done:
  - How it failed: the drag never started when the press landed on a hover button or the in-use chip. `1c47340` spread the button rail over the whole picture (two or three columns) and added a fifth button; only the picture was draggable. At the smallest tile size 14 of 20 points on a picture were dead. Empty cards could never be picked up.
  - Fix in `RefFigure` (`dragProps`): the rail, the chip and the picture in every state pick the tile up; a drag begun on a button shows the picture. Reorder rule, saved data, filters, lightbox: untouched.
  - New built-app check `app/scripts/ref-reorder-verify.mjs` (real mouse); new tests in `app/test/reference-order.test.ts`.
- Evidence:
  - Unfixed build: 37 of 44 (`tasks/screenshots/2026-12-17T18-56-53-146Z-ref-reorder-1/unfixed-build-run.log`).
  - Fixed build: 44 of 44 at `--scale 1` and `--scale 1.5` (`tasks/screenshots/2026-12-17T19-02-07-297Z-ref-reorder-1/`, `...19-03-37-406Z-ref-reorder-1.5/`).
  - Fix taken out: 2 of the new unit tests fail.
  - `npm test` (app): typecheck clean, 415 files, 5646 passed, exit 0. `scripts/ref-category-nav-verify.mjs` (#76/#77) on the fixed build: 43 of 43.
- Next: commit when asked. A running app needs a restart (renderer changed).

## 2026-12-17: Hidden test mode: tests and checks no longer open Cascade windows over what Chuck is doing (master, not committed)

- Done:
  - Cause: `npm test` starts no Electron; the windows came from the 38 built-app scripts in `app/scripts`, each of which spawned Electron with a normal window.
  - `src/main/test-hidden.ts` and `test-hidden-boot.ts` (first import of `index.ts`): with `CASCADE_TEST_HIDDEN=1` or `--test-hidden` every window is `show: false` and stays so, no taskbar button, dialogs, menus, browser, Explorer, notifications and sound are logged instead of shown, the profile is never the real one, and the app leaves when its script is gone.
  - `scripts/lib/launch.mjs` (`spawnCascade`): the one way a script starts Cascade. Hidden by default, `--visible` to watch, a profile of the run's own required, the process tree ended with the script, a build from before hidden mode refused. All 38 scripts use it; `npm test` runs with the flag.
  - `scripts/focus-audit.mjs` (records the foreground window and every window that appears while a command runs) and `scripts/hidden-mode-verify.mjs` (the mode itself, on the built app).
  - Standing rule 4 and "Hidden test mode" in `CASCADE.md`.
  - Two faults of the hidden window itself, found by running every check hidden and fixed: a maximized window was not maximized in size; the page's animation frames stopped for about 300 ms now and then.
  - `sequence-magic-verify.mjs` check 13 waited for less than it compared; fixed.
- Evidence: the table in `tasks/todo.md` (Review). In short: app 5696 tests and core 330 pass; 29 of 33 built-app checks exit 0 hidden; every run 0 windows, 0 foreground changes, 0 processes left; the real profile's newest file is from before the work.
- Not hidden mode, left as found: `ref-import-verify` (1 check), `assets-menu-verify` (3) and `mograph-verify` (2) expect what the app did before `1c47340`, `0ec8296` and the Refine tab.
- `--visible` confirmed on screen once, with Chuck's yes: the window opened and came to the front, and the audit reported exactly that (exit 3).
- Next: commit when asked. A running app needs a restart to have the mode (main changed); the installed Cascade does not have it until the next build.

## 2026-12-17: References: custom names on save, and bulk actions on the Design page (master, not committed)

- Done:
  - Custom names. The save popup lost or doubled the typed name when typing started in the frame between "suggestion set" and "suggestion selected" (`NamePromptHost`); now one keyed form selecting in a layout effect. One collision rule everywhere (`Hero.001`, `collisionFreeRefName` in `shared/ref-names.ts`; was `_dup` in main and `_001` in the page), and the popup says the final name before Save. "Save image as…" / "Save video as…" on a reference offer the reference's name (`production:saveReferencesAs`, `main/reference-export.ts`).
  - Bulk actions. Selection across categories (Ctrl+click, Shift range in page order, Ctrl+A for what is shown, Esc or empty space clears, Delete key asks). References' own right-click menu with counts (`reference-menu.tsx`): Save N, Rename N, Move N to (with New category…), Delete N. Dialogs in `reference-bulk.tsx`. Main: `renameReferences` (pipeline), `trashReferencesEach` (reference-trash), four new IPC channels. Rename and delete are one save each, so one Undo; save copies files out and changes nothing in the project.
  - Hidden test mode gained `CASCADE_TEST_DIALOG_FOLDER`: the patched folder and save dialogs answer with the check's folder instead of "cancelled"; still nothing shown.
  - Independent review (subagent) of the main changes; four findings fixed, listed in `tasks/todo.md` (Review).
- Evidence: `tasks/todo.md` (Review). `npm test` 422 files, 5783 passed. Built app: `ref-save-name-verify` 28 of 28, `ref-bulk-verify` 37 of 37 at `--scale 1` and `1.5` (focus audit: clean), `ref-reorder-verify` 44 of 44, `ref-category-nav-verify` 43 of 43, `ref-trash-verify` 64 of 64.
- Blocked: nothing. `npm run review` not run (no API key); the subagent review stood in.
- Next: commit when asked. A running app needs a restart (main and renderer changed).

## 2026-12-18: Reference names: Blender's .001 everywhere, the rename that makes room, `_dup` names migrated (master, not committed)

- Done:
  - Rename: a name held by a reference of the same family is taken from it and the holder gets the lowest free number ("Hero.001" to "Hero": the old "Hero" becomes "Hero.001"); any other taken name numbers the renamed one. Blender 5.3's rule, measured headless. Single and bulk rename share one plan (`planReferenceRenames`) and one rewrite (`applyReferenceRenames`); the bulk preview lists the reference that makes room.
  - Every path that names a reference is on the one rule, the automatic names too (`Saved Ref`, then `Saved Ref.001`); `normalize` numbers a repeat on every read and save.
  - `_dup` names are migrated once on open (schema 4, backup in `pre-migration/`), old name kept as an alias; a trashed one on restore.
  - Independent review (subagent): seven findings fixed (a character's name is not takeable, outdated shots and stashed prompts follow a rename, a job's result keeps a rename made meanwhile, names matched as tags match them, only a video's 720p copy follows, typed `_dup` names survive the Trash, two migration edge cases).
  - New check `scripts/ref-blender-names-verify.mjs`; `ref-save-name-verify` and `ref-category-nav-verify` expect the new automatic names.
- Evidence: `tasks/todo.md` (Review). `npm test` 423 files, 5833 passed; core 330 passed. Built app hidden: `ref-blender-names-verify` 36 of 36 at `--scale 1` and `1.5` (focus audit: clean); `ref-save-name` 28, `ref-category-nav` 43, `ref-bulk` 37, `ref-trash` 64, `ref-reorder` 44, `ref-chip` 43, all passing.
- Blocked: nothing. `npm run review` not run (no API key); the subagent review stood in.
- Left as found, listed in the Review: a character sheet finds its reference by name; a rename does not reach Image Suite, 3D, Mograph sessions or queued jobs.
- Next: commit when asked. A running app needs a restart (main and renderer changed).

## 2026-12-18: The @ menu gets type and category filters; the Image Suite never offers a video (master, not committed)

- Done:
  - One menu (`useRefTagMenu`), one rule table (`REF_TAG_SURFACES`). Every host names its prompt kind and the media it can send. Picture prompts (Image Suite, Generate reference, character description, frame prompts, node frame and edit-image prompts) offer pictures only, with Video and Audio greyed and the reason. Video prompts offer all three; Genjutsu greys Video; 3D and Refine grey Audio.
  - Filter bar: All/Image/Video/Audio and a category picker (Design-page order, counts). Combined with the typed text; the box keeps the focus and the `@query`. Alt+arrows for both filters, Esc closes the list first, then the menu. An empty result names the filters, with Clear filters.
  - Remembered per prompt kind (`localStorage`, session copy when storage refuses); a type the prompt can't take is never restored.
  - `PromptReference.category` from `allPromptRefs`.
  - Independent review (subagent): six findings fixed. The worst was Esc in the node view blurring the box and then closing the node view.
  - New check `scripts/ref-tag-filter-verify.mjs`. `pa-suites-verify` and `ref-blender-names-verify` read the references, not the filter buttons.
- Evidence: `tasks/todo.md` (Review). `npm test` 424 files, 5860 passed. Built app hidden: `ref-tag-filter-verify` 28 of 28 at `--scale 1` and `1.5` (focus audit clean); `pa-suites` 51, `ref-blender-names` 36.
- Blocked: nothing. `npm run review` not run (no API key); the subagent review stood in.
- Next: commit when asked. A running app needs a restart (renderer changed).

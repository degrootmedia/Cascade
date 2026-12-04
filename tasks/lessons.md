## 2026-10-21 - Lightbox close icon rendered giant (broad `img` rule vs icon <img>)

- Symptom: the new shared lightbox showed a giant red X in the corner. The
  close button's `XIcon` is an `<img class="cascade-icon" width=13>`, but the
  lightbox card's media rule (`.prod-ref-lightbox-card img { width:auto; ... }`)
  outranks the width attribute, so the 365pt source SVG painted near full size.
- Rules:
  1. Any container rule that styles content `img`s must exclude `.cascade-icon`
     (`img:not(.cascade-icon)`) — the shelf/poster rules already did; the
     lightbox card rule predated icons living inside it. When adding an icon
     button inside a media container, check its `img` rules first.
  2. Icon semantics: X = close/dismiss a surface, trashcan = delete/remove a
     thing. Sharing one glyph for both reads as a bug to users.


# Lessons (judgment lessons only)

Mechanical rules live in tests, not here: see `app/test/lessons-guards.test.ts`,
`app/test/source-guards.test.ts`, `app/test/voice.test.ts` (pinned whisper URL),
`app/test/prompt-grammar.test.ts` (idempotent brand insert) and the `structuredClone`
store tests. Each entry below: what happened, what to do instead, how you can tell.

## Selection is not focus in editors
- Happened: node-graph prompt blanked after a style change; a caret restored into an unfocused contenteditable looked like user focus, so the real update was deferred forever.
- Do: gate "don't clobber the user's edit" on `document.activeElement`, never on a selection alone.
- Tell: "closing and reopening fixes it" means local state is stuck out of sync with a correct prop; check echo/sync guards first.

## Shot-owned drafts and read paths
- Happened: Magic Prompt text bled between frames (unkeyed composer, whole-document saves, rebase copying a whole map, reads blocked behind a long write queue).
- Do: key components by the entity that owns their draft; keep per-key maps that long jobs mutate single-writer (main); never let a read await a queue stuck behind an unrelated job; make live text carry its shot id.
- Tell: another shot's text appears, or a panel goes blank during bulk generation.

## Never claim a UI control exists without grepping its call site
- Happened: told the user about a "Refresh" button that only existed as an IPC entry plus CSS.
- Do: grep the renderer for the IPC method/class and confirm an onClick calls it.
- Tell: contract entry + stylesheet rule but no caller.

## Advisory previews must mirror the submit's required inputs
- Happened: cost quotes hid whenever a mode needed media the probe didn't send.
- Do: mirror required inputs; retry once only on the specific rejection message.
- Tell: the pill silently disappears for some modes.

## Relocating an asset that several fields share
- Do: update every field that points at it, memoize the move per old path, wire it into renumber path-patching, and bump `PRODUCTION_SCHEMA_VERSION` for any new one-time migration (a guard test flags a changed migration set).
- Tell: clips orphaned after reorder; migration never runs on stamped documents.

## Re-derive test expectations when a representation changes
- Do: derive each expectation from the new semantics; use distinct timestamps in fixtures when order matters.
- Tell: a "newest-first" assertion that is flaky across same-millisecond writes.

## Refactors: diff control flow, not text
- Happened: a dropped `if (equal) return old;` caused an infinite render loop that looked like a test-runner hang.
- Do: list every early return/break in the old block and confirm the new one has it; A/B with git stash.
- Tell: the runner hangs at the banner.

## Job persistence: files on disk are not proof of a saved record
- Do: verify the production JSON after a job, not only the files. (The rebase copy list itself is guarded by `lessons-guards.test.ts`.)
- Tell: file on disk, no record pointing at it, success emitted.

## Never hold a document reference across an await (clone-on-load covers most of it)
- Tell: "file written, no record, no error" means the record landed on a detached object.

## Model capability classification (no automated check yet)
- Do: classify from structured fields; use the description only when structured fields are silent.

## Probe the real reply shape
- Do: probe the live server before trusting typecheck; silent catch-to-null paths hide failures. (Nested-JSON parsing is guarded by a test.)

## Option lookups must use the submission's mode selection; mirror vendor form schemas field for field
- Tell: an enum offers a value the submitted mode rejects, or a required sub-field is dropped.

## Backend mode-inference rejections are binding problems
- Do: retry once with the anchor role rebound, reusing uploaded media; exclude tween submissions.

## Measure before optimizing
- Do: benchmark the real component on several axes (shots, refs, categories); memoized children need reference-stable props.

## Verify the artifact the user actually runs
- Do: rebuild/repackage so the tested binary carries the change; restart the Electron main process after adding IPC handlers.
- Tell: renderer changes work while new IPC says "No handler registered".

## Paid probes must be resumable
- Do: structure as phases (submit, then followup `<jobId>`) and dry-run against fakes first.

## Icon semantics and Settings checkboxes
- Do: X means close, trashcan means delete. Reset checkboxes inside `.settings` (`flex: none; width: auto`) and scope label overrides as `.settings .my-label` (a guard test checks the reset exists).

## Editing files
- Do: use the Edit tool for all text changes. Encoding damage is caught by `lessons-guards.test.ts`.
- When editing files with near-identical sibling blocks (e.g. `NodeGraphModal.tsx`), include a component-unique anchor in the edit and grep the intended component afterwards.

## Audio, media and timeline UI
- Serve large media over the `cascade-media://` streaming protocol, not base64 over IPC.
- Use one decoded `AudioBuffer` for playback and waveforms; precompute peaks once.
- Attach `{ passive: false }` native wheel listeners when an element owns the wheel gesture.
- Compute seek positions from the interacted element's own rect; stop `pointerdown` propagation on inner draggables.
- Pool one media element per clip instead of swapping `src`; a decode failure must not overwrite a valid duration.
- Keep original filenames for imports; collision-handle instead of renaming.
- Drop per-shot fields when the data model moves to one production-wide resource.
- Model-driven pickers read their options per selected model at render time and re-validate on change.
- Keep prompt display and transport forms separate; remove generated sections paragraph-scoped; queue debounced prompt saves latest-value-first; cache per-shot prompt display and ignore null refresh results.
- Storyboard history derives from generation nodes; promotion updates the node's selected index and output pipe, not only `artwork`.

## A supersede-delete that only happens in memory never reaches the persistence sink
- Symptom: a storyboard 'pending' badge stuck on forever (0000_Co-Mo Santa
  Tests shot 0200) while jobs.json was empty and newer takes existed.
- Cause: `imageGenFn` deleted `shot.pendingImageGen` in memory at submit
  ("fresh submission supersedes"), but the persisted copy is owned by
  `pendingImageSink`, which was only told `null` when the SAME run had
  recorded a pending (`pendingRecorded`/`submitted` gate). A synchronous
  success (no `historyId`, so nothing recorded) never notified the sink.
- Rule: any in-memory delete of a sink-owned field needs a matching sink
  notification on EVERY exit that supersedes it — capture "there was a
  stale record at entry" and OR it into the clear-notify gate. Check all
  transports/kinds that share the pattern (found in image + video, MCP +
  both CLIs; fixed 2026-10-27 with sink-level regression tests).

- FFmpeg filters that buffer to EOF (`areverse`, `reverse` on audio,
  loudnorm analysis, etc.) must never sit downstream of an infinite
  lavfi source (`anullsrc`): a muted+reversed clip hung the render
  forever because the silent-track chain inherited `areverse`.
  Rule: whenever a filter chain is built conditionally, check each
  EOF-dependent filter against EVERY input source variant (real file
  vs lavfi silence). Found by the A14 torture fixture (2026-11-02);
  guard test in timeline-audio.test.ts.

- Windows PowerShell 5.1 reads BOM-less .ps1 scripts as cp1252: any
  non-ASCII literal (em dash, ≈, ×) inside surgery-script replacement
  text lands in the target file as mojibake. Rule: keep PowerShell
  line-surgery replacement text pure ASCII (or splice chunks written
  by the file tools). Caught by the lessons-guards encoding test
  during the old-animatic-strip removal (2026-11-03).

## "Connected" is a transport claim, not a discovery claim
- Happened: OpenArt MCP showed connected while every picker was empty — the host-side MCP result text was sliced at 50k, cutting the >50k model-list JSON mid-document so discovery parsed to zero (2026-11-10).
- Do: never cap machine-parsed host replies at conversational sizes; treat an empty catalog parse as a failure (retry + keep last good), and surface discovery state next to connection state so "connected but model-less" is visible where users look.
- Tell: server healthy, tools listed, but a downstream list is empty everywhere at once — probe the raw reply length before trusting the parser. Guard: `app/test/mcp-discovery.test.ts`.

## A vendor reply echoes its inputs ahead of its outputs - on every media kind
- Happened: an OpenArt video job with a VIDEO reference stored the reference clip as the take (2026-12-02). The finished-job reply lists uploads under `inputImages` (videos included) before the output under `resources`; the parser knew neither key, walked the reply in document order and kept every video URL, and the first one that downloaded won. The image path had survived the same echo only because it excluded uploaded inputs by identity; the video path passed no exclusion. A last-resort regex over the whole reply text reached the same wrong file whenever the real output was missing.
- Do: (1) name the reply's input and output keys from a captured live reply, not from a guess; (2) give every result lookup the submission's input identity (uploaded URLs + content hashes) on every media kind, and persist it on the pending receipt so a later Fetch applies it too; (3) never regex-scan a structured reply for "some media URL"; (4) a finished job whose output cannot be fetched is its own outcome: fail visibly with a user-facing message and keep the receipt - never substitute anything else from the reply, never report it as "still rendering", never drop the receipt.
- Tell: a "result" with the input's resolution, duration or audio layout instead of the requested ones; a take that finishes suspiciously fast. Compare the stored file's hash against the input's before believing a generation succeeded. Guard: `app/test/openart.test.ts` ("with a video input", "live reply shape"), `app/test/recheck-refresh-guards.test.ts`.
- Method that worked: a read-only probe (`app/scripts/openart-video-live.ts replay`) that feeds an EXISTING finished job through the real provider method, built once from the pre-fix commit and once from the fix. Same job, same reply, two different downloads - a free, exact before/after, with no new generation needed to prove the root cause.

## A hard kill is not a restart (built-app verification must quit like a user)
- Happened: the Anthropic verification saved an API key, killed the app (`child.kill()`), relaunched, and found the key gone - which read as a persistence bug in the new code (2026-12-03). It was the harness: Chromium writes `<userData>/Local State` (the OS-protected key that safeStorage encrypts with) lazily, about 10 s after a fresh profile's first launch or on a clean exit. Kill inside that window and everything encrypted so far is undecryptable on the next run. Probed three ways: kill after 3 s lost the key, kill after 20 s kept it, closing the window after 3 s kept it. True of every provider's key, and not new.
- Do: in a built-app harness, restart by closing the window (`page.evaluate(() => window.close())`) and waiting for the process to exit; keep `kill()` as the fallback only. When a "saved secret vanished" report comes in, check whether `Local State` exists in the profile before touching settings code.
- Tell: `settings.json` holds the encrypted value but `hasApiKey` is false after relaunch, and the profile has no `Local State` file. Harness: `app/scripts/anthropic-verify.mjs` (`quit`).

## The dev app owns app/out - build somewhere else to verify
- Happened: `npm run dev` was running out of `app/out` while a change needed the built-app gates; `npm run build` would have rewritten the main and preload bundles under the running app (2026-12-03).
- Do: check for a running Electron first (`Get-CimInstance Win32_Process -Filter "Name='electron.exe'"`). If one is running from `app/`, build to a side folder and launch that: `npx electron-vite build --outDir _verify-build`, add `_verify-build/package.json` (`name`, `version`, `"main": "main/index.js"`), copy `app/skills` and `app/surface-skills` into it (the unpackaged app reads bundled skills from `app.getAppPath()`), then pass `--app _verify-build` to the check: `scripts/anthropic-verify.mjs`, `scripts/mograph-verify.mjs` and `scripts/ui-verify.mjs` all take it (since 2026-12-03). `_*` is gitignored; delete the folder afterwards.
- Tell: `out/main/index.js` has the same timestamp as the running `electron.exe`'s start time. Also remember the dev renderer hot-reloads source edits while main and preload stay old, so the running app is half-updated until it is restarted.

## Show a secret by allowlist, never by pattern
- Happened: the first key mask kept "whatever looks like a vendor prefix" (`^[a-z]{2,4}-([a-z]{2,6}-)?`) and so displayed `gab-key-` from a key where those characters were part of the secret (2026-12-03, caught by a test before it shipped).
- Do: anything that decides which part of a secret may be shown is an explicit list of known-public values (`PUBLIC_KEY_PREFIXES` in `app/src/shared/providers.ts`); unknown shapes show nothing but the last four characters.
- Tell: a display rule for secrets that contains a regex quantifier. Guard: `app/test/anthropic-provider.test.ts` ("never reveals more than a known public prefix").

## "Pinned" is a claim about an SDK - prove it with the environment set
- Happened: the Anthropic client's comment said everything the SDK reads from the environment was pinned. It was not: `ANTHROPIC_CUSTOM_HEADERS` has no option, is read in the SDK constructor and is applied after the credential, so an `Authorization` line in the environment replaced the saved key on every request. Found by the independent review, not by any of 42 tests (2026-12-03).
- Do: when code promises that a vendor SDK takes nothing from the environment, list what the SDK actually reads (grep its `readEnv` / `process.env` uses) and write one test that sets every one of them to a wrong value and asserts what arrives on the wire. Re-run that grep when the SDK is upgraded.
- Tell: a comment that says "pinned" or "ignored" about a library's behaviour with no test that sets the variable. Guard: `core/test/anthropic.test.ts` ("takes nothing from the environment").

## A translated history must be tested against a request it no longer fits
- Happened: history is stored in one format and translated per provider. The Anthropic translation was tested with tool rounds and the tools that made them; a chat switched to "no folder" keeps the rounds and loses the tools, a shape the API rejects, and every later message in that chat would have failed (2026-12-03, review).
- Do: for any provider translation, test the history against each agent shape that can load it: no tools at all, a different tool set, a history written by another provider, a history cut off mid tool round. The stand-in server accepts anything, so assert on the request body, not on the reply.
- Tell: every translation test passes the same tools that appear in its history. Guard: `core/test/anthropic.test.ts` ("keeps earlier tool rounds as plain context when the request defines no tools").

## A job's IPC reply is not a notification
- Happened: finished videos were saved but the storyboard frame stayed empty/old until some unrelated action (re-plugging a wire) returned the whole project (2026-12-03). Only the window awaiting the generation got its result; queue retry, resumed jobs, agent tools, a reloaded window and the second canvas window got nothing. Mid-job receipts had the same hole: the "video pending" badge never appeared.
- Do: every background save in main goes through `saveJobResult` (save + `production:changed`); windows re-read on that event. Never `productions.saveProduction` from a job or a pending-receipt sink. When applying a re-read, drop the answer if the user edited meanwhile and read again.
- Tell: "it appears after I toggle / re-plug / reopen" - compare the saved project with the screen first; if the file is right, look for a missing push, not a bad save. Guard: `app/test/job-result-refresh.test.ts`; end to end with a fake vendor: `app/scripts/frame-video-verify.mjs`.

## Selecting at the start of a drag moves what is being dragged
- Happened: in the Mograph editor a selection opens an inspector, which resizes the preview and the timeline. A box selection and a drag of an unselected clip both selected at once, so everything shifted under the pointer halfway (2026-12-03, caught while building, not by a user).
- Do: while the pointer is down only mark what will be selected; select on release.
- Tell: the first drag after a click elsewhere lands in the wrong place, the second one is right. Guard: `scripts/mograph-verify.mjs` ("also when it was not selected before").

## A hidden window shares the app's zoom
- Happened: the Mograph recorder cropped every review picture, then failed with "produced a 900 x 506 frame for a 1280 x 720 video", on a machine where Cascade was zoomed to 142% (2026-12-03, reported by the operator). Chromium keeps one zoom level per site for a whole session, so any window that loads an app page gets the person's zoom. Every check had run at 100%.
- Do: give a window that renders for output its own session (`partition`), and attach the page policy and `cascade-media` to it (`STAGE_PARTITION`). Test with the app zoomed in and out, not only at different display scales.
- Tell: output is cropped or the wrong size on one machine only, and the ratio is a power of 1.2. Guard: `scripts/mograph-verify.mjs` ("with Cascade zoomed in / out").

## A hidden window still lays out on the display's scale
- Happened: the Mograph recorder overrode the device scale to 1 (DevTools `Emulation.setDeviceMetricsOverride`) and was only ever run on a display at 100%. When the display went to 150% the "pixel for pixel" check failed: anything with an odd size or position landed on half a device pixel and was resampled (24,714 of 1,752,804 pixels off), so the same spec recorded differently on different machines (2026-12-03, caught by `scripts/mograph-verify.mjs`, not by a user).
- Do: for anything that must render the same everywhere, run the built-app check at more than one display scale (`node scripts/mograph-verify.mjs --scale 1` and `--scale 1.5`; the flag is Chromium's `--force-device-scale-factor`). In an offscreen Electron 33 window the override does not change the layout grid; cancel the scale inside the page instead (`app/src/main/mograph/stage-fit.ts`).
- Tell: an image comparison that passes for even sizes and fails for odd ones, or a check that passed yesterday and fails after a monitor or remote-desktop change with no code change.

## A recorded frame must not depend on what was on the stage before
- Happened: (2026-12-04, found by review, not by a user) the Mograph gsap timeline was built from nodes measured wherever the playhead stood when the spec loaded, so one instant gave two pictures. Every check until then took its stills going forward from a fresh load, which is the one order that hides this. A library can also keep a clock of its own behind an option that reads as off: tsParticles 3.9 watches its canvas for a resize even with `resize: { enable: false }`.
- Do: for anything recorded, take the same instants twice, the second time in another order and after a visit to a different instant, and compare bytes (`scripts/mograph-verify-libs.mjs`, the A9 checks). Build anything measured on the page from a fixed instant (`startGsap` in `mograph-stage/stage.ts`). For a library that runs by the clock, read how it starts its timers and observers instead of trusting the option's name (`tame` in `mograph-stage/particle-layer.ts`).
- Tell: a still that differs from the same frame of an export, or two exports of one video that differ in whole shapes. (A few antialiased edge pixels of one frame are Chromium's rasterizer, not the app's state: see the Review in `tasks/todo.md` for 2026-12-04.)

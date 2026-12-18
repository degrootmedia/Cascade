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
- Do: use the Edit tool for all text changes. Encoding damage is caught by `lessons-guards.test.ts`. (2026-12-08: slipped twice in one task, a Python rewrite of `shared/accounts.ts` and a `sed -i` on a comment line, each because the change looked too small for Edit. Size is not the test: every text change goes through Edit.)
- Again: (2026-12-16) a test block appended with a shell heredoc (`cat >> file`) gave a CRLF file 29 LF lines (`w/mixed` in `git ls-files --eol`); fixed with `unix2dos`. Appending is a text change too: Edit. The same day a `sed -i` went into a command line out of habit (it changed nothing, by luck).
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
- Do: check for a running Electron first (`Get-CimInstance Win32_Process -Filter "Name='electron.exe'"`). If one is running from `app/`, build to a side folder and launch that: `npx electron-vite build --outDir _verify-build`, add `_verify-build/package.json` (`name`, `version`, `"main": "main/index.js"`), copy `app/skills` and `app/surface-skills` into it (the unpackaged app reads bundled skills from `app.getAppPath()`), and `app/src/main/model3d/tripo.md` to `_verify-build/src/main/model3d/` (3D Suite reads it there unpackaged; without it Tripo mode says "The 3D skill file for Tripo is missing", 2026-12-08), then pass `--app _verify-build` to the check: `scripts/anthropic-verify.mjs`, `scripts/mograph-verify.mjs` and `scripts/ui-verify.mjs` all take it (since 2026-12-03). `_*` is gitignored; delete the folder afterwards.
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

## A drop sent to an element proves nothing about dropping on it
- Happened: the Mograph Assets panel took files only over its own content and not while another tab was open, yet the built-app check passed: it dispatched a `drop` event on `.mg-assets` itself (2026-12-04).
- Do: send drags through the browser by position (DevTools `Input.dispatchDragEvent` with real file paths; Playwright's mouse for drags inside the app), aim at the empty parts too, and only count a drop the page accepted on `dragover`.
- Tell: a drag check that names the element it drops on. Guard: `app/scripts/mograph-verify-drop.mjs`.

## Compaction must never summarize what the user wrote
- Happened: (2026-12-04, reported by the operator) a five-shot Mograph brief lost everything after 0:06. Compaction cut every old message to 1,000 characters, had a small model summarize that, and deleted the original from the history and the saved project, while the chat kept showing the whole brief. Screenshots counted at their base64 length, so it ran during the very first request. Nothing was shown or logged, so the agent could only say the brief "seems truncated".
- Do: fold only what the agent did (its replies, tool calls, results); keep the user's messages word for word, and shorten only a giant paste, with a mark. Weigh pictures by what they cost the model, not by their bytes. Show every compaction in the chat and write one counts-only line per request to `main.log`. Test compaction on the request body over a session long enough to compact more than once, on both wire formats. Then test what the first version missed (found by review the same day): what the second and third compaction still know of the first (earlier notes reach the summarizer whole), one request too long to fold (it must compact once, not every check), a turn the app started (goal continuation), and the app closing mid-request (the saved history and the saved chat must agree).
- Tell: the agent says something the user wrote is cut off or missing while the chat shows it whole. Read that session's `request to ...` lines in `main.log` ("N messages from the user (... all whole)"). Guards: `core/test/brief-survives.test.ts`, `core/test/compaction-review.test.ts`; built app: `app/scripts/brief-verify.mjs` (pass `--app` an old build to see it fail).

## What the app adds to a turn shares the user's turn: match the user's words, and dedupe after what removes things
- Happened: (2026-12-05, found by review and in the built-app check) a routed skill is an app-written message inside the user's turn. The stand-in matched "motion graphic" in that skill's own text, not in what the user typed, and the check hung on an approval nobody answered. The router's "already loaded" check ran before the compaction that could fold the earlier copy, so naming the skill again sent no skill at all. The cost readout's per-chat update created an empty transcript for a chat the window had never opened, so opening it showed nothing.
- Do: a stand-in or a rule that reacts to "what the user asked" reads the user's own message, never the whole turn. A dedupe ("already there, don't add it again") runs after every step that can remove the thing in that same request. A state update for something not loaded (a chat, a project) must not create it empty: loading checks for "present", not "has the right content".
- Tell: a check that hangs or answers differently once app-written text joins the turn; the model says it has no instructions it was just given; a chat that opens blank only after something happened to it in the background. Guards: `core/test/skill-router.test.ts` ("a routed skill and compaction"), `app/test/chat-usage-unopened.test.ts`.

## A billed response that fails still costs money
- Happened: (2026-12-05, found by review) the cost readout counted only replies that succeeded. A reply cut off at the output limit, a refusal, an empty reply or a refused notes call throws after the API has billed it, and the OpenAI path retried empty generations without counting them.
- Do: when an error is raised from a response that arrived, attach that response's usage to the error and count it before the error is shown; when a call is retried, add the failed tries to the result.
- Tell: the readout's total is below the provider's own figures over a session with errors in it. Guard: `core/test/usage-on-error.test.ts`.
- Also (second review, same day): an error that one catch counts and rethrows is counted again by the next catch, so take an error's usage once (`takeUsages`); and a retried call is several calls, so return failed tries beside the result instead of adding them into it.

## Phrase routing: probe with questions, negations and lookalikes, and lean towards a miss
- Happened: (2026-12-05) the film skill's triggers were checked only with requests to make a film and a motion graphic. Two review passes found 20+ sentences that loaded it wrongly ("How do I open the Production Assistant?", "make a film poster", "I can't use the production assistant"), and a load turns the film pipeline on for the chat for good.
- Do: before shipping a trigger, run it against questions about the thing, negations, the phrase inside a longer name, and statements that mention the place or tool; when a wrong load does more harm than a miss (here a miss costs one sentence: "use the Production Assistant" or /film), make the rules refuse doubtful cases.
- Tell: a notice "Skill: production:film" on a message that did not ask for a film. Guards: `core/test/skill-router.test.ts`, `app/test/skill-routing.test.ts`.

## An "only X changed" check compares against the state just before the action
- Happened: (2026-12-05) the Mograph text check "the panel edit changes only the title's words" compared the saved spec with the scene as first loaded. Two earlier steps had already changed other texts on purpose, so the check failed on a correct edit and looked like a bug in the panel.
- Do: in a sequence of end-to-end steps, take a snapshot right before each action and diff against it (`specBeforePanel` in `app/scripts/mograph-verify-text.mjs`), not against the opening state.
- Tell: an "only X changed" failure that names something an earlier step changed.

## A shortcut that skips a rebuild must keep every reason the rebuild had
- Happened: (2026-12-05, found by review) the Mograph stage's new words-only path (redraw only the texts whose words changed) was taken after a build that had warned, so the recorder, which keeps one stage for every render, kept an image that had failed and refused to export a file that was back. The old rule "a stage that warned is rebuilt on its next load" lived in one variable (`builtFrom`); the new path read another (`builtShape`).
- Do: when adding a faster path next to a rebuild, list every reason the rebuild runs (assets that failed, a flag from the caller, a library that must be restarted) and gate the new path on all of them; test it with the caller that never asks for a rebuild (here the recorder in `app/src/main/mograph/stage-window.ts`).
- Tell: a warning that survives a fix of its cause, or an export that fails once and then works. Guard: `app/test/mograph-text-stage.test.ts` ("a stage that could not load an image is built again on the next change").

## A live edit applied on every keystroke must be measured from where the editing began
- Happened: (2026-12-05, found by review) typing over a Mograph text rescaled its typewriter (`chars`) keyframes from the previous keystroke's words, so the short words on the way ("L", "La") pulled a part-way keyframe down for good.
- Do: any edit that derives a value from the old one (rescale, offset, snap) keeps the session's starting state and computes each keystroke from it (`setText(..., base)` in `app/src/shared/mograph/elements.ts`); test by typing the words letter by letter, not by setting the final words at once.
- Tell: a value that is right when pasted and wrong when typed. Guard: `app/test/mograph-text-fields.test.ts` ("typing over a typewriter...").

## Sibling keys share one namespace, whatever component they are on
- Happened: (2026-12-05, found by the end-to-end run) the new Mograph Parent picker was keyed by the selected object's id, beside the text inspector keyed by the same id. In the built app React gave no warning and left a stale picker in the panel at every text selected: 7 pickers after a long session, found only because a Playwright locator is strict.
- Do: give a conditional child a key only when it must reset state, and then prefix it with what it is (`parent:${id}`); a component with no state needs none. Before adding a child to a panel, read its siblings' keys.
- Tell: the same control twice in a panel, or controls naming objects no longer selected. Guard: `app/scripts/mograph-verify-parent.mjs` ("the properties panel has one Parent picker").

## A new element must not borrow a class that other code counts or selects by
- Happened: (2026-12-05) the Parent picker took the class `mg-inspector` for its padding; an end-to-end selector `.mg-inspector` ("the keyframe inspector is showing") then matched two elements, and the rule `.mg-inspector ~ .mg-props-empty` hid the panel's hint whenever an object was selected.
- Do: grep a class in the styles, the tests and the scripts before reusing it on something new; give the new element its own class and copy the few rules it needs.
- Tell: a strict-mode locator error or a hint that disappears after a UI addition.

## A pixel twin built from another page's measurements is exact only at that page's scale
- Happened: (2026-12-05) the parenting e2e compares each recorded frame with a "group twin" whose size was measured in the preview. At a display scale of 150% the recorder lays a text out a fraction of a pixel differently, so the twin's dot (not the real one, which reads its pivot in the recorder) moved: 82 pixels, at most 2/255, failed "pixel for pixel".
- Do: before allowing a tolerance, make the check say where the pixels differ (a bounding box) and allow only that place and size, with 100% scale kept exact. A drag in a list that scrolls near its edge follows the target until it stops moving.
- Tell: the same count of differing pixels at every instant of a moving scene (the difference is in something that does not move with it). Guard: `app/scripts/mograph-verify-parent.mjs` ("recorded ... every frame is the group twin's").

## Give a library only the input it parses without keeping state
- Happened: (2026-12-05) GSAP 3.15.1 CustomEase tests path data with a `/g` regex and `.test()`, so `lastIndex` carries over between calls: the same curve that mixes `C` with another command parses, then throws "Invalid CustomEase", then parses again. A reload or a second stage load would have built a different timeline.
- Do: normalise what a library gets to the one form it reads statelessly (Mograph custom eases reach GSAP only as `M`/`C` and separated plain numbers, `customEaseData`), and test creating the same thing twice in a row. Register nothing by name in a page-wide registry (custom eases are created with id `""`).
- Tell: a value that is right on one call and wrong on the next with the same input. Guard: `app/test/mograph-libs.test.ts` ("gives GSAP only M, C and plain numbers, which it reads the same every time").

## A brief shared by several writers carries its wording into all of them
- Happened: (2026-12-05) six agents adapted outside skills from one shared brief. To keep them consistent, the brief listed the avoid-list items in the words of the one source whose licence is unstated; the LottieFiles adaptation then repeated that list almost word for word, and the notices claimed nothing was copied. Review caught it.
- Do: when a source may only be paraphrased, keep its wording out of every shared instruction (state the rule in your own words, or point to the one paraphrased file), and run the word-overlap check on every file that came from the same brief, not only the one adapted from that source.
- Tell: the overlap check passes on the paraphrased file but a sibling file shares its distinctive lists. Guard: `app/test/mograph-motion-skills-review.test.ts`.

## A test double must answer as the real handler does
- Happened: (2026-12-05) the Storyboard UI tests mocked `approveMographStoryboard` to return a board already marked built. Main returns it unbuilt until the build's write passes, so the panel really showed "not built yet · the build stopped or failed" during every build, and no test saw it. A review found it by rewriting the mock to match the store.
- Do: build an IPC mock's answer from what the main handler returns (call the real store function in the mock where one can), and when a handler's result changes, grep the tests' mocks of it.
- Tell: a UI state the tests never reach although the real flow passes through it every time. Guard: `app/test/mograph-storyboard-ui.test.ts` ("· being built").

## Python on Windows writes CRLF unless told not to
- Happened: (2026-12-05) agents edited LF files (a skill .md, a test) with Python's text mode; Windows turned every line ending into CRLF, which `.gitattributes` forbids for surface-skills.
- Do: open files for writing with `newline=''` (or write bytes); check with `git ls-files --eol <file>` after a scripted edit.
- Tell: `w/crlf` in `git ls-files --eol` on a file that was `w/lf`.

## A run with no scale flag is at the display's scale, which here is already 150%
- Happened: (2026-12-06) `mograph-verify.mjs` with no `--scale` was taken as the 100% run; this display is at 150%, so both runs were at 1.5 (the full-window screenshots were both 1629x1076). The first explicit `--scale 1` run found a defect the two others had missed.
- Do: always pass `--scale 1` and `--scale 1.5` explicitly; read the "Display scale" line (devicePixelRatio) that report.json now records.
- Tell: equal full-window screenshot sizes across two runs that were meant to differ.
- Again: (2026-12-08) `page.setViewportSize` sent over CDP to the Electron window silently sets devicePixelRatio back to 1. A script started with `--scale 1.5` that resizes this way therefore runs at 1 after the resize. `refine-verify.mjs` found this. `pa-suites-verify.mjs` (lines 133, 205, 905) and `model3d-verify.mjs` (line 320) still call it, so their 1.5 runs were really at 1 from that point on.
- Do (sizes): set the window size via the BrowserWindow (or CDP `Emulation.setDeviceMetricsOverride` with `deviceScaleFactor` equal to the launch scale), never with `page.setViewportSize`. After every resize, check that `devicePixelRatio` equals `--scale`.
- Fixed: (2026-12-08) `pa-suites-verify.mjs` resizes with `setSize` (`setDeviceMetricsOverride`, `deviceScaleFactor: 0`, which keeps the window's own scale), and its check 6i asserts `devicePixelRatio` equals `--scale`. `model3d-verify.mjs` still calls `setViewportSize`.

## Nothing placed inside a scrolling list may be what its auto-scroll scrolls into
- Happened: (2026-12-06) holding a timeline row over the last row near the bottom edge: the drop hint, drawn inside the list, made it 22 px taller; the drag's auto-scroll scrolled into that space, the row left the pointer, the hint went away, the list snapped back. The drop target flipped between "refused" and none every few frames, so a drop there had a random result (an intermittent e2e timeout).
- Do: bound auto-scroll by the rows' own extent, not the container's scroll size, and re-compute the drop target only when the list really scrolled (`Timeline.tsx` row-drag `scroll`).
- Tell: a drag check that fails now and then, only at the list's edge, with the highlight alternating while the pointer is still. Guard: `app/test/mograph-row-drag-scroll.test.ts`.

## A step the agent must take before a tool is a gate in that tool, not a sentence
- Happened: (2026-12-06) SKILL.md and references/storyboard.md both told the Mograph agent to read `motion:motion-graphics` and `motion:motion-design` before proposing a storyboard. In the live Metro run it read two Mograph references and proposed without either motion skill; the offline stand-ins never showed it because they follow the script, not the instruction.
- Do: when skipping a step costs quality the user is paying for, make the tool refuse until the step is done (nothing saved, the refusal says what to do). Work out "done" from what the project already saves (the transcript's tool cards span requests and restarts), make every stand-in model take the step, and keep one check that the refusal fires first.
- Tell: a live run whose tool list lacks a read the instructions require. Guard: `boardSkillsGate` in `app/src/shared/mograph/storyboard.ts`; group 22 in `app/scripts/mograph-verify.mjs`; the judge's `read-motion-skill`.

## Same page state, different pixels: Chromium's partial raster
- Happened: (2026-12-06) the Metro live check's 9.25 s still differed when exported again after a later frame (52 pixels, each exactly 1 level, in straight rows and columns inside the scaled paper image). The stage's DOM, gsap and particle state were identical; Chromium redraws only the changed part of a tile over earlier pixels, and that partial redraw is 1 level off along its edges over a scaled image. A spec reload that visits t=0 and comes back in one task was enough to trigger it. The same cause was behind the "2D exported twice" puzzle of 2026-12-04.
- Do: keep `disable-partial-raster` (`RECORDER_SWITCHES` in `app/src/main/mograph/stage-window.ts`, appended app-wide in `index.ts`). To tell app state from browser drawing, dump the stage's DOM and library state at capture and compare them, not only the pixels; never read a canvas back with `getImageData` in such a probe (it moves the canvas off the GPU and changes how it draws).
- Tell: differences of exactly 1 level forming lines along element box edges, with identical page state. Guard: `app/test/mograph-recorder-raster.test.ts`; `app/scripts/mograph-verify-libs.mjs` A9 "over a still picture".

## A tool handed to a second agent brings what its first agent gave it
- Happened: (2026-12-06, found while planning Blender for the Mograph Assistant) MCP tools save returned pictures under the `workspaceRoot` core passes to `run`. Chat always has one; the Mograph agent has none, so core would pass `""` and the pictures would land in `cascade-images/` under whatever folder the app process started in. The same move would also have let core's on-demand matcher read the project state Mograph appends to each message, which names assets (`blender.png` would switch Blender on).
- Do: before giving an existing tool set to another agent, read each tool's `run(args, workspaceRoot)` and the core paths around it (approval, lazy activation, image handling) for everything they take from the host. Give the new host each one on purpose (here a per-project `work/` folder, and `withoutAppContext` for matching), and test with the real tool source (a stdio stand-in server), not a hand-made AgentTool.
- Tell: a relative path in a tool's output that names no folder the agent knows, or a feature that switches on by itself after an asset is renamed. Guard: `app/test/mograph-mcp.test.ts`.

## A mutation check of a write guard writes where the guard would have stopped it
- Happened: (2026-12-06) to prove the 3D tab's path guard was tested, it was removed and the suite run; the stand-in MCP server, started from `app/`, then wrote the test's files into `app/` and `../escape.glb` into the repository root. They were found by `git status` and deleted (stand-in bytes only).
- Do: give a stand-in that writes files a scratch working folder of its own (`STANDIN_CWD` in `app/test/fixtures/forma-standin.mjs`), so a broken guard writes into temp; run `git status` after any mutation run of code that writes files.
- Tell: untracked files named like test fixtures (`crate.glb`, `escape.glb`) after a test run. Guard: `app/test/model3d.test.ts` (servers start in `<temp>/server-cwd/inner`).

## A skill's frontmatter lists are comma-separated
- Happened: (2026-12-06) `triggers:` in `app/skills/3d/forma.md` was written with semicolons; the loader read one long trigger. The skill test caught it.
- Do: `triggers: a, b, c` (see `app/src/main/skills.ts` header); test a new skill's parsed `triggers` array, not the raw text.
- Tell: a skill whose `triggers` array has one element with `;` in it. Guard: `app/test/model3d-skill.test.ts`.

## Resetting state that live closures hold: reset the objects, not the registry
- Happened: (2026-12-06) the 3D tab's `forgetScenes()` cleared its `Map` of per-server scripts, but the live agent's tools had each captured their script object when they were built; after an MCP reload they kept recording into the old, unreset scripts. The new session test caught it.
- Do: when tools or callbacks capture a stateful object, reset that object in place (`script.forget()` for each), or rebuild everything that holds it in the same step. Test the reset through the live agent (a request, the reset, another request), not on the registry alone.
- Tell: state that "comes back" after a reset, only while an agent built before the reset is still in use. Guard: `app/test/model3d.test.ts` ("the script outlives New chat ...; a restart of the servers starts it again", and the send-handler test).

## Code with backslash escapes goes through Write/Edit, not a script's string literal
- Happened: (2026-12-06) a Python heredoc that inserted TypeScript with `\n` and `\r?\n` wrote real line breaks into `script.ts`; typecheck caught it ("Unterminated string literal"). The same pattern had worked minutes earlier, so the cause was the quoting path, not the code. Again the same day with `node -e '...'` from Git Bash: Windows argument parsing turned `\\r\\n` inside the script into a real carriage return and line break in a test file (vitest then found "no tests").
- Do: insert code that contains `\n`, `\d` or a regex through the Write or Edit tool, or put the script in a file written with Write and run that; never inline it in `node -e` or a heredoc. After any scripted edit, run typecheck (or `node --check`) and grep the escapes before going on.
- Tell: a TS error about an unterminated string or template right after a scripted edit. Guard: typecheck in the gate.
- Again: (2026-12-08) a Python heredoc turned `\\n` into real line breaks in a test string, a verify script's expected brief and a Mograph assert; and a scripted multi-file `str.replace` stopped on its first miss (the file's line endings differed). Both were redone with the Edit tool. The rule holds for every scripted edit, not only for escapes: the Edit tool, one exact replacement at a time.
- Again: (2026-12-15, Magic Sequence Prompt) twice in one task: a history-tile title and, later, a source-text test (`/\r\n/g`, `"\n  });\n"`, a `\}`/`\s` regex) came out with real line breaks; Python had also printed `SyntaxWarning: invalid escape sequence '\}'`, and vitest reported "Transform failed". The pull was CRLF files: a Python script handles their line endings, but the Edit tool matches CRLF files too (it was used for the fix). Tell: any `SyntaxWarning: invalid escape sequence` from a heredoc script means the file it wrote is damaged; stop and redo that block with Edit.

## A request that waits before its agent runs must re-check what changed meanwhile
- Happened: (2026-12-06) the 3D tab's send now waits for its own servers to start. A restart during that wait reset the agent with `stale` (the session was busy), so the request then ran on the old agent, whose tools pointed at the closed process; and Stop during the wait found no agent to stop. Both were caught by tests written for the restart rules.
- Do: when an `await` is added before the point where a request builds or uses its agent, re-check after it everything that can change meanwhile (stale agent, Stop, the tool set) and act on it there; claim `busy` before the await.
- Tell: a request after a settings or server change that fails with a closed-connection error, or one that Stop cannot end. Guard: `app/test/model3d.test.ts` ("through the tab: a restart of its servers ...", "Stop while the tab's servers are still starting ...").

## A new case in a lookup must reach every reader of the same address
- Happened: (2026-12-06, reported by Chuck) the `cascade-media` protocol learnt the hosts `mograph-<id>` and `model3d`, so the Mograph Assets tab and the 3D gallery showed their pictures; the shared right-click menu still looked every host up as a production. "Open file folder" did nothing and "Edit externally" said "Production not found." on both tabs; no check of those tabs ever right-clicked a picture.
- Do: when an address scheme gains a case, grep every place that parses that address (here `resolveProductionFile` callers) and route them through one lookup with the server (`appMediaFolder` in `app/src/main/index.ts`). A new surface that shows app media gets one right-click check per tile type.
- Tell: an error that names another feature's object ("Production not found.") on a surface that has none, or a menu item that silently does nothing. Guard: `app/test/media-menu.test.ts` ("the media menu finds every file the media protocol serves"); built app: `app/scripts/assets-menu-verify.mjs`.

## Playwright over CDP owns the downloads; an open inspector keeps Electron alive
- Happened: (2026-12-06) the first right-click check saw every "Save ... as" complete with all bytes received yet leave a 0-byte file: Playwright, attached with `connectOverCDP`, had set the browser's download behaviour and moved the file to its own folder. A bare probe without Playwright saved the file, which proved the app right. The same run reported "the app did not exit when its window was closed" because the main-process inspector socket was still open.
- Do: in a harness that checks downloads, send `Browser.setDownloadBehavior { behavior: "default" }` on a browser CDP session first; close any `--inspect` socket before closing the window. On Windows a finished download lands a moment after `done` fires: wait for the file, not the event.
- Tell: a download with received == total bytes and an empty or missing file; an app that exits only after the harness disconnects.

## "Is the job dead?" is the vendor's answer, never a match on our own error text
- Happened: (2026-12-06) both CLI transports dropped a pending receipt when an error matched `/failed|cancel/`, and their own process errors read "higgsfield generate wait failed: ..." / "openart creation wait failed: ...". A network blip during the wait threw away the receipt of a paid job that was still rendering; the recheck handlers did the same on any error.
- Do: decide "nothing left to reclaim" only from the vendor's own status (FAILED/CANCELLED), and carry that as a type (`GenerationFailedError`), not as text. Every other error keeps the receipt and still surfaces. Callers test `instanceof`, never the message.
- Tell: a "Fetch" that is gone after a flaky-network failure; a dropped receipt whose job later shows as finished in the vendor's history. Guard: `app/test/higgsfield-cli.test.ts` and `openart-cli.test.ts` ("keeps the receipt unless the vendor says the job failed"), `recheck-refresh-guards.test.ts`.

## A job's in-memory copy wins the save on failure: tag the in-memory receipt too
- Happened: (2026-12-06) the receipt sink wrote a receipt tagged with the node that asked to disk, but the runner's save on failure (`applyJobShotChanges`) copies the fields the job changed in memory over the disk copy, and the provider's in-memory receipt had no tag. A timed-out edit, upscale or camera-grid image came back as a plain image-gen frame.
- Do: when a job writes something to disk mid-run AND the runner saves its in-memory copy on failure, make both copies the same (`generateTagged` / `generateTaggedVideo` in `app/src/main/pipeline.ts`). Test through the runner's save, not the sink alone.
- Tell: a result fetched later lands on the wrong node, or a field the sink wrote is gone after a failed job. Guard: `app/test/pending-job-target.test.ts`.

## A shared slot is taken when the new thing exists, not before the attempt
- Happened: (2026-12-06, found by the independent review) every provider cleared the shot's one pending-receipt slot at the start of a job, before submitting. A job that failed before it submitted (an expired draft, no credits, a failed upload) wiped another node's live receipt, and the runner's save copied that deletion to disk. My draft-finalize change copied the same pattern into a path that had never touched the slot.
- Do: replace a value in a shared slot at the moment the replacement exists (here the submit hook), and clear it only when this job finished or it is this job's own. When copying a pattern from a sibling path, ask what it does on the failure that comes before the interesting part.
- Tell: a Fetch or other saved state that vanishes after an unrelated action failed early. Guard: the "fails before it submits leaves ... as it was" tests in `app/test/higgsfield-cli.test.ts`, `openart-cli.test.ts`, `openart.test.ts`.

## Source guards read the file as git checks it out: normalize line endings
- Happened: (2026-12-06) new guards in `app/test/pending-job-target.test.ts` matched `index.ts` across lines with `\n`. They passed on the LF working copy they were written against; after a `git checkout master` and back, core.autocrlf rewrote the file with CRLF and two guards failed. A fresh Windows clone would have failed the same way.
- Do: a test that reads source text normalizes it first (`.replace(/\r\n/g, "\n")`, see `mainSource()` there). Run the suite once more after any branch switch before committing.
- Tell: a source-guard test that fails right after a checkout with no code change, on a multi-line pattern. Guard: `mainSource()` in `app/test/pending-job-target.test.ts`.

## A view kept in place across a re-render: one commit, no leftovers, no re-measuring
- Happened: (2026-12-06, the Mograph timeline's wheel zoom around the playhead) three ways the playhead could move that the first tests missed. Two found by review: a pending anchor was cleared only by a layout effect, so notches that cancelled out before React drew (state set back to the same value, no commit) left it behind for a much later zoom; and the playhead was placed in a passive effect while the scroll was set in a layout effect, so a frame could show new lanes with the old playhead (a wheel update is not Sync in React 18). One found in the built app: each notch measured the anchor again from a scroll position the browser had rounded to whole pixels, so it crept (1 px after two notches).
- Do: put everything that must look consistent in the same commit (layout effects for all of it); give pending state a way out on every path, including the state update that changes nothing; keep the place a gesture started from while nothing else has moved, instead of reading it back each step. Test with a fake browser that rounds scroll positions, with two events inside one `act()`, and with a probe whose layout effect runs after the component's (what the next paint shows).
- Tell: a view that is right after one step and a pixel or two off after many; a jump that happens only with a trackpad or fast wheel. Guard: `app/test/mograph-timeline-zoom.test.ts`; built app: `app/scripts/mograph-verify-zoom.mjs`.

## Keys sent over DevTools do not reach the main process's shortcuts
- Happened: (2026-12-06) a check that Ctrl+numpad minus still zooms the page failed in the built-app harness; Ctrl+minus (the plain shortcut) did not zoom either. Keys from `Input.dispatchKeyEvent` reach the page but not `before-input-event` in main, where the zoom keys live.
- Do: in a harness, prove only what the page does with such a key (record it in the capture phase, after the app's own listener, and assert it was not claimed); check main-process shortcuts by hand or through main.
- Tell: a key-driven main-process behaviour that never happens in the harness while the page sees the key unclaimed.

## A side worktree with node_modules junctions: unlink them first, and stop if that fails
- Happened: (2026-12-06) removing a scratch worktree whose `app/node_modules` and `core/node_modules` were junctions to the real ones: `cmd //c "rmdir ..."` from Git Bash failed on its quoting, and `git worktree remove --force` ran anyway (chained with `;`). It left the junctions alone and the real folders were intact, but a recursive delete through a junction empties the real folder.
- Do: unlink from PowerShell, checking each is a junction first (`(Get-Item -Force p).LinkType -eq 'Junction'`, then `[System.IO.Directory]::Delete(p, $false)`, which removes the link only); chain the worktree removal with `&&` after that, never `;`; count the real folder's entries before and after.
- Tell: "The filename, directory name, or volume label syntax is incorrect" from a `cmd //c` call in Git Bash.

## An idempotency key hands back its first job forever, dead or alive
- Happened: (2026-12-06, found by review) the Tripo tools derived one stable key per intent, as Tripo's server asks. Tripo returns the first task of a key it has seen, so after a Stop (cancelled) or a failed job every later try of the same intent got the dead task back: that model could never be textured again. The stand-in did exactly this, but no test retried after a failure.
- Do: with server-side idempotency, keep the key stable while the job can still give a result (running, succeeded), and move to a derived key (`<key>-2`...) when the job handed back ended without one. Any key derived from content alone (the import's, from the file's bytes) needs a way out too. Test the retry after Stop, after a failure, and after the result was deleted on the server.
- Tell: a retry that fails instantly with the same words as the first failure. Guard: the retry tests in `app/test/model3d-tripo.test.ts`.

## An SDK request given a long-lived AbortSignal: give each request its own
- Happened: (2026-12-06) the live Tripo run logged "MaxListenersExceededWarning: 11 abort listeners added to [AbortSignal]" half a minute into a job. The MCP SDK's `Protocol.request` adds an abort listener to the signal it is given and never removes it; every 4 s poll shared the request's one Stop signal, so a 30-minute job would hold hundreds, and a Stop would send a cancellation for every finished poll. No stand-in test showed it; only the real run's main log did.
- Do: pass a library a per-call `AbortController` linked to the outer signal, and unlink in `finally` (`call()` in `app/src/main/model3d/tripo-connection.ts`). Read the main log of every live run for warnings, not only the checks' PASS lines.
- Tell: `MaxListenersExceededWarning` in main.log. Guard: `getEventListeners(signal, "abort")` stays 0 in `app/test/tripo-connection.test.ts`.

## State told before it is set: emit after the assignment, and test the first event
- Happened: (2026-12-06, found by review) `signIn()` called `changed()` inside its async body, which runs synchronously up to the first `await`, before `signingIn` was assigned: the page heard "signed-out" and never showed "Waiting for the browser... Cancel". Fixing it exposed a second bug: a Cancel before the callback server listened closed it before `listening` fired, and the sign-in waited forever. The tests read the state later, or sent the page the event by hand.
- Do: emit change events after the state they describe exists; assert the first event a listener receives, and cancel at the earliest moment as well as the usual one.
- Tell: a status that skips its in-between state; a spinner the user cannot cancel. Guard: the "while the browser is out" test in `app/test/tripo-connection.test.ts`.

## A folder another surface scans whole is not a shared drawer
- Happened: (2026-12-06) the 3D tab's Tripo instructions went into `app/surface-skills/model3d/`; the Mograph Assistant lists and reads every skill in `surface-skills/`, so its system prompt offered a Tripo skill it has no tools for. The full app suite caught it (`mograph-motion-skills.test.ts`), not the 3D tests.
- Do: before adding a file to a shared folder, grep for who reads that folder and how (`loadSkills(dir)` reads it whole). Run the full suite, not only the feature's tests, before calling a batch done.
- Tell: another surface's skill list grows by one. Guard: `app/test/mograph-motion-skills.test.ts`.

## Reproduce a bug by changing the one line, never by stashing the file
- Happened: (2026-12-06) to show a test failing without a fix, `git stash push <file>` reverted the whole file to HEAD (all of the batch's work in it), so the "red" run tested different code. Separately, `sed` was used twice on a test file, against the rule that file text changes go through the edit tool.
- Do: reintroduce the bug with a one-line edit (and edit it back), so the only difference is the fix; change file text with the edit tool only.
- Tell: a red run whose failures are not the ones the test was written for.
- Again: (2026-12-06, Tripo for Mograph) a test block was appended to `model3d-tripo.test.ts` with `cat >> <<EOF`. A heredoc append is a shell edit too: add the block with the edit tool, after the file's last `});`.
- Again: (2026-12-08, refinement loops) `sed -i` added `await` in front of `approvePass` calls in `refine-blender.test.ts`. The result was right (LF kept), but it was still a shell edit. A small edit repeated in several places is also an edit-tool job (`replace_all`).

## An agent believes its tool list: a wrapped service is only what the wrapper offers
- Happened: (2026-12-06) the 3D Assistant told the user "Tripo can't create a model from a text description here; its tool only paints textures". The app had offered 1 of Tripo's 39 tools in Forma mode (2 in Tripo mode), and its instructions said "Tripo Studio paints textures". The agent reported its own world truthfully; the user read it as a fact about Tripo.
- Do: when the app wraps an outside service for an agent, decide per tool (offer, pass through read-only, or keep as app plumbing) from the service's whole tool list, and keep that table in a test against a fixture of the live list. Describe the service in the instructions by everything it offers here; when something is deliberately left out, the instructions say so and say where the user can get it.
- Tell: an agent saying a service "can't" do what the service's own site advertises. Guard: the "every one of Tripo's 39 tools is a job, a read or the app's plumbing" test in `app/test/model3d-tripo.test.ts`, and the skill test that every offered tool is named in `tripo.md`.

## A second caller of a one-owner subsystem: list the state it shares, and decide each piece
- Happened: (2026-12-06, review of Tripo for Mograph) the Mograph Assistant began running the 3D Assistant, which until then had one caller, the 3D tab. The busy lock, the Stop and the context were thought through. Two pieces of shared state were not:
  - The Forma scene and its script: the run built on the tab's bench, and the run's `crate.forma` would have held the bench's evals.
  - The approvals: Mograph's Stop called the app-wide "deny every pending approval", which also turned down Chat's and the other projects'.
- Do: when a subsystem gets a second caller, write down everything it holds between calls (the scene, the script, the locks, the abort controller, the approval queue, the cost counters). For each one, decide: shared, the caller's own, or reset around the call. A Stop scopes to its own request: pass its signal down rather than call a global release.
- Tell: a fix that calls a global "release all" or "reset all" from a new place.

## Prove a UI claim in the built app before reporting it to the user
- Happened: (2026-12-06) I told Chuck "after any Stop, the approval card stays on screen until clicked", from reading the code. The built app showed that a card's backdrop covers the window, so no Stop button can be pressed while one is up. The stale card came from Stops that need no click (a settings change, the window closing). The real everyday harm was something else: a second card replaced the first.
- Do: before telling the user how the UI behaves, reproduce it in the built app (Playwright over CDP, as the verify scripts do). Report what was seen, and say when a claim comes only from reading the code.
- Tell: a sentence about what the user will see, written without a screenshot or a check behind it.

## The Production Assistant's steps are places, not a sequence
- Happened: (2026-12-07, corrected by the user) the suites plan proposed numbering the nav ("1 Script ... 5 Assembly") to match the page headings. The user: "we don't show numbers anymore because users will go back and forth during a normal production." The headings ("1 · Script ingestion", "3 · Storyboard") and help texts ("from Step 2") were leftovers, not the current design.
- Do: name the PA's pages by what they are (Script, Design, Storyboard, Animatic, Assembly); never add or copy a step number or "Step N" into UI text, tooltips or agent-facing prompts. When older text disagrees with how the user describes the product, the user's description wins; flag the leftovers instead of matching them.
- Tell: a digit or "Step" in front of a PA page name in new UI text.

## Probe the vendor's real states before trusting a stand-in's two
- Happened: (2026-12-08, found by the user) the Accounts check passed 8/8, and the Higgsfield CLI sign-in still failed live: the browser signed in, but Cascade showed signed out. The account belonged to a workspace with none chosen. Higgsfield answered `account status` with exit 3 and `workspace_membership_required`, and the status reader took any failure as "not signed in". My fake CLI knew only "signed in" and "signed out", so no check could see it. The help text already said "signed in with a workspace" and the generation hint mentioned `workspace set`, both unheeded.
- Do: before building a stand-in, run the live CLI's read-only commands (`--help` of every subcommand involved, the status and list commands) and list every state they can report. Classify a vendor's failure by its words: only a known auth error means signed out; anything else gets its own state or note.
- Tell: a status function with `if (code === 0) … else signed out`, or a stand-in written from the vendor's README alone.

## Add to an OAuth parameter the SDK already set; never overwrite it
- Happened: (2026-12-08) "Switch account" set `prompt=login` on the authorization URL. The built-app check showed Tripo's first sign-in already carried `prompt=consent`: the MCP SDK adds it with `offline_access`, and OpenID Connect requires it for a refresh token. Overwriting it would have left a switched account with no refresh token, signed out again within the hour. The unit tests missed it: their stand-in asked for no `offline_access`, so nothing was there to overwrite.
- Do: before setting a query parameter on a URL a library built, read what it already holds. `prompt` and `scope` are space-separated lists: add the value (`prompt=login consent`). Test with the scopes the real vendor gets.
- Tell: `searchParams.set(...)` on a URL that came from someone else's code.

## Steps the user follows in another program are proven by running them
- Happened: (2026-12-08) 3D Suite's Blender hint, written from memory, said "UV › Smart UV Project and UV › Pack Islands". Running the steps in Blender 5.2 headless (import the .glb, every part in Edit Mode, Smart UV Project, export over it) showed that Smart UV Project already packs the islands of every selected part, and that Pack Islands is in the UV Editor's menu, not the 3D Viewport's. The hint also skipped Edit Mode, without which there is no UV menu at all. The same words were copied into four places (the panel, two agent refusals, a thrown error).
- Do: before UI text or an agent message tells the user how to do something in another program, run those steps in that program (headless, scripted) and write only what was run, in that version's menu names. Keep the steps in one shared string (`blenderUvSteps` in `shared/model3d.ts`) and check that the file they produce passes Cascade's own check. Guard: `scripts/model3d-tripo-verify.mjs` check 4d.
- Tell: a menu path for another program with no run behind it, or the same instructions written out in more than one place.

## A pointer check on something that resizes aims at the edge that stays put
- Happened: (2026-12-08) the built-app check of the @ menu's wheel zoom put the pointer 40 px below the menu's top. The menu opens above the caret with its bottom edge fixed, so each size step moved the top. After two notches the pointer was outside the menu, the third notch scrolled the chat behind it, and three notches gave 80 px instead of 128 px. Unit tests could not see this, since they fire wheel events at the element.
- Do: in a pointer check on something that grows or shrinks, aim at the edge anchored to what it is placed by (here the caret: the bottom edge when above the box, the top when below), and read the result after every step.
- Tell: a zoom or resize check that loses some steps and not others.

## A vendor behaviour measured in one setup is not proof for another
- Happened: (2026-12-08) the UV gate let a Forma model's parts share one 0-1 square because "Tripo paints one texture per part". That was measured only on models Tripo had unwrapped itself, never on a multi-part model carrying our own UVs, and the paid run that would have shown it never ran. The user found every part's UVs filling the same square: if Tripo bakes one texture, each part paints over the others.
- Do: when a design depends on how a vendor treats our input, either test that exact input or pick the option that works whichever way the vendor behaves (here, pack all parts into one square). Write down which of the two you did.
- Tell: a rule whose reason starts with "the vendor does X", where X was seen in a different setup from the one the rule allows.

## Don't show a structure the data doesn't have
- Happened: (2026-12-08) Image Suite filed every new image under whichever image was selected, so a fresh Generate showed up as a "variation" in a tree, with a "Starting from / Start fresh" banner to explain the filing.
- Do: put an item under a parent only when it was made from that parent (an Edit's or Upscale's source). Work the parent out from the item's own fields, not from the UI state at submit time.
- Tell: a banner or button that exists only to explain or undo where something was filed.

## A panel you can open from anywhere loads its own data
- Happened: (2026-12-08) Image Suite opens from any step, but its model list was loaded only on steps 2 and 3. Opened from elsewhere, it showed no models until a provider switch fired the reload.
- Do: a tool panel fetches what it needs when it opens, and shows loading and empty states with a Refresh. It must not depend on a parent's fetch being gated by step or page.
- Tell: "switch away and back and it works".

## Playwright's fill() is not typing, in a rich prompt box
- Happened: (2026-12-08) the refine setup's brief became a rich prompt box (contenteditable with tag chips). The built-app check filled it with `fill()`, which goes through `insertText` and drops line breaks, so the brief arrived as one line, the judge's defect cited R2, which no longer existed, and the loop stopped after pass 0 with "Nothing concrete is left to correct". A person typing (Enter) or pasting keeps the lines: the box inserts the breaks itself.
- Do: in a built-app check, write into a contenteditable prompt box as a person does (`fill("")`, then `pressSequentially`, or a paste event), and read the box's text back before going on (`writeBrief` in `scripts/refine-verify.mjs`).
- Tell: a multi-line value that arrives as one line only in the built-app run.

## Every path that sends a picture to a model gets the same size cap
- Happened: (2026-12-08, found by review) goal pictures were capped at 3.5 MB on the way to the reviser, but the judge read each file whole. A 6 MB reference would have made every judge call fail and the loop stop, with no warning in the setup.
- Do: put the limit where the picture enters (Start shrinks a large one to a JPEG as it copies it), and guard each sender as well (`goalForJudge`, `goalForReviser`), so a picture that cannot be shrunk is named, not sent.
- Tell: a size check on one call site of a picture that two calls send.

## A copied file keeps its old time on Windows
- Happened: (2026-12-08) the stale-picture check meant to "export" a new .glb over a model by copying another .glb over it. `fs.copyFileSync` (CopyFileW) keeps the source's modification time, so the "new" .glb would have looked older than its picture.
- Do: when a test or check needs a file written now, write its bytes (`writeFileSync(dst, readFileSync(src))`), or set the time with `utimesSync`.
- Tell: a time-based check that passes or fails depending on how old the source file was.

## "Works either way" must count the cost in each case
- Happened: (2026-12-08) the plan said packing every part's UVs into one square "is right in both cases" (one texture for the model, or one per part). It was correct in both cases, but in the second it cost the small parts nearly all of their texture: Tripo bakes one texture per part and material, and the dummy's targets kept under 1% of theirs. The paid run found it, after the change was built.
- Do: when a design is said to be safe under every possible behaviour of a tool you can't see, write down what it costs under each one (resolution, time, money), not only whether it is correct. If one case costs a lot, measure which case it is first, or design for the cheap path of each (here: pack by material).
- Tell: "it works either way" with no number next to "either".

## A rule on "the model" has to be kept where every model is chosen
- Happened: (2026-12-08) the team's list of allowed chat models was kept in `settings.getModel()`, "which every call asks". A fresh-eyes read found the ones that do not ask it: the background model (`getHelperModel`, recorded as the cheapest of the provider's whole list, so every chat title and compaction ran on a model outside the list), a refinement judge named by the request, and an agent's own model. The same read found a malformed entry of the list being dropped, which made the provider unrestricted.
- Do: for a rule that limits a choice, list every place the thing is chosen (grep the type the call takes, here every `model:` handed to `new Agent`, `ChatClient`, `completeOnce`), and prove it end to end against a stand-in that records what was asked for (`scripts/team-verify.mjs` checks the models the stand-in API saw). When a rule's own data cannot be read, refuse it and keep the last good one: never read "unreadable" as "no rule".
- Tell: a comment that says "every caller goes through here", with no test that names the callers; a parser that drops a bad entry of an allow-list.

## A seek asked for on every frame never lands
- Happened: (2026-12-08) a reversed clip froze while playing in the Animatic monitor and was right when scrubbed. Browsers cannot play backwards, so reverse is drawn by seeking a paused `<video>`; an effect set `currentTime` on every animation frame, Chromium started the decode again for each, and no seek ever finished (`readyState` stayed at 1). Paused, the seeks stop coming, so the last one lands: that is why scrubbing looked fine.
- Do: one seek in flight per `<video>`; remember the newest time wanted and go to it on `seeked` (`createFramePinner` in `timeline-preview.ts`). Ask for a frame once per timeline frame, not once per screen refresh. Where full rate matters, step through a short-GOP copy (a step back cost 146 ms on a 1080p long-GOP original, 16 ms on the 720p proxy).
- Tell: "right when paused, frozen when playing"; a `<video>` whose `readyState` sits at 1 while its `currentTime` keeps changing.

## A check that measures has to be measured too
- Happened: (2026-12-08) `scripts/animatic-verify.mjs` reads which frame the monitor shows. Three of its own readings were wrong before the app was: `requestVideoFrameCallback` does not fire for a `<video>` that is `visibility: hidden` (so a clip parked out of sight looked like it showed nothing at the cut); a style read back from the DOM comes to six digits (a playhead parked on a frame boundary read as the frame next door; the value React was given, `__reactProps$…`, is exact); and the time after Pause was counted as the picture standing still.
- Do: when a check fails by one frame or by a round number of milliseconds, find out which side is wrong before changing the app: print the worst samples with the raw readings. Record the state of every element involved, not only the one on show; count time only while the thing measured is running.
- Tell: failures that sit exactly on a boundary (a frame edge, a cut), or a "hold" as long as the script's own sleep.

## A bundled skill's text is also on every installed computer
- Happened: (2026-12-09) one sentence added to `skills/production/film/SKILL.md` (Chat's own picture tool is not for the film). The full suite failed in `skill-routing.test.ts`: an installed copy is brought up to date only when its text is a known earlier version (`PREVIOUS_BUNDLED_SKILLS` in `main/skills.ts`, SHA-256 of the LF text). Without the digest of the version being replaced, nobody who already has the skill would ever get the new sentence, and the agent would be told two different things on two computers.
- Do: when a bundled skill file changes, add the digest of the version it replaces (`git show HEAD:<file>`, LF line endings, SHA-256) to `PREVIOUS_BUNDLED_SKILLS`, and name the change in the test (`skill-routing.test.ts` rebuilds each earlier version from today's text). Run the full suite before the built-app check, not after: a targeted run of the files touched did not include this test.
- Tell: an edit to a file under `app/skills/` or `app/surface-skills/` with no change in `main/skills.ts`.

## A receipt for paid work: a failed read is not "none", and what it is for may be away
- Happened: (2026-12-09) Chat's pictures keep their receipts in one file in app data (`main/chat-images.ts`). An independent read found three ways to lose or double-count a paid picture, all in the first version: any read error was taken for "no receipts yet" (the next write would have replaced every folder's receipts with one folder's); the receipts could not be changed while the chat's folder was away, so a picture finished meanwhile was reported as "nothing was made" and recorded in Expenses a second time when it was saved later; and "already recorded" was only written down on one of three paths (that one was in Mograph's maker before the move).
- Do: only "no such file" means empty; any other read error refuses the order before anything is paid. Keep the list in memory after the first read and write it on every change (a write that fails keeps the order going and is retried with the next change). Keep the receipts apart from the place the result is saved, and test with that place gone in the middle of an order. Write a fact about money ("its provider has recorded it") on the receipt the moment it is known, before any step that can fail.
- Tell: `catch { return {} }` around the read of a file that is then written back whole; a store method that checks the destination exists before it reads its own records.

## A vendor's CLI may read a value as something other than text
- Happened: (2026-12-09) the Higgsfield CLI takes any argument that starts with `@` as a JSON file to load the value from. Video nodes had put the pinned `@[source]` tag first in the prompt since 2026-10-30, and only the edit path turned it into words, so every generation with a source wired in failed with "Failed to read [source] ..." (the rest of the user's prompt, quoted as a file name). A prompt that opened with a real path would have sent that file to the vendor.
- Do: guard at the one place the binary is run, not at each caller (`literalCliArgs` in `cli` and `tryRun`), and test that no argument leaves in that shape. When a CLI is new or updated, try its value syntax with a free command (`@file`, `-` for stdin, `file://`) before trusting that what a person typed is taken as text. A conversion that belongs to a tag goes in the helper every provider calls (`citeSourceTag` in `providers/refs.ts`), so a new place the tag can be typed does not need a new place to convert it.
- Tell: an error from the vendor that quotes the middle of the user's own prompt as a file or a flag; a `replace…Tag` called from one submit path of several.

## "Send it when the model lists its values" drops the models that list none
- Happened: (2026-12-09) edit-video sent `--duration` only when the model published a list of lengths (`durParam.values.length && ...`). Magi 2 and Seedance publish an open whole number, so a picked length never left Cascade and a 15 s source came back as the vendor's 5 s default. Nothing failed and nothing was logged. The generate path already had it right.
- Do: decide whether to send on "the model declares the parameter"; use the list only to check the value when there is one. Give the tests one model of each shape (a list, an open number, none). When a pick is not sent, say so in the activity line.
- Tell: `.values.length` in the condition that decides whether a flag is sent; a result at a round default (5 s, 1024 px) that the user did not pick.

## A control that shows a stand-in must read everything for the stand-in
- Happened: (2026-12-09) a video node saved with OpenArt's 480p-only draft model was opened under the Higgsfield CLI. The model dropdown showed the first listed model (MAGI-2) and the submit sent it, but the resolution list, the lengths, the Advanced options and the draft check were still read for the saved id: "MAGI-2" over a locked "480p". The line `effModel = listed ? model : first` was there, 50 lines below the effect that fetched for `model`. Five other nodes in the same file fetched for `effModel`.
- Do: when a select falls back to another value than the one in state, name that value once, above everything that uses it, and read every dependent thing for it (fetches, checks on the id, defaults, the quote, the submit). Then grep the file for the raw state name: each use left is either the setter, the saved value, or a bug. Test with a saved value that is not in the list.
- Tell: `value={list.some(x => x.id === v) ? v : list[0]?.id}` on a select whose neighbours use `v`; a locked or greyed control the shown model would not lock.

## "No answer" kept as long as an answer
- Happened: (2026-12-09, found while reading for the entry above, not seen to happen) `modelDetail` kept a failed `model get` for the same ten minutes as a good one, and the node graph kept "no options" for as long as the window was open. One timeout would have left a model on the generic 480p/720p/1080p list until restart. OpenArt's provider already kept its "none" for two minutes only.
- Do: a cache that stores "nothing" gives it its own, short life (`DETAIL_RETRY_MS`, `NO_OPTIONS_TTL_MS`), and the test moves the clock past it. Where a failure and "there is none" look the same to the caller, treat both as the short one.
- Tell: `cache.set(key, valueOrNull)` with one TTL; `if (cached !== undefined) return cached` on a map that holds nulls.

## A before-and-after check: "could not be tried" after is a failure, and a new test is run once with its protection out
- Happened: (2026-12-09) `scripts/check-tools.ts` holds a newer program against how the one before answered. Its first version said "skipped" whenever the newer one could not be tried, also when the one before could: a newer Higgsfield CLI that no longer found the sign-in would have been kept. It also held voice input against what the older version wrote down, so one word heard differently would have failed a version that works. An independent read found both. Two of the tests written for the fixes then passed with the fix taken out: the test of `swapped` (a folder set aside with a running program in it is not stripped) passed because the removal happened to fail on the first file by name and left the rest, and the test of "3D Suite's Forma starts after the fetch" only looked at a value that is empty while starting anyway.
- Do: in a comparison, list what each side can be (worked, could not be tried, broken) and decide every pair; "worked before, cannot be tried now" fails. Hold a thing against what is right (the sentence that was spoken) where that is known, and against the version before only for what has no right answer (which models there are). For each new test of a protection, take the protection out once and see the test fail; if it passes, give it something the unprotected code really breaks (a file that sorts before the locked one; a server whose file is not there until the fetch is done).
- Tell: a `skipped` branch that does not look at the other side; a test whose assertion would hold for the old code; an expectation that depends on the order a folder is read in.

## jsdom does not move focus: a prompt box that keeps a draft while focused needs the built app to prove a switch
- Happened: (2026-12-15, found by the built-app check, not by a user) the sequence prompt node's Magic / Scene toggle passed 14 jsdom tests and still showed the old text after a Magic prompt was written, and a later blur would have written that old text over it. Two causes no jsdom test could see: the content box's rebuild put the caret back with `selection.addRange` even when the box did not hold focus, and Chromium focuses an editable box when the selection is put in it (jsdom does not); a focused box then holds back every outside change. And a click on a button inside the node is no blur, so typed text that waits for a blur would have crossed into the other mode. Programmatic `el.click()` in a test moves no focus either.
- Do: where content can be swapped under a box that keeps its own draft, give the box a key for whose text it holds (`contentKey`) and take the new text whole when it changes; commit the draft before the swap (`flushVideoDraft`). Restore a caret only into a box that holds focus. In jsdom tests of such a box, `.focus()` the button (or the box) before clicking, and check the box's own text, not only the saved value. Then run the built app: a `focusin` listener that records `new Error().stack` names whatever took focus.
- Tell: a test that checks the saved prompt but never the box's text; `sel.addRange` with no focus check; a box that shows stale text while a line next to it (computed from the saved value) is right.

## A refusal is only done when the person can see it where they pressed the button
- Happened: (2026-12-15, found by the built-app check, not by a user) main now refused a Scene References Generate whose member frame was missing, naming the shot and file, and the unit and source tests passed. In the built app nothing visible happened: the message went to step 3's error line, which sits under the open canvas (z-index 90 overlay), and it still carried Electron's "Error invoking remote method …: Error: Error:" prefix.
- Do: for any new refusal or error, find the surface the person is on when it fires (a canvas, a dialog, a detached window) and prove there that it is visible: in the built app check `document.elementFromPoint` at the message's centre lands inside it, and compare its text to the plain sentence. Strip IPC errors with one helper (`errorWords`), not `replace(/^Error:\s*/)`.
- Tell: a `setErr(...)` reached from inside a modal or canvas; a test that asserts the error text exists but not where it shows; an error string starting with "Error invoking remote method".

## A planner that moves timeline clips: links are the user's, riders can start first, and every clip must be accounted for
- Happened: (2026-12-15, found by the independent review, not by a user) Refresh from Storyboard passed its 23 tests and the built-app check. The fresh read still found five ways it lost or shifted clips without a row in the preview. Removing a deleted shot's clip also removed everything linked to it, including a live shot's clip, because links can join any clips. A sound or overlay that starts before its picture (a J-cut) was moved to a negative time and clamped to 0:00, out of sync. Combined with a title, that clamp made `normalizeTimeline` drop a clip, so the whole refresh was refused. A linked picture and its sound split when only one of them could move. A loose clip on V2 was left behind by its V1 twin. A fuzz of 4,000 random reorders showed 317 silent desyncs. Every one was invisible to tests written from the design notes.
- Do: list every way a clip can be attached to another before moving any of them: a link (any clips, across shots), the same shot on another track, a start before its owner, a locked track. Decide each case, and hold together whatever is held. Then fuzz the pure planner (random cuts and reorders) and assert two things: nothing is lost, and every clip that leaves sync with its owner has a row in the preview. `normalizeTimeline` drops overlaps and clamps negatives silently, so check the count before and after.
- Tell: `for (const x of t.clips) if (x.linkId === c.linkId) remove(x)`; `start + shift` with no floor; a hold-back that doesn't look at the clip's link group.

## A list the user arranges is matched by identity, never by index
- Happened: (2026-12-16, bug #45, reported by a user) removing the top reference chip moved every chip after it up one place. Two index matches did it. `syncRefTags` rewrote the prompt's tags slot by slot (the i-th tag became the i-th wanted name), so Bravo took Alpha's words. Every removal and every reopen compacted the `in-ref-N` sockets, so Bravo also took Alpha's socket. The submit was never wrong: it numbers "reference image N" from what it uploads. Only the user's arrangement was lost.
- Do: when a list is something the user arranged (chips, sockets, places), give each item an identity and match old to new by that identity. A removal leaves a gap; it does not compact. Only an explicit move or swap changes another item's place. Keep the user's place (the UI's identity) apart from the vendor's number (the upload order), and compute the vendor's number at submit from what is actually sent.
- Tell: `out[i] = wanted[i]` over a filtered list; `.filter(Boolean)` or "compact" on anything the user can see numbered; a test that removes the last item but never the first.
- Also (found by the independent review): a name that is an item's identity must be unique. The two Genjutsu kinds were both "Genjutsu node #1 clip", so one chip stood for two wires. A list a program rewrites wholesale (Magic) fills its gaps, or the gaps pile up. And replace numbered tokens from the highest number down: `@image1` is also the start of `@image11`.

## A new chip in a prompt two surfaces share: every submit path that sends that prompt must know it
- Happened: (2026-12-16, bug #46, found while reading for the fix, not by a user) the generator chip `@[Image node frame]` was added to the video prompt for the node view, and the node's submit learned to send its take. The storyboard's Generate video dialog edits the same prompt but submits through `production:generateVideo`, which knew nothing of wired generators: it would have sent the literal `@[Image node frame]` to the vendor and uploaded nothing for it. Its own dialog would also have refused a frameless shot whose only reference was that chip.
- Do: before adding a new kind of token to stored prompt text, grep for every reader that submits or checks that text (each IPC handler, each dialog's pre-check, the queue and retry paths). Then make each one send it, or turn it into plain words. Prove each surface in the built app with a stand-in vendor that records the prompt, and assert that no `@[` reaches the vendor.
- Tell: a chip kind that only one handler resolves; `resolvePromptRefs` leaving a tag it doesn't know in `resolved`; a dialog whose `isReference` knows only saved references.

## A value saved across an await is read from the await's result, not from a ref the host fills on its next render
- Happened: (2026-12-16, bug #46, reported by a user) dragging the image generator into the composer saved the take as a reference, then wired it with no chip. Then the next prompt commit dropped the wire. `attachGenerationAsReference` awaited the save, then looked the new reference's name up in `cb.current.references`. That callback ref is refilled from props only when the host re-renders, so the lookup found nothing.
- Do: after an `await` that creates something, put the result into every list the following synchronous code reads (as `graphField` mirrors its patches into `cb.current`), or pass it down explicitly. In a jsdom test, assert the chip is in the text right after the drop. A later render hides the bug.
- Tell: `const saved = await …; … cb.current.list.find((x) => x.id === saved.id)`; a wire with no chip that disappears on the next blur.

## A box that corrects a saved pick against "the model's options" must know whose options they are
- Happened: (2026-12-16, caught on my own second read, before it shipped) the image form's new Resolution box wrote the closest tier back into the draft once the model's options were known. The form is handed `schema` and `model` separately, and the caller clears the schema in an effect, which runs after the child's: for one render after a model change or a session load the schema is the previous model's. A saved 8k pick, loaded while a 4k-only model's options were still on hand, would have been saved as 4k.
- Do: a control that shows a stand-in for a saved value shows it and leaves the saved value alone (main sends the closest tier anyway, with the same function), unless the options carry the id of the model they were read for. Before adding a write-back effect, list the renders in which its inputs do not belong together.
- Tell: `useEffect(() => { if (schema && shown !== value) onChange(shown) })` in a child whose parent resets `schema` in an effect of its own. Guard: `app/test/image-resolution-select.test.ts` ("never changes the pick by itself").

## One document, two whole-document writers: the one that knows less wipes what the other wrote
- Happened: (2026-12-17, reported by a user; the same cause as bug #47) queued Image Suite generations were made, downloaded and saved, then missing from History. Main added the entry to `suites/<id>.json`. The page saved its own copy of the whole session 400 ms after any draft change and on close, and it only learned of an entry from the answer to its own `suite:generate` call. A page opened after the job was sent never heard of it, so its next save wrote the older list over main's. The file stayed in `out/suite` with nothing naming it. The same save wiped the receipt of every running job, so a restart had nothing to fetch.
- Do: give each part of a stored document one owner. The other side sends only its own part (`suite:saveSession` takes the draft and the selection), and is told every change to the rest (`suite:changed`). Before adding a debounced "save everything I hold", list who else writes that file. Reproduce with the reader unmounted and mounted again mid-job, not only with the page left open.
- Tell: `save(wholeSession)` from a component that can unmount while a job it started still runs; a list updated only from the reply to one's own call; a file on disk that no record names.

## A paid job is "failed" only on the provider's word
- Happened: (2026-12-17, found by the independent review, not by a user) the first fix kept failed jobs in History with Try again. A picture that was made but could not be written here (production folder away, disk full) became such a failed entry and its receipt was dropped, so Try again would have paid for it a second time. A call that broke off after the provider accepted the job did the same.
- Do: once the provider has accepted a job, anything that goes wrong on this computer keeps the receipt and shows "still rendering", with a note. Mark the entry `paid` when its own call already recorded the cost, so the later fetch does not bill again. Only the provider's own FAILED/CANCELLED, or a job never accepted, is "failed" with a retry that sends again. Write the test as "what does Try again cost here?" for every catch block.
- Tell: `catch (e) { save({ error }); throw e }` around more than the provider call; a retry button on an entry whose job has a provider id.

## A test that breaks a file the store just wrote must give it a time of its own
- Happened: (2026-12-17, my own flaky test) `fs.writeFileSync(file, "{ not json")` right after a store write passed most runs and failed about one in three. The document store trusts its parsed copy while the file's `mtimeMs` is unchanged, and on Windows two writes in the same clock tick share one. The store then answered from its copy and the "unreadable file" was never seen.
- Do: after corrupting a store's file in a test, set its time explicitly (`fs.utimesSync`). Run a new test file several times before calling it green.
- Tell: a test that passes alone and fails "sometimes" around `createStore`; a hand-written file in a test with no `utimesSync`.

## Edit tool only, also for a quick multi-line change
- Happened: (2026-12-17, my own slip, caught before it did damage) I changed a source file with a Python script to save a few edits. The repo rule is edit tool only, because script rewrites have damaged encodings here before and a test scans for it. The file was checked and was intact.
- Do: use the edit tool for every text change, however many edits it takes. Restoring a file from a byte-for-byte copy made a minute earlier is a copy, not a rewrite, and is fine.
- Tell: reaching for `python -c`, `sed -i` or PowerShell `Set-Content` to change a tracked file.

## A control laid over a drag handle takes the press, even where clicks pass through
- Happened: (2026-12-17, reported by a user as "dragging a reference to reorder no longer works") the hover buttons on a Design reference tile were moved off the name and over the picture (commit `1c47340`), in a box with `pointer-events: none` and the buttons themselves `auto`, and a fifth button was added. The picture was the only draggable part. A press on a button is a press on something not draggable: no drag, and with a move the page selects text instead. At the default size 6 of 20 points on the picture were dead, at the smallest size 14 of 20. The reorder test dispatched `drop` on a tile, so it stayed green.
- Do: when anything is drawn over a draggable surface, give it the same `draggable` and `onDragStart` (`dragProps` in `references.tsx`), and name the picture with `setDragImage` so the preview does not change. A press without a move is still its click. Keep text fields out. Check with presses spread over the whole surface at the smallest size it can have, in the built app, with the mouse (`scripts/ref-reorder-verify.mjs`, the "anywhere" checks), and count only a `dragstart` that carries the app's own payload: a drag of selected text is a drag too.
- Tell: "sometimes it drags, sometimes not"; a drag that works on large tiles and not on small ones; text on the page highlighted after a failed drag. Guards: `app/test/reference-order.test.ts` ("can be picked up"), `app/scripts/ref-reorder-verify.mjs`.

## What a check does to the person's desktop is part of the check
- Happened: (2026-12-17, reported by Chuck) every built-app check opened a normal Cascade window, in front of whatever he was using. 38 scripts did it, each written by copying the one before, and no report ever mentioned it because the agent has no screen to be interrupted on. The cost fell on the one person who could not see why it happened.
- Do: a Cascade started by a script is hidden (`spawnCascade` in `app/scripts/lib/launch.mjs`, the default; `--visible` only after asking). The same goes for a probe written for one question: make its window with `show: false`. Before reporting a built-app check, ask what it put on the desktop: a window, a dialog, a browser tab, a sound, a process left behind. `node scripts/focus-audit.mjs -- <command>` answers with a recording, not with a guess.
- Tell: a script that calls `spawn` on Electron itself; `npm run dev` or `npx electron .` in a verification step; a report that says "launched the app" with no word on how.
- Guards: `app/test/test-hidden-guards.test.ts`, rule 4 in `CASCADE.md`.

## A window that is never shown still has to be given frames, and after the page arrives
- Happened: (2026-12-17, building hidden test mode) a `show: false` window ran everything (DOM, mouse, drag, WebGL on the GPU, screenshots) but got about 2 animation frames a second, which makes every Playwright click wait and every transition crawl. `beginFrameSubscription` fixes it (56 to 59 a second), but only for the view the page has at that moment: asked for when the window was made, before any page had loaded, it did nothing, and in the real app `Page.captureScreenshot` then never answered. The probe had subscribed after its page loaded, so the probe passed and the app did not.
- Do: renew the subscription on `did-navigate` and `did-finish-load` (`keepHidden` in `app/src/main/test-hidden.ts`). When a probe and the real app disagree, list what the probe did in a different order before suspecting the app. Measure the frame rate in the real app, not only in the probe.
- Tell: a hidden run where the first screenshot times out after "fonts loaded", or `requestAnimationFrame` counting 1 to 2 a second.

## "It passes hidden" is not shown by a frame rate: compare each failing check with a run on screen
- Happened: (2026-12-17, hidden test mode) five scripts failed in the first hidden run. Three were the scripts' own stale expectations (true on screen too). Two were hidden mode, and neither showed in the average frame rate or in my first probe:
  - four scripts seed `windowState.isMaximized`, and hidden mode ignored `maximize()` (it shows a window), so the page was 1500 px wide instead of the display's width and one resize check ran out of room;
  - the frame subscription takes its frames through Chromium's capture sampler, which now and then asks for none for about 300 ms; the page then gets no animation frame (its timers run on) and reversed playback froze for as long. A small probe with a stepped video did not show it; the real app did, four times in 90 s.
- Do: for a check that fails hidden, find a run of it on screen before deciding whose fault it is: the earlier `report.json` files in `tasks/screenshots` hold the same measures (the 2026-12-09 animatic report had 33 ms where hidden had 300). When a number differs, record gaps, not averages, and record timers beside frames: a frame gap with no timer gap is the frame source, with one it is the page. Keep whatever a script asks of the window (size, maximized) true in hidden mode by other means.
- Tell: a timing check that fails by a round 250 to 350 ms; a layout check that fails only in scripts whose profile asks for a maximized window.

## Never set a field's value in one step and select it in a later frame
- Happened: (2026-12-17, save-as-reference names) the name popup set its suggestion on render and selected it in a `requestAnimationFrame`. A key pressed in between was appended to the suggestion ("Saved Ref_001Clip take 6"); a selection arriving late replaced what had been typed. Chuck saw it as "custom names weren't always respected".
- Do: give the form a key per request so it mounts with its value, and select in `useLayoutEffect` (before the browser can deliver a key). Test by typing immediately after opening, with no wait.
- Tell: "sometimes" in a report about typed text; a test that passes only because it waits before typing.

## When names can pass between items in one step, every store that binds by name has to follow in the same step
- Happened: (2026-12-17, bulk rename) the first `renameReferences` rewrote `@[tags]` in the prompt stores only, as the single rename does. A single rename leaves the Story Bible (`refName`, `refNames`, `mustCite`), character text and style prompts to the old name's alias. In a batch "Hero 1" and "Hero 2" can trade places: the old name is then another reference's name, a name beats an alias, and the binding moves to the wrong reference (which the purge accounting would then trust). An independent review found it; my own tests had only checked prompts.
- Do: before writing a batch version of a single action, list what the single one leaves to a fallback (alias, lookup by name) and ask whether the batch can break that fallback. `shared/reference-usage.ts` is the list of places a reference is bound by name.
- Tell: a batch rename test whose swap case asserts tags only.

## Check-script selectors: a class shared by several sections picks the first, not the one meant
- Happened: (2026-12-17, `ref-bulk-verify.mjs`) "a click on empty space clears the selection" failed in the built app while the same unit test passed. `document.querySelector(".prod-refs")` is the character builder (four parts of the Design page share the class), so the click landed outside the references. Printing what the click landed on (`div.prod-video-row`) settled it in one run.
- Do: anchor a script's selector on something only the target has (`.prod-category-list` and `closest`). When a built-app check and its unit test disagree, record the element under the pointer before suspecting the app.
- Tell: a check that fails with state unchanged after a click that "found" its point.

## New CSS: tokens only, and run `theme-css.test.ts` before a build
- Happened: (2026-12-17) `color: var(--warn, #d9a441)` failed "no hex color literals outside the token blocks" in the full suite, after two built-app runs had already been made on that build.
- Do: no fallback colours in `var()`; the tokens exist in every theme. Run `npx vitest run test/theme-css.test.ts` after touching `styles.css`.

## Small facts worth keeping (2026-12-17)
- The test environment (`test/setup-dom.ts`) has no global `Element`: `x instanceof Element` throws in a document listener. Use `typeof x?.closest === "function"`.
- "Save image as…" through `webContents.downloadURL` is not covered by hidden test mode and would open a native dialog. Saves go through `dialog.showSaveDialog` / `showOpenDialog`, which hidden mode answers (`CASCADE_TEST_DIALOG_FOLDER` gives the answer a folder).
- The edit tool writes LF lines into CRLF files; `core.autocrlf` settles it at commit. Not to be "fixed" with a shell rewrite.

## A name that can pass from one thing to another: list everything bound by name first
- Happened: (2026-12-18, reference names) the rename that lets "Hero.001" take "Hero" from its holder passed its own tests and the built-app check, and the independent review still found four wrong bindings. Until then a renamed reference kept its old name as an alias, and that alias quietly covered every prompt the rename did not rewrite (outdated shots, stashed prompts, the style text) and every stale copy of the list (a job's result merged back). Once the old name is another reference's name, nothing covers them. Also missed: a tag finds a character before a reference of the same name, so a reference that took "Anna" from the character sheet's reference handed its tags to the character.
- Do: before a name may change hands, read the resolver (`buildRefNameIndex`, and the order of the pools in `collectShotRefs`) and the list of stores that cite a reference (`shared/reference-purge.ts`, step 2), and decide each one: rewritten, or the name is not takeable. Match names the way the resolver does (`refLookupKey`), not with a looser or tighter key of one's own.
- Tell: a comment that says "the old name stays as an alias, so anything else still finds it". True only while no one else can have that name.

## Small facts worth keeping (2026-12-18)
- A built-app script comparing two maps with `JSON.stringify` compares their key order too: the page lists tiles by category, the disk by list order. Sort the keys first (`ordered` in `ref-blender-names-verify.mjs`).
- A prompt chip's `data-tag` is the whole tag (`@[Hero]`), not the name.
- Blender's rename, measured headless (`ID.rename(name, mode="SAME_ROOT")`, Blender 5.3): a taken name is taken from its holder only when both names share a root; the holder then gets the lowest free number. The probe is quick to rerun (`blender -b --factory-startup --python <script>`).

## A popup that takes keys: stop them too, and list the page's own key listeners before calling it done
- Happened: (2026-12-18, @ menu filters) the menu called `preventDefault` on the keys it took and passed its own tests and the built-app check, all on surfaces with no key listener of their own. The independent review found that the node view listens for Escape on `document` and blurs the focused box. Esc meant to close only the category list also blurred the box, and 120 ms later the box dropped the unfinished `@query`. The same Esc cleared the Design page's selection (`references.tsx`, a window listener). `preventDefault` stops neither.
- Do: a popup that handles a key also calls `stopPropagation` (React 17+ stops the native event at the root, before `document` and `window`). Before calling it done, grep each host for `addEventListener("keydown"` on `document`/`window` and check each one with the popup open. A press on the popup's root, and not only on its buttons, keeps the focus (padding, gaps and scrollbars blur too).
- Tell: a key handler that returns "handled" after `preventDefault` alone, inside a page with global shortcuts.

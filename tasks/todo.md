<!-- Active work only. Finished items (with a Review section and no open checkboxes) live in tasks/archive/todo-2026.md. -->

# The @ menu gets filters: media type and category; the Image Suite never offers a video (2026-12-18)

Asked (Chuck, 2026-12-17): "When tagging references in the image suite, lets make sure videos are filtered out. And as a matter of fact, whenever the tagging window pops up after typing @, lets add a filter to the top so we can choose categories and filter by reference type - Image/Video/Audio/All"

**Found before any change.**
- One menu already: `useRefTagMenu` (`ref-tag-menu.tsx`), used by `ReferencePromptEditor` (storyboard prompt drawer, Generate video dialog, Image Suite and Generate reference via `ImageGenForm`, character description, every node-graph prompt node), `AssistantComposer` (Mograph and 3D chats) and `RefineSetup`. It lists every reference of every type everywhere.
- Every list it gets comes from `allPromptRefs(prod)`; a `PromptReference` carries no category.
- An image job reads tags with `resolvePromptRefs(p, prompt, n)` (no media): a video or audio chip finds nothing to send and is left in the prompt as `@[Name]`, with no message. So every image prompt (Image Suite, Generate reference, frame prompt, the node view's frame and edit-image prompts, character description) must not offer video or audio.
- Video prompts (node video, sequence, edit-video and Genjutsu prompts, Generate video dialog) send image, video and audio (`includeVideo`). The assistants (Mograph, 3D, Refine) take every kind (3D and Refine use a video's still; audio stays a name and is said so).
- Tests and built-app scripts select `.prod-ref-autocomplete button` to mean the references; filter buttons in the menu would be picked first. Moved to `.prod-ref-autocomplete-items button`.

## Plan
- [x] `PromptReference.category` (id, name, Design-page order) from `allPromptRefs`; a character or product takes its mirrored reference's category
- [x] One menu, per-surface rules: `RefTagSurface` (id, accepted media, why the rest are off) and `REF_TAG_SURFACES`; each host names its surface
- [x] Filter bar at the top: All / Image / Video / Audio (a type the surface can't send is greyed with the reason; "All" hidden where only one type is taken) and a category picker; both apply with the typed text; the box keeps focus and the `@query`
- [x] Keyboard: Alt+Left/Right type, Alt+Up/Down category, arrows + Enter/Tab pick, Esc closes; nothing in the bar takes focus
- [x] Empty state naming the filters ("No video references in Characters.") with Clear filters (also Enter)
- [x] Remembered per surface (localStorage + this session); a type the surface does not take is never restored
- [x] Tests (jsdom: filters, keyboard, empty state, memory, Image Suite, node view), seen red with the picture-only rule taken out; selectors updated; theme-css; full suite
- [x] Built-app check hidden (Image Suite, Generate video dialog, node view) at two scales, screenshots, focus audit; the two existing scripts that read the menu rerun
- [x] Independent review (subagent), findings handled: six fixed, each with a test seen failing first; one left as found

## Review (2026-12-18)

**What each prompt offers (one menu, `REF_TAG_SURFACES` in `ref-tag-menu.tsx`).**

| Prompt | Image | Video | Audio | Opens on |
|---|---|---|---|---|
| Image Suite, Generate reference, character description, storyboard frame prompt, node view frame and edit-image prompts | yes | greyed | greyed | Image (no All) |
| Node view video, sequence and edit-video prompts; Generate video dialog; Mograph chat and storyboard | yes | yes | yes | All, or the type last picked there |
| Node view Genjutsu prompts | yes | greyed ("Genjutsu takes one video, its source clip") | yes | All, or last |
| 3D Suite chat, Refine brief | yes | yes (its still) | greyed | All, or last |

- Category: All categories, then the production's categories in Design-page order, with counts. A character or product goes under its mirrored reference's category (Characters, Products). Only categories with a reference the prompt can take are listed.
- Type, category and typed text all apply together. Nothing in the bar takes the focus, so the box keeps its `@query`.
- Keys: Alt+Left/Right type, Alt+Up/Down category, arrows and Enter/Tab pick, Esc closes the category list first, then the menu.
- Empty: "No video references in Characters." with Clear filters (also Enter). When only kinds the box can't send match, the menu also says why.
- Remembered per prompt kind in `localStorage` (`cascade.refTagMenu.filters`), and for this session only when storage won't keep it. A type the prompt can't take is never restored: the Image Suite opens on Image even with a video filter stored for it.

**Review findings (independent subagent), fixed, tests seen failing first** (`tasks/screenshots/2026-12-18-ref-tag-filters/review-findings-red.log`, 7 red; `review-findings-green.log`):
1. Node view: the menu's Esc reached the graph's own Escape listener, which blurs the box. Closing the category list dropped the `@`, and a second Esc closed the whole node view. The menu now stops every key it takes. Also seen red in the built app with that one line removed (`verify-mutation-no-stopPropagation.log`: the box lost the `@`, then the node view closed).
2. A press on the menu's padding, gaps or scrollbar blurred the box. Now the whole menu keeps the focus.
3. Surfaces that would have dropped a reference silently: 3D Suite and Refine offered audio (a name only to them); Genjutsu offered videos main refuses. Each now greys that type with its reason.
4. Storage that reads but won't write lost the session's choice. Now the session copy holds what storage didn't keep and wins.
5. With filters on, an empty result didn't say a matching reference was of a type the box can't send. Now it does.
6. A right press worked the filter buttons. Now left only. Also `pa-suites-verify.mjs` read the filter buttons as references.

**Left as found.** Alt+Left/Right in a single-type box (Image Suite) is taken and does nothing, rather than moving the caret by word as it would with the menu shut.

**Evidence.**

| Check | Result |
|---|---|
| `npm test` (typecheck + vitest) | 424 files passed, 2 skipped; 5860 tests passed (`npm-test-after-review.log`) |
| New `test/ref-tag-menu-filters.test.ts` | 26 passed; 5 red with the picture-only rule taken out (`mutation-red.log`) |
| `theme-css.test.ts` | 8 passed |
| `ref-tag-filter-verify.mjs` (new, hidden) | 28 of 28 at `--scale 1` and `--scale 1.5`, focus audit clean (0 windows, 0 foreground changes, 0 processes left) |
| `pa-suites-verify.mjs`, `ref-blender-names-verify.mjs` | 51 of 51, 36 of 36, focus audit clean |

Logs: `tasks/screenshots/2026-12-18-ref-tag-filters/`. Screenshots: `tasks/screenshots/2026-12-18T14-50-58-671Z-ref-tag-filter-1.5/` (s-01, s-02 Image Suite; d-03 to d-05 Generate video dialog; n-06, n-07 node view).

# Reference names: Blender's .001 everywhere, and the rename that makes room (2026-12-18)

Asked (Chuck): "Reference names that are the same get renamed with _dup at the end. Lets replace this with Blenders .001, .002 way of doing it. Lets also use Blenders functionality, when removing .001 from a duplicate, it should be applied to the other version so that the names stay different."

**Found before any change.**
- `Name.001` is already the rule for a taken name since 2026-12-17 (`collisionFreeRefName`, not committed): every save popup, a single and a bulk rename, the camera grid, a restore from the Trash. Lowest free number.
- Still not on it: the automatic names (`Saved Ref_001`, `Video still_001`, `Ref_001`, `Image Suite Gen_001`), Mograph's "Use in storyboard" (`Name_001`), a deleted sequence's clip (`Name (2)`), and six paths that check nothing (a frame or clip dropped on a shot, Generate reference, Rescan folder, an imported production, an approved suggestion, a job's reference merged back).
- A rename onto a taken name numbers the renamed one, also when it only drops its own number: "Hero.001" to "Hero" comes back as "Hero.001".
- The old rule wrote `Hero_dup`, then `Hero_dup_dup` (never `_dup2`); the camera grid too.
- Blender 5.3, run headless (`ID.rename(..., mode="SAME_ROOT")`, the UI's mode): a name in use is taken from its holder only when both names have the same root; the holder is then numbered by the ordinary rule (the lowest number free), which is a swap whenever no lower number is free. Any other taken name numbers the renamed one and leaves the holder alone.

## Plan
- [x] `shared/ref-names.ts`: split a name into root and number, same-root test, a name order that keeps a family together; `planReferenceRenames` makes room the way Blender does and lists the reference that moved
- [x] Main: the single rename runs on the same plan and the same rewrite as the bulk one (tags, Story Bible, character and style text follow in the one step)
- [x] Every automatic name and every unchecked path on the one rule; `nextNumberedRefName` and its copies removed
- [x] A document read or saved never holds two references with one name (`normalize`)
- [x] One-time migration of `_dup` names (schema 4), through the rename's own rewrite, backup kept; a `_dup` name coming back from the Trash is migrated too
- [x] Bulk rename preview shows the reference that made room
- [x] Name sorts (moodboard shelf, Magic cast picker) keep Hero, Hero.001, Hero.002 together
- [x] Tests first (seen failing), then built-app check hidden at two scales, focus audit, full suites
- [x] Independent review of the main-process changes (subagent; no API key for `npm run review`); seven findings fixed, three left as found and listed below

## Review (2026-12-18)

**Migration decision: migrated, once, when a project is opened.** Schema 3 to 4 (`migrateReferenceDupNames`). Each `Hero_dup`, `Hero_dup_dup` (and `Hero_dup.001`, an old project that held the name twice) becomes what today's rule gives it: `Hero.001`, `Hero.002`, or plain `Hero` when nothing is called that any more. It is a rename like any other (`applyReferenceRenames`), so id, card, category, file, place in the list and every wire are untouched and every prompt that said `@[Hero_dup]` says the new name. The old name stays as an alias. A new name is never one a reference, character or product already answers to (name or alias). The project as it was is kept in `productions/pre-migration/<id>-v3.json`; a migration that would leave two references with one name is refused and the file left alone. A second open changes nothing (byte-identical). A reference that was in the Trash at the time is migrated when it is restored. A name ending in `_dup` typed after the upgrade is the person's and is kept, also through the Trash.

**Swap or number, as implemented (Blender 5.3's rule, measured).**
- The name asked for is held by a reference of the same family (same root, any number): the renamed one gets the name exactly, the holder gets the lowest free number. `Hero` + `Hero.001`, rename `.001` to `Hero`: a swap. Where a lower number is free it is not a strict swap: `Hero` + `Hero.003`, rename `.003` to `Hero`: the old `Hero` becomes `Hero.001`. It also works the other way: `Hero` renamed to `Hero.001` sends the old `.001` to `Hero.002`.
- The name is held by a reference of another family (`Villain` to `Hero`): the renamed one gets the next free number, the holder is untouched.
- Not Blender: matching ignores letter case and spacing, as tags do; only a dot and three or more digits is a number (`Take 2.5` is all name); a name a character or product goes by is never taken from the reference that has it (a tag finds the character first, so the taker's tags would go to the character). That rename leaves the reference as it was and the Activity log says why.
- One step: both names change in one save, one Undo puts both back. In a bulk rename a member of the selection is never moved; a holder outside it is, and the preview lists it ("not selected: its name goes to …").

**Changed.**
- `shared/ref-names.ts`: `splitRefNameNumber`, `sameRefNameRoot`, `compareRefNames`, `distinctRefNames`, `legacyDupBase`, `copiesThatFollow`, `planReferenceRenames` (makes room; `fixed` names). Names are matched the way a tag finds them. `nextNumberedRefName` is gone.
- Main: single and bulk rename share one plan and one rewrite (`applyReferenceRenames`): tags in shots, sequences, outdated shots, stashed prompts, the style text, character and style text, the Story Bible; a video's 720p copy is renamed with it. Every path that names a reference uses the one rule (automatic names are now `Saved Ref`, `Saved Ref.001`; `Video still`; `Ref`; `Image Suite Gen`; a sequence's clip `Name.001`, was `Name (2)`), including six that checked nothing. `normalize` numbers a repeat on every read and save. A job's result merged back keeps a rename made while it ran (`applyReferenceDelta`).
- Page: bulk preview shows the reference that makes room and a 720p copy that follows; the moodboard shelf and Magic's cast picker sort a family together; a tile or node name field shows the name the reference has when a rename leaves it unchanged.
- Existing names with `_001` (`Saved Ref_001`) are not touched: they are not collisions.
- There is no "duplicate a reference" action in the app.

**Review findings (independent subagent), fixed, each with a test seen failing first** (`tasks/screenshots/2026-12-18-ref-blender-names/review-findings-red.log`, 13 red):
1. A swap could take a character's name from its sheet reference and send the taker's tags to the character. Now refused (`fixed`).
2. Outdated shots, stashed prompts and the style text were not rewritten; after a swap their tags meant the other reference. Now rewritten.
3. A job landing after a swap brought the old names back while the prompts said the new ones. Now the on-disk name stands unless the job renamed.
4. Names a tag cannot tell apart (`Hero  A`, `Hero: A`) counted as different. Now one name; loosely written tags follow a swap.
5. A picture called `Logo_720p` was renamed with `Logo`. Now only a video's copy follows a video.
6. A `_dup` name typed after the upgrade lost its ending on restore from the Trash. Trash items now carry a mark.
7. `Hero_dup.001` and a record with a non-string name in the migration.

**Left as found (not made worse, not in what was asked).**
- Regenerating a character sheet finds its reference by name (`upsertCharacterSheetRef`): a reference renamed to a character's name after the sheet's own was renamed away would get the new sheet's picture. Reachable before this work in the same way.
- A rename does not reach text outside the project document: Image Suite, 3D Suite and Mograph sessions, queued jobs. After a swap a tag there means the other reference. (The moodboard holds references by id; its free-text notes are left as written.)
- A file called `Hero_dup.png` imported or found by Rescan is named after its file, `Hero_dup`: the person's file name, not a collision.

**Evidence.**

| What | Result |
|---|---|
| Blender probe (5.3, headless) | create x3: Hero, Hero.001, Hero.002; delete .001, create: Hero.001; same-root rename takes the name, holder to lowest free; other root: renamed is numbered |
| `ref-blender-names.test.ts` before the code (protections out, one line each) | 15 of 36 red, then 2 more red for Trash restore and dialog confirm (`protections-out-unit.log`) |
| The same after the review fixes | `ref-blender-names.test.ts` 46 of 46, `reference-purge-trash.test.ts` 150 of 150 |
| `npm test` in `app/` (typecheck, then vitest) | 423 files, 5833 passed, 15 skipped. The run before it had 5 files fail to load with `EPERM … realpath` on icon files (Windows, no assertion failed); the 5 passed alone (112 tests) and the full run was repeated clean |
| `npm test` in `core/` | 31 files, 330 passed |
| Built app, hidden, `ref-blender-names-verify.mjs --scale 1` and `--scale 1.5` | 36 of 36 each; focus audit: 0 windows, 0 foreground changes, 0 processes left, verdict clean |
| Built app regression, `--scale 1` | `ref-save-name` 28 of 28, `ref-category-nav` 43 of 43, `ref-bulk` 37 of 37, `ref-trash` 64 of 64, `ref-reorder` 44 of 44, `ref-chip` 43 of 43 |
| Screenshots | `tasks/screenshots/2026-12-18T13-29-04-920Z-ref-blender-names-1/` (n-01 migration, n-03 swap, n-04 node view after swap, n-07 bulk preview, n-08 @ menu, n-09 after restart) |

# References: custom names on save, then bulk actions on the Design page (2026-12-17)

Asked (Chuck): "when right click and saving references, the new custom names weren't always respected" and "bulk actions for references - like selecting multiple and right click and saving saves them all. Maybe also bulk renaming and bulk deleting."

**Which save.** Asked Chuck; answer: both. (1) Design page, right-click a reference, "Save image as…": the file offered is the stored file's name, not the reference's name. (2) Every "Save as reference" popup: the typed name is kept, but a name already in use becomes `Name_dup` from main's paths and `Name_001` from the page's paths.

## Plan
### A. Custom names
- [x] Reproduce on the unfixed build (built app, hidden): which name each save offers or stores
- [x] One collision rule for every reference name (`Name.001`, `.002`, …) in `shared/ref-names.ts`; main and page both use it
- [x] The save popup says, before Save, what name a taken name will be saved under
- [x] "Save image as…" / "Save video as…" on a reference offers `<reference name>.<ext>`
- [x] A reference saved or renamed in one window reaches the other (no stale list written back)
- [x] Tests (unit + built app: ten saves across image and video, collision, restart, untouched default); seen failing first
### B. Bulk actions
- [x] Selection: Shift range in display order across categories, Ctrl+A (visible only), click on empty space, Delete key; hidden references leave the selection and the bar says so
- [x] Right-click menu on a tile, for the whole selection, with the count
- [x] Bulk save to a folder (one folder choice, per-item result, retry failed, nothing written twice)
- [x] Bulk rename (pattern + numbers, live preview, collisions flagged), one undo step
- [x] Bulk delete to the Trash (one confirmation with the count and what uses them), one undo step
- [x] Move to category for the selection, with New category
- [x] Tests (unit, UI, built app at two scales); focus audit; full suites
- [x] Independent review of the main-process changes (no API key for `npm run review`); four findings fixed

## Review (2026-12-17)

**A. The intermittent condition.** Typing straight over the popup's suggested name and pressing Enter. On the unfixed build that saved "Saved Ref_001Clip take 6". `NamePromptHost` put the suggestion in the field in one step and selected it a frame later: the selection was lost (typing appended to the suggestion) or came late (it replaced what had been typed), depending on which frame the first key landed in. Two more causes of "not respected": main numbered a taken name `Name_dup` and the page `Name_001`, with nothing saying so; and "Save image as…" on a reference offered the stored file's name, not the reference's.

**A. Changed.** The popup's form is keyed and selects in a layout effect (no frame between value and selection). One collision rule, `collisionFreeRefName` (`Hero.001`, `.002`), used by main and the page; the popup says "already exists, saved as …" before Save. References have their own right-click menu; "Save image as…" / "Save video as…" go through `production:saveReferencesAs` and offer `<reference name>.<ext>`. Save and rename handlers announce the change, so a second window cannot write a stale list back.

**B. Choices.**
- Hidden by a filter or a folded category: those references leave the selection, and the bar says how many. Every action takes its ids from what is on the page.
- Dragging one of several selected tiles moves the whole selection (as before). Dragging an unselected tile moves just it.
- Plain click selects one; the magnifier enlarges (unchanged). Esc, Clear, or a click on empty space in the references section clears.
- The Delete key always asks, also for one. The menu's "Delete reference" for one keeps the single delete (asks only when in use).
- Bulk save copies files to a folder: not a project change, so no undo step. Bulk rename and bulk delete are one save each: one Undo.
- "Feature #81" is not in the repo; `.001` was built as the one collision rule.

**Evidence** (final code).

| Run | Result |
| --- | --- |
| `npm test` (app) | typecheck clean; 422 files, 5783 passed, 15 skipped |
| `ref-save-name-verify.mjs` unfixed build | name wrong: `tasks/screenshots/2026-12-18-ref-names-and-bulk/unfixed-build-ref-save-name-report.json`; `unfixed-name-prompt-select.log` (6 of 7 unit tests fail) |
| `ref-save-name-verify.mjs --scale 1` | 28 of 28 (`tasks/screenshots/2026-12-18T02-10-03-847Z-ref-save-name-1/`); 1.5 earlier: 28 of 28 under the audit, clean |
| `ref-bulk-verify.mjs --scale 1` | 37 of 37 (`tasks/screenshots/2026-12-18T02-08-42-230Z-ref-bulk-1/`, b-01 to b-12) |
| `ref-bulk-verify.mjs --scale 1.5` under `focus-audit.mjs` | 37 of 37; 0 windows, 0 foreground, 0 left running, verdict clean (`...02-09-25-342Z-ref-bulk-1.5/`) |
| `ref-reorder-verify` (#50), `ref-category-nav-verify` (#76, #77), `ref-trash-verify` (#24) | 44 of 44, 43 of 43, 64 of 64 |

**Review findings fixed** (independent subagent read of the main changes): a bulk rename where names trade places left Story Bible bindings, character text and style prompts on the old name, which now meant another reference (test seen failing with the fix out); the retry's `folder` argument is now only accepted for a folder chosen in the dialog during this run, and an inline picture is only written as a known picture type; the bulk delete question falls back to the page's own in-use verdict when main's check fails; a save uses the project as it is when the dialog is answered.

**Left as found.** A folder that already holds an unrelated `Hero.png` gets "Hero" as `Hero.001.png`, which reads like the reference "Hero.001" (nothing is overwritten). A delete or rename dialog acts on the references it named when it opened, also if a filter change behind it hides one meanwhile. Stores outside the project document (Image Suite, 3D, Mograph, queued jobs) are not rewritten by a rename, single or bulk.

# Tests and checks open Cascade windows in front of what Chuck is doing: hidden test mode (2026-12-17)

Asked (Chuck): "the agent does run full test suites a lot ... the problem is it pops up new versions of cascade in front of whatever app I'm using, I assume this would happen in front of a game as well". A test instance never needs to be visible. Wanted: a hidden mode on by default for tests and agent checks, a profile of its own, a standing rule, clean exit, and proof.

**Found before any change.**
- `npm test` (app and core) starts no Electron at all: 418 vitest files, none spawns the app. The windows come from the built-app checks in `app/scripts`: 38 scripts each ran `spawn(electron, ...)` with a normal, visible window.
- Profile: all 38 already used a profile of their own (`CASCADE_USER_DATA`), except three paid live checks that use the real one on purpose. Cascade has no single-instance lock, so a test instance could not reach an open Cascade; nothing to fix there, only to keep.
- A window that is never shown (probe, Electron 33.4.11, this machine): DOM, Playwright mouse, typing, HTML5 drag and drop, GPU WebGL (RTX 4090 through ANGLE), `page.screenshot` and `capturePage` all work, at the same window size as on screen. One thing does not: Chromium gives such a window about 2 animation frames a second. A frame subscription brings it to 56 to 59, on the same compositor path as a shown window. (Offscreen rendering also gives 59 but changes the window's inner size, 1100 x 780 against 1086 x 717, so it was not used.)

## Plan
- [x] Probe what a never-shown window can do, before choosing the design
- [x] Main process: `test-hidden.ts` (the mode, with Electron handed in) and `test-hidden-boot.ts` (first import of `index.ts`): windows never shown, dialogs, menus, shell, notifications and sound kept off the desktop and logged, profile never the real one, leave when the starting script is gone
- [x] `scripts/lib/launch.mjs`: the one way a script starts Cascade (hidden by default, `--visible` to watch, profile required, process tree ended with the script); `hidden-preload.cjs` for a build that cannot start
- [x] All 38 scripts through the launcher (three live checks: `realProfile: true`)
- [x] `npm test` runs with the flag (`vitest.config.ts`)
- [x] Tests: `test-hidden.test.ts`, `test-launch.test.ts`, `test-hidden-guards.test.ts`
- [x] Standing rule 4 and "Hidden test mode" in `CASCADE.md`
- [x] `scripts/focus-audit.mjs`: records the foreground window and every window that appears while a command runs
- [x] `npm test` (app, core) under the audit
- [x] Every built-app check hidden, under the audit; name any that cannot run hidden
- [x] Found by that run, fixed: a script that asks for a maximized window got a smaller one (`maximize()` was only stopped); now it gets a maximized window's size, not shown
- [x] Found by that run, fixed: the page got no animation frame for about 300 ms now and then (reversed playback froze); a one-pixel copy every 50 ms keeps the frames coming
- [x] Found while cleaning up, fixed: a build folder from before hidden mode (an old `_verify-build`) would ignore the flag and open a window; the launcher refuses to start it hidden
- [x] Guards seen failing with each protection taken out
- [x] Visible opt-in confirmed on screen (asked first; Chuck said yes, once)

## Review (2026-12-17)

**How it is switched on.** `CASCADE_TEST_HIDDEN=1` or `--test-hidden`. Nobody sets either by hand: every script in `app/scripts` starts Cascade through `spawnCascade` (`scripts/lib/launch.mjs`), which sets the flag, and `npm test` runs with it (`vitest.config.ts`). `--visible` (or `CASCADE_TEST_VISIBLE=1`) on any script opens the window as before.

**Evidence** (final code; each run under `scripts/focus-audit.mjs`, which records the foreground window and every window that appears).

| Run | Result | Desktop |
| --- | --- | --- |
| `npm test` (app) | 418 files, 5696 passed, exit 0 | 0 windows, 0 foreground changes, 0 left running (`tasks/screenshots/2026-12-17T23-46-51-349Z-focus-audit-npm-test-app-final/`) |
| `npm test` (core) | 31 files, 330 passed, exit 0 | the same (`...23-50-14-619Z-focus-audit-npm-test-core-final/`) |
| all 33 built-app checks, two at a time, 1133 s | 29 exit 0 | the same (`...23-11-53-569Z-focus-audit-all-built-app-checks-final/`) |
| `hidden-mode-verify.mjs` | every check passes | the same (`...23-46-17-570Z-focus-audit-hidden-mode-verify/`) |
| after the last launcher change: `ui-verify`, `frame-video-verify`, `animatic-verify`, `sequence-magic-verify` | 4 of 4 | the same (`...23-50-30-587Z-focus-audit-recheck-after-launcher-guard/`) |

The first full run (before the two fixes above) saw 4 foreground changes in 1167 s, all Chuck's own (Explorer, FPilot twice, T3 Code), none from Cascade: the recorder does see them.

- The real profile (`%APPDATA%\cascade-app`): newest file written 2026-12-17 15:48:08, before the first run of this work and unchanged after the last.
- Reproduction first: the unit tests for the maximized size, the steady draw and the stale build each failed before their fix. On screen (report of 2026-12-09) reversed clips held a frame 32 to 33 ms at most; hidden with the subscription alone 283 to 350 ms; hidden now 34 to 75 ms.
- Protections out: a script that spawns Electron itself, a window made without `testWindowOptions`, `show: false` removed (5 tests fail); the launcher not setting the flag (4 tests fail).

**No check has to be shown to run.** Four of the 33 still exit 1, none because of hidden mode:
- `sequence-magic-verify`: fixed here. Its check 13 read the saved prompt between two saves (it waited for the chip and then compared the whole sentence). 4 of 4 after.
- `ref-import-verify` (34 of 35): expects a replaced picture in `boards/undo-trash`; since `1c47340` the app puts it in the project Trash (`trashReplacedPicture`). The script is behind the app.
- `assets-menu-verify` (29 of 32): expects the native picture menu on a 3D gallery card; since `0ec8296` the card has the in-page menu (with "Refresh picture"). The script is behind the app.
- `mograph-verify` (276 of 278): check 22 expects 5 side tabs and there are 6 since the Refine tab (2026-12-08). Check 14: the dropped picture's tile ends 1 px below the Assets panel (tile 528 to 716, panel 182 to 715); it passed on screen on 2026-12-08, the page is the same size hidden as on screen (1084 x 715), so this reads as the layout having moved since, but it was not seen failing on screen.

**The visible opt-in, and the recorder against a real window.** With Chuck's yes, once: `node scripts/focus-audit.mjs -- node scripts/ui-verify.mjs --visible`. The window opened ("Cascade" at 730,306, 1100 x 780), came to the front once, the script passed, nothing was left running, and the audit said so: 1 window shown, 1 time in the foreground, verdict TOUCHED THE DESKTOP, exit 3 (`tasks/screenshots/2026-12-17T23-59-19-021Z-focus-audit-visible-opt-in/`). The same script without the flag: 0 and 0.

**Left.**
- The three scripts behind the app (above) want their expectations brought up to date; not part of this work.
- A hidden window draws at the rate of the faster display (120 a second here); a window on the 60 Hz monitor draws 60. A check that depends on that pace would differ; `sequence-magic` check 13 was one.
- `frame-video-verify.mjs` starts `app/_verify-build`, which it asks to be built first (its header); the copy made for these runs is deleted again.
- Not committed.

# Design page: dragging a reference to reorder it stopped working (2026-12-17)

Asked (Chuck): priority regression. Dragging to reorder references on the Design page no longer works. Find how it fails and what changed, fix it, keep clicks and the arrow keys (#77) as they are, add a test.

**Reproduced before any change** (built app, real mouse, `scripts/ref-reorder-verify.mjs`, 37 of 44; log in `tasks/screenshots/2026-12-17T18-56-53-146Z-ref-reorder-1/unfixed-build-run.log`).
- How it fails: **the drag never starts.** Nothing is wrong after that point: a drag that does start shows the insert marker, drops, reorders, saves and survives a restart.
- Where: a press that lands on a hover button or on the in-use chip. Those are not part of the picture and were not draggable, so the press starts nothing (and, with a move, selects text on the page; the next press on that text then drags the text, which drops nowhere).
- Pattern by tile size (20 press points across one picture): default size, 6 of 20 start nothing; size 100, 6 of 20; smallest size (80), 14 of 20. At the smallest size the five buttons cover the picture.
- Not a factor: category or usage filter, image or video, selected or not, first drag after a restart. All of those reorder when the press lands on bare picture.
- Also found: an empty card ("No picture yet") could never be picked up (no draggable part at all), nor a video whose preview failed.

**What changed.** Commit `1c47340` (2026-12-17, "References Trash, …"), two things in it:
- `styles.css`: the button rail on a Design tile went from one 26 px column at the left edge to a box over the whole picture that wraps into two or three columns (so no button lands on the name).
- `references.tsx`: a fifth button, "Replace this reference image", on every picture.
Before it, the buttons took a 26 px strip. After it they take up to the whole picture. The existing test (`test/reference-order.test.ts`) sends a `drop` event to a tile, so it never saw that a press could not start the drag.

## Plan
- [x] Reproduce with the real mouse in the built app; write the check so it fails today
- [x] Fix: everything that lies over the picture picks the tile up (`dragProps` in `RefFigure`): the button rail, the in-use chip, and the picture in every state (image, video, its placeholder and failed-preview poster, audio, the empty card). The name field and the purpose row stay out, so text can still be selected there
- [x] A drag begun on a button shows the picture under the pointer (`setDragImage`), as a drag begun on the picture does
- [x] Unit tests in `test/reference-order.test.ts`; seen failing with the fix taken out
- [x] Built app at `--scale 1` and `--scale 1.5`; `npm test`; the #76/#77 built-app check still green

## Review
- **Changed:** `app/src/renderer/src/components/production/references.tsx` (`dragProps`, `handleDragStart`, `RefInUseBadge` takes `drag`), a comment in `styles.css`. No change to the saved data, the reorder rule, the filters or the lightbox.
- **Order and identity:** unchanged rule. The order is the saved `references` array; a move changes a reference's place and, when dropped into another category, its category. Checked on disk after every move: same eleven ids once each, every other field byte for byte.
- **Filters:** reordering works with a filter on. The dragged reference lands beside its target; hidden references keep their places.
- **Clicks:** a press with no move is still the button's click or the tile's selection (one-pixel wobble included). A drag begun on Delete deletes nothing.
- **Left:** the hover buttons still cover a small tile's picture, so on the smallest size there is little bare picture to click for selecting; the name strip below selects. That is the layout from `1c47340`, not changed here. The drag itself was driven through Chromium's own drag start (Playwright's mouse), not by a hand on the OS pointer.

# Image Suite: queued generations missing from History; the button hides the cost of queueing another (2026-12-17)

Asked (Chuck): queued Image Suite generations do not download to History; while one runs the button only says "Generating…" and hides what queueing another costs. Fix both in one go. Check whether it shares Bug #47's cause (a result that finishes while Cascade is closed or the laptop sleeps).

**Found before any change (real data, read only).** Production `mvzku671-kpq0mz`: `out/suite/Angle 12.png` was written 2026-12-17 15:09:51Z and no History entry names it (60 files, 59 entries). So the picture was made, downloaded and saved, and its entry was then lost.

**Root cause.** The suite session file (`userData/suites/<id>.json`) has two writers that each write the whole document:
- main adds entries (the receipt when the provider accepts, the finished picture, a fetched one);
- the Image Suite page saves its own copy of the whole session 400 ms after any change to the draft, and once more when it closes.

The page only learns of a new entry from the answer to its own `suite:generate` call. The page is unmounted when another page or tool is opened, so a job queued before leaving answers to a page that is gone. The page that is open now never hears of the entry, and its next save writes its older list over main's: the entry is gone, the file stays in `out/suite`. The same save removes every receipt main wrote while a job runs, so after a restart there is nothing to fetch.

**Shared with Bug #47: yes.** Same shape: a result reaches History only through the one call the page is waiting on. Also: a suite job never gave its provider id to the queue (so after a restart it read "closed before the provider accepted this job"), the restart resume cannot resume a suite job (it needs a shot), nothing fetches a suite picture without a click, and a job the provider called failed is dropped from History by the validator (an entry without a file is discarded on save).

## Plan

Part 1, main owns History:
- [x] T1 Tests that fail on today's code: a page save with an older list drops main's entry; a page opened mid-queue never shows the job that finishes after; a failed entry does not survive a save
- [x] M1 `suite.ts`: one write path for entries (main only). A page save keeps main's entries and takes only the draft and the selection. A session file that exists but cannot be read refuses the write (never "empty, then written back")
- [x] M2 `suite-generations.ts` (new, testable): one job's life. The receipt is kept and the provider id goes on the queue job the moment the provider accepts; the finished picture is saved and entered; a wait that ran out keeps the receipt; a job that failed stays in History as failed, with the reason. Each change is told to every window (`suite:changed`)
- [x] M3 Fetching: one `recheck` used by "Fetch result", "Fetch generations", the restart resume and a collector that asks without a click. A job whose own call is still waiting is never fetched a second time (no double file, no double bill)
- [x] M4 Queue: Retry refuses a job the provider still has; a landed result clears its failed/interrupted queue row
- [x] R1 Page: entries come from main (load, `suite:changed`, its own calls); the save sends draft and selection. A finished job selects itself only when the draft was not touched since it was sent (typing the next prompt is not overwritten)
- [x] R2 History shows each job's state: queued, sending, generating, still rendering at the provider (Fetch), failed (reason, Try again, Delete); the counts are in the header
Part 2, the button:
- [x] B1 While a job runs: "Generating… (N queued) · Queue another · <cost>", the same live quote as when idle; one quote request shared by the button and the recorded `quotedCredits`
- [x] B2 Same treatment wherever a button stays clickable while running and drops its cost (list from a sweep of the other surfaces)
Proof:
- [x] V1 Unit and UI tests; `npm test`; `check:fast`
- [x] V2 Built app with a stand-in provider CLI (no credits): queue 3; leave and return mid-queue; close and reopen mid-queue; a forced failure; the button's cost while running, changing with model and resolution. Both scales
- [x] V3 Independent review of the diff (shared, stateful code)

## Review (2026-12-17)

**Root cause (Part 1).** Two writers of one file. Main added each finished picture to `suites/<id>.json`; the Image Suite page saved its own whole copy of the session 400 ms after any draft change and when it closed, and only learned of an entry from the answer to its own call. A page opened after a job was sent wrote its older list over main's. The picture stayed in `out/suite`, the entry was gone. Shown on the unfixed build: jobs four and five vanish after leaving the suite and returning (B1, B2), and the running job's receipt is wiped by the page's save (A5).

**Shared with Bug #47: yes.** The same save wiped receipts, and beyond that nothing fetched a suite picture without a click, a suite job never gave the queue its provider id, the restart resume skipped suite jobs (it needed a shot), and a failed job was dropped from History by the validator.

**Built**
- History is main's. The page saves only its draft and selection (`saveSuitePageState`), and is told every change (`suite:changed`). A session file that cannot be read is never written over.
- One job's life in `main/suite-generations.ts`: the entry id is chosen before sending; the receipt and the provider id are recorded the moment the provider accepts; the picture is saved and entered; a wait that runs out keeps the receipt; a failure stays in History with its reason. One `recheck` serves Fetch result, Fetch generations, the restart resume and a collector that asks every 10 s without a click. Fetched pictures are billed once.
- Nothing the provider accepted is sent again: a replayed request answers with its entry; Retry on the queue fetches instead; after a restart the queue's job re-makes a receipt that never reached History.
- History shows queued, generating, still rendering, failed (reason, Try again) and not sent (Retry), with counts in the header.
- Part 2: `GenButtonLabel` keeps the live price on every generate button that queues while running: "Generating… (2 queued) · Queue another ⛁4". Applied to Image Suite, the storyboard's Submit frame, the style frame, the character builder, the reference generator and the node view's image, edit, camera-grid and upscale nodes. The video buttons disable while running, so there is nothing to queue there. The price uses the same request as the recorded estimate (`suiteCostRequest`), and the same "About N credits" wording as idle.

**Found by two independent reviews and fixed (each has a test seen failing without its fix)**
- A picture made but not writable here became a "failed" entry whose Try again would pay twice. Now it keeps its receipt, marked paid, and is fetched later.
- A call that broke off after the provider accepted did the same. Now the receipt stays.
- History unwritable when a picture lands, or for a whole job: the entry or receipt is held in memory and written at the next ask; a fetched picture is not kept or billed until History takes it; the job ends as an error that keeps its queue row as the receipt's copy on disk.
- An old failure on an entry no longer hides a newer job the provider accepted.
- A finished job no longer overwrites an "Edit this image" setup; Try again pressed twice sends once; the receipt keeps the job's options (a fetch was priced with the model's defaults); a deleted entry is not put back.

**Left**
- `out/suite/Angle 12.png` in production `mvzku671-kpq0mz` is the picture already lost to this bug. It is on disk and not in History. Not restored: asked first.
- If History cannot be written while a job's own picture lands and Cascade is restarted before it can, the picture is fetched once more: a second file and a second Expenses line, no second charge at the provider.
- `jobs.json` (the queue) is written best-effort beside History; if neither can be written and Cascade restarts, an accepted job reads as not sent. Not changed (shared queue code).
- The Generations panel says "Done" for a suite job whose wait ran out; History says "Still rendering". History is right.
- Pending suite entries newer than 7 days are fetched, and billed once, at the first start of this build.

**Checks**
- Unfixed build, `node scripts/suite-queue-verify.mjs --app _verify-prefix --scale 1`: 4 pass, 15 fail, then the run stops (`tasks/screenshots/2026-12-17T15-38-50-317Z-suite-queue-1/unfixed-build-run.log`).
- Fixed build, same script: 26 of 26 at `--scale 1` and `--scale 1.5`. Screenshots in `tasks/screenshots/2026-12-17T16-53-40-132Z-suite-queue-1` and `…T16-54-16-335Z-suite-queue-1.5`.
- `image-resolution-verify.mjs` 10 of 10, `generation-log-verify.mjs` all pass, `pa-suites-verify.mjs` 51 of 51 (run on the build before the second review's fixes).
- `npm test` (app): 415 files passed, 2 skipped; 5642 tests passed, 15 skipped; exit 0. One earlier full run had a 30 s timeout in `test/model3d.test.ts` (untouched; passes alone 3 of 3).
- `core`: `npm run check:fast` exit 0 (8 old warnings), `npm test` 330 passed.
- With the protections out: 20 tests fail for the first set, 4 for the second review's.
- The project reviewer (`npm run review`) needs GAB_API_KEY/CASCADE_API_KEY, not set here; two subagent reviews were run instead.
- Not committed.

# Undo of a replaced reference picture: piped storyboard frames follow (2026-12-17)

Asked: fix the leftover from the follow-ups. Replacing a reference's picture re-makes the board copy of every shot piped from it; undo (and redo) changed the card but left that copy showing the other picture.

- [x] Reproduce in the built app first: pipe a reference into a shot, replace, undo → the frame's copy is still the replacing picture
- [x] After an undo or redo, re-make the board copy of each shot piped from a custom reference whose picture is another file than before (`pipedReferencePictureChanges` + the existing `handleExternalRefChanges`); no "External edit applied" line for it; the watcher follows the restored files
- [x] Unit test; built-app check extended (frame original byte-for-byte after replace, undo, redo), both scales; full suite

## Review (2026-12-17)

- Reproduced before the fix: `FAIL (6) Undo puts the earlier picture back on the piped storyboard frame too — {"originalIsNew":true,"jpegUnchanged":true}` (63 of 64).
- Fix: the undo and redo handlers note each custom reference's picture before the step, and afterwards re-make the frame of every shot piped from one whose picture is another file (`pipeline.pipedReferencePictureChanges`, then the same refresh an external edit gets, without its log line). The watcher is re-primed on the restored document.
- Scope: custom references only. Characters and products are left as they were: nothing re-makes their piped frames when their picture moves to a new file going forward, so doing it only on undo would change what a redo shows.
- After the fix: built-app check 64 of 64 at `--scale 1` and `--scale 1.5`; `npm test` 413 files passed, 2 skipped; 5578 tests passed, 15 skipped; exit 0.
- Checked on disk (the frame's original byte for byte, the served JPEG changing and returning). The on-screen refresh rides the existing `references:externalUpdate` message; it was not looked at separately.
- Not committed.

# Design references: follow-ups 1–3 (2026-12-17)

Asked: implement the three "change" recommendations.

- [x] 1 A picture that leaves a reference card goes to the project Trash. Found while reading: "Remove reference image" is dead code (`CustomRefSection`, `removeRefArtwork` have no caller). The live path with the same loss is **Replace this reference image**: the replaced picture goes to the session undo trash and is deleted for good at the next session. So: replaced picture → project Trash item ("picture"), Restore, undo/redo.
- [x] 2a Delete question asks main for the purge accounting (`referenceDeleteReasons`), names where; a failed check still asks.
- [x] 2b Icon (`referenceUsage`) also counts the definite uses: canvas placement, a shot still playing the clip, animatic timeline clips, a shared file, Story Bible bindings, the 720p copy of a used reference. Stale text, unknown fields and outside stores stay purge-only.
- [x] 3 Purge leaves cards with no picture alone (preview says how many); a reference whose file is missing is still purged.
- [x] Tests for each; fixtures table updated (icon column)
- [x] Independent review of the diff; its confirmed defects fixed, each with a test that fails without the fix
- [x] Built-app check extended, both scales; full suite

## Review (2026-12-17)

**Correction to the request as I wrote it.** Recommendation 1 named "Remove reference image". That button is dead code (`CustomRefSection`, `removeRefArtwork` have no caller). The loss I described is real on **Replace this reference image**, so that is where 1 was built. The dead code is left in place.

**Built**
- 1: a replaced picture becomes a Trash item of its own (`reason: "picture"`, `trashReplacedPicture`). Restore puts it back on the card when the card has no working picture, else brings it back as `<name>_dup`. Undo takes it out of the Trash, redo puts it back (`reconcileReferenceTrash`). A new picture never takes a file name the Trash holds (`reservedReferencePaths`).
- 2a: the delete question asks main (`production:referenceDeleteReasons`) and names up to four places; if the check fails it still asks and says it could not check.
- 2b: the icon also counts canvas placement, a shot playing the clip, animatic timeline clips, a file shared with a character, product, style or other reference, Story Bible bindings, and the 720p copy of a used reference. Purge-only stays: old stashed prompt text, deprecated prompt fields, legacy style text, moodboard notes, unknown fields, stores outside the project.
- 3: purge skips unused cards with no picture and says how many; a reference whose file is missing is still purged.

**Found by the independent review and fixed (each has a test that fails without the fix)**
- Empty Trash could delete `item.json` and leave a file that could not be deleted, unlisted. Files go first now, the document last.
- A step of the history that still named a path another file had taken could put that other file on the card (and, for a deleted reference, leave its real file without a record). Files that come back under another name are remembered for the session and every step is read through that.
- Replace, Restore, undo twice, redo twice left `<name>_dup` pointing at a missing file. A returning reference now takes its file from whichever item holds it.
- A card whose stored file was missing, given a picture under the same name in other letter case, had the new picture sent to the Trash as "the one it replaced". Only a file on disk before the write counts as replaced.
- The moodboard's in-use badge did not follow the new sources; replace did not tell other windows; the shared-file check compared paths exactly where the icon ignores case.

**Left, not introduced here**
- Undoing a replace does not put the earlier picture back on storyboard frames piped from that reference (replace refreshes them; undo never did the reverse).
- Undoing a replace leaves the replacing picture in `references/` without a record until redo; "Rescan folder" would adopt it as a new card.
- A picture that only an Image Suite session or a queued job still names is moved to the Trash on replace (it used to be deleted at the next session).
- Imports of new references do not avoid file names the Trash holds; the rename map covers the wrong-file case that caused.

**Checks**
- `npm test`: 413 files passed, 2 skipped; 5576 tests passed, 15 skipped; exit 0.
- `node scripts/ref-trash-verify.mjs --app _verify-build --scale 1` and `--scale 1.5`: 60 of 60 each. Screenshots in `tasks/screenshots/2026-12-17T07-58-40-404Z-ref-trash-1` and `…T07-59-19-281Z-ref-trash-1.5`.
- Not committed.

# Design references: filters, purge unused, project Trash (2026-12-16)

- [x] Item 2 Usage accounting for purge (`shared/reference-purge.ts`): the icon's verdict, plus a sweep of the whole project document (ids, canvas placement, tags, file paths, media ids), the Story Bible, 720p copies, and stores outside the document (Image Suite, 3D Suite, every job the queue holds). Anything found counts as used.
- [x] Item 2 Tests: one fixture per usage source
- [x] Item 4 Project Trash (`main/reference-trash.ts`): `trash/references/<item>/` with the record and its files; delete moves there; list, restore (safe rename), empty; missing file deletes cleanly; a failed save rolls the move back
- [x] Item 4 Undo/redo keeps the document and the Trash agreeing
- [x] Item 3 Purge: preview (count, size, list) from main, confirm purges only what was previewed and is still unused, one undo step
- [x] IPC channels, schemas, handlers
- [x] Item 1 Filters on the reference panel: media type and usage, composed; Unused is exactly "no in-use icon"
- [x] Items 3/4 Panel UI: Purge preview dialog, Trash button (count, size), Trash dialog (Restore, Empty Trash with confirmation)
- [x] Tests: purge and restore round trips, trash edge cases, filters, dialogs
- [x] Built-app check (`scripts/ref-trash-verify.mjs`) at `--scale 1` and `--scale 1.5`, screenshots; full suite
- [x] Independent review (subagent): findings fixed with tests, the rest reported

## Review (2026-12-16)

- **Filters.** Media type (All / Images / Videos) and Usage (All / Used / Unused) on the reference panel, composed. Used is read from the same call that draws a tile's in-use icon, so the two cannot disagree. View only: nothing is saved. The panel has no search to compose with.
- **Purge accounting** (`shared/reference-purge.ts`). A reference is unused only when none of these finds it:
  - the icon's own verdict (tags, attachments, node wiring, sequences, moodboard nodes and frames, style tagging, Magic's cast);
  - a sweep of every string and key in the project document: its id, `ref:<id>` on a canvas, `@[Name]` or an alias, its file's path (any case, inside a longer string, percent-encoded, or the bare filename), its file's media id;
  - the Story Bible's by-name bindings; a `_720p` copy of a reference in use;
  - outside the document: the Image Suite's session file, the 3D Suite's file, every job the queue still holds.
  - A store that can't be read stops the purge. One that can't be parsed is swept as text.
- **Trash.** `<project>/trash/references/<item>/` holds `item.json` (the record, when, why, where each file came from) and the files. On disk only: not in the project document, so a whole-document save can't drop it and Empty Trash is not an undo step.
- **Delete and purge** move files first, then scrub the document as delete always did, then save. A failed save moves the files back. Purge re-checks every id in main at the moment of purging and takes only ids the preview showed.
- **Restore.** File back to its old path, or `name (2).ext` when that is taken. Name made unique, missing category becomes Uncategorized. Connections and tags the delete removed are not put back.
- **Undo/redo.** An undo that brings a reference back takes its file out of the Trash; a redo puts it back in (a purge stays labelled a purge).
- **Review fixes** (all with tests):
  - Restore on an item whose record was live and had a file deleted the Trash copy. Now a Trash item is only cleared once none of its files is left in it; the picture returns as a reference of its own.
  - A rollback whose move back failed removed the item folder with the file in it. The item now stays listed and the error says so.
  - Undo of a delete after another file took the old name left the record on the wrong picture. The file now returns under a free name and the record follows.
  - An undo whose save fails puts the files back in the Trash.
  - Empty Trash, then Undo: the reference returns as a card with no file path.
  - The Image Suite's session was read through a loader that answers "empty" for a damaged file. It is now read raw, like the 3D Suite's.
  - Finished jobs can be retried with their references: all jobs are swept, not only running ones.
  - Path matching missed another letter case, paths inside longer strings, URLs, bare filenames.
  - Two references sharing one file, a Trash item id collision, a crafted `item.json` file name.
  - `setRefPurpose` and `moveReference` wrote the reference list their tile was drawn with: after a delete, an edit on an untouched tile wrote the deleted reference back. Both now read the current project.
  - A job finishing after a purge or restore copied its whole reference list over the current one. `rebaseProduction` now applies only the references the job added or changed (`applyReferenceDelta`).
  - Every Trash change is broadcast (`production:changed`) so a second window does not save the older list back.
- **Reported, not changed.**
  - The delete confirmation still warns from the icon only. A reference used only on the animatic timeline deletes without a question (recoverable from the Trash).
  - A citation in a stored take's prompt keeps a reference from purge after it is untagged in the live prompt.
  - An empty card (no picture) counts as unused and is purged.
  - Undo stays available after Empty Trash; it brings back the record, never the file.
  - "Remove reference image" (the picture off a card) still uses the session undo trash.
  - Not counted as uses: Mograph's and the refine loop's own copies, the generation log, chat history, exported XML.
- **Proposed.** Fold the document-level sources into `referenceUsage`, so icon, filter, delete warning and purge agree for everything in the project file. Only the stores outside the document would stay purge-only.
- **Evidence.** `npm test`: type-check clean, 413 files passed, 2 skipped (5544 tests). The two feature files: 164 passed. Built app: 48 of 48 at `--scale 1` and `--scale 1.5` (`tasks/screenshots/2026-12-17T03-19-17-087Z-ref-trash-1`, `…T03-19-49-710Z-ref-trash-1.5`).

# Save-as-reference: New category (#76), arrow keys through Design references (#77) (2026-12-16)

- [x] #76 Shared name rules (`shared/ref-categories.ts`), main `createReferenceCategory` (find-or-create, saved, broadcast), IPC channel + schema
- [x] #76 Save dialog: pinned "New category…" option, inline name entry (Enter/Create, Esc/Back), duplicate selects the existing one, failure keeps the dialog
- [x] #76 Every save-as-reference caller passes the creator (workspace flows, video still, Image Suite, 3D, Mograph)
- [x] #76 Tests: name rules, main find-or-create, dialog flows, end to end through the workspace
- [x] #77 Design references: Left/Right step through the references in display order (shared lightbox `onNavigate`, as the storyboard)
- [x] #77 Tests: order, collapsed category, video, text fields, storyboard unchanged
- [x] Built-app check (`scripts/ref-category-nav-verify.mjs`) at `--scale 1` and `--scale 1.5`, screenshots; full suite
- [x] Independent review (subagent): two findings fixed, the rest reported

## Review (2026-12-16)

- **#76 where the category is made.** Main finds or makes it (`createReferenceCategory`), saves and broadcasts, and answers with the saved project. Every save popup gets it: Design paste, storyboard and node view "Save as reference", a video's "Save this frame", Image Suite, 3D, Mograph.
- **#76 the workspace's own save.** The workspace saves whole documents, and its category list replaces the stored one. It takes the answered project before the popup allows Save, so the reference's save carries the new category.
- **#76 the popup.** "＋ New category…" is the first option of the dropdown, above a rule line. Choosing it swaps the dropdown for a name field with Create and Back. Enter creates, Esc or Back returns with the earlier pick. Save is off while the field is open.
- **#76 names.** Trimmed; empty or whitespace-only is refused; at most 80 characters. A name that exists in any letter case selects that category and says so.
- **#76 failure.** The error shows in the popup in its own words (Electron's "Error invoking remote method" wrapping removed). The typed names stay, and the save is still open.
- **#77.** The enlarged reference is held by the References section, not the tile. Order is read from the tiles on the page, so it is the display order and passes over a collapsed category, audio and cards with no picture. It stops at both ends, as the storyboard does.
- **Review fixes.**
  - Renaming a category wrote the list its panel was drawn with. A category made since (from the popup, or the page's own Add category) was deleted by it. `renameCategory` now reads the current project.
  - After stepping, Enter or Space went to the magnifier still focused behind the view and pulled the view back to the first reference. A tile's request to open is ignored while another reference is enlarged.
- **Found by the built-app check.** The popup focuses the name one frame after it opens. A late frame pulled focus out of the New category field. It now leaves focus alone when that field is open.
- **Changed next to the items.** `MediaLightbox` no longer acts on keys typed in a dialog over it, or in a dropdown. Before, Escape in the save popup over an enlarged video closed the video behind it.
- **Reported, not changed.**
  - The Design page's own "Add category" form still accepts a duplicate name.
  - Dropping a file straight onto a category panel has no popup, so no New category there.
  - The Design page has no filter or search; a collapsed category is the only "not shown" case.
  - Character-sheet and style-frame previews on the Design page do not step.
  - The storyboard's enlarged frame has the same Enter/Space quirk as the one fixed for references.
- **Evidence.** `npm test`: 411 files passed, 2 skipped; 5380 tests passed, 15 skipped. Built app: 43 of 43 at `--scale 1` and at `--scale 1.5`; screenshots in `tasks/screenshots/2026-12-17T01-52-19-197Z-ref-category-nav-1` and `…T01-53-32-460Z-ref-category-nav-1.5`.

# Node view: media colors (#35), resizable prompt nodes (#71), Frame output magnifier (#72) (2026-12-16)

- [x] #35 One palette for nodes and wires (`shared/graph/edge-style.ts`), the node rule (`shared/graph/node-media.ts`), `data-media` on every node view, CSS
- [x] #35 Tests: rule per kind, nodes and wires agree, rendered attribute follows the output type
- [x] #71 Prompt nodes take a saved size (`GraphLayout.sizes`), NodeResizer, text box fills and scrolls, one undo step per drag
- [x] #71 Tests: persistence, wrapping styles, resize interaction state
- [x] #72 Frame output: the shared magnifier button, opens the same large preview
- [x] #72 Tests: presence, click, empty state
- [x] Built-app check (`scripts/node-view-verify.mjs`) at `--scale 1` and `--scale 1.5`, screenshots; full suite
- [x] Independent review (subagent; `npm run review` has no API key here): two findings fixed, the rest reported

## Review (2026-12-16)

- **#35 rule.** A node wears the color of what it outputs: image blue `#3b82c4`, video purple `#a855f7`, anything else stays as it was.
  - Blue: Image, Edit image, Upscale, Camera grid, picture references.
  - Purple: Video, Edit video (Genjutsu included), In-betweener, video references.
  - Neutral: every prompt node, Style, Brand, audio references, an empty Frame output.
  - Frame output follows what is piped in. A generation node wears its type's color before its first take.
- **#35 wires.** Wires were blue and fuchsia `#d946ef`. Both now read one palette (`MEDIA_COLORS`), so the video wire is the node purple.
- **#71 storage.** `graphLayout.sizes[nodeId]`, the layout record Frame output and reference tiles already use. Only a size the user chose is saved, never a measured one.
- **#71 limits.** Minimum 300 wide and 240 tall (or the node's fixed parts plus a 64px text box, when that is more); maximum 1600 by 1600.
- **#71 undo.** Nothing is saved while the pointer is down; the release saves once with `forceStep`.
- **#72.** `NodeZoomButton` replaces six hand-written copies of the button and is what Frame output uses. No magnifier while nothing is piped in.
- **Review fixes.** The upper-right resize corner is not offered where a node's delete × sits on it. Frame output's data now counts as changed when only `previewRel` differs.
- **Reported, not changed.**
  - The first resize of any edge fixes both width and height (React Flow sets both), so the node stops growing with its text.
  - A saved height is not re-checked when a node's fixed parts grow later (a Style attached): the node body grows past its frame until the next resize.
  - Frame output's magnifier steps below a Draft bar; the video nodes' own magnifier does not.
- **Evidence.** `npm test`: 409 files, 5341 passed. Built app: 85/85 at `--scale 1` and `--scale 1.5`; screenshots in `tasks/screenshots/2026-12-17T00-53-06-238Z-node-view-1/` and `...00-54-58-619Z-node-view-1.5/`.

# Image Suite: Nano Banana 3 at 4K fails, 8K missing from the dropdown (2026-12-16)

- [x] Investigate the failed 4K job (8c8bc1ca) against Higgsfield's own records
- [x] Paid probe, approved by Chuck (up to 6 credits; 2 spent): the exact failed request sent again
- [x] 8K: the shared image form reads the resolution list from the model's schema
- [x] Tests (form, suite end to end, provider with the live schema); full suite
- [x] Follow-up, asked by Chuck: the other four image pickers read the model's tiers too
- [x] Follow-up, asked by Chuck: a failed job with no reason says so and suggests sending it again
- [x] Built-app check (`scripts/image-resolution-verify.mjs`, stand-in Higgsfield, no credits), at 100% and 150%

## Review (2026-12-16)

- **4K: not caused by Cascade's request.** Two suite jobs (72a69b95, 8c8bc1ca) failed 19 s and 9 s after they were
  made, same image (1344x756 PNG), same prompt, 4K. Higgsfield's record gives no reason. The same image and prompt
  completed at 2K a minute later, and a different 4K job completed six minutes later. The probe (6a4a3663) sent the
  failed request again, byte for byte the same image and the same parameters in Higgsfield's record: completed,
  5440x3060, 39 s. So the two failures were on Higgsfield's side at that moment. Why is not known.
- **8K: a fixed list.** `ImageGenForm` (Image Suite and the reference popup) offered 1k/2k/4k whatever the model
  listed. Higgsfield lists 1k/2k/4k/8k for Nano Banana 3, and the node graph already read that list. The form now
  reads it through the same helper (`imageResOptions`, moved to `components/resolution.ts`). A pick the newly chosen
  model does not offer moves to its closest tier once the model's options are known; main already clamps the same way.
- **One box for every image picker** (follow-up). `ImageResolutionSelect` (`components/production/`) is now the
  Resolution box of the image form (Image Suite, reference popup), the storyboard's production-wide picker, a style's
  frame (`ModelImageResolutionSelect`, which reads its own model's options and keeps the Auto option), the frame-edit
  popup and the character builder. `OpenArtBoardConfig.resolution` and a style's `resolution` are `string` now.
- **The box never changes the saved pick.** It shows the tier a pick is sent as (main puts a pick the model does not
  list on its closest tier, with the same `closestResolution`), so 8k on a model without it shows 4k and is 8k again
  back on Nano Banana 3. My first version wrote the closest tier back into the draft; I took that out before it
  shipped: the form is handed a schema without knowing which model it is for, and for one render after a model or
  session change it is the previous model's (see lessons).
- **Failure message** (follow-up). `jobFailureMessage` (every Higgsfield failure path) ends a failed job that has no
  reason with "Higgsfield gave no reason. Sending it again can go through." A cancelled job gets no such advice. The
  job's record is no longer pasted in as the reason; what the CLI printed beside it (stderr) still is. The Image
  Suite also showed Electron's "Error invoking remote method 'suite:generate': GenerationFailedError:" in front of
  every failure (seen in the built app); its four error sites now show the words alone.
- **Tests.** `suite-b4-ui` +6, `higgsfield-cli` +5 (the live `model get nano_banana_3` shape; the record of job
  8c8bc1ca), new `image-resolution-select` (10, with a guard that no renderer file lists image tiers of its own:
  12 such options before, 0 now). The first 8k tests were run once with the schema read taken out: 3 red.
  `npm test`: typecheck clean, 5305 passed, 0 failed, 15 skipped.
- **Built app** (`_verify-build`, throwaway profile, node.exe standing in for the Higgsfield CLI):
  `scripts/image-resolution-verify.mjs` passes 10/10 at `--scale 1` and at `--scale 1.5`. It reads each of the five
  boxes in the real UI, saves 8k on Storyboard, switches to a model without 8k and back, sends an 8k Generate from
  the suite (`generate create nano_banana_3 … --resolution 8k` in the stand-in's log) and fails a job with no reason.
- **Not done.** Nothing was sent to the real Higgsfield at 8k from these pickers (the node graph's 8k jobs of
  2026-12-16 show the vendor takes it). Chat's own picture tool (`main/image-maker.ts`) still knows only 1k and 2k.
  The node graph's image nodes show the closest stock tier, not the saved pick, while a model's options load.

# Animatic: several clips (takes) from one shot (2026-12-15; research first, build after approval)

Research, comparison, recommendation, data model and open decisions: `tasks/animatic-multi-take-spec.md`.
Recommended: "take segments" (ordinary clips with `shotId` + optional `pinned`), entry points on the clip
toolbar (Takes, T) and node/history take menus ("Add to animatic…"). Approved with every recommendation
(D1a, D2a, D3a, D4a, D5a).

- [x] Research: codebase surfaces + outside models; spec written
- [x] Approval + decisions D1–D5 (all recommended options)
- [x] P0 Export correctness for several sources per shot (naming, tween range, asset durations, warnings)
- [x] P1 Pinned clips (field, upkeep skip, media refs, renumber re-point, deletion guard); stable take numbers
- [x] P2 Take picker + Cut at playhead / Insert after / Swap / Pin; labels; "Add to animatic"; built-app check
- [x] P3 Refresh from Storyboard (Feature #21), segment-aware, preview + one undo step; built-app check
- [x] Independent review, full suite, Review section

## Review (2026-12-15)

- **Tests.**
  - New files: `animatic-multi-take-export` (14), `animatic-pinned-takes` (12), `take-numbers` (8),
    `animatic-take-ops` (15), `animatic-takes-ui` (6), `storyboard-refresh` (30), `storyboard-refresh-ui` (3).
  - P0, P1 and each review finding were red first. The refresh tests were written before the module existed.
    Taking out the intercut merge or the overlap hold-back fails 4 of them.
- **Updated tests.** A shot's segments are lettered once it has two. Strip tooltips gained take facts. The toolbar
  gained the Takes group and the Refresh button. The cycle readout shows T numbers. `takeNo` appears in deep
  equality checks.
- **Gates.** `npm test`: typecheck clean, 5244 passed, 0 failed, 15 skipped. One earlier full run had a load-flaky
  `generation-log` test, from the other workstream's commit f51ae69. It passes alone and did not recur.
- **Built app** (`_verify-build`, throwaway profile): `scripts/animatic-takes-verify.mjs` passes 22/22 with no
  renderer errors. Screenshots are in `tasks/screenshots/2026-12-16T03-14-04-221Z-animatic-takes/`. The checks cover:
  - take tiles and adding a take from the node graph
  - the picker, cut, roll, dissolve, delete and undo
  - the delete guard
  - the export (one file per take, EDL)
  - restart
  - Refresh from Storyboard after a reorder, a delete (archived board) and a new shot: preview, keep loose,
    apply, one undo/redo, "Up to date" again, and the package order
- **Independent review** (subagent; GAB_API_KEY absent). It found 5 planner bugs: removal through links, J-cut
  clamped to 0, linked pairs splitting, a re-add after removing a shot's last segment, and loose clips drifting
  apart. All 5 are fixed, with a test each. Its fuzz of 4,000 reorders went from 317 silent desyncs and 14 refused
  refreshes to 0 and 0. The seed refactor's output is byte-identical to HEAD.
- **Trade-offs**, see spec section 12:
  - No schema bump: take numbers are read-repaired, and a deleted newest take's number can be reused.
  - The picker lists video takes only.
  - A missing pinned take set to Keep stays listed on every refresh.
  - A rider that can't move stays where it is, and is listed.
- Not run: `npm run build` into `app/out`, which the running dev app uses.

# The five issues left from the Magic Sequence Prompt work (2026-12-15; "Please fix the remaining issues you found")

Found (code read):

- R1 References: `referenceUsage` walks shots only, so a reference used only in a sequence has no in-use badge and
  deletes without a warning. Same gap in main: `deleteReference` and `mapPromptStores` (rename, alias, dismiss)
  never touch sequence graphs, so a rename leaves `@[Old]` in sequence prompts and a delete leaves its chips and
  wires (a parked wire would even re-create the node on a switch).
- R2 `@[Shot NNNN]` typed into Scene References' Visuals reaches the vendor as literal text (no reference has
  that name; the provider leaves unknown chips alone).
- R3 A member frame whose file can't be read is skipped in main, but the renderer already numbered
  `<<<image_K>>>` with it, so every later framing number names the wrong image.
- R4 The Sequence node in Scene References runs the single-shot source line ("No source frame…"), since a
  sequence's graph has no shot frame.
- R5 `migrateBoardArtworkToJpeg` converts a PNG frame and moves it to `originals/` but repoints only
  `shot.artwork`; the image node's takes (`graphImageGens`, copied there earlier by `migrateGraphGenerations`), the
  history and the media registry keep the moved path, and the output pipe then puts the stale path back.

## Plan

- [x] R1 `referenceUsage` walks each sequence's graph doc (same rules as a shot, plus segment and parked prompts,
  wires and ids), reported as "used in <Sequence>"; `deleteReference` and `mapPromptStores` cover sequence
  graphs the same way (parked prompts, wires, ids too). Tests in reference-usage / ref-delete / ref-rename.
- [x] R2 In Scene References a member-frame chip in Visuals cites its upload, "Shot 0100 (reference image 1)",
  numbered as the frames upload; a member with no frame is its plain name. Pure helper + UI submission test.
- [x] R3 Main refuses a Scene submission when a member frame's file can't be read, naming the shots; nothing sent.
- [x] R4 Scene-mode Sequence node line: "Made from N scene frames and M references" (warn when there is nothing to
  animate), from a shared `sequenceSourceLine`.
- [x] R5 The PNG migration remaps every path in the shot that named the converted file, and the media registry;
  artwork and history in one pass (the history loop in productions.ts goes).
- [x] Full suite; side build; built-app check extended (source line, frame chip, missing frame, PNG frames after
  two loads) at 1 and 1.5; Review section.
- [x] R6 (found by the built-app check) The R3 refusal reached the workspace's error line, which sits behind an open
  canvas, and kept Electron's "Error invoking remote method …: Error: Error:" prefix: the person saw Generate do
  nothing. The step's error line now floats over an open canvas; the sequence Generate errors are cleaned.

## Review

- R1 `shared/reference-usage.ts`: each sequence's graph is walked like a shot (`noteDoc`), plus its segment and
  parked prompts, parked wires and ids; reported as "used in <Sequence>". `main/pipeline.ts`: `deleteReference`
  and `mapPromptStores` go over `promptHolders(p)` (shots + sequence graphs); `mapSequencePrompts` rewrites
  segment and parked prompts and, on delete, drops parked `ref:<id>` wires and ids.
- R2 `shared/ipc/shot-sequence.ts` `citeSequenceFrameTags`: in Scene References a `@[Shot NNNN]` chip in the
  Visuals becomes "Shot NNNN (reference image K)", K = that frame's upload position; a member with no frame is its
  plain name. The @ menu does not offer frames (they come in through their sockets), so such chips come from
  typing the bracket form, pasting, or a sequence seeded with them.
- R3 `main/sequence-magic.ts` `unreadableFramesRefusal`: main refuses a Scene submission when a member frame's
  file can't be read, naming the shots and files; nothing is sent.
- R4 `shared/video-inputs.ts` `sequenceSourceLine` + `NodeGraphModal` `sequenceSceneSourceLine`: "Made from N
  scene frames and M references", "No scene frames yet: made from …", or a warning when there is nothing to animate.
- R5 `main/pipeline.ts`: `migrateBoardArtworkToJpeg` converts the frame and every history PNG in one pass (each
  file once), archives each PNG in `originals/` under its JPEG's tag, and repoints everything in the shot that
  named it (`remapShotPaths`: takes on any node, the stored graph) and the media registry. `relocateBoardLayout`
  uses the same remap (an edit node's take of a moved flat frame went stale the same way). The history loop in
  `productions.ts` is gone. Real case: a project saved by an older version with its frame already in the image
  node; the one-time upgrade converted the frame, the take kept the moved PNG, and the output pipe put that dead
  path back on the frame.
- R6 `ProductionWorkspace.tsx`: `ErrorNotice overCanvas` (step 3's line, while a shot or sequence canvas is open)
  floats bottom centre over the canvas (`.prod-error.over-canvas`, z 95: over the canvas at 90, under the video
  dialog at 100); `runSequenceVideoGen` / `runSequenceEditVideoGen` use `errorWords` (now exported from
  `sequence-graph.tsx`).
- Tests (each failed with its fix taken out): `reference-usage.test.ts`, `ref-delete.test.ts`,
  `ref-rename.test.ts` (R1); `shot-sequence.test.ts` + `sequence-magic-ui.test.ts` (R2); `sequence-magic-writer.test.ts`
  (R3); `video-inputs.test.ts` + `sequence-magic-ui.test.ts` (R4); new `board-frame-migration.test.ts` through
  `loadProduction` (R5, 3 tests); `shot-sequence-ui.test.ts` renders the workspace, opens the sequence and presses
  Generate against a refusing main (R6; fails on placement and, separately, on the text).
- Built app: `scripts/sequence-magic-verify.mjs` now seeds shot 0100's frame as a PNG from an older version and
  checks the conversion (frame, take and registry on one JPEG; PNG in `originals/` under its tag), Dock and Gull
  marked in use in the canvas's References shelf, the source line, a typed `@[Shot 0200]` going out as "Shot 0200
  (reference image 2)", and a missing frame refused over the canvas with nothing sent.
- Evidence: see progress.md, "The five issues left from the Magic Sequence Prompt work".


# Magic Sequence Prompt / Scene References toggle on the sequence prompt node (2026-12-15; asked with a written spec, "Implement"; done, not committed)

Asked: a two-option toggle at the top of the sequence prompt node. Scene References = today's node, unchanged.
Magic Sequence Prompt = one written prompt for the whole sequence, scenes separated by timecodes, plus general
references (character sheets, places, props, style) and no per-scene frames. Choosing Magic asks how long the
sequence is; Regenerate asks again (prefilled). Switching never destroys the other mode's data; cancel and
failure never lose anything; over a model's known maximum length is warned, never shortened. Each mode submits
only its own prompt and references, with labels matching the upload order; history records the mode, length,
prompt and references.

Found (code read, 2026-12-15):

- The node is canvas type `sequenceprompt` over `vid0` of `seq.graph` (`NodeGraphModal.tsx` SequencePromptNodeView);
  its text is `vid0.prompt` with `@[Name]` chips whose wires (`in-ref-N` edges) are the attachment authority;
  scenes are `graphSequence.segments`, member frames are locked refs `seqframe:<shotId>` wired `in-frame-i`.
- `graphSequence` is rebuilt as `{ segments }` in three places (`normalizeShotSequences`,
  `removeShotsFromSequences`, `setSegments`), which would drop any new field.
- Submission (`sequence-graph.tsx runVideoGen` → `production:generateSequenceVideo`) sends refIds = member shots +
  `sequenceVideoInputIds` (which include the Visuals chips' ids) and the provider ALSO uploads the chips from the
  prompt text, so a Visuals chip is uploaded twice; the "Framing Reference <<<image_K>>>" K counts the chips
  first although frames upload first. Both are pre-existing defects in Scene mode's labels (fixed here, red/green).
- Main falls back to `seq.shotIds` when refIds is empty: a Magic run must never take that fallback.
- Magic Prompt writing exists for shots (`pipeline.ts generateMagicPrompts`, ChatClient.completeOnce); nothing
  writes a whole-sequence prompt. Model length limits are known per video model (`videoModelOptions`).

Decisions:

- D1 Storage: `graphSequence.mode` ("scenes" when absent), `graphSequence.magic` { targetSec, writtenAt, model },
  `graphSequence.parked` { scenes?, magic? } = the inactive mode's prompt text + its reference wires. The active
  mode's content is always vid0's prompt + wires, so chips, sockets and the @ menu are the existing machinery.
  A switch is one atomic graph update (park live, restore other); segments, frame wires and the generator →
  Frame Output wiring are untouched.
- D2 First entry into Magic starts its references from Scene mode's Visuals chips (copied, frames excluded).
- D3 Popup: Cancel changes nothing. Confirm shows Magic at once with "Writing…"; success replaces prompt + length;
  failure keeps the previous prompt and length and shows the error with "Try again". A switch with a prompt
  already written never asks. Regenerate opens the popup prefilled with the current length.
- D4 Length: "45", "45s", "1:30", "2m", "1m30s"; whole seconds; 1 s to 10:00.
- D5 Writer (main, injected completion): lines `[m:ss–m:ss]` from 0:00, contiguous, ending at the exact target;
  checked by a pure parser; one retry quoting the problems, else an error (nothing replaced). Chips limited to
  the wired general references.
- D6 The node shows a live timecode check, so a hand edit that breaks the timing is visible.
- D7 Over the selected video model's known maximum: warned in the popup and on the Sequence node, never shortened.
- D8 Magic submits the prompt and its chips only (references-only, no frames, no fallback); Scene mode submits as
  today minus the double upload, with K = the frame's real upload position. Run record { mode, targetSec,
  references } on the take and on the pending receipt.

## Plan

- [x] S1 `shared/sequence-magic.ts` (pure, tests first): length parse/format, timecode parse/check, mode switch
  (park/restore, first-entry copy), result apply (active or parked), Magic upload-order labels.
- [x] S2 Types + persistence: `SequenceGraphData` fields; keep them in normalize, remove-shots, setSegments;
  reconcile equality for the node and the Sequence generator.
- [x] S3 Main writer `main/sequence-magic.ts` + `production:writeSequenceMagicPrompt` (tests with a fake model).
- [x] S4 Main submission: Magic = references-only, no frame fallback, member-frame chips refused; Scene K fix and
  no double upload; run record on the take and the receipt (late landing too).
- [x] S5 Renderer: toggle header, Magic area (prompt, general references with upload labels, length, Regenerate,
  timecode check, writing/error state), length popup, Magic-mode canvas (no frame sockets/edges), Sequence
  node length + model-limit warnings, history caption.
- [x] S6 UI harness tests (default mode, popup, cancel, success, failure, regenerate, switch intact, payloads).
- [x] S7 Full suite; built-app check at 1 and 1.5 times with a stand-in model and Higgsfield CLI; reviewer;
  CONTEXT.md; Review section.

## Review (2026-12-15)

- Stored: the showing mode's prompt is the node itself (vid0's text + its `in-ref-N` wires); the other waits in
  `graphSequence.parked[mode]`; `graphSequence.mode` (absent = scenes) and `graphSequence.magic` { targetSec,
  writtenAt }. A switch is one patch; segments, frame wires (kept, only not drawn), the generator and its Frame
  Output wire are never touched. Each take records `sequence: { mode, targetSec?, references }` (late landings too),
  shown under its tile in the take history.
- Found by the built-app check (jsdom passed): after the length popup closed, the content box's rebuild put the
  caret back with `addRange` while nobody was in it; Chromium focused the box, which then held back the written
  prompt (stale text shown, and a blur would have written it back over the Magic prompt). Fixed at the root in
  `PromptContentEditor` (caret only into a box that holds focus) and in the node (`contentKey` takes the new text
  whole on a switch or a new write; `flushVideoDraft` commits unsaved typing before a switch or Regenerate).
  Tests: 3 in `sequence-magic-ui.test.ts` with focus inside the node, 1 in `prompt-content-editor.test.ts`; each
  failed with its fix taken out. Lesson added.
- Also changed: the timecode check reads the box's own text, so it follows typing before the box is left;
  the take-history caption wraps to two lines (the length was cut off at one).
- Scene References fixes (pre-existing, needed for "labels match upload order"): Visuals chips no longer uploaded
  twice; a frame's `<<<image_K>>>` is its real upload position; a member with no frame gets no framing reference.
  Latent fix: the videogen node's equality now compares its source line, sequence total and Magic flag.
- Seeding note (built-app script): PNG frames in `boards/` (or anywhere outside `boards/<shot>/`) are taken in on
  load (an `originals/` copy plus a JPEG) and the shot's `artwork`/take path is left pointing at the moved file.
  Real frames are already JPEGs in `boards/<shot>/`, so the script seeds that. (Fixed since: R5 in the entry above.)
- Evidence (final code, after the review fixes): `npm test` typecheck clean, 393 files, 5132 passed, 15 skipped;
  `scripts/sequence-magic-verify.mjs --app _verify-build` 63/63 at `--scale 1` and `--scale 1.5`, no renderer
  errors (folders since replaced by the follow-up run, see the entry above;
  `03a` is mid-write, `07` a failed Regenerate).
- Not run: the project reviewer (`npm run review` needs GAB_API_KEY/CASCADE_API_KEY, not set here); an
  independent subagent read the code instead. Its six findings, all fixed with tests (each new test failed with
  its fix taken out):
  1. Scene References refused a sequence whose only inputs were Visuals chips (no member frame yet), which sent
     before the toggle. `sceneSubmissionPlan`: frames, else the chips alone with no source frame, else refuse.
  2. A canvas closed and reopened mid-write lost the write: no "Writing…", a second write possible (the later one
     won), a failure dropped. The state now lives outside the canvas (`production/sequence-magic-writes.ts`,
     keyed by production and sequence), and main allows one write per sequence at a time
     (`claimSequenceMagicWrite`), which also covers a detached canvas window.
  3. Extra video nodes on a sequence canvas took Magic's length and flag; now only vid0 does.
  4. A sequence take upgraded from a draft lost its run record (`landDraftFinal`, `draftJobTarget`); it carries now.
  5. The chosen length showed only after a successful write. The node now says "Length 0:45 (being written)" /
     "(not written)", or "Length 0:20 · 0:15 being written / not written" beside a written one, and
     "Writing a 0:45 sequence prompt…". The Sequence node's clip length follows the written length, else the one
     being written or that failed, else the timeline total with no Magic warning (seen in the built app: mid-write
     it warned "Clip length 10 s; the Magic Sequence Prompt is timed for 0:07", the timeline total).
  6. A landing prompt rebuilt the reference wires from its own chips, unwiring one wired in during the write, and
     dropped vid0's plain `refIds`. Now its chips wire in text order, any other reference wired meanwhile stays
     (its chip shows at the end, as for any uncited wired reference), and `refIds` are kept, showing or parked.
- Found while proving 2 in the built app: the Anthropic stub's `delayMs` is per streamed event (7 per reply),
  not per reply; the script's slow writer uses 1 s (about 7 s in all).

# Generate Video from prompt references alone, with no source frame (2026-12-15; asked with a written spec, "Implement"; built, tested, proved in the built app at 1 and 1.5 times; not committed)

Asked: Generate Video must not need a separate source image when references are plugged into the prompt. References
go out in chip order and the prompt's labels match the upload order; nothing is promoted into a hidden source; a
model that truly needs a start frame is named before anything is sent; no source and no reference keeps today's
behaviour; a missing or broken reference never counts; classic (storyboard dialog) and node view agree.

Found (code read, 2026-12-15):

- The requirement lives in the providers, not the model: `generateVideoClip` in all three
  (`higgsfield-cli.ts:2862`, `openart.ts:1676`, `openart-cli.ts:788`) takes the wired source, else the shot's
  `artwork`, else throws "No source frame". Classic adds its own (`index.ts:5291` "Generate or import a frame for
  this shot first") and the board card's video button is off without a frame (`boards.tsx:647`).
- An unwired Source already means "the shot's frame" in node view (the node says "Source: shot frame"); that
  fallback is visible, so it stays. The new case is: nothing wired and no shot frame.
- References: node = `refIds` (gen-wire clips, legacy plain ids) then the prompt's `@[name]` chips;
  classic = the chips. `citePrompt` numbers labels from what was actually uploaded, so with no source the first
  reference is "reference image 1" by itself. The pinned `@[source]` tag would be mapped to "reference image 1"
  (`citeSourceTag`) and so name the first reference: it must be refused when there is no source.
- Real model limits: Higgsfield models with no image-reference array (Kling 3.0 start/end only, Veo 3 single
  `image`) would get the first reference in the start slot; OpenArt MCP forms with no reference array would bind
  it to `startFrame`; the OpenArt CLI only has one `--image` start frame. Each must refuse, naming itself.
- No provider path does text-to-video today (`todo-2026` / CONTEXT: "none makes video from text alone"), so "no
  source, no reference" keeps its existing refusal.
- Drift found on the way: the classic dialog reads and writes `shot.graphVideoPrompt`, which main strips once
  `graphVideoNodes` exists, so classic does not see vid0's prompt (or its reference chips) at all.

## Plan

- [x] S1 `shared/video-inputs.ts` (pure, tests first): the one rule both views use - source / references only /
  refusal (wired-but-empty Source, unsent wires, `@[source]` with nothing behind it, nothing to send) - and the
  node's source line.
- [x] S2 `providers/refs.ts`: `resolvePromptRefs` also names chips whose reference has no readable media;
  `assertReferenceInputs` refuses a references-only job with any of those, with none left, or with `@[source]`.
- [x] S3 `VideoGenOptions.withoutSource`; the three providers skip the source (never the shot's frame), then
  refuse model-by-model where a start frame is truly needed (Higgsfield: no image array or a required start
  slot; OpenArt MCP: chosen form has no reference array; OpenArt CLI: always). Tests per provider.
- [x] S4 Main: node and classic handlers ask S1, set `withoutSource`, keep the pinned receipt/run lines.
  `resolveGenRefIds` also names saved references that have no media. Source guards.
- [x] S5 Renderer: the node's source line; the board's video button works without a frame; the classic dialog
  reads/writes vid0's prompt, says when there is no frame, and holds Generate until a reference chip is in.
- [x] S6 Verify: typecheck, the touched suites, the full app suite, a built-app look at both views.

## Review (2026-12-15)

- Built as planned, plus one move: the classic dialog's prompt read/write is `classicVideoPromptText` /
  `classicVideoPromptPatch` in `shared/graph/render.ts` (pure), so the save → reopen path is unit-tested.
- Tests: `test/video-references-only.test.ts` (23: per provider - chip order and labels, the frame never sent,
  Seedance 2.5 reference mode, Kling 3.0 / Veo 3 / required start slot refused by name with no vendor call,
  `@[source]`, missing file, style-only, a reference the model can't take, an unchanged with-source run; the main
  handlers' order as text; save → reopen), `test/video-references-only-ui.test.ts` (7: dialog and board button),
  `test/video-inputs.test.ts` (8). With the providers' new path switched off, 15 of the 16 provider tests fail
  (the 16th is the with-source guard). `npm test`: typecheck clean, 390 files / 5062 tests pass.
- Built app (`scripts/refs-only-video-verify.mjs`, stand-in Higgsfield CLI, no credits): 35/35 at 1x and at 1.5x,
  no renderer errors. Screenshots: `tasks/screenshots/2026-12-15T21-59-18-928Z-refs-only-video-1`, `...-1.5`.
- Left as found (not in scope): a sequence still promotes its first image input to the source and falls back to
  the anchor shot's frame; classic ignores vid0's wired Source and gen-wire clips; a wired-but-empty Source on a
  shot that has a frame still uses the shot's frame; the classic dialog checks the display still while the provider
  reads `shot.artwork`; a chip naming nothing goes out as plain text when there is a source; the storyboard's error
  banner keeps Electron's "Error invoking remote method ..." prefix (every error there does); the dialog cannot
  tell a start-frame-only model before Generate is pressed (main refuses it then, before anything is sent).

# Seedance 2.5 at 480p is a draft: marked wherever it is seen, upgraded in place (2026-12-11; approved with "Proceed" the same day, decisions as written; built, proved in the built app at 1 and 1.5 times and once for real; not committed)

Asked: whenever Seedance 2.5 is generated through Higgsfield at 480p, Cascade sends it as a draft (no switch). The
draft is marked "480p Draft" with the days left wherever the take is seen, and "Upgrade" opens a panel with the
live prices: finalize the same take at 1080p (4K only if proven), or make a new take at another resolution. The
final takes the draft's place everywhere by itself; the draft stays in the take's history. No upgrade is ever paid
twice. Export warns about drafts.

Found (code read; free checks on the bundled Higgsfield program 1.2.3, 2026-12-11; nothing paid, nothing changed):

- Cascade holds an older, switched-off version of this. Nothing sends a draft today (`main/index.ts:5385` strips
  it). Its finalize sends only the model and `--draft-job-id`; 1.2.3 answers `Error: Missing required params:
  prompt`. Its replace (`replaceVideoGenTake`, `main/pipeline.ts:2718`) drops the take's select tag, media id and
  job id and puts the 480p file in the undo trash, which is emptied at the next start. Timeline clips are re-pointed
  only by the renderer, on steps 4 and 5. No check of the program's version. Not offered on sequence canvases.
- `generate get <draft> --json` has no expiry. It has `created_at`, and `params` with `draft`, `draft_job_id`,
  `width`, `height`, `resolution` and `medias[] = {role, data:{id, type, url}}` (the upload ids).
- A final's record has `params.draft_job_id`, in `generate list --video --json` too: Higgsfield itself says whether
  a draft has been sent for finalizing.
- The media flags take those upload ids (the cost check accepted them, with and without `--draft_job_id`).
- Prices, 5 s: draft 15 (30 for 10 s); finalize 1080p 80, 4K 140, 720p 80, 480p 80; plain 4K 140, 1080p 80, 720p
  35, 480p 15. The cost check does not look at the draft: a made-up id is priced at 80 as well. With the real id it
  takes the draft's own length whatever `--duration` says.
- `--draft true` with `--draft_job_id`: `Error: draft and draft_job_id are mutually exclusive`.
- `account transactions --json` rows: `created_at`, `credits`, `display_name`; no job id.

## Decisions (approved 2026-12-11)

- D1 The rule is in the provider, not in each screen: a Higgsfield CLI video whose model is Seedance 2.5 and whose
  resolution comes out as 480p is sent with `--draft true`. Classic, node, sequence, in-betweener and edit video
  are covered at once. The price shown uses the same rule.
- D2 What stays true goes on the take, in the production's file. What is under way (an upgrade being rendered) is
  read from the generation log (`receipt.target.replacesTake`) and the job ledger, as decided on 2026-12-10.
- D3 The final keeps the draft's identity: its place in the list, its select tag and its media id (the registry
  entry is pointed at the new file). The draft's file is kept, gets an id of its own and hangs under the final as
  a version.
- D4 The finalize request is built from a copy, made when the draft was sent, of the flags Cascade sent, with the
  upload ids Higgsfield recorded for that job. Nothing is read from the node's settings of the moment. A take that
  only has the old `draftJobId` is rebuilt from Higgsfield's record of the job.
- D5 Against paying twice: the button (its state comes from main), one upgrade per draft at a time in main, and
  before every paid finalize a look at Higgsfield's job list for a job made from this draft. A job found there is
  taken over and collected, never sent again.
- D6 Finalizing runs only on a Higgsfield program that says 1.2.3 or newer: the one in use when it does, else the
  one that comes with Cascade. Else Upgrade is off, with the reason. Never an older one from PATH.
- D7 The end of the window is Higgsfield's `created_at` plus 7 days (one constant). An expiry in Higgsfield's reply
  is used when one ever comes. Higgsfield's refusal at finalize time is the last word.
- D8 4K: proven first (answered). The resolutions a draft can be finalized at are a short proven list, each still
  checked per draft against the live options and a price. 4K joins only when the paid probe gives a real
  3840x2160 file; else 4K is under "Other resolutions" as a new take.
- D9 The old channel `upgradeDraftVideo`, the "Finalize 1080p" button and the "1080p" chip go.
- Paid, approved: about 155 credits for the 4K probe and about 95 for one draft with a reference picture upgraded
  to 1080p in the built app.

## Plan

- [x] S1 4K probe (paid, in two parts that can be picked up again): one 5 s draft from text, finalized at 4K, the
  file measured. The job list is read before anything is sent again.
- [x] S2 Shared types and `shared/draft.ts`, tests first: the countdown, the request builder, the index of drafts,
  versions under a take.
- [x] S3 Provider, tests first: draft at 480p by itself, none at 720p, the copy of what was sent, the finalize
  request with media, the version check, the look at the job list, the prices.
- [x] S4 Main: the channels, landing the final in the draft's place, lineage both ways, restore, one at a time,
  the node named in the job ledger.
- [x] S5 Screens: "480p Draft" in the four resolution lists and the price; the mark on every surface; the panel;
  versions in the take history.
- [x] S6 Export: the warning with "Upgrade all"; the same list in the plan, the manifest and the agent's tool.
- [x] S7 Proof: `npm test` in app, core checks, `scripts/draft-upgrade-verify.mjs` on a side build at 1 and 1.5
  times with screenshots, the paid live check, the fresh-eyes review, `CONTEXT.md`, Review here, `progress.md`.

## Review (2026-12-11)

What is built
- The rule (D1): `applyDraftRule` in `providers/higgsfield-cli.ts`. Seedance 2.5 at 480p is sent with `--draft
  true` from every surface; a `draft` or `draft_job_id` the caller passes is dropped; the price asked uses the same
  rule. The option form never lists the two fields (`ModelOptionsForm.tsx`). The four resolution lists read "480p
  Draft" (`resolutionLabel`).
- On the take (`shared/ipc/graph.ts`, `GraphGenItem`): `draft` (`TakeDraft`: provider, job id, `createdAt`,
  `completedAt`, `expiresAt`, `submitted` = model, the flags as sent, the media flags with Higgsfield's upload ids,
  `credits` estimated and actual, `replacedBy`), `fromDraft` on a final, `size`, `versions`. No schema version
  raised: all optional.
- Pure rules in `shared/draft.ts` (countdown, expiry, request builder, the index of drafts, what an export carries).
- Provider: `generateFromDraft`, `draftUpgradeOptions`, `findUpgradeJob`, `upgradeRunner` (the CLI gate).
- Main: `production:draftUpgradeOptions`, `production:upgradeDraft`, `production:restoreTakeVersion`;
  `pipeline.landDraftFinal`, `swapTakeVersion`, `draftByJob`. The old `upgradeDraftVideo`, "Finalize 1080p" and the
  "1080p" chip are gone (D9).
- Screens: `production/draft-ui.tsx` (provider, mark, panel, "Original 480p draft" line, Upgrade all), placed on the
  storyboard card, video, edit-video and output nodes, take strip, take history, large preview, in-betweener,
  timeline strips, animatic monitor; the export dialog in `production/assembly.tsx`.

The request that finalizes (proven live)
- `generate create seedance_2_5 <the draft's own flags, --draft removed, --resolution <final>> --draft_job_id
  <draft job> <the draft's media flags with upload ids>`, then `generate wait <job>`. As sent in the live check:
  `--prompt … --mode omni_reference --duration 5 --resolution 1080p --aspect_ratio 16:9 --draft_job_id 28d06dde-…
  --image-references bc4fc458-…`.

4K (D8): proven, so it is offered as an upgrade
- Paid probe: draft `af5b88bf-4bba-4756-99ab-934536c924b8` finalized at 4k as `2a280123-a967-4ec5-849d-14a164f4cc24`:
  3840x2160 by ffprobe, 140 credits (`tasks/screenshots/2026-12-11-draft-4k-probe/draft-vs-4k.png`). Still offered
  per draft only when the live options list 4k and the vendor prices it.

Expiry (D7)
- Higgsfield returns no expiry (`generate get`, read 2026-12-11). `expiresAt` = its `created_at` + 7 days
  (`DRAFT_UPGRADE_WINDOW_MS`); an expiry field is used if one ever comes. An end that cannot be read counts as
  ended, in main and on screen alike (`draftExpired`).

Evidence
- `npm test` in app (typecheck, then the whole suite), final code: 4999 passed, 15 skipped, 383 files, none failed.
  After it one guard was added in the provider (`isDraftCapableModel` in `recheckPendingVideo`): typecheck exit 0,
  `higgsfield-cli.test.ts` 128 passed.
- Core: `npm run check:fast` 0 errors (8 warnings, none new); `npm test` 330 passed.
- Built app, stand-in vendor, no credits, `node scripts/draft-upgrade-verify.mjs --app _verify-build`: 83 of 83
  at `--scale 1` (`tasks/screenshots/2026-12-12T01-52-47-671Z-draft-upgrade-1`) and 83 of 83 at `--scale 1.5`
  (`tasks/screenshots/2026-12-12T01-56-58-830Z-draft-upgrade-1.5`), both on the final build, "No renderer errors
  logged." Run without `--app` it starts the older build in `app/out` and every mark check fails (it now warns). It
  walks: the marks and the three forms of the countdown, changing with the app left open; "Checking cost…" with
  the button off; the classic dialog's "480p Draft", its price and `--draft true` in what was sent; timeline chips
  and the monitor; the export dialog (3 open, 2 expired, "Upgrade all to 1080p · 240 credits"), the manifest's
  warning, the exported clip byte for byte; the panel's lines and prices; two clicks, one job; the request built
  from the kept copy; a restart while it renders; the final in the same slot with select tag, output wire, timeline
  clip and trims; "Original 480p draft" with View and Restore, and back for free; marks in the node graph; a lost
  answer found in the vendor's list and collected (4K); an expired draft gives only a new take; CLI 1.1.25 refused
  with the reason.
- Paid, real account, built app (`scripts/draft-upgrade-live.mjs`, 95 credits: 1597.5 -> 1582.5 -> 1502.5): draft
  `28d06dde-8466-428b-adcb-8770bd1266f1` with one reference picture, 854x480, 15 credits quoted and taken; final
  `eb24defc-0e7c-4cdc-8302-9fac35913900`, 1920x1080, 80 quoted and taken; lineage both ways in the saved file; the
  final kept the draft's media id; Higgsfield holds one upgrade job; the panel's live lines read 1080p 80, 4K 140,
  720p new take 35; frames at 0.5, 2.5 and 4.5 s are the same shot
  (`tasks/screenshots/2026-12-12T00-54-55-873Z-draft-live/`, `compare-draft-left-final-right.png`). The script
  printed one FAIL: its own check read `videoPath`, which a classic generation does not keep; the check now reads
  the output node's selected take. Not run again (it would start the real account's app for nothing new).

Fresh-eyes review (independent read-only agent; the reviewer CLI has no `GAB_API_KEY` here) and what came of it
- Fixed, each with a test: "Fetch generations" took the kept draft's file for an unrecorded clip and added it as
  a take (`refreshShotVideos`); deleting an upgraded take left the kept draft's file behind; a final did not take
  its draft's place when the shot's files had been renamed meanwhile (a reorder), or when the upgrade was added
  from Higgsfield's list (now found by job, `draftByJob`; the record's `params.draft` / `params.draft_job_id`
  say what a found job is); the message said "took the draft's place" whatever happened; a take recorded under
  "auto" could not be upgraded (the kept request's model comes first); the export warning missed in-between
  blocks' drafts and counted selects the export does not carry; `production:upgradeDraft` took any mode and any
  resolution (now only what the panel offers; nothing is rounded to the nearest); the look in the job list, the
  wait and the job's record went through the CLI in use, not the gated one; an unreadable end read "not expired"
  in main and "expired" on screen; a draft whose record could not be read counted its days from the landing, not
  from when it was sent; "DraftUpgradeBlockedError:" showed in front of a message; stale comments.
- Of these tests, the first four were seen to fail before the fix. The others were written before their fix but
  run only after it.

Limits, and not done
- What Higgsfield answers for an expired draft cannot be seen before 2026-12-18. Until then expiry is Cascade's own
  count; a refusal at finalize time is shown word for word and the draft is left as it is, but it does not yet
  set the take to "expired" (matching unknown words risks taking "session expired" for it).
- A draft made with start and end frames or as a video edit has not been finalized for real (the live check used
  one reference picture, the probe text only).
- A stitched in-betweener clip is a copy made from the block takes: after a block's upgrade it shows the draft
  until stitched again (the message says so; exports use the blocks' own clips). It carries no mark.
- No mark on a reference made from a draft ("Save as reference" copies the file; the copy is not a take). The take
  strip's mark is a small "D" dot; a timeline strip under 72 px wide shows none.
- "Upgrade all" upgrades to 1080p only.
- The classic video dialog lists 480p, 720p and 1080p although Higgsfield lists 4k (as before this work).
- The installed app was not tried, only the side build. Cascade in development must be restarted. Not committed.

# A generation that outlives its wait can always be fetched; Refresh stops moving pictures between nodes (2026-12-10; approved with "Proceed" the same day, decisions as written; Steps 1 to 4 built and proved in the built app at 1 and 1.5 times; Step 5 and the paid live check not done; not committed)

Asked: long generations on Higgsfield or OpenArt are finicky. More generations were queued rather than waited for,
and the first ones, finished on the website, can no longer be fetched in the node. Wanted: a more robust generation
history, so a finished generation can always be fetched; "Fetch videos" renamed and applied to images too; a look at
"Refresh Storyboard Images", which put another node's result into the main image generation node, and at how the
frame's primary output is stored. Research and a plan only; no code until approved.

Found (code read; this computer's productions, `jobs.json` and `main.log` read; Higgsfield's job list read with its
CLI. No generation was made and nothing was changed):

1. Why a finished generation cannot be fetched
- A shot has one receipt for a picture job and one for a video job (`pendingImageGen`, `pendingVideoGen`,
  `shared/ipc/production.ts:269`). A job leaves its receipt there when its wait runs out (150 s for a picture, 20
  minutes for a video: `providers/higgsfield-cli.ts:184`, `openart-cli.ts:100`) or when the wait breaks.
- The next job on that shot takes the place when it is sent (`higgsfield-cli.ts:2416`), and any job on that shot that
  finishes empties it (`:2437`, `supersededPending`; on disk through `pendingImageSink`, `main/index.ts:3597`). The
  same lines are in all three providers, for pictures and videos (`openart.ts:1516`, `:1938`; `openart-cli.ts:613`,
  `:846`). It is written down as intended: "Cleared when a fresh generation supersedes it".
- Picture jobs on one shot run one at a time (`jobTargetKey`, `shared/ipc/jobs.ts:233`). So "generate, then generate
  again without waiting" goes: the second waits in the queue until the first one's 150 s are over, is then sent, and
  takes the first one's receipt. The first can no longer be fetched from anywhere in Cascade.
- Nothing else keeps the provider's job id: the queue keeps it only on rows that are unfinished or failed, until
  Dismiss (`main/jobs.ts:213`); a take (`GraphGenItem`) has none; the submission log is Dev Mode only and has none.
- On this computer the lost jobs themselves could not be found, which is the problem: no production holds a receipt
  and `jobs.json` is empty. Higgsfield lists 27 finished video jobs since 2026-12-09 15:00 UTC; 4521_IMMI Rolltek
  recorded 26 takes in that time. The odd one may be the lost one or a take deleted since; with no job id on a take
  it cannot be told. Two picture jobs of this morning ("A cyberpunk cityscape...", 13:29 UTC finished, 13:34 UTC
  still running at 13:54) are in no file of this computer's Cascade: another computer, or the website.

2. Fetch today
- "⤓ Fetch" shows on the one node the shot's one receipt names (`NodeGraphModal.tsx:1115`). "Fetch videos" covers
  videos only, plus clips on disk that were never recorded (`main/index.ts:4101`). Pictures have no "fetch all";
  style frames and Image Suite entries each have their own.
- Queue "Retry" on a failed row that the provider had already accepted sends it again, which is paid again: only
  rows marked interrupted are refused (`main/index.ts:6192`), and a wait that ran out is marked failed.
- `higgsfield generate list --image|--video --size N --json` gives id, status, created_at, job_type, the prompt and
  the result URL (tried, read-only). Whether OpenArt can list jobs is not known: Cascade only uses its `creation
  get/wait`, its CLI is not on this computer's PATH, and this session is not signed in to OpenArt.

3. Refresh Storyboard Images (`refreshBoardLinks`, `main/pipeline.ts:3817`)
- It reads an empty `shot.artwork` as "this frame is missing". That field is empty by design whenever a node or a
  clip feeds the output (`shared/selected-output.ts:1`, `setShotSelectedOutput`): in IMMI on 18 of the 19 shots that
  have stills. For such a shot it takes the newest still of all the shot's still nodes (image node, every edit
  node, old history) and records it as a new, selected take on the image node, model "refresh" (`:3882`-`:3908`).
  That is the reported behaviour. It also changes the image node's selected take, which is what a video node or an
  in-betweener wired to the image node will use next.
- Seen here: 4369_Co-Mo Connect Santa 2026 has such a take on 10 shots, and on 9 it is the picture of one of that
  shot's edit nodes (8 from one pass, 2026-10-31 19:24 UTC). 4398_Cedar 50th Anniversary: 12 shots, 6 of them an
  edit node's picture.
- A take whose file is gone is pointed at the newest file in the shot's folder, whichever node made it, `originals/`
  included (`fix`, `:3841`). The take's own path is overwritten. IMMI shot 1300: seven takes on the image node and
  two edit nodes all show edit3's picture of 2026-11-10. 12 takes on 4 shots in IMMI, 28 in the productions here;
  the take's own file is still on disk for 2 of the 28.
- The same function runs when a production is registered from a folder (`main/productions.ts:1369`), where taking
  in the frames found on disk is right, because no takes are recorded yet.
- Every generated file has a tag of its own in its name (`shot-<number>-<time><random>.jpg`, `pipeline.ts:2232`), so
  a moved or renumbered file can be found again exactly. Nothing uses this.
- How the primary output is stored is sound and stays: the frame shows what the output wire points at, and that
  node's selected take (`resolveShotDisplay`). `artwork` is a copy kept for a reference wired to the output and for
  old productions. The fault is that Refresh reads the copy as the truth.

## Decisions (mine; change any when approving)

- D1 Receipts move out of the shot into a generation log per production, kept by main in its own file
  (`<userData>/generations/<productionId>.json`): one row per job a provider accepted, written the moment the
  provider returns the id, never replaced by another job. A row holds what a receipt holds today (job id, model,
  prompt, the settings that were billed, the hashes of what was uploaded), where the result belongs (shot, and the
  node, block, sequence or style), and its state: rendering, landed (with the file), failed (the provider's word),
  stopped by the user. Landed rows stay: that is the history. Not chosen: a list of receipts on the shot. It is the
  smaller change, but a job's save copies its own in-memory copy of the shot over the disk (`applyJobShotChanges`),
  so two jobs on one shot would still drop each other's rows, and receipts in the document ride undo and
  whole-document saves.
- D2 A take records the job it came from (`GraphGenItem.jobId`). Then Cascade can tell which of the provider's jobs
  have landed, and can download a take again when its file is gone.
- D3 Cascade collects late results by itself: main asks the provider about every row still rendering (often at
  first, then every minute, then every five), and lands the result on the node that asked. Fetch stays as "check
  now". The wait of a job stays as it is; when it runs out the queue says "Rendering at Higgsfield", not "Failed",
  and the next job on that frame may start.
- D4 A late result joins its node's takes. It becomes the selected take only if nothing newer was asked of that node
  since; otherwise the selection stays and the node shows that a take arrived. (A take that selects itself while
  you work changes what the nodes wired after it use.)
- D5 The button becomes "Fetch generations (N)": every row still rendering in this production (frames, edits,
  upscales, camera grids, videos, in-betweens, sequences, style frames), then the files on disk that were never
  recorded. A node with rows shows "⤓ Fetch (N)" and lists them (prompt, model, when, state) with Check now and
  Stop tracking.
- D6 Refresh Storyboard Images never makes a take, never points a take at another picture, never changes a
  selection or the output wire. A take whose file is gone: found by its tag elsewhere in the production's board
  folders, it is linked again; else downloaded again from the provider when the take has a job id; else marked
  "file missing" on its tile, path unchanged. Frames on disk that belong to no take are counted in the report, not
  attached. Registering a production from a folder keeps today's adoption, for shots with no stills recorded.
- D7 "Find lost generations" (Higgsfield first; OpenArt after its listing is tried): the provider's recent finished
  jobs that the log does not know, with picture, prompt and time; pick one and add it to a node of the open shot.
  This is the way back to jobs lost before this change, to a job whose send got no answer, and to website jobs.
  Adding one records its cost in Expenses, since it was never counted.
- D8 Earlier damage is repaired only when asked (a list first, in Repair Frame Links): "refresh" takes on an image
  node that are another node's picture are removed; takes pointing at another take's picture are linked to their own
  file where it is still on disk, else marked "file missing".
- Not proposed: sending a job and returning at once with no wait at all. It would leave one way for results to land,
  but batches, the agent's tools, draft finalize and sequences all wait for the result today.

## Plan

Step 1: Refresh stops moving pictures between nodes (small, on its own)
- [x] R1 `refreshBoardLinks` split in two: `adoptBoardFrames` (today's behaviour, for registering from a folder, only
  for shots with no recorded stills) and the new Refresh of D6. `artwork` is no longer read as a signal.
- [x] R2 Relink by tag across the production's board folders; "file missing" on the media registry entry and on the
  take's tile (storyboard history and node); the report line says what was linked, written again from its
  original, left missing. (Downloading a missing take again from the provider needs the take's job id: see G4.)
- [x] R3 Tests: a shot fed by a video node with an edit take newer than the image take: Refresh changes nothing; a
  file moved to a renumbered folder is linked again by its tag; a file that is gone is marked, its path kept; two
  clicks equal one; registering from a folder still adopts. Each new test is run once with its protection out.
  (`test/refresh-board-links.test.ts`, 20 tests; 8 fail with the protections out. `test/gen-history-strip.test.ts`.)
- Found on the way and fixed: an upscale take's path was in neither `shotMediaRefs` nor `mapShotMediaPaths`, so a
  renumber moved its file and left the take pointing at the old place.

Step 2: the generation log, and Fetch for everything
- [x] G1 The log store (main only): read once and kept in memory, written whole on every change through a temp file;
  only "no such file" means empty, any other read error refuses new jobs for that production before anything is paid.
  (`main/generation-log.ts`, `test/generation-log.test.ts`.)
- [x] G2 All three providers write a row at submit and change only their own row afterwards: picture, edit, upscale,
  camera grid, video, edit video, draft finalize, in-between, sequence. The in-memory `shot.pending...` writes and
  the "supersede" clears are gone, with the runner's copy of them. Not as planned: a style frame keeps its one
  receipt on the style (a style has one frame and no takes, so nothing can overwrite it); "Fetch generations"
  counts and fetches it.
- [x] G3 The recheck handlers and "discard" work on rows, not on the shot's field. Receipts older versions kept on a
  shot become rows the first time the production's rows are asked for. Not as planned: no schema version was
  raised (the move is by content: a shot that still has the field), and the undo history's special case for
  receipts stays, because old undo steps can still hold them.
- [x] G4 Takes get `jobId` at every place a take is recorded (direct and fetched).
- [x] G5 Renderer: rows arrive as a snapshot plus a change event (as the queue's jobs do); storyboard badges, node
  "⤓ Fetch (N)" with its list, sequence and in-between blocks read rows instead of the shot's field.
- [x] G6 "Fetch generations (N)" replaces "Fetch videos" (D5). Image Suite pictures still rendering are fetched by
  it and named in its summary line; they are not in the number on the button (the suite's list is not held by the
  storyboard).
- [x] G7 Queue: a job the provider accepted and has not called failed offers Fetch and Stop tracking, never Retry
  (main refuses the retry as well); "Stop tracking" keeps the row in the log as stopped.
- [x] G8 Tests (`test/generations.test.ts`, 109): A is sent and outlives its wait, B is sent on the same node and
  lands, A finishes later and is fetched to the same node; the same over a restart; two nodes of one shot; a job
  that fails before it is sent leaves the other rows; the provider says failed; a download that fails keeps the
  row; a log that cannot be read. Built app with a stand-in vendor: `scripts/generation-log-verify.mjs`, 33 of 33
  at `--scale 1` and at `--scale 1.5`.

Step 3: Cascade collects late results itself
- [x] C1 The collector in main (D3): one check at a time per provider, stops for a row after 7 days (the row stays,
  Fetch still works). Lands through the same code as Fetch; bills once, the "billed" mark written on the row
  before the cost entry. Not as planned: a check has no abort signal of its own (the providers' recheck takes
  none); each is bounded by the provider's own time limit for that call.
- [x] C2 The selection rule of D4, and the "a take arrived" mark on the node and the storyboard card.
- [x] C3 Queue wording: a wait that ran out reads "Rendering at <provider>"; the header button shows no warning dot
  for it.
- [x] C4 Tests: a late result lands with no click, also after a restart and with the node graph closed (tests and
  the built app); two late results on one node keep their order. A crash in the middle of a download leaves the
  row rendering, and the next check lands it once: the row says landed and billed in the same write as the save.

Step 4: Find lost generations
- [x] L1 Higgsfield: `generate list` read and matched against the log by id; the dialog of D7 in the node graph's
  header; adding to a node goes through the landing code with a row made for it. OpenArt: its CLI has
  `creation list`, but it is not signed in on this computer, so its reply could not be read and no reader was
  written from guesswork; the dialog says Cascade cannot read OpenArt's list yet.
- [x] L2 Tests against a fixture of the live list (`test/lost-generations.test.ts`, `-modal.test.ts`), and one real
  run in the built app that added a finished picture of 2026-12-09 to a node of a throwaway project (nothing
  generated, credits the same before and after). Details in the Review.

Step 5 (only if wanted): repair earlier damage (D8)
- [ ] X1 The scan and its list in Repair Frame Links; apply on confirmation; nothing is deleted from disk.

Needs your word before it is run: one live check of Steps 2 and 3 on Higgsfield with the cheapest picture model and
a shortened wait (two pictures), since a slow job cannot be ordered up.

## Review (2026-12-11)

What is built
- Main: `generation-log.ts` (the file per production), `generations.ts` (land, fetch, collect, stop, track, download
  again), `lost-generations.ts` (the provider's list against the log, previews) are new. `pipeline.ts` (takes merge
  instead of replace when a job saves; Refresh rules; `restoreTakeFile`), `index.ts` (handlers, billing of a fetched
  result, "Fetch generations"), the three providers (`listRecentJobs` on the Higgsfield CLI; a receipt per job).
- Renderer: `production/generation-rows.tsx` and `graph/lost-generations-modal.tsx` are new. `NodeGraphModal.tsx`
  ("⤓ Fetch (N)" with its list, the new-take mark, the header button), `ProductionWorkspace.tsx`, `boards.tsx`,
  `QueuePanel.tsx`, `queue-format.ts`, `useQueueButton.ts`, `sequence-graph.tsx`, `TweenTimelineModal.tsx`,
  `styles.css`.
- Nine channels in the contract (`production:fetchGenerations`, `recheckGeneration`, `stopGeneration`,
  `acknowledgeGeneration`, `generationsSnapshot`, `generationsChanged`, `lostGenerations`, `lostGenerationThumb`,
  `addLostGeneration`), each typed on `CascadeApi` and handled in main.

Evidence
- `npx tsc --noEmit -p tsconfig.json`: exit 0.
- `npx vitest run` (whole suite, final code but for one CSS rule): 4894 passed, 15 skipped, 380 files, none failed.
  After the CSS rule: the 11 test files that read `styles.css` and three graph files, 110 passed.
- The files of this work: `generations.test.ts` 108, `job-take-merge.test.ts` 50, `lost-generations.test.ts` 40,
  `generation-log.test.ts` 34, `refresh-board-links.test.ts` 21, `recheck-refresh-guards.test.ts` 14,
  `lost-generations-modal.test.ts` 13, `queue-still-rendering.test.ts` 10.
- The protections of the service (`generations.ts`), of the previews and of download-again were taken out one at
  a time and a test seen to fail for each. One had no test (a row that already says billed is not billed again);
  the test was added and fails without the guard.
- Built app, stand-in vendor, `scripts/generation-log-verify.mjs`: 34 of 34 at `--scale 1`
  (`tasks/screenshots/2026-12-11T05-11-56-619Z-generation-log-1`) and at `--scale 1.5`
  (`...05-13-13-641Z-generation-log-1.5`), "No renderer errors logged." both times. It walks: job 1 outlives its
  wait (card and node say so, the queue says "Rendering at Higgsfield" with Fetch and Stop tracking, no Retry);
  job 2 on the same node lands and is selected, job 1's row stays; job 1 is collected with no click, is a take,
  is not selected, costs once; job 3 is fetched by hand; job 4 lands after a restart; a job made outside Cascade
  is found and added; a take whose file was deleted is downloaded again by Refresh; the vendor saw five jobs.
- `scripts/frame-video-verify.mjs` (the older proof of a video's own wait): 7 of 7, twice, no errors.
- Real account, built app, throwaway profile and project (2026-12-11, script kept out of the repo): the dialog
  listed 48 generations of the signed-in Higgsfield account (11 pictures, 37 videos), all 48 previews shown;
  picture `7db15110...` of 2026-12-09 was added to the image node: a 2.9 MB file in the project, a take with its
  job id, the row "found, landed, billed", one entry in Expenses (2 credits, the price Higgsfield names for it).
  Credits 1847.5 before and after; the five newest jobs at Higgsfield the same five. Screenshots:
  `tasks/screenshots/2026-12-11T05-09-02-225Z-lost-generations-live`.

Found on the way and fixed
- The new header button pushed the node graph's Close out of the header in a window about 1080 wide. The header now
  wraps. The proof has a check for it, which failed on the build without the fix ("Find lost generations" and
  "Close" outside).
- The queue's header button showed its warning dot for a job that is only still rendering.
- A video's own wait showed no badge on the card after the receipt left the shot ("video rendering" is back).
- Old, not from this work: hovering a card's video and leaving at once logged "play() was interrupted" (seen once
  in four runs of the older proof); the rejected promise is now caught. The upscale renumber bug of Step 1.

Not as planned, and limits
- A style frame keeps its receipt on the style. No schema version raised. The undo history's receipt case stays.
- A check by the collector or by Fetch cannot be aborted half way.
- A camera-grid sheet that arrives after a newer sheet was made is kept as a file, not shown.
- Image Suite pictures are fetched by "Fetch generations" but are not in its number.
- OpenArt has no list in the dialog. Its CLI has `creation list`; it is signed out on this computer, so the reply
  could not be read. The OpenArt MCP's listing was not looked at.
- Higgsfield's list reaches only as far back as Higgsfield gives it: asked for 40 of each kind on this account it
  gave 11 pictures and 38 videos, the oldest of 2026-12-09. A generation older than that cannot be found this way.
- Adding a found generation records its cost in this project's Expenses (D7). One made for another project and
  added here is counted here.
- The fixture `test/fixtures/higgsfield-generate-list.json` is cut from the real list: six real job ids and the
  first words of their prompts; the account's folder name in every address is replaced.
- `scripts/default-models-verify.mjs` and `scripts/wired-clip-verify.mjs` still read the old field in one
  condition each (always true now); left.

Not done
- Step 5 (X1, repairing pictures that Refresh moved before this fix): not started, waits for a yes.
- The paid live check (two cheapest Higgsfield pictures): not run, waits for a yes.
- The installed app was not tried, only the side build. Cascade in development must be restarted to load the new
  main and preload code. Nothing is committed.

# Settings shows Cascade's version beside Done (2026-12-09; built, proved in the built app; not committed)

Asked: first "show the current version number of cascade in the lower right hand corner". That corner is taken in
several views (the zoom bar's slider in Script, Design and Storyboard; the Mograph assistant's status line), so a plan
with a floating label was put forward. Then: "just put it in the settings window, on the same bar as the done button,
justified left, formatted Cascade x.xx". The second is what is built; nothing of the corner label is.

- [x] V1 `app:getVersion` -> `getAppVersion()`: main answers `app.getVersion()`, the number of the build that is
  running and the one the updater compares against. One line in the contract, one in `CascadeApi`, one handler.
- [x] V2 Settings footer: `Cascade 0.6.5` at the left of the bar that holds Done. While the "Unsaved changes" prompt
  is asked it has that place, and the version is back when the prompt goes.
- [x] V3 Tests: the footer shows the version left of Done; nothing when the call is missing or fails.
- [x] V4 Built app: `ui-verify` checks that Settings names the launched build's version; screenshot.

## Review (2026-12-09)

- Changed: `shared/ipc-channels/updates.ts`, `shared/ipc.ts`, `main/index.ts` (the channel and its handler);
  `components/SettingsPanel.tsx` and `.settings-version` in `styles.css` (the label); `test/settings-panel.test.ts`
  (3 tests); `scripts/ui-verify.mjs` (one check on the first-run Settings: the wording, the launched build's number,
  and that it is at the left of the bar with the button to its right).
- The number is not part of `SettingsView`: every key of that type must be owned by a Settings section
  (`settings-panel.test.ts`), and the version is nobody's setting.
- Evidence: `npm run typecheck` exit 0. `npx vitest run test/settings-panel.test.ts test/updater.test.ts`: 34 passed.
  `npm test`: 4508 passed, 15 skipped (372 files; 4505 before, plus the 3 new). `npm run ui:verify` on the build as it
  was: `PROBLEMS (1): settings version: shows null, the build is 0.6.5`, exit 1; after `npm run build`: "No
  renderer/main errors logged.", exit 0 (`tasks/screenshots/2026-12-10T02-15-55-781Z/first-run-modal.png`).
  `node scripts/anthropic-verify.mjs`: 35/35, and its picture of Settings with a saved key shows `Cascade 0.6.5` left
  of Done (`tasks/screenshots/2026-12-10T02-16-20-373Z-anthropic/03-valid-key-saved-masked-connected.png`).
- Not done: no run on a build that names another version (the check compares with the launched folder's
  `package.json`, which was 0.6.5 both times); the installed app was not tried. Reviewer skipped (a label).

# Video node clips plug straight into prompt reference sockets (2026-12-09; decisions confirmed and built 2026-12-10; proved in the built app at 1 and 1.5 times; not committed)

Asked: a Video node's output should plug into the reference sockets of prompt nodes. Today the clip has to be saved
as a reference first, and that reference plugged in. Research and plan only (Cascade was in use; no code touched).

Decided by the user (2026-12-10):
- A. Video and Edit Video prompts take a clip straight from a Video or Edit Video node. Image and Edit Image prompts
  do not accept video at all: no wire, and no saved reference in its place. A Genjutsu prompt refuses.
- B. A node into its own prompt is refused.
- C. 720p is a tick on the node: there when needed, off unless ticked, never automatic (many models and providers
  take 1080p now).
- D. Sequence canvas later; the connection is refused there until then.

Found (read from the code, nothing run; line numbers as of 2026-12-10):
- The socket already accepts the drag: `isValidConnection` (`NodeGraphModal.tsx:5947`) lets any generation node with
  a selected take, video nodes included, onto any prompt reference socket.
- The drop is then thrown away. On a Video or Edit Video prompt, `onConnect` calls `attachGenerationDirect`, which
  returns at `NodeGraphModal.tsx:5679` because `isVideoGenRef` (`shared/ipc/graph.ts:455`) knows only `imagegen` and
  `editgen:<id>`. No wire, no message.
- On the Image prompt and an Edit Image prompt the drop takes the other route: `attachGenerationAsReference` copies
  the clip into References and tags it. The copy is named "Image" (`generationNodeRefName` knows only edit nodes).
- Image and Edit Image nodes already plug straight into video prompts. The wire is the stored edge plus the source's
  canvas id in the target node's `refIds`; `resolveGenRefIds` (`main/index.ts:5720`) turns that id into the node's
  selected take at submit. Three handlers call it: `generateVideoNode`, `generateEditVideoNode` (Genjutsu too) and
  `generateSequenceEditVideo`. `fileDataUrl` beside it already knows mp4, webm, mov and m4v, and every provider tells
  a video from an image by the data URL's type, so a clip resolved there travels as a video reference as it is.
- What the providers do with a video reference (unchanged): Higgsfield generate sends it when the model takes video
  references and otherwise drops it with a line in the log; Higgsfield edit drops an extra the model cannot take, with
  a message; Genjutsu refuses any extra video; OpenArt MCP uploads it with the pictures; OpenArt CLI refuses any video.
- Places that know only the two image ids: `materializeGraph` (`shared/graph/materialize.ts:287`, rebuilds the wires
  from `refIds`), `connectionToEdge` (`shared/graph/connect.ts:291` and `:333`, the tested mirror of the connect),
  `edgeDeletable` (`graphFlow.ts:51`), the detach fallbacks (`NodeGraphModal.tsx:6216`, `:6258`), and the sync's
  "plain ids" filter (`:5531`), which would keep an unknown id and add it again.
- One place must not count a video id: Genjutsu's "at least one image reference" count (`NodeGraphModal.tsx:4407`)
  uses the same test.
- The first video node has two spellings: `videogen` on the canvas (`videoGenNodeId`) and `videogen:vid0`, which
  `migrateVideoNodes` writes into older stored graphs (`pipeline.ts:5101`). Both parse to `vid0`.
- Deleting a node leaves its id in other nodes' `refIds` (`NodeGraphModal.tsx:5301-5336` clears sources, the output
  and keyframes, not `refIds`). Edit Image nodes have this hole today. Ids are reused (lowest free one), so a new
  node with the old id would be sent as a reference with no wire on the canvas.
- 720p: the tick asked for in C is already on the node. "Downsample reference video to 720p" sits on the Video node
  and the Edit Video node (`NodeGraphModal.tsx:1415`, `:1610`), is kept per node (`downsampleVideoRefs`), is off
  unless ticked (`:1289`, `:1532`), and is not shown on Genjutsu nodes or the sequence canvas (`:4443`, `:4509`).
  With it off nothing is shrunk. With it on, each saved video reference over 720p is swapped for a second reference
  "<name>_720p" for that submission (`buildProactive720pSwaps`, `main/index.ts:3676`). After a failed generation the
  log offers "create a 720p copy and retry" for an oversize saved reference (`emit720pRetryOffer`, `:3638`): a
  button, nothing happens by itself.
- Both work from saved references only (`main/video-retry.ts`, `create720pReference`). A wired clip would upload at
  its own size whatever the tick says. `transcodeVideoFileTo720p` (`main/video-ref.ts:40`) is separate from making
  the reference, so it can serve a wired clip.
- A saved video reference on an Image or Edit Image prompt today: the socket takes any reference (`:6055`); at
  Generate the video is never sent to a picture model, only the reference's still picture when it has one
  (`resolvePromptRefs`, `providers/refs.ts:45`; every picture call leaves `includeVideo` off).
- The warning "this provider can't use these references" matches saved references by id
  (`ProductionWorkspace.tsx:3747`, `:4626`), so a wired clip would get past it and OpenArt CLI would fail at submit.
- Sequence canvas: its loader drops every `refIds` entry that is not a shot or a reference
  (`shared/ipc/shot-sequence.ts:523`), and `generateSequenceVideo` resolves nothing else. A wire made there would be
  gone after a reload and never sent.

How it reads to the user:
1. Drag from a Video or Edit Video node's output to a reference socket on another Video or Edit Video prompt. The
   open socket adds; a numbered one replaces what is there. A video-coloured wire appears, with the hint "Wired Video
   node clip directly into the prompt — no reference saved." Nothing is added to References and no tag is put in
   the prompt.
2. At Generate, the clip selected on the source node at that moment is uploaded as a video reference, at its own
   size. Choosing another take on the source node changes what the next Generate sends. The activity line counts it;
   if the source node has no clip left, the line says the wire was not sent.
3. 720p only when asked: with "Downsample reference video to 720p" ticked on the node that generates, a wired clip
   over 720p goes up as a 720p copy made for the upload. The take and References stay as they are. Off unless
   ticked, as today.
4. If a generation fails with a wired clip over 720p and the tick off, the log names the clip, its height and the
   tick. Nothing is retried by itself.
5. To disconnect: drag the wire off the socket, or select it and press Delete. Delete then also works on direct wires
   into an Edit Video prompt, where today only dragging off does.
6. Deleting the source node removes the wire and what it would have sent.
7. The socket does not light up for: a clip onto the Image prompt or an Edit Image prompt (and no reference is saved
   in its place any more), a node into its own prompt, any clip into a Genjutsu prompt, and the sequence canvas.
8. A provider that cannot send video references (OpenArt CLI) gives the same warning before generating as for a saved
   video reference.
9. The prompt text cannot name a wired clip (no tag), as with direct image wires. Saving it as a reference stays the
   way to get a tag.

Asked back (does not hold up the build):
- "Not at all" is planned for what was asked about: the clips of Video and Edit Video nodes. A saved video reference
  can be plugged into an Image or Edit Image prompt today, and its still picture is what gets sent. Refusing those
  as well is its own change: it needs a rule for a tag typed into the prompt text (a tag makes a wire) and for the
  wires already in productions. Not in this plan unless asked for.

Batch 1: the wire
- [x] `shared/ipc/graph.ts`: `parseVideoClipRef(id)` (the video node behind `videogen[:id]` / `editvideo[:id]`, both
      spellings of the first node) and `isVideoClipRef`; `isVideoGenRef` covers image ids and video ids;
      `isTweenGenKeyframe` stays as it is (keyframes are pictures). New pure `genRefTakePath(shot, id)`: the selected
      take's path for any direct-wire id. Also `sameGenRef`, `genRefLabel`, `wiredClips`, `dropGenRefsOfRemovedNodes`
- [x] Go through the ten callers of `isVideoGenRef` one by one; the Genjutsu count (`NodeGraphModal.tsx:4407`) moves
      to the image-only test
- [x] `main/index.ts` `resolveGenRefIds`: resolve through `genRefTakePath`, name the clip as its node is titled
      ("Video node #2 clip", "Edit video node #1 clip"), and hand back what could not be resolved so the handlers say
      it in the activity line
- [x] `shared/graph/materialize.ts`: wires for video ids (the node must exist; never into its own prompt)
- [x] `shared/graph/connect.ts` `connectionToEdge`: video sources into video and edit-video prompt sockets; the two
      copies of the image branch become one helper (`genRefWire`)
- [x] `graphFlow.ts` `edgeDeletable`: video sources, and `editvideoprompt` as a target
- [x] `NodeGraphModal.tsx` `isValidConnection` (`:5947`): the blanket rule splits in two. A picture node (Image, Edit
      Image) goes onto any prompt's reference socket, as today. A clip node (Video, Edit Video) goes only onto a
      Video or Edit Video prompt's socket, and not onto its own prompt, a Genjutsu prompt, or anything on the
      sequence canvas. `onConnect` (`:5718`) then never saves a clip as a reference; `generationNodeRefName` stays
      as it is (pictures only). The rule is one pure function, `genOutputRefRoute` (`shared/graph/connect.ts`), read
      by both
- [x] `NodeGraphModal.tsx`, the rest: the hint's wording in `attachGenerationDirect` (`:5684`); the two detach
      fallbacks (`:6216`, `:6258`); node removal (`:5301`, `:5323`) takes the removed node's id out of every `refIds`
      (video nodes and Edit Image nodes). The output socket's tooltip on the Video and Edit Video nodes names the
      new use
- [x] Every comparison of a video id goes through the parser, never text equality (the two spellings above)
- [x] `ProductionWorkspace.tsx:3747` and `:4626`: wired clips count as video references in `unusableRefsMessage`
- [x] Tests: `graph-connect` (video to video prompt, to edit-video prompt, occupied socket, both spellings; own
      prompt, the Image prompt and an Edit Image prompt give no edge), `graph-ref-sync` (a video wire shares the
      sockets with tags and keeps its place), `graph-materialize` (rebuilt from `refIds`; missing node gives no
      edge), `graph-flow` (deletable, video colour), `reference-usage` (never counted), `genjutsu-node` (a wired clip
      is not an image reference), new tests for `genRefTakePath`, for the connection rule (taken out of
      `isValidConnection` as a pure function) and for the `refIds` clean-up on node removal (`wired-clips.test.ts`,
      and in the canvas itself in `graph-shelf.test.ts`)
- [x] Typecheck and the full suite (see the Review for the one timeout in another feature's test)
- [x] Built app, from a side folder (`_verify-build`; the dev app owns `app/out`), in the manner of
      `scripts/frame-video-verify.mjs` with its stand-in vendor, at `--scale 1` and `--scale 1.5`: drag by position
      from a Video node's output to another video prompt's socket; the wire shows and is still there after the canvas
      is reopened; Generate, and the vendor received the selected clip's bytes as a video reference; another take
      selected, and it receives that one; source node deleted, and the next Generate sends none; own prompt, Genjutsu
      prompt, the Image prompt and an Edit Image prompt do not connect, and References gains nothing

Batch 2: the 720p tick covers wired clips (C; off unless ticked, nothing automatic)
- [x] With the generating node's tick on, each wired clip is measured; one over 720p is transcoded to a 720p working
      file and that file is uploaded. Tick off, or a clip at 720p or under: the take goes up as it is. Both submits
      (`generateVideoNode`, `main/index.ts:5312`; `generateEditVideoNode`, `:5585`). The activity line counts wired
      clips with the references it already reports
- [x] The working file is not a reference and not in the production: it goes in the system temp folder (as the video
      stills do, `main/video-still.ts:61`), named from the take's path, size and modified time, written under a
      temporary name and renamed when whole, used again while it exists. Fetch, the media registry and References
      never see it (`transcodeVideoFileTo720p`, `main/video-ref.ts:40`). New `main/wired-clips.ts`
- [x] Tick on and no encoder, or the transcode fails: nothing is submitted, with the message references get today
      (built; the failing transcode is tested in `wired-clips.test.ts`, the missing encoder is not tried)
- [x] Tick off, the generation fails, a wired clip is over 720p: one log line naming the clip, its height and the
      tick. No button (the button makes a 720p reference; a wired clip has no reference to copy)
- [x] The tick's tooltip says it covers wired clips as well
- [x] Tests: which wired clips get shrunk (tick off: none; 720p: none; 1080p: yes; unreadable: none); the working
      file's name changes when the take's file does. Built app with a 1080p take: tick off, the vendor received the
      1080p bytes; tick on, it received a 720p file; the take's own file and References unchanged

Later
- Sequence canvas: keep the ids in `normalizeShotSequences`, resolve them in `generateSequenceVideo`, and keep its
  picture numbering right (`sequence-graph.tsx:239`)
- The in-betweener's stitched clip as a source (not offered today either)
- The Edit Video node's own source clip, when it is another node's take: the tick does not shrink it today
  (`main/video-retry.ts:179`, "excluded (v1)"). The working file of Batch 2 would serve it

Left as it is
- A wired clip can still be deleted (the in-use check, `shared/generations.ts`, does not look at reference wires,
  for pictures either); the wire then follows the node's next selected take
- A prompt plugged into another node's generator: the submit takes `refIds` from the generator's own node
  (`ProductionWorkspace.tsx:3756`), so direct wires on the borrowed prompt are not sent. True of picture wires today
- Reported by the read of the providers, not checked further: Higgsfield CLI receipts do not record what was
  uploaded (OpenArt MCP's do), so a later Fetch cannot rule out an echoed input video. True of saved video
  references today; worth its own look
- The 720p working files stay in the temp folder (`cascade-wired-clips`) until the system clears it, as the video
  stills do

## Review (2026-12-10)

Built
- Both batches, in place on `master`, after the word to build. Nothing committed.
- Source: `shared/ipc/graph.ts`, `shared/graph/connect.ts`, `shared/graph/materialize.ts`, `main/index.ts`,
  `main/wired-clips.ts` (new), `NodeGraphModal.tsx`, `ProductionWorkspace.tsx`, `graphFlow.ts`.
- Tests: `wired-clips.test.ts` (new, 19), and new cases in `graph-connect`, `graph-ref-sync`, `graph-materialize`,
  `graph-flow`, `reference-usage`, `genjutsu-node`, `graph-shelf`.
- `scripts/wired-clip-verify.mjs` (new): the built-app check, with a stand-in Higgsfield CLI that keeps a copy of
  every file it is handed.

Differs from the plan
- A wired clip is named as its node is titled, with the number ("Video node #2 clip"), in the hint, the log and to
  the provider. The plan said "Video node clip".
- `resolveGenRefIds` now also says so in the activity line when a wired picture node has no take. That was silent.
- A wire whose node is gone no longer leaves an empty socket number when the canvas is rebuilt from `refIds`.
- The output socket's tooltip on the Video and Edit Video nodes names the new use.

Proved
- Each protection once with it taken out, then put back: 19 one-line removals (the widened wire test, the
  connection rule's four refusals, the own-prompt guards in `connectionToEdge` and the materializer, the same-wire
  comparison, the selected take, one clip per node, the 720p threshold, the temp-name-then-rename, the working
  file's name, the pending rule, the Genjutsu count, the deletable wire, and the clean-up on node removal: in the
  helper, and both halves in the canvas), each failed the test written for it. `git status` afterwards shows only the files above.
- Built app, side build, `--scale 1` and `--scale 1.5`, 47 checks each, no renderer errors
  (`tasks/screenshots/2026-12-10T21-36-13-984Z-wired-clip-1`, `...T21-37-16-062Z-wired-clip-1.5`):
  - the drag by position makes the wire; drawn, saved, no reference saved; still there after a reload
  - Generate sends the selected take's own bytes as a video reference; another take selected, that one is sent
  - tick off: the 1080p take goes up at 1080p, nothing is made. Tick on: the vendor gets a 720p file, the take and
    References are untouched, the project folder holds no 720p copy, the working file is used again next time
  - tick off and the vendor refuses: the log names the clip, its size and the tick; nothing is shrunk or saved
  - do not connect, with the pointer on the socket: own prompt (Video, Edit Video), the Image prompt, an Edit Image
    prompt, a Genjutsu prompt. Nothing wired, saved or added to References
  - Edit Video as source and as target; two clips go in wire order; Edit video sends its source clip, then the wire
  - a wire into an Edit Video prompt goes with the Delete key; a wire dragged off its socket goes and the prompt
    text stays; both wire again
  - the source node deleted: its wires leave both nodes, the other wire stays, the next Generate sends only that one
- Typecheck clean. The 8 test files this touches: 214 pass.

Not proved, or not clean
- The full suite never ran clean in one go. Run 1 failed on a test of mine (below). Runs 2 to 5 each failed only on
  5 second timeouts in tests this change does not touch (`default-models`, `packaging-tools`, `team-settings`,
  `anthropic-provider`: all re-import the settings module or copy programs), a different set each time; 4543 to
  4546 of 4562 passed. Each of those files passes alone (109 tests). Run 5 was the slowest (243 s against 160 s):
  Cascade's dev app was started while it ran. Not fixed here: they are other features' tests.
- Found by run 1 and fixed: I had made the save after a node removal conditional, so deleting the Video node of a
  shot from before video nodes (clip in the older fields) no longer removed it. The list is written again whenever
  a video node is deleted. `graph-shelf` covers it and has a new test for the wire clean-up.
- The warning for a provider that sends no video references (OpenArt CLI) with a wired clip: the two calls are
  wired in `ProductionWorkspace.tsx` and the message is tested with the wired names, but it was not tried in the
  app.
- Tick on with no encoder on the machine: the message is in the code, not tried.
- The sequence canvas refusal and an older stored graph (`videogen:vid0`) are covered by tests only.
- Real vendors were not called (no credits spent): what a real model does with a 1080p video reference is unknown.
- Cascade's dev app was started near the end of this work, after the last source edit. It runs this code.

# Default Models: a starting model for every generator, per provider, shared with the team (2026-12-09, approved, built, proved in the built app at 1 and 1.5 times; committed on master)

Asked: rename Settings > Default LLM to **Default Models**, and let it set the default model of every generation
surface and node, for each model provider ("when I add a video generation node, it always defaults to Seedance
2.5"). It is also a team setting that gets distributed. Research and plan only for now (Cascade was in use).

Found (read from the code, nothing run):
- There is no default to set today. Each picker has its own chain: the pick saved on the node, shot or production,
  then a "last used" memory (`settings.mediaDefaults`, read through `getMediaDefault(ctx)` in
  `renderer/src/components/production/media-defaults.ts`), then the first model in the list.
- That memory is one entry per context (`image`, `video`, `edit`, `reference`, `character`, `tween`, `upscale`), not
  per provider. Model ids carry their provider (`higgsfield-cli:seedance_2_5`, `openart-cli:...`, bare for OpenArt
  MCP), so after a provider switch the remembered model is not in the list and the picker drops to the first model.
- Nothing writes the `video` context, and the Edit Video node and Image Suite read none. A new Video node therefore
  always starts on the first video model in the list (`NodeGraphModal.tsx:1270`): the only way to move it today is to
  reorder the models in the Model Customizer.
- `upscale` is remembered only until Cascade closes: main accepts six contexts and leaves it out
  (`MEDIA_DEFAULT_CTXS`, `main/settings.ts:924`).
- Main chooses on its own when a request names no model ("auto": the agent's production tools, a production still on
  Auto, Chat's and Mograph's pictures). Higgsfield CLI then takes `gpt_image_2_5` / `seedance_2_5`
  (`higgsfield-cli.ts:148`), OpenArt the first model listed. Only Chat's pictures look at what the user last used.
- Team settings: `team.json` carries `defaults` (written into the user's settings once, and again only when the team
  changes them; each person may choose otherwise) and `locked`. `defaults` holds the LLM provider and its model only.
  `cleanDefaults` reads the names it knows and ignores the rest, so a new name under `defaults` leaves older Cascades
  working. Publisher (`D:\Publisher\src\team.js`, not under git) makes the file from the admin's `settings.json`.

How it reads to the user:
1. Settings > Models & Providers > **Default Models** (same place and link as Default LLM; searching "default llm"
   still finds it). First the chat and pipeline model, as today.
2. Below it, **Image and video**: one block per provider (OpenArt, Higgsfield CLI, OpenArt CLI), the one in use first
   and marked. Each block has one dropdown per row, listing the models that picker offers, with "No default" first:
   - Images: Storyboard and Image node (the Camera Grid node follows it) · Edit image (Edit node, the storyboard's
     Edit, References > Edit, Image Suite > Edit) · Upscale (node, Image Suite) · References (the reference generator,
     Image Suite > Generate) · Character sheets
   - Video: Video (Video node, the storyboard's video dialog) · Edit video (Edit Video node) · In-betweener
3. With a default set, a new node or a picker opened for the first time starts on it, on that provider. A pick already
   saved on a node, shot or production is never changed. A production still on Auto takes the default when it is
   opened (as it takes the last used model today). With "No default" everything is as today.
4. A default the provider no longer lists (or that is hidden) is passed over, and its row says so.
5. A provider that is not connected shows the defaults saved for it and says they cannot be changed until it is.
6. A request that names no model (the agent's tools, Chat's and Mograph's pictures) uses the default too.
7. Team: the admin sets the rows in their own Cascade and clicks Publish Team Settings. Everyone's Cascade takes them
   once; each person can choose another; a later change by the team replaces it again. Same rule as the chat model.

To confirm before building:
- A. Team: a default each person can change (recommended, as the chat model), or locked for everyone?
- B. The eight rows above. Camera Grid follows the Image row and Genjutsu keeps its two fixed models (recommended);
  either can get a row of its own.
- C. Batch 2 (requests without a model follow the defaults): in (recommended) or left for later.

Decided 2026-12-09: A, a default each person can change. B, the eight rows as listed. C, Batch 2 is in. Told to
proceed while the Higgsfield video work is still uncommitted, so these edits sit beside it in `main/index.ts`,
`NodeGraphModal.tsx` and `shared/ipc/media.ts`; nothing is committed here.

Batch 1: the setting and the pickers
- [x] `shared/default-models.ts` (new, no Electron): the rows (`image`, `edit`, `upscale`, `reference`, `character`,
      `video`, `editvideo`, `tween`) with their labels, `cleanDefaultMediaModels` (known providers and rows, trimmed
      ids, nothing else), and `defaultModelPool(row, choices, { endFrame, videoEdit, upscale })` (planned as
      `slotPool`): the models a row offers, from the same rules the pickers use (`isImageModel`, `modelOnSurface`,
      the three capability lists)
- [x] `main/settings.ts`: `defaultMediaModels` (`provider id -> row -> model id`), a getter and
      `setDefaultMediaModel(provider, row, model | null)`; `upscale` added to `MEDIA_DEFAULT_CTXS`
- [x] `main/index.ts`: the body of `production:openArtModels` and of the three capability handlers take a provider
      (the active one by default). New: `settings:getDefaultMediaModels` -> `{ active, models, effective, team }`
      (`effective`: the active provider's defaults that it lists right now; when its list cannot be read, all of
      them), `settings:setDefaultMediaModel`, `media:defaultModelChoices` -> per provider: connected or not, and the
      models of each row. A change calls `broadcastModelsChanged()` so a detached canvas window follows. (The bodies
      moved to a new `main/default-models.ts`, `createModelLists(host)`, so they can be tested with stand-in
      providers: nothing in `index.ts` could be.)
- [x] `media-defaults.ts`: primes the defaults with the memory; `getMediaDefault(ctx)` gives the default's model when
      there is one, else the last used; primes again on `cascade:media-provider-changed` and `media:modelsChanged`.
      Every picker that reads it today follows with no change of its own
- [x] The pickers that read nothing or do not check the list: the Edit Video node (edit mode only; Genjutsu keeps its
      own model), Image Suite (`resolveSuiteModel` takes a preferred model), the reference generator and the
      character builder (`rememberedModel` checks the list). The storyboard's Edit needed no change: it reads
      `getMediaDefault("edit")` and already checks its list (`effEditModel`)
- [x] Settings: `registry.tsx` title, description and search words (id stays `models`); `ModelsSection.tsx` keeps the
      chat model and gains the Image and video blocks (`DefaultMediaModelsField.tsx`); lines for "your team's
      default", for the computer that makes the team's settings, and for a provider that is not connected
- [x] the name in `scripts/anthropic-verify.mjs`, `team-verify.mjs`, `accounts-verify.mjs` (they also counted every
      dropdown's options in the section: now the first dropdown's, the chat model's)
- [x] tests (`test/default-models.test.ts`, `test/default-models-nodes.test.ts`): the cleaner and the row pools (one
      model of each kind, hidden, surface-assigned); the store; the resolver (default over last used, not listed ->
      last used -> first, another provider's default not used, a provider switch); the Video and Edit Video nodes'
      seed with and without a default; the section (rows per provider, a choice reaches main, not connected, team
      line); the registry's title and search

Batch 2: requests that name no model (decision C)
- [x] the helpers (in `main/default-models.ts`; planned as one `autoModel` in `index.ts`): `modelOrDefault(row, model)`
      and `defaultModelFor(row)`: "auto" or none becomes the default for the provider in force when that provider
      lists it, else stays "auto" (today's behaviour); `imageDefaultFor(production)` for image requests, where the
      production's own image model still comes first. Used by every handler that fills in "auto" (video, sequence
      video, edit video outside Genjutsu, in-betweener, edit, upscale, the storyboard's Edit, references, character
      sheets, Camera Grid, style frames, Image Suite, a production on Auto), and first in the image maker's
      `lastUsed`. `production-tools.ts` needed no change: the agent's tools call these same handlers
- [x] test: stand-in providers in `createModelLists` (a named model is kept; none or "auto" gets the default; a
      default that is not listed, is hidden, was moved off the surface, belongs to another provider or cannot be
      checked is not sent; only what the row needs is asked of the vendor), and a check of `index.ts` that each
      handler asks for its row's default

Batch 3: the team
- [x] `shared/team-settings.ts`: `defaults.mediaModels`, read with the same cleaner; of the wrong kind it refuses the
      whole file like the other names
- [x] `settings.setTeam`: each `mediaModels.<provider>.<row>` written once and again when the team changes it
      (`teamDefaultsApplied`); one the team took away is cleared here while it is still the team's value; nothing
      applies on the computer that makes the team's settings
- [x] Publisher (`D:\Publisher`; it has no git, so the files as they were are in the session's scratch folder, see
      the Review): `src/team.js` adds `defaults.mediaModels` from `defaultMediaModels` (left out when empty, so a
      team file without it reads as unchanged), refuses with words when a default names a model hidden in the Model
      Customizer, and names the change on its own ("the image and video models it starts on"); the card in
      `ui/ui.js`; `test/team.test.js` and `test/window.test.js`; README
- [x] tests (in `test/default-models.test.ts`, beside the rest): read, refused, written once, changed, taken away,
      the maker's computer, an older file without the name

Batch 4: proof and notes
- [x] gates: the full `npm test` in `app` (typecheck, then every test) and in `core`; `npm test` in Publisher. (There
      is no `check:fast` script; the plan named one by mistake.)
- [x] built app, side build (`_verify-build`), `--scale 1` and `--scale 1.5`: new `scripts/default-models-verify.mjs`
      with a stand-in vendor: set Video in Settings, add a Video node, read its picker; a saved node keeps its pick;
      switch provider; restart. The team's part (a team default shows in the row, the user's later choice stays, a
      changed team default is taken, one taken away is cleared) is in the same script, not in `team-verify.mjs`:
      it needs the stand-in vendor, which lives here
- [x] `CONTEXT.md`: the Team settings row, the media defaults section, a new Default Models entry, the Settings
      section's name

Order as built: beside the Higgsfield video work, which is still uncommitted (told to proceed). The two are mixed
in `main/index.ts` and `NodeGraphModal.tsx` (one line there: the Edit Video node's seed). `shared/ipc/media.ts` was
not touched by this after all. The commit takes this work's changes only, staged change by change in those two
files and in this one; the Higgsfield video work stays uncommitted in the folder for its own commit. That exact
set of files (the last commit plus this work, without the other) was typechecked and tested in a separate
checkout before it was pushed.

## Review (2026-12-09)

What it does now:
- Settings > Models & Providers > **Default Models** (was Default LLM; "default llm" still finds it in search). The
  chat model is under "Chat and pipeline". Below it, "Image and video": the provider in use first, marked, with one
  dropdown per row (eight rows); the other providers closed below it. A row with no model for it says so. A
  provider that is not connected says so and shows what is saved for it.
- A picker starts on: the pick saved on the node, shot or production; else the default, when the provider in use
  lists it for that row; else the model last used; else the first in the list. Resolution, length and aspect are
  still the ones last used.
- A request that names no model (the agent's tools, a node with nothing picked, a production on Auto, Chat's and
  Mograph's pictures) takes the row's default. With no default, or one the provider does not list, it is as before.
- Team: `team.json` carries `defaults.mediaModels`. Each one is written into a person's settings once, marked
  "team" while it is still the team's value, and replaced only when the team changes it. Not a lock. Publisher
  writes it from the admin's settings, shows it on the Team settings card, names it as a change of its own, and
  refuses to publish a default that the Model Customizer hides.

Proof:
- `app`: `npm test` (typecheck, then 4,479 tests passed, 15 skipped as before). `core`: 330 passed. Publisher:
  69 passed, its real-window test included (the card shows "Video with Higgsfield CLI: …").
- New tests: `test/default-models.test.ts` (38) and `test/default-models-nodes.test.ts` (6).
- Built app, side build, `node scripts/default-models-verify.mjs --app _verify-build`: 21 of 21 at `--scale 1`
  and 21 of 21 at `--scale 1.5` (`tasks/screenshots/2026-12-09T22-46-35-750Z-default-models-1` and
  `…22-47-39-250Z-default-models-1.5`). In it: the rows and what each offers; a choice saved per provider; the rows
  fit the window; a Video node dragged from the shelf starts on Seedance 2.5 although another model was used last
  and another is first in the list; a node with a saved model keeps it; the vendor's stand-in is asked for
  `seedance_2_5` when the request names no model and for the named model when it names one; with OpenArt CLI in
  use a new Video node starts on OpenArt CLI's own default, and back on Higgsfield CLI on Seedance again; all of it
  holds after a restart; the team's defaults are taken, marked, kept out of the way of the user's later choice,
  replaced when the team changes them and cleared when the team takes one away.
- The three older checks whose words changed, on the same side build: `team-verify.mjs --no-forma` 20 of 20,
  `accounts-verify.mjs` 9 of 9, `anthropic-verify.mjs` 35 of 35. The last one first gave 32 of 35, for two reasons
  that are not this change: (1) a side build has no `skills` folder beside it, and an app that is not installed
  looks for its skills there, so the three skill checks found none (copy `app/skills` into `_verify-build` before
  running it there); (2) one check still looked for "Mograph Assistant" in the refusal that has said "Mograph
  Suite" since 2026-12-07. That one word is corrected in the script.

Not proved, and why:
- Only the Video row was driven through a node in the built app. The other seven rows are proved by unit tests
  (row pools, the resolver, the Edit Video node, Image Suite) and by the check that each handler asks for its row.
- No real vendor was asked: both CLIs were node.exe standing in. Real model lists were not read.
- OpenArt (MCP) was only seen as "not connected". Its rows use the same code as the two CLIs.
- Publisher was tested against its stand-ins, not published to the real storage. Nothing was published.
- A detached canvas window is not told of a provider switch (it was not before either: `media:setProvider` does not
  broadcast). A change of a default is broadcast.

Left for the user:
- Set the real defaults in Settings (Video > Seedance 2.5 for Higgsfield CLI), then Publish Team Settings in
  Publisher for the team to get them. The team needs a Cascade version with this change to use them; an older
  Cascade reads the file as before and ignores the new name.
- Publisher has no git. The files as they were before this change are in
  `C:\Users\degro\AppData\Local\Temp\claude\d06f356fdbf90d56\86b568dc-92e9-4325-bcf7-22d0d9984a39\scratchpad\publisher-before`
  (a temp folder: copy them out if they should be kept).
- `app/_verify-build` (ignored by git) is the side build the checks ran on; it can be deleted.

Found on the way, not part of this (each read from the code, none run):
- OpenArt CLI on "auto" may prefix the model id twice (`openart-cli.ts`, `resolveModel` and its caller).
- The storyboard's video dialog saves its pick to `graphVideoModel`, which `migrateVideoNodes` strips on every load.
- The Edit Video node's model list is read once and not again when the provider changes (`NodeGraphModal.tsx:3867`).
- A production on Auto shows the first model in the list while Generate sends "auto" (the provider's own choice).
  Batch 2 makes the two agree whenever a default is set.

# Video node: the resolution, length and options are those of the model its dropdown shows (2026-12-09, approved, built, tested; not committed)

Asked: "When using Higgsfield CLI, the MAGI-2 video model should only have 1080p resolution available, but the
dropdown says 480p." Research first (Cascade was in use), then "I'm out. Proceed."

Found:
- Higgsfield lists one resolution for Magi 2, `1080p` (`higgsfield model get magi_2`), and Cascade reads it right.
- The video node on shot 0600 of 4521_IMMI Rolltek has OpenArt's `byte-plus-seedance-2-5-draft` saved as its model.
  With Higgsfield CLI as the provider that id is not in the list, so the dropdown shows the first model that is
  (MAGI-2), and a submit sends that one. The node's resolution list, length choices, Advanced options and its
  "this is a draft model" check were still read for the saved id: a draft model pins 480p and greys the dropdown
  out. The 12:54 job went out as `higgsfield-cli:magi_2` with "480p".
- Nothing was lost: main snaps a resolution to the nearest the model lists before it sends, and the quote does the
  same. The clip is 1920x1080.
- Every other node in the graph (image, edit image, edit video, Genjutsu, the two reference makers) already reads
  its options for the model shown. The video generation node and the in-betweener timeline are the two that do not.
- A second way to a wrong list, not what happened here: `modelDetail` in `higgsfield-cli.ts` keeps a failed lookup
  for 10 minutes, and the node graph keeps "no options" for as long as the window is open. One `model get` that
  times out leaves a model on the generic 480p/720p/1080p list until Cascade is restarted.

How it reads to the user:
1. A video node shows one model, and the resolutions, lengths and Advanced options under it are that model's.
   Magi 2 offers 1080p only. A node saved under another provider keeps its own pick for when that provider is back.
2. The in-betweener timeline: the same.
3. When a model's options cannot be read for a moment, the generic list shows; the next time the node is opened
   after a minute, the model is asked again. It no longer lasts until restart.

Plan:
- [x] R1 `NodeGraphModal.tsx`, the video generation node: the options, the schema, the option defaults and the
      draft check follow `effModel` (what the dropdown shows and a submit sends).
- [x] R2 `TweenTimelineModal.tsx`: the options and the schema follow `effectiveModel`.
- [x] R3 The node graph's two option caches keep "none" for a minute, an answer for the session
      (`NO_OPTIONS_TTL_MS`, `cachedLookup`).
- [x] R4 `higgsfield-cli.ts` `modelDetail`: a failed lookup is kept for a minute (`DETAIL_RETRY_MS`), a good one
      for ten as before.
- [x] R5 Tests: `test/video-node-shown-model.test.ts` (the video node and the timeline with a saved model that is
      not listed; a listed draft model still locks 480p; "none" asked again after a minute) and one case in
      `test/higgsfield-cli.test.ts`. Five new.
- [x] R6 Full suite and a side build.

## Review
- With each of the four fixes taken out (one line each), its test failed, and the first failed with the reported
  picture: `expected [ '480p' ] to deeply equal [ '1080p' ]`. The lines were put back by hand; the diff was read
  after to see all four in place.
- Suite: 369 files, 4435 tests passed (15 skipped, as before); typecheck clean. `electron-vite build` to a side
  folder passed and the folder was deleted; `app/out` was not rebuilt.
- Not looked at in the running app: the node on shot 0600 itself. The test renders the real node graph with that
  node's saved state (OpenArt's draft model saved, MAGI-2 first in the list).
- The node keeps its saved pick. Under the Higgsfield CLI it shows and sends MAGI-2 at 1080p; under OpenArt it is
  the draft model again. Nothing is rewritten in the production by opening the graph.
- In the timeline a resolution the shown model does not have is re-picked and saved, as it already was when a
  model's options arrived. It now happens for the shown model too, so a timeline saved at 720p on one provider can
  come back at 1080p after it was opened on another whose first model has no 720p.
- A node that is already open does not ask again by itself: the retry is at the next open or model change, a
  minute or more after the failure.
- Left as found: the board's video panel (it already moves its pick to the first listed model) and the edit-video
  node (it already read its options for the shown model).

# Higgsfield video: a prompt that opens with a tag is sent as text; an edit comes back at the length asked for (2026-12-09, approved, built, proved with free price estimates; not committed)

Asked: generating video on the Higgsfield CLI with a reference video and an image wired into the nodes failed with
"Failed to read [source] Intro with blended crossfade of cars_v01 (reference image 2)Recreate this video ...". The
edit-video node worked, but the clip that came back was 5 seconds. Investigate first (Cascade was in use), then
"implement the fixes", then "do fix 4 Auto length as well. I approve it".

Found:
- The Higgsfield CLI (1.1.25) reads any argument that starts with `@` as a JSON file to take the value from, on any
  flag: "Failed to read <the rest>." when there is no such file, "Invalid JSON in <file>." when there is. A space in
  front makes it plain text again. Probed with `generate cost`, which is free.
- The pinned `@[source]` tag became "reference image 1" on the edit path only. Since `caca6ba` (2026-10-30) a video
  node whose source socket is wired puts that tag first in its prompt, and `generateVideoClip` sent it as typed. So
  the prompt started with `@`, and the CLI went looking for a file named after the rest of the prompt. Six failures
  in `main.log` that morning, all refused before a job existed: nothing was charged.
- The 5 s edit: `generateVideoEdit` sent `--duration` only when the model publishes a list of lengths
  (`durParam.values.length`). Magi 2, Seedance, gemini_omni, wan3_0 and happy_wan publish an open whole number with
  no list, so a picked length was dropped and the vendor's default came back (5 s; the source was 15.03 s, the result
  5.2 s). Auto sent nothing, with the same result.
- Limits are mostly unpublished and are named only in a refusal ("duration: Input should be less than or equal to
  15"): magi_2 takes 4 to 30, seedance_2_0 up to 15. On a true edit mode (seedance_2_5 `video_edit`, happy_wan
  `video_edit`) the price does not change with the length; on a reference mode (magi_2) it follows it
  (5 s 12.5, 15 s 37.5, 30 s 75 credits).
- OpenArt's two video paths also sent `@[source]` as typed. Nothing failed there; the model got stray text.

How it reads to the user:
1. A video node with a source wired in generates. Where the prompt says `@[source]`, the model reads "reference
   image 1" (the source is uploaded first). With no source to point at, the tag is taken out.
2. Edit video with a length picked: that length is asked for and comes back, on every model that takes a length.
3. Edit video on Auto: Cascade measures the source clip and asks for its length in whole seconds, and the activity
   line says so ("Auto length — asking for 15s to match the source clip (15s)"). A model with a fixed list gets its
   nearest length. When the model refuses the length, Cascade asks once more for the limit the refusal names, and
   says so; with no limit named it leaves the length to the model, as before. A picked length is never changed.
4. The price on the Edit button on Auto is the price of the length that will be asked for. On Magi 2 a 15 s source
   now costs 37.5 credits where the 5 s result cost 12.5.
5. Genjutsu, and the edit models that take no length (kling_video_edit, flux_3_video_edit, sam_3_video, the
   background remover), are sent none, as before.

Plan:
- [x] V1 `providers/refs.ts`: `citeSourceTag(prompt, submitted)`, called after `citePrompt` in every video submit
      (Higgsfield generate and edit, OpenArt CLI, OpenArt). One helper, so a new path cannot forget half of it.
- [x] V2 `higgsfield-cli.ts`: `literalCliArgs` at the two places the binary is run (`cli`, `tryRun`): an argument
      that starts with `@` gets a space in front. Covers a tag that names nothing, and text a person types.
- [x] V3 `generateVideoEdit`: a length is sent whenever the model declares one; a list is checked when there is one.
- [x] V4 Auto length. Main measures the source clip (`clipLengthSec`, ffmpeg) in both edit handlers and passes
      `sourceDurationSec`; the provider picks the length (`autoEditDuration`), and on a refusal about the length
      before a job exists goes once more (`autoLengthFallback`, `withDurationArg`).
- [x] V5 The quote follows the submit: the node sends `autoLengthSource` (production and clip), main measures it
      the same way, `getGenerationCost` prices that length with the same fallback. Both cache keys carry the source.
- [x] V6 Tests with a fake CLI (nothing sent or charged): 18 new, in four files. Taking the three Higgsfield fixes
      out one line each made exactly six of them fail; the lines were put back by hand.
- [x] V7 The real provider against the real CLI, `generate cost` only (a temporary test file, deleted after).
- [x] V8 Full suite and a side build.

## Review
- Suite: 368 files, 4430 tests passed (15 skipped, as before); typecheck clean. `electron-vite build` to a side
  folder passed and the folder was deleted; `app/out` was not rebuilt.
- Real CLI, free estimates only, through `HiggsfieldCliProvider.getGenerationCost`: Magi 2 with no length 12.5;
  picked 15 s 37.5; Auto with a 15.03 s source 37.5 (asked for 15); Auto with a 40 s source 75 (40 refused, then 30);
  Auto with a 2 s source 10 (2 refused, then 4); Seedance 2.0 with a 40 s source 67.5 (40 refused, then 15). The
  prompt that failed, through the real binary: as typed, exit 4 "Failed to read [source] ..."; through
  `literalCliArgs`, a price.
- Not proved: no clip was generated (it costs credits), so that a 15 s request comes back as a 15 s clip rests on
  the vendor's own price for it and on its acceptance of the flag. The Auto price on the Edit button was not looked
  at in the running app: the request, the measuring in main and the provider are each tested, the button itself is
  read from code.
- Left as found: `citePrompt` calls a video reference "reference image N", and Higgsfield sends videos in their own
  list (`--video-references`); whether the model binds that wording to the video is not known. In `openart.ts` a
  reference whose upload failed leaves a gap that `citePrompt` reads as submitted.

# The programs that come with Cascade are updated and tried from Publisher (2026-12-09; built, proved; committed on `feature/program-updates` and merged into master)

Asked (in Publisher's thread): "Can we build a GUI update tool into publisher that updates and tests the new
dependencies? And then they are included in the new updates?" Then: "You can build both stages now." Publisher's
side and the whole plan are in `D:\Publisher\tasks\todo.md`. This is Cascade's side.

Found:
- Forma did not follow its version. Where it was set up, a Cascade that named a newer Forma kept running the old one
  and said "ready": the fetch only ran from the "Set up Forma" button.
- Forma's version was a constant in `forma-setup.ts`, which Publisher cannot change safely, and what npm gave was
  held against nothing.
- Cascade's tests use stand-ins for every program. They prove Cascade still works, not that a newer Higgsfield CLI
  still answers the way Cascade reads it.
- `fetch-tools.mjs` removed a tool's folder before putting the new one in. Windows refuses to remove a folder with a
  running program in it, and stopped halfway: a fetch while Cascade was open left a tool with half its files.
  Windows does allow such a folder to be moved (tried with a running program).
- A newer Forma can be fetched over one that is running: tried for real (0.4.5 running and answering, 0.4.6 fetched
  over it in 1.6 s without an error, the old process went on answering). Forma has no files a running process locks.
- Forma's maker renamed it: npm marks `forma-3d@0.4.6` "Renamed to sculta-3d". 0.4.6 is the last under the old name.

How it reads to the user:
1. In Publisher, "Programs that come with Cascade" lists voice input, Higgsfield, OpenArt, Node and Forma with what
   their makers have that is newer. "Update and Test" keeps a newer one only when it worked the way Cascade uses it
   and all of Cascade's tests passed with it.
2. After a release that names a newer Forma, every computer where Cascade set Forma up gets it by itself at the next
   start. Nobody clicks "Set up Forma" again. Offline, the Forma that is there keeps working.
3. "Use Them Here" in Publisher can put the new programs in this folder while Cascade is open.

Plan:
- [x] P1 `app/forma.lock.json` (package, version, npm's `integrity`). `forma-setup.ts` reads it, and does not set up
      a download whose fingerprint is another.
- [x] P2 `followForma` (`forma-setup.ts`, wired in `index.ts`): at a start, where Cascade set Forma up and what is
      there is not the version it names, fetch it beside the start of Chat's servers; start Chat's Forma again once
      both are done; 3D Suite's own Forma (`servers.ts`, `before`) and the button wait for the fetch only. A Forma of
      the user's own is left alone. Never fails the start.
- [x] P3 `npm run check:tools` (`scripts/check-tools.ts`, run with `tsx`, a new dev dependency): tries each program
      the way Cascade uses it and prints `passed|skipped|failed<TAB>words`. `--record FILE <names>` notes how they
      answer now, `--compare FILE` holds the newer ones against that. Nothing paid is ever ordered.
- [x] P4 `fetch-tools.mjs`: `swapped` moves the old folder aside, removes it whole once no program in it runs, and
      `restored` puts it back when a swap was cut off.
- [x] P5 Tests: `forma-setup.test.ts`, `check-tools.test.ts` (new), `packaging-tools.test.ts`, `model3d.test.ts`.
- [x] P6 An independent review, its findings fixed (see Review).
- [x] P7 `CONTEXT.md` ("Bundled programs").
- [x] P8 Built-app check `scripts/forma-follow-verify.mjs`: the built app on a throwaway profile with an older Forma.
- [x] P9 Committed and merged into master (Chuck: "Yes"). Master had moved by two commits (9caaa2a, fff9ddb), so
      the commit was put on top of them and everything was run again there (Review, "On top of master").

## Review (2026-12-09; one commit, merged into master)

Changed: `app/forma.lock.json` (new), `app/src/main/model3d/forma-setup.ts`, `servers.ts`, `register.ts`,
`app/src/main/index.ts`, `app/scripts/fetch-tools.mjs`, `app/scripts/check-tools.ts` (new),
`app/scripts/forma-follow-verify.mjs` (new), `app/package.json` and its lock (`tsx`, `check:tools`), the four test
files of P5, `CONTEXT.md`, `tasks/lessons.md`.

What `check:tools` tries, and what it never does:
- Voice input: Windows speaks "The quick brown fox jumps over the lazy dog." into a 16 kHz file and whisper writes it
  down. It passes with 7 of the 9 words in order; blank or other text fails. Two minutes at most.
- Higgsfield and OpenArt: the version, the sign-in, then Cascade's own providers read the models, the workflows and
  the options of a sample of models (12 and 4, the same sample before and after). Every fact read before must still
  be read after; more is fine. Questions go one at a time, and a model that gave no options is asked once more.
  Nothing is generated: the compare says so for a paid service that changed.
- Node: its version, npm and npx, then its npm fetches Forma into an empty folder and it runs Forma.
- Forma: fetched by Cascade's Node into `%LOCALAPPDATA%\cascade-check-tools\forma` (kept between runs), started
  over MCP, builds a three-part table from a script, saves it as a model and a picture; the tools 3D Suite uses,
  the parts with their materials and the size must still be there.
- A program that cannot be tried on this computer is `skipped`, unless the one before could be tried: then `failed`.

An independent review (a second reader given the code, not my view of it; `npm run review` needs `GAB_API_KEY`)
found these. All fixed, each with a test:
- "Could not be tried" after an update passed as skipped also when the version before could be tried.
- Voice input was held against what the older version wrote, not against the sentence.
- A Node update only proved `--version`. It now fetches and runs Forma.
- Forma's line said "was fetched" when the version was already in the check's folder.
- The follow at a start waited for Chat's servers before it fetched, so 3D Suite waited for them too; its decision
  and order lived in `index.ts` and were only tested by reading the source. Now `followForma` in `forma-setup.ts`,
  with unit tests (behind, not behind, the user's own entry, offline, a fetch that cannot begin, a restart that fails).
- The test of "3D Suite's Forma starts after the fetch" passed without the wait. It now starts a Forma whose file is
  not there until the fetch is done.
- `swapped` could strip a folder set aside while a program in it still ran (a Node running npm reads its files
  later). It is now removed whole or not at all, and `restored` puts it back after a swap that was cut off. The
  first test of this passed without the protection (lesson added); it now has a file that the unprotected code removes.
- Background price questions of OpenArt ran beside the option questions; npm's version was read from its first line;
  whisper had no time limit; `tried()` could throw before its `try`.

Evidence:
- `npm test` in `app` (typecheck, then vitest): 369 files passed, 2 skipped; 4438 tests passed, 15 skipped (241 s).
  `model3d-tripo.test.ts` › "Stop on a picture job…", the one that fails under load, passed in this run.
- `npm test` in `core`: 330 passed. `npm run check:fast`: 0 errors (8 warnings, none in changed files: core is untouched).
- Taken out and put back: without `await deps.before?.()` in `servers.ts` the order test fails ("expected [ true, {} ]
  to deeply equal [ false, {} ]"); without `inUse` in `fetch-tools.mjs` the swap test fails (`beside.txt` gone).
- `npm run --silent check:tools` for real on this computer, 25 s, exit 0:
  `passed Voice input b5454 wrote down a spoken sentence word for word.` /
  `passed Higgsfield 1.1.25 gave Cascade its 102 models, 22 workflows and the options of 12 models.` /
  `skipped OpenArt 0.1.1 starts, but OpenArt is not signed in on this computer, so reading its models was not tried.` /
  `passed Node 24.23.0 starts, and so do its npm and npx (11.21.3); its npm fetched Forma 0.4.5, and it ran it.` /
  `passed Forma 0.4.5 was fetched as a team computer fetches it, started, and built and saved a model of 3 parts.`
- Publisher's real "Update and Test" on a scratch clone of this worktree (`node test/real-programs.mjs <clone>
  feature/program-updates whisper higgsfield node forma`, in `D:\Publisher`): done after 408 s, eight steps, one
  commit of the two lists. Its notes: Voice input b5907 word for word; Higgsfield 1.2.3 gave 102 models, 22
  workflows and the options of 12 models, as 1.1.25 did; Node 24.24.0 with npm 11.21.3 fetched Forma 0.4.6 and ran
  it; Forma 0.4.6 built and saved the model as 0.4.5 did. All of Cascade's tests passed in that copy with the four
  new programs.
- Built app (`npx electron-vite build --outDir _verify-build`, removed after): `node scripts/forma-follow-verify.mjs
  --app _verify-build`, 5/5. A profile with Forma 0.4.4 set up by Cascade; after a start `main.log` has
  `forma: now 0.4.5, the version this Cascade names`; the folder holds 0.4.5 with the list's fingerprint; one Forma
  process runs from it; a second start fetches nothing.
- A newer Forma over one that is running, outside the app: 0.4.5 running and answering, `npm install forma-3d@0.4.6`
  into the same folder: exit 0 in 1.6 s, the running one went on answering. Forma brings no `.node`, `.dll` or `.exe`.

On top of master (the evidence above is from 93aa1f0; master then got 9caaa2a "Default Models" and fff9ddb "Edit
video"). Rebased onto fff9ddb: git merged `index.ts` by itself; `CONTEXT.md`, `tasks/lessons.md` and this file had
both sides' text at one place, and both are kept (the "Bundled programs" row is letter for letter the one above).
Run again on that tree:
- `npm test` in `app`: 372 files passed, 2 skipped; 4505 tests passed, 15 skipped (246 s). Core: 330 passed;
  `check:fast` 0 errors.
- `npm run --silent check:tools` for real, 34 s, exit 0: the same five lines as above.
- Built app from that tree: `node scripts/forma-follow-verify.mjs --app _verify-build`, 5/5 (0.4.4 became 0.4.5
  after one start; one Forma process; a second start fetched nothing). Side build removed.

Not done, and why:
- Not shown failing first in a built app: master has no follow at all, and the only build of master on this computer
  is the one in `D:\Cascade`, which is not mine to start. The unit tests and the built-app check are the proof.
- OpenArt's reading of models is not tried on this computer (not signed in). It has nothing newer today.
- No paid generation, by design.

Known limits (for Chuck):
- Two Cascades open on one profile (the dev run and an installed one) share the Forma folder: the one that names
  the newer Forma replaces it for both. Same as the rest of the profile (no single-instance lock).
- A download whose fingerprint is not the list's leaves no Forma to start until a later start of Cascade fetches the
  right one (a fetch that is stopped after three minutes may leave the same). That is the safe side; 3D Suite and
  the MCP list say it is not running.
- Forma's maker renamed it to `sculta-3d` (0.4.6 is the last `forma-3d`). `forma.lock.json` has the package name, but
  the folder name, the server name and the skill say "forma": following the new name is its own piece of work.
- `%LOCALAPPDATA%\cascade-check-tools` keeps the check's Forma (and a small speech model where Cascade has none).

# Chat makes images through the media provider; the Higgsfield MCP line goes (2026-12-09, approved, built, proved with one real picture; committed on master)

Decided by the user: images only (video from Chat stays inside a production; a later batch if wanted); no migration
of anyone's MCP list; the `higgsfield` entry in their own MCP list is turned off for them.

Asked: "Why is chat still using higgsfield mcp instead of cli?" Then: go with the recommendation (give Chat a general
generate tool on the provider path the production tools use, then drop the MCP line from Accounts).

Found:
- Cascade's own generation has been CLI-only since `57195a6` (2026-09-16, `providers/higgsfield.ts` deleted). What is
  left of the MCP: the user's own `higgsfield` entry in `mcp.json` (Chat gets every connected server's tools,
  `index.ts:1108`) and the Accounts line "Chat tools · MCP" (`shared/accounts.ts:62-69`, added 2026-12-08).
- Saved chats on this computer: 16 calls to the Higgsfield MCP in five chats (30 Sept to 22 Oct), all lookups
  (`models_explore` 12, workflow and preset instructions 3, `balance` 1). It never generated. One chat generated through
  the raw OpenArt MCP (10 images, 6 videos), so ad-hoc generation from Chat is real use.
- `settings.ts:307` takes `higgsfield` off the On demand list at every start. On demand would not keep Chat off the
  server anyway: core attaches an on-demand server as soon as the user's message contains its name
  (`core/src/agent.ts:201`), which is exactly when the user asks for Higgsfield.
- Images: `imageGenFn` works with a near-empty production (Mograph does this, `mograph/image-maker.ts:62`). It returns
  bytes; the caller saves the file, keeps the vendor's receipt, fetches a late image and bills it. All of that is
  `createImageMaker`, tied to the Mograph store by five calls. Mograph's images do not go through the job queue.
- Expenses are per production: a generation with no production id is dropped (`ledger.ts:431`).
- Video: `generateVideoClip` in all three providers needs a production, a shot and a source frame; none makes video
  from text alone; the clip is written under the production's `boards/<n>/video/`. A video tool with no production is
  provider work in three files, not wiring.
- A server signed out from Accounts can be signed in again only from Accounts (`mcp.ts:549`, `McpSection.tsx:134`).
  Without its line, a Higgsfield server someone already signed out of would be stuck.
- A fresh install has an empty MCP list: a Higgsfield server is there only where a person added it.

How it reads to the user:
1. In any chat that has a folder: "make me a picture of ...". An approval card says what is ordered ("Make 2 images
   with Higgsfield", the prompts, any files of theirs that are sent). The pictures show in the chat and are saved in
   the folder's `cascade-images/`. The media provider selected in Cascade makes them (Higgsfield CLI, OpenArt CLI or
   OpenArt), with the user's own image model unless they name one.
2. A picture that is not ready in time is not lost and not paid for twice: the receipt is kept, the picture is fetched
   later and saved to the same folder, and the chat says so when it lands.
3. Expenses: when the chat's folder is inside a production, the pictures are in that production's Expenses. Elsewhere
   the chat tells what each cost in credits, and no Expenses page lists them (Expenses are per production).
4. Video: the tool says it makes still pictures only, and that clips are made in the Production Assistant.
5. Accounts: Higgsfield has one line, "Media generation · CLI".
6. MCP Servers: a signed-out server that Accounts does not list has a Sign in button; an "On demand" tick on a server
   named `higgsfield` stays.

Plan:
- [x] C1 `main/image-maker.ts`: Mograph's maker over an `ImageDrawer` (the production the pictures belong to, the
      receipts, saving a picture, a reference's file). `mograph/image-maker.ts` keeps its signature and passes the
      Mograph store. Mograph's image tests stay as they are and stay green: that is the proof the move changed nothing.
- [x] C2 `main/chat-images.ts`: the chat's drawer (the folder's `cascade-images/`, a name never overwrites a file,
      receipts in `userData/chat-images.json`, the production found by folder) and the tool `cascade_generate_images`
      (up to 4 per call; shape, 1k or 2k, transparent, references from the folder, a model only when the user names
      one). The result lists each path and its credits, and what is still on its way.
- [x] C3 `index.ts`: the tool goes to every Chat agent with a folder, outside the film-pipeline gate. Late pictures are
      collected at start and at the next order in that folder; a notice in the chat on screen, when it is in that
      folder, when one lands (any other chat of the folder is not told: see Review).
- [x] C4 What the agent is told: the tool's description (stills only; video is the Production Assistant's; not for a
      film's frames, references or style frames, which have their own tools) and one line in the film skill.
- [x] C5 Accounts: remove `higgsfield-mcp` from the registry. The tests that used that line to prove the MCP adapter
      move to OpenArt's MCP line; `scripts/accounts-verify.mjs` expects 4 lines.
- [x] C6 MCP Servers: Sign in on a signed-out server that Accounts does not list (`mcp:signIn`), so none is stuck.
- [x] C7 `settings.ts:307` removed, with a test that fails before and passes after.
- [x] C8 Tests with a fake generator (nothing sent or charged): saved under its name and never over a file; receipt on
      disk before the wait; a late picture fetched once and billed once; billed to the production the folder is in
      and to none elsewhere; a reference outside the folder refused; not connected says where to sign in. Full suites
      in `app/` and `core/`, `check:fast`.
- [x] C9 Built app (side build): a chat with the stand-in model and a fake Higgsfield CLI orders a picture; the
      approval card, the result in the chat, Accounts and MCP Servers, in screenshots.
- [x] C10 Fresh-eyes review (provider path and the shared maker are touched). `GAB_API_KEY` is not set, so the
      reviewer CLI could not run; an independent read-only review of the diff was done in its place (see Review).
- [x] C11 Live, with the user's OK ("Go ahead with the image test"): one real picture from Chat through the Higgsfield
      CLI. 8/8 checks, 28 seconds, 2 credits (`scripts/chat-images-live.mjs`, see Review).
- [x] C12 `CONTEXT.md` (the Chat image tool; the stale "Higgsfield MCP" mentions), `tasks/progress.md`.

Not doing unless asked: video from Chat outside a production; an Expenses page for Chat; changing anyone's MCP list
by a migration.

## Review (2026-12-09)

Built:
- `main/image-maker.ts` (the maker Chat and Mograph share), `main/chat-images.ts` (the tool and the chat's drawer),
  wired in `main/index.ts`. The tool's pictures show in the chat without opening the call (`shownPictures`,
  `shared/chat-events.ts`, `Transcript.tsx`); any other tool's pictures stay inside the call in Chat, as before.
- Accounts: no line for Higgsfield's hosted MCP server. MCP Servers: a signed-out server with no Accounts line has
  Sign in / Cancel on its row (`mcp:signIn`, `mcp:cancelSignIn`). `settings.ts` no longer unticks On demand for a
  server named `higgsfield`.
- The user's own `higgsfield` entry in `%APPDATA%\cascade-app\mcp.json` is set to `disabled: true` (back on under
  Settings → MCP Servers → Edit → Enable this server).

Found on the way:
- The full suite caught that installed copies of the film skill would never get the new sentence: the digest of the
  version it replaces was added to `PREVIOUS_BUNDLED_SKILLS` (`main/skills.ts`).
- The built app caught that the pictures were saved and not shown: Chat's transcript hid every tool's pictures until
  the call was opened. Fixed for this tool only.
- Independent review (the reviewer CLI needs `GAB_API_KEY`): no behaviour change for Mograph from the move. Four gaps
  in Chat's path, each fixed with a test that failed first: a read error of the receipts file was taken for "no
  receipts" (the next write would have dropped every other folder's); a folder that went away during an order made a
  paid picture read as "nothing was made" and be counted twice later; the card promised a shape and size the OpenArt
  CLI does not take; `null` arguments threw. One older gap in the maker, also fixed: "already in Expenses" was not
  written on the receipt when a finished picture could neither be saved nor fetched at once.

Live (C11, asked for by the user):
- `node scripts/chat-images-live.mjs --app _verify-build`: the side build on a profile of its own, with only the media
  settings copied from the real one, the real Higgsfield CLI and the user's own sign-in. A stand-in model orders exactly
  one picture ("a red paper kite flying high over an empty sandy beach…", 16:9, 1k, the user's own image model).
- 8/8: the card asked first ("Make 1 image with Higgsfield CLI"); the answer came after 28 seconds ("Saved
  cascade-images/kite.png (2 credits)."); `kite.png` is a real PNG of 1574 KB; it shows in the chat; no receipt is
  left; one order, one file; no errors in the window. Credits 3050 before, 3048 after.
- `tasks/screenshots/2026-12-09T13-49-54-222Z-chat-images-live/`: the approval card, the picture in the chat, the
  picture itself, `report.json`.

Left as they are (told to the user):
- The card has "Always allow … this session", like the other `cascade_*` tools, and an autonomous chat is not asked.
  `paid: true` on the tool would ask every time.
- A late picture is announced only in the chat on screen when it is in that folder; otherwise only the file and
  main.log say so.
- Two Cascade windows on one profile can fetch the same receipt twice (the app has no single-instance lock; Mograph
  has the same shape). Quitting while a browser sign-in waits opens the browser again at the next start (same
  mechanism as Accounts).
- The Higgsfield CLI leaves out a shape the chosen model does not list, without saying so.
- The Sign in button is proven by the component test and the manager's sign-in tests; the built app cannot be put in
  the signed-out state without a real browser sign-in, so it is not in the screenshots.

Evidence: see `tasks/progress.md`, entry of 2026-12-09.

# Animatic: reversed clips and shot-number strip labels (2026-12-08, two work orders; built and proved; committed on master 2026-12-09)

Asked: (1) a clip set to Reverse in the Animatic Editor does not play correctly: reproduce, find the cause, fix;
(2) video and image strips show their shot number, not the file name.

Found (built app, `scripts/animatic-verify.mjs`, a 1080p H.264 clip with its frame number burned in; what the monitor
shows is read from the browser's own record of the frames it presents):
- Paused scrubbing over a reversed clip is right at every stop. PLAYING one freezes. A 4 s trimmed reversed clip
  entered through a cut: 0 new frames. A full 8 s one: 13 frames, all in its last half second. Played from its
  middle: the parked frame for the whole run. Entered through a dissolve: frame 0 of the file (outside the trimmed
  range) for the whole clip. As a dissolve's outgoing layer: 3 frames a second.
- Cause: browsers cannot play backwards, so reverse is drawn by seeking a paused `<video>`. The "pin" effect in
  `animatic.tsx` asks for a new seek on every animation frame without waiting for the last one. Chromium starts the
  decode again for each, so while the playhead moves no seek ever finishes (`readyState` stays at 1) and nothing new
  is shown. The time mapping (`clipSourceTimeAt`) is right.
- Measured here, one step backwards: 146 ms on the 1080p original (one keyframe for the clip), 16 ms on a 720p
  short-GOP copy, which is what the Proxies button already makes.
- Also: the next clip's pooled `<video>` is not parked on its first frame, so a cut into a reversed (or trimmed) clip
  starts on a frame from elsewhere; a reversed outgoing layer of a dissolve is only corrected when 0.4 s off.
- Labels: strips show `clip.name ?? file name`. Shot-seeded clips carry `shotId` (sequence clips `sequenceId` +
  `memberShotIds`) and no name, so they show the file name. The convention elsewhere is `Shot ${shot.number}`.

Plan:
- [x] A1 `timeline-preview.ts`: a frame pinner. One seek in flight per `<video>`; the newest wanted time wins; when a
      seek lands, go on to the newest; let go when forward playback takes the element. Unit tests.
- [x] A2 `animatic.tsx`: the active clip (paused, scrubbing, reversed playback) and a reversed dissolve layer go
      through the pinner; no seek per animation frame anywhere.
- [x] A3 Park the upcoming clip's pooled `<video>` on its first frame while hidden, so a cut starts on it.
- [x] A4 Frame boundaries: the reversed mapping must land on the frame the render shows (check against the render).
- [x] A5 A reversed clip's source gets its preview proxy without being asked (the existing proxies job), so stepping
      is at full frame rate; the original steps meanwhile.
- [x] A6 Reverse button's tooltip says what audio does (silent in the preview, reversed in the render).
- [x] B1 `shared/ipc/timeline.ts`: `clipStripLabel` (shot number from the clip's own shot tie; sequence name for a
      sequence clip; file name when there is none). `timeline-editor.tsx` uses it for video and image strips, keeps
      the file name in the tooltip. Audio strips unchanged. Unit + component tests.
- [x] V  `scripts/animatic-verify.mjs` green (R1-R9, L1-L8), full suite, typecheck.

## Review

Reversed clips
- Failure: a reversed clip froze while PLAYING (scrubbing was right). Cause: a seek on every animation frame, so no
  seek ever finished. The time mapping and the saved data were right and are unchanged; no project is migrated.
- Fix: `createFramePinner` (one seek in flight per `<video>`, newest frame wins) drives every stepped picture: the
  parked or scrubbed monitor, a reversed clip while playing, a reversed outgoing layer of a dissolve. The next clip
  waits parked on the frame it opens with. Reversed clips' sources get their 720p preview proxy on their own when
  the Animatic opens (the job the Proxies button runs); until it is ready the original steps, slowly but correctly.
- Found on the way (A4): a parked monitor sampled the source at the playhead's exact time, so on a frame boundary
  (where the editor parks it) a reversed clip showed the frame one past its range and the render's frame minus
  one; a forward clip could slip a frame back on a rounding error. Stepped pictures now sample the timeline FRAME
  the playhead is in (an eighth of a frame in), as the render does. `TimelinePreview` takes the production's `fps`.
- Audio: a reversed clip (and a reversed audio-track clip) is silent in the preview, as before, and reversed in
  the render. The Reverse button's tooltip now says so.

Strip labels
- `clipStripLabel`: a video or image strip tied to a shot reads `Shot <number>` (from `clip.shotId`, never the file
  name); a shot-sequence strip reads the sequence's name; a strip tied to neither (or to a shot since deleted)
  keeps its name or file name. The reverse mark, speed, pitch and proxy notes stay around it. Audio strips are
  unchanged. The file name is in the strip's tooltip (once). A strip under 32 px shows no label, only the tooltip;
  the label sits 8 px in from both edges, clear of the trim handles. No clip data is touched.

Proof
- `node scripts/animatic-verify.mjs --app _verify-build` (built app, twice: proxies blocked, then reopened with
  proxies): 50 passed, 0 failed. Before the fix the same reverse checks: 7 passed, 14 failed (a 4 s reversed clip
  showed 0 new frames). After, on the proxy: 24 frames a second, 0 frames off, never a forward step, longest hold
  33 ms; on the 1080p original 6 to 15 frames a second, right direction and range. The render: all 498 frames of
  the 6 reversed clips match the timeline; 34 parked frames (reversed and forward) match the render exactly.
  Kept: `tasks/screenshots/2026-12-09T01-39-27-063Z-animatic` (before), `…T01-41-53-715Z-animatic` (step timing),
  `…T02-17-10-906Z-animatic` (after).
- `npm test`: typecheck clean; 366 files, 4383 tests passed (2 files, 15 tests skipped, as before).
  New: `test/timeline-strip-label.test.ts`; pinner, proxy-list, stepped-picture and strip-label tests in
  `timeline-preview.test.ts`, `timeline-preview-component.test.ts`, `timeline-editor.test.ts`.
- Committed and pushed to master on 2026-12-09, when the user asked. Before the commit: typecheck clean and the four
  timeline test files 78/78; the built-app run above was not repeated (the files are unchanged since it).
  `app/_verify-build` removed.

# Team install: everything comes with Cascade, and team settings from Cloudflare (2026-12-08, approved; branch feature/team-install, worktree D:\Cascade-team-install)

Asked: a team member installs only Cascade. The CLIs, the MCP servers and whatever else it needs come with it. The
default model and the model exposure settings are set for the whole team and kept up to date from the Cloudflare
storage Publisher already releases to. Each person's Higgsfield, OpenArt and Tripo sign-ins stay their own, and the
shared Anthropic key is handed over separately (never in the installer or the storage).

Found (2026-12-08, on master before this branch):
- Shipped today: ffmpeg (`ffmpeg-static`) and whisper.cpp (`resources/whisper`, fetched unpinned). Not shipped: the
  Higgsfield CLI (`npm i -g`, needs Node), the OpenArt CLI (a PowerShell install script), Node (Forma, `npx` servers,
  `.js` skill scripts), Forma itself, and the Visual C++ runtime every whisper file imports.
- `skills/3d/forma.md` is read from `<resources>/skills/3d` in an installed copy (`index.ts`, `skill:`), but
  `electron-builder.json` ships only spec, oracle, code and production: Forma mode has no skill in an installed copy.
- The installer runs `winget install Gyan.FFmpeg` although ffmpeg is in the package (`build/installer.nsh`).
- The packaged `Cascade.exe` cannot stand in for Node (`RunAsNode` fuse off, `build/afterPack.js`), on purpose.
- Settings are one file read once (`main/settings.ts`); nothing is fetched from the storage but the update notice,
  whose address is only in `resources/app-update.yml` (written by Publisher at build time).
- LLM exposure is a hide-list applied only in the pickers (`hiddenLlmModels`); the list of models is asked from the
  provider each time, so a model the provider adds shows for everyone until someone hides it.

Decided with the user: Forma is set up by Cascade on first use (a click: it is GPL, so the user fetches it from npm
and it stays a separate program); Blender stays the one optional install; the default model is a default people can
change, the exposure settings are locked; LLM exposure for the team is an allow-list that main enforces.

Plan:
- [x] T1 `app/tools.lock.json` (version, address, SHA-256 per tool) and `scripts/fetch-tools.mjs`: whisper (pinned),
      the Higgsfield CLI, the OpenArt CLI, Node with npm, and the Visual C++ runtime beside whisper. `--check <dir>`
      proves an unpacked installer holds them. Replaces `fetch-whisper.mjs`.
- [x] T2 `electron-builder.json`: the three new folders and `skills/3d`; `installer.nsh` loses the winget step. A
      test ties the lock file, the builder file and the fetch script together.
- [x] T3 `main/bundled.ts`: where a program that came with Cascade is. The CLI finders use it after an explicit path
      and before PATH; whisper's finder uses the same list.
- [x] T4 Cascade's Node is on PATH (after the computer's own) for what Cascade starts.
- [x] T5 Team settings, shared (`shared/team-settings.ts`): the file's shape, the keys it may carry, validation.
- [x] T6 Team settings, main (`main/team-settings.ts`): read from the storage at start and with the update check,
      last good copy kept, a bad file ignored. `settings.ts`: locked values overlay what is read and are never
      saved; a default is applied once each time the team changes it.
- [x] T7 LLM allow-list: `settings.ts` records the models a provider listed; main never runs a chat on a model the
      team does not allow; the pickers show only allowed ones.
- [x] T8 UI: "Set by your team" on what is locked (Models, Model Exposure, Model Customizer), live when the file
      changes. First run opens on the key when the team chose the provider.
- [x] T9 Forma set up from 3D Suite: one click installs the pinned `forma-3d` with Cascade's Node, adds it to the
      MCP list, ticks it for 3D Suite. The page and `NO_TOOLS` say so.
- [x] T10 Publisher (D:\Publisher): the build fetches and checks the tools; a Team settings card reads this
      computer's Cascade settings, shows what would change, and publishes `team.json`.
- [x] T11 Proof: full suites, a real installer built and unpacked, the built app against a local stand-in storage.

Not doing: Blender setup, a shared-key proxy, managed command (stdio) servers pushed from the storage.

## Review (2026-12-08; nothing committed: worktree `D:\Cascade-team-install`, branch `feature/team-install`)

Built as planned, with these differences:
- T6/T8: the computer that makes the team's settings is marked by a file Publisher writes (`userData/team-maker.json`),
  not by a setting or a switch in Cascade. There nothing of the team's applies.
- T7: the allow-list is per provider and names only the provider the admin's Cascade is on. A provider the team does
  not name is unrestricted.
- T8: `TeamView.locked` is the six Model Customizer keys; `lockedLlm` lists the providers with an allow-list. With the
  media keys locked the Model Customizer shows "Set by your team" in place of the whole editor, so a team member
  cannot edit the expense price rules or the Higgsfield credit value there either (they are not team settings yet).
- T9: Forma is whole only once `forma-3d/cascade-forma.json` is written (after npm ends), so a fetch that was cut short
  is done again. The strip's button is also offered on an error ("Set up again"): it fetches again if needed and names
  the entry with the Node of this install.
- T10: Publisher refuses to release a branch that has no `fetch:tools`, and refuses to publish team settings from a
  computer that has never published them once a `team.json` is online (its Cascade follows the team's settings, so its
  own are unseen). Moving that role to another computer is by hand for now (Publisher's README).

Fresh-eyes review: `npm run review` needs `GAB_API_KEY`, which is not set here, so an independent reviewer agent read
the spec and the code without my notes. It found 11 defects and 6 suspicions. Fixed: the background model went round
the allow-list (titles and compaction ran on the provider's cheapest model); agents were rebuilt only once the whole
app was idle (now: idle chats at once, an answering chat at the end of its turn); the allow-list was cut at 500 while
2000 were recorded (one limit now, `TEAM_MAX_MODELS`); a provider named without a usable list was dropped, which
lifted the rule (now the file is refused); Publisher could publish a following computer's empty settings over the
team's; a half-fetched Forma was trusted and an error had no retry; the generation forms' default values and the node
graph's option schemas were stale after a change; `setModel("")` was ignored under a list; the Settings sections
fetched twice and showed the unlocked state for a moment; the judge's model was checked only at its first call (now
when the loop starts as well). From the suspicions: an installed copy no longer looks for its programs in the folder
it was started in, and Publisher refuses a file larger than Cascade reads. Left as they are, on purpose: a person can
lift the lock on their own computer (it is a team convention, not a security boundary); `published` has no upper
bound (an admin clock set in the future holds later files back until that date); Forma's own dependencies are
whatever npm resolves for 0.4.5; the Visual C++ files beside whisper are copied from the build computer.

Proof:
- App: `npm test` (typecheck, then vitest) 365 files, 4354 passed, 15 skipped. `model3d-tripo.test.ts` › "Stop on a
  picture job says Tripo cannot cancel it" failed in two of the four full runs, both times while another heavy job ran
  beside it; it passes alone (43/43) and in the full runs with nothing else running. That file and the Tripo source are
  the same as on master.
- Core: `npm test` 31 files, 330 passed; `npm run check:fast` 0 errors.
- Publisher: `npm test` 36 passed (stand-ins; nothing went online).
- Built app, `node scripts/team-verify.mjs` (new): 21/21. A first start has the team's provider and opens Settings on
  Providers; Default LLM lists only the allowed models; a chat ran on the team's default and its title on the cheapest
  allowed model (the stand-in API saw `claude-opus-5-5, claude-sonnet-5-5`, never the cheaper model outside the list);
  nothing locked reaches `settings.json`; a wider list keeps the user's choice; a changed default is taken; a newer bad
  file and an unreachable storage leave the last good copy in force; the marked computer gets everything back; one
  click set Forma up for real (npm, 5 s, 4 tools). Screenshots: `tasks/screenshots/2026-12-08T23-43-50-760Z-team/`.
- Installer, built the way Publisher builds it (`--win nsis`, `-c.publish.url=…`): `Cascade Setup 0.6.5.exe`, 174 MB.
  `fetch-tools.mjs --check release/win-unpacked/resources`: "All 4 tools are in…". Run from there: Node v24.23.0 with
  npm 11.21.3, `hf` 1.1.25, `openart` 0.1.1, `whisper-cli`. `resources/app-update.yml` has the `url:` line.
- Installed build, `team-verify.mjs --packaged release/win-unpacked` against an https stand-in at that address: 9/9.
  It asked `…/cascade/team.json` beside its own `latest.yml`, applied it, and found whisper in its own `resources`.
  Screenshots: `tasks/screenshots/2026-12-08T23-43-30-767Z-team-installed/`.

Not proven: a Windows computer with nothing installed. This one has Node, ffmpeg, the Visual C++ runtime and the
Higgsfield CLI, so "nothing else to install" rests on the packed files and on Cascade's own copies being found first.
Publisher itself has not built this branch (it builds committed work only, and nothing is committed).

# Accounts: sign in and out of Higgsfield, OpenArt and Tripo from Settings (2026-12-08, approved; building on master)

Asked: in Settings → Models & Providers, add Higgsfield, OpenArt and Tripo (and any provider added later), so users
can sign out and sign in to different accounts, by OAuth or whatever each provider needs.

Found:
- Models & Providers today is LLM-only: Providers (API key), Models, Model Exposure (`settings/registry.tsx:62`).
- Each media vendor has more than one sign-in, each stored apart, so they can be on different accounts today:

  | Vendor     | Sign-in                         | Used by                         | Stored in                                  | How to sign in today |
  |------------|---------------------------------|---------------------------------|--------------------------------------------|----------------------|
  | Higgsfield | CLI (`hf.exe`, OAuth PKCE)      | media generation                | the CLI's own credentials file             | `higgsfield auth login` in a terminal |
  | Higgsfield | MCP `mcp.higgsfield.ai/mcp`     | Chat's tools only               | `userData/mcp-auth/higgsfield.bin`         | browser pops up when the server connects |
  | OpenArt    | MCP `mcp.openart.ai/mcp`        | media generation (MCP) and Chat | `userData/mcp-auth/openart.bin`            | browser pops up when the server connects |
  | OpenArt    | CLI (`openart`, OAuth PKCE)     | media generation (CLI)          | `%USERPROFILE%\.openart\cli-credentials.json` | `openart login` in a terminal |
  | Tripo      | app-owned MCP (OAuth)           | 3D Suite                        | `userData/model3d/tripo-auth/`             | "Sign in to Tripo" in 3D Suite |

- No sign-out exists anywhere except Tripo's (3D Suite). For an MCP server the only way out is deleting the `.bin`.
- Worse: every MCP reload (startup, saving the MCP config) opens the browser for any server without a sign-in
  (`mcp.ts:316-345`). So a sign-out built on "delete the tokens" would pop the browser at the next start.
- CLIs (probed, `higgsfield 1.1.25`; OpenArt from its README): `higgsfield auth login [--port]` opens the browser
  itself and prints `If browser does not open, visit: <url>`; `higgsfield auth logout` prints `Logged out.`;
  `higgsfield account status --json` gives email, plan and credits. OpenArt: `openart login`, `openart logout`
  (revokes and clears), `openart account --json`. Neither needs a terminal or an API key.
- The CLI binaries are spawned shell-free (`cli-run.ts`), with no way yet to keep a long-running login or cancel it.
- Two `McpManager`s read the same `mcp.json` and the same `mcp-auth/` files: Chat's (`index.ts:7642`) and 3D Suite's
  (`model3d/servers.ts:30`). A sign-out must reach both (lesson: a second caller of a one-owner subsystem).
- Switching accounts: every one of these is a browser OAuth flow, and the vendor's website session stays signed in.
  Signing out here and in again silently picks the same account unless the vendor is told to show its login page.

How it reads to the user:
1. Settings → Models & Providers → **Accounts**, right under Providers. One card per vendor; one line per sign-in,
   named by what it is for ("Media generation · CLI", "Chat tools · MCP", "3D Suite").
2. Each line says who is signed in when the vendor tells us (email, plan, credits), or "Signed in" when it does not,
   and has Sign in, or Switch account and Sign out. While a browser sign-in runs: "Waiting for the browser…", Cancel,
   and "Open the sign-in page again" (the link the CLI printed, or the OAuth page).
3. A sign-in that is not set up says why and offers the fix: CLI not installed (install hint, link to CLI Tools),
   MCP server not in the config (an "Add OpenArt" button that adds the server and signs in).
4. Switch account says plainly that the browser may still be signed in to the vendor's website, with a link to it.
5. Signing out or switching while that vendor has jobs running or pending asks first: those jobs belong to the
   account they were started on and may not be fetchable from another one.

Plan:
- [x] B1 Registry (`shared/accounts.ts`): the vendors and their sign-ins as data (kind `cli` | `mcp` | `app`, label,
      purpose, website, CLI login/logout/status argv, MCP host). Adding a vendor later = one entry here, plus an
      adapter only if it is a new kind. A test fails if a media provider id (`PROVIDER_IDS`) has no sign-in row.
- [x] B2 MCP sign-out that stays signed out:
      - `McpOAuthProvider` keeps a `signedOut` flag in its encrypted file. Sign-out deletes the tokens and sets it;
        the client registration stays (as Tripo does), so signing in again does not register again.
      - `McpManager`: a signed-out server is not connected at reload (no browser, no request) and reports a new
        status, `signed-out`. New per-server `signOut(name)` / `signIn(name)` that touch only that server (close
        it, drop its tools; or connect it interactively, with a cancellable listener instead of the bare 3-minute
        wait). Both managers sharing `mcp.json` drop the server on sign-out.
      - After either: model re-discovery and agent reset run, as after a reload today. McpSection renders
        `signed-out` ("Signed out · sign in from Accounts").
- [x] B3 CLI login runner (`cli-run.ts`): a long-running, cancellable spawn (10-minute cap) that reports the URL the
      CLI prints. Cancel kills the process (it holds the loopback port). Logout and status reuse the existing runner
      and `get*CliStatus`. After a change: the vendor's model catalog and credits are re-read, and the
      `cascade:media-provider-changed` event fires so pickers follow the new account.
- [x] B4 Tripo: the Accounts line drives the existing connection (`signIn`, `cancelSignIn`, `signOut`, busy guard);
      3D Suite's own button stays and both show the same state (one connection, one event).
- [x] B5 Switch account: sign out, then sign in asking the vendor for its login page (`prompt=login`) where a live
      check shows the vendor honours it (Tripo's server is an Ory Hydra, which does); where it does not, or for the
      CLIs (they build their own URL), the note and the website link from point 4 above.
- [x] B6 `accounts:*` IPC (list, signIn, cancelSignIn, signOut, add MCP server) and one `accounts:event` push, so
      the section, 3D Suite and the MCP list never disagree. Status reads run in parallel, one vendor never blocks
      another, and nothing opens a browser except a click.
- [x] B7 UI: `AccountsSection` in the registry (search keywords: account, sign in/out, log in/out, login, logout,
      oauth, switch, higgsfield, openart, tripo, credits). CLI Tools' "run `higgsfield auth login` in a terminal"
      hints and the CLI auth hints in error messages point to Settings → Accounts instead.
- [x] B8 Tests: registry coverage; signed-out MCP server is never connected and never opens a browser at reload;
      sign-out reaches both managers; sign-in after sign-out reuses the client registration; CLI login cancel kills
      the process and reports cancelled; URL parsing from the CLI's output; switch-account warning when jobs are
      running; settings search finds the section.
- [x] B9 Built-app check (side build, `ui-verify.mjs`): the section with stand-in vendors (fake CLI, local OAuth
      stand-in as `tripo-connection` tests use), sign-in, cancel, sign-out, restart signed out without a browser
      opening. Screenshots in light and dark.
- [ ] B10 Live check with you at the keyboard (opens your browser): Higgsfield CLI sign out and in, OpenArt MCP
      sign out and in, Tripo switch account. Nothing paid.

Not doing: changing which vendor generates media (stays in Media & Storage), workspace selection inside an account
(Higgsfield and OpenArt both have one; a possible follow-up), token revocation at the vendor beyond what
`openart logout` already does.

## Review (B1–B9 done 2026-12-08; B10 waits for the user)

Built as planned, with these differences:
- B3: main broadcasts `media:modelsChanged` after a sign-in, but the top bar's media status and the node graph's
  pickers listen only for the renderer's `cascade:media-provider-changed`. Accounts now fires that event when a
  sign-in or sign-out ends (pinned in `settings-panel.test.ts`). Without it they waited up to 60 s for their poll.
- B5: the built-app check found that `prompt=login` *replaced* the `prompt=consent` the MCP SDK sends with
  `offline_access` (OpenID Connect requires it for a refresh token). Switch account now sends `prompt=login consent`
  (`mcp-auth.ts`, new test in `tripo-connection.test.ts`, lesson added). The unit tests had missed it because their
  stand-in asked for no `offline_access`.
- B6: the push is `accounts:changed`. "Add MCP server" is part of `accounts:signIn`, not a channel of its own.
- B7: the CLI auth hints name both ways: Settings → Accounts, or the CLI command in a terminal.
- B9: `app/scripts/accounts-verify.mjs` (not `ui-verify.mjs`), with `app/test/fixtures/fake-account-cli.cs` as the
  CLI stand-in. It is compiled with the .NET Framework's csc.exe, because the app spawns CLIs shell-free and needs a
  real .exe. 9/9 checks pass (with the workspace step below):
  `tasks/screenshots/2026-12-08T20-55-53-736Z-accounts/` (dark and light, the confirm dialog, switching, choosing a
  workspace, after a restart). The hosted MCP lines' own sign-in is not pressed there, because that would open the real vendor's page.
  It is covered by `mcp-accounts.test.ts` (the real McpManager against the OAuth stand-in) and by B10.

Proof: `npm run typecheck` clean; `npx vitest run`: 348 files, 4042 passed, 15 skipped (one test more than before
the Review: the Tripo switch-account test; the settings-panel test gained an assertion).

B10 live check, first round (user, 2026-12-08): everything worked except the Higgsfield CLI. The browser signed in,
but the line stayed signed out. Cause, probed on the user's CLI (read-only commands only): the new account belongs to a
workspace (Ultra plan) and none was chosen. Higgsfield then refuses `account status`, `generate cost`, `generate list`
and `account transactions` with exit 3 and `{"error_type":"workspace_membership_required"}`; only `model list` works.
`getHiggsfieldCliStatus` read every failure as signed out. Fixed:
- [x] that reply reads as signed in with a workspace to choose; the account's workspaces come from `workspace list --json`
- [x] the line says why it cannot generate yet and offers the workspaces; **Use workspace** runs `workspace set <id>`
      (only an id the CLI listed), then reads the account again (`accounts:setWorkspace`)
- [x] a generation refused for this reason says to choose a workspace in Accounts, not to sign in; CLI Tools says the same
- [x] tests: the status reader on the probed replies, the accounts module, the section, the generation hint; the
      built-app check's fake CLI can require a workspace (check 5b)
- [ ] the user clicks **Use workspace** on their own account (not done for them: it picks the billing workspace)

Also asked: the Models tab is now **Default LLM** (title and search words; its id stays `models`, so links into it
still work). `anthropic-verify.mjs` opens it by the new name.

Open: B10 (unchecked above). It also shows whether Higgsfield's and OpenArt's hosted sign-in pages honour
`prompt=login`. If one does not, its line keeps the "sign out on <site> first" hint that the CLIs already show.

# UVs packed by material (2026-12-08, approved: "Yes"; built and proved; on `feature/refine-loops`, not committed)

Why: the paid run below showed that Tripo bakes one texture per part/material. Packing every part into one square cost
the small parts nearly all of their texture (the targets kept under 1% of a 256² texture).

The rule: parts that share a material (by material name) must not overlap: they are packed together in one square.
Each material has a whole square of its own. A one-material model is still packed into one square.

- [x] B1 `glb-stats`: `uvShared` is measured within each material, not across the whole model.
- [x] B2 `uv-pack`: UV sets are grouped by material (a set that uses two materials joins both groups). Each group of 2
      or more sets is packed into its own square, and a group of one set keeps Forma's layout. `UV_PACK_VERSION` goes
      to 2.
- [x] B3 Words:
      - the panel: "Parts that share a material overlap each other (95%)"; "Packed by material: 5 parts, 5 materials, no
        overlap"; one material: "Packed together: …" as now;
      - the gate's refusal, Add UVs' result and the panel note;
      - the agent's prompt and tool text, the script header, forma.md and CONTEXT.md.
- [x] B4 Tests:
      - the box fixture gets a shared `material` option;
      - five parts with five materials are ready as they are (nothing packed);
      - two materials over three parts: only the shared one is packed;
      - existing tests use one shared material.
- [x] B5 Built app: `model3d-tripo-verify` 4e becomes an oak foot and top plus a steel post. The oak parts are packed
      together, the post keeps its whole square, and the panel says "Packed by material: 3 parts, 2 materials". Then the
      full suite, typecheck, build, and the other built-app checks.
- [x] B6 Your gallery: put crash-test-dummy-forma's .glb and .forma back from `before/` (each part in its own square,
      as the new rule leaves it). Keep the packed copies beside them as a backup. The picture stays: same shape.

## Review (2026-12-08)

- Tests: 358 test files pass (2 skipped), 4,250 tests; typecheck clean; build clean.
- Tests that fail with the old whole-model measure put back (mutation check): 4 tests fail, as they should:
  - different materials are ready with nothing packed;
  - two materials over three parts;
  - the verdict's words;
  - Add UVs leaving each part its own square.
- The built app, all rerun after the build:
  - `model3d-tripo-verify.mjs`: 13/13. In 4e the panel reads "Packed by material: 3 parts, 2 materials, no overlap".
    Measured by the script itself:
    - the oak parts overlap each other 0%;
    - the steel post still covers 44% of its square alone, over the oak's (38% overlap across materials), so it was
      not packed with them;
    - nothing reaches past the square, and the shape's box is unchanged.
  - `refine-verify.mjs`: 11/11 at `--scale 1` and at `--scale 1.5`.
  - `pa-suites-verify.mjs`: 51/51.
  - `ui:verify`: no errors.
- Your gallery: crash-test-dummy-forma.glb and .forma are the originals again (the .forma's hash matches the .glb).
  The app's own checks read it as "Packed by material: 5 parts, 5 materials, no overlap", with nothing to pack. The
  packed copies from the paid run are in `tasks/screenshots/2026-12-08T18-34-57-pack-texture-live/packed-v1/`.
- A script saved by UV pack 1 still reads as packed (`scriptUvPack` takes both notes; tested).
- A lesson in lessons.md: "works either way" must count the cost in each case.

# Image Suite history and models; 3D Suite: refine toward the goal, fresh pictures, UVs packed together (2026-12-08, approved; built and proved, the paid run done; the packing is now by material, above; on `feature/refine-loops`, not committed)

Asked: (1) what "Starting from" and "Start fresh" in Image Suite are for: when nothing is being edited, History should not be
a tree; (2) Image Suite's models sometimes don't load until the provider is switched and back: probe or refresh them
whenever the suite opens; (3) 3D Suite refinement passes should carry the original prompt and reference picture, so the
model has a visual goal; (4) a .glb edited and written over keeps its old preview picture: refresh it, automatically or
by right-click; (5) Forma's UVs are packed one part at a time: pack all parts together for Tripo texturing.

Found:
- (1) Every submit is filed under the image shown when it was made (`branchParentId`, ImageSuite.tsx:92/313/342/350).
  In Generate that image is never used: the tree is only filing. "Starting from X" says where the next image will be
  filed; "Start fresh" files it as a new group (SuitePromptPanel.tsx:154-170). So a new, unrelated picture made while
  another is selected lands under it as a "variation". Edit and Upscale already record their real source
  (`sourcePath`, or `sourceRefId`), which is what a tree should show.
- (2) The suite's models come from ProductionWorkspace's `mediaModels`. They load only on steps 2 and 3, on a
  production change, or on a provider or models-changed event (ProductionWorkspace.tsx:921-971). Opened from another
  step, the suite gets whatever was loaded last, often nothing, until a provider switch fires the reload: the
  switch-and-back the user does. `mediaOk` is also set on step 3 only, so the suite can't tell that the provider is down.
- (3) A loop's brief starts as "Improve the model “X”: keep its size…" (refine-format.ts:97), with nothing from the
  request that made the model.
  - The reviser gets text only (`run.send(r.message)`, session.ts:1258).
  - The judge sees the candidate's and the best's views, never a goal picture (judge.ts).
  - The gallery records who made a model and when (`Model3dMade`), not what was asked.
  - In 4521 Rolltek, crash-test-dummy-forma was made by "Try again, but use Forma instead". The goal is in the message
    before it: "@[Crash Test Dummy] Create this crash test dummy in an A-Pose". So the brief needs the chat messages
    that led to the model, not only the last one.
  - The user's loop today (mxexjrxg-d17xlk) ran with the generic brief and no picture.
- (4) Gallery pictures load as `?v=<newest file's mtime>`, so a picture changed on disk shows at once. Nothing makes a
  new picture, though. crash-test-dummy.glb was written by "Khronos glTF Blender I/O v5.2.40" at 11:59; its
  crash-test-dummy.webp is Tripo's, from 09:17, and still shows the model from before the edit. The side panel's 3D view
  (three.js, `viewer.ts`) already draws any .glb, textures included.
- (5) The gallery's crash-test-dummy-forma.glb (Add UVs, 17:04 UTC): each of the 5 parts fills its own 0-1 square.
  Put in one square, 95% of the used texels are claimed by two or more parts.
  - Forma 0.4.5's `unwrap()` packs one solid's charts into 0-1. It has no option to pack several parts together (its
    docs and the strings in forma.wasm), and joining the parts would change the shape.
  - This morning's UV check measures overlap within each part only. That rested on "Tripo paints one texture per part",
    which was measured on models Tripo unwrapped itself, never on a multi-part model carrying our UVs. The paid A/B run
    never happened, and main.log shows no Tripo job since Add UVs. If Tripo bakes one texture for the whole model,
    every part paints over the others.
  - Packing all parts together is right in both cases: it works for one texture and for one texture per part.
  - Blender's documented steps (every part selected, then Smart UV Project) already pack them together.

## Decisions (mine; change any when approving)

1. History is a tree only where one picture was made from another.
   - An Edit or Upscale of an Image Suite picture sits under that picture.
   - A Generate is always a new top-level row. So is an edit of a reference or a frame: its source is not in History.
   - The parent comes from the entry's own source, never from what was selected. History groups by that rule when it
     is drawn, so the existing history regroups (old Generates filed under a selection move to the top level) without
     rewriting the file.
   - The "Starting from … · Start fresh" banner and `branchParentId` go. In Edit and Upscale the "Image to edit" box
     already shows the source.
2. Opening Image Suite reloads its models, its upscale list and the provider's state, every time it opens. That
   includes a production reopening with the suite in front.
   - While the models load, the model box says "Loading <provider> models…" and Generate says why it's off.
   - If the list is still empty after loading, the box says "No image models from <provider> yet" with a Refresh
     button. Refresh re-runs discovery (`refreshModelProbe`), the same as Settings' Refresh.
   - Models that arrive later (`media:modelsChanged`) fill in, as now.
3. A refinement loop works toward what was asked.
   - The gallery records what was asked for each model it saves: the user's 3D chat messages up to the one that saved
     it, since the last "New chat", capped at 6 messages / 4,000 characters. Each message keeps its pictures: tagged
     references by name and file, attached pictures by their saved file in `3d/pictures/`.
     - Saving the model again records the newer messages too.
     - A Mograph run records its brief and pictures.
     - Accept "as new" copies the record of the model it came from.
   - Pictures attached to a 3D chat message are always saved in `3d/pictures/`. Today they are saved only when Tripo
     is connected.
   - Older models without a record: their chat transcript gives the user messages before the first tool call that
     names the model. When there are none (the chat was cleared), the brief starts generic, as now.
   - The setup:
     - The brief opens with "Match what was asked in the 3D chat:", then each message on its own line, @ tags as
       written, then the keep-the-size line. It stays editable.
     - The brief box gets the @ menu used in every other prompt box, and its tags show their pictures.
     - "Goal pictures" shows the brief's tagged pictures plus the chat's attached ones as thumbnails, each removable,
       with "Add picture…" for a production reference. One line: "Sent to the builder and the judge with every pass."
       It says so when the builder model can't see pictures.
     - The cost estimate counts the pictures.
   - At Start the loop copies its goal pictures into its own folder (`<loop>/goal/`), so a resume, a Continue or a
     deleted reference keeps them.
   - Every revision request carries the goal pictures.
   - The judge gets them first, as "Goal" (not scored), with a rule: "The goal pictures show what the brief describes:
     judge the shape, proportions, pose and parts against them. Their lighting, photo texture and background are not
     part of the goal."
   - The setup and controller are shared, so Blender and Mograph loops can add goal pictures too. Only Forma models
     start with them filled in (they are the only models with a record).
4. A picture older than its .glb is refreshed.
   - Stale means the .glb is newer than the model's picture by more than a minute. One pure function
     (`pictureStale`). Tripo writes both files seconds apart; Forma writes the picture after the .glb.
   - Add UVs writes the picture again with the .glb, so its own write never reads as stale.
   - The renderer draws the picture with three.js: the viewer's lights and background, a three-quarter view, 1024².
     IPC `model3d:savePreview` writes it over the model's picture, in that picture's own format (no picture yet:
     `<stem>.png`). It writes only if the .glb is still the one that was drawn.
   - Automatic: when the gallery is read (on opening, after a request, when the window gets focus), each stale model
     is redrawn, one at a time. Its card says "Updating the picture…".
   - Manual: right-click a model's picture (in the gallery or the side panel) → "Refresh picture", whatever the times.
5. Cascade packs every part's UVs into one square itself.
   - New `main/model3d/uv-pack.ts`, pure over a .glb:
     1. find each part's UV islands;
     2. scale each island so every part gets the same texture detail per metre (its 3D area against its UV area);
     3. pack all islands of all parts into one 0-1 square (MaxRects, 90° turns allowed, Forma's 1% gap);
     4. change only the UV numbers. The geometry bytes stay byte for byte, which is checked.
     The same file in always gives the same file out.
   - Add UVs becomes Forma's `unwrap()` of each part, then Cascade's pack.
     - The `.forma` header says so: "after export, Cascade packs every part's UVs into one square", and its Rebuild
       line says it too.
     - Every place Cascade writes a .glb from Forma applies the pack when the parts have UVs: `scripted()` (the chat's
       exports, before the hash is taken), Add UVs, and the refine loop's capture and Accept. A rebuild from the script
       therefore still gives the gallery's .glb byte for byte.
   - The texture gate measures overlap across the whole model.
     - Parts that overlap each other are refused, before anything is uploaded, with the fix. For a Forma model: "Pack
       UVs together". For other models: the Blender steps (select every part first).
     - The card says "UVs: packed together, 5 parts in one square, no overlap".
   - A model with this morning's per-part UVs (crash-test-dummy-forma) reads "Each part has its own square: they
     overlap". Its button says "Pack UVs together" and runs Add UVs, which skips the unwrap when the script already
     has it.

## Plan

- [x] I1 History from sources (Image Suite).
      - `suite-history.ts`: the parent is the entry whose `outputPath` is this entry's `sourcePath`; a Generate never
        has one.
      - `suite:generate` writes that `parentId`.
      - Drop `branchParentId`, the banner, its CSS and `onStartFresh`.
      - Tests: suite-history regroups an old file; a Generate made while another image is selected is top level; an
        edit of an edit sits under the first picture.
- [x] I2 Models on entry.
      - ProductionWorkspace: an effect on `panel === "image"` reloads the models, the provider and `mediaOk`, with a
        `modelsLoading` flag passed to the suite.
      - Image Suite: the loading and empty states, and Refresh.
      - Tests: opening the suite from step 1 loads the models; the empty state's Refresh calls `refreshModelProbe`; a
        later `media:modelsChanged` fills the box.
- [x] M1 What was asked.
      - `Model3dMade.asked?: { text, pictures: { name, file }[] }[]`, recorded by `note()` from the request being run.
        The Mograph run, Accept "as new" and the transcript backfill fill it too.
      - Attached pictures are always kept.
      - Tests: the dummy's two-message chain and its picture; a cleared chat; a Mograph run.
- [x] M2 Goal in the loop.
      - `RefineLoop.goal?: { pictures: { name, file }[] }`, copied to `<loop>/goal/` at Start and kept by Continue.
      - `ReviseRequest.pictures`, which `refineRun` attaches to the message.
      - `callJudge` puts the "Goal" set first, with the rule.
      - `estimateLoop` counts the pictures.
      - Tests (fake backend and stand-in): the reviser's first message carries the pictures on every pass; the judge's
        parts begin with Goal; a resume after deleting the reference still has them.
- [x] M3 The setup: the brief prefilled from `asked`, the @ menu in the brief, and the Goal pictures row (remove, add,
      the vision note). Panel tests.
- [x] M4 Fresh pictures.
      - `pictureStale()` in shared/model3d.ts.
      - Renderer `renderModelPicture()` in viewer.ts, sharing its scene setup with the viewer.
      - IPC `model3d:savePreview`, with the .glb guard.
      - The auto queue and the right-click item (card and panel).
      - Add UVs writes the picture again.
      - Tests: stale or not by times; savePreview refuses when the .glb changed; the queue redraws only stale models.
        Built app: write a different .glb over a model, focus the window, and the picture changes.
- [x] M5 UVs packed together.
      - `uv-pack.ts` (islands, texel density, MaxRects, writes the UVs in place, updates the accessors' min/max).
      - The hook after every Forma .glb export; the header line.
      - `glb-stats` gets whole-model overlap; `uvVerdict` its words; the gate and the card.
      - The "Pack UVs together" button and Add UVs skipping a second unwrap.
      - Tests: fixtures with overlapping parts; the dummy's real file (copy) packs to 0% overlap with the geometry bytes
        unchanged; replay plus pack gives the same bytes; the refine loop's Accept is packed; the gate refuses parts
        that overlap each other.
      - Blender 5.2 headless opens the packed dummy and its UVs check out.
- [x] P Proof.
      - Full suite, typecheck and build.
      - The built app on a side build: `model3d-tripo-verify.mjs` with Pack UVs together and the stale picture, and
        `refine-verify.mjs` with a goal picture (the stub model records what it was sent), at `--scale 1` and `1.5`.
      - `ui:verify` and an independent review.
      - CONTEXT.md and lessons.md.
      - Live, paid, on your go-ahead: texture crash-test-dummy-forma once with its UVs packed together (2 Tripo jobs:
        import and texture) and compare it with the 14:21 texture.

Not in this plan (say if wanted):
- Packing the UVs of a non-Forma model in Cascade (a Blender export with one square per part). The gate refuses it and
  gives the Blender steps instead.
- Attaching the best candidate's own views to each revision (the reviser can render them with Forma itself).
- A "drafted by the model" brief (one cheap call that condenses the chat); the plan's prefill is the messages as typed.

## Review (2026-12-08)

Built and proved: I1, I2, M1–M5.
- Tests: 358 test files pass (2 skipped), 4,246 tests; typecheck clean; build clean.
- The built app, rebuilt after the last change (the "Pack UVs together" note), all rerun:
  - `refine-verify.mjs`: 11/11 at `--scale 1` and at `--scale 1.5`, with the new goal checks:
    - 1g: the setup's brief is the 3D chat's message, and the pasted picture is a goal picture;
    - 2g: every revision call carries the goal picture and its line, and every judge call has the goal first, with
      the rule; the loop keeps its own copy;
    - 3g: a model saved as new keeps what was asked.
  - `model3d-tripo-verify.mjs`: 13/13, with two new checks:
    - 4e: a two-part Forma model's Add UVs packs both parts into one square; the script measures 0 overlap on its
      own;
    - 4f: a .glb written over a model gets its picture drawn again when the window comes back ("Updating the
      picture…"), once; "Refresh picture" draws it now.
  - `pa-suites-verify.mjs`: 51/51.
  - `ui:verify`: no renderer or main errors.
- Blender 5.2 headless opens the packed dummy: 5 parts, one UV map each, inside 0–1. Re-exported, its parts overlap
  each other 0% (95% before).

Live, paid (your go-ahead; `tasks/screenshots/2026-12-08T18-34-57-pack-texture-live/`, with the originals in `before/`):
- The real crash-test-dummy-forma: "Pack UVs together" took its parts' overlap from 95% to 0%, with the same vertices
  and triangles. The panel read "Packed together: 5 parts in one square, no overlap".
- The model asked for a texture. Its first call, Add UVs, was refused because the UVs were already packed (free). The
  paid card was right: the UVs line, the credits, and Deny / Allow once. Import took 9 s, the texture 38 s, 65 s in
  all. The cost was $0.19 for the model plus 2 Tripo jobs.
- Tripo kept our UVs exactly: the same 5 meshes, vertex and triangle counts, and UV bounds (gltfpack, quantized).
- Tripo baked one texture per part (each part has its own material): 5 JPEGs, sized 2048 (body), 1024 (joints),
  512 (belly) and 256 for each target. So parts that overlap each other never mattered to Tripo, and packing them
  together cost the small parts nearly all of their texture:

  | part (material)         | its texture | share of it used: own square | share used: packed together |
  |-------------------------|-------------|------------------------------|-----------------------------|
  | body (dummy_tan)        | 2048²       | 63%                          | 41%                         |
  | joints (joint_steel)    | 1024²       | 56%                          | 14%                         |
  | belly (black_rubber)    | 512²        | 80%                          | 4%                          |
  | target_black            | 256²        | 72%                          | 0.5% (about 330 texels)     |
  | target_yellow           | 256²        | 68%                          | 0.8%                        |

- Every texture came back flat orange, about RGB 240,125,5, the steel and black parts included. The targets show only
  as faint circles in the shape. This is worse than the 14:21 texture, which Tripo made on its own unwrap (an orange
  head, dark target dots, white feet and dark grey joints). The model said so itself in the chat.
- What it means: overlapping parts were not why Tripo textured badly. The flat colour is Tripo's own, and one
  sample per layout cannot separate it from chance. The tiny target textures are the pack's doing.
- The gate now refuses a per-part layout that Tripo handles well. The rule that fits both cases is to pack by material:
  parts that share a material share one square, and each material gets a whole square. That is your call (see the
  report).
- That gallery's 2 stale pictures are new:
  - crash-test-dummy.webp was redrawn when the suite opened (its .glb is the 11:59 Blender export; the picture was
    Tripo's, from 09:17).
  - crash-test-dummy-forma.png (11:47, older than its 12:04 .glb) was written again along with the packed .glb.

An independent review (a subagent given the code and the spec) found these, all fixed with tests:
- A goal picture over 5 MB would have failed every judge call. Start now shrinks a large one to a JPEG as it copies it
  (`ShrinkPicture`, Electron's nativeImage), and the judge and the reviser are sent only pictures within the limit.
- A provider switch while Image Suite was open kept the old provider's "available" state. Opening the suite and a
  provider change now both read everything again, and the empty state's Refresh asks the active provider only.
- uv-pack skipped primitives that share one UV set (a part with two materials), and set accessor bounds from the
  packed vertices only. Now they are one set, the bounds cover every vertex, and `packFormaExport` checks at run time
  that only the UVs changed and that the parts no longer overlap.
- A file name freed by a deletion could put an old edit under a newer, unrelated picture. The source must now be
  older than the edit.
- Each redrawn picture moved its model to the top of the gallery. The gallery is now ordered by the model's own files.
  A redraw refused because a request started is tried again when the request is done; a picture named `prop.JPG` is
  drawn over itself, not beside it.
- The back-fill of what was asked counted any tool call naming a model, so a new chat's read of an old model's script
  would have become its brief. Only a call on its model file (`<name>.glb`) or a Tripo job named after it counts now.
- Add UVs marked a picture fresh even when it was stale before; only one that showed the model is touched now.
- The goal-picture picker offered GIF references that Start then refused; it offers PNG, JPEG and WebP only.

Not changed, on purpose:
- Tagged references are recorded in the asked text only, not by file. A rename keeps the old name as an alias, so the
  tag still resolves. A deleted reference takes its file with it, so a path would not help.
- A picture that was only a views sheet or a front view gets a new `<name>.png` after an edit, which becomes its
  picture. That is `pictureTarget`'s rule.

Where the build differs from the plan:
- The packer is a skyline packer, not MaxRects, and its gap is 0.5% of the square, not Forma's 1%. Both measured fine:
  the dummy fills 61% of the square with 0% overlap.
- Style references can be goal pictures (the user put them there).
- The brief shows tags as chips, but not their picture previews; the goal row shows the pictures.
- The asked brief leaves out "keep its proportions" (the goal pictures carry the proportions).

# 3D Suite: the toggle decides, texturing waits for the user and needs packed UVs; a zoomable @ menu (2026-12-08, approved; built and proved; the paid live run is yours; on `feature/refine-loops`)

Asked: (1) the Forma/Tripo toggle did nothing: Forma was on, Tripo made the model; (2) asked for Forma, it built the
model, then sent it to Tripo for texturing with no step for the user; (3) Forma does not pack UVs, so Tripo texturing
fails without that step: send nothing for texturing without packed UVs; packing by hand in Blender and overwriting the
Forma .glb is fine, but that path must be proven to work; (4) the @ tag window's pictures are too small, everywhere:
the mouse wheel should zoom them while the window is open. The highlighted toggle is the primary tool.

Found (the saved 3D chat of 4521_IMMI Rolltek, main.log, the gallery files, forma-3d 0.4.5 probed with its CLI):
- (1) The toggle reached the agent (`model3dMode: "forma"`). But Forma mode hands the agent all of Tripo's tools and a
  prompt rule (`formaTripo()`, session.ts:264): Forma "unless the user names Tripo or asks for ... an organic or
  character shape, a model from a picture ...; then Tripo makes it". `@[Crash Test Dummy]` is a picture of a figure, so
  it chose `tripo_image_to_model`. The tag note adds "A Tripo tool takes it by the name ..." (register.ts:201). The
  toggle is a default inside the prompt, not a switch in code.
- (2) The same rule says "When a Forma model is finished, texture it with tripo_texture_model unless the user asked for
  an untextured model". The empty chat promises it too, and Mograph runs say "texture it with Tripo, as usual". The
  texture job started 7 s after the model asked for it. Approvals are not logged, so I can't tell whether a card showed.
  On the card "Allow once" has the keyboard focus (Enter approves), and "Always allow ... this session" skips every
  later card of that tool.
- (3) Forma's .glb files have no UVs at all: no `TEXCOORD_0` on any part of crash-test-dummy-forma, tunnel-gate-valve
  or soviet-gas-mask. Forma 0.4.5 has `unwrap(angle=45, margin=0.01)` (LSCM charts packed into 0-1), and nothing calls
  it. Probed on the dummy's own saved script:
  - every part gets UVs inside 0-1, with 0.00% overlap, using 56-80% of the square;
  - the render is byte-identical, and triangles and bounds per part are unchanged;
  - it takes under 1 s;
  - replaying the saved `.forma` gives the gallery's .glb byte for byte.
- Tripo does not reject a model without UVs. It unwraps the model itself: both textured dummies and the textured
  valve have one texture per part on Tripo's own UVs. It keeps UVs it is given exactly: tunnel-gate-valve-uv.glb
  (written by Blender's glTF I/O 5.4.12) and both its textured copies have the same UVs. So the failure is a poor
  texture on Tripo's own layout, not an error. Whether our UVs give a better texture is what the paid A/B run below
  answers.
- The manual Blender path today:
  - Tripo already takes it: new bytes mean a new import.
  - The gallery does not notice a file changed outside Cascade until something else re-reads it: no watch, no re-read
    on focus.
  - The `.forma` beside it no longer builds that file. Refine, `model3d_read_script` or any rebuild from the script
    would silently throw the Blender UVs away.
  - A Draco-compressed export cannot be read by the app's checks.
- (4) One @ menu serves every prompt box (`ref-tag-menu.tsx`, `.prod-ref-autocomplete`): 28 px pictures in a menu at
  most 210 px tall and 280 px wide. The pictures are the references' full-size files, so they stay sharp when larger.

## Decisions (mine; change any when approving)

1. The toggle is a switch in code.
   - Forma mode: Forma builds every new model. The agent gets no Tripo tool that makes or reshapes a model (text,
     image or multiview to model, rig, animate, remesh, segment, low poly...). It keeps only texturing: `texture_model`,
     `generate_pbr`, `texture_upscale`.
   - Asked for Tripo in Forma mode, the agent says the toggle switches. For a figure or an organic shape, it builds its
     best Forma version and says Tripo mode suits it better.
   - Tripo mode is as today.
   - Mograph's `engine` (set only when the user named an engine in Mograph Suite) still picks the engine for that one
     run.
2. Texturing is never automatic.
   - The agent stops when a Forma model is done and says it can be textured.
   - "Texture with Tripo…" in the model's panel puts "Texture <name> with Tripo: " in the chat box, for the user to
     finish (the look, @ references) and send.
   - Every Tripo job's card is a paid card: it has no "Always allow" button, and Deny has the focus, so Enter never
     spends credits.
3. A UV gate in code, inside the texture tool itself, so it covers chat, the button, Mograph runs and both modes:
   - every part has `TEXCOORD_0`;
   - every UV is inside 0-1;
   - islands overlap by at most 0.5% within each part. Tripo paints one texture per part (measured), so parts may
     share the 0-1 square.
   - A model that fails is refused before anything is uploaded or spent, with the fix in words. The card names the UVs:
     "UVs: packed by Forma, 5 parts, no overlap".
4. UVs come from Forma by default. "Add UVs" works from the panel button and as the agent tool `model3d_add_uvs`:
   1. replay the model's script in the suite's Forma;
   2. add `unwrap()` to every part;
   3. export to a temporary file and check it: the same parts, triangles and bounds as before, and the UVs pass;
   4. only then replace `<name>.glb` and its `.forma`.
   It is free and local.
5. Blender is the supported fallback.
   - The `.forma` records the hash of the .glb it was saved with. A .glb that no longer matches is "changed outside
     Cascade".
   - The panel says so, with the program that wrote it. Add UVs and Refine are off for that model, because they would
     undo the edit.
   - The texture gate reads the file as it is.
   - The gallery reads its folder again whenever Cascade's window gets focus, which is when you come back from Blender.
6. The @ menu:
   - The wheel over the open menu sets the picture size: 28, 48, 80, 128 or 192 px.
   - From 80 px it is a grid of tiles, picture above name, growing up to about 720 × 560 px and kept on screen.
   - Shift+wheel scrolls the menu. The arrow keys move by row and column in the grid.
   - The size is remembered on this computer. One component, so every prompt box gets it.

## Plan

- [x] T1 The toggle in code: `buildAgent` filters Tripo's tools by mode (session.ts).
      - `formaTripo()` becomes a texturing-only paragraph, with a short note on writing a texture prompt. Forma mode
        stops attaching all of tripo.md.
      - The tag note depends on the mode (register.ts). `runMessage` drops "texture it with Tripo".
      - forma.md gets a finishing rule.
      - The page: toggle titles, the Tripo status title in Forma mode, the empty-chat words, and the Forma examples
        (drop "Use Tripo to make a cartoon fox").
- [x] T2 Texturing waits for the user: the prompt rule above; `ApprovalRequest.paid` → `ApprovalModal` (no Always
      buttons, Deny focused); every Tripo job's `describe()` sets it; the panel button prefills the composer.
- [x] T3 UV check: glb-stats.ts gets per-part UV facts.
      - The facts: UVs present, UVs outside 0-1, overlap (pixel-centre raster at 512²), zero-area UV triangles and
        coverage. A compressed file is named as compressed.
      - `uvReport()` gives the words.
      - The gate goes in tripo-tools.ts `check()` for `tripo_texture_model`, and the card's detail names the UVs.
- [x] T4 Add UVs: new `main/model3d/uvs.ts`.
      - It shares the script replay with refine's Forma backend (`rebuild`).
      - It holds the suite like a request: a bar line "Adding UVs to <name>", with Stop.
      - It is reached by IPC `model3d:add-uvs` and by the agent tool, Forma mode only.
- [x] T5 Changed outside Cascade.
      - script.ts adds a header line `#: <name>.glb sha256 …`. For older scripts, a .glb newer than its .forma by
        more than 2 s counts as changed.
      - New `Model3dModel.outside?: { by?: string }`, from the glTF `asset.generator`.
      - `model3d_read_script` warns. The Refine button is off, with the reason. Refine's Forma backend refuses to
        start on such a model.
- [x] T6 A "Texture" block in the model's panel.
      - The UV status line, with Add UVs and Texture with Tripo…; each disabled button says why.
      - The Blender hint: "Export glTF Binary over <name>.glb, UVs on, Compression off. Cascade checks it when you come
        back."
      - IPC `model3d:uvs`, cached by size and mtime. The gallery is re-read on window focus.
- [x] T7 The @ menu zoom: ref-tag-menu.tsx and styles.css, with a native wheel listener `{ passive: false }` and
      localStorage in try/catch.
- [x] T8 Proof (all but the paid live run, which is yours: see the Review)
      - Unit tests:
        - the Forma-mode tool set and prompt words (nothing about Tripo making models), the tag note, and the Mograph
          run words;
        - a history with Tripo tool rounds sent in Forma mode, which no longer has those tools: the request body
          stays valid (lesson "translated history");
        - UV fixtures: none; Forma unwrap; a Blender export made by Blender 5.2 headless; overlapping; outside 0-1;
          Draco;
        - the gate refuses before any upload or job (`tripo-studio-standin`);
        - Add UVs against the stand-in, and the outside-edit detection;
        - the paid card: no Always buttons, Enter denies;
        - the @ menu: wheel steps and their limits, the grid, Shift+wheel, the remembered size, the keyboard in the
          grid.
      - The built app (`scripts/model3d-tripo-verify.mjs`, with the real forma-3d 0.4.5, the Tripo stand-in and a stub
        model):
        1. Forma mode never offers a Tripo tool that makes a model.
        2. Add UVs on a Forma model.
        3. The Blender round trip:
           1. Blender 5.2 headless imports the model, runs Smart UV Project and Pack Islands, and exports over
              `<name>.glb`.
           2. The window gets focus, and the panel says "Changed outside Cascade · UVs packed".
           3. Texture uploads exactly those bytes.
        4. A model without UVs is refused, and nothing is uploaded.
        5. @ menu screenshots at `--scale 1` and `--scale 1.5`.
      - Live (paid; waits for your go-ahead): texture crash-test-dummy-forma once with Forma UVs and this morning's
        prompt (2 Tripo jobs: import and texture). Compare it with crash-test-dummy-forma-textured, and check that
        Tripo kept our UVs.
      - Then the full suite, typecheck, build, `ui:verify`, an independent review, CONTEXT.md and lessons.md.

Not in this plan (say if wanted):
- Bigger pictures in the tag pills under a box and the chips in sent messages.
- A picture of the UV layout in the panel.
- Tripo's own `tripo_uv_unwrap`: it is paid, and Forma does the same for free.

## Review (2026-12-08)

- T1–T7 are built. Where the build differs from the plan:
  - T3: the words come from `uvVerdict()` in texturing.ts, not a `uvReport()`.
  - T4: Add UVs lives in `main/model3d/texturing.ts`, not `uvs.ts`. It does its own replay (tx reset, the whole
    script in one eval, an export compared by fingerprint) instead of sharing refine's `rebuild`. The IPC channels
    are `model3d:addUvs` and `model3d:texturing`.
  - T5: the script's header line is `#: Written with <name>.glb (sha256 …)`. The mark lives in
    `Model3dTexturing.outside`, not `Model3dModel.outside`.
  - T6: the Blender steps are Smart UV Project only (it packs the islands itself; proved headless with Blender 5.2).
    The panel line is short: "Changed outside Cascade (written by …)."; Refine's own reason says the rest.
- Proof, on the final code:
  - full app suite: 353 files passed, 2 skipped; 4175 tests. Core: 330 tests. Typecheck clean in both;
  - `scripts/model3d-tripo-verify.mjs` on a side build, with the real forma-3d 0.4.5, the Tripo stand-in, a stub
    model and Blender 5.2 headless: 11/11 (`tasks/screenshots/2026-12-08T16-17-00-258Z-model3d-tripo/`). It covers the Forma tool set; the panel's Add UVs (same shape,
    script and hash, the paid card with Deny focused, exactly those bytes uploaded); a refused texture with nothing
    uploaded; and the Blender round trip (Smart UV Project over `<name>.glb`, window focus, "Changed outside Cascade
    (written by Khronos glTF Blender I/O v5.2…)", texture uploads exactly Blender's bytes);
  - `scripts/pa-suites-verify.mjs`: 51/51 at real DPR 1 and at 1.5 (the @ menu wheel steps, 6i);
  - `npm run ui:verify`: no renderer or main errors;
  - on copies of the real gallery: Tripo's models and Blender's packing read "Packed", Forma's without UVs "None
    yet"; real Forma Add UVs packs crash-test-dummy-forma (all 5 parts).
- An independent review found 5 should-fix findings and 6 nits:
  1. glb-stats opened a picture or buffer by any path its URI named (another folder, a drive, a network path). Now
     only a relative path inside the model's folder is read. Fixed, with a test.
  2. `tripo_texture_model` given a Tripo model id skipped the UV gate. Now an id the gallery has is that gallery
     model (checked by name, size and place). An id Cascade sent from a file that has changed since (before Add
     UVs, say) is refused. Fixed, with a test.
  3. UVs all at one point (no area) passed as "Packed". Now a part with more than 5% of its UV triangles without area
     is "Collapsed". Measured first: Tripo's models have at most 0.42%, Forma's and Blender's none. Fixed, with a
     test.
  4. After the panel's Add UVs, the chat was told its own evaluations built the scene. Now the scene is emptied
     afterwards, and the agent's Add UVs card says the scene is replaced. Fixed, with a test.
  5. A script saved without its .glb (an .obj of that name) dropped the .glb's hash, so a Blender edit went unseen.
     Now the hash is carried; an older script records the .glb's own; a .glb changed outside keeps its old script.
     Fixed, with a test.
  6. (nit) The .forma and .glb are now written to `.part` and renamed, and a failed write leaves no `.part`.
  7. (nit) Autonomous mode asks nothing, paid calls included. That is unreachable (only the 3D Suite has paid tools,
     and it never runs autonomous); the comments now say so.
  8–10. (nits) Tripo models pass the gate (measured); the Mograph engine choice is by design; glbStats takes 171 ms
     on a 4 MB model, cached.
  11. (nit, left) `model3d:models` checks its one argument like its neighbours; a name with spaces is refused by
     `modelNameError`.
- Not done:
  - The paid live run (texture crash-test-dummy-forma with Forma's UVs: 2 Tripo jobs). Tripo's sign-in is in your
    own profile, so it is yours to run (steps in the report).
- Found on the way, not fixed: core `todo.test.ts` "concurrent writes" fails about 1 run in 3 on Windows (EPERM on a
  rename; untouched files). It passed in the final run.

# Refinement loops for 3D Suite (Forma, Blender MCP) and Mograph Suite (2026-12-07, approved; building on `feature/refine-loops`)

Asked: let the user ask Cascade to keep improving a Forma model, a Blender MCP model/scene (both in 3D Suite) or a
Mograph Suite video through a bounded evaluator–optimizer loop: revise → render → deterministic checks → judge against
the brief → critique → revise only what failed → compare with the best so far → repeat within strict limits. One shared
framework with per-backend renderers, checks and revision paths. Full spec: the 2026-12-07 request (18 acceptance
checks, a report-back list).

Found:
- 3D Suite (`main/model3d/session.ts`): one request at a time for all productions (`claim`/`claimWhenFree`), its own MCP
  processes (`servers.ts`), a Forma scene whose script the app keeps (`script.ts`; replay is byte-exact), a `runFor`
  entry that already runs the agent for another caller with its own Stop and its own scene. Previews come from Forma
  itself (`export {path, scene, view, size}`; views iso/front/back/left/right/top/quad). Eval replies carry per-part
  `WT=ok NM=0 size=[…]`; `inspect {lint:true}` gives lint codes. Main can read a GLB (`readGlb`, `glbBounds`,
  `loadModelFile` = what Mograph import accepts) but nothing counts triangles or checks degenerate faces.
- Blender MCP: the user's `mcp.json` has `Blender` = `uvx mcp-for-blender` (2.5.0, ticked for Mograph, not yet for 3D).
  Its tools: `execute_blender_code`, `get_scene_info` (fields incl. `topology`: non-manifold/boundary/loose),
  `look` (mode `angles` with views front/right/top/three_quarter, shading solid/material/rendered, restores settings),
  `get_viewport_screenshot`-style captures, and paid generators (`generate_3d`, `generate_image`, `generate_video`,
  `generate_gaussian_world`, `import_asset`). The addon survives a file load (`load_post` handler, persistent timers).
  No Blender code exists in `src/` yet; 3D Suite would see it once ticked "3D Suite".
- Mograph Suite: one spec is the truth; every write goes validate → version → render check (`check.ts`: never visible,
  off frame, text cut off, overlapping texts, nothing moves, stage load warnings) → board check (`storyboard-check.ts`:
  shot folders, windows, length, hook, hold). Shots are spec folders; `shotPrints` fingerprints a shot and
  `GenerationState.scope` already refuses changes to shots a request must leave alone. `captureFrame` renders a still
  at any time; `stage.measure` gives element boxes. Versions cap at 40 (a loop must keep its own copies). Fix passes
  are capped in code (`MAX_FIX_PASSES` 3 per request).
- Shared: job ledger + `createSuiteJobs` (Stop in Generations), `requestApprovalFromUser(req, signal)` (cards scoped
  to a signal), `UsageTally`/`estimateUsd` (exact USD when the provider reports it, list-price estimate otherwise),
  `ChatClient.completeOnce` takes images and returns usage, `createStore` for per-id JSON docs. Tripo jobs and Blender
  premium generators report no credit amount. No per-production rules/lessons store exists.

## Decisions (mine; change any when approving)

Defaults for a new loop (each editable before Start, shown on the card that approves it):

| Limit | Default | Why |
|---|---|---|
| Refinement passes | 3 | asked; matches Mograph's 3 fix passes |
| Time | 20 min | a Forma pass is ~1 min, a Mograph request a few minutes |
| Money (LLM, exact or estimated) | $2.00 | a Forma prop costs $0.08-0.19 per request; judge calls are cents |
| Tokens (in + out, every call) | 1,500,000 | the cap that always works, even when no price is known |
| Tool calls | 150 | Forma/Blender/Mograph tool calls, all counted |
| Paid jobs (Tripo, Blender generators, art images) | 0 | not measurable in money: off unless the user allows N |
| Target score | 8.5 / 10 (and every deterministic check passes) | |
| Least improvement that counts | 0.5 points | below it is "no meaningful improvement" |
| Corrections per unit | 3 | asked |
| Same failure in a row (tool, renderer, Blender link, judge) | 2 | then stop and say which |
| After each pass | apply automatically | the other choice: pause for my approval |
| A worse pass | revert to the best and stop | the other choice: revert and keep trying |
| Blender: delete objects / apply modifiers | not allowed | each such call asks the user, whatever the setting |

- Units are found by code, never by a model: Forma = the parts of the `.glb` (named nodes); Blender = the scene's
  top-level objects (children, modifiers and constraints go with their object); Mograph = the storyboard's shots
  (folders), else top-level folders, else top-level objects. Dependencies come from the data: parenting, constraints and
  modifiers that name another object (Blender), parts touching another part (Forma, marked "by contact"), tracks/tweens
  and parents across shots and the cut between neighbours (Mograph).
- Revision runs through the suite's own agent (3D Suite's for Forma/Blender, the video's Mograph agent), one revision
  request per pass: every failed unit whose dependencies passed goes in that one request (backends share one scene or
  spec, so parallel agents would collide); a unit that depends on a failed unit waits for the next pass. Checks per unit
  run in parallel (pure code).
- The judge is a separate one-shot call (fresh context, no generation history), with images, returning strict JSON.
  Default model: the builder's model, which means it grades its own work: the report and the panel say so. A "Judge
  with" picker can choose another vision model. It scores the best-so-far and the candidate side by side in the same
  call, so scores compare. The overall score is computed by code from category scores (fixed weights per backend).
  The judge only runs on a candidate that passed every hard check; a failed check is its own critique.
- Promotion (code, in this order): any hard check failed → never promoted; changed an approved unit → never promoted;
  changed nothing → stop; score vs best: better by ≥ 0.5 → promoted; within 0.5 → "no meaningful improvement"; lower →
  worse. A wide correction (more than one unit, or the whole subject) is promoted only with a clean pass (no tool
  failures or retries in it); a unit already rolled back twice waits for the user instead of auto-promoting.
- Every backend works on a copy; the user's own model, scene or video is written once, on Accept (changed 2026-12-07
  during the design review, told to the user).
- Checkpoints: every loop's files are in `<production>/refine/<loop>/` (outside the 3D gallery and outside the Mograph
  video's folder, which can be renamed). Forma = the model's files (`.glb`, `.forma`, previews) copied to `c0/` at
  Start; each candidate is written to its own `c<N>/`; restore rebuilds Forma's scene from that checkpoint's script.
  The gallery model is written only on Accept (replace it, or save beside it under a new name). Blender
  (chosen 2026-12-07: a working copy from the start) = at Start a full copy `c0.blend`
  (`save_as_mainfile(copy=True)`), copied to `working.blend`, which Blender then loads (scheduled by a timer from
  `execute_blender_code`, confirmed by polling `bpy.data.filepath`; external assets checked after). Ctrl+S during the
  loop writes only the working copy. Each later checkpoint is another copy; restore copies it over `working.blend` and
  loads it the same way. The user's own `.blend` is never written by the loop: "Save over the original" is an Accept
  action behind an approval card ("Save as…" for an untitled scene). Mograph = a draft of the spec in the loop's
  folder (`c<N>.json`; versions can be evicted), revised through the video's own tools against the draft; the frames
  go there too. The video's spec is written only on Accept, as a normal version (so Revert still works).
- The loop holds its subject for its whole length: 3D Suite claimed (a bar with Stop), the Mograph video busy (artist
  saves are refused as today), the Blender scene's fingerprints compared before each pass (a change by hand stops it).
- "Team-wide" learned constraints (chosen 2026-12-07): every production on this computer. Project-only is the default;
  widening asks on a card. No rules-file export.
- Job kinds `refine3d` and `refineMograph`, so a Generations row opens the right suite.
- The loop never exports or publishes. Mograph's Export stays the user's step; Tripo/Blender paid jobs over the
  allowed count, Blender code that deletes/applies/opens/saves over files, and Forma writes over another gallery model
  always ask, whatever the approval setting or the model's confidence.

## Plan

Layout: pure rules in `app/src/shared/refine/` (unit-tested, no I/O), the controller and backends in
`app/src/main/refine/`, one panel in `app/src/renderer/src/components/refine/` used by both suites.

- [x] R1 Shared rules (`shared/refine/`; also `brief.ts` (R lines, judge prompt and answer), `pixels.ts` (blank
      frames), `words.ts`; 43 tests in `test/refine-rules.test.ts`)
      - `types.ts`: loop, limits, usage, work unit, check result, defect, judge verdict, evaluation, candidate,
        checkpoint, correction request (unit, verdict, reason, evidence, allowed scope, approved units it must not
        touch, attempt n of 3), trajectory entry, stop reason, learned constraint (+ provenance).
      - `limits.ts`: defaults, normalising user input, `overBudget(limits, used)` → stop reason, `estimateLoop`.
      - `units.ts`: validate (unique ids, known deps, no cycles), dependency layers, `readyToCorrect` (failed units whose
        deps passed).
      - `findings.ts`: merge, dedupe (unit + category + normalised words), rank by severity, critique signature and
        similarity (repeated-critique rule).
      - `gate.ts`: deterministic gate first, score from categories, `decidePromotion(best, candidate, limits, history)`.
      - `stop.ts`: every stopping rule in one function, in a fixed order, each with its words.
      - `correction.ts`: correction requests from an evaluation (failed units only, attempts per unit, "scope must
        widen" with its reason), and the message the reviser gets.
      - `blast.ts`: contained / wide / irreversible, per backend (Blender code scan: `save_mainfile`, `open_mainfile`,
        `.remove(`, `delete(`, `modifier_apply`, `read_homefile`, file writes outside the loop folder; paid tools;
        Forma `out`/`path` to another stem).
      - `constraints.ts`: suggest (only from promoted corrections and repeated-failure diagnoses), scope rules, the
        text fed into briefs, judges and splits.
- [x] R2 Controller (built: `main/refine/{controller,meter,store,judge,tool-gate,backend,register}.ts`, job kinds
      `refine3d`/`refineMograph`, `refine:*` IPC + `refine:event`, wired in `main/index.ts` with an empty
      `refineBackends` the suites fill; 22 fake-backend tests in `test/refine-controller.test.ts`; full suite green).
      Planned as: `controller.ts` (start, stop, pause/approve, accept, restore, continue as a new
      bounded loop, resume after a restart), `meter.ts` (time, tokens, money exact vs estimated, tool calls, paid jobs;
      aborts the running step the moment a cap is hit; counters never reset by retries, reconnects, restarts),
      `store.ts` (one JSON doc per loop via `createStore`, written after every step; constraints file), `judge.ts`
      (one-shot JSON verdict, one repair retry, usage counted even on failure), approvals (loop-scoped cards: start with
      the caps being approved, irreversible actions, extra spend, Save over the original `.blend`), a `refine` job kind
      in the ledger (Stop in Generations stops the loop), IPC fragment `refine:*` + `refine:event`.
      A restart marks a running loop "interrupted" with its budget kept; Resume first checks whether the interrupted
      revision already produced a candidate (and evaluates it) instead of running it again, so no paid job or Blender
      change is repeated.
- [x] R3 Mograph backend: units from shots/folders/objects; frames at timestamps fixed at loop start (per unit: in, middle,
      out; plus the hook and the last frame); deterministic checks = valid spec, assets exist, stage load errors,
      render-check issues, board check (when a storyboard is approved), duration/fps/size/voiceover/narration
      unchanged, blank frames (pixel variance), title-safe area (measured boxes), approved shots' prints unchanged,
      candidate changed; revision = the video's agent with `gen.scope` set to the approved units and the correction
      message, against the loop's draft; restore = the draft from the checkpoint; Accept = one normal version.
- [x] R4 Forma backend: units from the `.glb`'s parts; the controller replays the candidate's script (`tx reset` + one
      `eval`) and exports four fixed views (front, right, top, iso; same size, Forma's own lighting and background) per
      candidate; deterministic checks = GLB opens and parses (new `glb-stats.ts`: triangles, degenerate triangles,
      per-part fingerprints, textures/URIs), every part `WT=ok NM=0`, lint findings, triangle budget for three.js
      (default 100k), size against an optional target (W × D × H, tolerance), script replay reproduces the `.glb`, Mograph
      import accepts it (`loadModelFile`), approved parts unchanged, candidate changed; revision = 3D Suite's agent in a
      loop run (new `refineRun` beside `runFor`: holds the suite, the scene rebuilt from the best candidate's script,
      approvals routed through the loop's gate, tool calls metered).
- [x] R5 Blender backend: detect a Blender server by its tools; checkpoint/restore as decided; one app-written Python
      check script through `execute_blender_code` that prints JSON (per object: evaluated triangles, non-manifold,
      boundary and loose elements, degenerate faces, scale/rotation applied, negative scale, origin vs bounds, world
      size, modifiers, constraints valid, materials, missing images and libraries; scene units; a per-object
      fingerprint); the checkpoint `.blend` reopens with the same objects (via `bpy.data.libraries.load`); optional GLB
      export checked by the same GLB reader; captures = `look(mode="angles", views=[front,right,top,three_quarter],
      shading="material")` of the subject, same size each pass (plus a camera render when the scene itself is the
      deliverable); a scene changed outside the loop between passes stops the loop; Blender disconnects count as
      failures; revision = 3D Suite's agent with the Blender tools.
- [x] R6 Panel (`components/refine/`): setup (subject, brief prefilled and editable, units with dependencies, caps with
      defaults, judge model, approval mode, on-worse, Blender destructive switch, the cost estimate and which costs are
      exact / estimated / only capped), running view (pass N of M, elapsed, cost so far with its kind, checks pass/fail,
      score change, main critique, affected unit, what changed, Stop), history (every candidate with its pictures,
      verdict and why; the best labelled; worse and failed ones kept), actions (Restore any checkpoint, Accept, Continue
      with a new bounded loop, Save over the original `.blend`), learned constraints (suggested after a loop; save
      project-only; edit, disable, delete; "Use in every production" behind a card; provenance shown).
      Mounted in 3D Suite's model panel (Forma models with a script), a Blender card in 3D Suite when a Blender server
      is connected, and a "Refine" tab in Mograph Suite. The suites' agents get one tool each that opens the setup
      pre-filled ("keep improving this"), so starting always stays the user's click.
- [x] R7 Proof (all but the live runs, which wait for your go-ahead)
      - Unit tests for every rule (R1) and the controller against a scripted fake backend: acceptance checks 1-13,
        17, 18 in their generic form.
      - Backend tests: Forma with `forma-standin.mjs` + the fake model server (1, 4, 5, 9, 14); Blender with a new
        `blender-standin.mjs` holding an in-memory scene and `.blend` files (2, 9, 11, 12, 14, 15); Mograph with a fake
        stage (3, 5, 9, 16).
      - Panel tests (jsdom) for controls, Stop, restore, accept, constraints.
      - Built app: `scripts/refine-verify.mjs` (stub model, the real Forma server; a 3-pass Forma loop, a Mograph loop,
        Stop mid-pass, a reload that keeps everything), at `--scale 1` and `--scale 1.5`.
      - Live runs only on your go-ahead (they spend): one Forma loop, one Mograph loop, one Blender loop with Blender
        open and its addon connected.
      - Mutation checks on the gate, the caps and the scope check; full suite, typecheck, build, ui:verify; an
        independent review; CONTEXT.md (module row + terms).

Not in this plan (say if wanted): Tripo-made models in a loop (Tripo jobs are paid and unpriced); exporting or
publishing from inside a loop; per-shot parallel judge calls (one call per candidate keeps critiques from echoing).

## Review (2026-12-08)

- R1–R7 are built. The last run on the final code:
  - full suite: 351 files passed, 2 skipped; 4139 tests;
  - typecheck clean, `npm run build` OK;
  - `npm run ui:verify` passed ("No renderer/main errors logged");
  - `scripts/refine-verify.mjs` passed 8/8 at `--scale 1` and 8/8 at `--scale 1.5`. Reports are in
    `tasks/screenshots/2026-12-08T06-17-38-060Z-refine-scale1/` and `…T06-18-19-333Z-refine-scale1.5/`.
  - That script runs the built app with a stub model and the real forma-3d 0.4.5. It covers a 3-pass Forma loop, a
    Mograph loop, Stop mid-pass, and a reload that keeps everything.
- Mutation checks: the gate's order, the caps, the scope check, the paid-job key and the Accept guard. Each was
  broken by a one-line edit; its tests failed, and it was reverted (grep confirmed).
- An independent review found 15 findings. All are fixed, each with a test:
  1. Approve, resolve-held and resume now open the session before driving the loop.
  2. Accept refuses a candidate that was never checked or that failed a hard check.
  3. The paid-job key is canonical JSON (keys sorted at every level).
  4. A paid call is saved before it starts, and again after it ends.
  5. Stale saves: one user action at a time per loop. The constraints are read again after the widen card.
  6. Continue and resume revise the best. Restore only works on a loop that has ended. Continue starts from a
     chosen candidate.
  7. A Forma stem must be a gallery model, and the IPC refuses path characters in subject ids.
  8. Suggestions are learned from the best candidate, never from a rejected one.
  9. A lost Blender link is decided by the transport phrases plus a probe. A Python error is sent back to the
     reviser.
  10. Stop is prompt:
      - Mograph races the agent against the abort, and a commit after Stop is refused;
      - 3D waits up to 60 s for tool calls already running.
  11. A failing checkpoint now counts toward the failure streak, and restore no longer clears it. The Blender link
      kind is kept.
  12. A tool that changes a whole subject makes the pass "wide", so it needs a clean pass to be promoted.
  13. The loop's own Blender and Forma calls count toward the tool-call cap.
  14. Blender's irreversible list was widened:
      - `bpy.ops` aliases, `ops.wm`, file writes, `eval`/`exec`, preferences, handlers;
      - a scanner for `open()` with a write mode.
      It is still a blocklist; the working copy is the backstop.
  15. "Replace the original" is refused when the user's `.blend` or the gallery model changed since the loop began.
- Defects found in the built app, all fixed:
  - a picture caption overflowed its frame;
  - "Stopped by you. Stopped by you." showed twice;
  - `cost_usd` was shown as exact (it is Cascade's own estimate). Rates now fall back to core's `ratesFor`.
- Not done:
  - Live runs (Forma, Mograph, Blender with its addon) wait for your go-ahead, because they spend.
  - The Forma lint format has not been checked against live Forma.
- Follow-ups:
  - A refine3d Generations row does not select its model.
  - The Refine tab has no waiting dot.
  - The Blender bar shows mode "forma".
  - An untitled Blender scene's Accept saves to `work/scene-refined.blend`.
  - Units are listed only after Start.
- Found on the way, not fixed: `pa-suites-verify.mjs` (lines 133, 205, 905) and `model3d-verify.mjs` (line 320)
  resize with `page.setViewportSize`, which sets DPR back to 1. Their "1.5" runs were at 1 after that point (see
  lessons).

# Mograph Suite and 3D Suite inside the Production Assistant (2026-12-07, approved; building)

Asked: move the Mograph Assistant and the 3D Assistant into the Production Assistant (PA), as "Mograph Suite (beta)"
and "3D Suite (beta)" buttons next to Image Suite. Their files go in the production folder, the PA way. They get
reference tags like the rest of the PA (type @ in a prompt to make a tag chip). Also suggest UI/UX improvements for
both suites and for the Image Suite. UX is the main focus. Plan only; build nothing until approved.

Found:
- Today both are top-level tabs (`ViewTabs.tsx:33-50`). Neither is tied to a production.
  - Mograph: `userData/mographs/<id>.json` plus `<id>/assets|thumbs|out|work`, served as `cascade-media://mograph-<id>/`.
  - 3D: one global chat and one global gallery in `userData/model3d/` (`work/` holds every model).
- The PA way (Image Suite included): the working document lives in Cascade's app data
  (`productions/<id>.json`, `suites/<id>.json`). Every file goes in the production folder (`references/`, `boards/`,
  `out/suite/`, ...). Deleting a production removes its documents (`sideFiles`) and never touches the folder.
- The PA shell has three booleans for its panels (`showSuite`, `showExpenses`, `showMoodboard`), cleared by hand in
  7 places (`ProductionWorkspace.tsx:269-275`, nav at :4587-4621). They are not reset when another production opens,
  so it opens in the last panel.
- Tags: `ReferencePromptEditor` (`production/prompt-panel.tsx:10`) is the @ menu plus chips. It needs only a
  `PromptReference[]` (`allPromptRefs(prod)`); with no Style paragraph and `includeBrand={false}` it is a single box.
  Main resolves tags with `resolvePromptRefs` (`providers/refs.ts:50`), which needs no shot.
- Mograph and 3D each have a hand-copied composer (`AutoTextarea`): no @, no chips.
- Money: Mograph's generated images are billed under the Mograph id (`image-maker.ts:58-70`), so no Expenses page
  ever shows them. Tripo jobs are counted only in the chat's cost line.
- The top-bar model picker shows and changes the chat persona's model (`App.tsx:235, 690-701`). Mograph and 3D use
  `settings.model`, so on those screens the picker can show a model they don't use.
- Mograph stays mounted when you leave its tab, so its undo and playhead survive. PA panels unmount when you switch
  steps. Moved as they are, Mograph would lose its undo history at every visit to Storyboard.
- The PA's Ctrl+Z undoes the production document (`ProductionWorkspace.tsx:1261-1270`). It stands down only when
  something else handled the key first.
- Old productions may already have a `models/` folder from the removed 3D generator (`assets.modelsDir`,
  deprecated), so the 3D Suite must not use that name.
- About 2,000 lines of Tripo and approval-card work are not committed yet (the two sections below). They touch the
  same files.

## Part A: the move (what was asked)

How it reads to the user:
1. The top bar has two tabs, Chat and Production Assistant. Motion graphics and 3D models belong to a production.
2. A production's Mograph videos, 3D models and Image Suite pictures are all in its folder and in its Expenses.
3. Typing @ does the same thing in every prompt box of the PA: it picks one of the production's references and shows
   it as a chip.

Storage (the PA way: working documents in app data, every file in the production folder):

    <production folder>/
      references/  boards/  voiceover/  music/        (as today)
      out/suite/   out/assembly/                       (as today)
      out/mograph/          NEW  exported MP4s and saved frames
      mograph/<Video name>/ NEW  assets/ (images, clips, .glb, Lottie, voiceover), thumbs/, work/ (MCP only)
      3d/                   NEW  every model: .glb, preview, .forma script, -views sheets
      3d/pictures/          NEW  pictures sent to Tripo

    <app data>/
      mographs/<prodId>/<videoId>.json   spec, versions, chat, costs   (moves from mographs/<id>.json)
      model3d/<prodId>.json              3D chat, costs, who made which model
      model3d/tripo-auth/, tripo-models.json   stay global: they belong to your Tripo account, not a production

- [x] A0 Commit the finished Tripo and approval-card work first, so the move starts from a clean tree. Its live run
      and `npm run review` stay open items.
- [x] A1 Shell (S-M)
      - One `view` value instead of three booleans: a step (1-5) or a panel (moodboard, image, mograph, 3d,
        expenses). One place decides what is shown. It resets when another production opens, and each production
        remembers its last view.
      - Nav buttons in this order: Image Suite, Mograph Suite `beta`, 3D Suite `beta`, then Expenses. Icons match
        the existing style, and `beta` is the small pill the 3D tab uses today.
      - Remove the two top-level tabs. A saved `cascade.view` of "mograph" or "model3d" opens the PA.
      - Mograph Suite and 3D Suite stay mounted, hidden, while their production is open, so undo, playhead and
        scroll survive a visit to Storyboard. They unmount when the production closes.
      - Without a production open, the PA's start page says that Mograph and 3D live inside a production.
- [x] A2 Mograph storage (M) (86a7e01)
      - Videos belong to one production. The store keeps documents per production. Files go in
        `mograph/<Video name>/`, exports in `out/mograph/`.
      - Links keep their form (`cascade-media://mograph-<id>/...`); only the folder they resolve to changes. The stage,
        the recorder and the right-click menu need no change. Spec paths are already relative (`assets/x.png`).
      - Renaming a video renames its folder, only while nothing in it is running. If Windows refuses (file in use),
        the folder keeps its old name and nothing breaks.
      - Production delete and archive take the video documents along, as they do for Image Suite. Built as
        `removeProductionVideos`, called from `production:remove`: the documents live in `mograph-videos/`, one per
        video, so `sideFiles` (one file per production) did not fit.
      - Image spend is billed to the production, so it shows in Expenses.
- [x] A3 3D storage (M)
      - Each production has its own gallery (`3d/`) and its own 3D chat.
      - The agent's work folder is `3d/`, but tool-result pictures (core's `cascade-images/`) stay in app data, so
        the folder holds only models and their pictures.
      - "Add to Mograph video" lists this production's videos. A Mograph video's `model3d_make` writes into the same
        production's gallery.
      - Still one 3D run at a time (one Forma scene). A run stays bound to the production that asked for it. Any other
        production's 3D Suite says "3D Suite is working for <production>" and offers Stop. A chat that finds the
        Forma scene built by another production's chat empties it first.
      - Tripo jobs go into Expenses as rows of a new `3d` kind ("Tripo Studio credits; Tripo doesn't report the
        amount").
      - Proof: model3d and model3d-tripo tests (one gallery and chat per production, the lock and its owner,
        archive/delete), the ledger's `3d` rows, and `scripts/pa-suites-verify.mjs` 16/16 on the built app (a video's
        files in `<production>/mograph/<title>`, its folder renamed with it; the gallery read from `<production>/3d`
        and served from the production's host).
- [x] A4 Reference tags (M)
      - Built: `ReferencePromptEditor` wraps the Style/Content/Brand split, which a chat message must not have, so its @
        menu moved to `production/ref-tag-menu.tsx` (`useRefTagMenu`, `RefTagPreviews`, `TagChipsText`). The editor
        and `AssistantComposer` (on `PromptContentEditor`) both use it. Main: `reference-tags.ts` (a production's tags
        to files), `mograph/tagged.ts` (the copy into assets), the 3D register's `tagged` and Tripo's
        `referencePicture`. Mograph's attach button adds files to the video's assets.
      - Found on the way (built app): Shift+Enter at the end of any PA prompt box, then typing, lost the line break
        (Chromium draws no line for a trailing newline). Fixed in `PromptContentEditor` with a trailing <br> the text
        never sees.
      - Left for B2: the "Generation cost" message in Mograph's transcript and the Export tab's cost list (the
        status line under the composer has the cost now). Done in B2's first pass.
      - Proof: suite-reference-tags (7), assistant-composer (8), prompt-content-editor (+2), mograph-session and
        model3d-tripo tag tests; pa-suites-verify 21/21 (both composers: @ menu, Enter picks, Shift+Enter, Enter sends,
        chips with the reference's picture in the transcript).
      - One composer for both suites, `AssistantComposer`, built on `ReferencePromptEditor`:
        - @ menu and chips;
        - Enter sends, but picks the highlighted tag while the menu is open; Shift+Enter makes a new line;
        - an attach button;
        - Stop in place of Send while running;
        - one status line (cost and model).
      - User messages in the transcript show tags as chips, not as `@[Name]`.
      - Main resolves the tags against the video's or the chat's production, with the same rules as image prompts
        (aliases; a style-tagged reference stays a name):
        - Mograph: an image or video reference is copied into the video's `assets/` (once per file, by content hash;
          the sidecar remembers `fromRef`). The agent is told "@Logo is assets/Logo.png (1200 x 800)" and sees the
          picture if the model has vision.
        - 3D: the picture is attached for the agent and is available to the Tripo tools by name (image to model).
          No copy is made; it is read from `references/`.
        - Audio references stay names, with a note that the suite can't use audio yet.
- A5 Older work: dropped (the user: they were all test projects). The old `userData/mographs/<id>.json` and
      `userData/model3d/` stay on disk, untouched and unlisted.
- [x] A6 Words (S) (63 files: words only, no identifiers, keys or test ids; the old-tab note in ViewTabs.tsx stays)
      - Every "3D tab", "Mograph tab", "Mograph Assistant" and "3D Assistant" becomes "3D Suite" or "Mograph Suite".
        This covers prompts, skills, tooltips, approval cards, gallery chips and the Settings ticks (the 3D survey
        lists about 15 places, e.g. `model3d/session.ts:119,143,176`, `mograph/tools.ts:692-750`, `tripo.md:82`,
        `skills/3d/forma.md:28,35`).
      - Chat's routing text (`production-tools.ts:894`) points to "Mograph Suite in the Production Assistant".
      - Approval cards name their source: "Mograph Suite · <video>".
- [x] A7 Proof
      - Done: the tests were written with each phase (they failed first there). The 19 scripts that clicked the old
        tabs open the suites from the PA now (shared helpers in `mograph-verify-objects.mjs`: `liveProduction`,
        `openInProduction`, `composerBox`, `typeIn`). Found by mograph-verify check 18 at 720x600: the suite cut off
        its timeline. `.prod-body--suite` scrolls now, the folder name is one line, the header and nav are thinner
        on short windows, and the nav scrolls its active button into view. Independent review (10 findings): 8 fixed,
        see the Review below. CONTEXT.md has Mograph Suite, 3D Suite and what the suites share.
      - Proof: mograph-verify 277/278 (A9 only: an export after stills differs by 35 pixels of up to 3/255 in one
        frame; recorder nondeterminism, `stage-window.ts` unchanged on this branch). mograph-verify-mcp 5/5,
        assets-menu-verify 48/48, brief-verify 22/22, model3d-verify 12/12, model3d-tripo-verify 8/8.
        pa-suites-verify 49/49 at 150% and at 100% (before the review fixes; see the Review for the last run, with
        6h: app zoom in and out). The live scripts (`*-live*.mjs`) were syntax-checked only: they spend keys and credits.
      - Tests fail first:
        - view state;
        - store paths per production;
        - tag resolution for both suites;
        - ledger rows;
        - a run bound to its production.
      - Update the tests and scripts the surveys found: about 10 test files with `mographs/` paths or
        `storedView`, and about 15 scripts that click the old tabs (`mograph-verify*.mjs`, `model3d-*.mjs`,
        `assets-menu-verify`, `brief-verify`).
      - Built-app checks:
        - the whole Mograph and 3D flows opened from the PA;
        - nav on one row at 1280 px and readable at 900 px;
        - display scale 100% and 150%, and app zoom in and out (lessons).
      - Build in a side folder if the dev app is running. Then an independent review, and CONTEXT.md updated.

## Part B: UX improvements (all approved; "first pass" and "Later" now only mark the order)

Wireframes (rough):

    Bright Future   D:\Films\Bright Future                  12 shots  Undo  Redo  Generations  Close
    Script  Design  Storyboard  Animatic  Assembly       Moodboard  Image Suite  Mograph Suite(beta)•  3D Suite(beta)  | Expenses
                                                                   (• = something is running there)

    Mograph Suite
    [Video: Title card v]  1280 x 720 · 30 fps                                           [+ New video]
    +------------- stage --------------+   Assistant | Storyboard | Assets | Versions | Export
    |                                  |   ...transcript...
    +----------------------------------+
    > 0:01.20 / 0:04.00  Loop  ...         +-----------------------------------------------+
    timeline ...           | properties    | Animate [Logo] flying over [City night]...      |
                           |               +-[Attach v]-------------------------- [Send] ---+
                                           Last request $0.04 · claude-sonnet-5-5

    3D Suite
    3D Suite (beta)   [Forma | Tripo]   Tripo: signed in                                   [New chat]
    chat ...                     | Models (4)   [search]   Open folder     +- treasure-chest -------+
                                 | [  ] [  ] [  ] [  ]                     | Made by Tripo, 7 Dec   |
    +--------------------------+ |                                         | [Add to video v]       |
    | A chest like [Prop 3]... | |                                         | Save as reference      |
    +-[Attach v]------- [Send]-+ |                                         | Rename  Delete         |

B1 Across all three suites
- [x] (first pass) The same result actions, in the same order, as buttons and on right-click:
      - Use in... (a Mograph video, a storyboard frame);
      - Save as reference;
      - Edit in Image Suite;
      - Show in folder;
      - Delete.

      Results can then travel between suites (picture to video, model to video, video frame to reference).
      - `ResultActions.tsx`: one spec per result, the order fixed there (Use in… · Save as reference… · Edit in
        Image Suite · Show in folder · Rename… · Delete…). "Use in…" is a plain button for one place, else a menu;
        the right-click lists the places one by one, leaves out what is off, and the picture's own "Open file
        folder" gives way to "Show in folder" (GenerationMenu `hideFolder`).
      - Image Suite: the canvas toolbar, its right-click and History's right-click (on the image right-clicked, named
        in the status line when it is not the one shown). Use in… = Use as frame for shot… · Add to Mograph video…
        (`MographVideoPicker`, newest first; the image goes into the video's assets once).
      - 3D Suite: the model panel and its picture's right-click. The video dropdown goes; Use in… = Use as frame for
        shot… (its picture, `production:useFileAsFrame`) · Add to Mograph video… (off for a model with no .glb or
        .gltf, saying why). Edit in Image Suite hands `3d/<picture>` over. `MODEL3D_DIR` moves to shared.
      - Mograph's Export tab: an export's Use as clip for shot… (was "Use in storyboard…") · Save as reference…
        (`production:saveFileAsReference`) · Show in folder · Delete… (`mograph:deleteExport`, to the Recycle Bin);
        the saved frame shows as a picture with Use as frame for shot… · Save as reference… · Edit in Image Suite ·
        Show in folder. One status line under the list says what the last action did.
      - Proof: result-actions (6, new), suite-b4-ui (20), model3d-suite-ui (22), mograph-videos-ui (23), suite-frame
        (10, the three new channels' checks); full suite green (341 files); pa-suites-verify 41/41: 5f (an export's
        actions and right-click, Save as reference… of the video, the saved frame's actions), 9 (Use in…, Add to
        Mograph video… lands in the video's assets), 6d (the 3D panel's actions, its right-click, the .obj's reason,
        the model's picture as a shot's frame). Delete… of an export is tested, not run in the built app (it uses
        the real Recycle Bin).
- [x] (first pass) Background work is visible:
      - a dot on the suite's nav button while it works;
      - Mograph requests and exports and 3D jobs listed in Generations;
      - clicking one opens the right suite on the right item. Today clicking an Image Suite job there does nothing
        (`ProductionWorkspace.tsx:3013`).
      - Done: main enters a Mograph request, a Mograph export and a 3D request in the job ledger as they start
        (`suite-jobs.ts`; new kinds `mograph`, `mographExport`, `model3d`, and `itemId`, the video), and ends them
        with how they ended (the sessions' `send` now tells: its error, or stopped). Generations names their suite
        ("Mograph Suite", "Mograph Suite · MP4", "3D Suite"), shows an export's progress, and offers Stop, which
        stops the work itself. A row opens its suite; a Mograph row opens its video on the Assistant or Export tab
        (`MographWorkspace` `show`). The nav dots come from the same jobs (`suitesWorking`), Image Suite's too.
      - Proof: suite-jobs (6, new), mograph-videos-ui (24); full suite green (342 files); pa-suites-verify 43/43
        (5e the dot while an export runs and gone after; 9 Generations lists the export as Mograph Suite's and its
        row opens the video's Export tab).
- [x] (first pass) Empty states use this production's real references in their examples ("Animate [Logo] in over
      [City night]").
      - Done (`reference-examples.tsx`): Mograph's start card (a title card with the first picture reference, an
        opener over the second, and its "Type @ … like Logo"), 3D Suite's empty chat (a model from the first picture
        reference: first in Tripo mode, third in Forma mode), Image Suite's empty History ("Type @ to use a reference,
        like Logo."). A click puts the example in the composer with its tags as chips; on the button they read as
        the names, marked. No reference: the plain examples, as before.
      - Proof: reference-examples (4, new), mograph-videos-ui (25), suite-b4-ui (21); full suite green (343 files);
        pa-suites-verify 44/44 (5: the start card's first example names Logo).
- [x] (first pass) Undo and Redo in the header act on what is in front:
      - in Mograph Suite, the video, so its second Undo/Redo pair in the transport bar goes;
      - in 3D Suite, disabled;
      - elsewhere, the production, as today.

      Ctrl+Z follows the same rule, so it never undoes an unseen production change.
- [x] (first pass) The top-bar model picker shows and sets the model the PA and its suites really use, whenever the
      PA is in front.
- [x] @ works in every prompt box. The node-graph boxes say "type @" but have no menu
      (`NodeGraphModal.tsx:184,195,205,1027,1856,2016`).
      Done: the frame prompt node and every prompt node (video, edit, edit video, Genjutsu, sequence) use
      `ReferencePromptEditor` (no preview strip: the graph shows tagged references as wired nodes). The references
      come from `GraphPromptRefsContext`, without the graph's own wired inputs (a sequence's member frames). The @ menu
      renders in <body> at z 290 for every box, so the zoomed canvas no longer moves or scales it. Two fixes on the
      way: an unfinished `@Lo` is cleared on blur by where it was typed, not by the caret (the selection has moved by
      then, so the clean-up rarely ran), and the host hears of the blur after that, so a node saves the text without
      it. An `@` inside a word (`lo@lobby.com`) no longer opens the menu or gets cut.
      Proof: `test/graph-ref-tag-menu.test.ts` (5), assistant-composer (+1); pa-suites-verify 6g (menu at the caret
      on top of the zoomed graph, Enter wires Logo in; a click on the canvas clears `@Tri`), 46/46.

B2 Mograph Suite
- [x] (first pass) The left project rail becomes a video menu in a header row. A production has a few videos, and
      the editor gets about 230 px back. Inside the PA it has about 150 px less height than today.
      - `VideoMenu.tsx`: "<title> ▾" lists the production's videos (the open one ticked), then "Rename this
        video…" and "Delete this video…". Arrow keys move, Escape closes. "New video" sits at the right of the row.
- [x] (first pass) "New video" asks for a name. No "My first video" or "Untitled" appears on its own. A production
      with no video shows one card: the composer, three examples, and "Start empty".
      - The hook opens nothing when there is no video (`close()` when the last one is deleted). A message sent from
        the card asks for the name first (offered from the message's first sentence, `titleFrom`), then goes to the
        assistant. Cancelled, nothing is made and the message stays.
- [x] (first pass) The cost shows once, in the status line under the composer:
      - the "Generation cost" message in the transcript goes (3D Suite's too: its status line had the cost since A4);
      - the Export tab's cost list goes, since spend now lives in Expenses;
      - Export keeps voiceover and export.
      - Mograph's full cost line (`formatCost`) moved to shared, like 3D's `model3dCostLine`: the status line's
        tooltip uses it.
- [x] The production's brand (colors, font) and Design styles are offered to the agent. A "Use production brand"
      switch is on by default. Title cards then match the film with no extra words.
      - The switch is in the header row, with the palette's swatches; its tooltip says what it hands over. It shows
        only when Design has set a palette, a font or a style. Kept per video (`brandOff` in the video's document;
        a toggle does not move the video in the list).
      - Each message's state (`mograph/brand.ts`): the colors and the font (as a `fontFamily`), then each Design
        style for the pictures it makes, the master first. Off, the agent is told so: its history may still speak
        of the brand.
      - Proof: mograph-brand (7), mograph-session (+2), mograph-videos-ui (+2), pa-suites-verify 24/24.
- [x] Assets tab, "From this production": references, 3D models and Image Suite results, which drag straight onto
      the stage or timeline.
      - Grouped tiles under the video's own files (References, 3D models, Image Suite); each drags onto the preview
        or the timeline, or "Add to video" puts it in at the playhead. Dropped on the assets list, it only joins the
        assets.
      - Main: `mograph/production-files.ts` lists what a video can use (a reference's picture or video, a gallery
        model with a .glb, Image Suite's newest 60 pictures named from their prompts) and copies one in once per
        file, by hash, with its source in the sidecar. `@` tags use the same copy step now.
      - Proof: mograph-production-files (4), mograph-videos-ui (+2), suite-reference-tags still green,
        pa-suites-verify 25/25 (5d: the reference dragged onto the preview lands in the video, copied once).
- [x] One place to talk to the agent: the Storyboard tab's "Request changes" box becomes the same composer, with a
      context chip "about the storyboard".
      - `AssistantComposer` with "About the storyboard · revision N" above the box; @ tags, Enter sends, Stop while
        the assistant works, the model in its status line. Its button keeps the words "Request changes" and says
        why it is off ("Keep or undo your moves first."). New composer props: `sendLabel`, `sendBlocked`, `testId`.
      - Proof: mograph-storyboard-ui (30, updated to the composer; chip, label and the reason checked).
      - Still to check in the built app with a real storyboard (A7: mograph-verify-storyboard.mjs).
- [x] Header: "approach: explainer" becomes plain words ("Explainer"), or goes.
      - `APPROACH_WORDS` ("Demo from screenshots", "3D scene", ...), with the reason on hover. A new video's starter
        card names none.
      - Proof (first pass): mograph-videos-ui (12), updated cost tests (mograph-session, model3d, model3d-tripo,
        mograph-model3d-ui), pa-suites-verify 23/23 (start card, Start empty asks a name, header menu, rename from
        the menu renames the folder).
- [x] Later: "Use in storyboard": a finished render becomes a shot's video take, so it reaches Animatic and Assembly. Done: each export in the Export tab has "Use in storyboard…", which opens a shot picker (ShotPicker, reusable for B4: by scene, search, arrows/Enter/Escape, "Has a clip"). The export is copied into References once, as a reference video named after the video, and piped to the shot's output the way a dropped clip is (pipeline `pipeVideoFileToShot`); saved through `saveJobResult` so the Production Assistant refreshes. Verified in the built app (pa-suites-verify 5e: a real draft export placed on a shot).
      The Assembly timeline imports only audio today.

B3 3D Suite
- [x] (first pass) Rename and Delete for models. There are none today, and a production folder needs them. Done: in the model's side panel. Rename renames every file of the model (views, exports, Forma script) and moves its record, putting back what it renamed if a file fails; Delete sends the files to the Recycle Bin. Both wait while this production's request runs.
- [x] (first pass) The model detail opens as a side panel and no longer pushes the grid down. Done, with Close and Escape, and a search box over the gallery.
- [x] (first pass) "Save as reference": the preview becomes a production reference, so storyboard prompts can tag
      it. Done: name and category asked (the model's name, numbered if taken), copied into References by `saveGenerationAsReference`, the PA told through `saveJobResult`.
- [x] (first pass) Setup in one strip in the suite header: "Forma: set up / not set up (how)" and
      "Tripo: sign in / signed in". Today Forma's tick is in Settings > MCP servers. Done: the strip holds the toggle, Forma's state (ready, not set up with Set up…, error, starting) and Tripo's (Sign in, Sign out, Cancel), and New chat; the empty chat says what is missing for the chosen mode. The gallery's setup panels are gone. (No "3D Suite" title in the strip: the nav names it, as Mograph Suite's header does not repeat its name.)
- [x] (first pass) Pictures can be dropped anywhere on the suite, not only on the chat column. The attach menu adds
      "Production reference...", which inserts a tag. Done: a drop overlay says what a drop does; the attach button is a menu (AssistantComposer `attach.menuLabel`), and "Production reference…" starts an @ tag so the @ menu lists the references.
- [x] Later (bigger): a real 3D viewer to orbit a model before using it, reusing the Mograph stage's three.js loader
      (`mograph-stage/scene3d.ts`). Done: the side panel's "Picture | 3D" toggle (for .glb, .gltf, .obj, .stl) shows
      the model in 3D: drag to turn, scroll to zoom, right-drag to move, Reset view; a model's own animation plays (its
      first, in a loop). The loaders moved to `mograph-stage/model-loading.ts`, shared with the Mograph stage (glTF
      pictures as the page's policy allows, room light); .obj and .stl get a plain grey surface seen from both sides.
      three.js loads only when a model is first shown in 3D, not with the page.
      - Proof: model3d-suite-ui (3 new: toggle, error, animation; 17 in all); full suite green; pa-suites-verify 6d
        in the built app: three.js is not in the page's script, the model covers about a fifth of the canvas, a drag
        turns it, Reset view gives the same image as before (screenshots 05e/05f).

B4 Image Suite
- [x] (first pass) The cost shows once, on the button ("Last quote" goes).
- [x] (first pass) Mode tabs: "Generate · Edit · Upscale". "Edit image" is the odd one out.
- [x] (first pass) "Use as frame for shot...". Main already exports to `boards/`, but no button calls it
      (`SuiteCanvas.tsx:54`). Done: on the canvas toolbar and the result's right-click menu; it opens ShotPicker
      (off, with the reason, when the production has no shots). The image becomes the shot's frame as a new take of
      its frame generator (prompt and model kept, in `boards/<shot>/`) piped to the output, over a clip or reference
      it showed (they stay in its node graph): pipeline `pipeImageFileToShot`, IPC `suite:useAsFrame`, saved through
      `saveJobResult`. A status line under the toolbar says what happened. The unused `boards` export target went.
      ShotPicker's "Has a clip" now reads what the shot shows (`resolveShotDisplay`), not the old `videoPath` mirror.
- [x] (first pass) The edit-source picker gets a search box and category groups, plus "Recent results" and
      storyboard frames. Today it is a 220 px scroll of every reference. Done: the panel shows the chosen image
      (click for full size) and "Change…"; the picker (SuiteSourcePicker) groups Recent results (12), Storyboard
      frames, then references by category ("Uncategorized" first), with search (name, shot description, prompt),
      arrows, Enter, Escape. Switching to Edit or Upscale with nothing chosen takes the image on the canvas.
- [x] Variations made from a result are grouped under it in the history rail. Today the rail is flat, though
      branching is saved. "Branching from ... / Run as new root" becomes "Starting from [thumb] · Start fresh".
      Done: one level only (`suite-history.ts`: a run of tries sits under the image it started from, never a
      staircase, which is why the old tree was flattened), groups newest first, a group folds from its head.
- [x] Portrait sizes (9:16, 3:4, 4:5) where the model supports them. Today it offers 1:1, 4:3 and 16:9. Done in the
      shared ImageGenForm (so Design's reference generator gets them too): 1:1, 4:3, 16:9 always, the upright ones
      when the model's options list them; a size the new model lacks goes back to 16:9. Main accepts them for the
      suite and for reference generation (`imageAspectRatio`); the providers send a ratio only when the model lists it.
- Proof (B4): suite-b4-ui (15), suite-frame (7), the suite tests updated (suite-ui, suite-open-workspace,
  suite-prompt-display); full suite green (340 files); pa-suites-verify 36/36 with step 9 in the built app (tabs,
  grouped History, Starting from, Use as frame on a shot that played a clip, the grouped and searchable picker).

B5 PA shell
- [x] (first pass) Steps on the left, with no numbers (the user: people go back and forth during a production).
      Tools on the right: Moodboard, Image Suite, Mograph Suite, 3D Suite, then Expenses. Today Moodboard sits
      before Script without an icon, as if it were a step.
- [x] (first pass) The page headings lose their leftover numbers too ("1 · Script ingestion", "3 · Storyboard",
      `ProductionWorkspace.tsx:4664,4700,5023,5517`, `assembly.tsx:67`), and help texts say "from Design", not
      "from Step 2".
- [x] Later: "Pop out" for Mograph Suite, as Moodboard has, for a second monitor.
      Done: "Pop out" in Mograph's header writes any pending edit, then opens the detached window (new target
      `mograph`, with the video and tab to show) on that video. That window has "Put back". The main window keeps the
      panel and says where the suite went ("Show its window", "Bring it back here"), with no editor of its own, so
      only one is ever live. Mograph's events go to that window too. A Mograph row in Generations shows its job
      there. The suite also writes a pending edit at once when it goes away, so the other window opens it.
      Fixed on the way: the IPC check refused the `sequence` target, so a shot sequence's Pop out failed.
      Proof: detached-window (+2), suite-frame (IPC check), mograph-videos-ui (+2); pa-suites-verify 5g, 49/49.

Decided (2026-12-07, the user):
1. Video documents (spec, versions, chat) stay in app data, like the rest of the PA. Every file goes in the
   production folder.
2. No move of older Mograph and 3D work; it was all test projects.
3. Regroup the nav: steps on the left, tools on the right, with no step numbers.
4. All of Part B.
5. Commit the finished Tripo and approval-card work first (A0), on a branch (`feature/pa-suites`).

Accepted: Mograph and 3D now need a production.

Build order (each phase ends with its tests and gates green):
1. A0 commit.
2. Shell: A1, B5, plus B1's header Undo/Redo and model picker.
3. Storage: A2, A3.
4. Composer and tags: A4.
5. Words: A6.
6. B2 Mograph.
7. B3 3D (the viewer last).
8. B4 Image Suite.
9. B1 cross-suite: actions, background work, empty states, @ in the node graph.
10. A7 built-app proof, review, CONTEXT.md.

## Review (2026-12-07)

- All of Part A and Part B is built, phase by phase, each with its tests and the built-app check green.
- Last run, on the final build: full suite 345 files, 4003 tests; pa-suites-verify 50/50 (with 6h: app zoom in and out,
  screenshots `08-zoom-in` and `08-zoom-out`). Zoomed in (889 px wide) the side panel's tab names are cut short
  ("Assist…"); everything stays reachable.
- Independent review of `master...HEAD`, high effort, 10 findings:
  - Fixed: approval cards did not show in the popped-out Mograph Suite window (they show on both windows now, and
    answering on one takes it off the other). A Tripo sign-in could hold the shared loopback port for 10 minutes so
    any other sign-in failed (a newer sign-in takes the port over now; the older one ends as cancelled), and
    `listening` could reject unhandled. Tripo deliveries could overwrite gallery files the user had not agreed to
    replace (a split's later pictures, a .jpg for a .png, a second model, and a model's preview over a picture of its
    name): those take the next free "-2" now, and a picture of the name counts as taken. Two videos with one title
    wrote frames over each other in `out/mograph` (named after their folders now, "Intro" and "Intro (2)"). Export
    progress saved the ledger on every frame (only on a new percent now). `requestWords` could split an emoji.
  - Fixed as nits: a Tripo sign-in during a connection on the stored sign-in could open two browser tabs; the read
    tools hashed every gallery model on each call (cached by size and time now).
  - Checked, not a bug today: Chat's Stop with a replaced agent. Every path that replaces a running chat's agent stops
    it first, so its card is already withdrawn; Stop now stops the request's own agent as well, as a guard.
  - By decision: old Mograph and 3D data is not listed.
- Left as they are: "Step N" wording in the agent tool descriptions (`production-tools.ts`) and the film skill;
  mograph-verify A9 (recorder nondeterminism, before this branch); 720x600 with the graph open scrolls 13 px; the
  popped-out window reads the chat model once, and undo history does not carry over a pop-out.

# Approval cards: a Stop closes its own card, and no other (2026-12-06)

Asked: fix the approval card issue.

Found:
- Main sometimes answers an approval itself: Chat's Stop and the 3D tab's Stop deny every waiting approval, and a
  Mograph or 3D request's Stop denies its own. The window is never told, so the card stays up, and clicking it does
  nothing.
- The window holds one card at a time. A second approval (another surface, another project) replaces the first, and
  the first then waits until a Stop.
- Chat's Stop and the 3D tab's Stop deny every surface's approvals and Chat's verification consent ("deny all"), not
  only their own.

Plan:
- [x] Core: the agent asks `requestApproval(req, signal)` with the running request's Stop signal (its abort
      controller), so every host can scope an approval to its request.
- [x] Main: `user-prompts.ts` keeps the cards main is waiting on (approvals, verification consent): ask, answer,
      withdraw. A card answered by anything but the user is taken off the screen
      (`approval:cancel` / `verification:cancel`). index.ts uses it for both kinds.
- [x] Each Stop withdraws only its own cards:
      - Chat's approvals: the agent's signal.
      - Chat's verification consent: by chat.
      - 3D tab: its request's signal.
      - Mograph: already scoped.
      Then `rejectPendingApprovals` and the 3D tab's `releaseApprovals` are gone.
- [x] Window: cards wait in a queue (`components/PromptCards.tsx`). A new one waits behind the one shown, and a
      withdrawn one leaves the queue (approvals and verification consent).
- [x] Tests fail first:
      - core: the signal reaches the approval, and Stop aborts it;
      - user-prompts: withdraw by signal or owner hides only that card;
      - the queue: two cards in turn, a withdrawn one gone;
      - the 3D tab: Stop denies its own approval only.
      Then the gates.

## Review (2026-12-06)

- Built as planned. The built-app check has a new step 7. The 3D tab asks for a Tripo job and Mograph asks for a page
  capture at the same time:
  - the first card stays, and the second waits behind it;
  - the 3D tab's Stop takes its own card off, and Mograph's comes up;
  - Mograph's Stop leaves no card;
  - neither job ran.

  With the "take it off the screen" line removed, step 7 fails (the stopped card stays); restored, 8/8 pass.
- Found while proving it: with a card up, its backdrop covers the window, and the run records Stop as "covered by the
  card". So a Stop button can't be pressed then. A card was withdrawn without a click in other ways:
  - a settings or model change resets the agents;
  - the window closes;
  - before this change, a second card replaced the first. The first request then waited unseen, and a later Stop
    denied it with no card left.

  With the queue, every waiting card is on screen in turn.
- Behaviour change: a stopped agent's pending approval is now denied. Before, a card answered "Allow" after its agent
  was stopped could still let the stopped request's tool run.
- Gates: core 328 tests and check:fast (0 errors); app 3,806 tests and typecheck; build; ui:verify; built-app check 8/8.
  Mutation checks caught three changes: the queue, the take-it-off step (unit tests and the built app), and the
  signal in core.

# 3D: all of Tripo in both modes; Tripo and the 3D Assistant from the Mograph Assistant (2026-12-06, built; live run and review open)

Asked: the 3D Assistant should reach every Tripo tool the MCP offers (certainly making models), Tripo and the 3D suite
should be reachable from the Mograph Assistant, and models made there should show in the 3D gallery. UX and UI must
stay consistent and easy to understand.

Found:
- The gas-mask chat (Forma mode): "Tripo can't create a model from a text description here. Its tool only paints
  textures". True of what it was given: Forma mode gets only `tripo_texture_model` (`model3d/tripo-tools.ts:494`), and
  its instructions say "Tripo Studio paints textures" (`model3d/session.ts:104`). Tripo mode gets 2 of Tripo's 39 tools.
- Tripo's 39 tools, by what they are for:
  - make: text_to_model, image_to_model, multiview_to_model, generate_multiview_images;
  - surface: texture_model, generate_pbr, texture_upscale;
  - mesh: remesh_model, smart_low_poly_model, uv_unwrap, segment_model, complete_model, copy_model;
  - animate: rig_model, retarget_model, text_to_motion, list_motion_presets;
  - pictures: upscale_image, split_image;
  - the account (read-only): list_model_assets, list_image_assets, list_motion_assets, list_model_tasks,
    list_active_model_tasks, list_model_exports;
  - plumbing the app does itself: the upload grants, get_*_task (by id, by idempotency key, progress), get_*_asset,
    export_model / get_model_export, import_model, cancel_model_task.
- Tripo's own rules: signed links, grants and keys never reach logs or chat; one idempotency key per intent. Smart
  Mesh's native file is .fbx, and Mograph takes only .glb (needs `tripo_export_model`). Rigs and animations come as
  retarget clips that need an export bake.
- Mograph Assistant:
  - It has no 3D tools.
  - `mograph_import_file` reads only the project's `work/`, and exists only when a server is ticked "Mograph".
  - The Tripo connection is a local inside `registerModel3d` (`model3d/register.ts:64`), so Mograph can't reach it.
  - Its Stop doesn't release pending approvals (the 3D tab's does).
  - Mograph already plays a model's own animations (`Object3dInspector`).
- Core has no way for a long tool to report progress: a card says only "running" for minutes.

How it should read to the user (one story everywhere):
1. One 3D Assistant, one gallery, one Tripo sign-in. The Mograph Assistant asks that same 3D Assistant. What it
   makes lands in the 3D gallery and in the project.
2. The toggle picks who builds a new shape when the message doesn't say. Naming an engine wins: "use Tripo to..."
   uses Tripo in either mode. When signed in, every Tripo tool is there in both modes; Forma mode adds Forma.
   Tripo mode is Tripo only, and the agent says to switch the toggle for Forma.
3. The same words in every place:
   - tool names are Tripo's own;
   - every Tripo job's approval card has one shape: "Tripo Studio: <what> (spends your Tripo Studio credits)";
   - the 3D tab and Mograph end the cost line the same way: "N Tripo jobs (Tripo Studio credits)".
4. Every gallery card says who made it (Forma or Tripo) and where it was asked for (3D tab or Mograph, with the
   project's name).
5. There is one place to sign in to Tripo: the 3D tab. Everywhere else, the message names that button.

Decided (2026-12-06, the user):
- Mograph reaches 3D by asking the 3D Assistant (`model3d_make`), not with its own Tripo or Forma tools. This costs a
  second model's calls per model, about $0.10-0.20.
- Requests from Mograph don't show in the 3D tab's chat. They show as the gallery chip, and as the "Working for
  Mograph · <project>" bar while they run.
- The toggle keeps "Forma | Tripo"; the new meaning is in its tooltips and texts.

Plan:
- [x] A1 Read Tripo's tool schemas (`tools/list`, free) into a test fixture with no secrets, and have the stand-in
      serve it. A table puts each of the 39 tools in one of three groups: offered job, read-only pass-through, or
      plumbing.
- [x] A2 One engine, one table (`tripo-tools.ts`). Each job tool is offered under Tripo's own name, with Tripo's own
      schema, changed in three ways:
      - `idempotency_key` is removed; the app keeps one per intent (the key chain it has now).
      - A model-id argument also takes a gallery model's name. The app imports the model if Tripo doesn't have it
        (the ledger knows).
      - An image-key argument takes a picture's name. The app uploads it.

      The app waits for the job and puts the result in the gallery:
      - a model becomes a .glb plus its preview; a native .fbx goes through `tripo_export_model`, and the card says so;
      - pictures become .png files; a multiview sheet is saved as `<name>-views`, which the gallery already joins
        to its model;
      - a rig or animation becomes a .glb whose clips are baked in by export, which Mograph plays.

      Read-only account tools pass through with links removed. Plumbing is never offered. A tool Tripo adds later
      passes through if it is read-only; a new job tool is logged and waits for a table row.
      `tripo_make_model` becomes Tripo's own `tripo_text_to_model` and `tripo_image_to_model`. The app's defaults
      (HD 3.1, 100,000 faces, textured) apply when the agent leaves those settings out.
- [x] A3 One approval card for every job. The summary is "Tripo Studio: <verb> <input> as <name>.glb (spends your
      Tripo Studio credits)". The detail gives:
      - the settings in plain words;
      - what gets uploaded;
      - how many jobs it makes (an import or a conversion is one more).

      Read-only calls ask nothing.
- [x] A4 Modes and instructions:
      - Both modes get every Tripo tool when signed in.
      - `formaTexturing` becomes a "Tripo" paragraph: new shapes default to Forma. Use Tripo when the user names it,
        or for what Forma can't do (organic shapes, from a picture, rig or animate, remesh).
      - Tripo mode adds: "Forma is off; for exact shapes, switch the toggle."
      - `tripo.md` is rewritten around the six groups, and says which tool fits which request.
- [x] A5 Toggle words. The labels stay "Forma | Tripo", using the same component. The tooltips, the empty-state text
      and the sign-in text say the new meaning:
      - Forma: "Forma builds new shapes to exact sizes; Tripo paints them and does anything you ask Tripo for."
      - Tripo: "Tripo Studio does it all: models from words or pictures, textures, rigs, animation, remeshing."
      - One example in Forma mode names Tripo.
- [x] B1 `registerModel3d` hands index.ts:
      - a way to run the 3D Assistant for another surface;
      - the gallery (list a model, take a model);
      - the Tripo state.

      There is still one Tripo connection per profile.
- [x] B2 Mograph tool `model3d_make` `{brief, name?, engine?: forma|tripo, pictures?}`.
      - It runs the 3D Assistant with the 3D tab's mode, skill, tools and gallery, in a fresh context (not the 3D
        tab's conversation). `engine` is set only when the user named one.
      - The 3D Assistant's own approval cards appear in Mograph.
      - Mograph's Stop stops it and cancels the Tripo job. Mograph's Stop also starts releasing pending approvals,
        as the 3D tab's does. (Built differently after review: each request asks its approvals with its own Stop
        signal, so Mograph's Stop denies only the approval its request waits on. A global release would also turn
        down Chat's, the 3D tab's or another project's.)
      - One 3D run at a time. While the 3D tab is busy, the card says "Waiting for the 3D tab" until it is free;
        Stop leaves the wait.
      - The new models go into the project's assets by the "Add to Mograph project" path.
      - The result gives the asset paths and the preview, so the Mograph agent places them as `model` elements.
- [x] B3 Mograph tool `mograph_add_model` `{model}` puts a gallery model in the project by the same path. It is always
      there; no server tick is needed.
- [x] B4 Mograph's message state lists the gallery's newest models, so "use the gas mask from the gallery" works.
      `surface-skills/mograph/SKILL.md` gets a short "3D models" paragraph: when to ask the 3D Assistant, and when
      primitives are enough. (Built: SKILL.md was 254 characters under its 20,000 limit, so it got one table row that
      points to `references/spec-3d.md`, where the paragraph is.)
- [x] B5 Progress where the user is looking:
      - A small core addition: a tool can report progress lines, which the tool card shows ("3D Assistant (Tripo):
        texture job, 1 min 10 s"). (Built without a core change: the lines show in the Mograph chat's status row,
        "3D Assistant · Tripo: text to model job running", and clear when the request ends.)
      - While a run for Mograph is going, the 3D tab shows "Working for Mograph · <project>" with a Stop button, and
        the toggle is locked.
- [x] B6 Mograph's cost line adds the 3D run's model calls, plus the same "N Tripo jobs" ending. One shared formatter
      writes it.
- [x] C1 `model3d/gallery.json` records, per model:
      - who made it: Forma, or Tripo and which operation;
      - where it was asked for: the 3D tab, or a Mograph project (id and name);
      - when.

      The Tripo engine, Forma's export (script save) and runs for Mograph write it. Older models have no record; one
      with a `.forma` beside it reads as Forma.
- [x] C2 Card chips: "Forma" or "Tripo", and "Mograph · <project>". The detail panel says, for example, "Made by Tripo
      (text to model) for Mograph · <project>, 7 Dec". (Built as "Made by Tripo (text to model), asked for by the
      Mograph Assistant for “<project>”, <date and time>".)
- [x] C3 A model made from Mograph shows in the 3D gallery at once. (The media protocol already serves .jpg.)
- [ ] D Proof. Tests fail first, then pass:
      - [x] Forma mode, signed in, offers `tripo_text_to_model` (fails today).
      - [x] The instructions no longer call Tripo a painter.
      - [x] Every one of the 39 tools is in the table.
      - [x] Each kind of output works against the stand-in: a model, .fbx to .glb, pictures, a rig plus a baked
            animation.
      - [x] Mograph: a model lands in the gallery and in the project's assets; Stop cancels; the wait for a busy tab
            works; the cost line is right.
      - [x] The gallery records are written.

      Then:
      - [x] Extend the built-app check: "use tripo to generate..." in Forma mode, a model asked for from Mograph
            (chip, project asset, drawn), and no console errors. (7/7.)
      - [x] Independent review. Six findings, all fixed, each with a test that failed first:
            - A run used the tab's Forma scene. It now empties the scene at its first Forma call and again before it
              frees the tab, so the tab's next message is told the scene is empty.
            - Mograph's Stop denied every app approval. Approvals now carry the asking request's Stop.
            - Forma plus Tripo added both crate and crate-textured. Only the newest is added now; the others are named
              for `mograph_add_model`.
            - GIF/SVG pictures were dropped silently. They are now refused before the run starts.
            - The progress line was lost when the project was reopened. It is now in the project view.
            - Models were added after a Stop. Nothing is added now unless the request finished.
      - [ ] Live run (spends credits): one model from Forma mode and one from Mograph. A rig plus animation only if
            you want it. Waits for your go-ahead.
      - [x] Full gates.
      - [ ] `npm run review`, once `GAB_API_KEY` is there.

# 3D Assistant: Forma/Tripo toggle, Tripo Studio MCP for models and textures (2026-12-06, built; two open items)

Builds on #51 (the 3D Assistant beta tab). Spec: the batch text of 2026-12-06 (items 1-8 and the acceptance checks).

Found before building:
- `msapi.tripo3d.ai/mcp` answers 401 with protected-resource metadata pointing at `oauth.tripo3d.ai`. That server
  supports dynamic client registration, PKCE S256 and public clients (`token_endpoint_auth_method: none`), which is
  what `mcp-auth.ts` already does. Advertised scopes: asset:read/download/upload/create/edit, task:read/cancel (no
  `offline_access` advertised, but asked for it is granted: a refresh token, access tokens of 15 minutes).
- The registration endpoint is rate-limited: the first probe got 429 "registration rate limit exceeded",
  `retry-after: 1383`. Register once per machine and keep it; say so in plain words when it happens.
- Mograph refuses Draco/Meshopt/KTX2 GLBs (`model-import.ts`): check what Tripo's GLBs carry.

Plan:
- [x] Probe: signed in (Tripo's Ory Hydra refuses an OAuth `state` under 8 characters: `invalid_state`; the SDK
      sends one only if the provider has `state()`), listed the 39 tools, and textured a real gallery GLB over MCP:
      `tripo_create_model_upload_grant` + signed PUT + `tripo_import_model` + `tripo_texture_model`. No REST fallback.
- [x] OAuth without surprise browser tabs: only "Sign in to Tripo" opens the browser; signed out = no request at
      all. A random 32-character `state`, checked on the callback (Chat's MCP sign-ins get it too). Plain-words
      errors (rate limit, expired or revoked sign-in, declined, a callback Cascade did not start).
- [x] Tripo connection owned by the 3D tab (`model3d/tripo-connection.ts`): app-defined server, tokens encrypted
      under the profile, refresh via `offline_access`, sign in / sign out, status for the page.
- [x] Mode setting `forma | tripo`, saved; toggle in the 3D tab's header = the top bar's `SegmentedToggle`
      (`components/SegmentedToggle.tsx`, which `MediaProviderToggle` now uses too).
- [x] Tripo mode: `tripo_make_model` (text or an attached picture) and `tripo_texture_model`
      (`model3d/tripo-tools.ts`); gallery gets `name.glb` + `name.webp` (Tripo's preview is WebP). Instructions:
      `app/src/main/model3d/tripo.md` (packaged as `model3d-tripo.md`; not in `surface-skills/`, which the Mograph
      Assistant lists whole).
- [x] Forma mode: Forma tools plus `tripo_texture_model`; the copy is fitted back to the Forma model's size and place
      (`skip_normalization` + `fitTo`). Tripo's GLBs require Meshopt: decoded on download (`model3d/glb-plain.ts`).
- [x] Gallery: "Add to Mograph project" (the Mograph import path: checked, packed, drawn with three.js).
- [x] Credit spend: Tripo reports none (no cost field, no balance tool). The approval names the spend; the cost line
      counts the Tripo jobs ("2 Tripo jobs (Tripo Studio credits)"); the agent never states a credit figure.
- [x] Tests, built-app check (`app/scripts/model3d-tripo-verify.mjs`), live run with the real account, independent
      review (no `GAB_API_KEY`; spec saved as `tasks/tripo-studio-spec.md` for `npm run review` later).

Open:
- [ ] Credit cost per job: Tripo's MCP reports none, so read it in Tripo Studio's credit history for the test jobs
      (2026-12-07 UTC): probe import 00:04:55 + texture about 00:10:35 (Blender valve); live in-app text-to-model
      00:46:03 (treasure chest, HD v3.1, textured, 20,000 faces), import 00:47:46 + texture 00:47:51 (Forma crate).
- [ ] Known limits, not fixed (review nits): a callback with a wrong `state` ends the sign-in (fails closed; sign in
      again); a refresh that meets a Tripo server error (5xx) is treated by the MCP SDK like a refused sign-in, so the
      person is signed out and signs in again.

## Review (2026-12-06)

- Items 1-8: toggle = the top bar's own component (computed styles identical in the built app); Tripo mode makes
  textured models from words or a picture; Forma mode textures through the MCP import (no REST fallback, so no
  billing change); OAuth sign-in to `msapi.tripo3d.ai/mcp` works from Cascade itself (live, 9 s); models land in the
  gallery and go into Mograph projects; no installs; credits: Tripo reports none, the cost line counts jobs.
- Evidence: built-app check 6/6 (`tasks/screenshots/2026-12-07T01-11-23-340Z-model3d-tripo/`), live run 5/5 against
  the real account (`tasks/screenshots/2026-12-07T00-45-50-493Z-model3d-tripo-live/`: chest 1 min 40 s; crate
  import 5 s + texture 37 s, fitted back to 0.40 m exactly; both drawn in Mograph's preview and a recorded frame;
  no console errors). App 3,763 tests, core 327 + `check:fast`; `ui:verify` clean.
- The live run's main log showed the MCP SDK leaking one abort listener per request on a shared Stop signal
  ("MaxListenersExceededWarning" half a minute into a job): fixed in `tripo-connection.ts` (a signal per call).
- Independent review: 5 defects, all fixed red-first: a stopped or failed job's idempotency key was a dead end for
  that intent (now `<key>`, `<key>-2`...); the sign-in told the page "signed-out" so Cancel never showed, and a Cancel
  before the callback server listened hung forever; a Forma request waited for a pending browser sign-in; the cost
  line counted a picked-up job twice; a model Tripo no longer has stayed in the ledger (now imported again). Also: the
  Tripo instructions had been put in `surface-skills/`, which the Mograph Assistant lists whole (moved).
- The live run used the code before the review fixes; on its path (first key, one sign-in, no Stop) they change
  nothing, and the fixed paths are proven against the stand-in.

# Open items (2026-12-06)

Everything else that was in this file is finished and now in `tasks/archive/todo-2026.md`. Each item below names the
archived section that has its details.

Decision waiting on the user:
- [ ] Image wait cap: keep 150 s, or go back to the 20 min decided earlier? 150 s was kept because image jobs share
      one queue per production (`enqueueGeneration`): a 20-min wait would hold every other image job on that
      production, and Fetch now works on every surface ("Pending generation jobs ...", "Not changed").

Waiting on the user (each spends model or vendor credits, or needs a login):
- [ ] Live Fetch check of the pending-jobs work (so far proven against fake providers only). First, free: a
      developer-only setting that shortens the wait caps (for example an environment variable read where
      `higgsfield-cli.ts`, `openart-cli.ts` and `openart.ts` set them), so a cheap image job outlives its wait on
      purpose. Then per provider (Higgsfield CLI; OpenArt CLI after `openart login`): one image on the image node
      and one on an edit node time out, and Fetch on that node lands the image there. A few cheap images in all;
      fold it into the two CLI checks below ("Pending generation jobs ...").
- [ ] One live run of the Mograph Assistant with the real Blender MCP server ("Mograph Assistant: MCP servers
      (Blender) as in Chat", step 10).
- [ ] Prompt-caching live proof: `core/scripts/cache-live.ts` on the direct key, about $0.50 on Sonnet 5.5, stops
      itself past $2 ("Prompt caching, skill routing, compaction threshold, cost readout", step 5).
- [ ] Folder-skill live scenarios film-after, script-e2e and topview, skipped while the provider was out of balance;
      harness and scenario folders are ready ("Folder skills (Agent Skills format) in the skills loader").
- [ ] OpenArt CLI live check, after `openart login`: lock `model list/form`, `account` and `creation` to real
      replies, one cheap image end to end ("OpenArt CLI provider (openart-cli transport)").
- [ ] Higgsfield CLI paid round trip: one cheap `generate create` + `generate wait` ("Higgsfield CLI provider
      (higgsfield-cli transport)").

Ready to build, not asked for yet (found in the pending-jobs work; "Pending generation jobs ..." and "OpenArt video
download: time-limited"):
- [ ] A pending receipt per node instead of one per shot. Today a new job on a shot replaces the older receipt when
      it submits, and a success clears it; so two jobs at once on one shot (also a sequence job and its anchor
      shot's own job, or a draft finalize) can overwrite or clear each other's receipt. The runner's save copies a
      job's in-memory slot over the disk copy (`applyJobShotChanges`), so only a keyed store fixes it (receipts by
      node, with their sinks, rechecks, Fetch buttons and a migration of the single slot).
- [ ] Receipts for reference images and character sheets: there is no shot to hold one, so a timed-out reference or
      sheet job can't be fetched.
- [ ] Time limits on the last requests without one: the Settings key test's `/models` call (`app/src/main/index.ts`
      ~2254; can hang the Test button), the OpenArt reference uploads (`app/src/main/openart-upload.ts` ~127 and
      ~195), the Whisper model download (`app/src/main/voice.ts` ~104; streamed with progress, so it needs an idle
      timeout rather than a total one).

Deferred (not asked for):
- On-demand `verify` tool; a compaction budget per model ("Harness competitiveness").
- Several copies of the camera-grid, upscale, image-generation and tween nodes; Phase C, "if asked" ("Node graph:
  multi-instance nodes + edit-video availability"). Edit-video has since become multi-instance.
- OpenRouter prompt caching; a stable/mode split of the system prompt; replayed thinking kept across agent rebuilds;
  usage of streams stopped mid-way ("Prompt caching ...", Review, Deferred).
- Right-click menu nits: "Edit externally" on a picture of a deleted Mograph project says "Production not found.";
  the suggested Save name is "assets_photo.png" ("Right-click menu on the Mograph Assets tab and the 3D gallery").

Dropped: "3D-model (ModelgenClient) generations aren't billed to the ledger" (Per-project expenses): no
`ModelgenClient` or other 3D-model vendor generation is left in `app/src`.

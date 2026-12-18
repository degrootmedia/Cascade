# Cascade – working rules for the coding agent

These rules apply to every batch of work on this repo. See `CONTEXT.md` for the domain vocabulary.

## Standing workflow rules

1. **Evidence in reports.** Every item report must include the commands actually run and their output (or the relevant tail), and a screenshot for any change that is visible in the UI. A claim like "all tests pass" without output does not count as verification.
2. **Reproduction-first tests.** For every bug fix, add or extend a regression test and show it failing on the pre-fix code once, then passing after the fix. The report must include both runs.
3. **Loop breaker.** After 3 failed edits to the same file, or 3 failed attempts at the same fix, stop. Summarize what was tried and what was learned, and propose a new plan before continuing.
4. **No Cascade window on the desktop.** Never launch the Cascade GUI visibly during tests or verification. Use hidden/headless test mode. If a visible launch is genuinely required to verify something, ask first. The person at this computer is working, playing or streaming while you run things; a window that takes the keyboard from them is a bug you caused. How: see "Hidden test mode" below.

Also: change file text with the edit tool only, never with PowerShell text rewrites (a repo test scans for the resulting encoding damage). Lessons live in `tasks/lessons.md`; mechanical ones are enforced by tests in `app/test/lessons-guards.test.ts`.

## For the human operator (not the agent)

5. **Session hygiene.** One batch = one fresh session. Name sessions for multi-day work. If the agent takes a wrong direction and two corrections do not fix it, rewind to before the bad turn instead of patching a confused session.
6. **Reasoning effort.** Plan a batch at the highest effort setting, implement at high, and run the verification/review pass at the highest setting again. Do not run whole sessions at max effort.

## Session start ritual (before writing any code)

1. Run `node scripts/session-start.mjs` (recent commits, batch scoreboard, smoke checks).
2. Read `tasks/progress.md`.
3. Pick the next `in-progress` or `not-started` item from `tasks/batch-state.json`.
4. Only the `status` field of an entry may be edited (values: not-started, in-progress, passing, blocked); `node scripts/check-batch-state.mjs` enforces it against git HEAD.
5. At session end, append completed / blocked / next to `tasks/progress.md` in a few lines.

## Fresh-eyes reviewer

A read-only reviewer (`reviewerMode` in core; instructions in `tasks/reviewer.md`) grades a finished batch against the original spec text plus the diff, without seeing the implementing chat. Its tools are only read_file, list_directory, glob, grep, enforced in `Agent`'s constructor and tested in `core/test/reviewer.test.ts`.

- **Use it** before reporting complete any batch that touches shared or stateful code: project storage, the job ledger, the node graph, provider backends.
- **Skip it** for trivial batches (copy, styling, docs).
- Run from `core/`: `npm run review -- --spec <spec file> [--base <git ref>]`. Include its graded report in the batch report.

## Hidden test mode (rule 4)

Every script in `app/scripts` that starts Cascade starts it hidden. There is nothing to remember: the scripts go through `spawnCascade` (`app/scripts/lib/launch.mjs`), which sets `CASCADE_TEST_HIDDEN=1`, and `npm test` runs with the same flag.

- **What hidden means.** The window is created with `show: false` and is never shown, focused, raised or flashed. No taskbar button, no dialog, no message box, no native menu, no browser or Explorer window, no notification, no sound. Each of those is written to the run's `main.log` as `[test-hidden] ... kept off the desktop`; a file dialog answers "cancelled" and a message box answers as if dismissed. The window is still a real one drawing at full rate on the GPU, at the same size as on screen, so the DOM, Playwright, `page.screenshot` and `capturePage` work as they do visibly (`app/src/main/test-hidden.ts`). A script that asks for a maximized window (`windowState.isMaximized` in its profile) gets a window of a maximized window's size, not shown.
- **The profile.** A script must give its Cascade a profile of its own (`CASCADE_USER_DATA`, a temp folder); the launcher refuses to start otherwise, and a hidden Cascade pointed at the real profile uses a temporary one instead. A Cascade the person has open is never touched: there is no shared lock, port or file. The only exception is the three paid live checks that exist to test the person's real sign-ins (`model3d-live.mjs`, `mograph-live-images.mjs`, `mograph-live-metro.mjs`, `realProfile: true`); they are hidden too.
- **Leaving.** The launcher ends every Cascade it started, with its process tree, when the script ends or is interrupted, and a Cascade whose script is gone leaves on its own within a few seconds. A build that cannot start writes why to stderr and `crash.log` and exits 1 instead of showing an error box.
- **A new script** starts Cascade with `spawnCascade(electronPath, [launchDir], { env, stdio })` and nothing else; `app/test/test-hidden-guards.test.ts` fails on a direct `spawn` of Electron and on a `new BrowserWindow(...)` in the main process that does not go through `testWindowOptions(...)`.
- **Never** run `npm run dev`, `npx electron .` or the installed Cascade to check something: those open a window. Take screenshots with `npm run ui:verify` or a script.
- **Watching by eye (the person, or you after asking).** Add `--visible` to any script, or set `CASCADE_TEST_VISIBLE=1`: `node scripts/ui-verify.mjs --visible`. The window opens as it always did; the profile is still the run's own.
- **Proof.** `node scripts/focus-audit.mjs -- <command>` runs a command while it records which window is in front and every window that appears, and fails (exit 3) if anything the command started showed a window, took the keyboard or was left running. `node scripts/focus-audit.mjs --self-test` checks the recorder itself. Run a new or changed built-app script under it once and put the verdict in the report.
- **Could not run hidden?** Say so in the report, by name and with the reason. Do not skip the check and do not show the window without asking.

## Verify a UI change

1. From `app/`: `npm run build`, then `npm run ui:verify [-- --views "Chat,Production Assistant,Mograph Assistant"]`. For a change to the Mograph Assistant also run `node scripts/mograph-verify.mjs`: it drives the built app end to end against a local stand-in model (generate, edit, record, export) and needs no API key. After touching the recorder run it twice, with `--scale 1` and `--scale 1.5`: a video must record the same pixels on every display. All three checks take `--app <folder>` for a side build when the dev app is using `out/` (see `tasks/lessons.md`).
2. It launches the built app hidden (see above), with a throwaway profile (`CASCADE_USER_DATA`, a temp dir) and a local-only debug port (`CASCADE_DEBUG_PORT`), clicks each named view tab, and writes PNGs plus `report.json` and a copy of `main.log` to `tasks/screenshots/<timestamp>/`. Real user data is never touched.
3. A fresh profile has no API key, so Settings opens on its own; `first-run-modal.png` shows that, and the modal is then hidden so the other views can be captured.
4. Exit code 1 means a renderer error, page error or crash was logged; each is listed in the output and `report.json`.
5. Logs: `<userData>/main.log` (main process and renderer warnings/errors, rotated at 2 MB) and `crash.log`. For a normal run, userData is `%APPDATA%\cascade-app`. Search the run's `main.log` copy for `[renderer:error]`.
6. Include the screenshot paths and the verify output in the batch report (evidence rule 1).
7. Self-test of the log pipeline: `npm run ui:verify -- --inject-error` must exit 1 and list `UI-VERIFY-DELIBERATE-ERROR`.
8. Only tab views are scripted; to reach another view, add its name via `--views` if it is a tab, otherwise extend `scripts/ui-verify.mjs`.

## Checks

- Fast check (typecheck + lint), run from `core/`: `npm run check:fast`.
- Full suites: `npm test` in `core/` and in `app/`.
- Prettier formats each edited file automatically; do not hand-format.

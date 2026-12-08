<!-- Active work only. Finished items (with a Review section and no open checkboxes) live in tasks/archive/todo-2026.md. -->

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

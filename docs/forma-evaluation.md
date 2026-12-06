# Forma evaluation (branch `feature/forma-eval`, 2026-12-06)

Forma is a headless solid modeler: a short script in its own language ("Forma-Pipe") becomes closed polygon solids, a
studio preview picture and a `.glb`. Source: `github.com/wrong-nebula/forma` (master at `e2c7948` when read); the
published npm package `forma-3d` 0.4.5 was used; license GPL-3.0-or-later. This report covers the install on Windows,
what was built in Cascade to try it, the test props, the Blender round-trip, cost, licensing and a recommendation.
Merging the branch is a separate decision.

## Recommendation: adopt, as an opt-in beta, kept outside Cascade

Forma does one narrow thing well: hard-surface blockouts (valves, doors, devices, crates) that are always valid solids,
for about $0.08-0.19 of model use per prop and under a minute. Its output imports into Blender intact and at the
right size, and its preview is a usable layout plate for a storyboard. It does not replace Blender for anything that
has to look finished. Conditions:

1. **Keep it external.** The user installs Forma; Cascade starts it as an MCP server from the user's `mcp.json`.
   Never ship Forma's files in Cascade's installer and never import it as a library (see Licensing).
2. **Pin the version** (0.4.5 now) and re-test before moving: the docs are already ahead of the release.
3. **Before calling it more than beta:** a "Use as layout reference" action that puts a preview into a production's
   `references/` with purpose `layout`.
   Done since (see the two "Follow-up" sections below):
   - each model's script is kept beside it (`name.forma`), so a model stays editable after a restart or a new chat;
   - the 3D chat takes reference pictures;
   - the 3D tab runs its own Forma process, apart from Chat's.

What would change this to "park": if storyboards in practice never use blockout plates (image models alone are
enough), the fourth tab is not worth its upkeep. Forma would still be useful from Chat through the skill alone.

## Install outcome (Windows 11, Node 22)

- **Route:** the npm package. It is JavaScript plus a WebAssembly engine of about 1 MB, with no dependencies and no
  install scripts. Forma's releases have native binaries only for Linux (musl). A Windows native build needs a Rust
  toolchain, which is not on this machine and was not installed.
- **Command, pinned:** `npm install --ignore-scripts --prefix %LOCALAPPDATA%\forma-3d forma-3d@0.4.5`.
- **Cascade's `mcp.json`:** a server named `forma`, command `C:\Program Files\nodejs\node.exe`, argument
  `%LOCALAPPDATA%\forma-3d\node_modules\forma-3d\bin\forma-mcp.mjs`. It is a local-command server, like Blender, and
  "On demand" in Chat, like Blender.
- **Start time:** `npx -y -p forma-3d@0.4.5 forma-3d-mcp` also works, because Cascade's stdio transport handles `npx`
  on Windows. The pinned install was chosen because it starts in 0.15 s instead of 1.8 s, needs no network at start
  and cannot drift to a new version.
- **Following the docs:** the README asks an agent to `curl` a setup runbook and follow it. The runbook was read from
  a clone instead; nothing remote was piped to a shell.
- **Platform assumptions:** the README's quick starts use POSIX shell heredocs and `./target/release/forma`. They work
  in Git Bash, not in PowerShell. The npm package itself is platform-neutral.
- **Docs ahead of the release:**
  - The runbook's smoke test calls `features()`, which 0.4.5 does not have (`features(): unknown function`). Without
    that line the smoke test passes.
  - Newer docs show loading local files with `load()` over MCP; 0.4.5 cannot.
  - The CLI's `eval --critique` printed nothing on a script where `forma lint` found 6 warnings.
- **Changes to the real profile, with backups:** `%APPDATA%\cascade-app\mcp.json` gained the `forma` entry (backup
  `mcp.json.bak-forma-eval`); `settings.json` gained `forma` in "On demand" and, from the live run, in the new "3D"
  list (backup `settings.json.bak-forma-eval`). Forma itself is in `%LOCALAPPDATA%\forma-3d`.

## Windows reliability

Every Forma run in this evaluation ended cleanly on Windows, with no crash, hang or garbled text:

- dozens of CLI evaluations;
- MCP probes;
- the built-app check with the real server (8/8, then 11/11 with the follow-up);
- two live runs with Claude (four props and one bad input).

Speeds:

- An evaluation takes 10-100 ms.
- A 768 px preview renders in 10-35 ms.
- A whole prop, from the user's message to the gallery, took 20-50 s, nearly all of it the model writing the script.

There is one Windows hazard, and the 3D tab guards against it. Forma writes a file wherever it is told, and a
relative path resolves against Cascade's own working folder: the program folder in an installed app. The 3D tab
rewrites every path into its working folder and refuses any path outside it, before the user is asked to approve.
With the guard removed, a test wrote `escape.glb` into the repository root.

## What was built on the branch

- **The "3D Assistant (beta)" tab,** fourth in the view switcher. It uses the same `.view-tab` classes and look as the
  tab restyle (commit 9dce069).
  - Left: a chat with Send/Stop and a cost line per request.
  - Right: a gallery that groups `name.glb`, `name.png` and `name-views.png`, plus a detail view and Show in folder.
  - It shows a setup notice when no 3D server is on.
- **Settings > MCP servers:** each server gets a "3D" switch beside "On demand" and "Mograph" (`settings.mcpModel3d`).
  Inside the 3D tab the ticked servers' tools are always attached, whatever "On demand" says.
- **Main process (`app/src/main/model3d/`):**
  - one persistent conversation (`<profile>/model3d/session.json`);
  - files in `<profile>/model3d/work/`;
  - "New chat" clears the conversation and keeps the files;
  - the path guard (`paths.ts`);
  - previews go to the model when it can see, but are kept out of the saved history;
  - every Forma call asks for approval, as MCP calls do in Chat.
- **The skill `app/skills/3d/forma.md`** (9.2k characters, 10.7k after the follow-up; under the 20k cap). It is a flat Cascade skill
  (`kind: utility`, `namespace: 3d`, triggers), listed in Chat and used whole as the 3D tab's instructions.
  - Forma's own SKILL.md (13.7k) would have fit under the cap. It was rewritten in our own words for two reasons: its
    text is GPL-3.0, and it describes the newer docs (`features()`, local `load()`), not 0.4.5.
  - The two recipes in it were run exactly as written (all parts `WT=ok NM=0`).
- **Checks:**
  - `app/test/model3d.test.ts`, 22 tests. They use the real MCP manager and agent against a Forma-shaped stdio
    stand-in.
  - `app/test/model3d-skill.test.ts`, 4 tests.
  - One more Settings test.
  - `app/scripts/model3d-verify.mjs`: the built app, an isolated profile, a stand-in model API, the real Forma
    server.
  - `app/scripts/model3d-live.mjs`: the real profile; it spends credits and refuses to run without `--spend`.

## Follow-up: each model's script beside it, and reference pictures (2026-12-06)

Asked for after the first review: keep the script next to the model, and let the user attach pictures for reference.

**Scripts (`name.forma`).** Forma keeps a scene, not a script, so the app records one (`app/src/main/model3d/script.ts`).
- What it records: every eval the 3D tab sends, mirroring Forma's state stack as probed on 0.4.5:
  - a successful eval adds its code;
  - an eval Forma rolled back ("ERR: line N: ...") adds nothing;
  - an eval whose file could not be written after it ran is kept, and the script is marked unsure;
  - undo, checkpoint, rollback and reset do what they do in Forma.
- When a 3D call writes a model file (`.glb`, `.gltf`, `.stl`, `.obj`, `.3mf`, `.step`, `.blend`), the app writes
  `name.forma` beside it.
  - The file starts with the app's notes (`#:` comments): what it is, the rebuild command, and a warning when the
    model was written without `scene: true` or a call could not be followed.
  - Then come the evaluations in order.
- The gallery lists the script with the model (`glb · png · forma`).
- A new tool, `model3d_read_script`, gives a saved script back to the agent. It is read-only and limited to the
  gallery, so no approval is asked.
  - The skill's new section "Changing a model later" says how to use it: read, `tx reset`, evaluate the script
    unchanged, make the change, export.
  - A script that is read back and evaluated again loses the old notes, so headers never nest.
- The scripts follow the scene: an MCP reload restarted the servers and started the scripts again. (Since the next
  follow-up, New chat empties the tab's scene and its script, and only a change to the tab's own servers restarts
  them.)
- Proof that the script is the model:
  - A scene built in three evals, with a failed eval and an undo between them, exported the same `.glb` byte for byte
    as its script in one run of Forma's CLI (`forma-3d eval --scene --out x.glb x.forma`).
  - The built-app check repeats this for both of its models.
- Limits:
  - Only calls made from the 3D tab are recorded. While Chat shared the Forma process, a change made from Chat to the
    same scene was missing from the script. The tab's own process (next follow-up) removed this limit.
  - A model made before this change, or in Chat, has no script.

**Reference pictures.** The 3D chat now takes pictures, as Chat does:
- how: an attach button, paste, or drop on the chat;
- at most 6 per message, PNG, JPEG, WebP or GIF;
- each is shrunk to 1,568 px on its long side before sending;
- thumbnails can be removed; a model that cannot see gets the same warning as in Chat.
Main checks each picture again (type, data URL, count) and refuses the message otherwise. The user's pictures stay in
the saved conversation, so later requests still have the brief; the tools' previews are still dropped from it. The
skill says what a solid model can take from a picture (proportions, masses, the layout of details) and what it cannot
(texture, printed text, logos).
- Limit: the pictures are stored in the conversation file as data URLs (a few MB for a full message), and that file
  is written at each step of a request.
- Found while testing, older than this branch: no page-wide guard stops a file dropped outside a drop zone from
  opening in the window. Packaged builds trust every `file://` address. The 3D chat now always takes a file dropped on
  it; the rest of the app is unchanged.

**Results.**
- App suite: typecheck plus 315 files and 3,633 tests passed. Of these, 13 are new in `model3d.test.ts`, now 35 tests:
  - the script's bookkeeping, one test per probed Forma rule;
  - scripts written beside models (eval and export), and none for a picture alone or an unseen scene;
  - the read tool, including names that try to leave the gallery;
  - the round trip after New chat;
  - pictures in the request and in the saved history, previews not;
  - main's picture checks, the send handler, and a restart versus a switch change.
- Mutation check: eleven deliberate breaks, each caught by a failing test.
  - Covered: failed evals kept, undo ignored, notes kept on replay, the user's pictures stripped, previews kept,
    scripts kept after a restart, scripts forgotten on a switch change, any picture type accepted, the read tool
    unconfined, an empty script saved, the partial-export note dropped.
  - The first run of the tests also found a real bug, now fixed: a server restart cleared the list of scripts, but the
    live agent's tools still held the old ones.
- Built-app check with the real Forma server, now 11/11. The new checks:
  - 4: `test-valve.forma` is written beside the model;
  - 9: a 3000 x 2000 picture is chosen, a second is dropped and removed, and the one sent reaches the model at
    1568 x 1045 and shows in the chat;
  - 10: after New chat the agent reads the script, rebuilds the scene in one eval and saves `test-valve-v2` with its
    own script;
  - 11: Forma's CLI rebuilds both `.glb` files from their scripts, byte for byte.

## Follow-up: the 3D tab's own Forma process (2026-12-06)

Asked for after the scripts: "give the tab its own process". Before this, Chat and the tab talked to one Forma
process, so they shared one scene. That caused four problems:
- parts leaked between them (seen in the live run);
- Chat's changes were missing from the tab's scripts;
- a reset or undo in one could undo the other's work;
- the tab could not start a clean scene on New chat without touching Chat's.

**Design: no new setting.** The servers ticked "3D" in Settings > MCP servers (the same `mcp.json` entries Chat
uses) are started a second time, for the tab alone:
- `McpManager` takes an `only` list, so a second manager starts just those servers.
- `app/src/main/model3d/servers.ts` owns the tab's manager.
- Chat's connections are unchanged.

**What the tab's process does:**
- **When it starts:** when the tab is first used (opened, or its first message), not with the app. A message sent
  while it starts waits for it, and Stop during that wait ends the request without a model call.
- **When it restarts:** only when a ticked server's entry in `mcp.json` changes, or the set of ticked servers
  changes, or one failed to start (the next use retries). Editing or reconnecting another server in Settings leaves
  the tab's scene alone, because Chat's reloads no longer restart the tab.
- **After a restart:** the scenes are empty, so the scripts start again and the agent is rebuilt with the new tools.
  A request that was waiting for the servers also gets a fresh agent (a test caught this case).
- **New chat:** sends `tx reset` to the tab's Forma, never to Chat's, and that scene's script starts again.
- **What each message says:** what the scene holds ("is empty" or "holds what N evaluations in this chat built").
  The app knows this exactly now that only the tab uses the process. After an app restart the agent is therefore told
  the scene is empty, and it rebuilds a model from its script before changing it.
- **When it stops:** with the window or the app. No Forma process outlives the app (checked).

The skill's "Start clean" step now says the tab's scene is its own and starts empty with each new chat. It still
says to reset before a new model within the same chat.

**Cost:** one more Node process while the tab is in use (Forma's WASM engine; small next to the app).

**Not done, on purpose:** the app does not replay the scene by itself after a restart. Replaying would run tool calls
the user did not approve again. The agent does the replay from the script instead, with approval as usual.

**Results.**
- App suite: typecheck plus 315 files and 3,638 tests passed (5 new). The 3D group, now 41 tests, checks:
  - the tab's calls land in a different process from Chat's (the stand-in reports its process id);
  - the tab's servers start on first use, not at startup, and only the ticked ones;
  - New chat resets only the tab's scene, and the message says so;
  - the restart rules: an unrelated edit, the server's own entry, the ticks, and a server that failed;
  - a stopped server's process really ends;
  - Stop while the servers start.
- Mutation check: twelve deliberate breaks of the new code, each caught by a failing test.
  - Covered: no `only` filter, entries ignored, failures not retried, New chat keeping the scene, a restart keeping
    the scripts, a stale agent used, Stop ignored while starting, the tab not starting on open, no scene line, a sync
    starting idle servers, shutdown leaving the process, config changes ignored.
- Built-app check with the real Forma server, now 12/12. New check 12, counting the Forma processes the app started:
  - 1 (Chat's) before the tab is used, and 2 after its first request;
  - the same 2 after New chat and the variant;
  - after New chat the tab's scene is empty (`inspect` returns `parts=0`), and both requests were told it was empty;
  - none left after the app quits.

## Test results

**Automated (on the branch):**

- App suite: typecheck plus 315 files and 3,620 tests passed.
- Core: `check:fast` reports 0 errors; core is unchanged.
- Mutation check: removing the path guard, the always-on merge, or any of the three review fixes below makes the new
  tests fail.
- `ui:verify` across the four tabs: no renderer or main errors.
- Built-app check with the real Forma server, 8/8 checks:
  1. the 3D switch is saved;
  2. the tab has the same look as the others;
  3. the approval shows the real path;
  4. a real `.glb` and `.png` reach the gallery and the model;
  5. an empty cut is rolled back;
  6. an outside path is refused;
  7. the cost line appears;
  8. at 720 px the four tabs stay on one row.

**Props.** Three were written by hand with the CLI, to learn the language and to verify the skill's recipes. Four
more were made by Claude (claude-opus-5-5) through the 3D tab on the real profile, in two runs.

| Prop | Made by | Parts | Size (m) | Valid | Notes |
|---|---|---|---|---|---|
| Metro gate valve | hand | 5 | 0.45 x 0.40 x 0.50 | all `WT=ok NM=0` | bolts first ringed the wrong axis (`radial` needs `axis=x`) |
| Metro car door | hand | 5 | 0.90 x 0.08 x 1.95 | all `WT=ok NM=0` | lint caught a 1 mm gap under the handle (`NEAR_GAP`); fixed |
| Windshield detector (product mock-up, no logos) | hand | 7 | 0.13 x 0.14 x 0.03 | all `WT=ok NM=0` | |
| Metro gate valve | Claude, 3D tab | 4 | 0.45 x 0.40 x 0.46 | all `WT=ok NM=0` | one eval; close to the skill's recipe |
| Windshield detector | Claude, 3D tab | 7 | 0.13 x 0.14 x 0.03 | all `WT=ok NM=0` | the valve was still in Forma's scene and went into the first export; Claude saw it and exported again |
| Metro car door | Claude, 3D tab | 6 | 0.94 x 0.17 x 1.95 | all `WT=ok NM=0` | no recipe in the skill. Claude reset the scene, wrote a nested list comprehension Forma does not support (error, nothing written), fixed it, linted and adjusted one part. Richer than the hand-built door (hinges, kick plate, bolted window ring); its 102 sphere rivets made a 1.3 MB file |
| Metro gate valve, after the door | Claude, 3D tab | 4 | 0.45 x 0.37 x 0.45 | all `WT=ok NM=0` | after "New chat", with the door still in Forma's scene: Claude reset first, so nothing leaked; chose a new name rather than overwrite the earlier valve; open pipe ends |

**Are the previews usable?**

- As a **storyboard reference or layout plate: yes.** Shape, proportion, part layout and colour are right, and the
  size is real.
- As a **start frame: not as they are.** Each preview has:
  - an "ISO" label stamped in its top-left corner;
  - a plain white studio background;
  - flat CAD-style lighting.

  Very dark materials go nearly black (the detector body). Large flat faces can show diagonal shading streaks (the
  door). Image-to-video would animate a grey CAD render. A start frame needs either an image model that takes the
  preview as its composition reference, or a Blender render of the `.glb`.
- Views are presets (iso, front, back, left, right, top, a four-view sheet). A shot-specific camera angle needs
  Blender.

**Bad inputs:**

| Input | What happened |
|---|---|
| A cut that removes everything | Strict mode rolled it back (CLI exit 3, "invariant violation ... empty result ... (auto-rolled back)"); no file. Over MCP it is an error result. In the live run Claude quoted the error, said no file was written and did not "fix" the script, as asked. |
| A shell thicker than half the part | Refused (exit 1); no file |
| A box of zero size | Refused (exit 1); no file |
| A cut whose faces lie exactly on the part's faces | Handled correctly (a clean through-hole); not an error |
| Two cubes touching only along an edge | Passes as valid (`WT=ok NM=0`); lint is silent |
| A part floating away from the rest | Passes; lint is silent |
| Parts passing into each other, a 1 mm gap, loose pieces in one part, paper-thin walls, needle shapes | Lint warns (`PART_INTERSECTION`, `NEAR_GAP`, `FLOATING_SHELL`, `THIN_WALL`, `EXTREME_ASPECT`) |

Strict mode catches geometry that is impossible or broken. Lint catches some craftsmanship problems. Neither notices a
part in the wrong place, so the skill tells the agent to check each part's bounding box.

**What the live runs taught (and the skill now says):**

- **Forma's scene outlives the chat.** One Forma process serves Chat and the 3D tab, and "New chat" does not empty
  its scene. In the first run the valve was still loaded when the detector was exported. Claude noticed the extra
  parts in the eval reply and exported again, but a weaker model might not. The skill now starts every new model with
  `tx {action: "reset"}`. The second run, a valve after the door, did exactly that, and nothing leaked. Since then
  the tab also has its own Forma process, and New chat empties its scene (see "Follow-up: the 3D tab's own Forma
  process").
- **Forma-Pipe is not Python.** A list comprehension takes one `for i in range(n)` and nothing else. Claude's first
  door script used `for s in [-1, 1] for i in ...`; Forma refused it, and Claude fixed it in the next call. The skill
  now says so.
- **Spheres are heavy.** 102 sphere rivets were 64k of the door's 70k triangles (a 1.3 MB `.glb`). An 8-sided
  cylinder has 10 faces against a sphere's 512; the skill now recommends it for small repeated details.
- **The agent was candid about limits.** Every summary gave the size in metres, said which parts were checked, and
  said that wear, rust and grime need Blender or an image model.

## Blender round-trip (Blender 5.2, headless)

The three hand-built `.glb` files, and later the four Claude made, were imported with Blender's glTF importer into an empty scene, then checked with
bmesh after welding the vertices glTF splits at hard edges:

| File | Objects | Size in Blender (m) | Non-manifold / open edges | Materials |
|---|---|---|---|---|
| metro-valve | 5 meshes | 0.452 x 0.396 x 0.504 | 0 / 0 on every part | names, metal, roughness kept |
| metro-door | 5 meshes | 0.900 x 0.076 x 1.950 | 0 / 0 | glass arrives with transmission 0.8 |
| detector | 7 meshes | 0.132 x 0.144 x 0.030 | 0 / 0 | the lights arrive with emission 2.0 |
| Claude's metro-valve | 4 meshes | 0.452 x 0.396 x 0.464 | 0 / 0 | 3 materials by name |
| Claude's radar-detector | 7 meshes | 0.132 x 0.143 x 0.030 | 0 / 0 | 7 materials by name |
| Claude's metro-door | 6 meshes | 0.940 x 0.170 x 1.950 | 0 / 0 | 5 materials; 69,516 triangles, 64k of them sphere rivets |
| Claude's tunnel-gate-valve | 4 meshes | 0.454 x 0.372 x 0.450 | 0 / 0 | 3 materials by name |

Everything arrived intact and usable:

- **Structure:** one named object per part.
- **Scale:** real size in metres, and the volumes match Forma's own figures (the pipe: 9,520,879 mm3 in Forma,
  0.0095209 m3 in Blender).
- **Materials:** Principled BSDF materials, colours converted to linear correctly.

**The gap between Forma's preview and a Blender render** of the same file. Eevee was used, with a grey world, three
area lights and an orthographic three-quarter camera.

- **Geometry:** identical.
- **Dark materials:** Blender's area lights show the form of dark parts. The detector body reads as dark grey plastic
  with highlights instead of a black silhouette, and the door's recessed panel is visible.
- **The door's streaks:** they are only in Forma's preview renderer. The mesh does have long thin triangles (73 under
  2 degrees on the door, 441 on the valve wheel), but Blender shades the same mesh cleanly.
- **What neither has:** bevels on most edges, textures, wear or rust. Forma cannot make them. Blender can, with work.

Blender is the finishing step; Forma's preview is the quick check. The `.glb` passes between them without loss.

## Independent code review

A separate reviewer read the tab's code without seeing these results. Fixed, each with a test that fails without the
fix:

- **Settings changes:** a change of model, key or provider now also resets the 3D agent. Before, it kept the old
  ones until "New chat".
- **The approval shows the files first.** MCP cuts the approval text at 2,000 characters, and a long script came
  before `out`, so the paths could be hidden.
- **A failed save mid-request** (a locked or full disk) no longer breaks the conversation.
- **Stop releases a waiting approval,** as Chat's Stop does. Closing the window stops a running request.

Also fixed, read but not tested:

- **Returning to the tab mid-reply** no longer splits the reply into two bubbles.
- **The instructions now say exactly what the path guard covers.**

Known limits that stay:

- **The path guard covers Forma's argument names** (`out`, `path`, `paths`). Another server ticked "3D" with a
  differently named file argument is not checked; the user still approves each call. For Forma 0.4.5 the reviewer read
  the server and found no other way to write.
- **One approval prompt at a time across the app.** It is shared with Chat and Mograph: a second prompt from another
  tab replaces the first. Stop now releases it.
- **The conversation file and the chat's picture copies only grow,** as in Mograph. "New chat" empties the
  conversation; the pictures in `model3d/cascade-images/` stay.

## How Forma's output maps onto Cascade's shot and reference model

- **The preview as a reference.** A production's references are `CharacterSheet`, `ProductRef` and `CustomRef`, each
  with an image (`app/src/shared/ipc/production.ts`). A reference's purpose can be `layout`, documented as
  "blockouts/composition plates; generation inputs, never cast". That is exactly what a Forma preview is.
  - Today it gets there by hand: copy the PNG into the production's `references/` folder; the folder scan adopts it as
    a `CustomRef`.
  - Shots then cite it by name (`@[Name]`) like any other reference.
- **The preview as a board frame or start frame.** A shot's storyboard frame is `ProductionShot.artwork`. A video
  node's start frame defaults to that frame, or can point at a reference.
  - `importBoards` (or a file such as `boards/import/0100.png`) would make a preview the frame, so it can technically
    become a start frame.
  - It would animate a CAD render, which is why "layout reference" is the right mapping.
  - There is no end-frame use.
- **The `.glb` as a Mograph asset.** `mograph_import_file` takes a `.glb` from a Mograph project's working folder and
  adds it as a model asset, and the timeline's `model` element renders it with three.js. Not tested in this
  evaluation: how Mograph frames a model given in metres.
- **The `.glb` in Blender:** as it is (above).
- **No direct link yet.** The 3D tab can show a file in its folder, but cannot send a preview to a production or a
  model to a Mograph project. That is the first follow-up above.

## Token cost per generation (claude-opus-5-5, Anthropic, the app's own estimate)

| Generation | Time | Cost | Tokens in (from cache) | Out | Model calls | Tool calls |
|---|---|---|---|---|---|---|
| Metro gate valve | 20 s | $0.099 | 13,205 (5,347) | 1,734 | 2 | 1 |
| Windshield detector | 27 s | $0.088 | 23,997 (19,348) | 2,361 | 3 | 2 |
| Bad input (empty cut) | 10 s | $0.016 | 10,939 (10,513) | 506 | 2 | 1 |
| Metro car door | 49 s | $0.189 | 54,617 (43,343) | 4,517 | 6 | 5 |
| Metro gate valve, after the door | 24 s | $0.076 | 28,988 (25,574) | 2,171 | 4 | 3 |

What the cost is made of:

- Each model call carries the 3D tab's instructions plus the skill (about 2.5k tokens) and Forma's four tool
  definitions (about 660 tokens: the eval tool's description is the compact language reference). Prompt caching covers
  most of this after the first call.
- Each 768 px preview sent to a model that can see adds roughly 800 tokens.
- The rest is the script the model writes (1.7-4.5k output tokens for a prop) and its summary.
- A prop costs cents. A change to an existing model costs less: only the changed parts are evaluated again.

## Compared with the headless-Blender workflow

Cascade already reaches Blender through the Blender MCP server (`uvx mcp-for-blender`), "On demand" in Chat and
available to the Mograph Assistant. That server was not driven live here. The Blender side of this comparison comes
from the round-trip above (Blender 5.2, `blender -b --python`) and from what each tool offers.

| | Forma in the 3D tab | Headless Blender |
|---|---|---|
| Install on Windows | one pinned npm folder, about 1 MB, no dependencies, starts in 0.15 s | a full Blender install plus `uvx` and the MCP package; seconds to start |
| What the agent writes | a small language whose whole reference fits in one tool description (about 1.5k characters) | Blender Python: a huge API, longer scripts, more ways to fail |
| Validity | every evaluation is checked closed and manifold, and rolled back if not; lint for craftsmanship | nothing built in; checks have to be scripted |
| Range | hard-surface solids: boxes, cylinders, revolve, loft, sweep, cuts, bevels, arrays | everything: modifiers, UVs, textures, procedural materials, sculpting, lights, cameras, animation |
| Preview | instant, preset views, plain lighting, artifacts noted above | real lighting and any camera; seconds per render |
| Cost per prop | $0.08-0.19 measured (Opus); a refused bad input $0.02 | not measured here |
| Reproducible | the script is the model | a `.blend` file; reproducible only if the script is kept |
| License position | GPL, separate program | GPL, separate program (the same position Cascade is already in) |

**Honest summary:** for a blockout, Forma is faster, cheaper and far more predictable. Its fixed vocabulary and
automatic rollback leave the agent little room to produce broken geometry, and the evidence is the one-eval valve.
For anything seen close up in a final frame, Blender is the tool, and Forma's `.glb` is a good starting mesh for it.
The two chain together rather than compete.

## Licensing (GPL-3.0-or-later)

This is a practical reading, not legal advice.

**Today Cascade stays clear:**

- Cascade contains no Forma code and ships none.
- The user installs Forma; Cascade starts it as a separate program named in the user's `mcp.json` and exchanges
  JSON-RPC messages with it over stdin/stdout (MCP), as it does with any MCP server.
- Cascade works without Forma, and Forma works without Cascade.
- Programs that communicate this way at arm's length are separate works under the GPL, the same position Cascade is
  already in with Blender.
- The skill was written for Cascade from Forma's documentation and from tests. A word-run check against Forma's
  SKILL.md found no shared run of 8 or more words. The two shared 6-word runs are function signatures
  (`mat(name, color=(r, g, b)`, `[expr for i in range(n)]`).
- The test stand-in (`app/test/fixtures/forma-standin.mjs`) is our own code.

**What would change if Forma were bundled or distributed with Cascade:**

- **Shipping Forma's files in Cascade's installer** (for example, `forma-3d` under `resources/`) distributes GPL
  software. Every copy of Cascade would then have to:
  - include the GPL text;
  - keep Forma's notices;
  - provide Forma's complete corresponding source, which for the `.wasm` means the Rust source and build scripts, or
    a written offer for it;
  - put no extra restrictions on Forma.

  Cascade's own code could keep its license only while Forma stays a separate program talking over MCP (mere
  aggregation).
- **Importing `forma-3d` as a library** (loading its JavaScript or WebAssembly inside Cascade's process) would make
  one combined program. Distributing it would require Cascade as a whole to be released under GPL-3.0, with source.
  **This is the line not to cross.**
- **Copying Forma's SKILL.md text** into `app/skills` would make that file GPL text, distributed under the GPL.
- **Modifying Forma** and shipping the change: the change must be released under the GPL.
- **Having Cascade run `npm install forma-3d`** for the user on first use is the user fetching Forma from npm, not
  Cascade distributing it. It is the least risky way to offer one-click setup, and Forma should still run as a
  separate process.

## Artifacts

- Screenshots and reports, local only (`tasks/screenshots/` is not committed): `*-model3d` (built-app check),
  `*-model3d-live` (live runs, with copies of the models and `summary.md`).
- Scripts: `app/scripts/model3d-verify.mjs` and `app/scripts/model3d-live.mjs --spend`.
- Not committed: the hand-written prop scripts and the Blender comparison renders, made in a scratch folder.

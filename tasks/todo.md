<!-- Active work only. Finished items (with a Review section and no open checkboxes) live in tasks/archive/todo-2026.md. -->

# Open items (2026-12-06)

Everything else that was in this file is finished and now in `tasks/archive/todo-2026.md`. Each item below names the
archived section that has its details.

Waiting on the user (each spends model or vendor credits, or needs a login):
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

# Non-timing-out generation downloads + per-surface Fetch (pending jobs)

User report: generation downloads shouldn't time out (image gens sometimes take
a long time; a Higgsfield image gen just timed out). When a timeout or any
post-submit error happens, the node/panel that submitted should show a **Fetch**
button that pulls down *that specific job's* result.

## Findings (verified in code)

- Only the **classic board** surface has any recovery: providers set
  `shot.pendingImageGen` (a single per-shot field) on the *wait-timeout* only, and
  `production:recheckBoard` reclaims it into `graphImageGens` via
  `recordGraphImageGen`. `BoardCard` renders the `◷` recheck.
- Recovery is **lost on every other surface**: `generateFrameNode` /
  `generateEditNode` run under `runProductionStep`, and all video runs under
  `runVideoJob` — on error those runners rethrow *before* the commit
  (`rebaseProduction`), so a pending record written by the provider never hits
  disk. `generateReferenceImage`/`generateCharacterSheet`/`generateStyleFrame`
  (and `suite:generate`) have no pending concept at all.
- Recovery is only recorded for a **timeout**, not for a download failure or a
  CLI/MCP error. In `higgsfield-cli.ts:createAndWait`, a `fetchBytes` failure
  throws `Couldn't download…` with the `jobId` dropped; a `generate wait` process
  failure (`cli()`) also drops it. `OpenArt` video's 20-min deadline throws a
  plain `Error` with the `historyId` dropped (`openart.ts:897`). So even video
  "recovery" would need the handle carried on every failure.
- The single-slot `shot.pendingImageGen` also can't disambiguate destinations:
  an edit-node run writes the same field, but `recheckBoard` always lands the
  result in the image-gen node — a latent wrong-destination bug.
- Wait caps: image = 150 s (`higgsfield-cli.ts:122`, `openart.ts:74`), video =
  20 min. The download `fetch` itself is unbounded (no AbortController) — the
  timeout the user hit is the **wait cap**, not the download.

## Decisions (confirmed with user)

- Scope: **image + video** — every generation surface gets recovery.
- Timeout: **generous cap + guaranteed recovery**. Raise the image wait cap to
  match video (20 min); never bound the download fetch; always persist the
  submitted job so the Fetch button can reclaim it.

## Design

One **pending-jobs registry** on the production, keyed by a typed **surface
target**; providers throw a typed `MediaJobError` carrying the submitted job's
handle on any post-submit failure; a single IPC fetch routes the result to the
target's existing recorder.

- **`shared/ipc/pending.ts`** (new, re-exported from `shared/ipc.ts`):
  - `PendingJobTarget` union: `imagegen:<shotId>` (classic board + image node —
    identical destination), `editgen:<shotId>:<nodeId>`, `video:modal:<shotId>`,
    `video:node:<shotId>`, `editvideo:<shotId>`, `tween:<shotId>:<blockId>`,
    `reference:<refId|new:name>`, `character:<id|name>`, `style:<styleId>`,
    `suite`.
  - `pendingTargetKey(target)` / `parsePendingTargetKey(key)` (one home for the
    grammar).
  - `PendingJob` = `{ target, kind, model, prompt, resolution?, aspectRatio?,
    quality?, durationSec?, params?, sourcePath?, applyToOutput?, jobId?, url?,
    at }`. `sourcePath`/`applyToOutput` mirror the submit handler so the applier
    can reproduce it exactly (video node vs modal, edit-video).
  - `PendingImageGen` → `@deprecated`, migrated on load.
- **`Production.pendingJobs?: Record<string, PendingJob>`** — main-owned.
  `normalize` preserves it; `applyRendererState` must NOT copy it from incoming
  (fresh wins — the renderer never edits it); add to `rebaseProduction`'s
  top-level copy list. A one-time read migration folds `shot.pendingImageGen`
  into `imagegen:<shotId>` and deletes the field (gated by
  `PRODUCTION_SCHEMA_VERSION`, bump).
- **Provider seam (`providers/types.ts`)**:
  - `SubmittedJob` handle (`jobId?`, `url?`, `kind`, `model`, `prompt`,
    `resolution?`, `aspectRatio?`, `quality?`, `durationSec?`, `params?`).
  - `MediaJobError extends Error { readonly job: SubmittedJob }`. Make the three
    existing pending errors (`HiggsfieldCliPendingError`,
    `OpenArtImagePendingError`, `OpenArtCliPendingError`) extend it so existing
    messages/tests survive; add it to `createAndWait`'s wait-process failure and
    download-failure throws, and to OpenArt MCP/CLI image download failures and
    the OpenArt video deadline. Only a failed submit (no id) stays a plain
    `Error` (nothing spent, nothing to fetch).
  - Generalize `recheckPendingImage(rec)` → `fetchJob(job: SubmittedJob):
    Promise<{ buf: Buffer; ext: string } | null>` on `MediaProvider`; each
    transport re-polls by `jobId` / re-downloads `url` and derives `ext` (video
    from the URL path; image sniffed from bytes). `null` = still rendering.
  - Providers stop writing `shot.pendingImageGen`.
- **Main recording (`index.ts` wiring + one helper)**:
  - `recordPendingJob(id, target, handle)` / `clearPendingJob(id, target)` /
    `findPendingJob(id, target)` — load-fresh, mutate, save under
    `enqueueProduction` (never clobber concurrent jobs). One home so no handler
    rolls its own.
  - `runProductionStep`/`runProductionJob`/`runVideoJob` gain an optional
    `pendingTarget`; their `catch` calls `recordPendingJob` when the error is a
    `MediaJobError`, then rethrows as today. `boardsOrPrompts` wraps its injected
    `ImageGenFn` per shot to record `imagegen:<shotId>` inside
    `generateBoards`'s per-shot catch (that step succeeds, so the registry rides
    the normal rebase). `suite:generate` records in its own catch.
  - Each handler **clears its target at submit start** (a re-submit supersedes a
    stale entry), mirroring the old `delete shot.pendingImageGen`.
- **Fetch (`production:fetchPendingJob` IPC)**: load `p`, resolve the target's
  `PendingJob`; `mediaFor(job.model).fetchJob(job)`; `null` → emit "still
  rendering"; a dead-job `Error` → clear + emit; bytes →
  `applyFetchedJob(p, job, buf, ext)` (new `pipeline.ts` function, provider-free),
  bill once via the existing `ledger.recordGeneration` using the job's kept
  config, clear the entry, save, return the Production. `suite` is bespoke
  (returns a `SuiteEntry` appended to the suite session file, not the production).
- **`pipeline.applyFetchedJob(p, job, buf, ext)`** routes on `job.target` to the
  *existing* recorders: `imagegen` → `writeBoardFrame` +
  `recordGraphImageGen` + `hookImageGenToOutput`; `editgen` → + `recordGraphEditGen`
  + `syncBoardOutputToPipe`; `video` → `writeShotVideo` + `recordGraphVideoGen`
  (+ `applyVideoOutput` when `applyToOutput`); `editvideo` →
  `recordGraphEditVideoGen`; `tween` → `recordTweenBlockGen`; reference/character/
  style → write the file and update/create the entry (reuse the handlers' write
  logic, extracted). Pure over the recorders → unit-testable.
- **Timeouts**: `IMAGE_WAIT_TIMEOUT_MS` (`higgsfield-cli.ts`) and
  `IMAGE_WAIT_DEADLINE_MS` (`openart.ts`) → 20 min (matching video); recheck
  stays 60 s. No timeout is added to the downloads.
- **Renderer**: shared `<PendingFetchButton>` (busy state + icon, same shape as
  the existing recheck control) rendered wherever a matching entry exists:
  `BoardCard` (replace the `◷`), each node-graph gen node
  (`NodeGraphModal.tsx` — image, edit, video, edit-video, tween blocks), the
  video modal, `references.tsx` / `RefGenModal`, the character builder, the
  Design style-frame buttons, and the Image Suite. Clicking calls
  `fetchPendingJob(prodId, key)` and `setProd(next)` (suite refreshes its
  session). `BoardCard`'s `pending` prop reads `prod.pendingJobs` instead of
  `shot.pendingImageGen`.
- **Docs**: update `CONTEXT.md` (new `PendingJob`/`pendingJobs`, `MediaJobError`,
  `fetchJob`, image wait cap; `pendingImageGen` deprecated→migrated).

## Plan

- [ ] 1. `shared/ipc/pending.ts`: `PendingJobTarget`, key build/parse,
      `PendingJob`/`SubmittedJob`; `Production.pendingJobs`; re-export; mark
      `PendingImageGen` deprecated. Key round-trip unit tests.
- [ ] 2. `providers/types.ts`: `MediaJobError` + `SubmittedJob`; rename
      `recheckPendingImage`→`fetchJob({buf,ext})`.
- [x] 3. Higgsfield CLI: carry the handle on wait-failure, download-failure, and
      timeout (image + video + edit-video); throw `MediaJobError`; implement
      `fetchJob` for image/video; drop `shot.pendingImageGen` writes; image cap →
      20 min. Update `higgsfield-cli.test.ts`.
- [ ] 4. OpenArt MCP + CLI: same `MediaJobError`/`fetchJob` conversion; carry the
      `historyId` on image download failure and the video deadline; image cap →
      20 min. Update `openart.test.ts` / `openart-cli.test.ts`.
- [ ] 5. `productions.ts`: preserve `pendingJobs` in `normalize`; never copy it
      in `applyRendererState`; migrate `shot.pendingImageGen` (bump schema
      version). Add `pendingJobs` to `rebaseProduction`'s copy list (`index.ts`).
- [ ] 6. `index.ts`: `recordPendingJob`/`clearPendingJob`/`findPendingJob`;
      `pendingTarget` on the three runners + catch recording; `boardsOrPrompts`
      per-shot wrapper; clear-at-submit in every generation handler.
- [ ] 7. `pipeline.applyFetchedJob` + `production:fetchPendingJob` IPC (contract
      entry + preload mechanically) with reclaim billing.
- [ ] 8. Renderer `<PendingFetchButton>` + wiring on all surfaces (board, node
      graph ×5, video modal, references, character, style, suite).
- [ ] 9. Tests: target keys, provider handle-on-failure (timeout, download fail,
      dead job) for all three transports, `applyFetchedJob` per target, runner
      persistence-on-error. `npm run typecheck`, `npm test` (app), `npm run
      build`.
- [ ] 10. Live (needs spend approval): force one slow Higgsfield image + one video
      past the cap, Fetch each, confirm result lands in the right node/panel and
      bills once. Update `CONTEXT.md`.

## Notes / follow-ups

- Record-at-submit (rather than only on failure) would also survive an app quit
  mid-wait; it needs the target threaded into the provider call. Out of scope
  here, noted as the next deepening.
- Non-shot surfaces use a renderer-knowable key (`reference:new:<name>`,
  `character:<id|name>`, `style:<id>`, `suite`). If collisions ever matter, add a
  renderer-supplied `pendingKey` to those request types.

## Review

_(pending implementation)_

---

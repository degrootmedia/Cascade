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

# Pending generation jobs: keep every receipt, land it on the node that asked, Fetch on the image nodes (2026-12-06, branch `feature/pending-jobs`)

Asked for: the open part of the older pending-jobs plan (user report: a Higgsfield image generation timed out; the
node or panel that submitted should offer a Fetch that pulls down that job's result). That plan (archived,
"superseded") designed a new registry; most of what it wanted now exists in another form, so this plan closes the
gaps instead.

Already in place (survey of the current code):
- Per-shot receipts `pendingImageGen` / `pendingVideoGen`, written to disk at submit by `pendingImageSink` /
  `pendingVideoSink` (`main/index.ts`), cleared on success; the three runners save on failure.
- Fetch/recheck: board card (image + video), video and edit-video nodes, tween blocks, style frames, Image Suite;
  Mograph collects its own on open. Downloads retry and are time-bounded (`providers/download.ts`).

Gaps found (each checked in the code):
1. A receipt is dropped while its job may still be alive. Both CLI transports decide "the job failed" by matching
   `/failed|cancel/` in the error text, and their own process errors read "higgsfield generate wait failed: ..." /
   "openart creation wait failed: ...". A network blip during the wait, with the status probe also failing, deletes
   the receipt (`higgsfield-cli.ts` 1897, 2096, 2323, 2685, 2891; `openart-cli.ts` 540, 667, 867). The recheck
   handlers drop a receipt on any error (`recheckBoard`, `recheckStyleFrame`, `suite:recheckEntry`; `recheckVideo`
   spares only `ResultUnavailableError`), so a failed re-download also loses it.
2. A timed-out edit, upscale or camera-grid image lands as a plain image-gen frame. The provider puts an untagged
   receipt on the in-memory shot; the sink tags only the copy it writes to disk; the runner's save on failure copies
   the in-memory one over it, so `recheckBoard` sees no target. The classic edit (`production:editBoard`) never tags.
3. The node-graph image nodes (image-gen, edit, upscale, camera grid) show no pending state and no Fetch; only the
   board card does.
4. Higgsfield draft finalize (`generateVideoClip` with `draftJobId`) records nothing on a timeout.
5. Sequence video/edit receipts carry no target: Fetch puts the clip on the anchor shot's `vid0`.

Not changed (to raise with the user):
- Image wait cap stays 150 s. The older plan raised it to 20 min (a user decision), but image jobs share one queue per
  production (`enqueueGeneration`): a 20-min wait would hold every other image job on that production. With Fetch
  working on every surface, the short cap loses nothing.
- One pending slot per shot and kind: a new job on the same shot replaces the older receipt when it submits, and a
  success clears it (unchanged rule, `openart.test.ts` "supersedes a stale pending record"). Two jobs running at
  once on one shot (also a sequence job and its anchor shot's own job) share that slot, so one can overwrite or
  clear the other's receipt; the runner's save copies a job's in-memory slot over the disk copy, so only a receipt
  per node would fix it. The draft finalize joins this rule now that it keeps a receipt: a submitted finalize takes
  the slot like any video job (before, it kept none, and a timed-out finalize was lost).
- Reference images and character sheets keep no receipt (no shot to hold it); a separate piece of work.

Plan:
- [x] 1. `GenerationFailedError` (in its own `providers/job-outcome.ts`, not `types.ts`): the vendor said
      FAILED/CANCELLED, nothing to reclaim. OpenArt MCP's `OpenArtImageFailedError` / `OpenArtVideoFailedError`
      extend it; both CLIs throw it where the vendor's status says so (wait, get fallback, recheck; Higgsfield's
      `waitFailure` asks `generate get` once before deciding). Provider catches, Mograph's `fetchJob` and main's
      recheck handlers (`recheckBoard`, `recheckVideo`, `recheckStyleFrame`, `suite:recheckEntry`) drop a receipt
      only on it; any other error keeps the receipt and still surfaces. The `types.ts` recheck docs say so.
- [x] 2. Image receipts keep their node: `generateTagged` (in `pipeline.ts`, so it is unit-tested) gives the sink its
      tag and puts the same tag on the in-memory receipt when the call fails; used by the image node,
      `submitGraphImage` (edit, upscale, camera grid; `pendingTarget` now required) and the classic edit (tagged
      with the edit node it creates, `surface: "classic"`, so a Fetch also makes it the output).
- [x] 3. Fetch on the image nodes: one `PendingFetchButton` (the video nodes use it too) shows "⤓ Fetch" on the node
      the receipt lands on (`pendingImageNode`: the edit node while it exists, upscale, camera grid, else the
      image-gen node) and calls `recheckBoard`.
- [x] 4. Draft finalize keeps its receipt (at submit, and on a timeout or failed download) like the normal video
      path; it is a 1080p job, not a draft. `upgradeDraftVideo` gives it a sink aimed at the node; a submitted
      finalize that outlives its wait surfaces its own message instead of the "upgrade window" hint. A Fetch lands
      the clip as a new take beside the draft (the in-place replace is the live path's only).
- [x] 5. Sequence receipts: `{ kind: "sequence", sequenceId, nodeId }`, stored on the anchor member shot by both
      sequence handlers; `recheckVideo` moves the clip into the sequence folder and onto that node (a sequence
      deleted meanwhile falls back to the shot's video node). The sequence canvas shows Fetch on that node
      (`sequencePendingVideo`). All seven video jobs now tag through `generateTaggedVideo` (no hand-tagging left).
- [x] 6. Tests first for each (each failed on the old code): CLI wait error with failing probe keeps the receipt,
      FAILED drops it; recheck rethrow order; edit/upscale/grid timeout lands on its node after the runner's save;
      Fetch renders on the right node and calls recheck; draft timeout keeps a 1080p receipt; sequence Fetch on the
      sequence canvas; source guards for the `index.ts` sites. 7 mutations, all caught.
- [x] 8. Review fixes (independent review found 3 defects + 1 nit, each fixed red-first):
      - A draft finalize (and, before this work, every provider) cleared the shot's older receipt before submitting,
        so a job the vendor rejected (an expired draft, no credits) wiped another node's live receipt. Now a newer
        job takes the slot when it stores its own receipt; a failure before that leaves the older one.
      - The classic edit's receipt named an edit node that reached disk only at the job's end (a quit mid-wait lost
        it; a new node could take its id). The node is now stored with the receipt (`ensureEditNode`).
      - A fetched draft finalize landed as a new take with an empty prompt beside the still-upgradeable draft. It
        now replaces the draft take in place, as the live finalize does (`replacesTake`, `completePendingVideoNode`).
      Second look at the fixes found 2 more, both fixed red-first:
      - Storing the classic edit's node at submit made the commit keep that bare copy (a stored node keeps its own
        fields), losing the dialog's model/params/resolution on every classic edit. The picks now go on the node
        when it is made (`newClassicEditNode`; `recordBoardEdit` shares `applyEditPicks`).
      - The 720p retry offer was hidden whenever any receipt sat on the shot; with older receipts now surviving a
        failed submit, another node's receipt hid it. It counts only a receipt the failed call left (`olderPending`).
- [x] 7. Gates: typecheck, app suite, build; independent review (two rounds); todo/progress/lessons; commit; merge to
      master and push (asked for by the user).

## Review
- Gates: typecheck clean; app 3,691 passed / 0 failed (15 skipped, as before); `npm run build` clean.
- 17 mutations (one per fix, including each provider's pre-submit clear), all caught; one more found equivalent
  (the MCP video FAILED branch: that error only comes after the job's own receipt is recorded) and replaced.
- Independent review, two rounds: 5 defects + 1 nit, all fixed (item 8). The second round also confirmed the
  receipt survives a failed submit on every transport and every success path still clears it.
- Not done: no live run (needs credits); one receipt slot per shot (above).

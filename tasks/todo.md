<!-- Active work only. Finished items (with a Review section and no open checkboxes) live in tasks/archive/todo-2026.md. -->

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

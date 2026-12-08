/**
 * Storyboard first (#53) in the built-app checks: a new video's brief gets a storyboard (a shot list) that the
 * user approves before any spec is written. Part of mograph-verify.mjs (run that), also used by brief-verify.mjs.
 *
 *   - The stand-in model's side. storyboardStep answers a brief on a project that needs a storyboard: it reads
 *     the two motion skills (the app refuses a proposal before that), proposes one, then says it waits for approval. asBrief hands the build request that Approve starts back to
 *     the flow's own script as if it were the brief (its step indexes count from the approval), so every
 *     existing stand-in script runs unchanged. Both route only on the user's own words (before the app's
 *     project state) and on the app's "Storyboard: " state line, never on tool results or the rest of the state
 *     (tasks/lessons.md: what the app adds to a turn shares the user's turn).
 *   - The UI side. sendPrompt sends through the composer; on a project that needs a storyboard it waits for the
 *     proposal, approves it in the Storyboard tab as a user does, goes back to the Assistant tab and returns once
 *     the build has started, so a caller's waits (the Stop button, the cost line, the reply) cover the build.
 *   - Check group 16 of mograph-verify.mjs (checks "22"): the storyboard step itself on a fresh project. The
 *     gate's refusal, a proposal refused until the motion skills are read, the proposal, the tab opening by itself, a pause that blocks nothing, a reorder by the
 *     artist (no model call), changes asked for in words, the build (one folder per shot), a change after
 *     approval (only the shots it touches), the scope check and its fix pass, the tab badges in a narrow window,
 *     and no console errors on any page.
 */
import * as path from "node:path";
import { composerBox, newVideo, openAnotherVideo, openVideo, renameVideo, titleShown, typeIn } from "./mograph-verify-objects.mjs";

/** Where the app's project state begins in a user's message (APP_CONTEXT_MARK in core/src/compact.ts). */
export const APP_CONTEXT_MARK = "[Project state, added by the app]";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
const resultText = (b) => (typeof b.content === "string" ? b.content : (b.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
/** A message's last text: the turn itself (turns that arrive merged keep the newest last). */
const textOf = (m) => blocksOf(m).filter((b) => b.type === "text").at(-1)?.text ?? "";
/** A message that starts a request: the user's (or the app's in their name), not tool results. */
const startsRequest = (m) => m?.role === "user" && !blocksOf(m).some((b) => b.type === "tool_result");

/* ---------- the stand-in model's side ---------- */

/** A message's own words, and the project state the app put under them ("" when there is none). */
export function splitWords(text) {
  const at = text.lastIndexOf(`\n\n${APP_CONTEXT_MARK}`);
  return at >= 0 ? { words: text.slice(0, at), state: text.slice(at + 2) } : { words: text, state: "" };
}

/** What the Storyboard tab sends in the user's name: Approve (a first approval or a change), and Request changes. */
export const isApproval = (words) => /^Storyboard (change )?approved\./.test(words);
export const isChangeRequest = (words) => words.startsWith("Change the storyboard: ");

/** The request a body belongs to: its message's words and state, the app's "Storyboard: " line, and the tool results since. */
export function requestOf(body) {
  const messages = body?.messages ?? [];
  const at = messages.findLastIndex(startsRequest);
  if (at < 0) return null;
  const { words, state } = splitWords(textOf(messages[at]));
  const results = messages.slice(at + 1).filter((m) => m.role === "user").flatMap(blocksOf).filter((b) => b.type === "tool_result").map(resultText);
  return { at, words, state, board: state.split("\n").find((l) => l.startsWith("Storyboard: ")) ?? "", results };
}

/** The newest brief at or before message `at`: a request the user wrote, not one the Storyboard tab sent. */
function briefAt(messages, at) {
  for (let i = at; i >= 0; i--) {
    if (!startsRequest(messages[i])) continue;
    const { words } = splitWords(textOf(messages[i]));
    if (!isApproval(words) && !isChangeRequest(words)) return { index: i, words };
  }
  return null;
}

/** The brief a request builds on: its own words, or, for one the Storyboard tab sent, those of the brief before it. */
export function briefOf(body) {
  const req = requestOf(body);
  return req ? (briefAt(body.messages, req.at)?.words ?? "") : "";
}

/**
 * The body as a flow's own script expects it. A request that Approve started reads as the brief it builds,
 * with the project state as it is now (the approved board in it), so the script's step indexes count from the
 * approval. Any other body is returned as it is.
 */
export function asBrief(body) {
  const req = requestOf(body);
  if (!req || !isApproval(req.words)) return body;
  const brief = briefAt(body.messages, req.at - 1);
  if (!brief) return body;
  const blocks = blocksOf(body.messages[req.at]);
  const last = blocks.findLastIndex((b) => b.type === "text");
  const content = blocks.map((b, i) => (i === last ? { type: "text", text: req.state ? `${brief.words}\n\n${req.state}` : brief.words } : b));
  return { ...body, messages: body.messages.map((x, i) => (i === req.at ? { ...x, content } : x)) };
}

/** "0:01.50" (formatTime in shared/mograph/playback.ts) in ms. */
const msOf = (clock) => {
  const [m, s] = clock.split(":");
  return Math.round((Number(m) * 60 + Number(s)) * 1000);
};

/** The shots of the board in the app's project state, in order, from its lines "- intro 0:00.00–0:02.00: read ...". */
export function boardShots(state) {
  return [...state.matchAll(/^- ([a-z][a-z0-9-]{0,23}) (\d+:\d{2}\.\d{2})–(\d+:\d{2}\.\d{2}): read /gm)].map(([, id, from, to]) => ({ id, startMs: msOf(from), endMs: msOf(to) }));
}

/**
 * The storyboard the stand-in proposes for a brief. Its shots are `shots` ([id, ms, read] each), else the brief's
 * own "Shot N: 0:00-0:02" lines, else one shot of `ms` (or the "N-second" length the brief asks for, else 4 s).
 * The hook is on screen by `hookMs`; the last `holdMs` are held still.
 */
export function storyboardFor(words, { shots, ms, holdMs = 800, hookMs = 500, style } = {}) {
  let list = shots;
  if (!list) {
    const lines = [...words.matchAll(/^Shot (\d+): (\d+):(\d{2})\s*-\s*(\d+):(\d{2})/gm)];
    list = lines.length
      ? lines.map(([, n, m0, s0, m1, s1]) => [`shot${n}`, (Number(m1) * 60 + Number(s1) - Number(m0) * 60 - Number(s0)) * 1000, `Beat ${n} of the brief`])
      : [["main", ms ?? Number(/\b(\d+)-second\b/.exec(words)?.[1] ?? 4) * 1000, "The whole video, in one shot"]];
  }
  let t = 0;
  return { shots: list.map(([id, len, read]) => ({ id, startMs: t, endMs: (t += len), read })), hookMs, holdMs, ...(style ? { style } : {}) };
}

/** The motion skills the app requires read before a storyboard is proposed (BOARD_SKILLS in src/shared/mograph/storyboard.ts). */
export const BOARD_SKILLS = ["motion:motion-graphics", "motion:motion-design"];

/**
 * The stand-in's storyboard step. For a brief (`isBrief` of its words) on a project the app says needs a
 * storyboard ("Storyboard: none yet."), it reads the two motion skills with read_skill, proposes a storyboard
 * (storyboardFor with `board(words)`'s options), then replies that it waits for approval: one tool call per model
 * step, all in the brief's request. With `tryFirst` (a spec) it first tries to write that spec and gets the gate's
 * refusal, as a model that skipped the step would; with `proposeFirst` it then proposes before reading and gets
 * that refusal too. Which step comes next is counted from the request's tool results, never read from them. Null
 * for every other request.
 */
export function storyboardStep(body, use, usage, { board = () => ({}), isBrief = () => true, tryFirst = null, proposeFirst = false } = {}) {
  if (!systemOf(body).includes("You are the Mograph Suite assistant")) return null;
  const req = requestOf(body);
  if (!req || !req.board.startsWith("Storyboard: none yet.") || !isBrief(req.words)) return null;
  const propose = () => use("mograph_propose_storyboard", storyboardFor(req.words, board(req.words) ?? {}));
  const calls = [...(tryFirst ? [use("mograph_set_spec", { spec: tryFirst })] : []), ...(proposeFirst ? [propose()] : []), ...BOARD_SKILLS.map((name) => use("read_skill", { name })), propose()];
  if (req.results.length < calls.length) return { blocks: [calls[req.results.length]], usage: usage(4800, 260) };
  const saved = (req.results.at(-1) ?? "").split("\n")[0];
  return { blocks: [{ type: "text", text: `${saved}\nIt waits for your approval in the Storyboard tab: approve it, put the shots in another order, or ask for changes.` }], usage: usage(5000, 60) };
}

/** A copy of `spec` whose moves all end where its final hold of `holdMs` begins (a keyframe later than that is moved to it). */
export function holdStill(spec, holdMs) {
  const stop = spec.meta.durationMs - holdMs;
  const out = structuredClone(spec);
  for (const tr of out.tracks) {
    tr.keyframes = tr.keyframes.map((k) => (k.t > stop ? { ...k, t: stop } : k));
    if (new Set(tr.keyframes.map((k) => k.t)).size < tr.keyframes.length) throw new Error(`holdStill: ${tr.target} ${tr.property} has more than one keyframe after ${stop} ms`);
  }
  return out;
}

/* ---------- the UI side ---------- */

export const viewOf = (page, id) => page.evaluate((pid) => window.cascade.openMograph(pid), id);
const sideTab = (page, name) => page.locator(".mg-side-tab", { hasText: name });
/** The page's word for a project's storyboard (storyboardState in shared/mograph/storyboard.ts). */
const stateOf = (v) => (v.storyboard ? v.storyboard.status : v.storyboardNeeded ? "needed" : "none");
/** The last thing the assistant said in a project, for a failure message. */
const lastSaid = (v) => (v.display.filter((d) => d.kind === "assistant" || d.kind === "notice").at(-1)?.text ?? "nothing").slice(0, 300);

/**
 * The open project's id and storyboard state as the page shows them ([data-testid="mograph-root"] data-project-id
 * and data-storyboard: needed, proposed, changed, approved or none), once the page agrees with main.
 */
export async function boardOn(page, timeoutMs = 5000) {
  const root = page.locator('[data-testid="mograph-root"]');
  let shown = null;
  for (const until = Date.now() + timeoutMs; ; await sleep(100)) {
    const id = await root.getAttribute("data-project-id");
    shown = { id, state: await root.getAttribute("data-storyboard") };
    const saved = stateOf(await viewOf(page, id));
    if (shown.state === saved) return shown;
    if (Date.now() > until) throw new Error(`the page says the storyboard is "${shown.state}", main says "${saved}" (project ${id})`);
  }
}

/** Wait until the request running on project `id` has ended: it has added a cost line and is no longer busy. */
export async function requestEnded(page, id, costsBefore, timeoutMs = 120_000) {
  for (const until = Date.now() + timeoutMs; Date.now() < until; await sleep(200)) {
    const v = await viewOf(page, id);
    if (!v.busy && v.costs.length > costsBefore) return v;
  }
  throw new Error(`the assistant's request on project ${id} did not end within ${timeoutMs / 1000} s`);
}

/** Approve the storyboard in the Storyboard tab, as a user does, then go back to the Assistant tab (the composer is there). */
export async function approveInUi(page) {
  await sideTab(page, "Storyboard").click();
  await page.locator('[data-testid="mograph-storyboard-approve"]').click();
  await sideTab(page, "Assistant").click();
}

/** After Approve: wait until the build request is under way (its Stop button shows) or already over. */
async function buildStarted(page, id, costsBefore, timeoutMs = 30_000) {
  const stop = page.locator(".mg-composer .stop");
  for (const until = Date.now() + timeoutMs; Date.now() < until; await sleep(100)) {
    if (await stop.isVisible()) return;
    const v = await viewOf(page, id);
    if (!v.busy && v.costs.length > costsBefore) return;
  }
  throw new Error(`no build started on project ${id} after Approve`);
}

/**
 * Send a message through the composer. On a project that needs a storyboard first (data-storyboard "needed") the
 * message is a brief: wait for the storyboard it gets, approve it in the Storyboard tab and return once the build
 * has started. On any other project this is exactly a send.
 */
export async function sendPrompt(page, text) {
  const { id, state } = await boardOn(page);
  const before = state === "needed" ? (await viewOf(page, id)).costs.length : 0;
  const box = composerBox(page);
  await typeIn(page, box, text);
  await box.press("Enter");
  if (state !== "needed") return;
  const v = await requestEnded(page, id, before);
  if (v.storyboard?.status !== "proposed") throw new Error(`the brief "${text.slice(0, 60)}" got no storyboard to approve; the assistant said: ${lastSaid(v)}`);
  await approveInUi(page);
  await buildStarted(page, id, v.costs.length);
}

/* ---------- check group 16 (checks "22"): the storyboard step on a fresh project ---------- */

/** The brief of this group, and how the stand-in knows it (by the user's words, whatever request it is in). */
const BRIEF = "A 5-second launch teaser for Lumen, our new desk lamp, in three shots: it switches on, why it is better, the launch line.";
export const BOARD_BRIEF = /\bLumen, our new desk lamp\b/;
const STYLE = "Background #0b0d12, words #f0f6fc, accent #ffb000; titles 72 px bold; entrances 400 ms outCubic, exits 300 ms inCubic; the last shot pushes in 3% until the 1000 ms hold.";
/** The shots, each with its length, its read and the words on screen. Two of the same length, so swapping them leaves the third where it is. */
const SHOTS = {
  hook: { ms: 1500, read: "Lumen switches on", words: "Meet Lumen" },
  proof: { ms: 1500, read: "Twice as bright on half the power", words: "Twice as bright" },
  close: { ms: 2000, read: "Out now", words: "Lumen. Out now." },
};
const HOOK_MS = 600;
const HOLD_MS = 1000;
/** The options for storyboardFor that give this group's board in `order` (with other `reads` for some shots), and the board itself. */
const boardOpts = (order, reads = {}) => ({ shots: order.map((id) => [id, SHOTS[id].ms, reads[id] ?? SHOTS[id].read]), hookMs: HOOK_MS, holdMs: HOLD_MS, style: STYLE });
const boardOf = (order, reads = {}) => storyboardFor("", boardOpts(order, reads));

/**
 * The video the stand-in builds from a board's order: one folder per shot named by its id, with the shot's in/out
 * and a title in it that comes in and goes out with the shot; the last one pushes in slowly until the final hold.
 * `slip`: a shot whose title gets another color (an edit an approved change does not allow there).
 */
function boardSpec(order, slip) {
  const folders = {};
  const elements = [];
  const tracks = [];
  let t = 0;
  order.forEach((id, i) => {
    const t0 = t;
    const t1 = (t += SHOTS[id].ms);
    const last = i === order.length - 1;
    const target = `${id}-title`;
    folders[id] = { in: t0, out: t1 };
    elements.push({ id: target, type: "text", folder: id, text: SHOTS[id].words, fontWeight: 700, align: "center", props: { x: 100, y: 300, width: 1080, fontSize: 72, color: id === slip ? "#ffb000" : "#f0f6fc", opacity: 0 } });
    tracks.push({ target, property: "opacity", keyframes: [{ t: t0, value: 0 }, { t: t0 + 400, value: 1, ease: "outCubic" }, ...(last ? [] : [{ t: t1 - 300, value: 1 }, { t: t1, value: 0, ease: "inCubic" }])] });
    tracks.push({ target, property: "y", keyframes: [{ t: t0, value: 324 }, { t: t0 + 400, value: 300, ease: "outCubic" }] });
    if (last) tracks.push({ target, property: "scale", keyframes: [{ t: t0 + 400, value: 1 }, { t: t1 - HOLD_MS, value: 1.03, ease: "inOutSine" }] });
  });
  return {
    version: 1,
    kind: "2d",
    approach: { id: "explainer", reason: "A launch teaser told in three titled shots, with no real software to show." },
    meta: { title: "Lumen teaser", width: 1280, height: 720, fps: 30, durationMs: t, background: "#0b0d12" },
    folders,
    elements,
    tracks,
  };
}

/** What the stand-in saw in each call for this group's brief: which request (brief, change, build, rebuild), its words and its tool results so far. */
export const boardTurns = [];

/**
 * The stand-in for this group's brief, working as the skill says. The brief: it tries to write a spec first (and is
 * refused), proposes before reading the motion skills (refused), reads them, then proposes three shots. Changes asked
 * for in words: a new revision with the same ids, with no new read (the brief's count). Approved: the
 * spec in one write, from the approved board in the project state. An approved change: everything rebuilt from the
 * new order, with one slip in a shot the change does not touch, then that shot put back by a patch.
 */
export function answerBoard(body, use, usage) {
  const req = requestOf(body);
  const kind = isChangeRequest(req.words) ? "change" : /^Storyboard change approved\./.test(req.words) ? "rebuild" : isApproval(req.words) ? "build" : "brief";
  boardTurns.push({ kind, words: req.words, results: req.results });
  const n = req.results.length;
  const reply = (text) => ({ blocks: [{ type: "text", text }], usage: usage(5200, 60) });
  if (kind === "brief") {
    const first = ["hook", "proof", "close"];
    return storyboardStep(body, use, usage, { board: () => boardOpts(first), tryFirst: boardSpec(first), proposeFirst: true }) ?? reply("(stand-in: this project does not need a storyboard)");
  }
  if (kind === "change") {
    if (n === 0) return { blocks: [use("mograph_propose_storyboard", boardOf(["hook", "proof", "close"], { close: "Lumen, out now" }))], usage: usage(5600, 280) };
    return reply(`${req.results[0].split("\n")[0]} The hook is first again and the last shot reads "Lumen, out now". It waits for your approval in the Storyboard tab.`);
  }
  const order = boardShots(req.state).map((s) => s.id);
  if (!order.length || order.some((id) => !SHOTS[id])) return reply("(stand-in: no board of this group's shots in the project state)");
  if (kind === "build") {
    if (n === 0) return { blocks: [use("mograph_set_spec", { spec: boardSpec(order) })], usage: usage(7000, 900) };
    return reply("**Approach:** explainer: three titled shots, one folder per shot of the approved storyboard.\n**Still wrong:** nothing.");
  }
  // The shots the approval message does not list are the ones to leave alone; the stand-in slips on the first of them.
  const listed = new Set([...req.words.matchAll(/^- ([a-z][a-z0-9-]*): /gm)].map((m) => m[1]));
  const untouched = order.find((id) => !listed.has(id));
  if (n === 0) return { blocks: [use("mograph_set_spec", { spec: boardSpec(order, untouched) })], usage: usage(7200, 900) };
  if (n === 1 && untouched) return { blocks: [use("mograph_patch_spec", { ops: [{ op: "replace", path: `/elements/${untouched}-title/props/color`, value: "#f0f6fc" }] })], usage: usage(7600, 60) };
  return reply(`**Changed:** only the shots the approved change moved (${[...listed].join(", ")}); ${untouched ?? "the others"} is as it was.\n**Still wrong:** nothing.`);
}

/** Watch every other page of the app (the recorder's hidden stage windows) for console errors and uncaught errors. */
function watchOtherPages(page) {
  const errors = [];
  const watched = new Set([page]);
  const watch = (p) => {
    if (watched.has(p) || p.url().startsWith("devtools")) return;
    watched.add(p);
    p.on("console", (m) => m.type() === "error" && errors.push(`${p.url()}: console.error: ${m.text()}`));
    p.on("pageerror", (e) => errors.push(`${p.url()}: pageerror: ${e.message}`));
  };
  for (const context of page.context().browser()?.contexts() ?? [page.context()]) {
    context.pages().forEach(watch);
    context.on("page", watch);
  }
  return errors;
}

/** The same JSON whatever the order of its keys. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
/** One shot's part of a spec: its folder entry, the objects in it and their tracks. */
const shotPart = (spec, id) => JSON.stringify(canon({ folder: spec.folders?.[id] ?? null, elements: spec.elements.filter((e) => e.folder === id), tracks: spec.tracks.filter((t) => t.target === `${id}-title`) }));
const orderOf = (rev) => rev?.shots.map((s) => `${s.id} ${s.startMs}-${s.endMs}`).join(", ") ?? "none";

export async function verifyStoryboard(h) {
  const { page, check, shot, shots, project, outDir, problems, modelRequests } = h;
  const C = "22";
  const errorsBefore = problems.length;
  const otherErrors = watchOtherPages(page);
  const panel = page.locator('[data-testid="mograph-storyboard"]');
  const shotCard = (id) => page.locator(`[data-testid="mograph-storyboard-shot"][data-shot="${id}"]`);
  const shownOrder = () => page.locator('[data-testid="mograph-storyboard-shot"]').evaluateAll((els) => els.map((e) => e.dataset.shot).join());
  const approve = page.locator('[data-testid="mograph-storyboard-approve"]');
  const status = () => page.locator('[data-testid="mograph-storyboard-status"]').textContent();
  const pageState = async () => (await boardOn(page)).state;
  const selectedSide = () => page.evaluate(() => document.querySelector('.mg-side-tab[aria-selected="true"] .mg-side-tab-name')?.textContent ?? "");
  const heading = () => titleShown(page);
  const until = async (fn, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
      const v = await fn();
      if (v) return v;
    }
    return null;
  };
  /** The Storyboard panel alone, as the tab shows it (the tab is opened first if another shows). */
  const panelShot = async (name) => {
    const file = path.join(outDir, `${name}.png`);
    if ((await selectedSide()) !== "Storyboard") await sideTab(page, "Storyboard").click();
    await panel.screenshot({ path: file });
    shots.push(file);
  };
  /** Wait for the storyboard's revision `rev` to be saved. */
  const revision = (id, rev) => until(async () => {
    const v = await project(page, id);
    return v.storyboard?.revisions.at(-1)?.rev === rev ? v : null;
  });
  const lastTurn = (kind) => boardTurns.filter((t) => t.kind === kind).at(-1);

  /* A fresh project: the starter title card, with no storyboard yet. */
  const id = await newVideo(page, "Lumen");
  await sleep(300);
  await sideTab(page, "Assistant").click();
  const fresh = await project(page, id);
  const shownFirst = await boardOn(page);
  const needed = shownFirst.id === id ? shownFirst.state : `another project (${shownFirst.id})`;

  /* The brief: the stand-in tries to write the spec first and is refused, proposes before reading the motion skills
     and is refused, reads them, then proposes three shots. */
  await typeIn(page, composerBox(page), BRIEF);
  await composerBox(page).press("Enter");
  const proposed = await requestEnded(page, id, fresh.costs.length);
  const asked = modelRequests();
  const brief = lastTurn("brief");
  const [refusal, unread, readGraphics, readDesign, saved] = [0, 1, 2, 3, 4].map((i) => brief?.results[i] ?? "");
  check(C, "on a fresh project the brief's spec is refused until a storyboard is approved, and the refusal names the storyboard tool", needed === "needed" && /^Not saved: No storyboard yet\. Propose one with mograph_propose_storyboard/.test(refusal) && proposed.versions.length === 0 && proposed.rev === fresh.rev, `page said "${needed}" before; ${refusal.split("\n")[0]}; ${proposed.versions.length} versions after`);
  // Had the early proposal been saved, the same board proposed after the reads would be refused as "the same as revision 1".
  check(
    C,
    "a proposal before the two motion skills are read is refused and saves nothing; once read_skill has read both, the same proposal is saved as revision 1",
    /^Not saved: read `motion:motion-graphics` and `motion:motion-design` with read_skill first; /.test(unread) && readGraphics.includes("\n# Motion graphics: from brief to finished video\n") && readDesign.includes("\n# Motion design for video\n") && /^Storyboard revision 1 saved: /.test(saved) && proposed.storyboard?.revisions.length === 1,
    `${unread.split("\n")[0]} | read_skill gave ${readGraphics.length} and ${readDesign.length} characters | ${saved.split(":")[0]}; ${proposed.storyboard?.revisions.length ?? 0} revision(s) saved`
  );
  const r1 = proposed.storyboard?.revisions.at(-1);
  const hexes = (r1?.style ?? "").match(/#[0-9a-f]{6}\b/gi) ?? [];
  check(
    C,
    "then it proposes three shots, each with its times and one read, the hook by 0.6 s, a final hold of 1 s and the style in numbers",
    proposed.storyboard?.status === "proposed" && r1?.by === "agent" && orderOf(r1) === "hook 0-1500, proof 1500-3000, close 3000-5000" && r1.shots.every((s) => s.read) && r1.hookMs === HOOK_MS && r1.holdMs === HOLD_MS && hexes.length >= 3 && /\d+ ms/.test(r1.style) && /^Storyboard revision 1 saved: 3 shots, 5 s/.test(saved),
    `${saved.split("\n")[0]}; ${orderOf(r1)}; style: ${hexes.length} colours`
  );
  const opened = await until(async () => (await selectedSide()) === "Storyboard", 5000);
  const cards = await page.locator('[data-testid="mograph-storyboard-shot"]').allTextContents();
  check(C, "when the proposal arrives the Storyboard tab opens by itself and shows it, waiting for approval; the page says it is proposed", !!opened && (await pageState()) === "proposed" && cards.length === 3 && cards[0].includes("Lumen switches on") && /waiting for your approval/.test((await status()) ?? ""), `tab: ${await selectedSide()}; ${cards.length} shot cards; ${await status()}`);
  await panelShot("101-storyboard-proposed");
  check(C, "nothing is written while it waits: the spec is still the starter title card and there are no versions", JSON.stringify(proposed.spec) === JSON.stringify(fresh.spec) && proposed.versions.length === 0, `${proposed.spec.elements.length} elements, approach "${proposed.spec.approach.reason}"`);

  /* The pause blocks nothing: the editor, the project list and the other views all work while the board waits. */
  const editable = (await page.locator('[data-testid="mograph-length"]').isEnabled()) && !(await page.evaluate(() => document.querySelector(".mg-notices")?.textContent ?? "")).includes("Editing is paused");
  // (Renamed and opened from the header's videos menu; the production's own pages are a nav click away.)
  await renameVideo(page, "Lumen draft");
  const renamed = await until(async () => (await heading()) === "Lumen draft");
  const away = await openAnotherVideo(page).catch(() => null);
  await openVideo(page, "Lumen draft").catch(() => {});
  const back = await until(async () => (await heading()) === "Lumen draft");
  const view = (name) => page.getByRole("tab", { name, exact: true }).first();
  await view("Chat").click();
  await sleep(600);
  const chatShown = (await view("Chat").getAttribute("aria-selected")) === "true" && !(await page.locator('[data-testid="mograph-root"]').isVisible());
  await view("Production Assistant").click();
  await page.locator("nav.prod-steps button", { hasText: /^Storyboard$/ }).click();
  await sleep(600);
  const productionShown = (await view("Production Assistant").getAttribute("aria-selected")) === "true" && (await page.locator("nav.prod-steps button.active").textContent())?.trim() === "Storyboard" && !(await page.locator('[data-testid="mograph-root"]').isVisible());
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-root"]').waitFor({ timeout: 10_000 });
  await sleep(600);
  const stillWaiting = await pageState();
  await sideTab(page, "Assistant").click();
  const composerFree = await composerBox(page).isEditable();
  const waitingLine = page.locator('[data-testid="mograph-storyboard-waiting"]');
  const waitingText = (await waitingLine.count()) ? ((await waitingLine.textContent()) ?? "") : "";
  if (waitingText) await waitingLine.getByRole("button", { name: "Review" }).click();
  const reviewOpens = !!(await until(async () => (await selectedSide()) === "Storyboard", 3000));
  check(
    C,
    "the pause blocks nothing: the editor is not read-only, the video can be renamed, another video opened, Chat and the production's own pages opened, with no model call",
    editable && !!renamed && !!away && !!back && chatShown && productionShown && stillWaiting === "proposed" && composerFree && modelRequests() === asked,
    `editable ${editable}; renamed ${!!renamed}; opened "${away}" and came back ${!!back}; Chat ${chatShown}, Production ${productionShown}; still ${stillWaiting}; model requests meanwhile: ${modelRequests() - asked}`
  );
  check(C, "the Assistant tab says the storyboard waits for approval, and its Review link opens the Storyboard tab", /Storyboard revision 1 waits for your approval/.test(waitingText) && reviewOpens, waitingText.trim() || "no waiting line");

  /* The artist puts the shots in another order: a preview, then one revision of their own, with no model call. */
  await sideTab(page, "Storyboard").click();
  await shotCard("hook").locator('[data-testid="mograph-storyboard-down"]').click();
  const previewed = await shownOrder();
  const approveHeld = await approve.isDisabled();
  await page.locator('[data-testid="mograph-storyboard-keep-order"]').click();
  const v2 = await revision(id, 2);
  const r2 = v2?.storyboard.revisions.at(-1);
  check(
    C,
    "the arrows put the shots in another order; Keep this order saves one revision by the artist, re-timed from 0, with no model request",
    previewed === "proof,hook,close" && approveHeld && v2?.storyboard.revisions.length === 2 && r2.by === "artist" && orderOf(r2) === "proof 0-1500, hook 1500-3000, close 3000-5000" && v2.storyboard.status === "proposed" && v2.versions.length === 0 && modelRequests() === asked,
    `shown ${previewed} (Approve held while moved: ${approveHeld}); saved ${orderOf(r2)} by ${r2?.by}; model requests: ${modelRequests() - asked}`
  );

  /* Changes asked for in words: the assistant proposes revision 3 with the same ids. */
  const words = "Put the hook shot first again, and let the last shot read: Lumen, out now";
  // (The Storyboard tab's box is the Assistant's composer now: its button keeps the words "Request changes".)
  const changes = page.locator('[data-testid="mograph-storyboard-changes"]');
  await typeIn(page, changes.locator('[role="textbox"]'), words);
  await changes.locator("button.send", { hasText: "Request changes" }).click();
  const v3 = await requestEnded(page, id, v2?.costs.length ?? 0);
  const r3 = v3.storyboard?.revisions.at(-1);
  check(
    C,
    "Request changes sends the words to the assistant, which proposes revision 3 keeping the shot ids; still nothing written",
    lastTurn("change")?.words === `Change the storyboard: ${words}` && r3?.rev === 3 && r3.by === "agent" && orderOf(r3) === "hook 0-1500, proof 1500-3000, close 3000-5000" && r3.shots.at(-1).read === "Lumen, out now" && v3.storyboard.status === "proposed" && v3.versions.length === 0,
    `${lastTurn("change")?.words}; revision ${r3?.rev} by ${r3?.by}: ${orderOf(r3)}`
  );

  /* Approve: the build request writes the spec once, one folder per shot of the approved board. */
  await sideTab(page, "Storyboard").click();
  await approve.click();
  const v4 = await requestEnded(page, id, v3.costs.length);
  const build = lastTurn("build");
  const built = build?.results[0] ?? "";
  const folders = r3.shots.map((s) => `${s.id} ${v4.spec.folders?.[s.id]?.in}-${v4.spec.folders?.[s.id]?.out}`).join(", ");
  check(
    C,
    "Approve starts the build: the stand-in writes the spec in one set_spec, one folder per shot named by its id with the shot's in/out, everything filed",
    /^Storyboard approved\. Revision 3: 3 shots, 5 s/.test(build?.words ?? "") && folders === orderOf(r3) && v4.spec.elements.every((e) => r3.shots.some((s) => s.id === e.folder)) && v4.versions.filter((x) => x.source === "agent").length === 1,
    `${(build?.words ?? "").split("\n")[0]}; folders ${folders}; ${v4.versions.map((x) => x.label).join(" | ")}`
  );
  // (Once built, the panel drops its "not built yet".)
  const builtLabel = await until(async () => /^Approved \(revision 3\)$/.test(((await status()) ?? "").trim()), 5000);
  check(
    C,
    "its render check passes with no storyboard issue, and the storyboard is approved and marked as built",
    /^Saved \(first version of this request\)/.test(built) && /Render check passed/.test(built) && v4.storyboard?.status === "approved" && v4.storyboard.built?.rev === 3 && (await pageState()) === "approved" && !!builtLabel,
    `${built.split("\n").find((l) => /Render check/.test(l)) ?? built.split("\n")[0]}; ${await status()}`
  );

  /* A change after approval: the artist swaps the first two shots. */
  const before = v4.spec;
  await shotCard("hook").locator('[data-testid="mograph-storyboard-down"]').click();
  await page.locator('[data-testid="mograph-storyboard-keep-order"]').click();
  const v5 = await revision(id, 4);
  const diff = ((await page.locator('[data-testid="mograph-storyboard-diff"]').textContent().catch(() => "")) ?? "").replace(/\s+/g, " ");
  check(
    C,
    "after approval a new order is a change that waits: the page says so, the panel lists the shots it moves, the video is untouched",
    v5?.storyboard.status === "changed" && (await pageState()) === "changed" && /hook: moved/.test(diff) && /proof: moved/.test(diff) && !/close/.test(diff) && JSON.stringify(v5.spec) === JSON.stringify(before) && v5.versions.length === v4.versions.length,
    `${v5?.storyboard.status}; ${diff.trim()}`
  );
  await panelShot("102-storyboard-changed");

  /* A narrow window (900 px): every side tab's badge stays whole, the Storyboard dot included. */
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 900, height: await page.evaluate(() => window.innerHeight), deviceScaleFactor: 0, mobile: false });
  await sleep(700);
  const narrow = await page.evaluate(() => {
    const nav = document.querySelector(".mg-side-tabs");
    const tabs = [...nav.querySelectorAll(".mg-side-tab")].map((t) => {
      const b = t.querySelector(".mg-side-tab-badge");
      const tr = t.getBoundingClientRect();
      const br = b?.getBoundingClientRect();
      return { name: t.querySelector(".mg-side-tab-name")?.textContent ?? "", badge: b?.textContent ?? "", whole: !b || (br.width > 0 && b.scrollWidth <= b.clientWidth && br.left >= tr.left - 0.5 && br.right <= tr.right + 0.5), fits: t.scrollWidth <= t.clientWidth + 1 };
    });
    return { width: window.innerWidth, navFits: nav.scrollWidth <= nav.clientWidth + 1, tabs };
  });
  await shot(page, "103-storyboard-narrow-900px");
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await cdp.detach();
  await sleep(700);
  const badge = (name) => narrow.tabs.find((t) => t.name === name)?.badge ?? "";
  check(
    C,
    "in a 900 px wide window every side tab's badge is whole: the Storyboard dot and the counts (only names may be cut)",
    narrow.width === 900 && narrow.navFits && narrow.tabs.length === 5 && narrow.tabs.every((t) => t.whole && t.fits) && badge("Storyboard") === " •" && /^ \(\d+\)$/.test(badge("Assets")) && /^ \(\d+\)$/.test(badge("Versions")),
    `${narrow.width} px: ${narrow.tabs.map((t) => `${t.name}[${t.badge.trim()}] ${t.whole && t.fits ? "whole" : "CUT"}`).join(", ")}`
  );

  /* Approve the change: the message lists only the shots it changed; the stand-in slips on the third and fixes it. */
  await approve.click();
  const v6 = await requestEnded(page, id, v5.costs.length);
  const sent = v6.display.filter((d) => d.kind === "user").at(-1)?.text ?? "";
  const listed = [...sent.matchAll(/^- ([a-z][a-z0-9-]*): /gm)].map((m) => m[1]).sort();
  check(C, "approving the change sends a message that lists only the shots it changed", /^Storyboard change approved\. Revision 4 changes approved revision 3\./.test(sent) && listed.join() === "hook,proof" && !/\bclose\b/.test(sent), sent.replace(/\n/g, " | "));
  const rebuild = lastTurn("rebuild");
  const [first, second] = [rebuild?.results[0] ?? "", rebuild?.results[1] ?? ""];
  check(
    C,
    "the stand-in's first write also changed the shot the change leaves alone: the render check names that, and nothing else",
    /^Saved \(first version of this request\)/.test(first) && /^Render check found 1 problem:$/m.test(first) && /^1\. This change also altered shot close, which the approved change does not touch\. Put it back as it was\.$/m.test(first),
    first.split("\n").filter((l) => /^Render check|^\d+\. /.test(l)).join(" | ")
  );
  check(C, "a fix pass puts that shot back, and the render check passes", /^Saved \(fix pass 1 of 3\)/.test(second) && /Render check passed/.test(second), second.split("\n").filter((l) => /^Saved|Render check/.test(l)).join(" | "));
  const swapped = `${v6.spec.folders?.proof?.in}-${v6.spec.folders?.proof?.out}, ${v6.spec.folders?.hook?.in}-${v6.spec.folders?.hook?.out}`;
  check(
    C,
    "only the changed shots changed: hook and proof swapped places, the last shot is exactly as it was, and the change is built",
    shotPart(v6.spec, "close") === shotPart(before, "close") && swapped === "0-1500, 1500-3000" && shotPart(v6.spec, "hook") !== shotPart(before, "hook") && v6.storyboard?.built?.rev === 4 && (await pageState()) === "approved",
    `proof, hook now ${swapped}; close unchanged: ${shotPart(v6.spec, "close") === shotPart(before, "close")}; built revision ${v6.storyboard?.built?.rev}`
  );
  const cost = v6.costs.at(-1);
  // (The cost line is under the Assistant tab's chat; its text is there while another tab shows.)
  // (The cost shows once, in the composer's status line; its tooltip has the whole line, fix passes included.)
  const costLine = page.locator('[data-testid="mograph-cost"]');
  await costLine.waitFor({ state: "attached", timeout: 5000 }).catch(() => {});
  const costText = ((await costLine.getAttribute("title").catch(() => "")) ?? "").trim();
  check(C, "the fix-pass loop worked: the cost line counts one fix pass, with no problem left", cost?.fixPasses === 1 && cost.issuesLeft === 0 && / · 1 of 3 fix passes · /.test(costText), costText || "no cost line");
  await until(async () => /^Approved \(revision 4\)$/.test(((await status()) ?? "").trim()), 5000);
  await panelShot("104-storyboard-approved");

  check(C, "no console or page error on any page (the app's window and the recorder's) through the storyboard step", problems.length === errorsBefore && otherErrors.length === 0, [...problems.slice(errorsBefore), ...otherErrors].join("; ").slice(0, 600));
  await sideTab(page, "Assistant").click();
}

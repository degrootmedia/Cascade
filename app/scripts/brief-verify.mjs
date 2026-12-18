/**
 * The brief a session starts with reaches the model for the whole session
 * (2026-12-04: a five-shot brief lost everything after 0:06 to compaction).
 * Runs the BUILT app with an isolated profile and a stand-in for the
 * Anthropic API (no key, no network), drives the real UI with Playwright, and
 * compares what the chat shows with what each model request carried:
 *
 *   1. Mograph: the 2D metro brief (10 s, 5 shots), which first gets a
 *      storyboard of its five shots, approved in the Storyboard tab; the video
 *      built to it; then revisions, each with a saved spec, a real render check
 *      and its screenshots, until the session has been compacted; then "what
 *      happens in shot 5?"
 *   2. Chat: the same brief and a long conversation, compacted; the same question.
 *      Then a message with a slow reply: while it is being answered, the chat
 *      file has it in the chat and in the history (marked unfinished, so it
 *      reads right if the app closes), and the answer replaces the mark
 *   3. the chat says what was compacted, with the notes behind "Show details"
 *   4. main.log has a line per request saying what went to the model, and a
 *      line per compaction (counts only, never what anyone wrote)
 *   5. after a restart: the long project still has its brief, and a project
 *      compacted by the old version (brief missing from its history, still in
 *      its chat) gets the brief back
 *   6. no renderer or main-process errors
 *
 * The stand-in model answers the last question from the request it is sent:
 * it quotes shot 5 when the request has it and says so when it does not. So
 * the answer on screen shows what the model was given.
 *
 *   node scripts/brief-verify.mjs [--app <dir with package.json + main>] [--out ../tasks/screenshots] [--port 9343] [--revisions 12]
 *
 * Output: <out>/<timestamp>-brief/*.png, main.log, report.json (per request:
 * which surface, and whether the whole brief and shot 5 were in it). Exit 1 if
 * a check fails or an error was logged.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";
import { composerBox, newVideo, typeIn } from "./mograph-verify-objects.mjs";
import { approveInUi, requestEnded, storyboardStep } from "./mograph-verify-storyboard.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9343"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const revisions = Number(arg("--revisions", "12"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-brief`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-brief-profile-"));
fs.mkdirSync(outDir, { recursive: true });
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const checks = [];
const problems = [];
const processOutput = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- the brief: the shape of the real one, five shots in ten seconds ---------- */
const SHOT5 = "Title card in stencil type stamps onto a grunge paper texture. The subtitle fades in below it: \"One way out.\" Paper dust settles.";
const BRIEF = `UNDERGROUND - TEST SCRIPT 1: 2D GRUNGE
Motion test - 10 seconds
Style: torn pages from old books, rough hand-drawn ink maps, sepia photographs, paper grain, dust, projector flicker.
Intended path: 2D HTML/DOM animation. Draw everything with shapes and text; do not generate images.

Voiceover (read slow and low, one line across the whole piece):
"Twenty years ago the lights went out. Now we live below, in the tunnels, and the line is all that is left of the city."

Shot 1: 0:00-0:02
A torn page from an old book fills the frame, edges burned, heavy paper grain. One line types itself across it. Dust motes drift. The page trembles slightly, like an old projector.

Shot 2: 0:02-0:04
A hand-drawn map of the line in rough ink slides in over the page. A red route draws itself from the first station. Station names in rough hand lettering. A compass rose spins into place.

Shot 3: 0:04-0:06
A sepia photograph slides in with a projector flicker: a station platform, people huddled around a barrel fire. The photo corners are curled and scorched.

Shot 4: 0:06-0:08
Torn paper collage: a hand-drawn gas mask sketch, a few bullets, a pocket watch. The pieces stagger in and settle with slight parallax. A faint counter tick.

Shot 5: 0:08-0:10
${SHOT5}`;
const QUESTION = "What happens in shot 5, at the end of the video? Quote my brief.";
const SLOW = "One more thing: keep the voiceover low.";
const inJson = (s) => JSON.stringify(s).slice(1, -1);

/* ---------- the stand-in model ---------- */
const blocksOf = (m) => (Array.isArray(m?.content) ? m.content : [{ type: "text", text: String(m?.content ?? "") }]);
const systemOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
/** The request being worked on: what the user wrote last (the app's own turns begin with "[" or are tool
 *  results), and how many tool results came back since. (Consecutive user turns arrive merged into one.) */
function turnOf(body) {
  const messages = body?.messages ?? [];
  const typed = (m) => blocksOf(m).filter((b) => b.type === "text" && !b.text.startsWith("[") && !b.text.startsWith("Here is the visual output"));
  let start = -1;
  messages.forEach((m, i) => {
    if (m.role === "user" && typed(m).length && !blocksOf(m).some((b) => b.type === "tool_result")) start = i;
  });
  const text = start >= 0 ? typed(messages[start]).at(-1).text : "";
  const results = messages.slice(start + 1).flatMap(blocksOf).filter((b) => b.type === "tool_result");
  return { text, results: results.length };
}
const use = (name, input) => ({ type: "tool_use", id: `toolu_${rand(6)}`, name, input });
const usage = (i, o) => ({ input_tokens: i, output_tokens: o });
/**
 * A valid 10-second spec: one caption per shot, each shown in its own two seconds, as the approved storyboard says
 * (#53): one folder per shot, named by its id, with the shot's in/out. The last caption stays, settling until the
 * storyboard's final hold (the last 1 s).
 */
const metroSpec = (version) => ({
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "A 2D grunge piece drawn with shapes and text; no real software to show." },
  meta: { title: `Underground v${version}`, width: 1280, height: 720, fps: 30, durationMs: 10000, background: "#1a1510" },
  folders: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`shot${n}`, { in: (n - 1) * 2000, out: n * 2000 }])),
  elements: [1, 2, 3, 4, 5].map((n) => ({ id: `shot${n}`, type: "text", folder: `shot${n}`, text: `Shot ${n}`, align: "center", props: { x: 140, y: 320, width: 1000, fontSize: 56, color: "#e8dcc4", opacity: 0 } })),
  tracks: [1, 2, 3, 4, 5].flatMap((n) => {
    const t0 = (n - 1) * 2000;
    if (n === 5) return [
      { target: "shot5", property: "opacity", keyframes: [{ t: t0, value: 0 }, { t: t0 + 300, value: 1 }] },
      { target: "shot5", property: "y", keyframes: [{ t: t0, value: 340 }, { t: 9000, value: 320, ease: "outCubic" }] },
    ];
    return [{ target: `shot${n}`, property: "opacity", keyframes: [{ t: t0, value: 0 }, { t: t0 + 300, value: 1 }, { t: t0 + 1700, value: 1 }, { t: t0 + 2000, value: 0 }] }];
  }),
});
/** Every model request the agents made: which surface, and what it carried. */
const sent = [];
let oneOffs = 0;
function respond(body) {
  const system = systemOf(body);
  const wire = JSON.stringify(body.messages);
  // Compaction's notes and the chat's title are one-off requests with no instructions of their own.
  if (!system) {
    oneOffs++;
    return { blocks: [{ type: "text", text: /Name this chat/.test(wire) ? "Underground brief" : "Built the Underground piece and revised it as asked: darker shots, slower fades." }], usage: usage(2000, 60) };
  }
  const surface = system.includes("You are the Mograph Suite assistant") ? "mograph" : "chat";
  const turn = turnOf(body);
  sent.push({ n: sent.length + 1, surface, briefWhole: wire.includes(inJson(BRIEF)), shot5: wire.includes(inJson(SHOT5)), messages: body.messages.length, asked: turn.text.split("\n")[0].slice(0, 60) });
  // Storyboard first (#53): the brief on the new video gets a storyboard of its five shots (and the request stops there);
  // the build request Approve sends is answered below like any other. Counted above, like every request.
  const board = surface === "mograph" ? storyboardStep(body, use, usage, { board: () => ({ holdMs: 1000 }), isBrief: (w) => !w.startsWith(QUESTION) }) : null;
  if (board) return board;
  if (turn.text.startsWith(QUESTION)) {
    const answer = wire.includes(inJson(SHOT5)) ? `From your brief, shot 5 (0:08-0:10): ${SHOT5}` : "Your brief stops after 0:06 in what I have; I do not know what shot 5 is.";
    return { blocks: [{ type: "text", text: answer }], usage: usage(9000, 60) };
  }
  // Slow (each streamed event 1 s apart), so the chat file can be read while it is being answered.
  if (turn.text === SLOW) return { blocks: [{ type: "text", text: "Noted: the voiceover stays low." }], usage: usage(9000, 20), delayMs: 1000 };
  const long = `${"I kept the paper grain and the projector flicker, and left the timing of the other shots alone. ".repeat(120)}`;
  if (surface === "chat") return { blocks: [{ type: "text", text: `Answer ${sent.filter((s) => s.surface === "chat").length}. ${long}` }], usage: usage(9000, 2500) };
  if (turn.results === 0) return { blocks: [{ type: "text", text: "Saving the new version." }, use("mograph_set_spec", { spec: metroSpec(sent.length) })], usage: usage(9000, 900) };
  return { blocks: [{ type: "text", text: `Version ${sent.filter((s) => s.surface === "mograph").length} is saved. ${long}` }], usage: usage(9000, 2500) };
}
const stub = await startAnthropicStub({ validKey: KEY, respond });

/* ---------- app control ---------- */
async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [offline, launchDir], { cwd: userData, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(d));
  child.stderr.on("data", (d) => processOutput.push(d));
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools") && !p.url().includes("mograph-stage"));
    if (!page) await sleep(250);
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);
  return { child, browser, page };
}
async function quit({ child, browser, page }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  try { await page.evaluate(() => window.close()); } catch { /* already gone */ }
  const how = await Promise.race([exited, sleep(10_000).then(() => "timeout")]);
  try { await browser.close(); } catch { /* ignore */ }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
  await sleep(800);
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
}
const tab = (page, name) => page.getByRole("tab", { name, exact: true }).first();
/** Chat's transcript (the Mograph panel has one of its own). */
const CHAT = ".transcript:not(.mg-chat .transcript)";
const view = (page, id) => page.evaluate((pid) => window.cascade.openMograph(pid), id);
/** The agent's last answer in a Mograph transcript (the cost of a request is on the status line, not in the transcript). */
const lastAnswer = (v) => v.display.filter((d) => d.kind === "assistant" && !d.text.startsWith("Generation cost:")).at(-1)?.text;
/** Send to a Mograph project and wait until the request is over (each request adds a cost line). */
async function mographTurn(page, id, text, viaUi) {
  const before = (await view(page, id)).costs.length;
  if (viaUi) {
    const box = composerBox(page);
    await typeIn(page, box, text);
    await box.press("Enter");
  } else {
    await page.evaluate(([pid, t]) => window.cascade.sendMograph(pid, t), [id, text]);
  }
  for (let i = 0; i < 400; i++) {
    const v = await view(page, id);
    if (!v.busy && v.costs.length > before) return v;
    await sleep(300);
  }
  throw new Error(`Mograph request did not finish: ${text.slice(0, 40)}`);
}
async function chatTurn(page, text, reply) {
  const box = page.locator(".composer textarea").first();
  await box.fill(text);
  await box.press("Enter");
  await page.locator(`${CHAT} .msg.assistant`, { hasText: reply }).last().waitFor({ timeout: 60_000 });
  await page.locator(".composer .send").first().waitFor({ timeout: 30_000 });
  await sleep(300);
}
/** Open the first notice with details in a transcript; its text and notes. */
async function openNotice(page, scope) {
  const notice = page.locator(`${scope} .msg.notice.notice-info`).first();
  if (!(await notice.count())) return null;
  await notice.getByRole("button", { name: "Show details" }).click();
  await sleep(300);
  return { text: (await notice.locator("span").first().textContent()) ?? "", detail: (await notice.locator(".notice-detail").textContent()) ?? "" };
}
const mainLog = () => {
  try { return fs.readFileSync(path.join(userData, "main.log"), "utf8"); } catch { return ""; }
};
/** A video's document: in app data, its files in the production's folder. */
const projectFile = (id) => path.join(userData, "mograph-videos", `${id}.json`);
const summary = (surface) => {
  const s = sent.filter((r) => r.surface === surface);
  return { requests: s.length, briefWhole: s.filter((r) => r.briefWhole).length, shot5: s.filter((r) => r.shot5).length, firstWithout: s.find((r) => !r.briefWhole)?.n ?? null };
};

let run;
let production = null;
let pid = "";
let legacyId = "";
try {
  run = await launch();
  let { page } = run;

  /* ---------- provider ---------- */
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
  const providersButton = () => page.locator(".settings-rail-scroll button").filter({ hasText: /^\s*Providers\s*$/ });
  if (!(await providersButton().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await providersButton().first().click({ timeout: 5000 });
  const panel = page.locator("#settings-panel-providers");
  await panel.locator("select").first().selectOption("anthropic");
  await panel.locator('input[type="password"]').fill(KEY);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
  // With an Anthropic key the automatic threshold is 100,000 tokens (prompt caching is on): this session is built
  // to pass 30,000, the threshold it was written for, so it is set here.
  const context = await page.evaluate(() => window.cascade.setContextSettings({ compactAtK: 30 }));
  check("0", "the compaction threshold is set to 30,000 tokens (prompt caching on)", context.compactAtK === 30 && context.promptCache === true, JSON.stringify(context));

  /* ---------- 1. Mograph: the brief, then revisions until compacted ---------- */
  // Mograph Suite is inside a production: one made before the Production Assistant first opens (its picker reads the
  // list then), opened, and its first video named (a production starts with none).
  production = await page.evaluate(async (f) => (await window.cascade.createProduction("Underground", f)).meta, path.join(userData, "productions-folder", "Underground"));
  await tab(page, "Production Assistant").click();
  await page.locator(".prod-card-open", { hasText: "Underground" }).first().click();
  await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-start"]').waitFor({ timeout: 15_000 });
  pid = await newVideo(page, "Underground brief");
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  // Storyboard first (#53): the brief gets a storyboard, approved in the Storyboard tab as a user does; then the video is built to it.
  const boarded = await mographTurn(page, pid, BRIEF, true);
  const shotTimes = (boarded.storyboard?.revisions.at(-1)?.shots ?? []).map((s) => `${s.id} ${s.startMs}-${s.endMs}`).join(", ");
  await approveInUi(page);
  const builtToBoard = await requestEnded(page, pid, boarded.costs.length);
  check("1", "Mograph: the brief first gets a storyboard of its five shots; approved, the video is built to it", boarded.storyboard?.status === "proposed" && boarded.versions.length === 0 && shotTimes === "shot1 0-2000, shot2 2000-4000, shot3 4000-6000, shot4 6000-8000, shot5 8000-10000" && builtToBoard.storyboard?.built?.rev === 1 && builtToBoard.versions.length > 0, `${shotTimes}; then ${builtToBoard.storyboard?.status}, built to revision ${builtToBoard.storyboard?.built?.rev ?? "none"}`);
  for (let i = 1; i <= revisions; i++) await mographTurn(page, pid, `Revision ${i}: make shot ${((i - 1) % 5) + 1} darker and slow its fade.`, i % 3 === 0);
  const beforeQuestion = oneOffs;
  const final = await mographTurn(page, pid, QUESTION, true);
  await sleep(500);
  const mg = summary("mograph");
  const mgChat = (await page.locator(".mg-chat").textContent()) ?? "";
  check("1", "Mograph: the chat shows the whole brief, shot 5 included", mgChat.includes(SHOT5));
  check("1", "Mograph: every model request of the session had the whole brief, word for word", mg.briefWhole === mg.requests, `${mg.briefWhole} of ${mg.requests} requests${mg.firstWithout ? `; first without it: request ${mg.firstWithout}` : ""}`);
  check("1", "Mograph: at the end of the session the agent still knows shot 5 (0:08-0:10)", mgChat.includes(`From your brief, shot 5 (0:08-0:10): ${SHOT5}`), (lastAnswer(final) ?? "").slice(0, 120));
  check("3", "Mograph: the session was long enough to be compacted", beforeQuestion > 0, `${beforeQuestion} compaction requests`);
  const mgNotice = await openNotice(page, ".mg-chat");
  check("3", "Mograph: the chat says what was compacted, and the notes are behind Show details", !!mgNotice && /^To save space, \d+ earlier steps were replaced by notes\. All \d+ of your messages are kept word for word\./.test(mgNotice.text) && mgNotice.detail.includes("Built the Underground piece"), mgNotice ? mgNotice.text : "no compaction notice in the chat");
  if (mgNotice) await page.locator(".mg-chat .msg.notice.notice-info").first().evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot(page, "01-mograph-compaction-notice");
  await page.locator(".mg-chat .msg.assistant").last().scrollIntoViewIfNeeded();
  await shot(page, "02-mograph-shot5-answer");
  const saved = JSON.parse(fs.readFileSync(projectFile(pid), "utf8"));
  check("2", "Mograph: the saved history (what the model is sent; the chat is kept apart) still has the whole brief after compaction", JSON.stringify(saved.history).includes(inJson(BRIEF)));

  /* ---------- 2. Chat: the same brief, a long conversation ---------- */
  await tab(page, "Chat").click();
  await page.locator(".composer textarea").first().waitFor({ timeout: 10_000 });
  await sleep(800);
  await chatTurn(page, BRIEF, "Answer 1.");
  for (let i = 2; i <= revisions + 2; i++) await chatTurn(page, `Question ${i}: how would you light shot ${((i - 1) % 5) + 1}?`, `Answer ${i}.`);
  await chatTurn(page, QUESTION, "shot 5");
  const ch = summary("chat");
  const chChat = (await page.locator(CHAT).first().textContent()) ?? "";
  check("6", "Chat: every model request had the whole brief", ch.briefWhole === ch.requests, `${ch.briefWhole} of ${ch.requests} requests${ch.firstWithout ? `; first without it: request ${ch.firstWithout}` : ""}`);
  check("6", "Chat: at the end the agent still knows shot 5", chChat.includes(`From your brief, shot 5 (0:08-0:10): ${SHOT5}`));
  const chNotice = await openNotice(page, CHAT);
  check("6", "Chat: the chat says what was compacted, with the notes behind Show details", !!chNotice && /^To save space/.test(chNotice.text), chNotice ? chNotice.text : "no compaction notice in the chat");
  await shot(page, "03-chat-compaction-notice");
  await page.locator(`${CHAT} .msg.assistant`).last().scrollIntoViewIfNeeded();
  await shot(page, "04-chat-shot5-answer");

  // A message still being answered: what the chat file holds if the app closes now.
  const chatFile = () => {
    const dir = path.join(userData, "sessions");
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))).find((s) => JSON.stringify(s.display ?? []).includes(inJson(BRIEF)));
  };
  const box = page.locator(".composer textarea").first();
  await box.fill(SLOW);
  await box.press("Enter");
  await sleep(2500);
  const during = chatFile();
  const shown = (during?.display ?? []).filter((d) => d.kind === "user").at(-1)?.text;
  const tail = (during?.history ?? []).slice(-2);
  check("4", "Chat: while a message is being answered, the chat file has it in the chat and in the history, marked unfinished", shown === SLOW && tail[0]?.role === "user" && JSON.stringify(tail[0].content).includes(inJson(SLOW)) && tail[1]?.role === "assistant" && /was not finished/.test(String(tail[1].content)), `chat: ${String(shown).slice(0, 40)}; history ends: ${tail.map((m) => `${m.role}: ${JSON.stringify(m.content).slice(0, 60)}`).join(" | ")}`);
  await page.locator(`${CHAT} .msg.assistant`, { hasText: "Noted: the voiceover stays low." }).last().waitFor({ timeout: 60_000 });
  await page.locator(".composer .send").first().waitFor({ timeout: 30_000 });
  await sleep(500);
  const answered = chatFile()?.history?.at(-1);
  check("4", "… and once it is answered, the history ends with the answer", answered?.role === "assistant" && String(answered.content).includes("Noted: the voiceover stays low."), `${answered?.role}: ${String(answered?.content).slice(0, 60)}`);

  /* ---------- 4. the log ---------- */
  const log = mainLog();
  const mgLines = log.split("\n").filter((l) => l.includes(`[mograph ${pid}] `));
  const chLines = log.split("\n").filter((l) => /\[chat [^\]]+\] /.test(l));
  check("4", "main.log: one line per Mograph request saying what went to the model", mgLines.filter((l) => l.includes("] request to ")).length === mg.requests && mgLines.some((l) => /messages from the user \([\d,]+ characters, all whole\)/.test(l)), `${mgLines.filter((l) => l.includes("] request to ")).length} lines for ${mg.requests} requests; last: ${(mgLines.filter((l) => l.includes("] request to ")).at(-1) ?? "").replace(/^\[[^\]]+\] /, "")}`);
  check("4", "main.log: a line for each compaction, in Mograph and in Chat", mgLines.some((l) => l.includes("] compacted ")) && chLines.some((l) => l.includes("] compacted ")), (mgLines.find((l) => l.includes("] compacted ")) ?? "none").replace(/^\[[^\]]+\] /, ""));
  check("4", "main.log has counts, not what anyone wrote", !/Shot 5|stencil|Torn paper|paper grain/.test(log));

  // A project as the old version left the metro one: the brief gone from its history, still in its chat.
  legacyId = (await page.evaluate((id) => window.cascade.createMograph(id, "Old Underground"), production.id)).id;
  await quit(run);
  run = null;
  const old = JSON.parse(fs.readFileSync(projectFile(legacyId), "utf8"));
  old.display = [
    { kind: "user", text: BRIEF },
    { kind: "assistant", text: "Here is the first version." },
    { kind: "user", text: "Revision 1: darker." },
    { kind: "assistant", text: "The brief seems to stop after 0:06. Could you send the rest?" },
  ];
  old.history = [
    { role: "user", content: "[Conversation summary — earlier turns were compacted to save context]\nThe user wants a 10-second 2D grunge piece. The brief was cut off after shot 3 (0:04-0:06)." },
    { role: "assistant", content: "Here is the first version." },
    { role: "user", content: "Revision 1: darker.\n\n[Project state, added by the app]\nCurrent spec: 5 elements" },
    { role: "assistant", content: "The brief seems to stop after 0:06. Could you send the rest?" },
  ];
  fs.writeFileSync(projectFile(legacyId), JSON.stringify(old), "utf8");

  /* ---------- 5. after a restart ---------- */
  run = await launch();
  page = run.page;
  await tab(page, "Production Assistant").click();
  await page.locator('nav.prod-steps button[data-panel="mograph"]').click();
  await page.locator('[data-testid="mograph-timeline"]').waitFor({ timeout: 15_000 });
  const n0 = sent.length;
  const again = await mographTurn(page, pid, `${QUESTION} (after a restart)`, false);
  check("5", "after a restart, the long project's next request still has the whole brief", sent.slice(n0).every((r) => r.briefWhole) && sent.length > n0, `${sent.slice(n0).filter((r) => r.briefWhole).length} of ${sent.length - n0}`);
  check("5", "after a restart, the agent still knows shot 5", (lastAnswer(again) ?? "").includes("From your brief, shot 5"));
  const n1 = sent.length;
  const healed = await mographTurn(page, legacyId, `${QUESTION} (old project)`, false);
  check("5", "a project compacted by the old version gets the brief back from its chat", sent.slice(n1).every((r) => r.briefWhole) && sent.length > n1, `${sent.slice(n1).filter((r) => r.briefWhole).length} of ${sent.length - n1} requests had it`);
  check("5", "… and the agent can answer about shot 5 again", (lastAnswer(healed) ?? "").includes("From your brief, shot 5"));
  check("5", "main.log says the old project's history was given back the user's messages", mainLog().includes(`[mograph ${legacyId}] gave the history back the user's messages an earlier compaction removed`));
  await tab(page, "Production Assistant").click();
  await sleep(1500);
  check("6", "Production Assistant opens as before", (await tab(page, "Production Assistant").getAttribute("aria-selected")) === "true");
  await quit(run);
  run = null;
} catch (e) {
  problems.push(`script: ${e instanceof Error ? e.stack : String(e)}`);
  if (run) {
    try { await shot(run.page, "99-failure"); } catch { /* ignore */ }
    await quit(run);
  }
}
await stub.close();

for (const f of ["main.log", "crash.log"]) {
  const p = path.join(userData, f);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (/\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(line)) problems.push(`${f}: ${line}`);
  }
}
try { fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log")); } catch { /* none */ }
const failed = checks.filter((c) => !c.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ app: launchDir, revisions, checks, problems, mograph: summary("mograph"), chat: summary("chat"), compactionRequests: oneOffs, requests: sent }, null, 2));
fs.rmSync(userData, { recursive: true, force: true });

console.log(`\nWhat each request carried (surface: requests / with the whole brief / with shot 5):`);
for (const s of ["mograph", "chat"]) {
  const v = summary(s);
  console.log(`  ${s}: ${v.requests} / ${v.briefWhole} / ${v.shot5}${v.firstWithout ? ` (first without the brief: request ${v.firstWithout})` : ""}`);
}
console.log(`\nOutput: ${outDir}`);
console.log(problems.length ? `PROBLEMS (${problems.length}):\n${problems.map((p) => "  " + p).join("\n")}` : "No renderer/main errors logged.");
console.log(`${checks.length - failed.length}/${checks.length} checks passed.`);
process.exit(failed.length || problems.length ? 1 : 0);

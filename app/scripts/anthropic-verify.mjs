/**
 * End-to-end check of the Anthropic provider in the BUILT app, with an
 * isolated profile and a local stand-in for the Anthropic API (no real key,
 * no network). Drives the real UI with Playwright over CDP:
 *
 *   a. a key saves, shows masked, and is still there (masked) after a restart
 *   b. Test Connection fails cleanly with a bad key and passes with a valid one
 *   c. the agent completes a turn with a tool call on Anthropic alone
 *   d. switching to another provider and back takes effect with no restart
 *   e. the key is nowhere in the logs or on disk in a readable form
 * and, along the way: a key pasted with invisible characters is saved clean; a
 * chat switched to "no folder" after a tool round keeps working; a newer
 * Sonnet appearing in the API's list becomes the default and is shown.
 *
 *   npm run build                       (first; or build elsewhere and pass --app)
 *   node scripts/anthropic-verify.mjs [--app <dir with package.json + main>] [--out ../tasks/screenshots] [--port 9340]
 *
 * Output: <out>/<timestamp>-anthropic/*.png, main.log, report.json. Exit 1 if
 * any check fails or a renderer/main error was logged. The test key is random,
 * accepted only by the stand-in, and never written to the output.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const electronPath = require("electron");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub, STUB_MODELS, model: stubModel } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const launchDir = path.resolve(appDir, arg("--app", "."));
const port = Number(arg("--port", "9340"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-anthropic`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-anthropic-profile-"));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-anthropic-ws-"));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(workspace, "notes.txt"), "the launch code is tangerine\n", "utf8");

const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry) || !fs.statSync(mainEntry).isFile()) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}

// Random, shaped like a real key, valid only for the stand-in below.
const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const BAD_KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const mask = (k) => `sk-ant-••••••••${k.slice(-4)}`;
/** A Sonnet newer than any real one, added to the stand-in's list before the restart. */
const NEWER_SONNET = "claude-sonnet-newer-standin";

const lastTurn = (body) => {
  const last = body?.messages?.[body.messages.length - 1];
  const blocks = Array.isArray(last?.content) ? last.content : [{ type: "text", text: String(last?.content ?? "") }];
  return { hasToolResult: blocks.some((b) => b.type === "tool_result"), text: blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n") };
};
/** The question asked in the chat with no folder (a chat-title request quotes it too). */
const isNoFolderQuestion = (text) => /code again/i.test(text) && !/Name this chat/i.test(text);
/** Output tokens of the two replies of the tool turn; the input side comes from the stand-in's emulated cache. */
const OUT_TOOL_CALL = 40;
const OUT_ANSWER = 12;
const stub = await startAnthropicStub({
  validKey: KEY,
  // Prompt caching as the API documents it: what each request reads and writes follows from its breakpoints, and a
  // request that breaks the rules is refused with a 400, as the API would.
  cache: true,
  respond: (body) => {
    const turn = lastTurn(body);
    // No tools: a one-shot request (connection test, chat title), or a chat with no folder.
    if (!body?.tools?.length) {
      const text = isNoFolderQuestion(turn.text) ? "It was tangerine." : "Launch code check";
      return { blocks: [{ type: "text", text }], usage: { output_tokens: 4 } };
    }
    if (turn.hasToolResult) {
      const refused = JSON.stringify(body.messages.at(-1).content).includes("film pipeline is not on for this chat");
      return { blocks: [{ type: "text", text: refused ? "Understood: that belongs in the Mograph Assistant." : "The launch code is tangerine." }], usage: { output_tokens: OUT_ANSWER } };
    }
    // What the user asked: the turn's first text (a routed skill's instructions follow it in the same turn).
    const asked = turn.text.split("\n[Skill loaded by Cascade: ")[0];
    // A model that reaches for the film pipeline when asked for a motion graphic: the app must refuse it.
    if (/motion graphic/i.test(asked)) {
      return { blocks: [{ type: "tool_use", id: "toolu_verify_create", name: "cascade_create_production", input: { name: "Logo spin" } }], usage: { output_tokens: 20 } };
    }
    if (/short film about a lighthouse/i.test(asked)) return { blocks: [{ type: "text", text: "A film it is." }], usage: { output_tokens: 5 } };
    if (/launch code/i.test(turn.text)) {
      return {
        blocks: [
          { type: "thinking", thinking: "", signature: "sig-verify" },
          { type: "text", text: "Let me read the file." },
          { type: "tool_use", id: "toolu_verify_read", name: "read_file", input: { path: "notes.txt" } },
        ],
        usage: { output_tokens: OUT_TOOL_CALL },
      };
    }
    return { blocks: [{ type: "text", text: "Still here, answering through Anthropic." }], usage: { output_tokens: 9 } };
  },
});

/** Sonnet 5.5's list prices per million tokens, as core/src/anthropic-rates.ts has them (a 1h write costs 2x input). */
const SONNET_RATES = { input: 2, output: 10, cacheRead: 0.1 };
/** The line Chat shows under a reply, worked out here from the stand-in's own figures (shared/usage.ts's format). */
function expectedReplyLine(requests, outputs) {
  let input = 0, read = 0, write = 0, out = 0, usd = 0;
  requests.forEach((r, i) => {
    const u = r.cacheUsage;
    const w1h = u.cache_creation.ephemeral_1h_input_tokens;
    const w5m = u.cache_creation.ephemeral_5m_input_tokens;
    input += u.input_tokens;
    read += u.cache_read_input_tokens;
    write += u.cache_creation_input_tokens;
    out += outputs[i];
    const perMillion = u.input_tokens * SONNET_RATES.input + outputs[i] * SONNET_RATES.output + u.cache_read_input_tokens * SONNET_RATES.cacheRead + w5m * SONNET_RATES.input * 1.25 + w1h * SONNET_RATES.input * 2;
    usd += Math.round((perMillion / 1e6) * 1e8) / 1e8;
  });
  const n = (v) => v.toLocaleString("en-US");
  const from = [read ? `${n(read)} from cache` : "", write ? `${n(write)} written to cache` : ""].filter(Boolean).join(", ");
  const money = `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
  return `This reply: ${n(input + read + write)} in${from ? ` (${from})` : ""} · ${n(out)} out · ${money} · ${requests.length} calls`;
}
/** The breakpoints of a request body: "tools 1h", "system 1h", "messages 5m"… */
function markersOf(body) {
  const ttl = (b) => (b.cache_control ? [b.cache_control.ttl ?? "5m"] : []);
  const blocks = (m) => (Array.isArray(m.content) ? m.content : []);
  return [
    ...(body.tools ?? []).flatMap((t) => ttl(t).map((x) => `tools ${x}`)),
    ...(Array.isArray(body.system) ? body.system : []).flatMap((b) => ttl(b).map((x) => `system ${x}`)),
    ...(body.messages ?? []).flatMap((m) => blocks(m).flatMap((b) => ttl(b).map((x) => `messages ${x}`))),
  ];
}

const checks = [];
const problems = [];
const shots = [];
const processOutput = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}

async function launch() {
  // ELECTRON_RUN_AS_NODE (set by some shells/IDEs) makes Electron run as plain Node.
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_ANTHROPIC_BASE_URL: stub.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(electronPath, [launchDir], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => processOutput.push(d));
  child.stderr.on("data", (d) => processOutput.push(d));
  let browser;
  for (let i = 0; i < 60 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools"));
    if (!page) await new Promise((r) => setTimeout(r, 250));
  }
  if (!page) throw new Error("App window not found");
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console.error: ${m.text()}`));
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);
  return { child, browser, page };
}

/**
 * Quit the way a user does: close the window and let the app shut down. (A
 * hard kill is not a restart: within ~10 s of a fresh profile's first launch
 * Chromium has not yet written `Local State`, which holds the OS-protected
 * key that safeStorage encrypts with, so a key saved in that window cannot be
 * decrypted afterwards. That is true of every provider's key.)
 */
async function quit({ child, browser, page }) {
  const exited = new Promise((r) => child.once("exit", () => r("exited")));
  try { await page.evaluate(() => window.close()); } catch { /* the window is already gone */ }
  const how = await Promise.race([exited, new Promise((r) => setTimeout(() => r("timeout"), 10_000))]);
  try { await browser.close(); } catch { /* ignore */ }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
  await new Promise((r) => setTimeout(r, 800));
}

async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}

/** Open a Settings section by its rail title (expanding collapsed categories). */
async function openSection(page, title) {
  const button = () => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) });
  if (!(await button().count())) {
    for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  }
  await button().first().click({ timeout: 5000 });
  await page.waitForTimeout(400);
}
async function openSettings(page) {
  if (!(await page.locator(".settings-modal").count())) {
    // The Settings button lives in the chat sidebar; the app may have reopened on another view.
    const settingsButton = page.locator(".sidebar-footer button", { hasText: "Settings" });
    if (!(await settingsButton.isVisible())) await page.getByRole("tab", { name: "Chat" }).first().click();
    await settingsButton.click({ timeout: 5000 });
  }
  await page.locator(".settings-modal").waitFor({ timeout: 5000 });
}
const providersPanel = (page) => page.locator("#settings-panel-providers");
async function saveKey(page, key) {
  const panel = providersPanel(page);
  await panel.locator('input[type="password"]').fill(key);
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".test-result").waitFor({ timeout: 30_000 });
}
/** True when the key is nowhere in the page: not in the markup, not in any field. */
async function pageHolds(page, key) {
  return page.evaluate((k) => document.documentElement.outerHTML.includes(k) || Array.from(document.querySelectorAll("input, textarea")).some((el) => el.value.includes(k)), key);
}
const headerProvider = (page) => page.locator('[data-testid="active-provider"]');
async function sendMessage(page, text) {
  const box = page.locator(".composer textarea");
  await box.fill(text);
  await box.press("Enter");
}
const messageRequests = () => stub.messageRequests;
const agentRequests = () => stub.messageRequests.filter((r) => r.body?.tools?.length);

let run;
try {
  /* ---------- first launch ---------- */
  run = await launch();
  let { page } = run;
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 }); // a fresh profile opens Settings itself
  await openSection(page, "Providers");
  const panel = providersPanel(page);
  const options = await panel.locator("select").first().locator("option").allTextContents();
  check("2", "Anthropic is offered next to the existing providers", ["Gab.ai", "Cheaper Inference", "OpenAI", "Anthropic"].every((l) => options.includes(l)), options.join(", "));
  await panel.locator("select").first().selectOption("anthropic");
  await panel.getByText("Anthropic API key").waitFor({ timeout: 5000 });
  const note = (await panel.locator(".api-key-note").textContent()) ?? "";
  check("1", "the key note explains Console keys and the Claude Max credits", /Anthropic Console/.test(note) && /\$100\/mo of API credits/.test(note) && /Dec 2, 2026/.test(note) && /linking a Console organization/.test(note), note);
  await shot(page, "01-anthropic-selected-no-key");

  // (b) bad key: saved, then the test on save reports it in plain words.
  await saveKey(page, BAD_KEY);
  const badText = (await panel.locator(".test-result").textContent()) ?? "";
  check("b", "a bad key fails cleanly, in plain words", (await panel.locator(".error-text.test-result").count()) === 1 && /API key was rejected/.test(badText) && !/\b401\b|HTTP|\{|authentication_error/.test(badText), badText);
  check("4", "the bad key is shown masked, never in full", (await panel.locator(".api-key-mask").textContent()) === mask(BAD_KEY) && !(await pageHolds(page, BAD_KEY)));
  await shot(page, "02-bad-key-rejected");

  // (a)+(b) valid key: Replace, save, masked, test passes. Pasted the way a
  // messy copy delivers it — a zero-width space in front, a no-break space
  // behind — which must be cleaned off, not stored (a key holding either
  // cannot be sent at all).
  await panel.getByRole("button", { name: "Replace", exact: true }).click();
  await saveKey(page, `​${KEY} `);
  const okText = (await panel.locator(".test-result").textContent()) ?? "";
  check("b", "Test Connection passes with the valid key (run automatically on save), pasted with invisible characters around it", (await panel.locator(".test-result.ok").count()) === 1 && /^Connected — 6 models available, and claude-sonnet-5-5 answered a test request\.$/.test(okText), okText);
  check("a", "the saved key shows masked", (await panel.locator(".api-key-mask").textContent()) === mask(KEY), mask(KEY));
  check("a", "the key is nowhere in the page after saving", !(await pageHolds(page, KEY)));
  await shot(page, "03-valid-key-saved-masked-connected");

  await panel.getByRole("button", { name: "Test connection", exact: true }).click();
  await panel.locator(".test-result.ok").waitFor({ timeout: 30_000 });
  check("b", "the Test connection button passes too", true);

  // Item 3: the default model is the current Sonnet, taken from the API's list.
  await openSection(page, "Default Models");
  // The first dropdown is the chat model; the image and video rows come after it.
  const modelSelect = page.locator("#settings-panel-models select").first();
  await page.waitForFunction(() => (document.querySelector("#settings-panel-models select")?.options.length ?? 0) >= 6, null, { timeout: 15_000 });
  const modelValue = await modelSelect.inputValue();
  const modelOptions = await modelSelect.locator("option").allTextContents();
  check("3", "the model defaults to the current Claude Sonnet and others can be picked", modelValue === "claude-sonnet-5-5" && modelOptions.length === 6, `${modelValue}; ${modelOptions.join(" | ")}`);
  await shot(page, "04-model-default-sonnet");

  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
  await headerProvider(page).waitFor({ timeout: 5000 });
  check("3", "the active provider and model are visible in the agent UI", (await headerProvider(page).textContent()) === "Anthropic" && (await page.locator(".model-current").textContent()) === "claude-sonnet-5-5");

  // (c) a full agent turn with a tool call, on Anthropic alone.
  await page.evaluate((dir) => window.cascade.setSessionWorkspace(dir), workspace);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.locator(".composer textarea").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1200);
  const before = messageRequests().length;
  await sendMessage(page, "What is the launch code in notes.txt?");
  await page.locator(".msg.assistant", { hasText: "The launch code is tangerine." }).waitFor({ timeout: 60_000 });
  await page.locator(".send").waitFor({ timeout: 30_000 }); // the turn is over
  const turn = agentRequests();
  const second = turn[1]?.body;
  const toolResult = second?.messages?.[second.messages.length - 1]?.content?.find((b) => b.type === "tool_result");
  const toolShown = await page.locator(".tool-group-title, .tool-name", { hasText: "read_file" }).count();
  const preamble = await page.locator(".msg.assistant", { hasText: "Let me read the file." }).count();
  check("c", "the agent called a tool and finished the turn on Anthropic", turn.length === 2 && toolShown >= 1 && preamble >= 1, `${turn.length} model requests; tool card shown: ${toolShown}; streamed text shown: ${preamble}`);
  check("c", "the tool really ran: its result went back to the model", toolResult?.tool_use_id === "toolu_verify_read" && JSON.stringify(toolResult.content).includes("tangerine"));
  check("c", "every request of the turn used the saved key and the selected model", messageRequests().slice(before).every((r) => r.headers.authorization === `Bearer ${KEY}`) && turn.every((r) => r.body.model === "claude-sonnet-5-5"));
  check("2", "the agent's tools and skills are sent unchanged", second.tools.some((t) => t.name === "read_file") && second.tools.some((t) => t.name === "run_command") && second.tools.length >= 8 && JSON.stringify(second.system).length > 500, `${second.tools.length} tools`);
  // Prompt caching (on by default for Anthropic): the tools and the instructions are kept for an hour, the
  // conversation's end is marked, and the turn's second request reads the first one's start from the cache.
  const lastTool = turn[0]?.body?.tools?.at(-1);
  const lastSystem = Array.isArray(turn[0]?.body?.system) ? turn[0].body.system.at(-1) : null;
  check(
    "6",
    "the last tool and the instructions carry 1-hour breakpoints, the conversation's end is marked, at most 4 per request",
    lastTool?.cache_control?.ttl === "1h" && lastSystem?.cache_control?.ttl === "1h" && turn.every((r) => markersOf(r.body).length <= 4 && markersOf(r.body).some((m) => m.startsWith("messages"))),
    turn.map((r) => markersOf(r.body).join(", ")).join(" | ")
  );
  const reads = turn.map((r) => r.cacheUsage?.cache_read_input_tokens ?? 0);
  check("6", "the second request of the turn read from the cache everything the first one sent", reads[0] === 0 && reads[1] > 0 && reads[1] === turn[0].cacheUsage.input_tokens + turn[0].cacheUsage.cache_creation_input_tokens, `reads: ${reads.join(", ")}`);
  // Item 4 of the caching work: the readout under the reply equals the API's own figures for the turn's two calls.
  const usageLine = page.locator(".msg.usage-line").last();
  await usageLine.waitFor({ timeout: 10_000 });
  const shown = ((await usageLine.locator("span").first().textContent()) ?? "").trim();
  const expected = expectedReplyLine(turn, [OUT_TOOL_CALL, OUT_ANSWER]);
  check("cost", "the line under the reply shows the API's own tokens and price for the turn", shown === expected, `shown: ${shown} | from the API's figures: ${expected}`);
  await shot(page, "05-agent-turn-with-tool-call");

  // (d) switch to another provider and back, with the app left running.
  await openSettings(page);
  await openSection(page, "Providers");
  await providersPanel(page).locator("select").first().selectOption("gab");
  await providersPanel(page).getByText("Gab.ai API key").waitFor({ timeout: 5000 });
  const onGab = await page.evaluate(() => window.cascade.getSettings());
  check("d", "switching to Gab.ai takes effect at once, and it does not get Anthropic's key", onGab.provider === "gab" && onGab.hasApiKey === false && onGab.apiKeyHint === null && (await providersPanel(page).locator(".api-key-mask").count()) === 0 && (await providersPanel(page).locator(".api-key-note").count()) === 0);
  await shot(page, "06-switched-to-gab");
  await page.mouse.click(4, 4); // close: the header refreshes (Settings re-opens — Gab has no key in this profile)
  await page.waitForFunction(() => document.querySelector('[data-testid="active-provider"]')?.textContent === "Gab.ai", null, { timeout: 10_000 });
  check("d", "the agent UI shows the new provider without a restart", true, "header reads Gab.ai");
  const beforeBack = messageRequests().length;

  await openSettings(page);
  await openSection(page, "Providers");
  await providersPanel(page).locator("select").first().selectOption("anthropic");
  await providersPanel(page).locator(".api-key-mask").waitFor({ timeout: 5000 });
  check("d", "switching back finds the Anthropic key still saved and masked", (await providersPanel(page).locator(".api-key-mask").textContent()) === mask(KEY));
  check("d", "nothing was sent to Anthropic while another provider was selected", messageRequests().length === beforeBack);
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="active-provider"]')?.textContent === "Anthropic", null, { timeout: 10_000 });
  await sendMessage(page, "Are you still there?");
  await page.locator(".msg.assistant", { hasText: "Still here, answering through Anthropic." }).waitFor({ timeout: 60_000 });
  await page.locator(".send").waitFor({ timeout: 30_000 });
  check("d", "after switching back the agent answers on Anthropic again, same app session", agentRequests().length === 3);
  await shot(page, "07-back-on-anthropic");

  // The same chat with its folder removed has no tools; the API rejects tool
  // blocks in a request that defines none, so the earlier tool round must go
  // out as plain text — and the chat must keep working.
  // Done the way a user does it: the folder menu above the chat.
  await page.locator(".folder-chip").click();
  await page.locator(".folder-option", { hasText: "None — chat only" }).click();
  await page.locator(".folder-chip", { hasText: "Chat only" }).waitFor({ timeout: 5000 });
  await sendMessage(page, "Thanks. What was the code again?");
  await page.locator(".msg.assistant", { hasText: "It was tangerine." }).waitFor({ timeout: 60_000 });
  await page.locator(".send").waitFor({ timeout: 30_000 });
  const noFolder = messageRequests().map((r) => r.body).filter((b) => isNoFolderQuestion(lastTurn(b).text)).pop();
  const noFolderHistory = JSON.stringify(noFolder?.messages ?? []);
  check("2", "a chat switched to no folder keeps working: its earlier tool round is sent as text, with no tools", !!noFolder && noFolder.tools === undefined && !/"tool_use"|"tool_result"/.test(noFolderHistory) && /Tool result from read_file/.test(noFolderHistory) && /tangerine/.test(noFolderHistory), noFolder ? `${noFolder.messages.length} messages, tools: ${noFolder.tools === undefined ? "none" : noFolder.tools.length}` : "request not found");
  await shot(page, "07b-same-chat-without-folder");

  // Skill routing (caching work, item 2), with the folder back: a short motion graphic loads no skill, and the
  // production tools refuse to start a film before anyone is asked; a film request loads production:film alone.
  await page.evaluate((dir) => window.cascade.setSessionWorkspace(dir), workspace);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await page.locator(".composer textarea").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1200);
  const SKILL_MARK = "[Skill loaded by Cascade: ";
  const beforeMotion = messageRequests().length;
  await sendMessage(page, "Make a 10-second motion graphic of a spinning logo.");
  // No approval is answered in this run: reaching the answer proves the refusal came before any prompt.
  await page.locator(".msg.assistant", { hasText: "Understood: that belongs in the Mograph Assistant." }).waitFor({ timeout: 60_000 });
  await page.locator(".send").waitFor({ timeout: 30_000 });
  const motion = messageRequests().slice(beforeMotion).filter((r) => r.body?.tools?.length);
  const refusal = JSON.stringify(motion.at(-1)?.body?.messages?.at(-1)?.content ?? "");
  const readSkill = motion[0]?.body?.tools?.find((t) => t.name === "read_skill");
  check(
    "routing",
    "a short motion graphic loads no skill, and the production tools refuse to make a production before anyone is asked",
    motion.length === 2 && !JSON.stringify(motion.map((r) => r.body.messages)).includes(SKILL_MARK) && refusal.includes("film pipeline is not on for this chat") && refusal.includes("Mograph Suite") && (await page.getByText(/^Skill: /).count()) === 0,
    `${motion.length} requests; tool result: ${refusal.slice(0, 120)}`
  );
  check("routing", "read_skill asks the model why it reads a skill", JSON.stringify(readSkill?.input_schema?.required ?? []) === '["name","reason"]', JSON.stringify(readSkill?.input_schema?.required));
  const beforeFilm = messageRequests().length;
  await sendMessage(page, "Make a short film about a lighthouse keeper.");
  await page.locator(".msg.assistant", { hasText: "A film it is." }).waitFor({ timeout: 60_000 });
  await page.locator(".send").waitFor({ timeout: 30_000 });
  const film = messageRequests().slice(beforeFilm).find((r) => r.body?.tools?.length);
  const filmMessages = JSON.stringify(film?.body?.messages ?? []);
  const notice = page.getByText('Skill: production:film — your message says "Make a short film".');
  check(
    "routing",
    "a film request loads production:film alone, right after the message, and the chat says which and why",
    filmMessages.split(SKILL_MARK).length === 2 && filmMessages.includes(`${SKILL_MARK}production:film, because`) && filmMessages.includes("# production:film") && (await notice.count()) === 1,
    `skill messages in the request: ${filmMessages.split(SKILL_MARK).length - 1}; notice shown: ${await notice.count()}`
  );
  await shot(page, "07c-skill-routing");

  // The other main view renders with the provider label too.
  const tab = page.getByRole("tab", { name: "Production Assistant" });
  if (await tab.count()) {
    await tab.first().click({ timeout: 5000 });
    await page.waitForTimeout(1500);
    await shot(page, "08-production-assistant");
  }
  await quit(run);

  /* ---------- restart ---------- */
  // While the app is closed, the API starts listing a newer Sonnet. No model
  // was ever picked by hand, so the default must follow it — nothing in the
  // app names a model id that could go stale.
  stub.models = [stubModel(NEWER_SONNET, "Claude Sonnet (newer, stand-in)", "sonnet", "2027-01-15T00:00:00Z"), ...STUB_MODELS];
  run = await launch();
  page = run.page;
  await headerProvider(page).waitFor({ timeout: 10_000 });
  check("a", "after a restart Anthropic is still the provider, with no first-run prompt", (await headerProvider(page).textContent()) === "Anthropic" && (await page.locator(".settings-modal").count()) === 0);
  const headerFollowed = await page.waitForFunction((id) => document.querySelector(".model-current")?.textContent === id, NEWER_SONNET, { timeout: 15_000 }).then(() => true, () => false);
  check("3", "a newer Sonnet reported by the API becomes the default, and the header shows it at once", headerFollowed, `header model: ${await page.locator(".model-current").textContent()}`);
  await openSettings(page);
  await openSection(page, "Providers");
  await providersPanel(page).locator(".api-key-mask").waitFor({ timeout: 5000 });
  check("a", "after a restart the key is still saved and shows masked", (await providersPanel(page).locator(".api-key-mask").textContent()) === mask(KEY) && !(await pageHolds(page, KEY)));
  await providersPanel(page).getByRole("button", { name: "Test connection", exact: true }).click();
  await providersPanel(page).locator(".test-result").waitFor({ timeout: 30_000 });
  const restoredText = (await providersPanel(page).locator(".test-result").textContent()) ?? "";
  check("a", "the restored key is the one that was saved (Test Connection passes)", (await providersPanel(page).locator(".test-result.ok").count()) === 1, restoredText);
  check("3", "the model in use is the one shown: the test request went to the newer Sonnet", restoredText.includes(`${NEWER_SONNET} answered a test request`) && messageRequests().at(-1)?.body?.model === NEWER_SONNET, `last request model: ${messageRequests().at(-1)?.body?.model}`);
  await shot(page, "09-after-restart-still-masked");
  await openSection(page, "Default Models");
  await page.waitForFunction(() => (document.querySelector("#settings-panel-models select")?.options.length ?? 0) >= 7, null, { timeout: 15_000 });
  check("3", "Settings shows the same model", (await page.locator("#settings-panel-models select").first().inputValue()) === NEWER_SONNET);
  await shot(page, "10-newer-sonnet-is-the-default");
  await quit(run);
  run = null;
} catch (e) {
  problems.push(`harness: ${e.message}`);
  try { if (run) await shot(run.page, "failure"); } catch { /* ignore */ }
  if (run) await quit(run);
}
await stub.close();

/* ---------- (e) the key is not in the logs or on disk ---------- */
const needles = [];
for (const [label, key] of [["test key", KEY], ["bad key", BAD_KEY]]) {
  for (const [form, bytes] of [
    ["utf8", Buffer.from(key, "utf8")],
    ["utf16le", Buffer.from(key, "utf16le")],
    ["base64", Buffer.from(Buffer.from(key, "utf8").toString("base64"), "utf8")],
    // Any long fragment would be a leak as well, not only the whole key.
    ["fragment", Buffer.from(key.slice(16, 48), "utf8")],
    ["fragment-utf16le", Buffer.from(key.slice(16, 48), "utf16le")],
  ]) needles.push({ label: `${label} (${form})`, bytes });
}
const hits = [];
let filesScanned = 0;
let bytesScanned = 0;
function scan(file, shown = file) {
  let data;
  try { data = fs.readFileSync(file); } catch { return; }
  filesScanned++;
  bytesScanned += data.length;
  for (const n of needles) if (data.includes(n.bytes)) hits.push(`${shown}: ${n.label}`);
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.isFile()) scan(p);
  }
}
walk(userData);
walk(workspace);
const output = Buffer.concat(processOutput);
filesScanned++;
bytesScanned += output.length;
for (const n of needles) if (output.includes(n.bytes)) hits.push(`electron stdout/stderr: ${n.label}`);

const logFiles = ["main.log", "main.log.1", "crash.log"].map((f) => path.join(userData, f)).filter((p) => fs.existsSync(p));
const settingsJson = path.join(userData, "settings.json");
let stored = "";
try { stored = JSON.parse(fs.readFileSync(settingsJson, "utf8")).encryptedApiKeys?.anthropic ?? ""; } catch { /* reported below */ }
check("e", "the key is stored, encrypted, in settings.json", stored.length > 40 && !Buffer.from(stored, "base64").includes(Buffer.from(KEY.slice(16, 48), "utf8")), `encryptedApiKeys.anthropic: ${stored.length} base64 chars`);
check("e", "the key appears nowhere in the profile, the logs or the process output", hits.length === 0, hits.length ? hits.join("; ") : `${filesScanned} files / ${bytesScanned} bytes scanned (${logFiles.map((p) => path.basename(p)).join(", ") || "no log files"}, settings.json, sessions, browser storage, stdout/stderr); whole key, 32-char fragments, UTF-16 and base64 forms`);
const mainLog = logFiles.map((p) => fs.readFileSync(p, "utf8")).join("\n");
check("e", "the log recorded the failed key check without the key", /anthropic model list failed \(auth\): status=401/.test(mainLog) && !/sk-ant-[A-Za-z0-9_-]{8}/.test(mainLog));

for (const f of logFiles) {
  for (const line of fs.readFileSync(f, "utf8").split("\n")) {
    if (/\[renderer:error\]|uncaughtException|unhandledRejection|ERROR /.test(line)) problems.push(`${path.basename(f)}: ${line}`);
  }
}
try { fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log")); } catch { /* none */ }
fs.writeFileSync(path.join(outDir, "electron-output.log"), output);
const failed = checks.filter((c) => !c.ok);
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ app: launchDir, keyShownAs: mask(KEY), checks, problems, shots, apiRequests: stub.requests.length }, null, 2));
// The run's own output must not carry the key either.
scan(path.join(outDir, "report.json"));
scan(path.join(outDir, "main.log"));
if (hits.length) console.log(`KEY FOUND IN OUTPUT: ${hits.join("; ")}`);
fs.rmSync(userData, { recursive: true, force: true });
fs.rmSync(workspace, { recursive: true, force: true });

console.log(`\nScreenshots:\n${shots.map((s) => "  " + s).join("\n")}`);
console.log(problems.length ? `PROBLEMS (${problems.length}):\n${problems.map((p) => "  " + p).join("\n")}` : "No renderer/main errors logged.");
console.log(`${checks.length - failed.length}/${checks.length} checks passed.`);
process.exit(failed.length || problems.length || hits.length ? 1 : 0);

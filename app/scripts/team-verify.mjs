/**
 * Built-app check: the team's settings, and the programs that come with Cascade (tasks/todo.md, "Team install").
 * Launches the BUILT app with a throwaway profile, a local stand-in for the storage the team's file is published to,
 * and a local stand-in for the Anthropic API (no real key). Drives the real UI over CDP.
 *
 *   npm run build   (or a side build: --app _verify-build)       npm run fetch:tools   (once: the programs)
 *   node scripts/team-verify.mjs [--app _verify-build] [--out ../tasks/screenshots] [--no-forma]
 *
 * Checks:
 *   1. a first start (no key) has the team's provider already and opens Settings where the key goes;
 *   2. Default Models lists only the chat models the team allows, on the team's default, and says whose choice it is;
 *   3. Model Exposure says "Set by your team" and offers no customizer; what the team hides is in force;
 *   4. main holds the line: a model the team does not allow is not taken, a locked setting cannot be changed, and
 *      nothing of the team's is written into the user's own settings file;
 *   5. a chat and its title both run on models the team allows (the title on the cheapest of them);
 *   6. the team widens its list: the user's own choice among the allowed models is kept (a default is written once);
 *   7. the team changes its default: that one is taken;
 *   8. a newer file that names a provider without a usable list is refused whole (the last good copy stays);
 *   9. with the storage unreachable the last good copy is in force;
 *  10. on the computer that makes the team's settings (Publisher's mark) nothing of them applies, every model is
 *      listed and recorded for Publisher, and the Model Customizer opens;
 *  11. voice input's program is the one that came with Cascade;
 *  12. 3D Suite's "Set up Forma": one click, Cascade's own Node fetches Forma (from npm: needs the internet), the
 *      strip says ready. Skipped with --no-forma;
 *  13. no renderer or main errors.
 *
 * With --packaged <win-unpacked> the installed build itself is launched instead (no Anthropic stand-in there: an
 * installed build talks only to the real API). It must have been built with
 *   -c.publish.provider=generic -c.publish.url=https://127.0.0.1:<--team-port>/cascade
 * and --cert/--key name a certificate for 127.0.0.1 (the build only ever fetches over https). Then only 1, 3, 4 and
 * 11 are checked: that an installed build finds the team's file where its updates come from, and its own programs.
 *
 * Output: <out>/<timestamp>-team/*.png and report.json. Exit 1 on any failed check or logged error.
 */
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { startAnthropicStub, STUB_MODELS } = await import(pathToFileURL(path.resolve(appDir, "../core/test/helpers/anthropic-stub.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const has = (f) => process.argv.includes(f);
const port = Number(arg("--port", "9347"));
const packaged = arg("--packaged", null);
const withForma = !has("--no-forma") && !packaged;
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-team${packaged ? "-installed" : ""}`);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-team-profile-"));
const prodParent = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-team-prod-"));
fs.mkdirSync(outDir, { recursive: true });

const launchDir = path.resolve(appDir, arg("--app", "."));
let program, programArgs;
if (packaged) {
  program = path.join(path.resolve(packaged), "Cascade.exe");
  // The stand-in's certificate is its own; a real build's address has a real one.
  programArgs = ["--ignore-certificate-errors"];
  if (!fs.existsSync(program)) {
    console.error(`No installed build at ${program}.`);
    process.exit(2);
  }
} else {
  program = require("electron");
  programArgs = [launchDir];
  const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
  if (!fs.existsSync(mainEntry)) {
    console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
    process.exit(2);
  }
}

const results = [];
const problems = [];
const shots = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${detail ? ` (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- the stand-ins ---------- */

// Random, shaped like a real key, valid only for the stand-in below.
const rand = (n) => randomBytes(n).toString("base64url");
const KEY = `sk-ant-api03-${rand(54)}-${rand(3)}`;
const stub = packaged
  ? null
  : await startAnthropicStub({
      validKey: KEY,
      respond: () => ({ blocks: [{ type: "text", text: "Answered on a model the team allows." }], usage: { output_tokens: 8 } }),
    });
const LISTED = STUB_MODELS.map((m) => m.id).sort();

/** The storage the team's file is published to: `text` is what is there (null: nothing yet). */
const storage = { text: null, asked: [] };
const answer = (req, res) => {
  storage.asked.push({ url: req.url, cacheControl: req.headers["cache-control"] ?? null });
  if (req.url !== "/cascade/team.json" || storage.text === null) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not here");
    return;
  }
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" });
  res.end(storage.text);
};
let storageServer = null;
let storagePort = Number(arg("--team-port", "0"));
async function storageUp() {
  storageServer = packaged ? https.createServer({ cert: fs.readFileSync(arg("--cert")), key: fs.readFileSync(arg("--key")) }, answer) : http.createServer(answer);
  await new Promise((resolve) => storageServer.listen(storagePort, "127.0.0.1", resolve));
  storagePort = storageServer.address().port;
}
async function storageDown() {
  await new Promise((resolve) => storageServer.close(resolve));
  storageServer.closeAllConnections?.();
  storageServer = null;
}
await storageUp();

const teamFile = (published, over = {}) =>
  JSON.stringify({
    format: 1,
    published,
    defaults: { provider: "anthropic", models: { anthropic: "claude-opus-5-5" } },
    locked: {
      llmModels: { anthropic: ["claude-opus-5-5", "claude-sonnet-5-5"] },
      hiddenMediaModels: ["openart:team-hidden"],
      mediaModelOrder: [],
      modelKindOverrides: {},
      modelSurfaces: {},
      modelOptionExposure: { "openart:a::--seed": "hidden" },
      modelParamDefaults: {},
    },
    ...over,
  });
const V1 = "2026-12-08T10:00:00.000Z";
const V2 = "2026-12-08T11:00:00.000Z";
const V3 = "2026-12-08T12:00:00.000Z";

/* ---------- the app ---------- */

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
  if (!packaged) {
    env.CASCADE_ANTHROPIC_BASE_URL = stub.url;
    env.CASCADE_TEAM_SETTINGS_URL = `http://127.0.0.1:${storagePort}/cascade`;
  }
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(program, programArgs, { cwd: packaged ? path.dirname(program) : appDir, env, stdio: "ignore" });
  let browser;
  for (let i = 0; i < 80 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
    }
  }
  if (!browser) throw new Error("Could not attach to the app over CDP");
  let page;
  for (let i = 0; i < 60 && !page; i++) {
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

/** Quit like a user (lessons: a hard kill is not a restart). */
async function quit(run) {
  const exited = new Promise((r) => run.child.once("exit", () => r("exited")));
  try {
    await run.page.evaluate(() => window.close());
  } catch {
    /* already closing */
  }
  const how = await Promise.race([exited, sleep(12_000).then(() => "timeout")]);
  try {
    await run.browser.close();
  } catch {
    /* gone */
  }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    run.child.kill();
    await exited;
  }
  await sleep(800);
}

async function shot(page, name) {
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}

async function openSettings(page) {
  if (!(await page.locator(".settings-modal").count())) {
    const settingsButton = page.locator(".sidebar-footer button", { hasText: "Settings" });
    if (!(await settingsButton.isVisible())) await page.getByRole("tab", { name: "Chat" }).first().click();
    await settingsButton.click({ timeout: 5000 });
  }
  await page.locator(".settings-modal").waitFor({ timeout: 5000 });
}
/** Open a Settings section by its rail title (expanding collapsed categories). */
async function openSection(page, title) {
  await openSettings(page);
  const button = () => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) });
  if (!(await button().count())) {
    for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  }
  await button().first().click({ timeout: 5000 });
  await sleep(500);
}
async function closeSettings(page) {
  if (!(await page.locator(".settings-modal").count())) return;
  await page.locator(".settings-modal .modal-actions button.primary").click();
  await page.locator(".settings-modal").waitFor({ state: "detached", timeout: 5000 });
}
const modelOptions = (page) => page.locator("#settings-panel-models select").first().locator("option").evaluateAll((os) => os.map((o) => o.value).sort());
/** The chat model list in Default Models (its first dropdown) once it has `n` models. */
async function modelsListed(page, n) {
  await openSection(page, "Default Models");
  await page.waitForFunction((want) => (document.querySelector("#settings-panel-models select")?.options.length ?? 0) === want, n, { timeout: 20_000 }).catch(() => {});
  return { options: await modelOptions(page), value: await page.locator("#settings-panel-models select").first().inputValue() };
}
const ownSettings = () => JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
const teamView = (page) => page.evaluate(() => window.cascade.getTeam());
const mainLog = () => {
  const file = path.join(userData, "main.log");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};

let run;
try {
  /* ---------- 1. a first start: the team's file is online, this profile is new ---------- */
  storage.text = teamFile(V1);
  run = await launch();
  let { page } = run;
  await page.locator(".settings-modal").waitFor({ timeout: 15_000 }); // no key yet: Settings opens itself
  const first = await page.evaluate(async () => ({
    settings: await window.cascade.getSettings(),
    team: await window.cascade.getTeam(),
    panel: [...document.querySelectorAll('[id^="settings-panel-"]')].filter((el) => el.offsetParent !== null).map((el) => el.id),
    provider: document.querySelector("#settings-panel-providers select")?.value ?? null,
  }));
  check(
    "1",
    "a first start has the team's provider already and opens Settings where the key goes",
    first.settings.provider === "anthropic" && first.panel.includes("settings-panel-providers") && first.provider === "anthropic",
    `provider ${first.settings.provider}; open: ${first.panel.join(", ")}; the provider box: ${first.provider}`
  );
  check("1", "the app knows what the team has set", same(first.team, { published: V1, locked: true, lockedLlm: ["anthropic"], makesHere: false }), JSON.stringify(first.team));
  // An installed build's updater asks the same address for its own notice (latest.yml); nothing else is asked for.
  const teamAsked = storage.asked.filter((a) => a.url === "/cascade/team.json");
  check(
    "1",
    "the file was asked for where the team's settings are published (an installed build: where its updates are), and never from a cache",
    teamAsked.length >= 1 && teamAsked.every((a) => a.cacheControl === "no-cache") && storage.asked.every((a) => a.url === "/cascade/team.json" || (packaged && a.url.startsWith("/cascade/latest.yml"))),
    JSON.stringify(storage.asked)
  );
  await shot(page, "01-first-start-providers");

  if (!packaged) {
    const panel = page.locator("#settings-panel-providers");
    await panel.locator('input[type="password"]').fill(KEY);
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await panel.locator(".test-result.ok").waitFor({ timeout: 30_000 });

    /* ---------- 2. Default Models: the chat model ---------- */
    const listed = await modelsListed(page, 2);
    const hint = (await page.locator("#settings-panel-models .team-set").textContent().catch(() => "")) ?? "";
    check(
      "2",
      "Default Models lists only the chat models the team allows, on the team's default, and says whose choice it is",
      same(listed.options, ["claude-opus-5-5", "claude-sonnet-5-5"]) && listed.value === "claude-opus-5-5" && /Set by your team/.test(hint),
      `${listed.options.join(", ")}; chosen ${listed.value}; "${hint}"`
    );
    await shot(page, "02-default-llm-the-teams-models");
  }

  /* ---------- 3. Model Exposure ---------- */
  await openSection(page, "Model Exposure");
  const exposure = await page.evaluate(() => {
    const el = document.querySelector("#settings-panel-model-exposure");
    return { text: el?.textContent ?? "", buttons: [...(el?.querySelectorAll("button") ?? [])].map((b) => b.textContent.trim()) };
  });
  check(
    "3",
    'Model Exposure says "Set by your team" and offers no customizer; what the team hides is in force',
    /Set by your team\./.test(exposure.text) && /1 model hidden/.test(exposure.text) && !exposure.buttons.some((b) => /Model Customizer/.test(b)),
    exposure.text.replace(/\s+/g, " ").slice(0, 260)
  );
  await shot(page, "03-model-exposure-set-by-your-team");

  /* ---------- 4. main holds the line ---------- */
  const held = await page.evaluate(async () => {
    await window.cascade.setModel("claude-haiku-4-5"); // listed by the provider, not allowed by the team
    await window.cascade.setHiddenMediaModels([]);
    await window.cascade.setModelOptionExposure("openart:a::--seed", null);
    return {
      model: (await window.cascade.getSettings()).model,
      hidden: await window.cascade.getHiddenMediaModels(),
      exposure: await window.cascade.getModelOptionExposure(),
    };
  });
  const disk = ownSettings();
  check(
    "4",
    "a model the team does not allow is not taken, and a locked setting cannot be changed from the page",
    (packaged || held.model === "claude-opus-5-5") && same(held.hidden, ["openart:team-hidden"]) && same(held.exposure, { "openart:a::--seed": "hidden" }),
    JSON.stringify(held)
  );
  check(
    "4",
    "nothing the team locks is written into the user's own settings file; the defaults are noted as applied once",
    !JSON.stringify(disk).includes("team-hidden") && !JSON.stringify(disk.modelOptionExposure ?? {}).includes("--seed") && disk.models?.anthropic === "claude-opus-5-5" && same(disk.teamDefaultsApplied, { provider: "anthropic", "models.anthropic": "claude-opus-5-5" }),
    `models.anthropic ${disk.models?.anthropic}; applied ${JSON.stringify(disk.teamDefaultsApplied)}; hiddenMediaModels ${JSON.stringify(disk.hiddenMediaModels ?? null)}`
  );
  const copy = JSON.parse(fs.readFileSync(path.join(userData, "team.json"), "utf8"));
  check("4", "the last good copy is kept in Cascade's own folder", copy.published === V1, copy.published);

  /* ---------- 11. the programs that came with Cascade ---------- */
  const voice = await page.evaluate(() => window.cascade.getVoiceStatus());
  const expectDir = packaged ? path.join(path.resolve(packaged), "resources", "whisper") : path.join(appDir, "resources", "whisper");
  check(
    "11",
    "voice input's program is the one that came with Cascade",
    voice.available && typeof voice.binary === "string" && path.dirname(voice.binary).toLowerCase() === expectDir.toLowerCase(),
    String(voice.binary)
  );

  if (!packaged) {
    /* ---------- 5. a chat and its title ---------- */
    await closeSettings(page);
    const before = stub.messageRequests.length;
    const box = page.locator(".composer textarea");
    await box.waitFor({ timeout: 10_000 });
    await box.fill("Say hello to the team.");
    await box.press("Enter");
    await page.locator(".msg.assistant", { hasText: "Answered on a model the team allows." }).waitFor({ timeout: 60_000 });
    await page.locator(".send").waitFor({ timeout: 30_000 });
    // The title is asked for after the reply, in the background.
    for (let i = 0; i < 40 && stub.messageRequests.length - before < 2; i++) await sleep(250);
    const used = stub.messageRequests.slice(before).map((r) => r.body.model);
    const header = (await page.locator(".model-current").textContent().catch(() => "")) ?? "";
    check(
      "5",
      "the chat runs on the team's default and its title on the cheapest model the team allows (never one outside the list)",
      used.length >= 2 && used[0] === "claude-opus-5-5" && used.slice(1).every((m) => m === "claude-sonnet-5-5") && header === "claude-opus-5-5",
      `models asked for: ${used.join(", ")}; the header says ${header}`
    );
    await shot(page, "04-chat-on-the-teams-model");

    /* The user chooses the other allowed model: it is theirs to choose. */
    const picked = await modelsListed(page, 2);
    await page.locator("#settings-panel-models select").first().selectOption("claude-sonnet-5-5");
    await sleep(600);
    check("6", "the user may choose another of the allowed models", picked.options.length === 2 && (await page.evaluate(async () => (await window.cascade.getSettings()).model)) === "claude-sonnet-5-5");
    await closeSettings(page);

    /* ---------- 6. the team widens its list ---------- */
    await quit(run);
    storage.text = teamFile(V2, {
      locked: { llmModels: { anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] }, hiddenMediaModels: ["openart:team-hidden", "openart:another"] },
    });
    run = await launch();
    page = run.page;
    const wider = await modelsListed(page, 3);
    const viewV2 = await teamView(page);
    check(
      "6",
      "the team widens its list: it is offered at the next start, and the user's own choice is kept (a default is written once)",
      viewV2.published === V2 && same(wider.options, ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]) && wider.value === "claude-sonnet-5-5",
      `${wider.options.join(", ")}; chosen ${wider.value}`
    );
    await shot(page, "05-wider-list-own-choice-kept");
    await closeSettings(page);

    /* ---------- 7. the team changes its default ---------- */
    await quit(run);
    storage.text = teamFile(V3, {
      defaults: { provider: "anthropic", models: { anthropic: "claude-haiku-5-5" } },
      locked: { llmModels: { anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] }, hiddenMediaModels: ["openart:team-hidden"] },
    });
    run = await launch();
    page = run.page;
    const changed = await page.evaluate(async () => ({ model: (await window.cascade.getSettings()).model, team: await window.cascade.getTeam() }));
    check("7", "the team changes its default: that one is taken", changed.team.published === V3 && changed.model === "claude-haiku-5-5", `${changed.model}, published ${changed.team.published}`);

    /* ---------- 8. a newer file that cannot be right ---------- */
    await quit(run);
    storage.text = JSON.stringify({ format: 1, published: "2026-12-09T00:00:00.000Z", defaults: {}, locked: { llmModels: { anthropic: "claude-fable-5-2" } } });
    run = await launch();
    page = run.page;
    const refused = await page.evaluate(async () => ({ team: await window.cascade.getTeam(), hidden: await window.cascade.getHiddenMediaModels() }));
    const stillThree = await modelsListed(page, 3);
    check(
      "8",
      "a newer file that names a provider without a usable list is refused whole: the last good copy stays, and so does the list",
      refused.team.published === V3 && same(refused.team.lockedLlm, ["anthropic"]) && same(refused.hidden, ["openart:team-hidden"]) && stillThree.options.length === 3,
      `published ${refused.team.published}; ${stillThree.options.join(", ")}`
    );
    await closeSettings(page);

    /* ---------- 9. the storage cannot be reached ---------- */
    await quit(run);
    await storageDown();
    run = await launch();
    page = run.page;
    const offline = await page.evaluate(async () => ({ team: await window.cascade.getTeam(), hidden: await window.cascade.getHiddenMediaModels(), model: (await window.cascade.getSettings()).model }));
    check(
      "9",
      "with the storage unreachable the last good copy is in force",
      offline.team.published === V3 && offline.team.locked && same(offline.hidden, ["openart:team-hidden"]) && offline.model === "claude-haiku-5-5",
      JSON.stringify(offline)
    );

    /* ---------- 10. the computer that makes the team's settings ---------- */
    await quit(run);
    await storageUp();
    storage.text = teamFile(V3, { defaults: { provider: "anthropic", models: { anthropic: "claude-haiku-5-5" } } });
    fs.writeFileSync(path.join(userData, "team-maker.json"), JSON.stringify({ since: V3 })); // what Publisher writes when it publishes
    run = await launch();
    page = run.page;
    const maker = await teamView(page);
    const all = await modelsListed(page, LISTED.length);
    check(
      "10",
      "on the computer that makes the team's settings nothing of them applies: every model the provider lists is offered",
      same(maker, { published: V3, locked: false, lockedLlm: [], makesHere: true }) && same(all.options, LISTED),
      `${JSON.stringify(maker)}; ${all.options.join(", ")}`
    );
    check("10", "what the provider lists is recorded for Publisher to make the team's list from", same(ownSettings().knownLlmModels?.anthropic, LISTED), JSON.stringify(ownSettings().knownLlmModels));
    await openSection(page, "Model Exposure");
    const makerText = (await page.locator("#settings-panel-model-exposure").textContent()) ?? "";
    await shot(page, "06-the-computer-that-sets-them");
    await page.locator("#settings-panel-model-exposure button", { hasText: "Open Model Customizer" }).click();
    const editor = await page.locator(".prod-model-customizer .mc-providers").waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check("10", "it says so, and its Model Customizer opens as ever", /This computer sets the team's settings\./.test(makerText) && editor, makerText.replace(/\s+/g, " ").slice(-160));
    await shot(page, "07-its-model-customizer");
    await page.locator(".prod-model-customizer button", { hasText: "Close" }).first().click();

    /* ---------- 12. Set up Forma ---------- */
    if (withForma) {
      const parent = path.join(prodParent, "Team Film");
      await page.evaluate(async (f) => void (await window.cascade.createProduction("Team Film", f)), parent);
      await page.getByRole("tab", { name: "Production Assistant" }).click();
      await sleep(600);
      await page.locator(".prod-card-open", { hasText: "Team Film" }).first().click();
      await page.locator("nav.prod-steps").waitFor({ timeout: 10_000 });
      await page.locator('nav.prod-steps button[data-panel="model3d"]').click();
      await page.locator('[data-testid="model3d-workspace"]').waitFor({ timeout: 15_000 });
      const pill = page.locator('[data-testid="model3d-forma"]');
      await pill.waitFor({ timeout: 10_000 });
      const beforeSetup = await pill.textContent();
      await shot(page, "08-3d-suite-set-up-forma");
      const started = Date.now();
      await page.locator('[data-testid="model3d-forma-setup"]').click();
      await sleep(300);
      const during = await pill.textContent();
      const ready = await page.waitForFunction(() => document.querySelector('[data-testid="model3d-forma"]')?.textContent === "Forma: ready", null, { timeout: 240_000 }).then(() => true, () => false);
      const took = Math.round((Date.now() - started) / 1000);
      const title = await pill.getAttribute("title");
      const entry = JSON.parse(fs.readFileSync(path.join(userData, "mcp.json"), "utf8")).mcpServers?.forma;
      const ownNode = path.join(appDir, "resources", "node", "node.exe");
      check(
        "12",
        "one click sets Forma up: fetched by Cascade's own Node into Cascade's folder, named in the MCP list, ready in 3D Suite",
        beforeSetup === "Forma: not set upSet up Forma" && during === "Forma: setting up…" && ready && /forma · \d+ tools/.test(title ?? "") &&
          entry?.command?.toLowerCase() === ownNode.toLowerCase() && entry.args?.[0] === path.join(userData, "forma-3d", "node_modules", "forma-3d", "bin", "forma-mcp.mjs") &&
          fs.existsSync(path.join(userData, "forma-3d", "cascade-forma.json")),
        `before "${beforeSetup}", during "${during}", after ${took} s "${await pill.textContent()}" (${title}); started by ${entry?.command}`
      );
      await shot(page, "09-3d-suite-forma-ready");
    }
  }

  /* ---------- 13. nothing went wrong along the way ---------- */
  const log = mainLog();
  const bad = log.split(/\r?\n/).filter((l) => /uncaught|unhandled|TypeError|ReferenceError/i.test(l));
  check("13", "no renderer or main errors", problems.length === 0 && bad.length === 0, [...problems, ...bad].slice(0, 4).join(" | "));
  const teamLines = log.split(/\r?\n/).filter((l) => /team settings /.test(l)).map((l) => l.replace(/^.*?(team settings )/, "$1"));
  console.log(`main.log, the team's settings: ${teamLines.join(" | ")}`);
  if (stub) check("13", "the test key is in no log and in no settings file in a readable form", !log.includes(KEY) && !fs.readFileSync(path.join(userData, "settings.json"), "utf8").includes(KEY));
} catch (e) {
  check("x", "the run finished", false, e instanceof Error ? e.stack ?? e.message : String(e));
  try {
    if (run) await shot(run.page, "99-where-it-stopped");
  } catch {
    /* no page */
  }
} finally {
  try {
    if (run) await quit(run);
  } catch {
    /* gone */
  }
  await stub?.close?.();
  if (storageServer) await storageDown();
  try {
    fs.copyFileSync(path.join(userData, "main.log"), path.join(outDir, "main.log"));
  } catch {
    /* no log */
  }
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ results, problems, shots: shots.map((s) => path.basename(s)) }, null, 2));
  for (const dir of [userData, prodParent]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${outDir}`);
process.exit(failed.length ? 1 : 0);

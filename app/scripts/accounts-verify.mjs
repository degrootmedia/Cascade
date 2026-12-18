/**
 * Settings → Models & Providers → Accounts in the BUILT app (2026-12-08): an isolated profile, stand-ins for every
 * vendor, the real UI driven with Playwright over CDP. Nothing here reaches a real vendor or opens a browser:
 *
 *   - the Higgsfield and OpenArt CLIs are test/fixtures/fake-account-cli.cs, compiled here into higgsfield.exe and
 *     openart.exe (the app spawns CLIs shell-free, so a stand-in must be a real .exe); the check plays the browser by
 *     writing the stand-in's approve.txt;
 *   - Tripo Studio is test/fixtures/tripo-standin.mjs (CASCADE_TRIPO_MCP_URL, which main takes only for 127.0.0.1;
 *     its "browser" is then a plain fetch of the consent page, which approves at once);
 *   - the vendors' hosted MCP servers: OpenArt's is in mcp.json but off, and so is Higgsfield's (which is the user's
 *     own server, not a sign-in of Cascade's: it gets no line). OpenArt's button ("MCP Servers") is not pressed for a
 *     sign-in, which would open the real vendor's page. Its sign-in is test/mcp-accounts.test.ts (the real McpManager
 *     against the stand-in).
 *
 *   1. Accounts sits under Models & Providers, between Providers and Default Models; Settings search finds it
 *   2. at start every line says what it is, read without a sign-in page opening: Higgsfield CLI signed in (account,
 *      plan, credits, and the unfinished job on it) and Higgsfield has that one line only, OpenArt MCP off, OpenArt
 *      CLI and Tripo signed out; "MCP Servers" opens MCP Servers
 *   3. OpenArt CLI: Sign in runs `openart login`, the line waits and links the page the CLI printed, the "browser"
 *      approves, the line names the account
 *   4. Higgsfield CLI: Switch account asks first (an unfinished job); declined, nothing runs; confirmed, it signs out
 *      and runs `higgsfield auth login`; Cancel ends the login process and leaves the line signed out
 *   5. Higgsfield CLI: Sign in as another account, then Sign out (asks first): `auth logout`, the line signed out
 *   5b. Higgsfield CLI: an account that has to choose a workspace reads as signed in and offers its workspaces;
 *      Use workspace runs `workspace set` and the line names the account
 *   6. Tripo: Sign in (OAuth; prompt=consent, for offline_access), Switch account (prompt=login consent), Sign out
 *   7. after a restart, quitting as a user does: every line as it was left, no sign-in page asked for, no login run
 *   8. no console errors or page errors
 *
 *   npx electron-vite build --outDir _verify-build   (or npm run build; pass the folder with package.json + main)
 *   node scripts/accounts-verify.mjs [--app <dir>] [--out ../tasks/screenshots] [--port 9348]
 *
 * Output: <out>/<timestamp>-accounts/*.png and report.json. Exit 1 if a check fails or an error was logged; exit 2
 * when there is no build or no C# compiler.
 */
import { execFileSync } from "node:child_process";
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
const { startTripoStandin } = await import(pathToFileURL(path.join(appDir, "test", "fixtures", "tripo-standin.mjs")).href);

const arg = (f, d) => {
  const i = process.argv.indexOf(f);
  return i >= 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", "9348"));
const launchDir = path.resolve(appDir, arg("--app", "."));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.resolve(appDir, arg("--out", "../tasks/screenshots"), `${stamp}-accounts`);
const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: build the app first (or pass --app).`);
  process.exit(2);
}
const csc = path.join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
if (!fs.existsSync(csc)) {
  console.error(`No C# compiler at ${csc}: the CLI stand-ins are compiled with it.`);
  process.exit(2);
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-accounts-profile-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-accounts-scratch-"));
fs.mkdirSync(outDir, { recursive: true });

const checks = [];
const problems = [];
const shots = [];
const processOutput = [];
function check(id, name, ok, detail = "") {
  checks.push({ id, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  (${id}) ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = async (cond, ms = 20_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(150)) if (await cond()) return true;
  return false;
};

/* ---------- the CLI stand-ins: one .exe, a folder each (each keeps its own sign-in) ---------- */
const built = path.join(scratch, "fake-account-cli.exe");
execFileSync(csc, ["/nologo", "/target:exe", `/out:${built}`, path.join(appDir, "test", "fixtures", "fake-account-cli.cs")], { stdio: "pipe" });
function cli(name, signedInAs) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir);
  const exe = path.join(dir, `${name}.exe`);
  fs.copyFileSync(built, exe);
  if (signedInAs) fs.writeFileSync(path.join(dir, "signed-in.txt"), signedInAs);
  return {
    exe,
    calls: () => (fs.existsSync(path.join(dir, "calls.log")) ? fs.readFileSync(path.join(dir, "calls.log"), "utf8").split(/\r?\n/).filter(Boolean) : []),
    signedIn: () => (fs.existsSync(path.join(dir, "signed-in.txt")) ? fs.readFileSync(path.join(dir, "signed-in.txt"), "utf8").trim() : null),
    approve: (email) => fs.writeFileSync(path.join(dir, "approve.txt"), email),
    /** The next account belongs to a workspace and has none chosen (as the user's did, 2026-12-08). */
    needWorkspace: () => fs.writeFileSync(path.join(dir, "needs-workspace.txt"), "yes"),
    /** Login processes of this stand-in still running. */
    running: () => {
      try {
        return execFileSync("tasklist", ["/FI", `IMAGENAME eq ${name}.exe`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).split(/\r?\n/).filter((l) => l.includes(`${name}.exe`)).length;
      } catch {
        return -1;
      }
    },
  };
}
const higgs = cli("higgsfield", "maker@studio.test");
const openart = cli("openart", null);
const logins = (c) => c.calls().filter((l) => /(^| )login( |$)/.test(l));
const tripo = await startTripoStandin({});

/* ---------- the profile: both CLIs set by path, both vendors' MCP servers off, one unfinished Higgsfield job ---------- */
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ higgsfieldCliBinary: higgs.exe, openartCliBinary: openart.exe }));
fs.writeFileSync(
  path.join(userData, "mcp.json"),
  JSON.stringify({ mcpServers: { openart: { url: "https://mcp.openart.ai/mcp", disabled: true }, higgsfield: { url: "https://mcp.higgsfield.ai/mcp", disabled: true } } }, null, 2)
);
fs.writeFileSync(
  path.join(userData, "jobs.json"),
  JSON.stringify([{ id: "job-accounts-verify", productionId: "prod-accounts-verify", kind: "frameNode", state: "interrupted", label: "Generating an image (node graph)", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), error: "Cascade closed before the provider accepted this job.", provider: "higgsfield-cli" }])
);

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port), CASCADE_TRIPO_MCP_URL: tripo.url };
  delete env.ELECTRON_RUN_AS_NODE;
  const offline = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
  const child = spawnCascade(electronPath, [offline, launchDir], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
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
  try {
    await page.evaluate(() => window.close());
  } catch {
    /* already gone */
  }
  const how = await Promise.race([exited, sleep(10_000).then(() => "timeout")]);
  try {
    await browser.close();
  } catch {
    /* ignore */
  }
  if (how === "timeout") {
    problems.push("the app did not exit when its window was closed; it was killed");
    child.kill();
    await exited;
  }
}
async function shot(page, name, locator) {
  const file = path.join(outDir, `${name}.png`);
  await (locator ?? page).screenshot({ path: file });
  shots.push(file);
}
async function openSettings(page) {
  if (!(await page.locator(".settings-modal").count())) {
    const settingsButton = page.locator(".sidebar-footer button", { hasText: "Settings" });
    if (!(await settingsButton.isVisible())) await page.getByRole("tab", { name: "Chat" }).first().click();
    await settingsButton.click({ timeout: 5000 });
  }
  await page.locator(".settings-modal").waitFor({ timeout: 10_000 });
}
async function openSection(page, title) {
  const button = () => page.locator(".settings-rail-scroll button").filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) });
  if (!(await button().count())) for (const heading of await page.locator('.settings-rail-heading[aria-expanded="false"]').all()) await heading.click();
  await button().first().click({ timeout: 5000 });
  await sleep(300);
}
const line = (page, id) => page.locator(`[data-testid="account-line-${id}"]`);
const lineState = (page, id) => line(page, id).evaluate((el) => [...el.classList].find((c) => c !== "account-line" && c !== "warn") ?? "");
const lineText = async (page, id) => ((await line(page, id).textContent()) ?? "").replace(/\s+/g, " ").trim();
const statusText = async (page, id) => ((await line(page, id).locator(".account-status").textContent()) ?? "").trim();
const buttons = (page, id) => line(page, id).locator(".account-actions button").allTextContents();
const press = (page, id, name) => line(page, id).locator(".account-actions button", { hasText: new RegExp(`^${name}$`) }).click({ timeout: 5000 });
const waitState = (page, id, state, ms = 30_000) => within(async () => (await lineState(page, id).catch(() => "")) === state, ms);
/** Settings → Accounts, every line read (none still "Checking…"). */
async function openAccounts(page) {
  await openSettings(page);
  await openSection(page, "Accounts");
  return within(async () => (await page.locator(".account-line").count()) === IDS.length && (await page.locator(".account-line.checking").count()) === 0, 45_000);
}
const confirmBox = (page) => page.locator('.confirm-layer [role="alertdialog"]');
const IDS = ["higgsfield-cli", "openart-mcp", "openart-cli", "tripo-app"];
const allLines = async (page) => Object.fromEntries(await Promise.all(IDS.map(async (id) => [id, `${await lineState(page, id).catch(() => "?")}: ${await lineText(page, id).catch(() => "?")}`])));

let run;
let before = null;
try {
  run = await launch();
  let { page } = run;

  /* ---------- 1. where it is ---------- */
  const read = await openAccounts(page);
  const rail = await page.evaluate(() =>
    [...document.querySelectorAll(".settings-rail-group")].map((g) => ({
      heading: (g.querySelector(".settings-rail-heading")?.textContent ?? "").trim(),
      items: [...g.querySelectorAll(".settings-rail-item")].map((b) => (b.textContent ?? "").trim()),
    }))
  );
  const models = rail.find((g) => g.items.includes("Accounts"));
  const at = models ? models.items.indexOf("Accounts") : -1;
  const search = page.locator('.settings-search input[type="search"]');
  const found = {};
  for (const q of ["sign out", "switch account", "tripo"]) {
    await search.fill(q);
    await sleep(300);
    found[q] = ((await page.locator(".settings-rail-item").first().textContent()) ?? "").trim();
  }
  await search.fill("");
  await openSection(page, "Accounts");
  check(
    "1",
    "Accounts sits under Models & Providers, between Providers and Default Models, and Settings search puts it first for \"sign out\", \"switch account\" and \"tripo\"",
    !!models && /Models/.test(models.heading) && models.items[at - 1] === "Providers" && models.items[at + 1] === "Default Models" && Object.values(found).every((t) => t === "Accounts"),
    `${models?.heading}: ${models?.items.join(" | ")}; search ${JSON.stringify(found)}`
  );

  /* ---------- 2. every line at start ---------- */
  const start = await allLines(page);
  const startButtons = Object.fromEntries(await Promise.all(IDS.map(async (id) => [id, (await buttons(page, id)).join("+")])));
  const shown = await page.locator(".account-line").evaluateAll((els) => els.map((el) => (el.getAttribute("data-testid") ?? "").replace("account-line-", "")));
  await shot(page, "01-accounts-dark", page.locator(".settings-modal"));
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await sleep(300);
  await shot(page, "02-accounts-light", page.locator(".settings-modal"));
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  const noLoginAtStart = logins(higgs).length === 0 && logins(openart).length === 0 && tripo.state.authorizations.length === 0;
  await press(page, "openart-mcp", "MCP Servers");
  const mcpOpened = await within(async () => /MCP Servers/.test((await page.locator(".settings-rail-item.active").textContent()) ?? ""), 5000);
  await openSection(page, "Accounts");
  await within(async () => (await page.locator(".account-line.checking").count()) === 0, 30_000);
  check(
    "2",
    "at start every line says what it is, read without any sign-in: Higgsfield CLI signed in (account, plan, credits, its unfinished job) and no line for the Higgsfield server in the MCP list, OpenArt MCP off (MCP Servers, which opens that section), OpenArt CLI and Tripo signed out (Sign in)",
    read &&
      shown.join(",") === IDS.join(",") &&
      start["higgsfield-cli"].startsWith("signed-in: ") && start["higgsfield-cli"].includes("Signed in as maker@studio.test · pro · 1,234 credits") && start["higgsfield-cli"].includes("1 job on this account is not finished yet.") &&
      start["openart-mcp"].startsWith("unavailable") && startButtons["openart-mcp"] === "MCP Servers" &&
      start["openart-cli"].startsWith("signed-out") && startButtons["openart-cli"] === "Sign in" &&
      start["tripo-app"].startsWith("signed-out") && startButtons["tripo-app"] === "Sign in" &&
      startButtons["higgsfield-cli"] === "Switch account+Sign out" && noLoginAtStart && mcpOpened,
    `lines ${shown.join(", ")}; ${JSON.stringify(start)}; buttons ${JSON.stringify(startButtons)}; no login at start ${noLoginAtStart}; MCP Servers opened ${mcpOpened}`
  );

  /* ---------- 3. OpenArt CLI: sign in ---------- */
  await press(page, "openart-cli", "Sign in");
  const waiting = await waitState(page, "openart-cli", "signing-in", 15_000);
  const linkShown = await within(async () => (await line(page, "openart-cli").getByRole("link", { name: "Open the sign-in page" }).count()) === 1, 10_000);
  const href = linkShown ? await line(page, "openart-cli").getByRole("link", { name: "Open the sign-in page" }).getAttribute("href") : null;
  const waitingText = await statusText(page, "openart-cli");
  const waitingButtons = (await buttons(page, "openart-cli")).join("+");
  await shot(page, "03-openart-cli-waiting", line(page, "openart-cli"));
  openart.approve("second@studio.test");
  const openartIn = await waitState(page, "openart-cli", "signed-in");
  const openartText = await statusText(page, "openart-cli");
  check(
    "3",
    "OpenArt CLI: Sign in runs `openart login`; the line waits (\"Waiting for the browser…\", Cancel) and links the page the CLI printed; approved in the \"browser\", it names the account",
    waiting && waitingText === "Waiting for the browser…" && waitingButtons === "Cancel" && /^https:\/\/login\.example\.invalid\/authorize\?/.test(href ?? "") && logins(openart).at(-1) === "login" && openartIn && openartText.startsWith("Signed in as second@studio.test"),
    `waiting ${waiting} "${waitingText}" [${waitingButtons}]; link ${href}; calls ${openart.calls().join(", ")}; then "${openartText}"`
  );

  /* ---------- 4. Higgsfield CLI: switch account, asked first; then cancelled ---------- */
  await press(page, "higgsfield-cli", "Switch account");
  const asked = await within(async () => (await confirmBox(page).count()) === 1, 5000);
  const askedTitle = asked ? ((await confirmBox(page).getAttribute("aria-label")) ?? "") : "";
  const askedBody = asked ? ((await confirmBox(page).textContent()) ?? "").replace(/\s+/g, " ") : "";
  await shot(page, "04-switch-asks-first");
  await confirmBox(page).getByRole("button", { name: "Cancel" }).click();
  await sleep(800);
  const declinedNothing = !higgs.calls().some((l) => /logout|login/.test(l)) && (await lineState(page, "higgsfield-cli")) === "signed-in";
  await press(page, "higgsfield-cli", "Switch account");
  await confirmBox(page).getByRole("button", { name: "Switch account" }).click();
  const switching = await waitState(page, "higgsfield-cli", "signing-in", 15_000);
  const switchingText = await lineText(page, "higgsfield-cli");
  const order = higgs.calls().filter((l) => /logout|login/.test(l));
  const loginRunning = await within(async () => higgs.running() >= 1, 5000);
  await shot(page, "05-higgsfield-switching", page.locator(".settings-modal"));
  await press(page, "higgsfield-cli", "Cancel");
  const cancelledOut = await waitState(page, "higgsfield-cli", "signed-out", 15_000);
  const loginEnded = await within(async () => higgs.running() === 0, 10_000);
  const cancelledText = await lineText(page, "higgsfield-cli");
  check(
    "4",
    "Higgsfield CLI: Switch account asks first (its unfinished job); declined, nothing runs; confirmed, `auth logout` then `auth login`, the line says it is switching and how to pick the other account; Cancel ends the login process and the line is signed out",
    asked && askedTitle === "Switch the Higgsfield account (Media generation)?" && /1 job started on this account has not finished/.test(askedBody) && declinedNothing &&
      switching && /Switching account: waiting for the browser…/.test(switchingText) && /sign out on higgsfield\.ai first/.test(switchingText) &&
      JSON.stringify(order) === JSON.stringify(["auth logout", "auth login"]) && loginRunning && cancelledOut && loginEnded && higgs.signedIn() === null,
    `asked "${askedTitle}" / "${askedBody.slice(0, 160)}"; declined ran nothing ${declinedNothing}; switching "${switchingText.slice(0, 220)}"; order ${JSON.stringify(order)}; login ran ${loginRunning}, ended ${loginEnded}; after Cancel "${cancelledText}"`
  );

  /* ---------- 5. Higgsfield CLI: another account, then sign out ---------- */
  await press(page, "higgsfield-cli", "Sign in");
  // The login is running once its page is linked (the stand-in clears approve.txt as it starts).
  await within(async () => (await line(page, "higgsfield-cli").getByRole("link", { name: "Open the sign-in page" }).count()) === 1, 15_000);
  higgs.approve("other@studio.test");
  const otherIn = await waitState(page, "higgsfield-cli", "signed-in");
  const otherText = await statusText(page, "higgsfield-cli");
  await press(page, "higgsfield-cli", "Sign out");
  const askedOut = await within(async () => (await confirmBox(page).count()) === 1, 5000);
  const askedOutTitle = askedOut ? ((await confirmBox(page).getAttribute("aria-label")) ?? "") : "";
  await confirmBox(page).getByRole("button", { name: "Sign out" }).click();
  const higgsOut = await waitState(page, "higgsfield-cli", "signed-out");
  const higgsOutButtons = (await buttons(page, "higgsfield-cli")).join("+");
  check(
    "5",
    "Higgsfield CLI: signed in as another account, it names that one; Sign out asks first, then runs `auth logout` and the line is signed out with Sign in",
    otherIn && otherText.startsWith("Signed in as other@studio.test") && askedOut && askedOutTitle === "Sign out of Higgsfield (Media generation)?" && higgsOut && higgsOutButtons === "Sign in" && higgs.calls().filter((l) => l === "auth logout").length === 2 && higgs.signedIn() === null,
    `"${otherText}"; asked "${askedOutTitle}"; then ${higgsOut} [${higgsOutButtons}]; calls ${higgs.calls().filter((l) => /log/.test(l)).join(", ")}`
  );

  /* ---------- 5b. Higgsfield CLI: an account that has to choose a workspace (found live, 2026-12-08) ---------- */
  higgs.needWorkspace();
  await press(page, "higgsfield-cli", "Sign in");
  await within(async () => (await line(page, "higgsfield-cli").getByRole("link", { name: "Open the sign-in page" }).count()) === 1, 15_000);
  higgs.approve("team@studio.test");
  const teamIn = await waitState(page, "higgsfield-cli", "signed-in");
  const teamText = await lineText(page, "higgsfield-cli");
  const picker = line(page, "higgsfield-cli").locator('select[aria-label="Workspace"]');
  const offered = (await picker.count()) ? await picker.locator("option").allTextContents() : [];
  await shot(page, "05b-higgsfield-choose-workspace", line(page, "higgsfield-cli"));
  await line(page, "higgsfield-cli").getByRole("button", { name: "Use workspace" }).click();
  const chosen = await within(async () => (await statusText(page, "higgsfield-cli")).startsWith("Signed in as team@studio.test"), 30_000);
  const chosenText = await statusText(page, "higgsfield-cli");
  check(
    "5b",
    "Higgsfield CLI: an account that has to choose a workspace (account status refused, workspace_membership_required) reads as signed in, says why it cannot generate yet and offers the account's workspaces; Use workspace runs `workspace set` and the line names the account",
    teamIn && /Signed in · choose a workspace/.test(teamText) && /none is chosen yet/.test(teamText) && JSON.stringify(offered) === JSON.stringify(["Workspace ws-verif · ultra · 3,050 credits"]) &&
      higgs.calls().includes("workspace set ws-verify-1 --no-color") && chosen && chosenText.startsWith("Signed in as team@studio.test · pro · 1,234 credits") && (await picker.count()) === 0,
    `"${teamText.slice(0, 200)}"; offered ${JSON.stringify(offered)}; then "${chosenText}"; calls ${higgs.calls().filter((l) => /workspace/.test(l)).join(", ")}`
  );

  /* ---------- 6. Tripo: sign in, switch, sign out ---------- */
  await press(page, "tripo-app", "Sign in");
  const tripoIn = await waitState(page, "tripo-app", "signed-in");
  const firstAuth = tripo.state.authorizations.at(-1) ?? {};
  const tripoInText = await statusText(page, "tripo-app");
  await press(page, "tripo-app", "Switch account");
  const switched = await within(async () => tripo.state.authorizations.length === 2 && (await lineState(page, "tripo-app")) === "signed-in", 30_000);
  const secondAuth = tripo.state.authorizations.at(-1) ?? {};
  await shot(page, "06-tripo-signed-in", page.locator(".settings-modal"));
  await press(page, "tripo-app", "Sign out");
  const tripoOut = await waitState(page, "tripo-app", "signed-out");
  check(
    "6",
    "Tripo: Sign in signs in with OAuth (PKCE, a state; prompt=consent, as offline_access needs); Switch account asks Tripo's page to sign in again beside it (prompt=login consent); Sign out leaves it signed out",
    tripoIn && tripoInText.startsWith("Signed in") && firstAuth.code_challenge_method === "S256" && (firstAuth.state ?? "").length >= 8 && firstAuth.prompt === "consent" && switched && secondAuth.prompt === "login consent" && tripoOut,
    `in ${tripoIn} "${tripoInText}"; first prompt ${firstAuth.prompt}; switched ${switched}, second prompt ${secondAuth.prompt}; out ${tripoOut}; authorizations ${tripo.state.authorizations.length}`
  );

  before = { lines: await allLines(page), authorizations: tripo.state.authorizations.length, logins: logins(higgs).length + logins(openart).length };
  await quit(run);
  run = null;

  /* ---------- 7. a restart ---------- */
  run = await launch();
  page = run.page;
  const reread = await openAccounts(page);
  await sleep(2000);
  const after = await allLines(page);
  await shot(page, "07-after-restart", page.locator(".settings-modal"));
  const same = IDS.every((id) => after[id] === before.lines[id]);
  check(
    "7",
    "after a restart every line is as it was left (both CLIs signed in, Higgsfield's with its workspace; Tripo signed out), with no sign-in page asked for and no login run",
    reread && same && tripo.state.authorizations.length === before.authorizations && logins(higgs).length + logins(openart).length === before.logins,
    `${JSON.stringify(after)}${same ? "" : ` (before: ${JSON.stringify(before.lines)})`}; authorizations ${before.authorizations} -> ${tripo.state.authorizations.length}`
  );
} catch (e) {
  check("run", "the run finished", false, e instanceof Error ? (e.stack ?? e.message) : String(e));
} finally {
  if (run) await quit(run);
  await tripo.close();
}

check("8", "no console errors or page errors in the whole run", problems.length === 0, problems.slice(0, 5).join(" | "));
const mainLog = [userData, path.join(userData, "logs")].map((d) => path.join(d, "main.log")).find((f) => fs.existsSync(f));
const report = {
  at: new Date().toISOString(),
  app: launchDir,
  checks,
  problems,
  shots,
  calls: { higgsfield: higgs.calls(), openart: openart.calls() },
  tripoAuthorizations: tripo.state.authorizations.map((a) => ({ prompt: a.prompt ?? null, method: a.code_challenge_method, state: (a.state ?? "").length })),
  mainLog: mainLog ? fs.readFileSync(mainLog, "utf8").split("\n").filter((l) => /account|tripo|mcp|cli|error/i.test(l)).slice(-80) : [],
};
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
for (const p of problems) console.log(`PROBLEM  ${p}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed${problems.length ? `, ${problems.length} problems logged` : ""}. Report: ${path.join(outDir, "report.json")}`);
fs.rmSync(scratch, { recursive: true, force: true });
fs.rmSync(userData, { recursive: true, force: true });
process.exit(failed || problems.length ? 1 : 0);

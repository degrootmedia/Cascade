/**
 * Built-app check: a Cascade that names another Forma than the one a computer has fetches it by itself at a start
 * (tasks/todo.md, "The programs that come with Cascade are updated and tried from Publisher").
 *
 * Launches the BUILT app with a throwaway profile on which an earlier Cascade set up an older Forma. That older
 * Forma is really fetched from npm with Cascade's own Node (needs the internet), as "Set up Forma" would have.
 *
 *   npm run build   (or a side build: --app _verify-build)       npm run fetch:tools   (once: Cascade's Node)
 *   node scripts/forma-follow-verify.mjs [--app _verify-build] [--from 0.4.4] [--port 9351]
 *
 * Checks:
 *   1. the profile starts with the older Forma, set up by Cascade (its entry in the MCP list starts it);
 *   2. after a start, main.log says the Forma this Cascade names is in its place, and names no failure;
 *   3. the folder holds that version whole: npm's record has the fingerprint of app/forma.lock.json;
 *   4. Chat's Forma is running from that folder (one process: the older one was stopped);
 *   5. a second start fetches nothing.
 *
 * Exit 1 on any failed check.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnCascade } from "./lib/launch.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const arg = (flag, otherwise) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : otherwise;
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const port = Number(arg("--port", "9351"));
const older = arg("--from", "0.4.4");
const launchDir = path.resolve(appDir, arg("--app", "."));
const named = JSON.parse(fs.readFileSync(path.join(appDir, "forma.lock.json"), "utf8"));
const node = path.join(appDir, "resources", "node", "node.exe");
const npm = path.join(appDir, "resources", "node", "node_modules", "npm", "bin", "npm-cli.js");

const mainEntry = path.join(launchDir, JSON.parse(fs.readFileSync(path.join(launchDir, "package.json"), "utf8")).main ?? "");
if (!fs.existsSync(mainEntry)) {
  console.error(`No build found at ${mainEntry}: run \`npm run build\` in app/ first (or pass --app).`);
  process.exit(2);
}
if (!fs.existsSync(node) || !fs.existsSync(npm)) {
  console.error("Cascade's own Node is not in app/resources: run `npm run fetch:tools` first.");
  process.exit(2);
}
if (older === named.version) {
  console.error(`--from must be another version than the one this Cascade names (${named.version}).`);
  process.exit(2);
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-forma-follow-"));
const dir = path.join(userData, "forma-3d");
const entry = path.join(dir, "node_modules", named.package, "bin", "forma-mcp.mjs");
const logFile = path.join(userData, "main.log");
const results = [];
const check = (id, what, ok, detail = "") => {
  results.push({ id, what, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}. ${what}${detail ? ` (${detail})` : ""}`);
};
const version = () => JSON.parse(fs.readFileSync(path.join(dir, "node_modules", named.package, "package.json"), "utf8")).version;
const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "");
const formaLines = () => log().split(/\r?\n/).filter((line) => line.includes("forma:"));
/** The processes that run Forma from this profile's folder. */
function formaProcesses() {
  const ask = `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(userData)}*forma-mcp.mjs*' } | ForEach-Object { $_.ProcessId }`;
  const said = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ask], { encoding: "utf8", windowsHide: true });
  return said.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

async function launch() {
  const env = { ...process.env, CASCADE_USER_DATA: userData, CASCADE_DEBUG_PORT: String(port) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnCascade(require("electron"), [launchDir], { cwd: appDir, env, stdio: "ignore" });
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
  return { child, browser, page };
}

/** Quit like a user. */
async function quit(run) {
  const exited = new Promise((done) => run.child.once("exit", () => done("exited")));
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
  if (how === "timeout") run.child.kill();
  return how;
}

let run = null;
try {
  // An earlier Cascade's "Set up Forma": the older version, fetched by Cascade's own Node, and named in the MCP list.
  fs.mkdirSync(dir, { recursive: true });
  const fetched = spawnSync(node, [npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", "--prefix", dir, `${named.package}@${older}`], { cwd: dir, encoding: "utf8", windowsHide: true });
  if (fetched.status !== 0) throw new Error(`Forma ${older} could not be fetched from npm: ${(fetched.stderr || fetched.stdout).trim().slice(-300)}`);
  fs.writeFileSync(path.join(dir, "cascade-forma.json"), JSON.stringify({ version: older }));
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ mcpServers: { forma: { command: node, args: [entry] } } }, null, 2));
  check("1", `the profile starts with Forma ${older}, set up by Cascade`, version() === older && fs.existsSync(entry));

  run = await launch();
  const said = (line) => line.includes(`forma: now ${named.version}, the version this Cascade names`);
  for (let i = 0; i < 360 && !formaLines().some((line) => said(line) || line.includes("could not")); i++) await sleep(500);
  const lines = formaLines();
  check("2", `main.log says Forma ${named.version} is in its place, and names no failure`, lines.some(said) && !lines.some((line) => line.includes("could not")), lines.join(" | ") || "no line about Forma");

  const record = JSON.parse(fs.readFileSync(path.join(dir, "node_modules", ".package-lock.json"), "utf8")).packages?.[`node_modules/${named.package}`];
  const done = JSON.parse(fs.readFileSync(path.join(dir, "cascade-forma.json"), "utf8"));
  check("3", `the folder holds Forma ${named.version} whole, with the fingerprint the list names`, version() === named.version && done.version === named.version && record?.integrity === named.integrity, `${version()}, ${record?.integrity === named.integrity ? "the list's fingerprint" : "another fingerprint"}`);

  await sleep(1500);
  const running = formaProcesses();
  check("4", "Chat's Forma is running from that folder, and the older one was stopped", running.length === 1, `${running.length} process${running.length === 1 ? "" : "es"}`);

  const how = await quit(run);
  run = null;
  if (how === "timeout") console.log("(the app did not exit when its window was closed; it was killed)");
  await sleep(1500);
  const before = formaLines().length;
  run = await launch();
  await sleep(15_000);
  check("5", "a second start fetches nothing", formaLines().length === before && version() === named.version, `${formaLines().length - before} new lines about Forma`);
} catch (fault) {
  check("-", "the check ran to its end", false, fault instanceof Error ? fault.message : String(fault));
} finally {
  if (run) await quit(run);
  await sleep(1000);
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

const failed = results.filter((result) => !result.ok);
console.log(failed.length ? `${failed.length} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

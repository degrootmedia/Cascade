/**
 * Proof that a test command leaves the desktop alone. Runs the command while a watcher records which window is
 * in front and every top-level window that appears, then says whether anything the command started showed a
 * window, took the keyboard, or was left running.
 *
 *   node scripts/focus-audit.mjs -- npm test
 *   node scripts/focus-audit.mjs -- node scripts/ui-verify.mjs
 *   node scripts/focus-audit.mjs --self-test      (the watcher sees a window that IS shown; nothing takes focus)
 *   node scripts/focus-audit.mjs --out <folder> --label <name> -- <command ...>
 *
 * Output: <out>/<stamp>-focus-audit[-label]/events.jsonl (everything seen), report.json, and the verdict on
 * the console. Exit code: the command's own; 3 when the command passed but touched the desktop or left a
 * Cascade running. Windows only (it listens with SetWinEventHook; see lib/focus-watch.ps1).
 *
 * What counts as the command's: a process that started during the run and was started by the command, or is
 * an Electron or a Cascade. The person's own windows are counted by program name only, never by title.
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const own = split >= 0 ? argv.slice(0, split) : argv;
const command = split >= 0 ? argv.slice(split + 1) : [];
const opt = (name, fallback) => (own.includes(name) ? own[own.indexOf(name) + 1] : fallback);
const selfTest = own.includes("--self-test");
if (process.platform !== "win32") {
  console.error("focus-audit listens to the Windows desktop; it has nothing to listen to here.");
  process.exit(2);
}
if (!selfTest && !command.length) {
  console.error("Say what to run: node scripts/focus-audit.mjs -- <command ...>   (or --self-test)");
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const label = opt("--label", selfTest ? "self-test" : "");
const outDir = path.resolve(here, "..", opt("--out", "../tasks/screenshots"), `${stamp}-focus-audit${label ? `-${label}` : ""}`);
fs.mkdirSync(outDir, { recursive: true });
const eventsFile = path.join(outDir, "events.jsonl");
const stopFile = path.join(outDir, "stop");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every Electron and Cascade running now: [pid, name]. */
function cascades() {
  const out = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true }).stdout ?? "";
  return out
    .split(/\r?\n/)
    .map((l) => /^"([^"]+)","(\d+)"/.exec(l))
    .filter((m) => m && /^(electron|cascade)\.exe$/i.test(m[1]))
    .map((m) => [Number(m[2]), m[1]]);
}

const readEvents = () =>
  fs.existsSync(eventsFile)
    ? fs.readFileSync(eventsFile, "utf8").split("\n").filter(Boolean).flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      })
    : [];

/* ---------- the watcher ---------- */
const watcher = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "lib", "focus-watch.ps1"), "-Out", eventsFile, "-Stop", stopFile], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
let watcherErr = "";
watcher.stderr.on("data", (d) => (watcherErr += d));
const watcherExit = new Promise((r) => watcher.once("exit", r));
for (let i = 0; i < 100 && !readEvents().some((e) => e.event === "hooked"); i++) {
  if (watcher.exitCode !== null) break;
  await sleep(200);
}
if (!readEvents().some((e) => e.event === "hooked")) {
  console.error(`The desktop watcher did not start.\n${watcherErr}`);
  watcher.kill();
  process.exit(2);
}

/* ---------- the command ---------- */
const before = new Set(cascades().map(([pid]) => pid));
const started = Date.now();
// The self-test shows a 60 x 60 window far off the screen, without activating it, for a second and a half:
// a window that is really shown and that nobody sees. The watcher must report it.
const SELF = `Add-Type -WarningAction SilentlyContinue -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class Quiet : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }'; $f = New-Object Quiet; $f.Text = 'focus-audit self-test'; $f.FormBorderStyle = 'None'; $f.ShowInTaskbar = $false; $f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(-30000, -30000); $f.Size = New-Object System.Drawing.Size(60, 60); $f.Show(); $until = (Get-Date).AddMilliseconds(1500); while ((Get-Date) -lt $until) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50 }; $f.Close()`;
const child = selfTest
  ? spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SELF], { windowsHide: true, stdio: "inherit" })
  : // Through cmd so that npm, npx and the like are found as they are in a terminal.
    spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(" ")], { cwd: process.cwd(), stdio: "inherit", windowsVerbatimArguments: true });
const root = child.pid;
const code = await new Promise((r) => child.once("exit", (c, signal) => r(c ?? (signal ? 1 : 0))));
const seconds = Math.round((Date.now() - started) / 1000);

/* ---------- what was left running ---------- */
let left = [];
for (let i = 0; i < 20; i++) {
  left = cascades().filter(([pid]) => !before.has(pid));
  if (!left.length) break;
  await sleep(500);
}

await sleep(700); // one more look by the watcher
fs.writeFileSync(stopFile, "");
await Promise.race([watcherExit, sleep(5000)]);
if (watcher.exitCode === null) watcher.kill();
fs.rmSync(stopFile, { force: true });

/* ---------- the verdict ---------- */
const events = readEvents();
// Started by the command: the command itself, or anything below it (this script is above them all).
const isOurs = (e) => e.old === false && (e.pid === root || (e.startedBy ?? []).includes(process.pid) || /^(electron|cascade)$/i.test(e.process ?? ""));
const onDesktop = (e) => e.visible && !e.cloaked && e.rect?.[2] > 0 && e.rect?.[3] > 0;
const windows = events.filter((e) => e.event === "show" || e.event === "visible");
const foregrounds = events.filter((e) => e.event === "foreground");
const shown = windows.filter((e) => isOurs(e) && onDesktop(e));
const tookFocus = foregrounds.filter(isOurs);
const count = (list) => Object.entries(list.reduce((m, e) => ((m[e.process] = (m[e.process] ?? 0) + 1), m), {})).map(([name, n]) => `${name} x${n}`).join(", ") || "none";
const uniqueWindows = (list) => [...new Map(list.map((e) => [e.hwnd, e])).values()];

const report = {
  command: selfTest ? "(self-test: a window shown off the screen without activation)" : command.join(" "),
  seconds,
  exitCode: code,
  watched: { events: events.length, foregroundChanges: Math.max(0, foregrounds.length - 1), windowsSeenAppearing: uniqueWindows(windows).length },
  foregroundByProgram: count(foregrounds.slice(1)),
  fromTheCommand: {
    windowsShown: uniqueWindows(shown).map((e) => ({ process: e.process, pid: e.pid, class: e.class, title: e.title, rect: e.rect, toolWindow: e.toolWindow, noActivate: e.noActivate })),
    tookTheForeground: tookFocus.map((e) => ({ t: e.t, process: e.process, pid: e.pid, class: e.class, title: e.title })),
    leftRunning: left.map(([pid, name]) => ({ pid, name })),
  },
  // Programs that started during the run and showed a window, but were not started by the command: the person's own.
  otherNewWindows: count(uniqueWindows(windows.filter((e) => e.old === false && !isOurs(e) && onDesktop(e)))),
  events: eventsFile,
};
const clean = !report.fromTheCommand.windowsShown.length && !report.fromTheCommand.tookTheForeground.length && !report.fromTheCommand.leftRunning.length;
report.verdict = selfTest ? (report.fromTheCommand.windowsShown.length ? "the watcher saw the window" : "THE WATCHER MISSED THE WINDOW") : clean ? "clean" : "TOUCHED THE DESKTOP";
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));

console.log(`\n== focus audit: ${report.command} (${seconds} s, exit ${code}) ==`);
console.log(`watched: ${report.watched.foregroundChanges} foreground change(s) on the desktop [${report.foregroundByProgram}], ${report.watched.windowsSeenAppearing} window(s) seen appearing`);
console.log(`from the command: ${report.fromTheCommand.windowsShown.length} window(s) shown, ${report.fromTheCommand.tookTheForeground.length} time(s) in the foreground, ${report.fromTheCommand.leftRunning.length} Cascade process(es) left running`);
for (const w of report.fromTheCommand.windowsShown) console.log(`  shown: ${w.process} (pid ${w.pid}) ${w.class} "${w.title}" at ${w.rect.join(",")}`);
for (const f of report.fromTheCommand.tookTheForeground) console.log(`  foreground: ${f.t} ${f.process} (pid ${f.pid}) ${f.class} "${f.title}"`);
for (const p of report.fromTheCommand.leftRunning) console.log(`  left running: ${p.name} (pid ${p.pid})`);
console.log(`verdict: ${report.verdict}`);
console.log(`report: ${path.join(outDir, "report.json")}`);

if (selfTest) process.exit(report.fromTheCommand.windowsShown.length === 1 && !report.fromTheCommand.tookTheForeground.length ? 0 : 1);
process.exit(code !== 0 ? code : clean ? 0 : 3);

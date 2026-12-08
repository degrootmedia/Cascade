/**
 * The CLI sign-in runner (Settings → Accounts, 2026-12-08), against a real child process standing in for
 * `higgsfield auth login`: it prints its sign-in page, then waits for the browser. The page is reported once and whole
 * (also when it arrives in two pieces), Cancel ends the process (it holds the loopback port), and a time limit ends it
 * too. Spawned shell-free, as every CLI run.
 */
import { describe, expect, it } from "vitest";
import { startCliSignIn } from "../src/main/providers/api.js";

const node = process.execPath;
/** A login that prints its page, maybe in two writes, then waits `waitMs` and exits with `code`. */
const login = (opts: { split?: boolean; waitMs?: number; code?: number } = {}): string[] => [
  "-e",
  `
  const url = "https://higgsfield.ai/oauth/authorize?client_id=cli&state=abc123";
  process.stdout.write("Opening browser...\\n");
  ${opts.split ? `process.stdout.write("If browser does not open, visit: " + url.slice(0, 30)); setTimeout(() => process.stdout.write(url.slice(30) + "\\n"), 150);` : `process.stdout.write("If browser does not open, visit: " + url + "\\n");`}
  setTimeout(() => { console.log("Logged in."); process.exit(${opts.code ?? 0}); }, ${opts.waitMs ?? 400});
  `,
];
const PAGE = "https://higgsfield.ai/oauth/authorize?client_id=cli&state=abc123";

describe("a CLI's browser sign-in", () => {
  it("reports the sign-in page it printed, and ends with the CLI's exit code", async () => {
    const urls: string[] = [];
    const run = startCliSignIn(node, login(), { onUrl: (u) => urls.push(u) });
    const r = await run.done;
    expect(urls).toEqual([PAGE]);
    expect(r).toMatchObject({ code: 0, cancelled: false, timedOut: false });
    expect(r.output).toMatch(/Logged in\./);
  }, 15_000);

  it("never reports a page cut short when it arrives in two pieces", async () => {
    const urls: string[] = [];
    await startCliSignIn(node, login({ split: true }), { onUrl: (u) => urls.push(u) }).done;
    expect(urls).toEqual([PAGE]);
  }, 15_000);

  it("Cancel ends the waiting process", async () => {
    const urls: string[] = [];
    const run = startCliSignIn(node, login({ waitMs: 60_000 }), { onUrl: (u) => urls.push(u) });
    // Cancelled once the page is up, as a person would.
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (urls.length) {
          clearInterval(t);
          resolve();
        }
      }, 20);
    });
    const started = Date.now();
    run.cancel();
    const r = await run.done;
    expect(r.cancelled).toBe(true);
    expect(r.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 15_000);

  it("the time limit ends a sign-in nobody finishes", async () => {
    const r = await startCliSignIn(node, login({ waitMs: 60_000 }), { timeoutMs: 600 }).done;
    expect(r).toMatchObject({ timedOut: true, cancelled: false, code: null });
  }, 15_000);

  it("a binary that is not there ends at once, with the reason", async () => {
    const r = await startCliSignIn("C:/no/such/higgsfield.exe", ["auth", "login"]).done;
    expect(r.code).toBeNull();
    expect(r.output).toMatch(/ENOENT/);
  }, 15_000);
});

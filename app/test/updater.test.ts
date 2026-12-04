/** Cascade's own updates: main/updater.ts and the "Restart to update" button. */
import { describe, it, expect, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { canUpdate, LOST_BY_RESTART, startUpdater, trackRequests, type UpdateFeed } from "../src/main/updater.js";
import { ipcContract } from "../src/shared/ipc.js";
import { UpdateButton } from "../src/renderer/src/components/UpdateButton.js";
import { ConfirmHost } from "../src/renderer/src/components/ConfirmDialog.js";

function feed() {
  const seen = { looks: 0, restarts: [] as unknown[][], downloaded: (_: { version: string }) => {} };
  const it: UpdateFeed = {
    on: (_event, listener) => { seen.downloaded = listener; },
    checkForUpdates: () => { seen.looks++; return Promise.reject(new Error("offline")); },
    quitAndInstall: (...how) => { seen.restarts.push(how); },
  };
  return { it, seen };
}

afterEach(() => { vi.useRealTimers(); });

describe("updater", () => {
  it("looks at start and again later, also after a failed look", async () => {
    vi.useFakeTimers();
    const { it: f, seen } = feed();
    startUpdater(f, { isBusy: () => false, onReady: () => {} });
    expect(seen.looks).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
    expect(seen.looks).toBe(2);
  });

  it("keeps quiet about a download that is cut off (a stray rejection would be shown as an internal error)", async () => {
    const stray: unknown[] = [];
    const listen = (reason: unknown) => stray.push(reason);
    process.on("unhandledRejection", listen);
    const { it: f } = feed();
    f.checkForUpdates = async () => ({ downloadPromise: Promise.reject(new Error("cut off")) });
    startUpdater(f, { isBusy: () => false, onReady: () => {} });
    await new Promise((r) => setTimeout(r, 50));
    process.off("unhandledRejection", listen);
    expect(stray).toEqual([]);
  });

  it("tells when a version is ready, and restarts into it silently", () => {
    const { it: f, seen } = feed();
    const told: string[] = [];
    const updater = startUpdater(f, { isBusy: () => false, onReady: (v) => told.push(v) });
    expect([updater.ready(), updater.restart(), seen.restarts]).toEqual([null, false, []]);
    seen.downloaded({ version: "9.9.9" });
    expect([updater.ready(), told]).toEqual(["9.9.9", ["9.9.9"]]);
    expect([updater.restart(), seen.restarts]).toEqual([true, [[true, true]]]);
  });

  it("never restarts while a chat or a paid generation is running", () => {
    const { it: f, seen } = feed();
    let busy = true;
    const updater = startUpdater(f, { isBusy: () => busy, onReady: () => {} });
    seen.downloaded({ version: "9.9.9" });
    expect([updater.restart(), seen.restarts]).toEqual([false, []]);
    busy = false;
    expect(updater.restart()).toBe(true);
  });

  it("counts paid requests that are neither a chat nor a job as work, whether they succeed or fail", async () => {
    for (const channel of LOST_BY_RESTART) expect(ipcContract).toHaveProperty([channel]);
    const requests = trackRequests();
    let finish: (fault?: Error) => void = () => {};
    const work = () => new Promise<void>((resolve, reject) => { finish = (fault) => (fault ? reject(fault) : resolve()); });
    const reading = requests.run("settings:get", work);
    expect(requests.any()).toBe(false);
    finish();
    await reading;
    for (const fault of [undefined, new Error("no balance")]) {
      const voiceover = requests.run("mograph:voiceover", work).catch(() => {});
      expect(requests.any()).toBe(true);
      finish(fault);
      await voiceover;
      expect(requests.any()).toBe(false);
    }
  });

  it("does nothing in a build that was not released", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-update-"));
    expect([canUpdate(true, dir), canUpdate(false, dir)]).toEqual([false, false]);
    fs.writeFileSync(path.join(dir, "app-update.yml"), "");
    expect([canUpdate(true, dir), canUpdate(false, dir)]).toEqual([true, false]);
    fs.rmSync(dir, { recursive: true });
    const updater = startUpdater(null, { isBusy: () => false, onReady: () => {} });
    expect([updater.ready(), updater.restart()]).toEqual([null, false]);
  });
});

describe("Restart to update", () => {
  async function mount(api: Record<string, unknown>) {
    (window as unknown as { cascade: unknown }).cascade = api;
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => { root.render(createElement("div", null, createElement(UpdateButton), createElement(ConfirmHost))); });
    const click = async (label: string) => {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
      await act(async () => { button!.click(); });
    };
    return { container, click, done: async () => { await act(async () => root.unmount()); container.remove(); } };
  }

  it("shows once a version is ready, and says so when work is in the way", async () => {
    let ready: (v: string) => void = () => {};
    const answers = [false, false, true];
    const asked: boolean[] = [];
    const view = await mount({
      getReadyUpdate: async () => null,
      onUpdateReady: (cb: (v: string) => void) => { ready = cb; return () => {}; },
      restartToUpdate: async () => { asked.push(true); return answers[asked.length - 1]; },
    });
    expect(view.container.querySelector(".update-ready")).toBeNull();
    await act(async () => ready("9.9.9"));
    expect((view.container.querySelector(".update-ready") as HTMLElement).title).toContain("9.9.9");

    await view.click("Restart to update");
    expect(document.body.textContent).toContain("Cascade is still working");
    await view.click("Later");
    expect([asked.length, document.querySelector(".confirm-layer")]).toEqual([1, null]);
    await view.click("Restart to update");
    await view.click("Try again");
    expect([asked.length, document.querySelector(".confirm-layer")]).toEqual([3, null]);
    await view.done();
  });

  it("shows for a version that was ready before the window was", async () => {
    const view = await mount({ getReadyUpdate: async () => "9.9.9", onUpdateReady: () => () => {} });
    expect(view.container.querySelector(".update-ready")).not.toBeNull();
    await view.done();
  });
});

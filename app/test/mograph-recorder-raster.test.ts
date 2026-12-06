/**
 * A recorded frame must be the same picture however the stage got to it.
 *
 * Chromium redraws only the part of a tile that changed since the last frame and keeps the rest
 * of the tile from earlier frames. A part redrawn on its own can come out one level off along its
 * edges where a scaled picture lies under it. So the same instant came out as different pictures
 * depending on what the stage showed before it: in the Metro 2033 live check (2026-12-06), the
 * title card at 9.25 s taken again after 9.95 s differed from the first take in 52 pixels of the
 * paper behind the title, along the edges of the boxes the stage had touched. Each still reloads
 * the spec, and the reload's visit to the video's first instant (stage.ts startGsap) was enough
 * to get those boxes redrawn. Plain seeks did it too, over a still picture with small parts moving.
 *
 * The app turns partial redrawing off for every renderer before it is ready; a changed tile is then
 * drawn whole, the same way every time. The pixels themselves can only be checked in the built
 * app: scripts/mograph-verify-libs.mjs, the A9 check "over a still picture".
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, nativeImage: {} }));
const { RECORDER_SWITCHES } = await import("../src/main/mograph/stage-window.js");

describe("a recorded frame does not depend on what was drawn before it", () => {
  it("asks Chromium to draw a changed tile whole, never a part of it over what an earlier frame left", () => {
    expect(RECORDER_SWITCHES).toContain("disable-partial-raster");
  });

  it("the app sets those switches at start-up, before it is ready (a renderer started earlier would not get them)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../src/main/index.ts"), "utf8");
    const applied = /^for \(const (\w+) of RECORDER_SWITCHES\) app\.commandLine\.appendSwitch\(\1\);$/m.exec(src);
    expect(applied, "index.ts appends RECORDER_SWITCHES at the top level").not.toBeNull();
    const ready = src.indexOf("app.whenReady(");
    expect(ready).toBeGreaterThan(-1);
    expect(applied!.index).toBeLessThan(ready);
  });
});

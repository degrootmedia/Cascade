import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

// A sync client (Dropbox) answers lstat with EPERM for a few ms on a file it
// is converting. The containment guard must still refuse, but must say why —
// it used to report the I/O error as "Refusing to touch outside the
// production folder", which sent a timeline audio import bug hunting for a
// path escape that didn't exist.
const failing = vi.hoisted(() => ({ abs: "" }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const nodePath = await import("node:path");
  const realpathSync = Object.assign(
    (p: import("node:fs").PathLike, opts?: unknown) => {
      if (failing.abs && nodePath.resolve(String(p)) === failing.abs) {
        throw Object.assign(new Error(`EPERM: operation not permitted, lstat '${String(p)}'`), {
          code: "EPERM",
          syscall: "lstat",
        });
      }
      return actual.realpathSync(p, opts as Parameters<typeof actual.realpathSync>[1]);
    },
    { native: actual.realpathSync.native },
  );
  return { ...actual, realpathSync, default: { ...actual, realpathSync } };
});

// pipeline.ts imports scripting.ts for text extraction; scripting's dynamic
// pdf-parse import doesn't resolve under Vitest — mock it (same as pipeline.test.ts).
vi.mock("../src/main/scripting.js", () => ({
  extractScriptText: vi.fn(),
  isGoogleDocUrl: vi.fn(() => false),
}));

import { assetPath } from "../src/main/pipeline.js";
import type { Production } from "../src/shared/ipc.js";

describe("assetPath on an I/O error", () => {
  let dir: string;
  let p: Production;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-asset-io-"));
    fs.mkdirSync(path.join(dir, "audio"));
    fs.writeFileSync(path.join(dir, "audio", "IMMI Main.mp3"), "x");
    p = { meta: { id: "p", folder: dir } } as unknown as Production;
  });
  afterEach(() => {
    failing.abs = "";
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails closed with the real cause, not a false escape", () => {
    failing.abs = path.resolve(dir, "audio", "IMMI Main.mp3");
    let err: Error | undefined;
    try {
      assetPath(p, "audio/IMMI Main.mp3");
    } catch (e) {
      err = e as Error;
    }
    expect(err?.message).toContain("Couldn't verify audio/IMMI Main.mp3 is inside the production folder");
    expect(err?.message).toContain("EPERM");
    expect(err?.message).not.toContain("Refusing to touch outside");
  });

  it("resolves the same file once the error clears", () => {
    expect(assetPath(p, "audio/IMMI Main.mp3")).toBe(path.resolve(dir, "audio", "IMMI Main.mp3"));
  });
});

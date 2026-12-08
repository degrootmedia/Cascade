/**
 * The loopback listener a sign-in waits on (mcp-auth.ts). Every sign-in of the app that uses one port (Settings → MCP,
 * Tripo in 3D Suite) shares it, and one may wait for up to ten minutes on a browser tab the person left open: a newer
 * sign-in takes the port over rather than fail, and the older one ends as cancelled.
 */
import * as net from "node:net";
import { describe, expect, it } from "vitest";
import { listenForAuthorizationCode } from "../src/main/mcp-auth.js";

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

describe("the sign-in callback listener", () => {
  it("a newer sign-in on the same port takes over; the older one ends as cancelled", async () => {
    const port = await freePort();
    const older = listenForAuthorizationCode(60_000, port);
    await older.listening;
    // The browser came back once on the older one's port without finishing: a kept-alive connection holds no port.
    await fetch(`http://127.0.0.1:${port}/favicon.ico`);
    const newer = listenForAuthorizationCode(60_000, port);
    await expect(older.code).rejects.toThrow(/sign-in cancelled/);
    await newer.listening;
    const page = await fetch(`http://127.0.0.1:${port}/callback?code=abc`);
    expect(await page.text()).toMatch(/Signed in/);
    await expect(newer.code).resolves.toBe("abc");
  });

  it("a sign-in closed before it listens never takes the port, and leaves it to the next one", async () => {
    const port = await freePort();
    const first = listenForAuthorizationCode(60_000, port);
    await first.listening;
    const second = listenForAuthorizationCode(60_000, port);
    second.close(); // cancelled while the first was still letting go of the port
    await expect(second.code).rejects.toThrow(/sign-in cancelled/);
    const third = listenForAuthorizationCode(60_000, port);
    await third.listening;
    third.close();
    await expect(third.code).rejects.toThrow(/sign-in cancelled/);
  });

  it("a port another program holds fails both promises, and neither goes unhandled", async () => {
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", () => r()));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const l = listenForAuthorizationCode(60_000, port);
      await expect(l.code).rejects.toThrow(/callback server failed/);
      await expect(l.listening).rejects.toThrow(/callback server failed/);
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });
});

/**
 * Settings → Models & Providers → Accounts (2026-12-08): the registry of sign-ins, the reply parsers, and the service
 * that reads, signs in, switches and signs out each one, driven with stand-ins for the CLIs, the MCP manager and
 * Tripo's connection. The MCP manager's own sign-in and sign-out run against a local OAuth server in
 * mcp-accounts.test.ts; the CLI runner against a real child process in cli-sign-in.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_VENDORS,
  accountFromJson,
  accountOfMcpServer,
  accountSignIns,
  findAccountSignIn,
  findMcpEntry,
  linkInText,
  type AccountRow,
  type AccountSignInSpec,
  type AccountWorkspace,
} from "../src/shared/accounts.js";
import { createAccounts, signInErrorText, type AccountsDeps, type CliSignInRun } from "../src/main/accounts.js";
import { PROVIDER_IDS } from "../src/main/providers/registry.js";
import type { McpServerConfig, McpServerStatus, McpSignInOptions } from "../src/main/mcp.js";
import type { Model3dTripo } from "../src/shared/model3d.js";

describe("the registry of sign-ins", () => {
  it("has a sign-in for every media provider, so a vendor added later cannot generate with no way to sign in", () => {
    const served = new Set(accountSignIns().map((s) => s.mediaProvider).filter(Boolean));
    for (const id of PROVIDER_IDS) expect(served.has(id)).toBe(true);
  });

  it("lists Higgsfield, OpenArt and Tripo, with unique ids and the fields each kind needs", () => {
    expect(ACCOUNT_VENDORS.map((v) => v.id)).toEqual(["higgsfield", "openart", "tripo"]);
    const ids = accountSignIns().map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of accountSignIns()) {
      if (s.kind === "cli") expect(s.cli?.login.length && s.cli.logout.length).toBeTruthy();
      if (s.kind === "mcp") expect(new URL(s.mcp!.url).protocol).toBe("https:");
      // A CLI opens its own sign-in page, so the app cannot ask it to ask who you are.
      if (s.kind === "cli") expect(s.promptLogin).toBeFalsy();
    }
    // The OpenArt provider calls its MCP server by this name; "Add" must create it under it.
    expect(findAccountSignIn("openart-mcp")!.spec.mcp!.name).toBe("openart");
    expect(findAccountSignIn("nope")).toBeNull();
  });
});

describe("reading the vendors' replies", () => {
  it("reads who is signed in from Higgsfield's `account status --json` (as probed, 1.1.25)", () => {
    expect(accountFromJson({ credits: 1271.14, email: "me@example.com", subscription_plan_type: "ultimate" })).toEqual({
      account: "me@example.com",
      plan: "ultimate",
      credits: 1271.14,
    });
  });

  it("looks one level into data/account/user, and leaves out what is not there", () => {
    expect(accountFromJson({ data: { user: { email: "a@b.c" }, plan: "pro" } })).toEqual({ account: "a@b.c", plan: "pro" });
    expect(accountFromJson({ credits: 5 })).toEqual({ credits: 5 });
    expect(accountFromJson(null)).toEqual({});
    expect(accountFromJson(["x"])).toEqual({});
  });

  it("finds the sign-in page in what a CLI printed, without trailing punctuation", () => {
    expect(linkInText("Opening browser…\nIf browser does not open, visit: https://higgsfield.ai/oauth?x=1&state=abc\n")).toBe(
      "https://higgsfield.ai/oauth?x=1&state=abc"
    );
    expect(linkInText("Go to https://openart.ai/cli/login.")).toBe("https://openart.ai/cli/login");
    expect(linkInText("Local callback port is busy; using 51234")).toBeNull();
  });

  it("finds a vendor's MCP server by its host, whatever the user named it", () => {
    const servers = { Mine: { url: "https://MCP.openart.ai/mcp" }, other: { url: "https://example.com/mcp" }, cmd: {} as McpServerConfig };
    expect(findMcpEntry(servers, "https://mcp.openart.ai/mcp")).toEqual({ name: "Mine", disabled: false });
    expect(findMcpEntry(servers, "https://mcp.higgsfield.ai/mcp")).toBeNull();
    expect(findMcpEntry({ hf: { url: "https://mcp.higgsfield.ai/mcp", disabled: true } }, "https://mcp.higgsfield.ai/mcp")).toEqual({ name: "hf", disabled: true });
  });

  // MCP Servers signs in a server on its own row only when no line of Accounts is that server.
  it("says which entry of the MCP list an Accounts line is, and that every other is the user's own", () => {
    const servers = { Mine: { url: "https://MCP.openart.ai/mcp" }, second: { url: "https://mcp.openart.ai/mcp" }, higgsfield: { url: "https://mcp.higgsfield.ai/mcp" }, cmd: {} as McpServerConfig };
    expect(accountOfMcpServer(servers, "Mine")?.id).toBe("openart-mcp");
    // Accounts takes the first entry on the vendor's host; a second one has no line, so it is not left without a way in.
    expect(accountOfMcpServer(servers, "second")).toBeNull();
    expect(accountOfMcpServer(servers, "higgsfield")).toBeNull();
    expect(accountOfMcpServer(servers, "cmd")).toBeNull();
    expect(accountOfMcpServer(servers, "not there")).toBeNull();
  });

  it("puts a declined or cancelled sign-in in the person's words", () => {
    expect(signInErrorText("OpenArt", Object.assign(new Error("authorization failed: access_denied"), { code: "access_denied" }))).toBe(
      "Sign-in to OpenArt was declined in the browser."
    );
    expect(signInErrorText("OpenArt", new Error("sign-in cancelled"))).toBe("Sign-in to OpenArt was cancelled.");
  });
});

/* ---------- the service, with stand-ins ---------- */

interface World {
  cliBinary: Record<string, string | null>;
  cliSignedIn: Record<string, boolean>;
  /** Signed in, with a workspace still to choose among these (Higgsfield's `workspace_membership_required`). */
  cliWorkspaces: Record<string, AccountWorkspace[]>;
  cliRuns: Array<{ binary: string; args: string[] }>;
  /** The pending CLI sign-in: finish it, or see that it was cancelled. */
  cliLogin: { resolve(code: number): void; cancelled: boolean; url?(u: string): void } | null;
  servers: Record<string, McpServerConfig>;
  statuses: McpServerStatus[];
  tokens: Record<string, boolean>;
  signedOut: Record<string, boolean>;
  mcpSignIns: Array<{ name: string; opts: McpSignInOptions }>;
  mcpSignOuts: string[];
  added: Array<[string, string]>;
  accountReply: string;
  tripo: Model3dTripo;
  tripoCalls: string[];
  jobs: Record<string, number>;
  changed: AccountRow[][];
  signInChanged: string[];
}

function world(over: Partial<World> = {}): World {
  return {
    cliBinary: { "higgsfield-cli": "C:/hf.exe", "openart-cli": null },
    cliSignedIn: { "higgsfield-cli": true },
    cliWorkspaces: {},
    cliRuns: [],
    cliLogin: null,
    servers: { openart: { url: "https://mcp.openart.ai/mcp" } },
    statuses: [{ name: "openart", status: "connected", toolCount: 12 }],
    tokens: { openart: true },
    signedOut: {},
    mcpSignIns: [],
    mcpSignOuts: [],
    added: [],
    accountReply: JSON.stringify({ email: "art@example.com", credits: 300 }),
    tripo: { state: "signed-out" },
    tripoCalls: [],
    jobs: {},
    changed: [],
    signInChanged: [],
    ...over,
  };
}

function deps(w: World): AccountsDeps {
  return {
    cli: {
      binary: async (spec) => w.cliBinary[spec.id] ?? null,
      status: async (spec) =>
        w.cliSignedIn[spec.id] && w.cliWorkspaces[spec.id]
          ? { authenticated: true, account: null, plan: null, credits: null, needsWorkspace: true, workspaces: w.cliWorkspaces[spec.id].map((x) => ({ ...x, selected: false })) }
          : { authenticated: !!w.cliSignedIn[spec.id], account: w.cliSignedIn[spec.id] ? "hf@example.com" : null, plan: "ultimate", credits: 1271 },
      setWorkspace: async (spec, binary, id) => {
        w.cliRuns.push({ binary, args: ["workspace", "set", id] });
        if (id === "ws-refuses") throw new Error("Higgsfield did not select that workspace: forbidden");
        delete w.cliWorkspaces[spec.id];
      },
      signIn: (binary, args, opts): CliSignInRun => {
        w.cliRuns.push({ binary, args });
        let resolve!: (r: { code: number | null; output: string; cancelled: boolean; timedOut: boolean }) => void;
        const done = new Promise<{ code: number | null; output: string; cancelled: boolean; timedOut: boolean }>((r) => (resolve = r));
        const login = {
          cancelled: false,
          url: opts.onUrl,
          resolve: (code: number) => {
            if (code === 0) w.cliSignedIn["higgsfield-cli"] = true;
            resolve({ code, output: code === 0 ? "Logged in." : "error: the browser said no\n", cancelled: false, timedOut: false });
          },
        };
        w.cliLogin = login;
        return {
          done,
          cancel: () => {
            login.cancelled = true;
            resolve({ code: null, output: "", cancelled: true, timedOut: false });
          },
        };
      },
      run: async (binary, args) => {
        w.cliRuns.push({ binary, args });
        if (args.includes("logout")) w.cliSignedIn["higgsfield-cli"] = false;
        return { code: 0, stdout: "Logged out.", stderr: "" };
      },
    },
    mcp: {
      serverEntries: () => w.servers,
      getStatuses: () => w.statuses,
      signInState: (name) => ({ tokens: !!w.tokens[name], signedOut: !!w.signedOut[name] }),
      signIn: async (name, opts) => {
        w.mcpSignIns.push({ name, opts });
        opts.onUrl?.("https://openart.ai/suite/api/auth/oauth/authorize?client_id=c");
        await new Promise<void>((resolve, reject) => {
          if (opts.signal?.aborted) reject(new Error("sign-in cancelled"));
          opts.signal?.addEventListener("abort", () => reject(new Error("sign-in cancelled")));
          setTimeout(resolve, 5);
        });
        w.signedOut[name] = false;
        w.tokens[name] = true;
        const status: McpServerStatus = { name, status: "connected", toolCount: 2 };
        w.statuses = [...w.statuses.filter((s) => s.name !== name), status];
        return status;
      },
      signOut: async (name) => {
        w.mcpSignOuts.push(name);
        w.signedOut[name] = true;
        w.tokens[name] = false;
        w.statuses = w.statuses.map((s) => (s.name === name ? { name, status: "signed-out", toolCount: 0 } : s));
      },
      addUrlServer: (name, url) => {
        w.added.push([name, url]);
        w.servers = { ...w.servers, [name]: { url } };
      },
      callRaw: async () => w.accountReply,
    },
    tripo: {
      state: () => w.tripo,
      signIn: async (opts) => {
        w.tripoCalls.push(`signIn${opts?.promptLogin ? " promptLogin" : ""}`);
        w.tripo = { state: "connected", tools: [] };
      },
      cancelSignIn: () => w.tripoCalls.push("cancel"),
      signOut: async () => {
        w.tripoCalls.push("signOut");
        w.tripo = { state: "signed-out" };
      },
    },
    openJobs: (spec: AccountSignInSpec) => w.jobs[spec.id] ?? 0,
    changed: (rows) => w.changed.push(rows),
    signInChanged: (spec) => w.signInChanged.push(spec.id),
  };
}

const line = (rows: AccountRow[], id: string): AccountRow => rows.find((r) => r.id === id)!;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("reading every sign-in", () => {
  it("answers at once with every line checking, then tells each line as its check ends", async () => {
    const w = world();
    const accounts = createAccounts(deps(w));
    const first = accounts.list();
    expect(first.map((r) => r.id)).toEqual(accountSignIns().map((s) => s.id));
    expect(first.every((r) => r.status.state === "checking")).toBe(true);
    await accounts.refresh();
    const rows = w.changed.at(-1)!;
    expect(line(rows, "higgsfield-cli").status).toEqual({ state: "signed-in", account: "hf@example.com", plan: "ultimate", credits: 1271 });
    expect(line(rows, "openart-cli").status).toMatchObject({ state: "unavailable", fix: "install-cli" });
    expect(line(rows, "openart-cli").install).toMatch(/github\.com\/OpenArt-AI\/cli/);
    // Who is signed in to OpenArt's server: its own account tool.
    expect(line(rows, "openart-mcp").status).toEqual({ state: "signed-in", account: "art@example.com", credits: 300 });
    expect(line(rows, "tripo-app").status).toEqual({ state: "signed-out" });
  });

  it("finds a vendor's MCP server by its host, whatever the user named it", async () => {
    const w = world({ servers: { art: { url: "https://mcp.openart.ai/mcp" } }, statuses: [{ name: "art", status: "connected", toolCount: 12 }], tokens: { art: true } });
    const accounts = createAccounts(deps(w));
    await accounts.refresh();
    const rows = w.changed.at(-1)!;
    expect(line(rows, "openart-mcp").serverName).toBe("art");
    expect(line(rows, "openart-mcp").status).toMatchObject({ state: "signed-in" });
  });

  // Higgsfield's hosted MCP server is not a sign-in of Cascade's (2026-12-09): nothing in Cascade generates through
  // it. One in the MCP list is the user's own server, and no line shows or changes it.
  it("has no line for Higgsfield's MCP server, in the list or not", async () => {
    expect(accountSignIns().map((s) => s.id)).toEqual(["higgsfield-cli", "openart-mcp", "openart-cli", "tripo-app"]);
    const w = world({
      servers: { openart: { url: "https://mcp.openart.ai/mcp" }, higgsfield: { url: "https://mcp.higgsfield.ai/mcp" } },
      statuses: [
        { name: "openart", status: "connected", toolCount: 12 },
        { name: "higgsfield", status: "connected", toolCount: 3 },
      ],
      tokens: { openart: true, higgsfield: true },
    });
    const accounts = createAccounts(deps(w));
    await accounts.refresh();
    expect(w.changed.at(-1)!.map((r) => r.serverName)).toEqual([undefined, "openart", undefined, undefined]);
    await expect(accounts.signIn("higgsfield-mcp")).rejects.toThrow("Unknown sign-in.");
    await expect(accounts.signOut("higgsfield-mcp")).rejects.toThrow("Unknown sign-in.");
    expect(w.mcpSignIns).toEqual([]);
    expect(w.mcpSignOuts).toEqual([]);
  });

  it("offers to add a vendor's MCP server that is not in the list, and to turn on one that is off", async () => {
    const missing = world({ servers: {}, statuses: [], tokens: {} });
    await createAccounts(deps(missing)).refresh();
    expect(line(missing.changed.at(-1)!, "openart-mcp").status).toMatchObject({ state: "unavailable", fix: "add-mcp" });
    const off = world({ servers: { openart: { url: "https://mcp.openart.ai/mcp", disabled: true } }, statuses: [{ name: "openart", status: "disabled", toolCount: 0 }] });
    await createAccounts(deps(off)).refresh();
    expect(line(off.changed.at(-1)!, "openart-mcp").status).toMatchObject({ state: "unavailable", fix: "enable-mcp" });
  });

  it("says signed out for a server signed out on purpose, and keeps a stored sign-in that cannot connect as signed in with a note", async () => {
    const out = world({ statuses: [{ name: "openart", status: "signed-out", toolCount: 0 }] });
    await createAccounts(deps(out)).refresh();
    expect(line(out.changed.at(-1)!, "openart-mcp").status).toEqual({ state: "signed-out" });
    const down = world({ statuses: [{ name: "openart", status: "error", toolCount: 0, error: "timeout: connect to openart (20s)" }] });
    await createAccounts(deps(down)).refresh();
    expect(line(down.changed.at(-1)!, "openart-mcp").status).toEqual({ state: "signed-in", note: "Not connected: timeout: connect to openart (20s)" });
  });

  it("tells the lines again only when a count of open jobs changed", async () => {
    const w = world();
    const accounts = createAccounts(deps(w));
    await accounts.refresh();
    const before = w.changed.length;
    accounts.jobsChanged();
    w.jobs["higgsfield-cli"] = 2;
    accounts.jobsChanged();
    accounts.jobsChanged();
    expect(w.changed.length).toBe(before + 2);
    expect(line(w.changed.at(-1)!, "higgsfield-cli").openJobs).toBe(2);
  });
});

describe("a CLI sign-in", () => {
  it("shows the sign-in page the CLI printed while it waits, and reads the account again when it ends", async () => {
    const w = world({ cliSignedIn: {} });
    const accounts = createAccounts(deps(w));
    await accounts.refresh();
    const done = accounts.signIn("higgsfield-cli");
    await tick();
    expect(w.cliRuns.at(-1)).toEqual({ binary: "C:/hf.exe", args: ["auth", "login"] });
    expect(line(w.changed.at(-1)!, "higgsfield-cli").status).toEqual({ state: "signing-in", switching: false });
    w.cliLogin!.url!("https://higgsfield.ai/oauth?x=1");
    expect(line(w.changed.at(-1)!, "higgsfield-cli").status).toEqual({ state: "signing-in", url: "https://higgsfield.ai/oauth?x=1", switching: false });
    // A check meanwhile does not overwrite the line of a sign-in under way.
    await accounts.refresh();
    expect(line(w.changed.at(-1)!, "higgsfield-cli").status.state).toBe("signing-in");
    w.cliLogin!.resolve(0);
    const rows = await done;
    expect(line(rows, "higgsfield-cli").status).toMatchObject({ state: "signed-in", account: "hf@example.com" });
    expect(w.signInChanged).toContain("higgsfield-cli");
  });

  it("Cancel ends the CLI and the line says so", async () => {
    const w = world({ cliSignedIn: {} });
    const accounts = createAccounts(deps(w));
    const done = accounts.signIn("higgsfield-cli");
    await tick();
    accounts.cancelSignIn("higgsfield-cli");
    const rows = await done;
    expect(w.cliLogin!.cancelled).toBe(true);
    expect(line(rows, "higgsfield-cli").status).toEqual({ state: "signed-out", note: "Sign-in to Higgsfield was cancelled." });
  });

  it("a failed CLI sign-in shows the CLI's last line", async () => {
    const w = world({ cliSignedIn: {} });
    const accounts = createAccounts(deps(w));
    const done = accounts.signIn("higgsfield-cli");
    await tick();
    w.cliLogin!.resolve(1);
    expect(line(await done, "higgsfield-cli").status).toEqual({ state: "signed-out", note: "error: the browser said no" });
  });

  it("Switch account signs the CLI out first, then in", async () => {
    const w = world();
    const accounts = createAccounts(deps(w));
    const done = accounts.signIn("higgsfield-cli", { switchAccount: true });
    await tick();
    expect(w.cliRuns.map((r) => r.args.join(" "))).toEqual(["auth logout", "auth login"]);
    expect(line(w.changed.at(-1)!, "higgsfield-cli").status).toEqual({ state: "signing-in", switching: true });
    w.cliLogin!.resolve(0);
    await done;
  });

  // Found live (2026-12-08): the browser signed in, but the line stayed signed out. The account belongs to a workspace
  // and none was chosen, so Higgsfield refused `account status` (workspace_membership_required), which read as signed out.
  it("a sign-in whose account still has to choose a workspace reads as signed in, offering the account's workspaces", async () => {
    const ws: AccountWorkspace[] = [{ id: "ws-1", name: null, plan: "ultra", credits: 3050 }];
    const w = world({ cliSignedIn: {}, cliWorkspaces: { "higgsfield-cli": ws } });
    const accounts = createAccounts(deps(w));
    const done = accounts.signIn("higgsfield-cli");
    await tick();
    w.cliLogin!.resolve(0);
    expect(line(await done, "higgsfield-cli").status).toEqual({ state: "signed-in", workspaces: ws });
  });

  it("choosing a workspace runs the CLI's own command, then reads the account again; only one the line offered", async () => {
    const w = world({ cliWorkspaces: { "higgsfield-cli": [{ id: "ws-1", name: "Studio", plan: "ultra", credits: 3050 }, { id: "ws-refuses", name: null, plan: null, credits: null }] } });
    const accounts = createAccounts(deps(w));
    await accounts.refresh();
    await expect(accounts.setWorkspace("higgsfield-cli", "ws-not-offered")).rejects.toThrow(/not one this account offered/);
    await expect(accounts.setWorkspace("openart-mcp", "ws-1")).rejects.toThrow(/no workspace to choose/);
    expect(w.cliRuns).toEqual([]);
    // Refused by the CLI: the line keeps its choice, with the CLI's words.
    const refused = await accounts.setWorkspace("higgsfield-cli", "ws-refuses");
    expect(line(refused, "higgsfield-cli").status).toMatchObject({ state: "signed-in", note: "Higgsfield did not select that workspace: forbidden" });
    const rows = await accounts.setWorkspace("higgsfield-cli", "ws-1");
    expect(w.cliRuns.map((r) => r.args.join(" "))).toEqual(["workspace set ws-refuses", "workspace set ws-1"]);
    expect(line(rows, "higgsfield-cli").status).toEqual({ state: "signed-in", account: "hf@example.com", plan: "ultimate", credits: 1271 });
    // The vendor's models and credits follow the account's new workspace.
    expect(w.signInChanged.filter((id) => id === "higgsfield-cli")).toHaveLength(2);
  });

  it("Sign out runs the CLI's own sign-out", async () => {
    const w = world();
    const accounts = createAccounts(deps(w));
    const rows = await accounts.signOut("higgsfield-cli");
    expect(w.cliRuns).toEqual([{ binary: "C:/hf.exe", args: ["auth", "logout"] }]);
    expect(line(rows, "higgsfield-cli").status).toEqual({ state: "signed-out" });
  });
});

describe("an MCP sign-in", () => {
  it("signs in to the server by its name in the list, and shows the OAuth page while it waits", async () => {
    // (The user named OpenArt's server "art".)
    const w = world({ servers: { art: { url: "https://mcp.openart.ai/mcp" } }, statuses: [{ name: "art", status: "signed-out", toolCount: 0 }], signedOut: { art: true }, tokens: {} });
    const accounts = createAccounts(deps(w));
    const done = accounts.signIn("openart-mcp");
    await tick();
    expect(w.mcpSignIns.map((s) => s.name)).toEqual(["art"]);
    expect(w.mcpSignIns[0].opts.promptLogin).toBe(false);
    expect(line(w.changed.at(-1)!, "openart-mcp").status).toMatchObject({ state: "signing-in", url: expect.stringMatching(/^https:/) });
    expect(line(await done, "openart-mcp").status).toEqual({ state: "signed-in", account: "art@example.com", credits: 300 });
    expect(w.added).toEqual([]); // found by its host: not added a second time under the app's own name
  });

  it("adds a missing server under the name the app's provider calls, then signs in", async () => {
    const w = world({ servers: {}, statuses: [] , tokens: {} });
    const accounts = createAccounts(deps(w));
    await accounts.signIn("openart-mcp");
    expect(w.added).toEqual([["openart", "https://mcp.openart.ai/mcp"]]);
    expect(w.mcpSignIns.map((s) => s.name)).toEqual(["openart"]);
  });

  it("never takes over a server of another host that holds the name", async () => {
    const w = world({ servers: { openart: { url: "https://example.com/mcp" } }, statuses: [], tokens: {} });
    const accounts = createAccounts(deps(w));
    const rows = await accounts.signIn("openart-mcp");
    expect(w.added).toEqual([]);
    expect(w.mcpSignIns).toEqual([]);
    // The line keeps its fix, and says why nothing was added.
    expect(line(rows, "openart-mcp").status).toMatchObject({ state: "unavailable", fix: "add-mcp", note: expect.stringMatching(/already has a server named "openart"/) });
  });

  it("Switch account signs out first and asks the vendor's page to ask who you are", async () => {
    const w = world();
    const accounts = createAccounts(deps(w));
    await accounts.signIn("openart-mcp", { switchAccount: true });
    expect(w.mcpSignOuts).toEqual(["openart"]);
    expect(w.mcpSignIns[0].opts.promptLogin).toBe(true);
  });

  it("Cancel aborts the sign-in, and the line stays signed out with the reason", async () => {
    const w = world({ statuses: [{ name: "openart", status: "signed-out", toolCount: 0 }], signedOut: { openart: true }, tokens: {} });
    const accounts = createAccounts(deps(w));
    const done = accounts.signIn("openart-mcp");
    await tick();
    accounts.cancelSignIn("openart-mcp");
    expect(line(await done, "openart-mcp").status).toEqual({ state: "signed-out", note: "Sign-in to OpenArt was cancelled." });
  });

  it("Sign out signs the server out by its name in the list, and the vendor's models follow", async () => {
    const w = world({ servers: { art: { url: "https://mcp.openart.ai/mcp" } }, statuses: [{ name: "art", status: "connected", toolCount: 12 }], tokens: { art: true } });
    const accounts = createAccounts(deps(w));
    const rows = await accounts.signOut("openart-mcp");
    expect(w.mcpSignOuts).toEqual(["art"]);
    expect(line(rows, "openart-mcp").status).toEqual({ state: "signed-out" });
    expect(w.signInChanged).toEqual(["openart-mcp"]);
  });
});

describe("Tripo's sign-in (3D Suite's own connection)", () => {
  it("drives the same connection as 3D Suite's button, and Switch asks Tripo to ask who you are", async () => {
    const w = world({ tripo: { state: "connected", tools: [] } });
    const accounts = createAccounts(deps(w));
    const rows = await accounts.signIn("tripo-app", { switchAccount: true });
    expect(w.tripoCalls).toEqual(["signOut", "signIn promptLogin"]);
    expect(line(rows, "tripo-app").status).toEqual({ state: "signed-in" });
  });

  it("follows a sign-in started from 3D Suite, with its page, and Cancel here cancels it", async () => {
    const w = world();
    const accounts = createAccounts(deps(w));
    w.tripo = { state: "signing-in", url: "https://oauth.tripo3d.ai/oauth2/auth?x=1" };
    accounts.recheck("app");
    await tick();
    expect(line(w.changed.at(-1)!, "tripo-app").status).toEqual({ state: "signing-in", url: "https://oauth.tripo3d.ai/oauth2/auth?x=1" });
    accounts.cancelSignIn("tripo-app");
    expect(w.tripoCalls).toEqual(["cancel"]);
  });

  it("a refused sign-out (3D Suite is working) leaves the line signed in, with the reason", async () => {
    const w = world({ tripo: { state: "connected", tools: [] } });
    const d = deps(w);
    d.tripo!.signOut = vi.fn(async () => {
      throw new Error("3D Suite is working on a request. Stop it first.");
    });
    const accounts = createAccounts(d);
    const rows = await accounts.signOut("tripo-app");
    expect(line(rows, "tripo-app").status).toEqual({ state: "signed-in", note: "3D Suite is working on a request. Stop it first." });
  });
});

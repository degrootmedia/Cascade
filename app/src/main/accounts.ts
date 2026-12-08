/**
 * Settings → Models & Providers → Accounts: the state of every sign-in the registry lists (`shared/accounts.ts`), and
 * signing in, out and switching. One adapter per kind:
 *   - `cli`: the CLI's own commands (`<bin> <login…>` opens the browser and waits; `<bin> <logout…>`); the status is the
 *     CLI's account reply.
 *   - `mcp`: the MCP manager's per-server sign-in and sign-out (OAuth, the app's own loopback callback). The server is
 *     found in the MCP list by its host; "Add" puts it there.
 *   - `app`: Tripo's own connection (3D Suite), the same one 3D Suite's button drives.
 *
 * Nothing here opens a browser except a click on Sign in or Switch account. Reading the states never waits for a
 * sign-in, and one slow vendor never holds up another: each line is told as soon as its own check ends.
 *
 * Everything outside is injected (`AccountsDeps`), so the tests drive it with stand-ins.
 */
import type { MediaProviderId } from "../shared/ipc.js";
import type { Model3dTripo } from "../shared/model3d.js";
import {
  ACCOUNT_VENDORS,
  accountFromJson,
  accountSignIns,
  findAccountSignIn,
  findMcpEntry,
  type AccountRow,
  type AccountSignInSpec,
  type AccountState,
  type AccountVendor,
  type AccountWorkspace,
} from "../shared/accounts.js";
import { parseJsonLooseObject } from "../shared/prompt-grammar.js";
import type { McpServerConfig, McpServerStatus, McpSignInOptions } from "./mcp.js";

/** How long a CLI sign-in waits for the browser. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
/** How long the account line waits for a server's "who is signed in" tool. */
const ACCOUNT_TOOL_TIMEOUT_MS = 15_000;

export interface CliSignInRun {
  done: Promise<{ code: number | null; output: string; cancelled: boolean; timedOut: boolean }>;
  cancel(): void;
}

export interface AccountsDeps {
  cli: {
    /** The CLI's binary, resolved again (a CLI installed after the app started is found), or null. */
    binary(spec: AccountSignInSpec): Promise<string | null>;
    /** The CLI's account reply: signed in or not, and who; or signed in with a workspace still to choose. */
    status(
      spec: AccountSignInSpec,
      binary: string
    ): Promise<{ authenticated: boolean; account: string | null; plan?: string | null; credits?: number | null; needsWorkspace?: boolean; workspaces?: AccountWorkspace[] }>;
    /** Choose the account's billing workspace; throws when the CLI has no such command or refuses. */
    setWorkspace(spec: AccountSignInSpec, binary: string, workspaceId: string): Promise<void>;
    /** Start the sign-in command (it waits for the browser). */
    signIn(binary: string, args: string[], opts: { timeoutMs: number; onUrl(url: string): void }): CliSignInRun;
    /** Run a short command (the sign-out). */
    run(binary: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }>;
  };
  mcp: {
    serverEntries(): Record<string, McpServerConfig>;
    getStatuses(): McpServerStatus[];
    signInState(name: string): { tokens: boolean; signedOut: boolean };
    signIn(name: string, opts: McpSignInOptions): Promise<McpServerStatus>;
    signOut(name: string): Promise<void>;
    addUrlServer(name: string, url: string): void;
    callRaw(name: string, tool: string, args: Record<string, unknown>): Promise<string>;
  };
  /** Tripo's connection (3D Suite), or null when the app has none. */
  tripo: {
    state(): Model3dTripo;
    signIn(opts?: { promptLogin?: boolean }): Promise<void>;
    cancelSignIn(): void;
    signOut(): Promise<void>;
  } | null;
  /** Jobs started on a vendor's account that have not finished (running, or interrupted and waiting to be fetched). */
  openJobs(spec: AccountSignInSpec): number;
  /** The lines changed: every window's Accounts section. */
  changed(rows: AccountRow[]): void;
  /** Signed in, out, or switched: the vendor's models, credits and the agents' tools follow. */
  signInChanged(spec: AccountSignInSpec): void;
  log?(line: string): void;
}

/** A sign-in's error in the person's words. */
export function signInErrorText(vendor: string, e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: unknown })?.code;
  if (code === "access_denied") return `Sign-in to ${vendor} was declined in the browser.`;
  if (code === "state_mismatch") return "The browser came back from a sign-in Cascade did not start. Try again.";
  if (/sign-in cancelled/i.test(m)) return `Sign-in to ${vendor} was cancelled.`;
  if (/sign-in timed out/i.test(m)) return `Sign-in to ${vendor} timed out: the browser did not come back to Cascade. Try again.`;
  if (/callback server failed/i.test(m)) return "Another sign-in is still waiting for its browser. Finish or cancel it, then try again.";
  return m.replace(/^Error:\s*/, "").slice(0, 400);
}

/** The last line a CLI printed that says something (its error), without colour codes. */
function lastLine(output: string): string {
  // eslint-disable-next-line no-control-regex
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? "").slice(0, 300);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createAccounts(deps: AccountsDeps) {
  const states = new Map<string, AccountState>();
  /** Sign-ins under way, by sign-in id: how to cancel each, and whether it is a switch. */
  const running = new Map<string, { cancel(): void; switching?: boolean }>();
  /** Bumped by each sign-in, sign-out and check: a check that ends after a newer one is dropped. */
  const generation = new Map<string, number>();
  const bump = (id: string): number => {
    const n = (generation.get(id) ?? 0) + 1;
    generation.set(id, n);
    return n;
  };

  const rowOf = (vendor: AccountVendor, spec: AccountSignInSpec): AccountRow => {
    const mcpEntry = spec.mcp ? findMcpEntry(deps.mcp.serverEntries(), spec.mcp.url) : null;
    let openJobs = 0;
    try {
      openJobs = deps.openJobs(spec);
    } catch {
      /* a count that cannot be read is no reason to hide the line */
    }
    return {
      id: spec.id,
      kind: spec.kind,
      vendorId: vendor.id,
      vendorLabel: vendor.label,
      website: vendor.website,
      purpose: spec.purpose,
      via: spec.via,
      status: states.get(spec.id) ?? { state: "checking" },
      openJobs,
      promptLogin: !!spec.promptLogin,
      ...(mcpEntry ? { serverName: mcpEntry.name } : {}),
      ...(spec.cli ? { install: spec.cli.install } : {}),
    };
  };
  const rows = (): AccountRow[] => ACCOUNT_VENDORS.flatMap((v) => v.signIns.map((s) => rowOf(v, s)));
  let lastJobCounts = "";
  const emit = (): void => deps.changed(rows());
  const set = (id: string, state: AccountState): void => {
    states.set(id, state);
    emit();
  };

  function tripoState(t: Model3dTripo): AccountState {
    switch (t.state) {
      case "signed-out":
        return { state: "signed-out", ...(t.message ? { note: t.message } : {}) };
      case "signing-in":
        return { state: "signing-in", ...(t.url ? { url: t.url } : {}) };
      case "signed-in":
      case "connecting":
      case "connected":
        return { state: "signed-in" };
      case "error":
        return { state: "error", message: t.message };
    }
  }

  /** Who is signed in to an MCP server, from its account tool, when it has one. Never throws. */
  async function mcpIdentity(spec: AccountSignInSpec, name: string): Promise<{ account?: string; plan?: string; credits?: number }> {
    if (!spec.mcp?.accountTool) return {};
    try {
      return accountFromJson(parseJsonLooseObject(await withTimeout(deps.mcp.callRaw(name, spec.mcp.accountTool, {}), ACCOUNT_TOOL_TIMEOUT_MS)));
    } catch {
      return {};
    }
  }

  /** Read one sign-in's state now (no browser, no waiting on a sign-in). */
  async function read(vendor: AccountVendor, spec: AccountSignInSpec): Promise<AccountState> {
    if (spec.kind === "cli" && spec.cli) {
      const binary = await deps.cli.binary(spec);
      if (!binary) return { state: "unavailable", reason: `The ${spec.cli.name} CLI is not installed.`, fix: "install-cli" };
      const s = await deps.cli.status(spec, binary);
      if (!s.authenticated) return { state: "signed-out" };
      if (s.needsWorkspace) {
        const workspaces = (s.workspaces ?? []).map(({ id, name, plan, credits }) => ({ id, name, plan, credits }));
        return { state: "signed-in", workspaces };
      }
      return {
        state: "signed-in",
        ...(s.account ? { account: s.account } : {}),
        ...(s.plan ? { plan: s.plan } : {}),
        ...(typeof s.credits === "number" ? { credits: s.credits } : {}),
      };
    }
    if (spec.kind === "mcp" && spec.mcp) {
      const entry = findMcpEntry(deps.mcp.serverEntries(), spec.mcp.url);
      if (!entry) return { state: "unavailable", reason: `${vendor.label}'s MCP server is not in the MCP servers list.`, fix: "add-mcp" };
      if (entry.disabled) return { state: "unavailable", reason: `"${entry.name}" is turned off in MCP Servers.`, fix: "enable-mcp" };
      const status = deps.mcp.getStatuses().find((s) => s.name === entry.name);
      const auth = deps.mcp.signInState(entry.name);
      if (status?.status === "signed-out" || auth.signedOut) return { state: "signed-out" };
      if (status?.status === "connected") return { state: "signed-in", ...(await mcpIdentity(spec, entry.name)) };
      if (auth.tokens) return { state: "signed-in", note: status?.error ? `Not connected: ${status.error}` : "Not connected yet." };
      if (status?.status === "error") return { state: "signed-out", note: status.error ?? "Not connected." };
      return { state: "signed-out" };
    }
    if (spec.kind === "app") {
      if (!deps.tripo) return { state: "unavailable", reason: "Not available in this build." };
      return tripoState(deps.tripo.state());
    }
    return { state: "unavailable", reason: "Unknown kind of sign-in." };
  }

  /**
   * A sign-in of ours is under way, and its line is ours to tell. Not Tripo's: its connection tells its own state (a
   * sign-in started from 3D Suite included), which is read as it changes.
   */
  const ownsLine = (spec: AccountSignInSpec): boolean => running.has(spec.id) && spec.kind !== "app";

  /** Check one sign-in and tell the windows; dropped when a newer action on it started meanwhile. */
  async function check(vendor: AccountVendor, spec: AccountSignInSpec): Promise<void> {
    if (ownsLine(spec)) return;
    const gen = bump(spec.id);
    let next: AccountState;
    try {
      next = await read(vendor, spec);
    } catch (e) {
      next = { state: "error", message: signInErrorText(vendor.label, e) };
    }
    if (generation.get(spec.id) !== gen || ownsLine(spec)) return;
    if (next.state === "signing-in" && running.get(spec.id)?.switching) next = { ...next, switching: true };
    set(spec.id, next);
  }

  let refreshing: Promise<void> | null = null;
  /** Check every sign-in at once; each line is told when its own check ends. */
  function refresh(): Promise<void> {
    if (refreshing) return refreshing;
    refreshing = Promise.all(ACCOUNT_VENDORS.flatMap((v) => v.signIns.map((s) => check(v, s)))).then(
      () => undefined,
      () => undefined
    );
    void refreshing.finally(() => (refreshing = null));
    return refreshing;
  }

  function lookup(id: unknown): { vendor: AccountVendor; spec: AccountSignInSpec } {
    const found = findAccountSignIn(id);
    if (!found) throw new Error("Unknown sign-in.");
    return found;
  }

  /** The MCP server's name in the list, added first when it is not there. */
  function mcpServer(vendor: AccountVendor, spec: AccountSignInSpec): string {
    const m = spec.mcp!;
    const entry = findMcpEntry(deps.mcp.serverEntries(), m.url);
    if (entry?.disabled) throw new Error(`"${entry.name}" is turned off. Turn it on in Tools & Integrations → MCP Servers first.`);
    if (entry) return entry.name;
    if (deps.mcp.serverEntries()[m.name]) {
      throw new Error(`The MCP list already has a server named "${m.name}" that is not ${vendor.label}'s. Rename it in MCP Servers, then try again.`);
    }
    deps.mcp.addUrlServer(m.name, m.url);
    deps.log?.(`[accounts] added ${vendor.label}'s MCP server as "${m.name}"`);
    return m.name;
  }

  /**
   * Sign in through the browser; `switchAccount` signs out first and asks the vendor's page to ask who you are (where
   * the app opens that page itself). Resolves with the lines when the sign-in has ended, however it ended; the line
   * says how.
   */
  async function signIn(id: unknown, opts: { switchAccount?: boolean } = {}): Promise<AccountRow[]> {
    const { vendor, spec } = lookup(id);
    if (running.has(spec.id)) return rows();
    bump(spec.id);
    const switching = !!opts.switchAccount;
    let note: string | null = null;
    try {
      if (spec.kind === "cli" && spec.cli) {
        const binary = await deps.cli.binary(spec);
        if (!binary) throw new Error(`The ${spec.cli.name} CLI is not installed.`);
        if (switching) await deps.cli.run(binary, spec.cli.logout);
        set(spec.id, { state: "signing-in", switching });
        const run = deps.cli.signIn(binary, spec.cli.login, {
          timeoutMs: SIGN_IN_TIMEOUT_MS,
          onUrl: (url) => set(spec.id, { state: "signing-in", url, switching }),
        });
        running.set(spec.id, run);
        const r = await run.done;
        if (r.cancelled) note = `Sign-in to ${vendor.label} was cancelled.`;
        else if (r.timedOut) note = `Sign-in to ${vendor.label} timed out: the browser did not come back. Try again.`;
        else if (r.code !== 0) note = lastLine(r.output) || `The ${spec.cli.name} CLI could not sign in (exit code ${r.code ?? "none"}).`;
      } else if (spec.kind === "mcp" && spec.mcp) {
        const name = mcpServer(vendor, spec);
        if (switching) await deps.mcp.signOut(name);
        set(spec.id, { state: "signing-in", switching });
        const abort = new AbortController();
        running.set(spec.id, { cancel: () => abort.abort() });
        await deps.mcp.signIn(name, {
          signal: abort.signal,
          promptLogin: switching && !!spec.promptLogin,
          onUrl: (url) => set(spec.id, { state: "signing-in", url, switching }),
        });
      } else if (spec.kind === "app") {
        const tripo = deps.tripo;
        if (!tripo) throw new Error("Not available in this build.");
        if (switching) await tripo.signOut();
        running.set(spec.id, { cancel: () => tripo.cancelSignIn(), switching });
        set(spec.id, { state: "signing-in", switching });
        await tripo.signIn({ promptLogin: switching && !!spec.promptLogin });
        // Tripo's connection keeps its own reason when it did not sign in.
        const after = tripo.state();
        if (after.state === "signed-out" && after.message) note = after.message;
        if (after.state === "error") note = after.message;
      }
    } catch (e) {
      note = signInErrorText(vendor.label, e);
      deps.log?.(`[accounts] ${spec.id} sign-in did not finish: ${note}`);
    } finally {
      running.delete(spec.id);
    }
    deps.signInChanged(spec);
    await check(vendor, spec);
    if (note) addNote(spec.id, note);
    return rows();
  }

  /** Why the last action did not do what was asked, on the line as it now is (signed out, still signed in, ...). */
  function addNote(id: string, note: string): void {
    const now = states.get(id);
    if (now?.state === "signed-out" || now?.state === "signed-in" || now?.state === "unavailable") set(id, { ...now, note });
    else set(id, { state: "error", message: note });
  }

  function cancelSignIn(id: unknown): void {
    const found = findAccountSignIn(id);
    if (!found) return;
    // Tripo's sign-in may have been started from 3D Suite: its connection cancels whichever it is.
    if (found.spec.kind === "app") deps.tripo?.cancelSignIn();
    else running.get(found.spec.id)?.cancel();
  }

  /** Sign out on this computer (the CLI signs out its own way). Resolves with the lines. */
  async function signOut(id: unknown): Promise<AccountRow[]> {
    const { vendor, spec } = lookup(id);
    running.get(spec.id)?.cancel();
    bump(spec.id);
    let note: string | null = null;
    try {
      if (spec.kind === "cli" && spec.cli) {
        const binary = await deps.cli.binary(spec);
        if (!binary) throw new Error(`The ${spec.cli.name} CLI is not installed.`);
        const r = await deps.cli.run(binary, spec.cli.logout);
        if (r.code !== 0) note = lastLine(`${r.stdout}\n${r.stderr}`) || `The ${spec.cli.name} CLI could not sign out.`;
      } else if (spec.kind === "mcp" && spec.mcp) {
        const entry = findMcpEntry(deps.mcp.serverEntries(), spec.mcp.url);
        if (entry) await deps.mcp.signOut(entry.name);
      } else if (spec.kind === "app") {
        await deps.tripo?.signOut();
      }
    } catch (e) {
      note = signInErrorText(vendor.label, e);
    }
    deps.signInChanged(spec);
    await check(vendor, spec);
    if (note) addNote(spec.id, note);
    return rows();
  }

  /**
   * Choose the billing workspace of a CLI account that has to have one. Only a workspace the line was offered (the
   * CLI's own list): the id goes to the CLI as an argument. Resolves with the lines, the account read again.
   */
  async function setWorkspace(id: unknown, workspaceId: unknown): Promise<AccountRow[]> {
    const { vendor, spec } = lookup(id);
    if (spec.kind !== "cli") throw new Error(`${vendor.label} (${spec.purpose}) has no workspace to choose here.`);
    const now = states.get(spec.id);
    const offered = now?.state === "signed-in" ? (now.workspaces ?? []) : [];
    if (typeof workspaceId !== "string" || !offered.some((w) => w.id === workspaceId)) {
      throw new Error("That workspace is not one this account offered. Check again, then choose.");
    }
    bump(spec.id);
    let note: string | null = null;
    try {
      const binary = await deps.cli.binary(spec);
      if (!binary) throw new Error(`The ${spec.cli?.name ?? vendor.label} CLI is not installed.`);
      await deps.cli.setWorkspace(spec, binary, workspaceId);
      deps.log?.(`[accounts] ${spec.id}: chose a workspace`);
    } catch (e) {
      note = e instanceof Error ? e.message : String(e);
    }
    deps.signInChanged(spec);
    await check(vendor, spec);
    if (note) addNote(spec.id, note);
    return rows();
  }

  return {
    /** The lines as known now; `fresh` (or a line never read) checks again, and each line is told when it is read. */
    list(fresh = false): AccountRow[] {
      if (fresh || ACCOUNT_VENDORS.some((v) => v.signIns.some((s) => !states.has(s.id)))) void refresh();
      return rows();
    },
    refresh,
    signIn,
    cancelSignIn,
    signOut,
    setWorkspace,
    /** Something outside changed one kind's state (the MCP list reloaded, 3D Suite's Tripo button): read those again. */
    recheck(kind: AccountSignInSpec["kind"]): void {
      for (const v of ACCOUNT_VENDORS) for (const s of v.signIns) if (s.kind === kind) void check(v, s);
    },
    /** The job ledger changed: the lines are told only when a line's count of open jobs changed. */
    jobsChanged(): void {
      // Counted alone (the ledger is in memory): the whole lines read the MCP list from disk.
      const counts = accountSignIns()
        .map((s) => {
          try {
            return `${s.id}:${deps.openJobs(s)}`;
          } catch {
            return `${s.id}:0`;
          }
        })
        .join(",");
      if (counts === lastJobCounts) return;
      lastJobCounts = counts;
      emit();
    },
  };
}

export type Accounts = ReturnType<typeof createAccounts>;

/** Media-provider id of a sign-in, for the job count (Tripo's jobs are 3D Suite's). */
export function accountJobProvider(spec: AccountSignInSpec): MediaProviderId | "model3d" | null {
  if (spec.mediaProvider) return spec.mediaProvider;
  return spec.kind === "app" ? "model3d" : null;
}

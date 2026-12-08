import { useEffect, useMemo, useState, type ReactElement } from "react";
import type { AccountRow, AccountWorkspace } from "../../../../../shared/accounts.js";
import { confirmDestructive } from "../../ConfirmDialog.js";
import { openSettings } from "../open-settings.js";
import { useSettings } from "../context.js";
import { SettingField } from "../SettingField.js";

/** "3 jobs" / "1 job". */
const jobsText = (n: number): string => `${n} job${n === 1 ? "" : "s"}`;

/**
 * A sign-in or sign-out ended: the top bar's media status and the open model pickers read again now (they listen for
 * this, not for main's models broadcast), since another account can have other models and credits.
 */
const accountChanged = (): void => void window.dispatchEvent(new Event("cascade:media-provider-changed"));

/** The status words of a line. Exported for tests. */
export function accountStatusText(row: AccountRow): string {
  const s = row.status;
  switch (s.state) {
    case "checking":
      return "Checking…";
    case "unavailable":
      return s.reason;
    case "signed-out":
      return "Signed out";
    case "signing-in":
      return s.switching ? "Switching account: waiting for the browser…" : "Waiting for the browser…";
    case "signed-in": {
      if (s.workspaces) return "Signed in · choose a workspace";
      const who = s.account ? `Signed in as ${s.account}` : "Signed in";
      const extras = [s.plan, typeof s.credits === "number" ? `${Math.round(s.credits).toLocaleString()} credits` : null].filter(Boolean);
      return [who, ...extras].join(" · ");
    }
    case "error":
      return s.message;
  }
}

/** A workspace as its option reads: its name (or the start of its id), plan and credits. Exported for tests. */
export function workspaceLabel(w: AccountWorkspace): string {
  const credits = typeof w.credits === "number" ? `${Math.round(w.credits).toLocaleString()} credits` : null;
  return [w.name ?? `Workspace ${w.id.slice(0, 8)}`, w.plan, credits].filter(Boolean).join(" · ");
}

/** What "Switch account" can and cannot do about the browser's own session. Exported for tests. */
export function switchAccountHint(row: AccountRow): string {
  const site = row.website.replace(/^https?:\/\//, "");
  return row.promptLogin
    ? `${row.vendorLabel}'s page should ask you to sign in: choose the other account there. If it signs you straight back in, sign out on ${site} first.`
    : `The ${row.vendorLabel} CLI opens its own sign-in page. If your browser is still signed in to ${site}, it signs you back in to the same account: sign out on ${site} first.`;
}

/**
 * Settings → Models & Providers → Accounts: every outside account the app signs in to (shared/accounts.ts), one card
 * per vendor and one line per sign-in, each with Sign in, Switch account and Sign out. Lines change as main tells them
 * (`onAccountsChanged`): a check that ends, a sign-in in the browser, 3D Suite's own Tripo button.
 */
export function AccountsSection() {
  const { setError } = useSettings();
  const [rows, setRows] = useState<AccountRow[]>([]);
  const [checking, setChecking] = useState(false);
  /** Lines with a sign-out or a switch being asked for (their buttons wait). */
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  /** The workspace picked on a line that has to choose one (the first offered until another is picked). */
  const [picked, setPicked] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    const off = window.cascade.onAccountsChanged((next) => {
      if (live) setRows(next);
    });
    void window.cascade
      .listAccounts(true)
      .then((next) => {
        if (live) setRows(next);
      })
      .catch((e) => setError(String(e)));
    return () => {
      live = false;
      off();
    };
  }, [setError]);

  const vendors = useMemo(() => {
    const out: { id: string; label: string; website: string; rows: AccountRow[] }[] = [];
    for (const r of rows) {
      let v = out.find((x) => x.id === r.vendorId);
      if (!v) out.push((v = { id: r.vendorId, label: r.vendorLabel, website: r.website, rows: [] }));
      v.rows.push(r);
    }
    return out;
  }, [rows]);

  const mark = (id: string, on: boolean): void =>
    setPending((p) => {
      const next = new Set(p);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** Jobs still open on this account: say what leaving it means, and let the person decide. */
  async function okToLeave(row: AccountRow, verb: "Sign out" | "Switch account"): Promise<boolean> {
    if (row.openJobs <= 0) return true;
    return confirmDestructive({
      title: verb === "Sign out" ? `Sign out of ${row.vendorLabel} (${row.purpose})?` : `Switch the ${row.vendorLabel} account (${row.purpose})?`,
      body: `${jobsText(row.openJobs)} started on this account ${row.openJobs === 1 ? "has" : "have"} not finished. Another account cannot fetch ${row.openJobs === 1 ? "it" : "them"}; signed back in to this account, ${row.openJobs === 1 ? "it" : "they"} can be fetched again.`,
      confirmLabel: verb,
    });
  }

  async function signIn(row: AccountRow, switchAccount = false): Promise<void> {
    setError(null);
    if (switchAccount && !(await okToLeave(row, "Switch account"))) return;
    // The line tells the sign-in as it goes (main pushes it); the reply is its end.
    void window.cascade
      .signInAccount(row.id, { switchAccount })
      .then((next) => {
        setRows(next);
        accountChanged();
      })
      .catch((e) => setError(String(e)));
  }

  async function signOut(row: AccountRow): Promise<void> {
    setError(null);
    if (!(await okToLeave(row, "Sign out"))) return;
    mark(row.id, true);
    try {
      setRows(await window.cascade.signOutAccount(row.id));
      accountChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      mark(row.id, false);
    }
  }

  async function useWorkspace(row: AccountRow, workspaceId: string): Promise<void> {
    setError(null);
    mark(row.id, true);
    try {
      setRows(await window.cascade.setAccountWorkspace(row.id, workspaceId));
      accountChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      mark(row.id, false);
    }
  }

  async function checkAgain(): Promise<void> {
    setChecking(true);
    try {
      setRows(await window.cascade.listAccounts(true));
    } catch (e) {
      setError(String(e));
    } finally {
      setChecking(false);
    }
  }

  function actions(row: AccountRow) {
    const s = row.status;
    const busy = pending.has(row.id);
    switch (s.state) {
      case "checking":
        return null;
      case "unavailable":
        if (s.fix === "install-cli") return <button onClick={() => openSettings("cli-tools")}>CLI Tools</button>;
        if (s.fix === "add-mcp") return <button onClick={() => void signIn(row)}>Add and sign in</button>;
        if (s.fix === "enable-mcp" || s.fix === "fix-mcp") return <button onClick={() => openSettings("mcp")}>MCP Servers</button>;
        return null;
      case "signed-out":
        return <button onClick={() => void signIn(row)}>Sign in</button>;
      case "signing-in":
        return <button onClick={() => window.cascade.cancelAccountSignIn(row.id)}>Cancel</button>;
      case "signed-in":
        return (
          <>
            <button onClick={() => void signIn(row, true)} disabled={busy}>
              Switch account
            </button>
            <button onClick={() => void signOut(row)} disabled={busy}>
              {busy ? "Signing out…" : "Sign out"}
            </button>
          </>
        );
      case "error":
        return (
          <>
            <button onClick={() => void signIn(row)} disabled={busy}>
              Sign in
            </button>
            <button onClick={() => void signOut(row)} disabled={busy}>
              Sign out
            </button>
          </>
        );
    }
  }

  function notes(row: AccountRow) {
    const s = row.status;
    const out: ReactElement[] = [];
    if (s.state === "signing-in") {
      if (s.url) {
        out.push(
          <p key="url" className="hint">
            The browser did not open?{" "}
            <a href={s.url} target="_blank" rel="noreferrer">
              Open the sign-in page
            </a>
          </p>
        );
      }
      if (s.switching) out.push(<p key="switch" className="hint">{switchAccountHint(row)}</p>);
    }
    if (s.state === "signed-in" && s.workspaces) {
      const options = s.workspaces;
      const choice = options.some((w) => w.id === picked[row.id]) ? picked[row.id] : options[0]?.id;
      out.push(
        <div key="workspace" className="account-workspace">
          <p className="hint">
            {row.vendorLabel} runs this account through a workspace, and none is chosen yet: it cannot generate or show its credits until one is.
            {options.length === 0 && (
              <>
                {" "}
                {row.vendorLabel} listed none for it: run <code>{row.vendorLabel.toLowerCase()} workspace list</code> in a terminal, or sign in with another account.
              </>
            )}
          </p>
          {choice && (
            <div className="row">
              <select aria-label="Workspace" value={choice} onChange={(e) => setPicked((p) => ({ ...p, [row.id]: e.target.value }))} disabled={pending.has(row.id)}>
                {options.map((w) => (
                  <option key={w.id} value={w.id}>
                    {workspaceLabel(w)}
                  </option>
                ))}
              </select>
              <button className="primary" onClick={() => void useWorkspace(row, choice)} disabled={pending.has(row.id)}>
                {pending.has(row.id) ? "Choosing…" : "Use workspace"}
              </button>
            </div>
          )}
        </div>
      );
    }
    if ((s.state === "signed-in" || s.state === "signed-out" || s.state === "unavailable") && s.note) {
      out.push(
        <p key="note" className={s.state === "signed-in" ? "hint account-warn" : "hint"}>
          {s.note}
        </p>
      );
    }
    if (s.state === "unavailable" && s.fix === "install-cli" && row.install) {
      out.push(
        <p key="install" className="hint">
          Install it ({/^https?:/.test(row.install) ? <a href={row.install} target="_blank" rel="noreferrer">{row.install}</a> : <code>{row.install}</code>}) or set its path in CLI Tools.
        </p>
      );
    }
    if (row.openJobs > 0 && (s.state === "signed-in" || s.state === "error")) {
      out.push(
        <p key="jobs" className="hint">
          {jobsText(row.openJobs)} on this account {row.openJobs === 1 ? "is" : "are"} not finished yet.
        </p>
      );
    }
    return out;
  }

  return (
    <>
      <SettingField
        label="Accounts"
        help="Each sign-in is kept apart on this computer, so each can be on a different account. Signing in opens your browser; nothing else here does."
      >
        <div className="row account-toolbar">
          <button onClick={() => void checkAgain()} disabled={checking}>
            {checking ? "Checking…" : "Check again"}
          </button>
        </div>
      </SettingField>
      <div className="account-list">
        {vendors.map((v) => (
          <section key={v.id} className="account-card" data-testid={`account-${v.id}`}>
            <div className="account-card-head">
              <span className="account-vendor">{v.label}</span>
              <a className="account-site" href={v.website} target="_blank" rel="noreferrer">
                {v.website.replace(/^https?:\/\//, "")}
              </a>
            </div>
            {v.rows.map((row) => (
              <div key={row.id} className={`account-line ${row.status.state}${row.status.state === "signed-in" && (row.status.note || row.status.workspaces) ? " warn" : ""}`} data-testid={`account-line-${row.id}`}>
                <div className="account-line-head">
                  <span className="mcp-dot account-dot" />
                  <span className="account-purpose">{row.purpose}</span>
                  <span className="mcp-badge">{row.via}</span>
                  {row.serverName && <span className="account-server" title="Its name in MCP Servers">{row.serverName}</span>}
                  <span className="account-status" role="status">
                    {accountStatusText(row)}
                  </span>
                  <div className="account-actions">{actions(row)}</div>
                </div>
                {notes(row)}
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

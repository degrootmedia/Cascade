/**
 * A chat's cost can change while the window has not opened it: naming a chat from the sidebar pays for a title
 * call (review, 2026-12-05). That update must not stand in for the chat's transcript: opening the chat afterwards
 * still loads what it holds. Mounts the real `App`.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { App } from "../src/renderer/src/App.js";
import type { AgentEventIpc, DisplayItem, SessionMeta } from "../src/shared/ipc.js";
import type { ChatUsageTotal } from "../src/shared/usage.js";

const g = globalThis as Record<string, any>;
let container: HTMLElement;
let root: Root | null = null;
let emit: (p: { sessionId: string; event: AgentEventIpc }) => void = () => {};
let loaded: string[];
let synced: Array<[string, DisplayItem[]]>;

const OLD: DisplayItem[] = [
  { kind: "user", text: "Which lens did we settle on?" },
  { kind: "assistant", text: "The 35mm, for every wide shot." },
];
const now = new Date().toISOString();
const SESSIONS: SessionMeta[] = [
  { id: "s1", title: "New chat", updatedAt: now, preview: "" },
  { id: "old", title: "Lens notes", updatedAt: now, preview: "Which lens did we settle on?" },
];
const TOTAL: ChatUsageTotal = {
  total: { calls: 3, input: 200, cacheRead: 900, cacheWrite: 100, output: 80, costUsd: 0.004, hasCost: true, credits: 0 },
  estimateUsd: 0,
  since: null,
};

function installCascade() {
  loaded = [];
  synced = [];
  g.window.cascade = {
    getSettings: async () => ({ hasApiKey: true, model: "m1", accent: "blue" }),
    listSessions: async () => SESSIONS,
    getCredits: async () => null,
    getVoiceEnabled: async () => false,
    getVoiceStatus: async () => ({ available: false, binary: null, model: "base.en", modelReady: false, downloading: false }),
    listAgents: async () => [],
    getSessionAgent: async () => null,
    getWorkspaceState: async () => ({ workspace: null, followProduction: false, production: null }),
    getRecentWorkspaces: async () => [],
    getCurrentSessionId: async () => "s1",
    getPlanMode: async () => false,
    getAutonomousMode: async () => false,
    getWorkspaceInstructions: async () => null,
    getSessionTodos: async (id: string) => ({ sessionId: id, updatedAt: "", items: [] }),
    getSessionGoal: async (id: string) => ({ sessionId: id, goal: "", status: "active", updatedAt: "" }),
    getChatUsage: async () => TOTAL,
    listModels: async () => ({ ok: false, models: [] }),
    getMediaProvider: async () => "openart",
    getMediaCredits: async () => ({ openart: null, "higgsfield-cli": null, "openart-cli": null }),
    listMediaProviders: async () => [{ id: "openart", displayName: "OpenArt", available: true }],
    setMediaProvider: async () => {},
    activateSession: () => {},
    loadSession: async (id: string) => {
      loaded.push(id);
      return id === "old" ? OLD : [];
    },
    sendMessage: async () => {},
    syncDisplay: (id: string, items: DisplayItem[]) => {
      synced.push([id, items]);
    },
    onWorkspaceChanged: () => () => {},
    onOpenSettings: () => () => {},
    onAgentSwitched: () => () => {},
    onAgentEvent: (fn: typeof emit) => {
      emit = fn;
      return () => {};
    },
    onApprovalRequest: () => () => {},
    onApprovalCancel: () => () => {},
    onVerificationRequest: () => () => {},
    onVerificationCancel: () => () => {},
    onSessionRenamed: () => () => {},
    onMentionAdded: () => () => {},
    onTodosChanged: () => () => {},
    onGoalChanged: () => () => {},
  };
}

async function flush() {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

beforeEach(() => {
  installCascade();
  try { g.localStorage?.setItem("cascade.view", "chat"); } catch { /* ignore */ }
  g.window.HTMLElement.prototype.scrollIntoView = () => {};
  container = g.document.createElement("div");
  g.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  container.remove();
  try { g.localStorage?.removeItem("cascade.view"); } catch { /* ignore */ }
  delete g.window.HTMLElement.prototype.scrollIntoView;
});

describe("a cost update for a chat the window has not opened", () => {
  it("does not blank the chat: opening it still loads its transcript", async () => {
    await act(async () => { root!.render(createElement(App)); });
    await flush();
    // The title call for the unopened chat was paid for (a rename from the sidebar): its new total arrives.
    act(() => emit({ sessionId: "old", event: { type: "chat-usage", chat: TOTAL } as AgentEventIpc }));
    await flush();

    const item = [...container.querySelectorAll<HTMLButtonElement>(".session-item")].find((b) => b.title === "Lens notes");
    expect(item, "the old chat in the sidebar").toBeTruthy();
    await act(async () => { item!.click(); });
    await flush();

    expect(loaded).toContain("old");
    expect(container.textContent).toContain("The 35mm, for every wide shot.");
  });

  it("a reply's usage line for a chat the window has not loaded does not overwrite what is saved (second review, 2026-12-05)", async () => {
    await act(async () => { root!.render(createElement(App)); });
    await flush();
    // A reply ending in a chat this window never loaded (the window was reloaded while it ran).
    act(() => emit({ sessionId: "old", event: { type: "turn-usage", calls: [], estimateUsd: null, chat: TOTAL } as AgentEventIpc }));
    await flush();
    expect(synced.filter(([id]) => id === "old")).toEqual([]);
  });
});

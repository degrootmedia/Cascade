/**
 * The suites' message box, AssistantComposer (tasks/todo.md, A4): @ tags a production reference as a chip; Enter
 * sends, or picks the highlighted tag while the @ menu is open; Shift+Enter makes a new line; Stop replaces Send while
 * the assistant works; one status line says the last request's cost and the model. And the suites' transcript shows
 * a person's tags as chips.
 */
import { describe, expect, it } from "vitest";
import { createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { AssistantComposer, type ComposerCost } from "../src/renderer/src/components/AssistantComposer.js";
import { REF_TAG_SURFACES } from "../src/renderer/src/components/production/ref-tag-menu.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import type { PromptReference } from "../src/renderer/src/components/production/references.js";

// jsdom lays nothing out: the @ menu's caret position and the transcript's scroll get stand-ins.
const { Range: DomRange } = window as unknown as { Range: typeof globalThis.Range };
if (!DomRange.prototype.getBoundingClientRect) DomRange.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => undefined;

const REFS: PromptReference[] = [
  { id: "r1", name: "Logo", aliases: ["Brand mark"], artwork: "cascade-media://p/references/logo.png" },
  { id: "r2", name: "Lobby", artwork: "" },
  { id: "r3", name: "Theme", artwork: "", media: "audio" },
];

interface H {
  root: Root;
  host: HTMLDivElement;
  box: HTMLElement;
  value(): string;
  sent: string[];
  stops: number;
  rerender(props: Partial<Props>): void;
}
interface Props {
  busy: boolean;
  canSendEmpty: boolean;
  model: string;
  cost: ComposerCost | null;
  onPaste?: (e: React.ClipboardEvent<HTMLDivElement>) => void;
}

function render(initial = "", props: Partial<Props> = {}): H {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let latest = initial;
  const h = { sent: [] as string[], stops: 0 } as H;
  let current: Props = { busy: false, canSendEmpty: false, model: "anthropic/claude-sonnet-5-5", cost: null, ...props };
  let bump!: () => void;
  function Wrapper(): ReactElement {
    const [v, setV] = useState(initial);
    const [, setTick] = useState(0);
    bump = () => setTick((n) => n + 1);
    latest = v;
    return createElement(AssistantComposer, {
      value: v,
      onChange: setV,
      references: REFS,
      tagSurface: REF_TAG_SURFACES.mographChat,
      placeholder: "Describe a video",
      ariaLabel: "Message to Mograph Suite",
      busy: current.busy,
      canSendEmpty: current.canSendEmpty,
      onSend: () => {
        h.sent.push(latest);
        setV("");
      },
      onStop: () => (h.stops += 1),
      attach: { title: "Attach", onClick: () => {} },
      onPaste: current.onPaste,
      cost: current.cost,
      costTestId: "the-cost",
      model: current.model,
    });
  }
  act(() => root.render(createElement(Wrapper)));
  h.root = root;
  h.host = host;
  h.box = host.querySelector('[role="textbox"]') as HTMLElement;
  h.value = () => latest;
  h.rerender = (p) => {
    current = { ...current, ...p };
    act(() => bump());
  };
  return h;
}

function type(h: H, text: string): void {
  act(() => {
    h.box.textContent = text;
    const r = document.createRange();
    r.setStart(h.box.firstChild as Node, text.length);
    r.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(r);
    h.box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function key(h: H, k: string, mods: KeyboardEventInit = {}): void {
  act(() => {
    h.box.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }));
  });
}
const menu = (): HTMLElement | null => document.querySelector(".prod-ref-autocomplete");
const dispose = (h: H): void => {
  act(() => h.root.unmount());
  h.host.remove();
};

describe("the suites' message box", () => {
  it("is a box the @ menu tags in: '@Lo' lists the matching references; Enter picks the highlighted one, as a chip, and sends nothing", () => {
    const h = render();
    expect(h.box.getAttribute("aria-label")).toBe("Message to Mograph Suite");
    type(h, "Animate @Lo");
    expect([...menu()!.querySelectorAll(".prod-ref-autocomplete-items button")].map((b) => b.textContent)).toEqual(["@[Logo]", "@[Lobby]"]);
    key(h, "ArrowDown");
    key(h, "Enter");
    expect(h.value()).toBe("Animate @[Lobby]");
    expect(h.sent).toEqual([]);
    expect(menu()).toBeNull();
    expect(h.box.querySelector(".prompt-tag-chip")?.textContent).toBe("@[Lobby]");
    dispose(h);
  });

  it("an @query left unfinished goes when the box loses focus; an @ inside a word (an email address) opens nothing and stays", async () => {
    const h = render();
    type(h, "Animate @Lo");
    expect(menu()).not.toBeNull();
    // Focus is gone and the selection with it: the query is found where it was typed.
    window.getSelection()?.removeAllRanges();
    await act(async () => {
      h.box.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 160));
    });
    expect(h.value()).toBe("Animate ");
    expect(menu()).toBeNull();
    type(h, "Send it to lo@lobby.com");
    expect(menu()).toBeNull();
    await act(async () => {
      h.box.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 160));
    });
    expect(h.value()).toBe("Send it to lo@lobby.com");
    dispose(h);
  });

  it("Enter sends; Shift+Enter makes a new line; Escape closes the menu without sending", () => {
    const h = render();
    type(h, "Make @Lo");
    key(h, "Escape");
    expect(menu()).toBeNull();
    expect(h.sent).toEqual([]);
    type(h, "Line one");
    key(h, "Enter", { shiftKey: true });
    expect(h.sent).toEqual([]);
    expect(h.value()).toBe("Line one\n");
    type(h, "Animate @[Logo] in");
    key(h, "Enter");
    expect(h.sent).toEqual(["Animate @[Logo] in"]);
    expect(h.value()).toBe("");
    dispose(h);
  });

  it("an empty box sends nothing, unless there is something else to send (attached pictures)", () => {
    const h = render();
    key(h, "Enter");
    expect(h.sent).toEqual([]);
    expect((h.host.querySelector("button.send") as HTMLButtonElement).disabled).toBe(true);
    h.rerender({ canSendEmpty: true });
    expect((h.host.querySelector("button.send") as HTMLButtonElement).disabled).toBe(false);
    key(h, "Enter");
    expect(h.sent).toEqual([""]);
    dispose(h);
  });

  it("while the assistant works: Stop instead of Send, and Enter sends nothing", () => {
    const h = render("Next idea", { busy: true });
    expect(h.host.querySelector("button.send")).toBeNull();
    key(h, "Enter");
    expect(h.sent).toEqual([]);
    act(() => (h.host.querySelector("button.stop") as HTMLButtonElement).click());
    expect(h.stops).toBe(1);
    dispose(h);
  });

  it("one status line: the last request's cost (the whole story on hover) and the model, or how to pick one", () => {
    const h = render("", { cost: { line: "$0.04", detail: "$0.04 · 1,200 tokens in, 300 out" } });
    const status = h.host.querySelector(".assistant-status")!;
    expect(status.textContent).toBe("Last request: $0.04 · Model: anthropic/claude-sonnet-5-5");
    expect(h.host.querySelector('[data-testid="the-cost"]')!.getAttribute("title")).toBe("$0.04 · 1,200 tokens in, 300 out");
    h.rerender({ cost: null, model: "" });
    expect(status.textContent).toBe("No model picked: choose one at the top right");
    dispose(h);
  });

  it("a paste goes to the owner first (pictures are attached there), then as text", () => {
    let seen = 0;
    const h = render("", {
      onPaste: (e) => {
        seen += 1;
        e.preventDefault();
      },
    });
    act(() => {
      const ev = new window.Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData?: unknown };
      ev.clipboardData = { files: [], getData: () => "pasted words" };
      h.box.dispatchEvent(ev);
    });
    expect(seen).toBe(1);
    expect(h.value()).toBe(""); // taken by the owner: not pasted as text
    dispose(h);
  });
});

describe("a suite's transcript", () => {
  function show(text: string, references?: PromptReference[]): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Transcript, { items: [{ kind: "user", text }], references })));
    const msg = host.querySelector(".msg.user") as HTMLElement;
    return msg;
  }

  it("shows a person's tags as chips: the reference's picture and name (an alias shows the name); an unknown tag dashed", () => {
    const msg = show("Animate @[Brand mark] over @[Lobby] to @[Theme], not @[Ghost].", REFS);
    const chips = [...msg.querySelectorAll(".msg-tag-chip")];
    expect(chips.map((c) => [c.textContent, c.classList.contains("unknown")])).toEqual([
      ["Logo", false],
      ["Lobby", false],
      ["♪Theme", false],
      ["Ghost", true],
    ]);
    expect(chips[0].querySelector("img")!.getAttribute("src")).toBe("cascade-media://p/references/logo.png");
    expect(msg.textContent).toBe("Animate Logo over Lobby to ♪Theme, not Ghost.");
  });

  it("elsewhere (Chat) a message's text is shown as typed", () => {
    expect(show("Animate @[Logo].").textContent).toBe("Animate @[Logo].");
  });
});

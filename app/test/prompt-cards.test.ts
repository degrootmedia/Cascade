// @vitest-environment jsdom
/**
 * The window's approval and verification cards, 2026-12-06. Cards wait in a queue: a second request no longer
 * replaces the card on screen (the first used to wait unseen until a Stop). A card main withdraws (its request
 * stopped) leaves at once; before, it stayed up and a click on it did nothing.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalCards, VerificationCards } from "../src/renderer/src/components/PromptCards.js";
import type { ApprovalRequestIpc, VerificationRequestIpc } from "../src/shared/ipc.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

type Listener<T> = Array<(v: T) => void>;
let host: HTMLElement;
let root: Root;
const on = {
  approval: [] as Listener<ApprovalRequestIpc>,
  approvalCancel: [] as Listener<number>,
  verification: [] as Listener<VerificationRequestIpc>,
  verificationCancel: [] as Listener<number>,
};
const answered: Array<[string, number, string]> = [];
const subscribe =
  <T,>(list: Listener<T>) =>
  (fn: (v: T) => void) => {
    list.push(fn);
    return () => void list.splice(list.indexOf(fn), 1);
  };

beforeEach(() => {
  for (const l of Object.values(on)) l.length = 0;
  answered.length = 0;
  (window as unknown as { cascade: unknown }).cascade = {
    onApprovalRequest: subscribe(on.approval),
    onApprovalCancel: subscribe(on.approvalCancel),
    onVerificationRequest: subscribe(on.verification),
    onVerificationCancel: subscribe(on.verificationCancel),
    respondApproval: (id: number, d: string) => answered.push(["approval", id, d]),
    respondVerification: (id: number, d: string) => answered.push(["verification", id, d]),
  };
  document.body.innerHTML = '<div id="host"></div>';
  host = document.getElementById("host")!;
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const fire = <T,>(list: Listener<T>, v: T): Promise<void> => act(async () => list.forEach((l) => l(v)));
const title = (): string | null => host.querySelector(".modal h3")?.textContent ?? null;
const click = (label: string): Promise<void> =>
  act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click());
const approval = (id: number, summary: string): ApprovalRequestIpc => ({ id, tool: "forma__eval", summary, detail: "{}" });

describe("approval cards", () => {
  it("wait in turn: a second request waits behind the card on screen, and the answer goes to the card that was shown", async () => {
    await act(async () => root.render(createElement(ApprovalCards)));
    expect(title()).toBeNull();
    await fire(on.approval, approval(1, "Chat: write a.txt"));
    await fire(on.approval, approval(2, "Mograph: capture a page"));
    expect(title()).toBe("Cascade wants to: Chat: write a.txt");
    await click("Allow once");
    expect(answered).toEqual([["approval", 1, "allow"]]);
    expect(title()).toBe("Cascade wants to: Mograph: capture a page");
    await click("Deny");
    expect(answered.at(-1)).toEqual(["approval", 2, "deny"]);
    expect(title()).toBeNull();
  });

  it("a paid call (a Tripo Studio job) offers no 'Always', says why, and has Deny in focus, so Enter does not spend (2026-12-08)", async () => {
    await act(async () => root.render(createElement(ApprovalCards)));
    await fire(on.approval, { id: 1, tool: "tripo_texture_model", summary: "Tripo Studio: texture dummy.glb as dummy-textured.glb (spends your Tripo Studio credits)", detail: "UVs: Packed", paid: true });
    const labels = (): string[] => [...host.querySelectorAll(".modal-actions button")].map((b) => b.textContent!.trim());
    expect(labels()).toEqual(["Deny", "Allow once"]);
    expect(host.querySelector(".approval-paid")!.textContent).toBe("This spends your credits, so Cascade asks every time.");
    expect(document.activeElement?.textContent).toBe("Deny");
    await click("Allow once");
    expect(answered).toEqual([["approval", 1, "allow"]]);
    // An unpaid one, as before: every choice, Allow once in focus.
    await fire(on.approval, { id: 2, tool: "forma__eval", summary: "Run Forma", detail: "{}" });
    expect(labels()).toEqual(["Deny", "Allow all forma tools this session", "Always allow forma__eval this session", "Allow once"]);
    expect(host.querySelector(".approval-paid")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Allow once");
  });

  it("a card main withdraws (its request stopped) leaves at once, shown or waiting; the others stay", async () => {
    await act(async () => root.render(createElement(ApprovalCards)));
    await fire(on.approval, approval(1, "one"));
    await fire(on.approval, approval(2, "two"));
    await fire(on.approval, approval(3, "three"));
    await fire(on.approvalCancel, 2);
    expect(title()).toBe("Cascade wants to: one");
    await fire(on.approvalCancel, 1);
    expect(title()).toBe("Cascade wants to: three");
    await fire(on.approvalCancel, 99);
    expect(title()).toBe("Cascade wants to: three");
    await fire(on.approvalCancel, 3);
    expect(title()).toBeNull();
    expect(answered).toEqual([]);
  });
});

describe("verification cards", () => {
  it("wait in turn the same way, and a withdrawn one leaves", async () => {
    await act(async () => root.render(createElement(VerificationCards)));
    const req = (id: number): VerificationRequestIpc => ({ id, commands: [{ name: `check-${id}`, argv: ["npm", "test"] }] });
    await fire(on.verification, req(1));
    await fire(on.verification, req(2));
    expect(host.querySelector(".verify-command-name")?.textContent).toBe("check-1");
    await fire(on.verificationCancel, 1);
    expect(host.querySelector(".verify-command-name")?.textContent).toBe("check-2");
    await click("This chat only");
    expect(answered).toEqual([["verification", 2, "session"]]);
    expect(host.querySelector(".modal")).toBeNull();
  });
});

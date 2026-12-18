/**
 * The save popup's suggestion is selected when the popup opens, so the name a
 * person types replaces it: every time, whatever the order the browser runs
 * things in.
 *
 * Report (Chuck, 2026-12-17): "when right click and saving references, the
 * new custom names weren't always respected". Seen in the built app
 * (scripts/ref-save-name-verify.mjs, the build before the fix): right-click a
 * shot → Save as reference, type a name straight over the suggestion, Enter:
 * the reference was saved as "Saved Ref_001Clip take 6". The popup put its
 * suggestion into the field in one step and selected the field in another (an
 * animation frame); when the frame came first, the selection was made on the
 * field as it was before and was gone once the suggestion arrived, so typing
 * added to the suggestion. When the frame came late, it selected what the
 * person had typed so far and the next key replaced it.
 */
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { NamePromptHost, askName, askReferenceSave, type ReferenceSaveChoice } from "../src/renderer/src/components/NamePromptDialog.js";

const g = globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number; window: { HTMLInputElement: typeof HTMLInputElement } };
const flush = async (ms = 10) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const form = (): HTMLFormElement | null => document.body.querySelector("form.modal") as HTMLFormElement | null;
const nameInput = (): HTMLInputElement => form()!.querySelector("input.name-prompt-input") as HTMLInputElement;
const notes = (): string[] => Array.from(document.body.querySelectorAll(".name-prompt-note")).map((n) => n.textContent ?? "");

/** What the field holds after a person types `text` at the caret: a selection is replaced, a caret is typed at. */
function typed(el: HTMLInputElement, text: string): string {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  return el.value.slice(0, start) + text + el.value.slice(end);
}
/** A person types `text` into the focused field (as `typed` works out), the way React hears it. */
async function typeAtCaret(el: HTMLInputElement, text: string): Promise<void> {
  const next = typed(el, text);
  await act(async () => {
    Object.getOwnPropertyDescriptor(g.window.HTMLInputElement.prototype, "value")!.set!.call(el, next);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit(): Promise<void> {
  await act(async () => { form()!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const realFrame = g.requestAnimationFrame;
/** Frames asked for and not yet run (the "late" order). */
let frames: Array<() => void> = [];
const runFrames = async (): Promise<void> => {
  await act(async () => { for (const f of frames.splice(0)) f(); });
};

beforeEach(async () => {
  frames = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(NamePromptHost)); });
});
afterEach(async () => {
  g.requestAnimationFrame = realFrame;
  for (let i = 0; i < 4 && form(); i++) {
    const cancel = Array.from(form()!.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Cancel");
    await act(async () => { (cancel as HTMLButtonElement | undefined)?.click(); });
    await flush();
  }
  await act(async () => { root.unmount(); });
  document.body.removeChild(host);
});

const open = async (initialName: string, existingNames?: string[]): Promise<{ value: ReferenceSaveChoice | null | undefined }> => {
  const result: { value: ReferenceSaveChoice | null | undefined } = { value: undefined };
  await act(async () => {
    void askReferenceSave({ title: "Save as reference", initialName, categories: [], existingNames }).then((v) => { result.value = v; });
  });
  await flush();
  return result;
};

describe("the save popup's suggestion is selected for typing over", () => {
  for (const order of ["the frame runs at once (before the suggestion is in the field)", "the frame runs late", "no frame ever runs"] as const) {
    it(`a name typed straight over the suggestion is the name: ${order}`, async () => {
      g.requestAnimationFrame = order.startsWith("the frame runs at once")
        ? (cb) => { cb(); return 1; }
        : order === "the frame runs late"
          ? (cb) => { frames.push(cb); return 1; }
          : () => 0;
      const result = await open("Saved Ref_001");
      await runFrames();
      const field = nameInput();
      expect(field.value).toBe("Saved Ref_001");
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, "Saved Ref_001".length]);
      await typeAtCaret(field, "Clip take 6");
      expect(field.value).toBe("Clip take 6");
      await submit();
      await flush();
      expect(result.value).toEqual({ name: "Clip take 6", categoryId: undefined });
    });
  }

  it("the second popup of a session selects its own suggestion, not what was typed into the first", async () => {
    g.requestAnimationFrame = (cb) => { cb(); return 1; };
    const first = await open("Saved Ref_001");
    await typeAtCaret(nameInput(), "Frame look 5");
    await submit();
    await flush();
    expect(first.value?.name).toBe("Frame look 5");
    const second = await open("Saved Ref_002");
    const field = nameInput();
    expect(field.value).toBe("Saved Ref_002");
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, "Saved Ref_002".length]);
    await typeAtCaret(field, "Clip take 6");
    await submit();
    await flush();
    expect(second.value?.name).toBe("Clip take 6");
  });

  it("a frame that comes after the person started typing leaves what they typed alone", async () => {
    g.requestAnimationFrame = (cb) => { frames.push(cb); return 1; };
    const result = await open("Saved Ref_001");
    const field = nameInput();
    await typeAtCaret(field, "Her");
    field.setSelectionRange(3, 3);
    await runFrames(); // the late frame: it must not select "Her"
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3]);
    await typeAtCaret(field, "o shot");
    expect(field.value).toBe("Hero shot");
    await submit();
    await flush();
    expect(result.value?.name).toBe("Hero shot");
  });

  it("the plain name prompt (rename, cards) selects its text the same way", async () => {
    g.requestAnimationFrame = (cb) => { cb(); return 1; };
    let answer: string | null | undefined;
    await act(async () => { void askName({ title: "Rename", initial: "Old name" }).then((v) => { answer = v; }); });
    await flush();
    const field = nameInput();
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(["Old name", 0, 8]);
    await typeAtCaret(field, "New name");
    await submit();
    await flush();
    expect(answer).toBe("New name");
  });
});

describe("the save popup says what a taken name will be saved as", () => {
  it("names the numbered name before Save, and nothing when the name is free", async () => {
    await open("Saved Ref_001", ["Hero", "hero.001", "Car pass"]);
    const field = nameInput();
    expect(notes()).toEqual([]);
    await typeAtCaret(field, "Hero");
    expect(notes().join(" ")).toMatch(/already.*Hero\.002/);
    field.setSelectionRange(0, field.value.length);
    await typeAtCaret(field, "  car PASS ");
    expect(notes().join(" ")).toMatch(/car PASS\.001/);
    field.setSelectionRange(0, field.value.length);
    await typeAtCaret(field, "Villain");
    expect(notes()).toEqual([]);
  });
});

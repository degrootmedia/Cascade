/**
 * Reference naming (Item: suite saves ask for a name): the shared sanitizer
 * keeps names tag- and filename-safe, the suggestion derives from the
 * prompt, and the name dialog resolves/validates without a workspace.
 */
import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { sanitizeReferenceName, referenceNameError, suggestSuiteRefName, collisionFreeRefName, canonicalRefName, refAliasConflict, resolveRefByTagName, sanitizeAliases } from "../src/shared/ref-names.js";
import { askName, askReferenceSave, NamePromptHost, type ReferenceSaveChoice } from "../src/renderer/src/components/NamePromptDialog.js";

describe("reference name helpers", () => {
  it("sanitizer strips tag/path-hostile characters and collapses space", () => {
    expect(sanitizeReferenceName("  Hero [red] @home /side: view  ")).toBe("Hero red home side view");
    expect(sanitizeReferenceName("a".repeat(80))).toHaveLength(64);
    expect(sanitizeReferenceName("[]@/\\")).toBe("");
  });

  it("validator explains bracket/path/empty problems", () => {
    expect(referenceNameError("")).toMatch(/required/);
    expect(referenceNameError("Hero [1]")).toMatch(/tags/);
    expect(referenceNameError("a/b")).toMatch(/saved file/);
    expect(referenceNameError("Hero pose")).toBeNull();
  });

  // The automatic names follow the one rule since 2026-12-18 (they were
  // "Ref_001", "Ref_002", …): the plain name first, then ".001".
  it("automatic names start plain and take the first number free", () => {
    expect(collisionFreeRefName([], "Ref")).toBe("Ref");
    expect(collisionFreeRefName(["Ref"], "Ref")).toBe("Ref.001");
    expect(collisionFreeRefName(["ref", "Ref.001"], "Ref")).toBe("Ref.002");
    expect(collisionFreeRefName(["Image Suite Gen"], "Image Suite Gen")).toBe("Image Suite Gen.001");
    // A name an earlier build gave is just another name.
    expect(collisionFreeRefName(["Ref_001"], "Ref")).toBe("Ref");
  });

  it("suggestion comes from the prompt's first line, else Suite", () => {
    expect(suggestSuiteRefName("  A gondola at dawn, wide shot\nmore detail")).toBe("A gondola at dawn, wide shot");
    expect(suggestSuiteRefName("")).toBe("Suite");
    expect(suggestSuiteRefName("@[x] !!!")).toBe("x !!!".replace(/!/g, "!"));
  });
});

describe("reference aliases (Magic Prompt reconciliation)", () => {
  const refs = [
    { id: "c1", name: "Hero", aliases: ["MainCharacter", "the protagonist"] },
    { id: "r1", name: "Gondola", aliases: ["boat"] },
    { id: "r2", name: "Villain" },
  ];

  it("resolves a cited tag by canonical name or alias, case-insensitively", () => {
    expect(resolveRefByTagName(refs, "Hero")?.id).toBe("c1");
    expect(resolveRefByTagName(refs, "maincharacter")?.id).toBe("c1");
    expect(resolveRefByTagName(refs, "THE PROTAGONIST")?.id).toBe("c1");
    expect(resolveRefByTagName(refs, "Boat")?.id).toBe("r1");
    expect(resolveRefByTagName(refs, "Nobody")).toBeUndefined();
    expect(canonicalRefName(refs, "maincharacter")).toBe("Hero");
    expect(canonicalRefName(refs, "Nobody")).toBeUndefined();
  });

  it("an exact canonical name beats another ref's alias", () => {
    const clash = [
      { id: "a", name: "Boat" },
      { id: "b", name: "Gondola", aliases: ["boat"] },
    ];
    expect(resolveRefByTagName(clash, "boat")?.id).toBe("a");
  });

  it("sanitizes aliases: dedupes, drops the canonical name, drops empties", () => {
    expect(sanitizeAliases([" hero ", "Hero", "Main Character", "main  character", "[]@/"], "Hero")).toEqual(["Main Character"]);
    expect(sanitizeAliases(undefined, "Hero")).toEqual([]);
  });

  it("flags an alias another reference already owns (name or alias)", () => {
    expect(refAliasConflict(refs, "r2", "hero")).toBe("Hero");
    expect(refAliasConflict(refs, "r2", "BOAT")).toBe("Gondola");
    expect(refAliasConflict(refs, "c1", "maincharacter")).toBeNull();
    expect(refAliasConflict(refs, "r2", "sidekick")).toBeNull();
  });
});

describe("NamePromptDialog", () => {
  function mount() {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => { root.render(createElement(NamePromptHost)); });
    return { host, root };
  }
  const setValue = (el: HTMLInputElement, v: string) => {
    const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    proto?.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("resolves the entered name on submit and null on cancel", async () => {
    const { host, root } = mount();
    let result: string | null | undefined;
    let pending!: Promise<string | null>;
    act(() => { pending = askName({ title: "Save as reference", initial: "Hero", validate: referenceNameError }); });
    pending.then((v) => { result = v; });
    const input = document.body.querySelector(".name-prompt-input") as HTMLInputElement;
    expect(input, "name input rendered").toBeTruthy();
    expect(input.value).toBe("Hero");
    await act(async () => { setValue(input, "Hero close-up"); });
    await act(async () => {
      input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await pending;
    });
    expect(result).toBe("Hero close-up");

    let cancelled: string | null | undefined;
    let p2!: Promise<string | null>;
    act(() => { p2 = askName({ title: "Save as reference", initial: "X" }); });
    p2.then((v) => { cancelled = v; });
    const cancel = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Cancel");
    await act(async () => { cancel!.click(); await p2; });
    expect(cancelled).toBeNull();
    act(() => { root.unmount(); });
    host.remove();
  });

  it("shows validation errors inline and does not resolve", async () => {
    const { host, root } = mount();
    let resolved = false;
    let pending!: Promise<string | null>;
    act(() => { pending = askName({ title: "Save as reference", initial: "", validate: referenceNameError }); });
    pending.then(() => { resolved = true; });
    const input = document.body.querySelector(".name-prompt-input") as HTMLInputElement;
    await act(async () => {
      input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(resolved).toBe(false);
    expect(document.body.querySelector(".name-prompt-error")?.textContent).toMatch(/required/);
    act(() => { root.unmount(); });
    host.remove();
  });

  it("reference-save variant resolves name + category, defaulting to Uncategorized", async () => {
    const { host, root } = mount();
    const cats = [{ id: "cat-1", name: "Characters" }, { id: "cat-2", name: "Props" }];
    const setSelect = (el: HTMLSelectElement, v: string) => {
      const proto = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
      proto?.call(el, v);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };

    // Default: Uncategorized (no categoryId), name as pre-filled.
    let first: ReferenceSaveChoice | null | undefined;
    let p1!: Promise<ReferenceSaveChoice | null>;
    act(() => { p1 = askReferenceSave({ title: "Save reference", initialName: "Ref_001", categories: cats }); });
    p1.then((v) => { first = v; });
    const select = document.body.querySelector(".name-prompt-select") as HTMLSelectElement;
    expect(select, "category dropdown rendered").toBeTruthy();
    expect(select.value).toBe("");
    expect([...select.options].map((o) => o.textContent)).toEqual(["Uncategorized", "Characters", "Props"]);
    const input = document.body.querySelector(".name-prompt-input") as HTMLInputElement;
    expect(input.value).toBe("Ref_001");
    await act(async () => {
      input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await p1;
    });
    expect(first).toEqual({ name: "Ref_001", categoryId: undefined });

    // Chosen category + a defaultCategoryId pre-selection.
    let second: ReferenceSaveChoice | null | undefined;
    let p2!: Promise<ReferenceSaveChoice | null>;
    act(() => { p2 = askReferenceSave({ title: "Save reference", initialName: "Hero", categories: cats, defaultCategoryId: "cat-2" }); });
    p2.then((v) => { second = v; });
    const select2 = document.body.querySelector(".name-prompt-select") as HTMLSelectElement;
    expect(select2.value).toBe("cat-2");
    await act(async () => { setSelect(select2, "cat-1"); });
    const input2 = document.body.querySelector(".name-prompt-input") as HTMLInputElement;
    await act(async () => {
      input2.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await p2;
    });
    expect(second).toEqual({ name: "Hero", categoryId: "cat-1" });

    // Cancel resolves null.
    let cancelled: ReferenceSaveChoice | null | undefined;
    let p3!: Promise<ReferenceSaveChoice | null>;
    act(() => { p3 = askReferenceSave({ title: "Save reference", initialName: "X", categories: cats }); });
    p3.then((v) => { cancelled = v; });
    const cancel = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Cancel");
    await act(async () => { cancel!.click(); await p3; });
    expect(cancelled).toBeNull();
    act(() => { root.unmount(); });
    host.remove();
  });
});

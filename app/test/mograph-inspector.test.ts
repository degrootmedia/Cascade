// @vitest-environment jsdom
/**
 * The number field of the Mograph inspectors, typed into the way a person does:
 * half-typed text ("-", nothing) is on the way to a number and must stay put.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NumField } from "../src/renderer/src/mograph/NumField.js";

let root: Root;
let host: HTMLDivElement;
const changes: number[] = [];

function Harness() {
  const [value, setValue] = useState(5);
  const onChange = (v: number): void => {
    changes.push(v);
    setValue(v);
  };
  return createElement(NumField, { label: "Value", value, min: -100, max: 100, step: 1, disabled: false, onChange, onDone: () => undefined });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  changes.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(Harness)));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const input = (): HTMLInputElement => host.querySelector("input")!;
const type = (text: string): void =>
  act(() => {
    // What the browser reports while "-" is in a number field is an empty value.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });

it("lets a negative number be typed: the minus sign is not replaced by a 0", () => {
  type("-");
  expect(input().value).toBe(""); // "0" here would mean the field threw the minus away
  expect(changes).toEqual([]);
  type("-4");
  type("-40");
  expect(changes).toEqual([-4, -40]);
});

it("shows the number in use once it is left, also when what was typed is out of range", () => {
  type("400");
  expect(changes).toEqual([100]);
  act(() => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(input().value).toBe("100");
});

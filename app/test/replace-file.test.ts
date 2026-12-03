/** A file another program holds open for a moment must not lose the save. */
import { describe, it, expect } from "vitest";
import { replaceFile } from "../src/main/replace-file.js";

const refuse = (code: string): never => { throw Object.assign(new Error(code), { code }); };

describe("replaceFile", () => {
  it("retries while the file is briefly locked", () => {
    let calls = 0;
    replaceFile("a", "b", () => { if (++calls < 4) refuse("EPERM"); });
    expect(calls).toBe(4);
  });

  it("gives up on a file that stays locked", () => {
    expect(() => replaceFile("a", "b", () => refuse("EBUSY"))).toThrow("EBUSY");
  });

  it("does not retry other errors", () => {
    let calls = 0;
    expect(() => replaceFile("a", "b", () => { calls++; refuse("ENOENT"); })).toThrow("ENOENT");
    expect(calls).toBe(1);
  });
});

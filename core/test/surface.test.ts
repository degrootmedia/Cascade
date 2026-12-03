/**
 * A host surface (the Mograph Assistant) gets its own instructions and only
 * the tools it names. Without the option, an agent is exactly as before.
 */
import { describe, expect, it } from "vitest";
import { Agent } from "../src/agent.js";

const base = { apiKey: "x", model: "m", workspaceRoot: process.cwd(), onEvent: () => {}, requestApproval: async () => "deny" as const };
const tool = (name: string) => ({
  definition: { type: "function" as const, function: { name, description: "", parameters: { type: "object", properties: {} } } },
  requiresApproval: false,
  run: async () => "",
});
const systemOf = (a: Agent): string => String((a as unknown as { messages: Array<{ content: unknown }> }).messages[0].content);

describe("AgentConfig.surface", () => {
  it("registers only its own tools: no file or command tool unless named", () => {
    const a = new Agent({ ...base, surface: { systemPrompt: "You make motion graphics." }, extraTools: { mograph_set_spec: tool("mograph_set_spec") } });
    expect(a.toolNames).toEqual(["mograph_set_spec"]);
    for (const n of ["write_file", "edit_file", "run_command", "read_file"]) expect(a.toolNames).not.toContain(n);
  });

  it("keeps a built-in tool only when the surface names it", () => {
    const a = new Agent({ ...base, surface: { systemPrompt: "x", builtinTools: ["read_file", "not_a_tool"] }, extraTools: { t: tool("t") } });
    expect(a.toolNames.sort()).toEqual(["read_file", "t"]);
  });

  it("uses the surface's instructions in place of the Cascade base prompt, and still lists skills", () => {
    const a = new Agent({
      ...base,
      surface: { systemPrompt: "You make motion graphics." },
      skills: [{ name: "mograph", description: "Timeline spec format." }],
    });
    const sys = systemOf(a);
    expect(sys.startsWith("You make motion graphics.")).toBe(true);
    expect(sys).not.toMatch(/desktop AI assistant that helps the user work with files/);
    expect(sys).toMatch(/read_skill/);
    expect(sys).toMatch(/mograph: Timeline spec format\./);
  });

  it("an agent without a surface is unchanged", () => {
    const a = new Agent({ ...base });
    expect(a.toolNames).toContain("write_file");
    expect(systemOf(a)).toMatch(/You are Cascade, a desktop AI assistant/);
  });

  it("pure chat and reviewer mode ignore a surface", () => {
    const pure = new Agent({ ...base, pureChat: true, surface: { systemPrompt: "SURFACE" } });
    expect(pure.toolNames).toEqual([]);
    expect(systemOf(pure)).not.toMatch(/SURFACE/);
    const reviewer = new Agent({ ...base, reviewerMode: true, surface: { systemPrompt: "SURFACE" }, extraTools: { t: tool("t") } });
    expect(reviewer.toolNames).not.toContain("t");
  });
});

/**
 * Approval-gate behavior: autonomous mode skips the prompt entirely, seeded
 * session grants are honored without prompting, and "always allow" decisions
 * are reported back so the host can persist them.
 *
 * `Agent` builds its own `ChatClient`, so the fake client here is the seam: it
 * replays a scripted list of assistant turns.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AgentTool, ApprovalDecision, ApprovalRequest } from "../src/types.js";

const { state } = vi.hoisted(() => ({
  state: { script: [] as Array<Record<string, unknown>> },
}));

vi.mock("../src/chat.js", () => ({
  ChatClient: class {
    async complete(
      _model: string,
      _messages: unknown,
      _tools: unknown,
      onDelta: (t: string) => void
    ) {
      const r = state.script.shift() ?? { content: "done" };
      const content = (r.content as string) ?? null;
      if (content) onDelta(content);
      return {
        message: { role: "assistant", content, tool_calls: r.tool_calls },
        usage: {},
      };
    }
    async completeOnce() {
      return { text: "" };
    }
  },
  friendlyApiError: (e: unknown) => String(e),
}));

import { Agent } from "../src/agent.js";

/** A mutating test tool that returns a canned result. */
function dangerTool(name: string): AgentTool {
  return {
    requiresApproval: true,
    definition: {
      type: "function",
      function: { name, description: "test tool", parameters: { type: "object", properties: {} } },
    },
    async run() {
      return "ok";
    },
  };
}

function toolCall(name: string, id = "1") {
  return { id, type: "function", function: { name, arguments: "{}" } };
}

function makeAgent(opts: {
  requestApproval: (req: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>;
  extraTools: Record<string, AgentTool>;
  autonomousMode?: boolean;
  initialAllowedTools?: string[];
  initialAllowedGroups?: string[];
  onApprovalGrant?: (g: { kind: "tool" | "group"; value: string }) => void;
}): Agent {
  return new Agent({
    apiKey: "k",
    model: "m",
    workspaceRoot: "/ws",
    autonomousMode: opts.autonomousMode,
    initialAllowedTools: opts.initialAllowedTools,
    initialAllowedGroups: opts.initialAllowedGroups,
    onApprovalGrant: opts.onApprovalGrant,
    extraTools: opts.extraTools,
    requestApproval: opts.requestApproval,
    onEvent: () => {},
  });
}

beforeEach(() => {
  state.script = [];
});

describe("agent live autonomous toggle", () => {
  it("stops prompting for later tool calls once enabled mid-response", async () => {
    state.script = [{ tool_calls: [toolCall("danger", "1")] }, { tool_calls: [toolCall("danger", "2")] }, { content: "done" }];
    let agent: Agent;
    const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => {
      agent.setAutonomousMode(true);
      return "allow";
    });
    agent = makeAgent({ requestApproval, extraTools: { danger: dangerTool("danger") } });
    await agent.send("go");
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });
});

describe("agent approval gate", () => {
  it("asks for approval on a mutating tool by default", async () => {
    state.script = [{ tool_calls: [toolCall("danger")] }, { content: "done" }];
    const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => "allow");
    const agent = makeAgent({ requestApproval, extraTools: { danger: dangerTool("danger") } });
    await agent.send("go");
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });

  it("skips the prompt entirely in autonomous mode", async () => {
    state.script = [{ tool_calls: [toolCall("danger")] }, { content: "done" }];
    const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => "deny");
    const agent = makeAgent({
      requestApproval,
      extraTools: { danger: dangerTool("danger") },
      autonomousMode: true,
    });
    await agent.send("go");
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("honors a seeded tool grant without prompting", async () => {
    state.script = [{ tool_calls: [toolCall("danger")] }, { content: "done" }];
    const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => "deny");
    const agent = makeAgent({
      requestApproval,
      extraTools: { danger: dangerTool("danger") },
      initialAllowedTools: ["danger"],
    });
    await agent.send("go");
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("honors a seeded group grant for any MCP tool in the group", async () => {
    state.script = [{ tool_calls: [toolCall("openart__generate")] }, { content: "done" }];
    const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => "deny");
    const agent = makeAgent({
      requestApproval,
      extraTools: { openart__generate: dangerTool("openart__generate") },
      initialAllowedGroups: ["openart"],
    });
    await agent.send("go");
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("reports an allow-session grant for persistence", async () => {
    state.script = [{ tool_calls: [toolCall("danger")] }, { content: "done" }];
    const onApprovalGrant = vi.fn();
    const agent = makeAgent({
      requestApproval: async () => "allow-session",
      extraTools: { danger: dangerTool("danger") },
      onApprovalGrant,
    });
    await agent.send("go");
    expect(onApprovalGrant).toHaveBeenCalledWith({ kind: "tool", value: "danger" });
  });

  it("a tool's own refusal comes before the user is asked, holds in autonomous mode and past a grant, and the tool does not run", async () => {
    for (const opts of [{}, { autonomousMode: true }, { initialAllowedTools: ["danger"] }]) {
      state.script = [{ tool_calls: [toolCall("danger")] }, { content: "done" }];
      const run = vi.fn(async () => "ran");
      let on = false;
      const tool: AgentTool = { ...dangerTool("danger"), run, refuse: () => (on ? null : "not now") };
      const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => "allow");
      const agent = makeAgent({ requestApproval, extraTools: { danger: tool }, ...opts });
      await agent.send("go");
      expect(requestApproval).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(agent.getHistory().find((m) => m.role === "tool")?.content).toBe("ERROR: not now");
      // Once it may run, the usual path applies.
      on = true;
      state.script = [{ tool_calls: [toolCall("danger", "2")] }, { content: "done" }];
      await agent.send("again");
      expect(run).toHaveBeenCalledTimes(1);
    }
  });

  it("a paid call (it spends the user's money) is asked every time: an 'always' answer counts once, and no grant covers it (2026-12-08)", async () => {
    const paid: AgentTool = { ...dangerTool("tripo_texture_model"), describe: () => ({ tool: "tripo_texture_model", summary: "Tripo Studio: texture", detail: "", paid: true }) };
    for (const always of ["allow-session", "allow-group-session"] as const) {
      state.script = [{ tool_calls: [toolCall("tripo_texture_model", "1")] }, { tool_calls: [toolCall("tripo_texture_model", "2")] }, { content: "done" }];
      const onApprovalGrant = vi.fn();
      const requestApproval = vi.fn(async (_req: ApprovalRequest): Promise<ApprovalDecision> => always);
      const agent = makeAgent({ requestApproval, extraTools: { tripo_texture_model: paid }, onApprovalGrant });
      await agent.send("go");
      expect(requestApproval).toHaveBeenCalledTimes(2);
      expect(requestApproval.mock.calls[0]![0]).toMatchObject({ paid: true });
      expect(onApprovalGrant).not.toHaveBeenCalled();
    }
    // Granted before (a seeded grant of the tool): still asked.
    state.script = [{ tool_calls: [toolCall("tripo_texture_model")] }, { content: "done" }];
    const requestApproval = vi.fn(async (): Promise<ApprovalDecision> => "deny");
    const agent = makeAgent({ requestApproval, extraTools: { tripo_texture_model: paid }, initialAllowedTools: ["tripo_texture_model"] });
    await agent.send("go");
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(agent.getHistory().find((m) => m.role === "tool")?.content).toBe("DENIED: the user rejected this action.");
  });

  it("reports an allow-group-session grant with the server prefix", async () => {
    state.script = [{ tool_calls: [toolCall("openart__generate")] }, { content: "done" }];
    const onApprovalGrant = vi.fn();
    const agent = makeAgent({
      requestApproval: async () => "allow-group-session",
      extraTools: { openart__generate: dangerTool("openart__generate") },
      onApprovalGrant,
    });
    await agent.send("go");
    expect(onApprovalGrant).toHaveBeenCalledWith({ kind: "group", value: "openart" });
  });
});

describe("an approval belongs to its request (2026-12-06)", () => {
  it("is asked with the request's Stop signal: stop() aborts it, and the next request asks with a fresh one", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let asked = (): void => {};
    const agent = makeAgent({
      // The host's card: open until the user answers, or until the signal it was asked with stops it.
      requestApproval: (_req, signal) =>
        new Promise<ApprovalDecision>((resolve) => {
          signals.push(signal);
          signal?.addEventListener("abort", () => resolve("deny"), { once: true });
          asked();
        }),
      extraTools: { danger: dangerTool("danger") },
    });
    state.script = [{ tool_calls: [toolCall("danger")] }];
    let open = new Promise<void>((r) => (asked = r));
    const first = agent.send("go");
    await open;
    expect(signals[0]?.aborted).toBe(false);
    agent.stop();
    await first;
    expect(signals[0]?.aborted).toBe(true);
    state.script = [{ tool_calls: [toolCall("danger", "2")] }];
    open = new Promise<void>((r) => (asked = r));
    const second = agent.send("again");
    await open;
    expect(signals[1]).not.toBe(signals[0]);
    expect(signals[1]?.aborted).toBe(false);
    agent.stop();
    await second;
    expect(signals[1]?.aborted).toBe(true);
  });
});

/**
 * Which MCP tools an agent is given: every connected server's tools (`server__tool`, McpManager.getTools), split in
 * two. Those of servers marked "On demand" wait until the user names the server; the rest go with every request.
 * Chat and the Mograph Assistant both take their sets from here, so the two cannot drift apart.
 */
import type { AgentTool } from "@core";

/** A server's name as it begins its tools' names: only what the chat API allows in a tool name. */
export const mcpToolPrefix = (serverName: string): string => serverName.replace(/[^a-zA-Z0-9_-]/g, "_");

/** The server prefix of an MCP tool's name, or null for a tool of the app's own. */
export const mcpGroupOf = (toolName: string): string | null => (toolName.includes("__") ? toolName.split("__")[0] : null);

export interface McpToolSet {
  /** Sent with every request. */
  tools: Record<string, AgentTool>;
  /** Attached once the user names the server ("use Blender"). */
  lazy: Record<string, AgentTool>;
}

/**
 * Split `all` by the "On demand" setting. `only`: the servers this agent may use at all (the Mograph Assistant's
 * switch, Settings > MCP servers); absent, every connected server (Chat).
 */
export function splitMcpTools(all: Record<string, AgentTool>, onDemand: readonly string[], only?: readonly string[]): McpToolSet {
  const later = new Set(onDemand.map(mcpToolPrefix));
  const allowed = only ? new Set(only.map(mcpToolPrefix)) : null;
  const set: McpToolSet = { tools: {}, lazy: {} };
  for (const [name, tool] of Object.entries(all)) {
    const group = mcpGroupOf(name);
    if (allowed && (!group || !allowed.has(group))) continue;
    (group && later.has(group) ? set.lazy : set.tools)[name] = tool;
  }
  return set;
}

/** What the agent is told of each on-demand server (core lists them as tools the user can ask for by name). */
export function lazyGroupNotes(lazy: Record<string, AgentTool>): { name: string; hint: string }[] {
  return [...new Set(Object.keys(lazy).flatMap((n) => mcpGroupOf(n) ?? []))].map((name) => ({ name, hint: "Activated only on request — ask by name to use this toolset." }));
}

/** The servers in a set, by their tools' prefix, in name order. */
export const mcpGroups = (set: McpToolSet): string[] => [...new Set([...Object.keys(set.tools), ...Object.keys(set.lazy)].flatMap((n) => mcpGroupOf(n) ?? []))].sort();

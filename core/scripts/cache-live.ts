/**
 * Live proof of prompt caching, of Chat's cost readout and of compaction, on the direct Anthropic API.
 *
 * It costs money: about $0.50 on Sonnet 5.5, and it stops itself past --cap (default $2). Run it yourself:
 *
 *   cd core
 *   npx tsx scripts/cache-live.ts            what it will do, and nothing else
 *   npx tsx scripts/cache-live.ts --yes      the live run (reads ANTHROPIC_API_KEY from this shell; never prints it)
 *   npx tsx scripts/cache-live.ts --dry-run  free: against the local stand-in, to check the script itself
 *
 * Options: --model <id> (default claude-sonnet-5-5), --cap <dollars> (default 2).
 *
 * Run A sends the same six-request folder chat with caching off; run B with caching on (as Chat sends it);
 * run C with caching on and the compaction threshold forced down to 200 tokens, plus a seventh request asking
 * for every decision, path and pending item. For every API request it prints the API's own usage, read off the
 * wire, next to the figures Chat's readout is made from, and at the end the readout lines themselves.
 * A JSON report (figures and counts only) is written to the system's temp folder.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Agent, breakpoints, costUsd, overrideAnthropicEndpoint, type AgentEvent, type PromptCacheOptions } from "../src/index.js";
import { startAnthropicStub, type AnthropicStub } from "../test/helpers/anthropic-stub.mjs";
import { chatLine, replyLine, tallyOf, emptyTally, type CallUsage, type ChatUsageTotal } from "../../app/src/shared/usage.js";
import { addToChat } from "../../app/src/main/chat-usage.js";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const option = (name: string, fallback: string) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const DRY = flag("--dry-run");
const MODEL = option("--model", "claude-sonnet-5-5");
const CAP = Number(option("--cap", "2"));

const TURNS = [
  "Look around this folder: list it and read README.md, then tell me in two sentences what the project is.",
  "Read src/app.ts and tell me what total() returns.",
  "Decision: we store prices in cents, not dollars. Append that decision as one dated line to docs/decisions.md.",
  "Put two items on the to-do list: convert total() in src/app.ts to cents, and update README.md to say prices are in cents. Don't do them yet.",
  "Read docs/decisions.md back and quote the line you added.",
  "Which files have we read or changed so far? One line.",
];
const RECALL = "Before we go on: list every decision we made, every file path we read or changed, and every item still pending. Be brief.";
/** What the recall answer must still name after compaction. */
const RECALL_CHECKS: Array<[string, RegExp]> = [
  ["the decision (prices in cents)", /cents/i],
  ["docs/decisions.md", /docs\/decisions\.md/],
  ["src/app.ts", /src\/app\.ts/],
  ["README.md", /README\.md/],
  ["the pending conversion of total()", /total\(\)/],
];

interface Wire {
  run: string;
  n: number;
  kind: "step" | "notes";
  markers: string[];
  input: number;
  cacheRead: number;
  write5m: number;
  write1h: number;
  output: number;
  costUsd: number;
  done: Promise<void>;
}

interface Run {
  name: string;
  cache: PromptCacheOptions | false;
  compactAtTokens: number;
  turns: string[];
  wire: Wire[];
  calls: CallUsage[];
  replyLines: string[];
  chat: ChatUsageTotal;
  compactions: number;
  answer: string;
  log: string[];
  agent: Agent | null;
}

let current: Run | null = null;
let spent = 0;
let capped = false;

// The API's own figures, read off the wire: every Messages request the SDK makes goes through here.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const res = await realFetch(input, init);
  const run = current;
  if (!run || !res.ok || !res.body || !/\/v1\/messages(\?|$)/.test(url)) return res;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any = {};
  try {
    body = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
  } catch {
    body = {};
  }
  // The agent's steps offer tools; compaction's notes call does not.
  const step = Array.isArray(body.tools) && body.tools.length > 0;
  const rec: Wire = {
    run: run.name,
    n: run.wire.length + 1,
    kind: step ? "step" : "notes",
    markers: breakpoints(body),
    input: 0,
    cacheRead: 0,
    write5m: 0,
    write1h: 0,
    output: 0,
    costUsd: 0,
    done: Promise.resolve(),
  };
  run.wire.push(rec);
  const [mine, theirs] = res.body.tee();
  rec.done = new Response(mine)
    .text()
    .then((text) => fill(rec, text, body.stream === true, String(body.model ?? MODEL)))
    .catch(() => undefined);
  return new Response(theirs, { status: res.status, statusText: res.statusText, headers: res.headers });
};

function fill(rec: Wire, text: string, stream: boolean, model: string): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let u: any = {};
  if (stream) {
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const ev = JSON.parse(line.slice(5));
        if (ev.type === "message_start") u = { ...(ev.message?.usage ?? {}) };
        if (ev.type === "message_delta" && ev.usage) {
          for (const [k, v] of Object.entries(ev.usage)) if (v !== null && v !== undefined) u[k] = v;
        }
      } catch {
        // not an event line
      }
    }
  } else {
    try {
      u = JSON.parse(text).usage ?? {};
    } catch {
      u = {};
    }
  }
  rec.input = u.input_tokens ?? 0;
  rec.cacheRead = u.cache_read_input_tokens ?? 0;
  rec.write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  rec.write5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
  rec.output = u.output_tokens ?? 0;
  rec.costUsd = costUsd(model, { input: rec.input, output: rec.output, cacheRead: rec.cacheRead, cacheWrite5m: rec.write5m, cacheWrite1h: rec.write1h }) ?? NaN;
  spent += Number.isFinite(rec.costUsd) ? rec.costUsd : 0;
  if (spent > CAP && !capped) {
    capped = true;
    process.stdout.write(`\nSTOPPED: spending reached $${spent.toFixed(4)}, over the cap of $${CAP}.\n`);
    current?.agent?.stop();
  }
}

function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-cache-live-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, "README.md"), "# Till\n\nA tiny checkout calculator. `total()` in src/app.ts adds up a basket's prices.\n");
  fs.writeFileSync(
    path.join(dir, "src", "app.ts"),
    "export interface Item {\n  name: string;\n  price: number;\n}\n\n/** The basket's total price, in dollars. */\nexport function total(items: Item[]): number {\n  return items.reduce((sum, i) => sum + i.price, 0);\n}\n"
  );
  fs.writeFileSync(path.join(dir, "docs", "decisions.md"), "# Decisions\n\n");
  return dir;
}

async function play(name: string, cache: PromptCacheOptions | false, compactAtTokens: number, turns: string[], apiKey: string): Promise<Run> {
  const run: Run = {
    name,
    cache,
    compactAtTokens,
    turns,
    wire: [],
    calls: [],
    replyLines: [],
    chat: { total: emptyTally(), estimateUsd: 0, since: null },
    compactions: 0,
    answer: "",
    log: [],
    agent: null,
  };
  current = run;
  const ws = workspace();
  const agent = new Agent({
    apiKey,
    model: MODEL,
    baseUrl: "https://api.anthropic.com",
    workspaceRoot: ws,
    promptCache: cache,
    compactAtTokens,
    // File edits inside the throwaway folder only; nothing else is run.
    requestApproval: async (req) => (req.tool === "write_file" || req.tool === "edit_file" ? "allow" : "deny"),
    onEvent: (e: AgentEvent) => {
      if (e.type === "turn-done") run.calls.push({ purpose: "agent", model: e.model ?? MODEL, usage: e.usage });
      if (e.type === "usage") run.calls.push({ purpose: "compaction", model: e.model, usage: e.usage });
      if (e.type === "notice" && e.text.startsWith("To save space")) run.compactions++;
    },
    log: (line) => run.log.push(line),
  });
  run.agent = agent;
  // Core's own request logging (sizes and counts) goes to the run's log, not the screen.
  const say = console.log;
  console.log = (...parts: unknown[]) => run.log.push(parts.map(String).join(" "));
  try {
    for (const text of turns) {
      if (capped) break;
      const before = run.calls.length;
      await agent.send(text);
      await Promise.all(run.wire.map((w) => w.done));
      const calls = run.calls.slice(before);
      run.replyLines.push(replyLine(tallyOf(calls), null));
      run.chat = addToChat(run.chat, calls, null);
      say(`  ${name} request ${run.replyLines.length}: ${run.replyLines[run.replyLines.length - 1]}`);
    }
  } finally {
    console.log = say;
  }
  const last = [...agent.getHistory()].reverse().find((m) => m.role === "assistant" && typeof m.content === "string" && m.content.trim());
  run.answer = typeof last?.content === "string" ? last.content : "";
  fs.rmSync(ws, { recursive: true, force: true });
  current = null;
  return run;
}

const money = (n: number) => `$${n.toFixed(4)}`;
const num = (n: number) => n.toLocaleString("en-US");

/** Each API request next to the readout's figures for it. True when every one matches. */
function table(run: Run): boolean {
  console.log(`\nRun ${run.name}: caching ${run.cache ? `on (${run.cache.ttl ?? "1h"})` : "off"}, compaction above ${num(run.compactAtTokens)} tokens`);
  let all = true;
  run.wire.forEach((w, i) => {
    const c = run.calls[i];
    const u = c?.usage ?? {};
    const read = u.cache_read_input_tokens ?? 0;
    const write = u.cache_creation_input_tokens ?? 0;
    const fresh = (u.prompt_tokens ?? 0) - read - write;
    const same =
      !!c &&
      (c.purpose === "compaction") === (w.kind === "notes") &&
      fresh === w.input &&
      read === w.cacheRead &&
      write === w.write5m + w.write1h &&
      (u.completion_tokens ?? 0) === w.output &&
      Math.abs((u.cost_usd ?? NaN) - w.costUsd) < 1e-7;
    all &&= same;
    console.log(
      `  ${String(w.n).padStart(2)} ${w.kind.padEnd(5)} input ${num(w.input).padStart(7)} | read ${num(w.cacheRead).padStart(7)} | write ${num(w.write5m + w.write1h).padStart(6)}` +
        `${w.write1h ? ` (1h ${num(w.write1h)})` : ""} | out ${num(w.output).padStart(5)} | ${money(w.costUsd)} | readout ${same ? "same" : "DIFFERENT"} | markers: ${w.markers.join(", ") || "none"}`
    );
  });
  if (run.calls.length !== run.wire.length) {
    all = false;
    console.log(`  The readout counted ${run.calls.length} calls; the wire saw ${run.wire.length}.`);
  }
  console.log(`  Readout total: ${chatLine(run.chat)}`);
  return all;
}

const cost = (run: Run) => run.wire.reduce((s, w) => s + w.costUsd, 0);

async function main(): Promise<void> {
  if (!DRY && !flag("--yes")) {
    console.log(
      [
        "This sends real requests to the Anthropic API on your key and costs money.",
        `Model ${MODEL}; about $0.50 in all on Sonnet 5.5; it stops itself past $${CAP}.`,
        "Runs: A (6 requests, caching off), B (the same, caching on), C (caching on, compaction forced low, 7 requests).",
        "Run it with --yes, or with --dry-run to check the script against the local stand-in for free.",
      ].join("\n")
    );
    return;
  }
  let stub: AnthropicStub | null = null;
  let apiKey = "";
  if (DRY) {
    stub = await startAnthropicStub({ cache: true });
    let id = 0;
    stub.respond = (body) => {
      if (!body.tools?.length) {
        return { blocks: [{ type: "text", text: "Done: README.md and src/app.ts read. Decision: prices in cents (docs/decisions.md). Unfinished: convert total() to cents; update README.md." }] };
      }
      const last = body.messages[body.messages.length - 1];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const answered = Array.isArray(last?.content) && last.content.some((b: any) => b.type === "tool_result");
      return answered
        ? { blocks: [{ type: "text", text: "Done." }] }
        : { blocks: [{ type: "tool_use", id: `toolu_${++id}`, name: "read_file", input: { path: "README.md" } }], stopReason: "tool_use" };
    };
    overrideAnthropicEndpoint(stub.url);
    apiKey = "stand-in";
    console.log("DRY RUN against the local stand-in: no money is spent, and the model's answers are canned.");
  } else {
    apiKey = process.env.ANTHROPIC_API_KEY ?? "";
    if (!apiKey) {
      console.log("Set ANTHROPIC_API_KEY in this shell first (your direct Anthropic key). It is read, never printed.");
      process.exitCode = 2;
      return;
    }
  }

  try {
    const a = await play("A", false, 100_000, TURNS, apiKey);
    const b = capped ? null : await play("B", { ttl: "1h" }, 100_000, TURNS, apiKey);
    const c = capped ? null : await play("C", { ttl: "1h" }, 200, [...TURNS, RECALL], apiKey);

    const sameA = table(a);
    const sameB = b ? table(b) : false;
    const sameC = c ? table(c) : false;

    console.log("\nResults");
    console.log(`  Spent in all: ${money(spent)} (cap $${CAP})${capped ? " — STOPPED AT THE CAP, results incomplete" : ""}`);
    console.log(`  Run A (no caching): ${money(cost(a))}`);
    if (b) {
      const later = b.wire.filter((w) => w.n > 1);
      const prompt = later.reduce((s, w) => s + w.input + w.cacheRead + w.write5m + w.write1h, 0);
      const read = later.reduce((s, w) => s + w.cacheRead, 0);
      const reading = later.filter((w) => w.cacheRead > 0).length;
      const ratio = cost(b) / cost(a);
      console.log(`  Run B (caching):    ${money(cost(b))} = ${(ratio * 100).toFixed(0)}% of run A  [target under 40%: ${ratio < 0.4 ? "met" : "NOT met"}]`);
      console.log(`  Run B, requests 2 on: ${reading} of ${later.length} read from the cache; reads are ${((read / Math.max(prompt, 1)) * 100).toFixed(0)}% of their input  [target 80%: ${read / Math.max(prompt, 1) >= 0.8 ? "met" : "NOT met"}]`);
    }
    console.log(`  Readout equals the API's figures: A ${sameA ? "yes" : "NO"}, B ${b ? (sameB ? "yes" : "NO") : "not run"}, C ${c ? (sameC ? "yes" : "NO") : "not run"}`);
    if (c) {
      console.log(`  Run C: ${c.compactions} compaction(s); ${c.log.filter((l) => l.startsWith("cache:")).length} logged cache miss(es) after them`);
      console.log(`  Run C, what the last answer still names${DRY ? " (canned answers: meaningful only live)" : ""}:`);
      for (const [what, re] of RECALL_CHECKS) console.log(`    ${re.test(c.answer) ? "yes" : "NO "}  ${what}`);
      console.log(`  The answer:\n${c.answer.split("\n").map((l) => `    ${l}`).join("\n")}`);
    }

    const report = path.join(os.tmpdir(), `cascade-cache-live-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    const plain = (r: Run | null) =>
      r && {
        name: r.name,
        cache: r.cache,
        compactAtTokens: r.compactAtTokens,
        requests: r.wire.map(({ done: _done, ...w }) => w),
        readout: { replies: r.replyLines, chat: chatLine(r.chat), calls: r.calls },
        compactions: r.compactions,
        cacheLog: r.log.filter((l) => l.startsWith("cache:") || l.includes("compact")),
        costUsd: cost(r),
      };
    fs.writeFileSync(report, JSON.stringify({ model: MODEL, dryRun: DRY, spentUsd: spent, capped, runs: [plain(a), plain(b), plain(c)] }, null, 2));
    console.log(`\nReport: ${report}`);
  } finally {
    if (stub) {
      overrideAnthropicEndpoint(null);
      await stub.close();
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});

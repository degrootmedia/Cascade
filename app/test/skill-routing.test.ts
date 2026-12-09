/**
 * Which skill a Chat request loads, and the film pipeline's check: a plain request (a short motion graphic) loads
 * no skill and cannot drive the production tools, even in autonomous mode; a film request loads exactly
 * production:film, says why, and turns the pipeline on for the chat.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Agent, SKILL_HEADER, routeSkill, routedSkillOf, type AgentEvent, type AgentTool } from "@core";
import { FILM_SKILL, chatRoutableSkills, makeReadSkillTool, routableSkills, seedSkills, skillInstructions } from "../src/main/skills.js";
import { PIPELINE_OFF, gateProductionTools, makeProductionAgentTools, type ProductionToolHost } from "../src/main/production-tools.js";
import { expandCommand } from "../src/shared/commands.js";
import type { Production } from "../src/shared/ipc.js";

const BUNDLED = path.resolve(__dirname, "../skills");
const FILM_FILE = path.join(BUNDLED, "production", "film", "SKILL.md");
/** The film skill's header as it shipped until 2026-12-05. */
const OLD_HEADER = "---\nnamespace: production\nkind: sequential\ntriggers: make a short film, create a film, produce an animation, storyboard a script, animate a script, use cascade productions, production assistant\n---\n";
/** The sentence the film skill gained on 2026-12-09 (Chat's own picture tool is not for the film). */
const ADDED_1209 =
  " One `cascade_*` tool is **not** for the film:\n  `cascade_generate_images` saves loose pictures in the chat's folder and\n  registers nothing in the production, so never use it for a frame, a style\n  frame, a character sheet or a reference.";
/** The film skill as it shipped from 2026-12-05 until 2026-12-09: today's text without that sentence. */
const filmOf1205 = () => fs.readFileSync(FILM_FILE, "utf8").replace(/\r\n/g, "\n").replace(ADDED_1209, "");
/** And as it shipped until 2026-12-05: the same text under the old header. */
const oldFilm = () => filmOf1205().replace(/^---\n[\s\S]*?\n---\n/, OLD_HEADER);

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cascade-routing-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the bundled skills, as the router sees them", () => {
  const skills = routableSkills(BUNDLED);

  it("only production:film is loaded by a phrase, and no longer by \"produce an animation\"", () => {
    const auto = skills.filter((s) => s.autoTriggers?.length);
    expect(auto.map((s) => s.label)).toEqual([FILM_SKILL]);
    expect(auto[0].autoTriggers).not.toContain("produce an animation");
    expect(auto[0].notFor).toEqual(expect.arrayContaining(["motion graphic", "title card", "logo animation", "explainer"]));
    expect(skills.length).toBeGreaterThan(5);
  });

  it("a short motion graphic loads nothing; a short film loads production:film alone", () => {
    expect(routeSkill("make a 10-second motion graphic", skills)).toBeNull();
    expect(routeSkill("Produce an animation of our logo spinning", skills)).toBeNull();
    expect(routeSkill("make a short film about a lighthouse", skills)).toEqual({ skill: FILM_SKILL, how: "trigger", reason: 'your message says "make a short film"' });
  });

  it("talk about films, the Production Assistant or a film look loads nothing (review, 2026-12-05)", () => {
    for (const text of [
      "How do I open the Production Assistant?",
      "What does the production assistant do with my clips?",
      "make a film poster for my movie",
      "make a film grain overlay for this photo",
      "Create a film festival flyer for Saturday.",
      "I don't want to make a film, just a GIF.",
      "Please don't make a short film yet, I'm still writing.",
      "give this a film look",
      // Second review (2026-12-05): questions about the assistant, or about how to make a film.
      "Is there a bug in the production assistant?",
      "Can you see my clips in the production assistant?",
      "Why is the timeline empty in the production assistant?",
      "I uploaded a photo in the production assistant",
      "How do I use the production assistant?",
      "Why can't I use the production assistant?",
      "I can't use the production assistant, it crashes",
      "how do I make a short film?",
      "Tell me how to make a short film",
    ]) {
      expect(routeSkill(text, skills), text).toBeNull();
    }
    for (const text of ["Use the Production Assistant for this one.", "Can you make a short film about my cat?", "Storyboard a script I wrote, attached."]) {
      expect(routeSkill(text, skills)?.skill, text).toBe(FILM_SKILL);
    }
  });

  it("/film names the film skill; /research names spec:research", () => {
    expect(routeSkill(expandCommand("/film a lighthouse at dusk")!.instruction, skills)).toMatchObject({ skill: FILM_SKILL, how: "named" });
    expect(routeSkill(expandCommand("/research the export code")!.instruction, skills)).toMatchObject({ skill: "spec:research", how: "named" });
  });

  it("a chat routes the film skill when it has the production tools, and the others when it has read_skill (review, 2026-12-05)", () => {
    const labels = (tools: string[]) => chatRoutableSkills(BUNDLED, (name) => tools.includes(name)).map((s) => s.label);
    // An allowlist without read_skill still has the pipeline's tools: a film request loads the film skill.
    expect(labels(["cascade_create_production"])).toEqual([FILM_SKILL]);
    // Without the pipeline's tools the film skill could only be refused: it is not routed.
    expect(labels(["read_skill"])).not.toContain(FILM_SKILL);
    expect(labels(["read_skill"])).toContain("spec:research");
    expect(labels(["read_skill", "cascade_create_production"]).length).toBe(skills.length);
    expect(labels([])).toEqual([]);
  });

  it("a routed skill brings exactly what read_skill gives for its name", async () => {
    const read = (await makeReadSkillTool(BUNDLED).run({ name: FILM_SKILL }, "")) as string;
    expect(skillInstructions(BUNDLED, FILM_SKILL)).toBe(read);
    expect(read).toContain("references/tools.md");
    expect(skillInstructions(BUNDLED, "nope:nothing")).toBeNull();
  });
});

describe("an installed film skill", () => {
  const mine = () => path.join(dir, "production", "film", "SKILL.md");

  it("is brought up to date when nobody edited it, from every earlier version and with either line ending", () => {
    const latest = fs.readFileSync(FILM_FILE, "utf8");
    expect(latest).toContain("cascade_generate_images");
    for (const earlier of [oldFilm(), filmOf1205()]) {
      expect(earlier.replace(/\r\n/g, "\n")).not.toBe(latest.replace(/\r\n/g, "\n"));
      for (const eol of ["\n", "\r\n"]) {
        seedSkills(dir, BUNDLED);
        fs.writeFileSync(mine(), earlier.replace(/\n/g, eol));
        seedSkills(dir, BUNDLED);
        expect(fs.readFileSync(mine(), "utf8")).toBe(latest);
      }
    }
  });

  it("an edited copy stays the user's, and still routes by the app's own list", () => {
    seedSkills(dir, BUNDLED);
    const edited = `${oldFilm()}\nMy own note.\n`;
    fs.writeFileSync(mine(), edited);
    seedSkills(dir, BUNDLED);
    expect(fs.readFileSync(mine(), "utf8")).toBe(edited);
    const film = routableSkills(dir).find((s) => s.label === FILM_SKILL)!;
    expect(film.autoTriggers).toContain("make a short film");
    expect(film.autoTriggers).not.toContain("produce an animation");
    expect(routeSkill("make a 10-second motion graphic", routableSkills(dir))).toBeNull();
  });

  it("route: manual in the file turns automatic loading off; route: auto uses the file's own phrases", () => {
    fs.mkdirSync(path.dirname(mine()), { recursive: true });
    fs.writeFileSync(mine(), "---\nnamespace: production\nroute: manual\ntriggers: make a short film\n---\nFilm.\n");
    expect(routableSkills(dir).find((s) => s.label === FILM_SKILL)).toEqual({ label: FILM_SKILL });
    fs.writeFileSync(mine(), "---\nnamespace: production\nroute: auto\ntriggers: shoot a movie\nnot-for: home video\n---\nFilm.\n");
    expect(routableSkills(dir).find((s) => s.label === FILM_SKILL)).toEqual({ label: FILM_SKILL, autoTriggers: ["shoot a movie"], notFor: ["home video"] });
  });
});

describe("read_skill in Chat", () => {
  it("asks for a reason, and refuses what it is told to", async () => {
    const tool = makeReadSkillTool(BUNDLED, { requireReason: true, refuse: (label) => (label === FILM_SKILL ? "off" : null) });
    expect(tool.definition.function.parameters.required).toEqual(["name", "reason"]);
    expect(await tool.run({ name: "spec:research" }, "")).toMatch(/^ERROR: say in "reason"/);
    expect(await tool.run({ name: "spec:research", reason: "the user asked to explore" }, "")).toContain("research");
    expect(await tool.run({ name: FILM_SKILL, reason: "a film" }, "")).toBe("ERROR: off");
    // Elsewhere (Mograph, tests) it is as before.
    expect(makeReadSkillTool(BUNDLED).definition.function.parameters.required).toEqual(["name"]);
  });
});

describe("the production tools in a chat", () => {
  function host() {
    const run = vi.fn(async () => ({ meta: { id: "p1", name: "Spot", folder: "C:/films/spot" }, scenes: [] }) as unknown as Production);
    const h: ProductionToolHost = {
      run: run as unknown as ProductionToolHost["run"],
      list: () => [],
      load: () => null,
      activeId: () => null,
      defaultParentFolder: () => "C:/films",
      assemblyReport: () => ({ totalSec: 0, stills: [], blanks: [], suspiciousStills: [] }),
    };
    return { h, run };
  }

  /** A model that answers every request by creating a production, then stops. */
  function stubModel(sent: string[]) {
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { messages: Array<{ role: string }> };
      sent.push(init.body);
      const last = body.messages[body.messages.length - 1];
      const chunk =
        last.role === "tool"
          ? { choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] }
          : { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${sent.length}`, type: "function", function: { name: "cascade_create_production", arguments: '{"name":"Spot"}' } }] }, finish_reason: "tool_calls" }] };
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`));
          c.close();
        },
      });
      return { ok: true, status: 200, body: stream } as unknown as Response;
    });
  }

  function chat(on: { value: boolean }, tools: Record<string, AgentTool>, events: AgentEvent[]) {
    return new Agent({
      apiKey: "k",
      model: "m",
      baseUrl: "https://llm.test/v1",
      workspaceRoot: dir,
      autonomousMode: true,
      extraTools: { ...gateProductionTools(tools, () => on.value), read_skill: makeReadSkillTool(BUNDLED, { requireReason: true }) },
      skillRouting: {
        skills: routableSkills(BUNDLED),
        load: (label) => skillInstructions(BUNDLED, label),
        onRoute: (r) => {
          if (r.skill === FILM_SKILL) on.value = true;
        },
      },
      requestApproval: async () => "deny",
      onEvent: (e) => events.push(e),
    });
  }

  it("a motion graphic request loads no skill, and the tools refuse to make a production, in autonomous mode too", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { h, run } = host();
    const sent: string[] = [];
    stubModel(sent);
    const events: AgentEvent[] = [];
    const agent = chat({ value: false }, makeProductionAgentTools(h), events);
    await agent.send("make a 10-second motion graphic");
    expect(run).not.toHaveBeenCalled();
    expect(agent.getHistory().some((m) => routedSkillOf(m))).toBe(false);
    expect(sent[0]).not.toContain(SKILL_HEADER);
    expect(agent.getHistory().find((m) => m.role === "tool")?.content).toBe(`ERROR: ${PIPELINE_OFF}`);
    expect(events.some((e) => e.type === "notice" && e.text.startsWith("Skill:"))).toBe(false);
    // The read-only listing still answers.
    expect(gateProductionTools(makeProductionAgentTools(h), () => false).cascade_list_productions.refuse).toBeUndefined();
  });

  it("a film request loads production:film alone, says why, and the pipeline runs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { h, run } = host();
    const sent: string[] = [];
    stubModel(sent);
    const events: AgentEvent[] = [];
    const on = { value: false };
    const agent = chat(on, makeProductionAgentTools(h), events);
    await agent.send("make a short film about a lighthouse");
    expect(on.value).toBe(true);
    expect(run).toHaveBeenCalledWith("create", "Spot", "C:/films");
    const routed = agent.getHistory().filter((m) => routedSkillOf(m));
    expect(routed.map(routedSkillOf)).toEqual([FILM_SKILL]);
    expect(String(routed[0].content)).toContain(skillInstructions(BUNDLED, FILM_SKILL)!);
    expect(events).toContainEqual({ type: "notice", tone: "info", text: `Skill: ${FILM_SKILL} — your message says "make a short film".` });
    // Exactly one skill's text went to the model: no other SKILL.md rode along.
    expect(sent[0].split(SKILL_HEADER).length).toBe(2);
  });
});

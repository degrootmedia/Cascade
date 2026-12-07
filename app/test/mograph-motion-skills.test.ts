/**
 * The motion skills (`surface-skills/motion/`) are what the Mograph Assistant reads to plan, time and check a
 * video, so they are tested like the mograph skill: each one loads whole through read_skill under its label,
 * stays under the skills cap, has frontmatter the loader reads, and every json example in it is spec data the
 * validator accepts. The Mograph agent's system prompt lists them, and not the mograph skill itself (that is
 * its instructions).
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { dataDir } = vi.hoisted(() => {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  return { dataDir: `${base}/cascade-mograph-motion-skills-${process.pid}-${Date.now()}` };
});
vi.mock("electron", () => ({ app: { getPath: () => dataDir } }));

import type { SkillMeta } from "@core";
import { loadSkills, makeReadSkillTool, MAX_SKILL_CHARS, parseFrontmatter } from "../src/main/skills.js";
import { createMographSessions, surfaceSkill } from "../src/main/mograph/session.js";
import * as store from "../src/main/mograph/store.js";
import { useTestProduction } from "./mograph-test-production.js";
import { starterSpec, validateSpec, type MographElement, type MographSpec } from "../src/shared/mograph/spec.js";

/** The production the videos belong to (their files go in its folder). */
const PROD = useTestProduction(dataDir);

const root = path.resolve(__dirname, "../surface-skills");
const motionDir = path.join(root, "motion");
const NAMES = ["motion-graphics", "motion-design", "gsap-core", "gsap-timeline", "gsap-utils", "gsap-plugins"];
const LABELS = NAMES.map((n) => `motion:${n}`);
const read = (name: string): string => fs.readFileSync(path.join(motionDir, `${name}.md`), "utf8");
const labelOf = (s: SkillMeta): string => (s.namespace ? `${s.namespace}:${s.name}` : s.name);

/** The surface skill as main/index.ts gives it to the Mograph Assistant (index.ts's loadSkillBody, the real loader). */
const io = {
  loadSkillBody: (dir: string) => parseFrontmatter(fs.readFileSync(path.join(dir, "mograph", "SKILL.md"), "utf8").slice(0, MAX_SKILL_CHARS)).body.trim(),
  loadSkills,
  makeReadSkillTool,
};

/** Each fenced code block of a file: its language label and its text. */
function codeBlocks(text: string): Array<{ lang: string; body: string }> {
  const out: Array<{ lang: string; body: string }> = [];
  let open: { lang: string; lines: string[] } | null = null;
  for (const line of text.split("\n")) {
    if (!open && line.startsWith("```")) open = { lang: line.slice(3).trim(), lines: [] };
    else if (open && line.trim() === "```") {
      out.push({ lang: open.lang, body: open.lines.join("\n") });
      open = null;
    } else open?.lines.push(line);
  }
  expect(open).toBeNull(); // every block is closed
  return out;
}

/** A spec with every element the examples animate, each of the type its example needs. */
const el = {
  text: (id: string): MographElement => ({ id, type: "text", text: "Three words here", props: { x: 100, y: 300, width: 600 } }),
  path: (id: string): MographElement => ({ id, type: "shape", shape: "path", d: "M 0 0 L 100 0 L 100 100 Z", props: { x: 0, y: 0, stroke: "#ffffff", strokeWidth: 2 } }),
  rect: (id: string): MographElement => ({ id, type: "shape", shape: "rect", props: { x: 100, y: 400, width: 40, height: 40, fill: "#ffffff" } }),
  html: (id: string): MographElement => ({ id, type: "html", html: '<div data-part="bar"></div><div data-part="a"></div><div data-part="b"></div><div data-part="c"></div>', css: ".stacked div{width:10px}", props: { x: 0, y: 0, width: 400, height: 200 } }),
};
const rects = ["badge", "train", "box", "fade", "dot", "bell", "orb", "photo", "map", "pin", "rule", "logo", ...[1, 2, 3, 4, 5].flatMap((i) => [`card${i}`, `dot${i}`]), ...[1, 2, 3].map((i) => `bar${i}`), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `c${i}`)];
const host: MographSpec = {
  ...starterSpec("Motion skills"),
  elements: [
    ...["title", "intro", "headline", "cta"].map(el.text),
    ...["route", "blob", "line", "goal"].map(el.path),
    ...["board", "panel"].map(el.html),
    { id: "dial", type: "group", props: { x: 600, y: 300, width: 80, height: 80 } } as MographElement,
    ...rects.map(el.rect),
  ],
  tracks: [],
  meta: { ...starterSpec("Motion skills").meta, durationMs: 20_000, fps: 30 },
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isTween = (v: unknown): boolean => isObj(v) && "target" in v && ("to" in v || "from" in v || "flip" in v);
const isElement = (v: unknown): boolean => isObj(v) && "id" in v && "type" in v;
const isTrack = (v: unknown): boolean => isObj(v) && "target" in v && "property" in v && "keyframes" in v;

/** The spec a json example belongs in: a whole spec as it is, a fragment put into the host. Null: not spec data. */
function specFor(doc: unknown): unknown {
  const list = Array.isArray(doc) ? doc : [doc];
  if (isObj(doc) && "version" in doc) return doc;
  if (isObj(doc) && "gsap" in doc) return { ...host, gsap: doc.gsap };
  if (list.length && list.every(isTrack)) return { ...host, tracks: list };
  if (list.length && list.every(isTween)) return { ...host, gsap: { tweens: list } };
  if (list.length && list.every(isElement)) {
    const ids = new Set(list.map((e) => (e as { id: string }).id));
    return { ...host, elements: [...host.elements.filter((e) => !ids.has(e.id)), ...(list as MographElement[])] };
  }
  return null;
}

describe("motion skills", () => {
  it("the folder holds exactly the six skills and the notices", () => {
    expect(fs.readdirSync(motionDir).sort()).toEqual([...NAMES.map((n) => `${n}.md`), "_NOTICES.md"].sort());
  });

  for (const name of NAMES) {
    describe(name, () => {
      const text = read(name);

      it("loads whole through read_skill under its label, and is within the 20,000-character cap", async () => {
        expect(text.length).toBeLessThanOrEqual(MAX_SKILL_CHARS);
        expect(await makeReadSkillTool(root).run({ name: `motion:${name}` }, root)).toBe(text);
      });

      it("has frontmatter the loader reads: a kind, the motion namespace, triggers, and a whole description", () => {
        const { meta, body } = parseFrontmatter(text);
        expect(text).toMatch(/^---\nkind: (sequential|advisory|utility)\n/);
        expect(["sequential", "advisory", "utility"]).toContain(meta.kind);
        expect(meta.namespace).toBe("motion");
        expect(meta.triggers?.length).toBeGreaterThan(0);
        const listed = loadSkills(root).find((s) => labelOf(s) === `motion:${name}`);
        // The description is the body's first line: never cut short by the loader's 200-character cap.
        const first = body.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
        expect(listed?.description).toBe(first);
        expect(first.length).toBeGreaterThan(0);
        expect(first.length).toBeLessThanOrEqual(200);
      });

      it("every json example is spec data the validator accepts; no code to run", () => {
        const blocks = codeBlocks(text);
        // Data, never code: every block says what it holds, and none of it is a script.
        for (const b of blocks) expect([b.lang, /^(javascript|js|jsx|mjs|cjs|ts|tsx|typescript|html)$/i.test(b.lang) || b.lang === ""]).toEqual([b.lang, false]);
        // GSAP calls are named (`gsap.to()`), never written out with arguments.
        expect(text).not.toMatch(/gsap\.(to|from|fromTo|set|timeline|registerPlugin)\([^.)]/);
        const json = blocks.filter((b) => b.lang === "json");
        for (const b of json) {
          const spec = specFor(JSON.parse(b.body) as unknown);
          expect([b.body.slice(0, 60), spec === null ? "not spec data" : "ok"]).toEqual([b.body.slice(0, 60), "ok"]);
          const r = validateSpec(spec);
          expect([b.body.slice(0, 60), r.ok ? [] : r.errors]).toEqual([b.body.slice(0, 60), []]);
        }
      });

      it("credits its source", () => {
        const last = text.trimEnd().split("\n").pop() ?? "";
        if (name === "motion-graphics") expect(last).toMatch(/after ideas in awesomeclaude\.ai's motion-graphics skill; not copied\.$/);
        else expect(last).toMatch(/^Adapted for Cascade from .+ \(MIT, .*commit [0-9a-f]{40}\); licence text in motion\/_NOTICES\.md\.$/);
      });
    });
  }

  it("points only at skills and mograph reference files that exist", () => {
    for (const name of NAMES) {
      const text = read(name);
      for (const [label] of text.matchAll(/(?<=`)motion:[a-z-]+(?=`)/g)) expect([name, label, LABELS.includes(label)]).toEqual([name, label, true]);
      for (const [ref] of text.matchAll(/references\/[a-z0-9-]+\.md/g)) expect([name, ref, fs.existsSync(path.join(root, "mograph", ref))]).toEqual([name, ref, true]);
    }
  });

  it("the notices hold each MIT licence and name every file adapted from it; the loader never lists them, and they ship", () => {
    const notices = fs.readFileSync(path.join(motionDir, "_NOTICES.md"), "utf8");
    expect(loadSkills(root).map(labelOf)).not.toContain("motion:_NOTICES");
    expect(notices.match(/Permission is hereby granted, free of charge/g)).toHaveLength(2);
    expect(notices).toContain("Copyright (c) 2025 LottieFiles");
    expect(notices).toContain("Copyright (c) 2026 GreenSock");
    for (const name of NAMES) {
      const commit = /commit ([0-9a-f]{40})/.exec(read(name))?.[1];
      expect([name, notices.includes(`\`${name}.md\``)]).toEqual([name, true]);
      if (commit) expect([name, notices.includes(commit)]).toEqual([name, true]);
    }
    expect(notices).toContain("awesomeclaude.ai");
    // The repo ignores every name starting with "_": the notices must be let back in, or a clone ships without them.
    const ignore = fs.readFileSync(path.resolve(__dirname, "../../.gitignore"), "utf8").split(/\r?\n/).map((l) => l.trim());
    expect(ignore).toContain("_*");
    expect(ignore).toContain("!app/surface-skills/**/_NOTICES.md");
  });
});

describe("the Mograph Assistant's skills", () => {
  it("lists the motion skills for read_skill, not the mograph skill (its instructions); SKILL.md names the same ones", () => {
    const skill = surfaceSkill(root, io);
    expect(skill.metas.map(labelOf).sort()).toEqual([...LABELS].sort());
    expect(skill.instructions.startsWith("# ")).toBe(true);
    expect(skill.instructions).toContain("## 2. Choosing the approach");
    const named = new Set(fs.readFileSync(path.join(root, "mograph", "SKILL.md"), "utf8").match(/`motion:[a-z-]+`/g)?.map((s) => s.slice(1, -1)));
    expect([...named].sort()).toEqual([...LABELS].sort());
  });

  describe("on the wire", () => {
    const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> }> = [];
    let server: http.Server;
    let baseUrl = "";
    beforeAll(async () => {
      // A model that answers every request with one line of text.
      server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
        chunk({ role: "assistant", content: "Noted." });
        chunk({}, "stop");
        res.write(`data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    });
    afterAll(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it("the system prompt lists each motion skill, the mograph skill is not listed, and read_skill reads them", async () => {
      const sessions = createMographSessions({
        provider: () => ({ id: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-test", baseUrl, helperModel: "openai/gpt-test", maxIterations: 5 }),
        modelHasVision: () => false,
        requestApproval: async () => "deny" as never,
        emit: () => undefined,
        skill: () => surfaceSkill(root, io),
        listAssets: (id) => store.listAssets(id),
        renderCheck: async () => ({ report: { issues: [], times: [0] }, images: [] }),
        missingKeyMessage: () => "No key.",
        friendlyError: (e) => (e instanceof Error ? e.message : String(e)),
      });
      await sessions.send(store.createProject(PROD, "Motion").id, "A 6-second logo reveal.");
      const first = requests[0];
      expect(first.messages[0].role).toBe("system");
      const system = String(first.messages[0].content);
      expect(system).toContain("You are the Mograph Suite assistant");
      expect(system).toContain("call read_skill with a skill's exact name");
      for (const label of LABELS) expect([label, new RegExp(`^- ${label}: \\S`, "m").test(system)]).toEqual([label, true]);
      expect(system).not.toMatch(/^- mograph\b/m);
      expect(first.tools?.map((t) => t.function.name)).toContain("read_skill");
    });
  });
});

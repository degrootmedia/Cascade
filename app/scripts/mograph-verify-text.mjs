/**
 * Part of mograph-verify.mjs (run that): a text's words, changed three ways.
 *
 *   - typed over the text in the preview: a real double-click opens a field
 *     laid exactly on it (also on a text turned and scaled inside a group);
 *     typing shows at once in the preview, the panel and the saved spec; Enter
 *     or a click elsewhere keeps the words, Escape puts the old ones back;
 *     only the words change, never the font, size, color, place or motion;
 *     one editing is one undo step
 *   - typed in the properties panel's Words field
 *   - asked of the assistant ("Change the title to ..."): it reads the spec and
 *     patches only that text's words, as the skill tells it; Undo puts them back
 *
 * And how a text fits its box: a plain text with a width wraps inside it and
 * grows downward (a word longer than the width breaks); one without a width
 * grows sideways. The preview never scrolls while typing.
 */
import { openNew } from "./mograph-verify-objects.mjs";

const scene = {
  version: 1,
  kind: "2d",
  approach: { id: "explainer", reason: "Texts in every kind of box, to type in." },
  meta: { title: "Words", width: 1280, height: 720, fps: 30, durationMs: 4000, background: "#0d1117" },
  elements: [
    { id: "title", type: "text", text: "Northwind", fontFamily: "Georgia, serif", fontWeight: 700, italic: true, align: "center", lineHeight: 1.1, props: { x: 0, y: 110, width: 1280, fontSize: 88, letterSpacing: 2, color: "#f0f6fc" } },
    { id: "box", type: "text", text: "A box 300 wide", props: { x: 80, y: 300, width: 300, fontSize: 40, color: "#ffd33d" } },
    { id: "free", type: "text", text: "No width", props: { x: 640, y: 300, fontSize: 40, color: "#8b949e" } },
    { id: "card", type: "group", props: { x: 660, y: 470, width: 400, height: 160, rotate: 12, scale: 1.25 } },
    { id: "card-bg", type: "shape", shape: "rect", parent: "card", props: { width: 400, height: 160, radius: 12, fill: "#223344" } },
    { id: "label", type: "text", parent: "card", text: "Inside a turned card", props: { x: 24, y: 40, width: 300, fontSize: 32, rotate: -4, color: "#ffffff" } },
  ],
  tracks: [
    // At the playhead (0) the title is drawn at 0.9: the field must take the text's own transform.
    { target: "title", property: "scale", keyframes: [{ t: 0, value: 0.9 }, { t: 800, value: 1, ease: "outCubic" }] },
    { target: "box", property: "opacity", keyframes: [{ t: 0, value: 1 }, { t: 3000, value: 1 }, { t: 3600, value: 0 }] },
  ],
};

/** What the stand-in assistant saw for each "Change the title to" request: the turn and its instructions. */
export const textTurns = [];

/** The stand-in assistant, working as the skill says: read the spec, then replace only that text's words, by its id. */
export function answerText(turn, use, usage, system) {
  textTurns.push({ turn, system });
  if (turn.results.length === 0) return { blocks: [{ type: "text", text: "Let me read the video first." }, use("mograph_get_spec", {})], usage: usage(5000, 30) };
  if (turn.results.length === 1) {
    const words = /Change the title to "([^"]+)"/.exec(turn.text)?.[1];
    const spec = JSON.parse(/^Current spec:\n(.*)\n\nAssets:/s.exec(turn.results[0])?.[1] ?? "null");
    // The text that shows the title on screen (never meta.title, the video's name).
    const target = spec?.elements.find((e) => e.type === "text" && e.id === "title");
    if (!words || !target) return { blocks: [{ type: "text", text: "I could not find the title." }], usage: usage(5200, 20) };
    return { blocks: [use("mograph_patch_spec", { ops: [{ op: "replace", path: `/elements/${target.id}/text`, value: words }] })], usage: usage(6000, 40) };
  }
  return { blocks: [{ type: "text", text: "**Approach:** explainer, as before.\n**What it shows:** the same video, with the title's new words.\n**Still wrong:** nothing." }], usage: usage(6200, 40) };
}

/** The same JSON whatever the order of its keys. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const elOf = (spec, id) => spec.elements.find((e) => e.id === id);
/** Two specs that differ at most in the words of one text. */
const onlyWords = (a, b, id) => same({ ...a, elements: a.elements.map((e) => (e.id === id ? { ...e, text: "" } : e)) }, { ...b, elements: b.elements.map((e) => (e.id === id ? { ...e, text: "" } : e)) });
const box = (r) => (r ? `${r.x.toFixed(1)},${r.y.toFixed(1)} ${r.width.toFixed(1)}×${r.height.toFixed(1)}` : "none");
/** Two screen boxes within `px` of each other on every side. */
const lined = (a, b, px = 2) => !!a && !!b && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px && Math.abs(a.x + a.width - (b.x + b.width)) <= px && Math.abs(a.y + a.height - (b.y + b.height)) <= px;

export async function verifyText(h) {
  const { page, check, shot, sleep, project, stageFrame, sendPrompt, problems } = h;
  const errorsBefore = problems.length;
  await page.locator(".mg-side-tab", { hasText: "Assistant" }).click();
  const pid = await openNew(page, scene);
  const specOf = async () => (await project(page, pid)).spec;
  const wordsOf = async (id) => elOf(await specOf(), id).text;
  const original = await specOf();
  const editor = page.locator('[data-testid="mograph-text-editor"]');
  const panelWords = page.locator('[data-testid="mograph-text-words"]');
  const saved = () => sleep(700); // the editor writes 350 ms after the last change

  /** Where the stage draws an element, on screen (also while it is hidden under the field). */
  const nodeRect = async (id) => {
    const frame = await page.locator('[data-testid="mograph-stage"]').boundingBox();
    const r = await stageFrame(page).evaluate((e) => {
      const b = document.querySelector(`[data-el="${e}"]`).getBoundingClientRect();
      return [b.left, b.top, b.width, b.height];
    }, id);
    const k = frame.width / 1280;
    return { x: frame.x + r[0] * k, y: frame.y + r[1] * k, width: r[2] * k, height: r[3] * k };
  };
  const onStage = (id) =>
    stageFrame(page).evaluate((e) => {
      const n = document.querySelector(`[data-el="${e}"]`);
      return { text: n.textContent, shown: getComputedStyle(n).visibility === "visible", over: n.scrollWidth - n.clientWidth };
    }, id);
  /** A real double-click on the middle of an element in the preview. */
  const dbl = async (id) => {
    const r = await nodeRect(id);
    await page.mouse.dblclick(r.x + r.width / 2, r.y + r.height / 2);
    await editor.waitFor({ timeout: 5000 });
    await sleep(250);
  };
  const closed = () => editor.waitFor({ state: "detached", timeout: 5000 });

  /* ---------- typing over the text in the preview ---------- */
  await dbl("title");
  const opened = await editor.evaluate((f) => ({ focused: document.activeElement === f, sel: [f.selectionStart, f.selectionEnd], el: f.dataset.el }));
  const hiddenOnStage = !(await onStage("title")).shown;
  const panelName = await page.locator('[data-testid="mograph-text"] strong').textContent();
  const [fieldBox, textBox] = [await editor.boundingBox(), await nodeRect("title")];
  check(
    "20",
    "a double-click on a text opens a field exactly over it, the focus in it and every word selected, with the text still selected",
    opened.focused && opened.el === "title" && opened.sel[0] === 0 && opened.sel[1] === "Northwind".length && hiddenOnStage && panelName === "title" && lined(fieldBox, textBox),
    `${JSON.stringify(opened)}; the stage's copy hidden: ${hiddenOnStage}; panel: ${panelName}; field ${box(fieldBox)}, text ${box(textBox)}`
  );

  await page.keyboard.type("Launch day", { delay: 25 });
  await sleep(200);
  const live = { stage: (await onStage("title")).text, panel: await panelWords.inputValue() };
  await saved();
  const typedSaved = await wordsOf("title");
  check("20", "typing changes the preview, the Words field and the saved spec as it goes", live.stage === "Launch day" && live.panel === "Launch day" && typedSaved === "Launch day", `stage "${live.stage}", panel "${live.panel}", spec "${typedSaved}"`);
  await shot(page, "90-text-typing");

  await page.keyboard.press("Enter");
  await closed();
  await saved();
  const kept = await specOf();
  const shown = await onStage("title");
  check("20", "Enter keeps the words; font, size, color, place and motion are as they were", elOf(kept, "title").text === "Launch day" && onlyWords(kept, original, "title") && shown.shown && shown.text === "Launch day", `spec "${elOf(kept, "title").text}", only the words changed: ${onlyWords(kept, original, "title")}, on the stage "${shown.text}" (shown: ${shown.shown})`);

  await page.keyboard.press("Control+z");
  await saved();
  const undone = { spec: await wordsOf("title"), stage: (await onStage("title")).text };
  await page.keyboard.press("Control+Shift+z");
  await saved();
  const redone = await wordsOf("title");
  check("20", "Ctrl+Z puts the old words back in one step, and Ctrl+Shift+Z the new ones", undone.spec === "Northwind" && undone.stage === "Northwind" && redone === "Launch day", `undone: spec "${undone.spec}", stage "${undone.stage}"; redone "${redone}"`);

  await dbl("title");
  await page.keyboard.type("Nope");
  await sleep(200);
  const during = (await onStage("title")).text;
  await page.keyboard.press("Escape");
  await closed();
  await saved();
  const afterEscape = await wordsOf("title");
  const stillSelected = await page.locator('[data-testid="mograph-gizmo-box"][data-el="title"]').count();
  await page.keyboard.press("Control+z");
  await saved();
  const oneBack = await wordsOf("title");
  await page.keyboard.press("Control+Shift+z");
  await saved();
  check("20", "Escape puts the old words back, leaves nothing to undo, and keeps the text selected", during === "Nope" && afterEscape === "Launch day" && oneBack === "Northwind" && stillSelected === 1 && (await wordsOf("title")) === "Launch day", `while typing "${during}", after Escape "${afterEscape}", one undo later "${oneBack}", selected: ${stillSelected}`);

  await dbl("title");
  await page.keyboard.type("Clicked away");
  const frame = await page.locator('[data-testid="mograph-stage"]').boundingBox();
  await page.mouse.click(frame.x + frame.width * 0.03, frame.y + frame.height * 0.95);
  await closed();
  await saved();
  check("20", "a click anywhere else keeps the words", (await wordsOf("title")) === "Clicked away", await wordsOf("title"));

  await dbl("title");
  const fb = await editor.boundingBox();
  await page.mouse.move(fb.x + fb.width * 0.38, fb.y + fb.height / 2);
  await page.mouse.down();
  await page.mouse.move(fb.x + fb.width * 0.58, fb.y + fb.height / 2, { steps: 8 });
  await page.mouse.up();
  const selection = await editor.evaluate((f) => [f.selectionStart, f.selectionEnd]);
  await saved();
  const afterDrag = await specOf();
  check("20", "dragging inside the field selects words and does not move the text", selection[1] > selection[0] && (await editor.count()) === 1 && same(elOf(afterDrag, "title").props, elOf(original, "title").props) && afterDrag.tracks.length === original.tracks.length, `selected ${selection.join("–")}`);
  await page.keyboard.press("Escape");
  await closed();

  /* ---------- how a text fits its box ---------- */
  const b0 = await nodeRect("box");
  await dbl("box");
  await page.keyboard.type("Supercalifragilisticexpialidocious and more");
  await sleep(300);
  const [b1, bField, bStage] = [await nodeRect("box"), await editor.boundingBox(), await onStage("box")];
  check(
    "20",
    "in a 300 px box a word longer than the box breaks inside it: the box keeps its width and grows downward, and so does the field",
    Math.abs(b1.width - b0.width) < 1 && b1.height > b0.height * 2.5 && bStage.over <= 1 && lined(bField, b1),
    `box ${box(b0)} → ${box(b1)}, sticking out ${bStage.over} px; field ${box(bField)}`
  );
  await shot(page, "91-text-long-word");
  await page.keyboard.press("Enter");
  await closed();

  const f0 = await nodeRect("free");
  await dbl("free");
  await page.keyboard.type("A much longer line of words");
  await sleep(300);
  const [f1, fField] = [await nodeRect("free"), await editor.boundingBox()];
  check("20", "a text without a width grows sideways on its one line, and the field with it", f1.width > f0.width * 2 && Math.abs(f1.height - f0.height) < 1 && lined(fField, f1), `text ${box(f0)} → ${box(f1)}; field ${box(fField)}`);
  await page.keyboard.press("Enter");
  await closed();

  await dbl("label");
  const [lText, lField] = [await nodeRect("label"), await editor.boundingBox()];
  // New lines past the bottom of the frame: the caret goes there, the preview must not scroll after it.
  await page.keyboard.press("Control+End"); // (it opens with every word selected)
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(`line ${i + 2}`);
  }
  await sleep(300);
  const [lText2, lField2] = [await nodeRect("label"), await editor.boundingBox()];
  const scrolled = await page.evaluate(() => [document.scrollingElement, ...document.querySelectorAll(".mg-root, .mg-center, .mg-stages, .mg-stage-col, .mg-stage-wrap, .mg-stage-fit")].map((e) => e.scrollTop + e.scrollLeft));
  await shot(page, "92-text-in-group");
  check("20", "in a turned and scaled card the field lies exactly on the text, as it grows too", lined(lField, lText, 2.5) && lined(lField2, lText2, 2.5), `field ${box(lField)} on text ${box(lText)}; grown: field ${box(lField2)} on text ${box(lText2)}`);
  check("20", "the preview never scrolls, even with the caret below the frame", scrolled.every((v) => v === 0), scrolled.join(","));
  await page.keyboard.press("Escape");
  await closed();
  await saved();
  check("20", "and Escape left that text as it was", (await wordsOf("label")) === "Inside a turned card", await wordsOf("label"));

  /* ---------- the Words field in the properties panel ---------- */
  const t = await nodeRect("title");
  await page.mouse.click(t.x + t.width / 2, t.y + t.height / 2);
  await panelWords.waitFor({ timeout: 5000 });
  await sleep(300);
  const panelBefore = await panelWords.inputValue();
  const specBeforePanel = await specOf();
  await panelWords.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("From the panel");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("on two lines");
  await sleep(250);
  const panelLive = (await onStage("title")).text;
  await shot(page, "93-text-panel");
  await page.keyboard.press("Enter");
  await saved();
  const panelSaved = await specOf();
  const panelFocused = await panelWords.evaluate((f) => document.activeElement === f);
  check(
    "20",
    "the Words field in the panel changes the words too, live, with Shift+Enter for a new line; Enter keeps them",
    panelBefore === "Clicked away" && panelLive === "From the panel\non two lines" && elOf(panelSaved, "title").text === "From the panel\non two lines" && onlyWords(panelSaved, specBeforePanel, "title") && !panelFocused,
    `before "${panelBefore}", on the stage while typing ${JSON.stringify(panelLive)}, saved ${JSON.stringify(elOf(panelSaved, "title").text)}, only the words changed: ${onlyWords(panelSaved, specBeforePanel, "title")}, field still focused: ${panelFocused}`
  );
  await page.keyboard.press("Control+z");
  await saved();
  check("20", "and Ctrl+Z puts the words from before the panel back, in the field too", (await wordsOf("title")) === "Clicked away" && (await panelWords.inputValue()) === "Clicked away", `${await wordsOf("title")} / ${await panelWords.inputValue()}`);

  /* ---------- the assistant ---------- */
  const beforeAgent = await specOf();
  const turnsBefore = textTurns.length;
  // A video of the artist's own (saved before any storyboard) needs none: a small change goes straight to the assistant.
  const boardShown = await page.locator('[data-testid="mograph-root"]').getAttribute("data-storyboard");
  await sendPrompt(page, 'Change the title to "Hello from the assistant"');
  for (let i = 0; i < 120 && (await wordsOf("title")) !== "Hello from the assistant"; i++) await sleep(250);
  await page.locator(".mg-composer .send").waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="mograph-undo"]')?.disabled, null, { timeout: 10_000 });
  await sleep(400);
  const byAgent = await specOf();
  // Three model calls: read the spec, patch the words, reply; each with the skill's paragraph in its instructions.
  const turns = textTurns.slice(turnsBefore);
  const readFirst = turns.length === 3 && turns[1].turn.results[0].startsWith("Current spec:");
  const taught = turns.length > 0 && turns.every((x) => x.system.includes("**Changing a text's words**"));
  check(
    "20",
    "asked to change the title, the assistant reads the spec and changes only those words, by the text's id, as its skill tells it",
    elOf(byAgent, "title").text === "Hello from the assistant" && onlyWords(byAgent, beforeAgent, "title") && readFirst && taught && (await onStage("title")).text === "Hello from the assistant" && (await panelWords.inputValue()) === "Hello from the assistant",
    `spec "${elOf(byAgent, "title").text}", only the words: ${onlyWords(byAgent, beforeAgent, "title")}, model calls ${turns.length} (read the spec first: ${readFirst}), the paragraph in its instructions: ${taught}`
  );
  const boardAfter = await project(page, pid);
  check(
    "20",
    "a video of the artist's own needs no storyboard: the page says none, and the change is made with no storyboard step",
    boardShown === "none" && boardAfter.storyboard === null && !boardAfter.storyboardNeeded && (await page.locator('[data-testid="mograph-root"]').getAttribute("data-storyboard")) === "none" && turns.length === 3,
    `data-storyboard "${boardShown}" before; storyboard ${JSON.stringify(boardAfter.storyboard)}; ${turns.length} model calls`
  );
  await shot(page, "94-text-assistant");
  await page.locator('[data-testid="mograph-undo"]').click();
  await saved();
  check("20", "Undo puts back the words the assistant replaced", (await wordsOf("title")) === "Clicked away" && (await onStage("title")).text === "Clicked away", `${await wordsOf("title")} / stage "${(await onStage("title")).text}"`);

  check("20", "no console, page or renderer error while typing", problems.length === errorsBefore, problems.slice(errorsBefore).join("; "));
}

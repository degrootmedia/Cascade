---
kind: utility
namespace: motion
triggers: split text reveal, letter by letter reveal, word by word reveal, draw a line on, draw an svg path, morph a shape, move along a path, follow a curve, flip a layout, custom ease, custom easing curve, wiggle ease, shake animation
---
Use for a GSAP plugin effect in a video: split-text reveals, a line drawing on, shape morphs, rides along a path, layout flips, custom eases and wiggles, written as gsap-block JSON.

# GSAP plugins in a video spec

Every GSAP plugin is free, also for commercial use. The app loads the ones a video can use and registers them: you never install, import or register anything. You use a plugin by writing fields in the spec's `gsap` block, as data. The block's fields and rules are in the mograph skill's reference (`read_skill` with `name: "mograph"`, `file: "references/animation-tools.md"`); read it first. This file is about using each plugin well. Times in the block are **seconds**; tracks are in milliseconds.

## 1. What you can use

| Plugin | In the spec | For |
|---|---|---|
| SplitText | `split` and `mask` on a tween | A title or line revealed by letter, word or line |
| DrawSVG | `drawSVG` in `from` / `to` | A route, an underline, an outline drawing itself on |
| MorphSVG | `morphSVG` in `to` | One shape turning into another |
| MotionPath | `motionPath` in `to` | An element travelling along a curve |
| Flip | `flip` | Parts of an `html` element moving to a new layout |
| CustomEase | `gsap.eases`, `{ "custom" }` | A curve no named ease gives |
| CustomWiggle | `gsap.eases`, `{ "wiggle" }` | A shake, a tremor, a nudge for attention |

Not available:
- **ScrambleText**: a scramble is a glitch effect, on the video avoid-list. Reveal with `split`, or type the text with a `chars` track.
- **CustomBounce**: use `bounce.out`, or draw the bounce as a `custom` curve, for example `land`: `M0,0 C0.25,0 0.4,0.6 0.5,1 0.58,0.88 0.68,0.88 0.76,1 0.83,0.95 0.9,0.95 1,1` (lands at half time, then two small rebounds).
- **EasePack** (RoughEase, SlowMo, ExpoScaleEase): none. For an uneven move use the track ease `{ "type": "irregular", "steps": 10, "seed": 3 }`; for a slow middle, the `ramp` curve (section 7).

## 2. SplitText: letters, words, lines

```json
{ "gsap": {
  "labels": { "hook": 0.2, "sub": 1.5 },
  "tweens": [
    { "target": "title", "split": "chars", "mask": true, "from": { "y": 110 }, "duration": 0.7, "ease": "power4.out", "stagger": 0.04, "position": "hook" },
    { "target": "intro", "split": "words", "from": { "opacity": 0, "y": 24, "blur": 6 }, "duration": 0.5, "ease": "power2.out", "stagger": 0.12, "position": "sub" },
    { "target": "title", "split": "chars", "mask": true, "to": { "y": -110 }, "duration": 0.5, "ease": "power2.in", "stagger": 0.02, "position": 7 }
  ]
} }
```

- `split` is `chars`, `words` or `lines`, on a tween whose target is ONE `text` element. Each unit plays the tween. Unit properties: `x y scale rotate opacity blur color`. Here `x` and `y` are offsets from the unit's own place (0 = in place).
- `mask: true` clips each unit to its own box, so a unit rising from below appears out of nothing. Start `y` at about 1.15 × `fontSize` (110 for 96 px) and leave `opacity` out: the clip hides the unit. The exit above rises out the same way.
- The text must not have its own `split` field or a `chars` track.
- One mask kind per text: the first tween with `mask: true` decides which units are clipped. Exit by the same unit as the entrance, or fade the whole element (`"to": { "opacity": 0 }` without `split`).
- A word longer than the text's `width` breaks and sticks out when split. Use a smaller `fontSize`.

Timing:
- A reveal lasts `(units − 1) × stagger + duration`, times `repeat + 1`.
- Count units as the app does: `chars` counts letters without spaces ("METRO 2033" is 9); `words` the words; `lines` the line breaks you typed, plus one.
- A wrapped text (`width` set) splits into the lines it wraps to, but the app counts only the breaks you typed. Type them (`"First line\nSecond line"`) whenever the timing matters.
- For a long text, fix the total instead: `"stagger": { "amount": 0.6 }`. `{ "each": 0.05, "from": "center" }` starts from the middle (`start`, `center`, `end`, `edges`).
- The reading clock starts when the last unit lands: from then on, at least 1.5 s + 0.3 s per word on screen. Reading time sets the stagger budget.

Starting numbers on 1280 × 720 (stagger in seconds, ms in brackets):

| Use | split | from | duration | stagger | ease | mask |
|---|---|---|---|---|---|---|
| Cinematic title, 1 to 3 words, 80 to 140 px | chars | `y` 1.15 × fontSize | 0.7 to 0.9 | 0.03 to 0.05 (30 to 50) | `power4.out`, `expo.out` | true |
| Word-by-word line, 4 to 12 words, 36 to 56 px | words | `opacity` 0, `y` 24, `blur` 6 | 0.5 | 0.08 to 0.15 (80 to 150) | `power2.out` | none |
| Line-by-line paragraph, 2 to 4 lines | lines | `y` 1.2 × fontSize | 0.7 | 0.15 (150) | `power3.out` | true |
| Exit of any of these | as the entrance | `to`: `y` −1.15 × fontSize with a mask, else `opacity` 0 | 65 to 75% of the entrance | half the entrance's | `power2.in` | as the entrance |

Letters may follow each other faster than the 80 to 150 ms for related items: a word is read whole, so 30 to 50 ms between letters reads as one gesture.

## 3. DrawSVG: a line draws itself

```json
[
  { "target": "route", "from": { "drawSVG": "0%" }, "duration": 1.6, "ease": "power2.inOut", "position": 1 },
  { "target": "train", "from": { "opacity": 0 }, "duration": 0.2, "position": "<" },
  { "target": "train", "to": { "motionPath": { "path": "route", "autoRotate": true } }, "duration": 1.6, "ease": "power2.inOut", "position": 1 }
]
```

- The target is a `shape` with `"shape": "path"`, or an `html` element with `part` naming an SVG `<path>`. It needs a visible `stroke` and `strokeWidth`: only the stroke draws, never the fill. An `icon` has no drawSVG; animate its `draw` property (0 to 1).
- The value is the piece of the line that shows, not a direction in time: `"0%"` nothing, `"100%"` all, `"20% 80%"` the middle. A `from` value shows from the start of the video until its tween runs, so `"0%"` keeps the line hidden until it draws.

| Effect | Tween |
|---|---|
| Draw on from the start | `"from": { "drawSVG": "0%" }` |
| Draw on from the middle out | `"from": { "drawSVG": "50% 50%" }` |
| Wipe away from the start | `"to": { "drawSVG": "100% 100%" }` |
| Erase back to the start | `"to": { "drawSVG": "0%" }` |
| A dash travelling along | `"from": { "drawSVG": "0% 12%" }, "to": { "drawSVG": "88% 100%" }` |

- `drawSVG` needs a tween of its own, with nothing else in it, and one target. Stagger several lines with one tween each at `"<0.1"`. A path with `drawSVG` has no `draw` track.
- One `M` per path. A path of several pieces draws them all at once and can look wrong: make each piece its own shape.
- About 600 to 1,000 px of line per second; 0.8 to 2 s for most lines. `power2.inOut` for a route between places, `power3.out` for an underline that lands. A wipe takes 65 to 75% of the draw, with an `.in` ease.
- A rider on the tip of the line (the example): give the `drawSVG` tween and the `motionPath` tween the same `position`, `duration` and `ease`.

## 4. MorphSVG: one shape into another

```json
[
  { "target": "blob", "to": { "morphSVG": "M 80 0 C 160 0 160 0 160 80 C 160 160 160 160 80 160 C 0 160 0 160 0 80 C 0 0 0 0 80 0 Z" }, "duration": 0.9, "ease": "power2.inOut", "position": 2 },
  { "target": "blob", "to": { "morphSVG": { "shape": "M 80 0 C 124 0 160 36 160 80 C 160 124 124 160 80 160 C 36 160 0 124 0 80 C 0 36 36 0 80 0 Z", "type": "rotational" } }, "duration": 0.9, "ease": "power2.inOut", "position": 4 }
]
```

- `morphSVG` goes in `to` only, in a tween of its own: the path data of the shape it becomes, in the element's own coordinates, like its `d`. It starts from its own `d`. A `rect` or `ellipse` cannot morph: draw it as a `path`.
- The example turns a circle (the second shape, which is also the element's `d`) into a rounded square and back. Both are four `C` curves that start at the top middle and run clockwise. Prepare shapes this way: the same number of points, the same start point, the same direction, both closed or both open. Then a morph does not twist.
- If it still twists, use the object form (only `shape` is required): `"type": "rotational"` moves each point by angle and length instead of in a straight line; `"shapeIndex": 2` (closed shapes; a whole number, found by trying) picks which start point goes to the end shape's first point. `"map"` (`size`, `position`, `complexity`) pairs the pieces of shapes with several `M`.
- 0.6 to 1.2 s. A morph is a move between two states: `power2.inOut` or `sine.inOut`. Morph back with a second tween to the first shape's data.
- `drawSVG` and `morphSVG` on one path go in separate tweens.

## 5. MotionPath: along a curve

```json
{ "target": "badge", "to": { "motionPath": { "path": "M 120 560 C 420 160 860 160 1160 560", "autoRotate": 90, "alignOrigin": [0.5, 1], "start": 0, "end": 0.5 } }, "duration": 1.2, "ease": "sine.inOut", "position": 3 }
```

- `path` is the id of a path shape (the rider follows the drawn line exactly; give both the same `parent`, or none) or path data in stage pixels, for a route nobody sees.
- `alignOrigin` is the point of the element that rides the line, as fractions of its size: `[0.5, 0.5]` (default) its middle, `[0.5, 1]` its bottom edge (a car on a road).
- `autoRotate: true` turns the element to face along the line. That suits a graphic that points right at `rotate` 0; one drawn pointing up needs `autoRotate: 90`.
- `start` and `end` (0 to 1) ride a piece: the example rides the first half.
- From the start of a ride the path sets `x` and `y` (and `rotate` with `autoRotate`): no tracks on them, and no later tween on them. To move on, add another `motionPath`.
- Before the ride the element is where its `props` put it: place it at the start of the path, or hide it with `"from": { "opacity": 0 }` at the same position (section 3).
- A trip between two places: `power2.inOut` or `sine.inOut`. Laps of a closed path: `"ease": "none"` with `repeat`, while they run on past the cut; laps that stop on screen (before the final hold) end on `sine.inOut` or `power1.out`, as a last lap of their own.

## 6. Flip: a layout that rearranges

```json
{ "target": "board", "flip": { "parts": ["a", "b", "c"], "className": "stacked", "absolute": true }, "duration": 0.8, "ease": "power3.inOut", "stagger": 0.1, "position": 3 }
```

- The target is ONE `html` element. Its `css` holds both layouts: the normal one, and the one under the class (`.stacked .row { flex-direction: column }`). The tween moves and resizes the named `data-part` nodes from the first layout to the second.
- Give the class a new name that the `css` uses for nothing else. It is on for the whole video, so it must change only the named parts.
- One flip per html element. A part that a flip moves has no track and no other tween; animate a node around it or inside it.
- `absolute: true` takes the parts out of the flow while they move, so a part leaving a row does not push the others. `scale: true` scales the parts instead of resizing them: lighter, but text inside stretches during the move.
- `stagger` sends the parts one after another (0.08 to 0.15). 0.6 to 0.9 s with an `.inOut` ease: it is a move between places.
- A flip has no `from`, `to`, `split` or `part`, and never a wiggle ease.

## 7. CustomEase: curves of your own

```json
{ "gsap": {
  "eases": {
    "settle": { "custom": "M0,0 C0.3,0 0.4,1.12 0.6,1.04 0.75,0.98 0.85,1 1,1" },
    "snap": { "custom": "0.7,0,0.2,1" }
  },
  "defaults": { "duration": 0.6, "ease": "snap" },
  "tweens": [
    { "target": "badge", "from": { "opacity": 0, "y": 420 }, "ease": "settle", "position": 0.3 },
    { "target": "card1", "to": { "x": 640 }, "duration": 0.8, "position": 2 }
  ]
} }
```

Define a curve once in `gsap.eases`, then use its name in `ease` or `defaults.ease`. A name is letters, digits, `_` and `-`, starts with a letter, and is never a GSAP or track ease name (`power2`, `bounce`, `wiggle`, `outCubic`). Use the built-in eases first; a curve earns its place when:
- **a snappy settle**: it arrives fast and settles with a small overshoot (`settle`, 4%), quieter than `back.out(1.7)` (10%);
- **a slow-in, fast-out push**: a move that gathers speed into a cut, so the next shot takes the speed over (`push`);
- **a gentle overshoot**: the one emphasis of a moment, where `back.out` is too much (`pop`, 5%);
- **tweens and tracks must move alike**: the 4-number form is the track ease `{ "type": "bezier", "x1": 0.7, "y1": 0, "x2": 0.2, "y2": 1 }`.

Two forms:
- **4 numbers**, `"x1,y1,x2,y2"`, as CSS `cubic-bezier`. The curve runs from (0,0) to (1,1): x is time, y is how far the move has got. The handle (x1,y1) shapes the start, (x2,y2) the end. A first handle with small x and big y starts fast (an `.out` curve). y above 1 overshoots; y below 0 pulls back first. x from 0 to 1, y from -3 to 4.
- **A path**, `"M0,0 C x1,y1 x2,y2 x,y ..."`: one or more pieces of three points each (two handles, then where the piece ends), from `M0,0` to `1,1`. Upper-case `M` and `C` only, numbers apart by a comma or a space. Each end point lies later in x than the one before, and each piece's handles lie between its ends in x; y from -3 to 4. Use it for what one curve cannot do: an overshoot that settles, a slow middle, a bounce.

| Name | Data | Shape | Use |
|---|---|---|---|
| `settle` | `M0,0 C0.3,0 0.4,1.12 0.6,1.04 0.75,0.98 0.85,1 1,1` | 4% over at 58% of the time, still from 75% | an entrance that lands firmly, 0.5 to 0.8 s |
| `pop` | `0.34,1.4,0.64,1` | 5% over, slow settle | the one emphasis of a moment: a badge, a number |
| `snap` | `0.7,0,0.2,1` | slow start, fast middle, long stop | a decisive move between two places, 0.6 to 1 s |
| `push` | `0.6,0,0.9,0.4` | gentle start, fastest at the end | a push into a cut or out of frame |
| `ramp` | `M0,0 C0.1,0.3 0.2,0.42 0.5,0.5 0.8,0.58 0.9,0.7 1,1` | fast, slow middle, fast | a speed ramp through the key instant (what SlowMo did) |

`push` ends at full speed: use it for an exit or into a cut, never for the last move. Overshoot curves are for one emphasis per moment.

## 8. CustomWiggle: shakes and tremors

```json
{ "gsap": {
  "eases": { "nudge": { "wiggle": { "wiggles": 4 } }, "tremor": { "wiggle": { "wiggles": 12, "type": "uniform" } } },
  "tweens": [
    { "target": "badge", "to": { "rotate": 8 }, "duration": 0.6, "ease": "nudge", "position": 2 },
    { "target": "card2", "to": { "rotate": 1.5 }, "duration": 2, "ease": "tremor", "position": 3 }
  ]
} }
```

- A wiggle swings to the `to` value, past the start to the other side, and ends exactly where it started. So `to` is the **rest value plus the swing** (values are absolute): a card resting at `y` 400 that should shake 3 px gets `"to": { "y": 403 }`, never `{ "y": 3 }`. Above, both rest at `rotate` 0, so the badge swings ±8°. An array of targets shares one `to`: wiggle several at once only if they rest at the same value.
- `wiggles` (1 to 30, default 10) counts the swings. Each needs at least 4 frames: `wiggles` ≤ duration × fps ÷ 4. At 30 fps: 0.5 s allows 3, 1 s 7, 2 s 15. `anticipate` spends about 40% of the run on its wind-up and bunches the swings after it: `wiggles` ≤ duration × fps ÷ 12.5 (at 30 fps, 1 s allows 2, 2 s 4, 3 s 7). A faster shake flickers, and the spec is refused.
- Rules: `to` only, never `from`; not in `defaults`; never on a `flip`. The next tween starts from the rest value.

| `type` | Size of the swings | For |
|---|---|---|
| `easeOut` (default) | biggest first, then dying away | a hit, an impact, a nudge for attention |
| `easeInOut` | growing, biggest mid-way, then dying away | a tremble that builds and settles |
| `anticipate` | a slow pull the other way, then quick swings dying away (few: see the rule above) | a wind-up before a release |
| `uniform` | the same size throughout, then a stop | a steady tremor, a projector's tremble |

Starting numbers at 30 fps:

| Moment | Property and swing | `wiggles` | duration | `type` |
|---|---|---|---|---|
| Attention nudge (a button, a badge) | `rotate` ±6 to 10° | 4 | 0.6 s | easeOut |
| Impact shake (a group holding the scene) | `x` ±8 to 14 px | 6 | 0.8 s | easeOut |
| Tremor (an unsteady hand or object) | `rotate` ±1 to 2° | 12 | 2 s | uniform |
| Projector tremble (a backdrop) | `y` ±1 to 2 px and `x` ±1 px: two eases, two tweens | 13 on `y`, 17 on `x` | the shot | uniform |

- For a tremble that does not look mechanical, wiggle `x` and `y` in two tweens with counts that share no factor (13 and 17). Nothing is random: every render is the same.
- A shake is an emphasis: one per moment, never on text the viewer is reading at that instant.

## 9. Fit it to the shots

- The storyboard comes first (mograph skill, `references/storyboard.md`). With one approved, give each shot a label named by its id and start its tweens there (`motion:gsap-timeline`).
- Three layers: the plugin effect is usually the primary motion, the read of the shot. Secondary elements follow it, staggered 80 to 150 ms. Ambient atmosphere stays slow and low in contrast: a `particles` preset, or a slow push on a backdrop with `sine.inOut` (`none` only when it is still going at the cut).
- Every tween ends before the final hold: the storyboard's `holdMs`, and at least the last 0.5 s.

## 10. Best practices

- One plugin effect is the main motion of a moment; the rest supports it.
- Entrances `.out`; exits `.in`, taking about 65 to 75% of the entrance; moves between places `.inOut`; loops `sine.inOut`.
- Write the look as numbers: hex colours, px sizes, durations and staggers (seconds here, ms in tracks), ease names or curve data. Never "smooth" or "snappy" alone.
- Count the units before you write a stagger, and check the total against the reading time.
- A track for what the artist will retime by hand; the gsap block for sequences and plugin effects.

## 11. Do not

- Write code: no `gsap.to(...)`, `SplitText.create(...)` or plugin registration. Only the JSON block.
- Use `random` anywhere (a stagger `from`, a wiggle `type`), functions, callbacks, `delay` or relative values (`"+=50"`).
- Put other properties in a `drawSVG` or `morphSVG` tween, or `morphSVG` in `from`.
- Combine `drawSVG` with a `draw` track, or a `split` tween with the text's own `split` field or a `chars` track.
- Use overshoot, elastic, bounce or a wiggle on everything: one emphasis per moment.
- Reach for a scramble, a glitch, a neon glow or a burst of particles: they are on the video avoid-list. Slow ambient particles are fine.

Adapted for Cascade from greensock/gsap-skills, skills/gsap-plugins/SKILL.md (MIT, (c) 2026 GreenSock, commit aed9cfd3277740755f6bfc1155c7aa645403b760); licence text in motion/_NOTICES.md.

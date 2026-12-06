---
kind: utility
namespace: motion
triggers: gsap tween, gsap block, gsap ease, choose a gsap ease, gsap stagger, gsap from and to, gsap property names, repeat and yoyo, convert gsap code to the spec
---
GSAP's core API as the spec's gsap block: to/from tweens as data, property names, targets, stagger, every built-in ease and when to use it, defaults, and what a video spec lacks.

# GSAP core in the gsap block

## 1. In Cascade

You never call gsap and never write JavaScript. You write the spec's `gsap` block (its fields and rules: the mograph skill, `references/animation-tools.md` section 2). The app turns the block into ONE gsap timeline, keeps it paused, and sets it to the time of each frame. So preview, scrubbing and export show the same frame at the same time, and nothing in the block plays, waits or reacts: it is fixed data.

Tracks stay the default: the artist drags their keyframes. Use the block where tracks do badly: steps that hang together, text by letter, word or line, a line drawing on, a ride along a curve, a morph, a layout change, an ease the tracks lack.

**Times in the block are seconds** (`0.6`). Everywhere else in the spec they are milliseconds.

Each tween in `gsap.tweens` is one call on that timeline, placed at its `position`:

| You write | GSAP does |
|---|---|
| `"to": { ... }` | gsap.to(): from the value the element has when the tween starts, to these values. |
| `"from": { ... }` | gsap.from(): from these values to the value it has then (its `props`, or where an earlier tween left it). The usual entrance. |
| `"from"` and `"to"` | gsap.fromTo(): between the two. Nothing is read from the element. |
| (no gsap.set()) | A starting value goes in the element's `props`. A jump at a later moment is a track keyframe with the `{ "type": "hold" }` ease, on a property no tween animates. |

```json
{ "target": "title", "from": { "opacity": 0, "y": 340 }, "duration": 0.5, "ease": "power2.out", "position": 0.2 }
```

The title rests at its `props.y` of 300. It fades in and rises 40 px into place, from 0.2 s to 0.7 s.

### What GSAP has and a video spec does not

| GSAP | In the block |
|---|---|
| `delay` | `position`: `">0.3"` (0.3 s after the tween before it ends), `"+=0.3"`, or seconds from the start. |
| `onStart`, `onComplete`, `onUpdate`, `paused`; play, pause, reverse, seek | None. The app drives the timeline. To start B when A ends, give B `"position": ">"`. |
| `repeat: -1` | A whole number of repeats that fills the time. |
| `repeatDelay`, a tween's own `keyframes` | Several tweens, each placed with `position`. |
| `overwrite` | None. Two tweens on one property of one element must not overlap in time. |
| `immediateRender` | None. The first `from` on a property is held from the start of the video until it runs. A later `from` on it takes over when it starts. |
| `clearProps` | Not needed. Every frame is worked out from the spec; nothing is left behind. |
| Function values, `"random(...)"`, `stagger.from: "random"` | None. Every render of a frame must be the same. Write each value. |
| Relative values `"+=20"`, `"-=30"`, `"*=2"` | The end number itself: the element's value plus 20. |
| `scrollTrigger`, `gsap.matchMedia()` | None. A video does not scroll, and it is recorded at one size. |
| Imports, plugin registration | None. The app loads what the block uses. |

## 2. Tween fields

| Field | Meaning |
|---|---|
| `target` | An element id, or an array of ids (section 4). |
| `from`, `to` | Properties and values (section 3): numbers and colors. The plugin values (`drawSVG`, `morphSVG`, `motionPath`) are in `motion:gsap-plugins`. |
| `duration` | Seconds. Default `defaults.duration`, else 0.5. |
| `ease` | A GSAP ease name, or a name from `gsap.eases` (section 6). Default `defaults.ease`, else `power1.out`. |
| `position` | When it starts: `1.5` (seconds from the start), `">"`, `"<"`, `">0.2"`, `"<0.2"`, `"+=0.5"`, `"-=0.2"`, a label, `"label+=0.3"`. Left out: when everything before it has ended. |
| `stagger` | Seconds between targets or text units (section 5). |
| `repeat`, `yoyo` | Section 7. |
| `split`, `mask` | A text, by chars, words or lines. |
| `part` | One `data-part` node inside an `html` element. |
| `flip` | A layout change inside an `html` element. |

Sequencing, positions and labels in depth: `motion:gsap-timeline`. `split`, `mask`, `flip`, `drawSVG`, `morphSVG`, `motionPath` and your own eases are plugins: `motion:gsap-plugins`. Load one with `read_skill`, for example `name: "motion:gsap-plugins"`.

## 3. Properties

**Use the spec's property names**, the same as in tracks. The validator refuses GSAP's DOM names, and for `rotation`, `autoAlpha` and `backgroundColor` it names the right one.

| GSAP | In the block | Note |
|---|---|---|
| `x`, `y` | `x`, `y` | Pixels. On a whole element they are its place: its top-left corner on the stage, or in its parent. They are NOT an offset. To rise 40 px into `y: 300`, write `"from": { "y": 340 }`. On a split unit or an html part they are offsets from its own place (0 = in place), as in GSAP. |
| `xPercent`, `yPercent`, `"50%"`, `"2rem"` | none | Plain numbers in pixels. Work them out from the element's size. |
| `scale`, `scaleX`, `scaleY` | the same | Around the element's `origin`. |
| `rotation`, `"1.25rad"` | `rotate` | Degrees, a plain number. Positive turns clockwise. |
| `"_short"`, `"_cw"`, `"_ccw"` | none | The turn runs from the current number to the end number. From 350, `370` turns 20° clockwise and `10` turns 340° back. |
| `rotationX`, `rotationY`, `z` | `rotX`, `rotY`, `rotZ`, `z` | 3D elements only. A 2D element turns flat. |
| `skewX`, `skewY` | none | Not available. |
| `transformOrigin` | the element's `origin` field | `center` (default), `top left`, `top`, `top right`, `left`, `right`, `bottom left`, `bottom`, `bottom right`. Set once, not animated. |
| `svgOrigin` | none | To turn several elements around one point, make them children of a `group` (`parent`) and turn the group. |
| `autoAlpha`, `alpha` | `opacity` | 0 to 1. Nothing is clicked in a video, so opacity is all autoAlpha would add. |
| `backgroundColor` | `fill` | Shapes, highlights, html parts. Text and icons use `color`. |
| `filter: blur()` | `blur` | Pixels. |
| CSS variables (`"--hue"`) | none | Not available. |

What each target can animate. "Box" is `x y scale scaleX scaleY rotate opacity blur`.

| Target | Properties |
|---|---|
| `text` | box, `width fontSize letterSpacing color chars` |
| `text`, in a tween with `split` (each unit) | `x y scale rotate opacity blur color` |
| `shape` | box, `width height radius fill stroke strokeWidth draw` |
| `image`, `video` | box, `width height radius` |
| `html`, `group`, `lottie` | box, `width height` |
| `html` with `part` | `x y scale scaleX scaleY rotate opacity width height color fill` (`width height color fill` need `from` and `to`) |
| `icon` | box, `width height color strokeWidth draw` |
| `cursor` | `x y scale rotate opacity press` |
| `highlight` | `x y width height scale rotate opacity radius stroke strokeWidth fill dim` |
| `particles` | `x y opacity` (its size is set once) |
| `mesh` | `x y z rotX rotY rotZ scale scaleX scaleY scaleZ color opacity metalness roughness glow` |
| `model` | `x y z rotX rotY rotZ scale scaleX scaleY scaleZ opacity` |
| `light` | `x y z intensity color` |
| `camera` | `x y z targetX targetY targetZ fov` |

Prefer `x`, `y`, `scale`, `rotate` and `opacity`. In a video the reason is the picture, not speed: a text whose `width` or `fontSize` changes re-wraps while it moves. Animate `width` or `height` only where the box itself must change: a bar that fills and keeps its round ends, a panel that opens.

GSAP's usual transform examples (a move with a spin, a fade out, a turn around a shared point), as tweens:

```json
[
  { "target": "box", "to": { "x": 400, "rotate": 360 }, "duration": 1, "ease": "power2.inOut" },
  { "target": "fade", "to": { "opacity": 0 }, "duration": 0.3, "ease": "power2.in" },
  { "target": "dial", "to": { "rotate": 90 }, "duration": 0.8, "ease": "power2.inOut" }
]
```

`box` slides to x 400 and turns once. `fade` leaves, so its ease is `.in`. `dial` is a `group`: its children turn with it around its `origin`, which is what svgOrigin did.

## 4. Targets

- `target` is an element id, or an array of 1 to 60 different ids. There are no CSS selectors, classes or DOM nodes: ids are the only handles.
- All targets of one tween get the same values, and `x`, `y` and `rotate` are places on the stage, not offsets. Share one `from` only for what is the same for every target: `opacity`, `scale`, `blur`, or a `y` they all rest at (a row of cards). For values that differ per target (what a function value did), such as a rise into places at different heights, give each target its own tween from its own rest plus the offset (`"<0.12"` apart), or move a parent group.
- A parent carries its children: target the parent to move, turn or scale them together. Only a `group` also passes on opacity and blur.
- `part` reaches one node inside an `html` element. `split` reaches the letters, words or lines of one `text`.
- 3D elements are targets too, with their own properties (`rotY`, `z`, `fov`).
- One property of one element is animated by a track or by tweens, never both.

## 5. Stagger

`stagger` starts each target, or each unit of a split text, a little after the one before. In seconds.

```json
[
  { "target": ["card1", "card2", "card3"], "from": { "opacity": 0, "y": 460 }, "duration": 0.5, "ease": "power2.out", "stagger": 0.12 },
  { "target": ["dot1", "dot2", "dot3", "dot4", "dot5"], "from": { "opacity": 0, "scale": 0.6 }, "duration": 0.4, "ease": "power3.out", "stagger": { "each": 0.08, "from": "center" }, "position": "<0.3" }
]
```

| Form | Meaning |
|---|---|
| `0.12` | 0.12 s between one and the next, in the order written. |
| `{ "each": 0.08, "from": "center" }` | `from`: `start` (default), `center`, `end`, or `edges` (the outer ones first). |
| `{ "amount": 0.6, "from": "end" }` | 0.6 s from the first start to the last, however many there are. |

The cards share one `from` because they rest in one row at the same `y`. Items stacked at different heights each need their own tween (section 4).

Not available: `from: "random"`, `from` as an index number, `grid`, `axis`, and an `ease` inside the stagger.

A staggered tween lasts `duration + each × (count − 1)`. With `repeat`, that whole run repeats. The five dots take 0.4 + 0.08 × 4 = 0.72 s.

In a video the reading time sets the budget, not a UI cap on the whole stagger:

| Units | `each` |
|---|---|
| Letters (`split: "chars"`) | 0.03 to 0.07 s |
| Words, list items, cards | 0.08 to 0.15 s |
| Lines | 0.1 to 0.15 s |

Spaces are not letters: "METRO 2033" is 9. For many units, use `amount` (0.6 to 1 s for the whole spread). After the last unit lands, keep the text on screen for its reading time (1.5 s plus 0.3 s per word) before anything replaces it.

## 6. Easing

Use a built-in name. Each base has `.in`, `.out` and `.inOut`. The bare name means `.out` (`power2` is `power2.out`). The power number is the strength: `power1` is gentle, `power4` steep. `back.out(1.7)` sets the overshoot. `elastic.out(1, 0.3)` sets the amplitude (1 or more) and the period (smaller wobbles faster). `steps(12)` moves in 12 equal jumps. Linear is `none`.

| Ease | Closest track ease | Use in a video |
|---|---|---|
| `none` | `linear` | A steady spin, pan or drift. A ride at even speed. Never an entrance. |
| `power1.out` | `outQuad` | The default. Small moves and fades. |
| `power2.out` | `outCubic` | Most entrances. |
| `power3.out`, `power4.out` | `outQuart`, `outQuint` | Bigger entrances, a hero title, a move across the frame. |
| `expo.out` | `outExpo` | A fast snap into place with a long, soft stop. |
| `circ.out` | `outCirc` | An abrupt start. Rarely. |
| `power2.in`, `power3.in` | `inCubic`, `inQuart` | Exits. |
| `power2.inOut`, `power3.inOut` | `inOutCubic`, `inOutQuart` | A move between two places, a line drawing on, a morph, a camera move. |
| `sine.inOut` | `inOutSine` | Loops with `yoyo`: breathing, floating, a slow sway. |
| `back.out(1.7)` | `outBack` | Overshoots, then settles. One emphasis per moment: a badge pops, the key word lands. |
| `back.in(1.7)` | `inBack` | Pulls back, then leaves. Rarely. |
| `elastic.out(1, 0.3)` | `outElastic` | Wobbles. A playful accent, once. Never on text to read. |
| `bounce.out` | `outBounce` | A literal drop onto a floor. |
| `steps(12)` | `{ "type": "steps", "steps": 12 }` | A ticking counter, stop-motion. |

The track names are not valid in the block, and the GSAP names are not valid in tracks. Use the closest one to give tracks and tweens one feel.

Timing, in the block's seconds:

| Moment | Duration | Ease |
|---|---|---|
| Entrance | 0.3 to 0.7 s (0.5 typical) | `power2.out`, `power3.out`, `expo.out` |
| Exit | 0.2 to 0.4 s, about 70% of its entrance (0.35 after 0.5) | `power2.in`, `power3.in` |
| Move between two places on screen | 0.5 to 1 s, longer for longer distances | `power2.inOut`, `sine.inOut` |
| Emphasis, one per moment | 0.3 to 0.5 s | `back.out(1.7)` |
| Ambient loop | 1.5 to 4 s per run, with `repeat` and `yoyo` | `sine.inOut` |
| Steady drift or spin | the whole shot | `none` |

Overshoot is for one emphasis per moment. `back`, `elastic` or `bounce` on everything reads as a toy.

When no built-in fits (a settle with a small overshoot, a sharp in-out, a shake), name a curve in `gsap.eases` and use the name. The forms and rules are in `motion:gsap-plugins`.

```json
{ "gsap": { "eases": { "settle": { "custom": "M0,0 C0.3,0 0.4,1.12 0.6,1.04 0.75,0.98 0.85,1 1,1" } }, "tweens": [ { "target": "badge", "from": { "opacity": 0, "y": 420 }, "duration": 0.7, "ease": "settle", "position": 0.2 } ] } }
```

CustomBounce is not available: use `bounce.out`, or draw the bounce as a `custom` curve.

## 7. Defaults, repeat and yoyo

`defaults` holds the `duration` and `ease` most tweens share. It is GSAP's defaults for this block only, and a tween's own value wins.

`repeat` is how many more runs: a whole number from 0 to 200, never -1. `yoyo: true` plays every second run backward, so an odd `repeat` ends where it began. Every tween, repeats included, ends at least 0.5 s before the video does.

```json
{ "gsap": {
  "defaults": { "duration": 0.5, "ease": "power2.out" },
  "tweens": [
    { "target": "title", "from": { "opacity": 0, "y": 340 }, "position": 0.2 },
    { "target": "badge", "to": { "scale": 1.06 }, "duration": 0.8, "ease": "sine.inOut", "repeat": 3, "yoyo": true, "position": ">0.3" },
    { "target": "title", "to": { "opacity": 0 }, "duration": 0.35, "ease": "power2.in", "position": 5 }
  ]
} }
```

The badge breathes twice (four runs of 0.8 s, from 1.0 to 4.2 s) and ends at its own size. The title leaves in 0.35 s, 70% of its 0.5 s entrance.

## 8. Good practice in a video

GSAP's own advice, as it applies here:

- Use the spec's property names and plain numbers. Prefer `x`, `y`, `scale`, `rotate` and `opacity`.
- Use the built-in eases. Name a custom curve only when none of them fits.
- Sequence with `position`, never by waiting. Name the main moments in `labels`.
- Put the shared `duration` and `ease` in `defaults`.
- Entrances `.out`, exits `.in` and shorter, moves on screen `.inOut`, loops `sine.inOut`.
- One main motion per moment (the read of the shot). Supporting items follow it, staggered. Ambient motion is slow and low in contrast: a `sine.inOut` loop, a `none` drift on a backdrop.
- Write the look as numbers: seconds, pixels, named eases, `each` in seconds. Never "smooth" or "snappy" alone.
- Put each element's resting place in `props` and its entrance in `from`. Then `props` hold the finished layout, and each entrance is one tween.
- End on a still frame: no tween in the last 0.5 s.

## 9. Do not

- Write JavaScript, a gsap.to() call, or a selector like `".box"`. Only the JSON block.
- Use milliseconds in the block. `"duration": 600` is ten minutes, and is refused.
- Write `"y": 40` on a whole element meaning "40 px lower": it is a place on the stage.
- Use GSAP's names (`rotation`, `autoAlpha`, `backgroundColor`, `xPercent`), relative values, function values or `random`.
- Use track ease names (`outCubic`, `linear`) in the block, or GSAP names in tracks.
- Animate one property of one element with a track and a tween, or with two tweens that overlap in time.
- Stack `from` tweens on one property and expect each to show its start before it runs. The first sets what is seen before; for a second move, use `to`.
- Put overshoot on everything. Never `elastic` or `bounce` on text to read.
- Write `"repeat": -1`, or let a loop run into the last 0.5 s.
- Animate `width`, `height` or `fontSize` where `scale` does the job.

Related: `motion:gsap-timeline` (positions, labels, sequences), `motion:gsap-plugins` (split text, drawSVG, morphSVG, motionPath, flip, custom eases and wiggles), `motion:gsap-utils` (working values out before you write them).

Adapted for Cascade from greensock/gsap-skills, skill gsap-core (MIT, (c) 2026 GreenSock, commit aed9cfd3277740755f6bfc1155c7aa645403b760); licence text in motion/_NOTICES.md.

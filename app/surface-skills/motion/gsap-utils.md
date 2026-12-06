---
kind: utility
namespace: motion
triggers: map a value to pixels, scale data to bar heights, keep it inside the frame, blend two colours, tint a colour, hex to rgb, snap to a grid, snap to the beat, spread delays over items, stagger from the center, cycle a palette, gsap utils, mapRange, interpolate, distribute
---
Work out the numbers in a spec by hand: data to pixels, keep inside the frame, blend or tint colours, snap to a grid or beat, spread delays over items, cycle a palette. Nothing random.

# GSAP's utils, done by hand

GSAP has small maths helpers, `gsap.utils`: clamp, normalize, mapRange, interpolate, snap, distribute, wrap, splitColor and more. This skill keeps what each one computes and shows how to compute it yourself, so you can write the result into a spec.

## In Cascade

- None of these run in a spec. A spec is data: no functions, no `gsap.utils` calls, no `"random(...)"` strings, no relative values in `from` or `to` (`"+=50"`). Use each util as a recipe: do the sum while you write, then write the plain number or colour.
- Units are never written. Positions and sizes are pixels, `rotate` is degrees, `opacity` is 0 to 1, track times are milliseconds, gsap block times are seconds. Colours are `#rrggbb` or `#rrggbbaa`.
- Every render must give the same frames. Nothing random: no `random()`, no shuffle, no stagger `from: "random"`. Section 11 says what to do instead.
- Round what you write: pixels to whole numbers, track times to whole ms, gsap times to 0.01 s, opacity to 0.01, colour channels to whole numbers.
- The fields of tracks and of the gsap block are in the mograph skill (`read_skill` name `mograph`, file `references/animation-tools.md`).
- In GSAP most utils return a reusable function when the value is left out. Here, when many items share a recipe, work out a small table once and copy from it.

| The job | Recipe |
|---|---|
| Keep a value inside limits (the frame, a smallest font size) | 1. clamp |
| Turn a value into a fraction from 0 to 1 | 2. normalize |
| Turn a value in one range into another (data to pixels) | 3. mapRange |
| A value, point or colour part of the way between two | 4. interpolate |
| Round to a grid, a type scale or a beat; move in steps | 5. snap |
| Spread delays or values over items, from the center or the edges | 6. distribute |
| Cycle a palette or a set of values over many items | 7. wrap, wrapYoyo |
| Hex to rgb or hsl and back, shades, see-through colours | 8. splitColor |
| CSS units (`50%`, `2rem`, `1.2s`) to spec numbers | 9. getUnit, unitize |
| A list of targets | 10. toArray |
| Something that should look random | 11. instead of random |

## 1. clamp

`clamp(min, max, v)` is `v`, but never below `min` and never above `max`.

Keep a 300 px wide label inside a 1280 × 720 frame with the 5% margin (64 px at the sides): its `x` stays from 64 to 1280 − 64 − 300 = 916. A label that would sit at `x` 1000 goes to 916.

- An overshoot ease passes its end value on the way. `outBack` and `back.out` go about 10% of the move past it; a spring goes further the lower its damping. Leave room for that: a 400 px move with `outBack` needs 40 px to spare.
- Clamp a computed font size to what reads: body text at least 28 px on a 1280 × 720 frame.

## 2. normalize

`normalize(min, max, v)` = (v − min) / (max − min): 0 at `min`, 1 at `max`.

A goal line: 62 of 80 is normalize(0, 80, 62) = 0.775. Draw the line to that point:

```json
[
  { "target": "goal", "from": { "drawSVG": "0%" }, "to": { "drawSVG": "77.5%" }, "duration": 1.2, "ease": "power2.out", "position": 0.4 }
]
```

The same fraction is a `motionPath` `end` (`"end": 0.775`) for a marker that stops at that point.

## 3. mapRange

`mapRange(inMin, inMax, outMin, outMax, v)` = outMin + (v − inMin) × (outMax − outMin) / (inMax − inMin). It is normalize, then interpolate.

Bars for the values 12, 30 and 45 on a 0 to 50 scale, up to 400 px tall, standing on a baseline at `y` 600:

| Value | Height: mapRange(0, 50, 0, 400, v) | `y` = 600 − height |
|---|---|---|
| 12 | 96 | 504 |
| 30 | 240 | 360 |
| 45 | 360 | 240 |

```json
[
  { "id": "bar1", "type": "shape", "shape": "rect", "origin": "bottom", "props": { "x": 380, "y": 504, "width": 120, "height": 96, "fill": "#a371f7" } },
  { "id": "bar2", "type": "shape", "shape": "rect", "origin": "bottom", "props": { "x": 580, "y": 360, "width": 120, "height": 240, "fill": "#a371f7" } },
  { "id": "bar3", "type": "shape", "shape": "rect", "origin": "bottom", "props": { "x": 780, "y": 240, "width": 120, "height": 360, "fill": "#a371f7" } }
]
```

Grow them from the baseline with `scaleY`; the `origin` keeps the bottom edge still:

```json
[
  { "target": ["bar1", "bar2", "bar3"], "from": { "scaleY": 0 }, "duration": 0.6, "ease": "power3.out", "stagger": 0.12, "position": 0.3 }
]
```

- A year on a time axis: mapRange(1990, 2030, 100, 1180, 2010) = 640 px.
- A font size by word count, 2 words at 120 px down to 8 words at 64 px: mapRange(2, 8, 120, 64, 5) = 92 px for 5 words. An out-range may run backward, as here.
- A value outside the in-range maps outside the out-range. Clamp after.

## 4. interpolate

`interpolate(a, b, p)` = a + (b − a) × p, with p from 0 (gives a) to 1 (gives b). For a point or an object, do each key alone. For a colour, do each channel alone (section 8 turns hex into channels).

- **A point between two.** A label halfway between nodes at (200, 300) and (900, 500) is centred on (550, 400). Then subtract half its width and height: `x`, `y` is its top-left corner.
- **Where a moving element is at a given time.** A track moves `x` from 100 at 400 ms to 700 at 1600 ms. At 1200 ms, p = normalize(400, 1600, 1200) = 0.667. Linear: `x` = 100 + 600 × 0.667 = 500. With `outCubic` on the second keyframe, ease p first: 1 − (1 − 0.667)³ = 0.963, so `x` = 678. Use this to start a second element where the first one is.
- **A tint.** 20% of the way from the background `#0d1117` (13, 17, 23) to the accent `#a371f7` (163, 113, 247) is (43, 36, 68) = `#2b2444`: a quiet card colour that belongs to the palette.

```json
{ "id": "card", "type": "shape", "shape": "rect", "props": { "x": 160, "y": 140, "width": 960, "height": 440, "radius": 16, "fill": "#2b2444", "stroke": "#a371f7", "strokeWidth": 2 } }
```

- **Far-apart hues go grey in the middle.** Halfway from purple `#a371f7` to green `#3fb950`, channel by channel, is `#7195a4`, a dull grey-blue. For a clean colour between them, blend in hsl: hue halfway the short way round (262° and 128° give 195°), saturation and lightness halfway (89% and 49% give 69%; 71% and 49% give 60%). That is `#53bcdf`.

Ease p with these (track name / gsap name):

| Ease | p eased |
|---|---|
| `linear` / `none` | p |
| `inCubic` / `power2.in` | p³ |
| `outCubic` / `power2.out` | 1 − (1 − p)³ |
| `inOutSine` / `sine.inOut` | (1 − cos(π × p)) / 2 |

`power1` to `power4` are `Quad`, `Cubic`, `Quart` and `Quint`: the power is one more than the number. `outQuad` (`power1.out`) is 1 − (1 − p)².

## 5. snap

`snap(step, v)` = round(v / step) × step. With a list of values: the nearest one in the list.

- **Pixels.** Whole pixels keep thin lines and text edges sharp. On an 8 px grid, 237 snaps to 240.
- **A type scale.** With sizes 28, 36, 48, 64, 88 and 120, the 92 px from section 3 snaps to 88. Clamp first, then snap.
- **A beat.** At 120 BPM a beat is 60000 / 120 = 500 ms; a cue at 1730 ms snaps to 1500. Put cuts and main hits on beats when there is music.
- **Frames** need no snapping: the app samples every frame itself. One frame is 1000 / fps ms (33.3 ms at 30 fps). Use it to check that something lasts long enough to be seen.

**Snapping in time is a steps ease**: the value jumps instead of gliding. A dial that clicks through 12 positions, 200 ms each:

```json
{ "target": "dial", "property": "rotate", "keyframes": [ { "t": 600, "value": 0 }, { "t": 3000, "value": 360, "ease": { "type": "steps", "steps": 12 } } ] }
```

The two kinds of steps count differently:

| Where | Levels | The end value |
|---|---|---|
| A track, `{ "type": "steps", "steps": n }` | n equal levels, from the start value | only at the last keyframe's instant |
| The gsap block, `"steps(n)"` | n + 1 equal levels | is the last level |

So in the gsap block the same twelve 200 ms clicks are `"to": { "rotate": 330 }` with `"ease": "steps(11)"` and `"duration": 2.4`; it rests on 330, where the track rests on 360. Keep each step at least 4 frames (133 ms at 30 fps), or it reads as flicker.

## 6. distribute

`distribute` gives each item in a row its own value (a delay, a scale, an opacity) by where it stands. GSAP's `stagger` is built on it. By hand, for n items numbered 0 to n − 1:

1. The distance d of item i from where it starts. `start`: i. `end`: n − 1 − i. `center`: |i − (n − 1) / 2|. `edges`: (n − 1) / 2 − |i − (n − 1) / 2|.
2. The fraction p = (d − smallest d) / (largest d − smallest d). Ease p if you want (section 4).
3. The value = base + p × amount. With `each`, amount = each × (n − 1).

Five cards:

| Card | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| p, `center` | 1 | 0.5 | 0 | 0.5 | 1 |
| Delay, `center`, each 0.06 s (amount 0.24) | 0.24 | 0.12 | 0 | 0.12 | 0.24 |
| p, `edges` | 0 | 0.5 | 1 | 0.5 | 0 |
| Opacity, `edges`, base 0.4, amount 0.6 | 0.4 | 0.7 | 1 | 0.7 | 0.4 |

- **From the center or the edges, the steps are wider than `each`.** The spread, each × (n − 1), is shared by rings of items, and there are only about n / 2 rings: gap = amount / (rings − 1), with rings = n / 2 rounded up. Above, each 0.06 s gives 0.12 s between rings. Pick `each` so that the gap lands at 80 to 150 ms.
- **In the gsap block, let `stagger` do the sum.** The cards above, resting at `y` 400 (on a whole element `y` is its place, not an offset):

```json
[
  { "target": ["card1", "card2", "card3", "card4", "card5"], "from": { "opacity": 0, "y": 440 }, "duration": 0.5, "ease": "power2.out", "stagger": { "each": 0.06, "from": "center" }, "position": 1 }
]
```

- **With tracks** (when the artist will retime by hand), write each card's keyframes at its start plus its delay: card 3 from 1000 ms, cards 2 and 4 from 1120 ms, cards 1 and 5 from 1240 ms.
- **A grid.** The block's `stagger` has no grid, so do it by hand: d is the distance of each cell from the start cell, √(columns apart² + rows apart²). A 3 × 3 grid from the middle: center 0, sides 1, corners 1.41; with amount 0.3 s the delays are 0, 0.21 and 0.3. One tween per ring, at a label:

```json
{ "gsap": {
  "labels": { "grid": 1 },
  "defaults": { "duration": 0.5, "ease": "power2.out" },
  "tweens": [
    { "target": "c5", "from": { "opacity": 0, "scale": 0.8 }, "position": "grid" },
    { "target": ["c2", "c4", "c6", "c8"], "from": { "opacity": 0, "scale": 0.8 }, "position": "grid+=0.21" },
    { "target": ["c1", "c3", "c7", "c9"], "from": { "opacity": 0, "scale": 0.8 }, "position": "grid+=0.3" }
  ]
} }
```

- **Items with words: reading time sets the gaps**, not a total budget. The last item to land still needs its full reading time (1.5 s + 0.3 s per word) before the scene ends.

## 7. wrap and wrapYoyo

`wrap(min, max, v)` brings v back into the range from min up to (not including) max: v − (max − min) × floor((v − min) / (max − min)). wrap(0, 360, 370) = 10; wrap(0, 360, −10) = 350. With a list, item i takes entry i mod length.

`wrapYoyo` runs to the end of the range and back: wrapYoyo(0, 100, 150) = 50. With a list, it walks forward and back without repeating the ends.

Three colours, A `#a371f7`, B `#3fb950`, C `#ffd33d`, over seven dots:

| Dot | 0 | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|---|
| wrap | A | B | C | A | B | C | A |
| wrapYoyo | A | B | C | B | A | B | C |

- **Do not wrap angles in a track.** A track passes through every value between two keyframes: 350 to 10 spins 340° backward. To turn 20° on from 350, write 350 to 370.
- **Back and forth in time** is `repeat` with `"yoyo": true` in the gsap block, or keyframes that go there and back in a track.
- **A ticker that loops.** Work out when each item has left the frame. One frame later, a keyframe with the ease `{ "type": "hold" }` jumps it to the far side, out of sight, and it moves on from there.

## 8. splitColor

`splitColor` turns a colour into numbers: red, green and blue from 0 to 255, or hsl (hue 0 to 360°, saturation and lightness 0 to 100%).

- **Hex to rgb.** Each pair of hex digits is one channel: `#a371f7` is a3 = 163, 71 = 113, f7 = 247. Back: write each channel as two hex digits (43 is 2b).
- **Shades.** In hsl, keep hue and saturation and change lightness. `#a371f7` is hsl(262, 89%, 71%); at 85% lightness it is `#d0b7fb` (a soft highlight), at 40% it is `#4e0bc1` (a deep shade).
- **See-through.** Add alpha as a fourth pair, `#rrggbbaa`, alpha × 255 in hex: 0.1 = `1a`, 0.2 = `33`, 0.4 = `66`, 0.5 = `80`, 0.6 = `99`, 0.8 = `cc`. A panel behind text on a photo: `#0d1117cc`.
- The spec also takes `rgba(...)` and `hsl(...)`, but write hex, so the look stays a short list of numbers.

## 9. getUnit and unitize

GSAP reads units from strings (`"100px"`, `"50%"`) and adds them back. A spec has no units: each value is a plain number in its property's own unit. Convert before you write:

| In CSS or GSAP | In a spec |
|---|---|
| `"50%"` of the frame width | 0.5 × `meta.width` px (640 on 1280) |
| `"2rem"`, `"1.5em"` | px: times the font size (2 × 16 = 32) |
| `"0.5turn"`, `"1.2rad"` | degrees: × 360, × 57.3 (180, 69) |
| `"1.2s"` | 1200 in a track, 1.2 in the gsap block |
| `xPercent: -50` | px: −0.5 × the element's width |

Only `drawSVG` takes percent strings (`"0%"`, `"20% 80%"`). Inside an `html` element's own `css`, CSS units are fine.

## 10. toArray

GSAP turns selectors and lists into arrays of elements. A spec has no selectors and no class names as targets. In the gsap block, `target` is one element id or an array of ids (1 to 60). The array's order is the stagger order: write it in the order things should go (left to right, or the reverse). A track has exactly one `target`: to move many elements with tracks, write one track for each.

## 11. Instead of random and shuffle

`random()`, `"random(-100, 100)"`, `shuffle()` and stagger `from: "random"` give another result each time they run. A recorded video must give the same frames every time, so a spec cannot hold them. Instead:

- **Choose the values yourself** and write them. Three cards turned −4°, 3° and −2° look placed by hand.
- **Vary by index** when there are many. ((i × 37) mod 11) − 5 gives −5, −1, 3, −4, 0, 4, −3, 1 for items 0 to 7: a scatter with no visible pattern (it repeats after 11 items). Scale it to the range you need (× 4 for ±20 px).
- **A mixed-up order:** list the ids in `target` in a fixed mixed order.
- **Uneven steps in a track:** the `irregular` ease with a `seed`. **Atmosphere:** a `particles` layer with a `seed`. **A shake:** a wiggle ease. It swings to the `to` value and back to the start, so it takes `to` only (not `defaults`, not a flip). Types: `easeOut` (the default), `easeInOut`, `anticipate`, `uniform`; never `random`. Give each wiggle at least 4 frames: wiggles × 4 ≤ duration × fps (5 wiggles need 0.67 s at 30 fps). `anticipate` bunches its swings after the wind-up: wiggles × 12.5 ≤ duration × fps.

```json
{ "gsap": {
  "eases": { "shake": { "wiggle": { "wiggles": 5, "type": "easeOut" } } },
  "tweens": [ { "target": "bell", "to": { "rotate": 12 }, "duration": 0.8, "ease": "shake", "position": 2 } ]
} }
```

## 12. Chains

GSAP's `pipe` chains utils. Here, do the steps in order on paper: normalize, ease, mapRange, clamp, snap. The headline of section 3: 5 words, mapRange to 92 px, clamp to 64 to 120 px, snap to 88 px.

## Quick sums

| Sum | Formula |
|---|---|
| One frame | 1000 / fps ms (33.3 ms at 30 fps) |
| An exit | about 0.7 × its entrance (500 ms in, 350 ms out) |
| A stagger's spread | each × (n − 1), or `amount` |
| When a gsap tween ends | start + (duration + spread) × (repeat + 1), in seconds |
| A split-text reveal | duration + stagger × (units − 1); spaces are not units |
| Reading time | 1.5 s + 0.3 s per word, once the text has landed |
| The 5% margin | 0.05 × width and 0.05 × height (64 and 36 px on 1280 × 720) |

## Do not

- Write a util call, a function or a unit string where the spec wants a number.
- Leave a computed value unrounded (`412.66666`).
- Trust mapRange to stay in range: clamp after it.
- Wrap angles or positions inside a track.
- Use anything random, even once: write the value it would have given.

Adapted for Cascade from greensock/gsap-skills, skills/gsap-utils (MIT, (c) 2026 GreenSock, commit aed9cfd3277740755f6bfc1155c7aa645403b760); licence text in motion/_NOTICES.md.

# Animation tools: the gsap block, Lottie, particles, post-processing

Tracks (SKILL.md section 3) stay the default. The four additions are optional spec data; you still write no code.

## 1. Which tool, and why

| The job | Use | Reason |
|---|---|---|
| A simple move, fade or scale. Anything the artist will retime by hand. | tracks | Each keyframe is a diamond the artist can drag in the timeline editor. |
| A sequence of steps that depend on each other. Text revealed by letter, word or line. A line drawing itself on, a ride along a curve, a shape morphing, a layout rearranging. Eases beyond the track eases. | the `gsap` block | Positions like "when the one before ends" keep a sequence together when one step changes. The artist sees the steps as bars in the timeline but cannot drag them. |
| A small ready-made animation: a check mark, a loader, a sparkle, an arrow, a hand-drawn underline. A Lottie file the user added. | a `lottie` element | It is already animated; you place it and say when it runs. |
| Atmosphere over the whole frame: dust, embers, snow, ash. | a `particles` element | Hundreds of small moving things from one line of spec. |
| A 3D scene. | the `post` block, on every 3D scene | Glow on bright things, film grain and a vignette make a 3D picture look filmed instead of computed. |

In your reply, the **Tools:** line names each of these you used and why, one clause each.

Do not animate one property of one element with both a track and the gsap block: the spec is rejected.

How the rules of SKILL.md section 4 read with these tools:

- Rule 3 (something visible at the start): a particle layer alone does not count. Add a background, a shape or a text.
- Rule 4 (an element that appears later): a `from: { "opacity": 0 }` tween, or a Lottie's `start`, does this; no opacity track is needed as well.
- Rule 9 (end on a still frame): particles and a looping Lottie may keep moving. Tweens, tracks and one-shot Lottie animations end 0.5 s before the end, or as a storyboard's hold begins (the last runs until it).

## 2. The gsap block

A top-level field beside `tracks`. The app builds ONE paused timeline from it and sets it to each frame's time, so it previews, scrubs and exports the same.

```json
{
  "gsap": {
    "labels": { "map": 1.6 },
    "defaults": { "duration": 0.6, "ease": "power2.out" },
    "tweens": [
      { "target": "title", "split": "chars", "from": { "opacity": 0, "y": 60 }, "stagger": 0.05, "position": 0.2 },
      { "target": "route", "from": { "drawSVG": "0%" }, "duration": 2, "ease": "power2.inOut", "position": "map" },
      { "target": "badge", "to": { "scale": 1.2 }, "duration": 0.3, "position": ">" }
    ]
  }
}
```

**Units inside the block are seconds**, as in GSAP. Everywhere else in the spec they are milliseconds. A `duration` of 600 is ten minutes, and is rejected.

| Field of a tween | Meaning |
|---|---|
| `target` | An element id, or an array of ids (use with `stagger`). |
| `from`, `to` | The values to animate. `to`: from the element's current value to this one. `from`: from this value to the element's current one. Both: between the two. |
| `duration` | Seconds. Default `defaults.duration`, else 0.5. |
| `ease` | A GSAP ease name (below). Default `defaults.ease`, else `power1.out`. |
| `position` | When it starts (below). Left out: when everything before it has ended. |
| `stagger` | Seconds between one target and the next: `0.05`, or `{ "each": 0.05, "from": "center" }` (`from`: `start`, `center`, `end`, `edges`; the whole spread stays `each` × (count − 1)), or `{ "amount": 1 }` (total spread). |
| `repeat`, `yoyo` | `repeat`: how many more times (a whole number, never -1); with `stagger`, the whole staggered run repeats. `yoyo: true`: every second run goes backward. |
| `split`, `mask` | Text only, see 2.2. |
| `part` | An `html` element only: the `data-part` name of a node inside it. |
| `flip` | An `html` element only, see 2.5. |

**Property names are the spec's own**, the same as in tracks: `x`, `y`, `scale`, `rotate`, `opacity`, `blur`, `width`, `color`, `fill`, and so on (a 3D element's `z`, `rotY`, `fov`, too). Not GSAP's: write `rotate`, not `rotation`; `opacity`, not `autoAlpha`; `fill`, not `backgroundColor`. Values are numbers or colors. No relative values (`"+=100"`), no functions, no `random()`.

**Position.** These are GSAP's own:

| Value | Starts |
|---|---|
| `1.5` | 1.5 s from the start of the video. |
| left out | when everything so far has ended. |
| `">"` | when the tween before it ends. |
| `"<"` | when the tween before it starts (they run together). |
| `"<0.2"`, `">0.2"` | 0.2 s after the start, or the end, of the tween before it. |
| `"+=0.5"`, `"-=0.2"` | 0.5 s after, or 0.2 s before, the end of everything so far. |
| `"map"`, `"map+=0.3"` | at the label `map` (from `labels`), or 0.3 s after it. |

**Eases.** `none` (linear), `power1` to `power4`, `sine`, `expo`, `circ`, `back`, `elastic`, `bounce`, each with `.in`, `.out` or `.inOut`: `power2.out`, `sine.inOut`. Also `back.out(1.7)`, `elastic.out(1, 0.3)`, `steps(12)`, or one of your own (2.8). Nothing else: the track ease names (`outCubic`) are not valid here, and GSAP ease names are not valid in tracks.

### 2.1 Elements and parts

```json
[
  { "target": ["card1", "card2", "card3"], "from": { "opacity": 0, "y": 420 }, "stagger": 0.12, "position": 0.5 },
  { "target": "panel", "part": "bar", "from": { "width": 0 }, "to": { "width": 320 }, "duration": 0.8 }
]
```

A `from` value is held from the start of the video until its tween runs (for a property no earlier tween animates), so the element needs no opacity track to stay hidden before its entrance. On a part, `width`, `height`, `color` and `fill` need both `from` and `to`.

### 2.2 Text: letters, words, lines

```json
[
  { "target": "title", "split": "chars", "from": { "opacity": 0, "y": 60, "rotate": -12 }, "duration": 0.6, "ease": "back.out(1.7)", "stagger": 0.05 },
  { "target": "intro", "split": "lines", "mask": true, "from": { "y": 50 }, "stagger": 0.15 }
]
```

- `split` is `chars`, `words` or `lines`. Each unit plays the tween; `stagger` sets the gap. Spaces are not units: "METRO 2033" is 9 letters, so its reveal lasts 8 × `stagger` + `duration`. Properties: `x y scale rotate opacity blur color`. `x` and `y` are offsets from the unit's own place.
- `mask: true` clips each unit to its own box: a line that rises from `y: 50` appears out of nothing instead of sliding over what is below it.
- The text element must not have its own `split` field or a `chars` track. One kind of `mask` per text.
- A wrapped text (`width` set) splits into the lines it wraps to. The app can only count the line breaks you typed, so type them (`\n`) when the timing matters: if wrapping adds lines and the reveal runs past the end, the render check says so.
- A stagger track (SKILL.md) is only for a reveal the user will retime by hand.

### 2.3 Lines: draw on, morph

```json
[
  { "target": "route", "from": { "drawSVG": "0%" }, "duration": 2, "ease": "power2.inOut" },
  { "target": "blob", "to": { "morphSVG": "M 80 0 C 140 0 160 60 160 80 C 160 140 100 160 80 160 C 20 160 0 100 0 80 C 0 20 60 0 80 0 Z" }, "duration": 1.2 }
]
```

- The target is a `shape` element with `"shape": "path"`, or an `html` element with `part` naming an SVG `<path>` in its markup.
- `drawSVG` is the part of the line that shows: `"0%"` nothing, `"100%"` all, `"20% 80%"` a piece. `from: { "drawSVG": "0%" }` draws the line on. `to: { "drawSVG": "100% 100%" }` wipes it away from its start.
- `morphSVG` (only in `to`) is the path data of the shape it becomes. Give both shapes a similar number of points for a clean change.
- `drawSVG` and `morphSVG` each need a tween of their own, with nothing else in it. A line with `drawSVG` must not have a `draw` track.

### 2.4 Along a curve

```json
{ "target": "train", "to": { "motionPath": { "path": "route", "autoRotate": true } }, "duration": 2, "ease": "power2.inOut", "position": "<" }
```

- `path` is the id of a path shape (the element then rides exactly on that drawn line: give the two the same `parent`, or none), or SVG path data in stage pixels.
- The element's middle rides the path. `alignOrigin: [0, 0.5]` picks another point (fractions of its size). `autoRotate` is optional: `true` turns the element to face along the path; a number adds degrees. `start` and `end` (0 to 1) ride only a piece.
- To keep a marker on the tip of a line while it draws: give the `drawSVG` tween and the `motionPath` tween the same `position`, `duration` and `ease`.
- Before the tween starts the element is where its `props` put it. Put it at the start of the path, or hide it until then with a `from: { "opacity": 0 }` tween at the same position.
- From the start of the ride the path sets the element's `x` and `y` (and `rotate`, with `autoRotate`): no tracks on those, and no tween on them from then on. To move it further, add another `motionPath`.

### 2.5 A layout that rearranges

```json
{ "target": "board", "flip": { "parts": ["a", "b", "c"], "className": "stacked" }, "duration": 0.8, "ease": "power2.inOut", "position": 3 }
```

The target is an `html` element. Its `css` describes both layouts: the normal one, and the one under a class (`.stacked .row { flex-direction: column }`). The tween moves and resizes the named `data-part` nodes from the first layout to the second. One flip per html element. A part named in a flip cannot have a track or another tween. The class is on for the whole video, so let it change only the named parts. With `stagger` the parts go one after another.

### 2.6 Rules (from GSAP's own guidance, as they apply to a video)

1. Sequence with positions, never with waiting: there is no `delay`. Start each step relative to the one before (`">"`, `"<0.2"`) or at a label, so the sequence holds together when one duration changes.
2. Name the main moments in `labels` (`"map": 1.6`) and position groups of tweens at them.
3. Put the duration and ease most tweens share in `defaults`.
4. Animate `x`, `y`, `scale`, `rotate` and `opacity`. Animate `width` and `height` only when the box itself must change.
5. Animate one property of one target with one tween at a time. Two tweens on the same property must not overlap in time.
6. With several `from` tweens on the same property, each takes over when it starts; the first one sets what is seen before.
7. Everything, with staggers and repeats, ends inside the video and, as with tracks, 0.5 s before its end.

### 2.7 Common mistakes

| Mistake | What to do |
|---|---|
| Scroll-driven animation (ScrollTrigger, ScrollSmoother, pinning, scrub). | Not available, on purpose: a video does not scroll. Use positions in time. |
| Milliseconds in the block (`"duration": 600`, `"position": 1500`). | Seconds: `0.6`, `1.5`. |
| `"repeat": -1`. | A video ends. Give the number of repeats that fills the time. |
| Track ease names (`outCubic`), `linear`, path data in `ease`. | `power3.out`; `none`; a curve of your own in `eases` (2.8). |
| `rotation`, `autoAlpha`, `backgroundColor`, `xPercent`. | `rotate`, `opacity`, `fill`; positions are in pixels. |
| Callbacks, `onComplete`, `delay`, `paused`, `play()`, function values, `"random(…)"`, relative `"+=50"` values. | None exist here. The timeline is paused and set to each frame's time by the app; everything is fixed data. |

### 2.8 Your own eases

```json
{ "gsap": { "eases": { "settle": { "custom": "M0,0 C0.3,0 0.4,1.12 0.6,1.04 0.75,0.98 0.85,1 1,1" }, "shake": { "wiggle": { "wiggles": 5 } } },
  "tweens": [ { "target": "badge", "from": { "y": 80 }, "duration": 0.8, "ease": "settle" }, { "target": "badge", "to": { "rotate": 12 }, "duration": 1, "ease": "shake" } ] } }
```

Name a curve in `eases`, then use the name in `ease` or `defaults.ease`: letters, digits, `_`, `-`, not a GSAP name (`power2`).

- `custom` (CustomEase): `"x1,y1,x2,y2"` (a Bezier, as in CSS), or a path from `M0,0` to `1,1` in `M` and `C` only, each point later in x than the one before; y from -3 to 4.
- `wiggle` (CustomWiggle): `wiggles` 1 to 30, at least 4 frames each (`anticipate` bunches them after its wind-up: wiggles ≤ duration × fps ÷ 12.5); `type` `easeOut` (default), `easeInOut`, `anticipate` or `uniform` (not `random`: every render must be the same). It swings to the `to` value and back to the start: `to` only, not in `defaults` or a `flip`.

## 3. Lottie elements

```json
{ "id": "done", "type": "lottie", "src": "lottie:checkmark", "tint": "#3fb950", "start": 2400, "props": { "x": 590, "y": 300, "width": 100 } }
```

| Field | Meaning |
|---|---|
| `src` | A built-in animation: `lottie:loader`, `lottie:checkmark`, `lottie:sparkle`, `lottie:arrow`, `lottie:underline`. Or a file of this project from `mograph_list_assets`, like `assets/confetti.lottie.json`. Never a web address. |
| `start` | When it appears and begins to play, in ms. Default 0. |
| `length` | How long it is on screen, in ms. Left out: until the end of the video. |
| `speed` | 0.25 to 4. Default 1. |
| `loop` | `true`: starts again when it ends. Default: plays once and holds its last frame. |
| `tint` | One color for every fill and stroke. Left out: the animation's own colors. |

Properties (in `props`, animatable): `x y scale scaleX scaleY rotate opacity blur width height`. Give `width` or `height` and the other follows the animation's shape; give neither and it has its own size (the built-in ones are 200 × 200; `underline` is 400 × 80).

- Built in, with the length of one run: `loader` (2 s: a ring segment turning; set `loop`), `checkmark` (1.5 s: a circle draws, then a check; it stays drawn), `sparkle` (1.5 s: three stars pop and fade to nothing; loops well), `arrow` (1.3 s: an arrow to the right draws on and stays), `underline` (1.2 s: a hand-drawn stroke, left to right, stays). Rotate the arrow to point elsewhere.
- `start` is in milliseconds, also beside a gsap block: for "when the route is complete", work the time out from the tweens (label 1.6 s + duration 2.2 s = `start: 3800`).
- Use them as accents: a check when a step completes, an underline under the key word, a sparkle on the result. One or two per scene.
- The user adds Lottie files in the Assets tab; you cannot download them.

## 4. Particle layers

```json
{ "id": "dust", "type": "particles", "preset": "dust", "density": 1, "seed": 7 }
```

| Field | Meaning |
|---|---|
| `preset` | `dust` (slow motes, low opacity), `embers` (rising orange sparks), `snow` (falling flakes with a sway), `ash` (gray flakes drifting down). |
| `density` | 0.1 to 4; 1 is the preset's own amount. The total is capped at 600 particles. |
| `speed` | 0.25 to 4; 1 is the preset's own. |
| `colors` | 1 to 8 colors instead of the preset's own. |
| `direction` | `up`, `down`, `left`, `right`, `up-left`, `up-right`, `down-left`, `down-right`, `none`. |
| `size` | The smallest and largest particle in pixels: `[1, 3]`. |
| `seed` | A whole number: the same seed, the same particles in the same places. |

Properties: `x y width height opacity`. Without `width` and `height` the layer covers the whole frame; with them it is a region. Its size is set once and cannot be animated. Animate `opacity` to fade the layer in or out.

- Order is depth, as always: put the layer after the background and before the text it should pass behind, or last to pass in front of everything.
- A layer has no parent and is never one. It cannot be a gsap target for a path.
- Keep them subtle: atmosphere, not the subject. One layer per scene is usually enough; two (dust far, embers near) at most.
- Over a 3D scene they are flat, drawn in front and not following the camera: keep them sparse and slow there.

## 5. Post-processing (3D scenes)

A top-level field. The spec must have a `mesh` or `model` element.

```json
{ "post": {} }
```

`"post": {}` is the full default look: bloom, grain and vignette. Use it on every 3D scene unless the user wants a clean, flat picture. Adjust only what the scene needs, such as `"post": { "bloom": { "strength": 0.9 }, "grain": 0.1, "grade": { "saturation": 0.8 } }`:

| Field | Range | Default | Meaning |
|---|---|---|---|
| `bloom.strength` | 0 to 3 | 0.5 | How strongly bright things glow. |
| `bloom.radius` | 0 to 1 | 0.3 | How far the glow spreads. |
| `bloom.threshold` | 0 to 1 | 0.8 | How bright something must be to glow. Lower = more of the picture glows. |
| `bloom` | `false` | | Turns the glow off. |
| `grain` | 0 to 1 | 0.06 | Film grain. Above 0.15 it looks noisy. |
| `vignette` | 0 to 1 | 0.45 | How much the corners darken. |
| `grade.exposure` | 0.1 to 4 | 1 | Brightness of the whole picture. |
| `grade.contrast` | 0 to 2 | 1 | |
| `grade.saturation` | 0 to 2 | 1 | 0 is black and white. |

- **Give the glow something to work on.** Only what is brighter than the threshold glows. A lamp, a screen, a fire: set the mesh's `glow` property (0 = none; 2 to 4 for a bare bulb) with a light `color`. A lit wall does not glow, and should not.
- Keep the scene dark around a glowing thing; bloom on a bright scene washes it out. Lower `bloom.strength` before raising `threshold`.
- The values are fixed for the whole video (they are not animated). Animate the mesh's `glow` for a lamp that flickers.
- 2D elements over the scene (titles, particles) are not affected by post.

## 6. Draft and final

**Draft** (no bloom, half the particles) is the artist's faster preview and export, not a field of the spec. Design for final; do not lean on bloom for something that must be readable.

## 7. A complete example

A title card: letters arrive, an underline draws, a marker rides a route as it draws, a sparkle lands, dust drifts.

```json
{
  "version": 1,
  "kind": "2d",
  "approach": { "id": "explainer", "reason": "A title and a map route told with text and shapes; nothing here shows real software." },
  "meta": { "title": "Line 7", "width": 1280, "height": 720, "fps": 30, "durationMs": 6000, "background": "#14110d" },
  "elements": [
    { "id": "wall", "type": "shape", "shape": "rect", "props": { "x": 0, "y": 0, "width": 1280, "height": 720, "fill": "#1c1812" } },
    { "id": "title", "type": "text", "text": "LINE SEVEN", "fontWeight": 800, "align": "center", "props": { "x": 0, "y": 90, "width": 1280, "fontSize": 120, "letterSpacing": 8, "color": "#d8c8a0" } },
    { "id": "rule", "type": "lottie", "src": "lottie:underline", "tint": "#c8502a", "start": 1200, "props": { "x": 390, "y": 235, "width": 500 } },
    { "id": "route", "type": "shape", "shape": "path", "d": "M 0 0 C 180 -140 320 160 520 20 S 800 -120 960 40", "props": { "x": 160, "y": 480, "stroke": "#c8502a", "strokeWidth": 6 } },
    { "id": "train", "type": "shape", "shape": "rect", "props": { "x": 140, "y": 468, "width": 40, "height": 24, "radius": 6, "fill": "#f2e6c4" } },
    { "id": "spark", "type": "lottie", "src": "lottie:sparkle", "tint": "#ffd27a", "start": 3900, "length": 1500, "props": { "x": 1050, "y": 450, "width": 140 } },
    { "id": "dust", "type": "particles", "preset": "dust", "seed": 7 }
  ],
  "tracks": [],
  "gsap": {
    "labels": { "map": 1.6 },
    "tweens": [
      { "target": "title", "split": "chars", "from": { "opacity": 0, "y": 60, "rotate": -12 }, "duration": 0.6, "ease": "back.out(1.7)", "stagger": 0.07, "position": 0.2 },
      { "target": "route", "from": { "drawSVG": "0%" }, "duration": 2.2, "ease": "power2.inOut", "position": "map" },
      { "target": "train", "from": { "opacity": 0 }, "duration": 0.3, "position": "<" },
      { "target": "train", "to": { "motionPath": { "path": "route", "autoRotate": true } }, "duration": 2.2, "ease": "power2.inOut", "position": "map" }
    ]
  }
}
```

Why each tool: a sequence with a shared label (`gsap`), ready-made accents (`lottie`), atmosphere (`particles`). A track (say, on the title's `scale`) would be fine beside them.

For a 3D scene: build it as `references/spec-3d.md` says, give the lamp a `glow`, add `"post": {}`, and add an `embers` or `snow` layer as the last element.

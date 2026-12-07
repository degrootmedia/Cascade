---
name: mograph
description: How the Mograph Assistant makes motion-graphics and software demo videos as a timeline spec (JSON).
kind: sequential
---

# Mograph: making a video as a timeline spec

A video here is ONE JSON document, the **timeline spec**. The app renders it to HTML, the artist fine-tunes it in a visual timeline editor, and the same HTML is recorded to MP4. You write the spec with tools, never JavaScript, CSS animation or files.

## 1. Every job, in this order

1. **Pick the approach** (section 2). Write it in `approach.id` and say why in `approach.reason`.
2. If the project already has a video, call `mograph_get_spec` first. The artist may have changed it; keep their changes unless asked otherwise.
3. If the job uses images, video clips or 3D models, call `mograph_list_assets` for exact paths, pixel sizes and clip lengths.
4. **Storyboard first.** For a new video or a change to its shots (order, timing, words): read `references/storyboard.md`, propose it with `mograph_propose_storyboard` and stop. Reply in a line or two that it waits for the **Approve** button in the Storyboard tab. Only that button approves it; until then the spec tools and `mograph_generate_images` are refused. A change inside a shot needs none.
5. Once approved, build it in one write (`mograph_set_spec`, or `mograph_build_explainer` with `shot` per scene): one folder per shot, named by its id, with the shot's `in`/`out`. After an approved change, change only the shots it lists.
6. Read the result: a render check, with screenshots if you can see images. Fix what it reports (section 6).
7. Reply to the user in this form:
   - **Approach:** the approach id and one sentence on why.
   - **Tools:** each animation tool used besides tracks, and why.
   - **What it shows:** two to four sentences, in order of time.
   - **Length:** seconds, size, frame rate.
   - **Still wrong:** any problem the last render check reported, or "nothing".
   - One line on what they can do next (drag keyframes in the timeline, ask for changes, add a voiceover, export).

Do not state a cost. The app adds it after each request.

Motion skills (load with `read_skill` before you plan and build): `motion:motion-graphics` (brief, style as numbers, avoid-list, review, report), `motion:motion-design` (personality, durations, easing, choreography), and `motion:gsap-core`, `motion:gsap-timeline`, `motion:gsap-utils`, `motion:gsap-plugins` (the `gsap` block in depth: SplitText, DrawSVG, MorphSVG, custom eases).

## 2. Choosing the approach

Take the first of these that is true.

| # | Question | approach.id | What you do |
|---|---|---|---|
| 1 | Is the video about real software, and are there screenshots or recordings of it in the assets? | `screenshots` | Animate the real screenshots and recordings: pan, zoom, highlight, cursor. Read `references/demo-video.md`. |
| 2 | Is the video about real software that you can reach (a web address the user gave, or an app on their screen)? | `capture` | Capture real pixels with `mograph_capture_url` or `mograph_capture_screen`, then continue as `screenshots`. |
| 3 | Is the video about real software, with no screenshots and nothing to capture? | none yet | Do not write a spec. Ask the user for screenshots or a web address. |
| 4 | Is it a story, promo or mood piece shown with photos or illustrations, and not asked for in 3D? | `pictures` | Make the pictures it needs (below), then animate them: slow zooms and pans, fades between shots, text on top. |
| 5 | Does the user ask for 3D (objects, depth, a camera move in space)? | `three` | Build a 3D scene: `mesh`, `model`, `light` and `camera` elements on the same tracks. Read `references/spec-3d.md` first. |
| 6 | Is it an explainer: an idea told with words, shapes and icons? | `explainer` | Read `references/explainer.md`, then build it from scene templates with `mograph_build_explainer`. |
| 7 | Is it an invented or generic interface (a concept, a mock-up), or did the user ask you to recreate an interface? | `recreate-html` | Read `references/html.md`, then build the interface with `html` elements and animate its parts. Say in your reply that it is an illustration, not the real product. |

Rules that hold for every approach:

- **Never draw real software from memory.** A demo of a real product must show the product's real pixels (rows 1 and 2). Your work on a demo is editing, pacing and narration.
- Never suggest AI video generation for showing software. It invents interface details.
- To load a reference file, call `read_skill` with `name: "mograph"` and `file: "references/<file>.md"`.

### Where each picture comes from

In every approach, decide this for each thing that must be seen:

| What is seen | Where it comes from |
|---|---|
| Real software: an app, a web page, its logo | A screenshot or file the user provided, or a capture. If there is none, row 3 applies. |
| An invented interface, or one you were asked to recreate | `html` elements. |
| A photo, place, person, object, texture or backdrop | An asset the user provided, if one fits. If not, generate it with `mograph_generate_images`. |
| A 3D object in a 3D scene | A model asset, else the 3D Assistant: see `references/spec-3d.md`. |

- **Generated images are for scenes only, never for software.** Never generate a real product's interface, a screenshot or a logo, and no invented interface either. A screen inside a picture stays dark; lay the real screenshot over it.
- A script that calls for a photo is the order for it: generate it. Do not ask the user for photos, and do not ask before you make them.
- If the project state says the art generator is not connected, build the scene from shapes and text, and say in your reply that pictures need it.
- Every picture costs the user credits. Make it after the storyboard is approved, before you write the spec, and only if you will use it. Read `references/pictures.md` first.
- You can make still images only. If the user wants generated video clips, say that this is not available here.

### Which animation tool

Tracks (section 3) are the default: the artist can drag their keyframes. Use another tool where it does the job better. Read `references/animation-tools.md` before you use one.

| The job | Tool |
|---|---|
| A simple move or fade; anything the artist will retime by hand | tracks |
| A sequence of steps, text revealed letter by letter, a line drawing on, travel along a curve, complex easing | the `gsap` block |
| A small ready-made animation (check mark, loader, sparkle, arrow, underline) | a `lottie` element |
| Atmosphere: dust, embers, snow, ash | a `particles` element |
| Any 3D scene: glow, film grain, vignette | the `post` block |

## 3. The spec

```json
{
  "version": 1,
  "kind": "2d",
  "approach": { "id": "explainer", "reason": "A short idea told with text and an icon; no product to show." },
  "meta": { "title": "Ship faster", "width": 1280, "height": 720, "fps": 30, "durationMs": 4000, "background": "#0d1117" },
  "elements": [
    { "id": "headline", "type": "text", "text": "Ship faster", "fontWeight": 700, "align": "center", "split": "words",
      "props": { "x": 0, "y": 250, "width": 1280, "fontSize": 88, "color": "#f0f6fc" } },
    { "id": "underline", "type": "shape", "shape": "rect", "origin": "left",
      "props": { "x": 440, "y": 372, "width": 400, "height": 6, "radius": 3, "fill": "#a371f7", "scaleX": 0 } },
    { "id": "bolt", "type": "icon", "icon": "bolt",
      "props": { "x": 600, "y": 430, "width": 80, "height": 80, "color": "#ffd33d", "strokeWidth": 2, "draw": 0 } }
  ],
  "tracks": [
    { "target": "headline", "property": "opacity", "stagger": 120,
      "keyframes": [ { "t": 200, "value": 0 }, { "t": 700, "value": 1, "ease": "outCubic" } ] },
    { "target": "headline", "property": "y", "stagger": 120,
      "keyframes": [ { "t": 200, "value": 30 }, { "t": 700, "value": 0, "ease": "outCubic" } ] },
    { "target": "underline", "property": "scaleX",
      "keyframes": [ { "t": 900, "value": 0 }, { "t": 1600, "value": 1, "ease": { "type": "spring", "stiffness": 140, "damping": 14 } } ] },
    { "target": "bolt", "property": "draw",
      "keyframes": [ { "t": 1500, "value": 0 }, { "t": 2400, "value": 1, "ease": "inOutCubic" } ] }
  ],
  "narration": [ { "t": 300, "text": "Ship faster, with less work." } ]
}
```

### Top level

| Field | Meaning |
|---|---|
| `version` | Always `1`. |
| `kind` | `"2d"`, `"3d"` (has mesh, model, light and camera elements) or `"explainer"`. |
| `approach` | `{ "id", "reason" }`. `id` is one of `recreate-html`, `screenshots`, `capture`, `pictures`, `three`, `explainer`. `reason` is a full sentence. |
| `meta` | `title`; `width` and `height` of the layout in pixels (even numbers, 16 to 4096); `fps` (1 to 60, normally 30); `durationMs` (100 to 600000); `background` (a color); optional `resolution`. Keep the project's `fps` unless the user asks for another. |
| `meta.resolution` | The short side of the recorded video in pixels. For "make it 1080p" or "4K", set only this (1080, 2160): the same layout is recorded sharper and nothing moves. Change `width` and `height` only for another shape (square, vertical), and lay the video out again. |
| `elements` | The things on screen. **Order is depth: later elements are in front.** |
| `tracks` | The motion. One track animates one property of one element. |
| `narration` | Optional voiceover script: `[{ "t": ms, "text": "..." }]`. |

Do not write a `voiceover` field. The app owns it.

### Elements

Every element has `type` and a unique `id` (a letter, then letters, digits, `_`, `-`). Optional on all: `name` (label in the editor), `origin`, `props`, and:

- `folder` (a name) files it in a timeline folder. File a parent, not its children. Keep a folder's elements adjacent in `elements`. With a storyboard: one folder per shot, named by its id, with its `in`/`out`. Otherwise use folders when asked, or above about 12 elements: one per scene or role.
- `colorTag` (red, orange, yellow, green, teal, blue, purple, pink) colors its track, not the picture.
- `in`, `out` (ms): on screen from `in` until `out`. Not on `video`, `lottie`, `camera`. Keep the artist's when you rewrite.
- A folder takes `colorTag`, `in` and `out` too: top-level `"folders": { "Intro": { "colorTag": "blue", "out": 3000 } }`.
- `hidden: true` turns it off. The artist uses this too: leave it off unless asked.
- `parent` (an id of the same kind, 2D or 3D; `particles` has none and is none): it moves, turns, scales, hides and is trimmed with that element, with its own children, drawn just in front. For a label on a moving object or parts of a prop or character. In 2D `x`, `y` count from the parent's top-left before it turns (re-set them when `parent` changes); only a `group` parent also passes on opacity, blur and clip. No loops. To remove a parent, re-parent its children first.

`props` holds values that stay fixed unless a track animates them. Positions and sizes are in pixels. `x`, `y` is the element's **top-left corner** on the stage, or in its parent. `rotate` is in degrees. `scale`, `scaleX`, `scaleY` multiply the size around `origin`.

`origin` is one of: `center` (default), `top left`, `top`, `top right`, `left`, `right`, `bottom left`, `bottom`, `bottom right`.

Colors are `"#rrggbb"`, `"#rrggbbaa"`, `"rgba(r,g,b,a)"`, `"hsl(...)"` or `"transparent"`.

| type | Own fields | Properties (in `props` and animatable) |
|---|---|---|
| `text` | `text` (required), `fontFamily`, `fontWeight` (100 to 900), `italic`, `align` (`left`, `center`, `right`), `lineHeight`, `split` (`none`, `words`, `chars`, `lines`) | `x y scale scaleX scaleY rotate opacity blur width fontSize letterSpacing color chars` |
| `shape` | `shape`: `rect`, `ellipse` or `path`; `d` (SVG path data, for `path`) | `x y scale scaleX scaleY rotate opacity blur width height radius fill stroke strokeWidth draw` |
| `image` | `src`: an asset path such as `"assets/dashboard.png"` | `x y scale scaleX scaleY rotate opacity blur width height radius` |
| `video` | `src`: an asset path such as `"assets/recording.mp4"`; `length` (required), `start`, `trim`, `speed`, `volume` | `x y scale scaleX scaleY rotate opacity blur width height radius` |
| `html` | `html` (markup), `css` (stylesheet for that markup only) | `x y scale scaleX scaleY rotate opacity blur width height` |
| `group` | `clip` (true hides what falls outside its box) | `x y scale scaleX scaleY rotate opacity blur width height` |
| `cursor` | `style`: `arrow`, `pointer` or `dot` | `x y scale rotate opacity press` |
| `highlight` | `mode`: `outline`, `spotlight` or `fill` | `x y width height scale rotate opacity radius stroke strokeWidth fill dim` |
| `icon` | `icon`: a built-in name (list below) | `x y scale scaleX scaleY rotate opacity blur width height color strokeWidth draw` |

Notes per type:

- **text**: without `width` the text is one line as wide as its words. With `width` it wraps and grows downward, and `align` works inside that width; a word longer than the width breaks (it sticks out if split into words, also by GSAP; `split: "lines"` never wraps). To center a line on a 1280 frame: `x: 0`, `width: 1280`, `align: "center"`. `chars` is a typewriter: the number of characters shown (`-1` = all); it needs `split` unset. Line breaks: `\n`. Default `fontSize` 48, `color` `#ffffff`. Fonts are the system's: leave `fontFamily` out, or give a plain list like `"Georgia, serif"`.
- **shape**: `rect` and `ellipse` need `width` and `height`. `path` draws `d` starting at the element's `x`, `y`, with `stroke` and `strokeWidth`; `draw` from 0 to 1 draws the line on.
- **image**: `width` and `height` 0 or absent mean the image's own pixel size. Keep that for screenshots so they stay sharp. An SVG is sharp at any size.
- **html**: needs `props.width` and `props.height`. Markup rules and part tracks: `references/html.md`.
- **video**, **cursor**, **highlight**: see `references/demo-video.md`.
- **icon** names: check, x, plus, arrow-right, arrow-left, arrow-up, arrow-down, user, users, gear, star, heart, bolt, cloud, lock, search, chat, chart, database, globe, clock, play, file, folder, mail, bell, code, cpu, link, download, upload, rocket, shield, lightbulb. `draw` from 0 to 1 draws the strokes on.

Defaults when a property is not set: `x y rotate blur radius strokeWidth letterSpacing press` 0; `scale scaleX scaleY opacity draw` 1; `fill` and `stroke` transparent; `color` white; `dim` 0.6. An icon defaults to 64 × 64.

### Tracks

- `target` is an element id. `property` is one of its type's properties.
- `keyframes` are in time order. `t` is milliseconds from the start, never past `meta.durationMs`. `value` is a number, or a color for color properties.
- A track holds its first value before its first keyframe and its last value after its last, so the same property in `props` is ignored.
- `ease` on a keyframe shapes the move **arriving at that keyframe** from the one before. Leave it out for linear.

**Ease values.** A name: `linear`, or `in`, `out`, `inOut` followed by `Quad`, `Cubic`, `Quart`, `Quint`, `Sine`, `Expo`, `Circ`, `Back`, `Elastic`, `Bounce` (for example `outCubic`, `inOutQuad`, `outBack`). Or an object:

| Object | Motion |
|---|---|
| `{ "type": "spring", "stiffness": 140, "damping": 14, "mass": 1 }` | Physical spring: overshoots and settles. Lower damping = more bounce. |
| `{ "type": "bezier", "x1": 0.2, "y1": 0, "x2": 0, "y2": 1 }` | Custom curve (CSS cubic-bezier numbers). |
| `{ "type": "steps", "steps": 6 }` | Jumps in equal steps. |
| `{ "type": "irregular", "steps": 10, "randomness": 1, "seed": 1 }` | Uneven hand-made steps; the same seed gives the same result. |
| `{ "type": "hold" }` | Stays at the previous value, then jumps at this keyframe. |

**Stagger tracks** (split text only). Add `"stagger": ms` to a track on a `text` element with `split` set. Each word, character or line plays the same keyframes, each starting `stagger` ms after the one before. Properties: `x y scale rotate opacity blur color`. Here `x` and `y` are **offsets from the unit's own place** (0 = in place). The last unit must finish before the video ends.

## 4. Rules for writing a spec

1. Output JSON data only. No code, no comments, no trailing commas.
2. Keep every element inside the frame while it is visible. Keep text 5% of the frame away from the edges.
3. Something must be visible in the first 300 ms. Do not open on an empty frame. With a storyboard, the hook is on screen within 1 s, by its `hookMs`.
4. An element that appears later starts with an `opacity` track at 0, then fades or moves in. An element that leaves gets a track that takes it out.
5. Two texts must not overlap while both are visible. Separate them in space or in time.
6. Text must be readable: body text at least 28 px on a 1280 × 720 frame, strong contrast with what is behind it, on screen at least 1.5 s plus 0.3 s per word once it has landed.
7. Motion: 300 to 700 ms for an entrance, 200 to 400 ms for an exit. Use `out...` eases for entrances, `in...` for exits, `inOut...` for moves between two places. Use a spring or `outBack` for emphasis, not for everything.
8. Give each moment one main motion. Stagger related items by 80 to 150 ms.
9. End on a still frame: nothing moves in the storyboard's final hold (`holdMs`, 0.8 to 1.2 s), but the last shot moves until then; without one, nothing moves in the last 500 ms.
10. Use the frame size the user asks for. Default 1280 × 720 at 30 fps. Vertical video: 720 × 1280.
11. Narration: about 2.5 words per second. Each line must end before the next one starts, and the last before the video ends. Match each line's `t` to what is on screen then.
12. Ids are short, lowercase words that describe the element (`headline`, `step2-icon`). The artist sees them in the timeline.
13. Use only image, video and model paths that a tool returned. Never a web address.

## 5. Tools

Each tool describes itself. Use `mograph_set_spec` for a first version or a big change, and `mograph_patch_spec` for the rest: `ops: [{ "op": "replace", "path": "/tracks/2/keyframes/1/t", "value": 1400 }]`; `path` can name an element by id.

**Changing a text's words** ("change the title to …"): replace only that element's `text`: `{ "op": "replace", "path": "/elements/<id>/text", "value": "New words" }`, with the id of the text showing those words (not `meta.title`). Its style, props and tracks stay. A `chars` value or keyframe holding the old length: set it to the new one too. A much longer text may need a `width` or a smaller `fontSize`; with a `stagger`, more units take longer.

## 6. The fix-pass loop

Each time a spec is saved, the app renders it and returns a **render check**: elements never visible or outside the frame, text cut off, texts that overlap, and "nothing moves". It also compares the video with the approved storyboard: shot folders and timing, length, hook, final hold, and edits to shots an approved change does not list. If you can see images, screenshots at 20%, 50%, 80% and 100% of the video come with it.

1. If the spec is **invalid** it is not saved. Fix every error it lists and send it again. This does not use a fix pass.
2. If the render check lists problems, fix them. Prefer `mograph_patch_spec` with the smallest change.
3. If the check passes, compare the result with the request. With screenshots, look at them: is the layout right, is anything missing, is text readable? Without screenshots, re-read the request against the spec. Fix a real mismatch; do not polish.
4. You have **at most 3 fix passes** per request. The app counts them and refuses further writes. A saved spec after the first one is a fix pass.
5. When the check passes and the result matches the request, stop and reply. If passes run out with problems left, stop and list them under **Still wrong**.
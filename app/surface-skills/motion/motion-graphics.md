---
kind: sequential
namespace: motion
triggers: make a motion graphic, make a promo video, make a social clip, logo reveal, title sequence, plan a video from a brief, check a video before export
---
The order of work for an original motion-graphics video (promo, launch, title, social clip): settle the brief, storyboard, build to numbers, review, report.

# Motion graphics: from brief to finished video

The mograph skill holds the spec, tools and rules; nothing here overrides them. For a demo of real software, also follow its `references/demo-video.md`: real pixels only.

## 1. Settle the brief

The request is usually the brief. Check that it settles each point:

| Point | When it is missing |
|---|---|
| Goal: what the viewer knows or feels at the end | Take it from the request. |
| Length | Each shot's reveal, reading time and exit; the final hold is the end of the last shot. |
| Frame shape | 1280 × 720 at 30 fps. 9:16 is 720 × 1280, 1:1 is 720 × 720. |
| Facts and assets: names, figures, claims, logos, screenshots | Never make one up. |
| Sound | Silent, or `narration` lines when the user wants a voice. |
| Style | Pick one that suits the goal; write it as numbers (section 3). |

- Ask one question, only for a point that is missing and has no default: usually a fact the video must state. Then wait.
- A full script (shots with times, the words, a style) is complete. Build it; do not question it.
- A script that calls for a photo is the order to make it, as the mograph skill says.
- The spec holds no music. For music added later, a beat is 60000 ÷ BPM ms.

## 2. Storyboard

Propose it with `mograph_propose_storyboard` as the mograph skill's `references/storyboard.md` describes (`read_skill`, name `mograph`), then wait for the Approve button. This skill adds four things:

- `style`: the look as numbers in one line, e.g. `bg #101418, text #f4f1ea, accent #e8a33d; title 84 px 800, body 32 px; in 500 ms outCubic, out 350 ms inCubic; stagger 100 ms; margin 64 px`.
- One read per shot; the shot lasts as long as its read needs. Motion can be quick; meaning takes time.
- The hook by 1 s (`hookMs` ≤ 1000) and a still final hold of 0.8-1.2 s (`holdMs`).
- With narration, start each shot where its line starts. With a known tempo, put shot boundaries on beats, not on every one.

## 3. Build to numbers

Write the look as numbers, never adjectives alone: hex colors (a background, a text color, one accent), sizes and margins in px, durations in ms (tracks) or s (gsap block), eases by name or bezier numbers, stagger. Same numbers in every shot.

| Motion | Track ease | gsap ease | Time |
|---|---|---|---|
| Entrance | `outCubic` | `power2.out` | 300-700 ms |
| Exit | `inCubic` | `power2.in` | 65-75% of its entrance, 200-400 ms: 500 in, 350 out |
| Move on screen | `inOutCubic` | `power2.inOut` | 400-800 ms |
| Loop or drift | `inOutSine` | `sine.inOut` | the whole shot |
| The one emphasis of a moment | `outBack`, or a spring | `back.out(1.7)` | 400-600 ms |

Three layers in each shot:

- **Primary**: the shot's read. It moves first, on its own.
- **Secondary**: what supports the read, staggered 80-150 ms, once the primary has landed.
- **Ambient**: slow and low in contrast: a `particles` preset at low density, a slow push on the backdrop (`scale` 1 to 1.04, `inOutSine`, ended before the final hold), grain from the `post` block in 3D. Not a decorative gradient.

Reading time, not a UI cap, sets the stagger budget: a staggered list may run past 500 ms if its last item still gets its reading time before the shot ends.

One shot in the gsap block (the cards rest at `y` 420 and rise 30 px into it: on a whole element `y` is its place, not an offset; they leave in 70% of their entrance time), then its ambient layer:

```json
{
  "gsap": {
    "labels": { "next": 3.2 },
    "defaults": { "duration": 0.5, "ease": "power2.out" },
    "tweens": [
      { "target": "title", "split": "words", "from": { "opacity": 0, "y": 40 }, "stagger": 0.1, "position": 0.1 },
      { "target": ["card1", "card2", "card3"], "from": { "opacity": 0, "y": 450 }, "stagger": 0.12, "position": ">" },
      { "target": ["card1", "card2", "card3"], "to": { "opacity": 0 }, "duration": 0.35, "ease": "power2.in", "position": "next-=0.35" }
    ]
  }
}
```

```json
{ "id": "dust", "type": "particles", "preset": "dust", "density": 0.5, "speed": 0.5, "seed": 4, "props": { "opacity": 0.4 } }
```

Frame and type:

- Margins: 5% of the frame (64 × 36 px on 1280 × 720). Vertical: keep every read in the middle 80% of the height (y 128-1152 of 1280); phone apps cover the edges.
- Fonts are the system's: leave `fontFamily` out or give a plain list (`"Georgia, serif"`). A brand font cannot load; name the nearest list in the style.
- The app draws each frame from its time alone. Never ask for random values; give a `seed` where a field takes one (particles, `irregular` eases).

## 4. Avoid

Leave these out unless the user asks for one by name:

| Avoid | Why | Do instead |
|---|---|---|
| Particle bursts, confetti explosions | They pull the eye off the read. | One `lottie:checkmark` or `lottie:sparkle` accent. |
| Lens flares | A fake camera flaw over the text. | Light the subject; in 3D, a mesh `glow` with `post`. |
| Neon glow | Soft edges, weak contrast on a phone. | Solid text in one accent hex on a dark ground. |
| RGB split, chromatic aberration | Edges of text look broken. | A clean cut, or a move. |
| Glitch effects | Frames nobody can read. | A hard cut on a beat. |
| Decorative gradients | They fight the text and band in compressed video. | A flat background hex; depth from a slow push or a dark shape behind text. |
| Bouncy or elastic eases on every move | Tiring, and they delay the read. | Out-eases; overshoot for one emphasis per moment. |
| Words that restate the picture | Reading time spent on nothing new. | Say what the picture cannot: a figure, a name, a reason. |

## 5. Review before you reply

Each saved spec returns a render check, with screenshots at 20, 50, 80 and 100% if you can see images. `mograph_render_check` runs it again without saving. Check, with those and the spec's times:

- Text that overlaps or is cut off.
- Reading time: each text stays 1.5 s plus 300 ms for each word once it has landed.
- Dead time: over 1 s where nothing new can be read and only the ambient layer moves.
- A black or empty frame, at 0 ms or between shots.
- Legibility at phone size: body text 28 px or more when the short side is 720 px, with strong contrast.
- The hook on screen by 1 s.
- Motion in the final hold: only an ambient particle layer may move.

Repair each finding in the fix passes (at most 3), smallest patch first.

## 6. Report

Use the mograph reply (Approach, Tools, What it shows, Length, Still wrong, next step) and add:

- **Style:** the numbers used: colors, type sizes, entrance and exit times and eases, stagger.
- **Weakest moments:** two, each with its time, what is weak, and the change that would fix it.

If the build departs from the approved storyboard, say where and why.

Written for Cascade after ideas in awesomeclaude.ai's motion-graphics skill; not copied.

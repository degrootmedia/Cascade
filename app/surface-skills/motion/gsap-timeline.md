---
kind: utility
namespace: motion
triggers: sequence the animation, animation order, gsap timeline, position parameter, timeline labels, overlap the animations, retime a shot, stagger timing
---
Time the gsap block of a video: positions, a label per shot, defaults, overlaps, when a staggered tween ends, ending before the final hold, retiming a shot.

# GSAP timeline: sequencing a video

## In Cascade

The spec's `gsap` block is one GSAP timeline: the app builds it, keeps it paused and sets it to each frame's time. You write its `labels`, `defaults`, `eases` and `tweens` as JSON. Tween fields and plugins: the mograph skill's `references/animation-tools.md`, section 2.

- Times in the block are **seconds**. Tracks, folder `in`/`out`, storyboard times and Lottie `start` are milliseconds: a shot at 3000 ms gets the label `3`.
- The block has no length of its own; the video's is `meta.durationMs`.
- Nothing random (no `stagger.from: "random"`): every frame is a function of time.

Not in a spec (the app owns the timeline):

| GSAP | Here |
|---|---|
| Nesting timelines | One timeline only. A label per shot does a child timeline's job. |
| Timeline `repeat`, `yoyo`, `paused`, `onComplete` | Not available. `repeat` and `yoyo` exist on one tween. |
| Playback: `play`, `reverse`, `seek`, `progress` | Not available: the app sets every frame's time. |

## Position: when a tween starts

| `position` | Starts at |
|---|---|
| `2.5` | 2.5 s from the start of the video. |
| left out | the end of everything so far: the latest end of the tweens above it. |
| `"+=0.5"`, `"-=0.2"` | 0.5 s after, or 0.2 s before, that latest end. |
| `">"`, `">0.3"`, `">-0.2"` | the end of the tween just above it, 0.3 s after it, or 0.2 s before it. |
| `"<"`, `"<0.1"` | the start of the tween above (they run together), or 0.1 s after it. |
| `"route"`, `"route+=0.3"`, `"route-=0.35"` | at the label `route`, 0.3 s after it, or 0.35 s before it. |

- "Above" is the entry before it in `tweens`, so array order matters. Its end includes its stagger and repeats.
- After a short tween placed beside a longer one, `">"` follows the short one and "left out" the longer.
- A start before 0 s, or an end after the video, is rejected; the error names the tween and its times.

## When a tween ends

**end = start + duration + each × (n − 1)**, where n is the number of targets or split units.

- `"stagger": { "amount": 0.6 }`: end = start + duration + 0.6.
- With `repeat`: end = start + (duration + each × (n − 1)) × (repeat + 1). `yoyo` does not change it.
- n for split text: `chars` counts letters, not spaces ("LINE 7" is 5); `words` counts words; `lines` counts the line breaks you typed (`\n`), plus one.
- The tool result after each write gives the last end ("the last ends at 8000 ms").

## Labels: one per shot

- `labels` are fixed seconds, never relative: `{ "hook": 0, "route": 3, "close": 7 }`.
- Storyboard shot ids are valid label names, so a shot, its folder and its label share one name.
- With a storyboard: one label per shot, named by the shot id, at the shot's `startMs` / 1000. Start the first tween of each shot at its label (or `"route+=0.2"`) and chain the rest of the shot with `">"`, `">-0.2"` or `"<0.1"`. Never start a shot with a left-out position or `"+="`: it would hang on the shot before.
- Put a shot's exits at the next shot's label minus their duration (`"route-=0.35"`). They finish on the cut and move with it. A shot's folder shows its objects only up to its `out`: an exit meant to overlap the next shot needs the folder's `out` that much later (at most 0.5 s).
- The storyboard itself (shots, hook, hold, approval) is in the mograph skill: `read_skill` with `name: "mograph"` and `file: "references/storyboard.md"`.

## Retiming a shot

A new time or length for a shot is a storyboard change: propose it first (storyboard.md). Once it is approved:

1. Set each moved shot's label to its new `startMs` / 1000 with `mograph_patch_spec`: `{ "op": "replace", "path": "/gsap/labels/route", "value": 3.5 }`. Shots are back to back: when one gets longer, every later label moves as much.
2. Tweens at a label, or chained after one, move with it, and so does the exit of the shot before.
3. Move the milliseconds by hand: folder `in`/`out`, track keyframes and Lottie `start` in the moved shots, and `meta.durationMs`.
4. Check that each shot's last tween still ends by the next label, apart from an exit you meant to overlap (its folder's `out` must then be after the cut by as much, at most 0.5 s).

## Defaults

`defaults` takes `duration` and `ease` only; a tween's own value wins. Without defaults: 0.5 s and `power1.out`.

- Set the entrance most tweens share, such as `{ "duration": 0.5, "ease": "power2.out" }`. Give exits (`power2.in`, shorter) and moves (`power2.inOut`) their own.
- `defaults.ease` may name a `custom` curve from `eases`. A `wiggle` never goes in defaults.

## Sequencing and overlaps

There is no `delay`: place every step with `position`, and overlap steps so the motion flows.

| Pattern | Position | For |
|---|---|---|
| Chain | `">"` | Steps read one by one. |
| Overlap | `">-0.2"` | The next arrives while the one before settles. The usual choice. |
| Cascade | `"<0.1"` | Related items 0.08 to 0.15 s apart (or one tween: an array of ids with `stagger`). |
| Together | `"<"` | Two parts of one motion. |
| Beat | `">0.4"` | A pause to read before the next step. |

Overlap different elements, never two tweens on one property of one element.

## Video timing on the timeline

| Layer or move | Duration (s) | Ease | Position |
|---|---|---|---|
| Primary: the read of the shot | 0.3 to 0.7 | `power2.out`, `power3.out`, `expo.out` | The label, up to 0.3 s after. |
| Secondary, staggered | 0.4 to 0.5, stagger 0.08 to 0.15 | `power2.out` | `">-0.2"`, `"<0.15"` |
| Move between two places | 0.6 to 1.2 | `power2.inOut`, `sine.inOut` | `">"` |
| Emphasis, once per moment | 0.3 to 0.5 | `back.out(1.7)` | `">-0.1"` |
| Exit | 0.2 to 0.4, about 70% of its entrance | `power2.in` | The next label minus its duration. |
| Ambient: a slow push on a backdrop | Most of the shot | `sine.inOut` when it stops on screen; `none` only if still going at the cut | The label. |
| A loop | 1 to 3 per run | `sine.inOut`, `yoyo: true` | Ends before the final hold. |

- One main motion per moment: overlap secondary items with the primary, never two primaries.
- Reading time, not a stagger limit, sets the budget: once a text has landed, it stays at least 1.5 s + 0.3 s per word before its exit. A 6-word line needs 3.3 s.

## End before the final hold

- Every tween, with its stagger and repeats, ends 0.5 s before the end of the video. With a storyboard it ends before the final hold: last end ≤ (durationMs − holdMs) / 1000.
- Until the hold, something of the last shot keeps moving: a slow push that ends as the hold begins. The video may stand still for 1.2 s at most, or the render check refuses it.
- Ambient particles may keep drifting in the hold; tweens may not.

## A 3-shot example

Storyboard: `hook` 0 to 3500 ms, `route` 3500 to 7000, `close` 7000 to 10500, hold 1000 ms; the video is 10.5 s. Elements: `title` (text, 3 words), `rule` (rect), `map` (image), `line` (path shape), `pin` (ellipse), `cta` (text, 3 words), `logo` (image).

```json
{
  "gsap": {
    "labels": { "hook": 0, "route": 3.5, "close": 7 },
    "defaults": { "duration": 0.5, "ease": "power2.out" },
    "tweens": [
      { "target": "title", "split": "words", "from": { "opacity": 0, "y": 40 }, "stagger": 0.12, "position": "hook" },
      { "target": "rule", "from": { "scaleX": 0 }, "duration": 0.4, "position": ">-0.2" },
      { "target": ["title", "rule"], "to": { "opacity": 0 }, "duration": 0.35, "ease": "power2.in", "position": "route-=0.35" },
      { "target": "map", "from": { "opacity": 0, "scale": 1.08 }, "duration": 0.6, "position": "route" },
      { "target": "line", "from": { "drawSVG": "0%" }, "duration": 2, "ease": "power2.inOut", "position": "<0.2" },
      { "target": "pin", "from": { "opacity": 0, "scale": 0 }, "duration": 0.4, "ease": "back.out(1.7)", "position": ">-0.1" },
      { "target": ["map", "line", "pin"], "to": { "opacity": 0 }, "duration": 0.4, "ease": "power2.in", "position": "close-=0.4" },
      { "target": "cta", "split": "words", "from": { "opacity": 0, "y": 30 }, "stagger": 0.1, "position": "close+=0.2" },
      { "target": "logo", "from": { "opacity": 0 }, "position": "<0.3" },
      { "target": ["cta", "logo"], "to": { "scale": 1.03 }, "duration": 2.5, "ease": "sine.inOut", "position": "close" }
    ]
  }
}
```

| # | Tween | Position | Start | End |
|---|---|---|---|---|
| 0 | title words in | `"hook"` | 0 | 0.74 (0.5 + 0.12 × 2) |
| 1 | rule grows | `">-0.2"` | 0.54 | 0.94 |
| 2 | title and rule out | `"route-=0.35"` | 3.15 | 3.5 |
| 3 | map in | `"route"` | 3.5 | 4.1 |
| 4 | line draws on | `"<0.2"` | 3.7 | 5.7 |
| 5 | pin, the emphasis | `">-0.1"` | 5.6 | 6.0 |
| 6 | map, line, pin out | `"close-=0.4"` | 6.6 | 7.0 |
| 7 | cta words in | `"close+=0.2"` | 7.2 | 7.9 (0.5 + 0.1 × 2) |
| 8 | logo in | `"<0.3"` | 7.5 | 8.0 |
| 9 | cta and logo push in slowly | `"close"` | 7.0 | 9.5 |

The last tween, the slow push, ends at 9.5 s, as the hold begins: the video stands still for the hold's 1 s only. The title has landed at 0.74 s and starts to leave at 3.15 s: 2.41 s, and its 3 words need 2.4 s. The cta lands at 7.9 s and stays to the end, 2.6 s. To make `hook` 0.5 s longer after an approved change: `route` 4, `close` 7.5, the folders' `in`/`out` 500 ms later, `durationMs` 11000. Tweens 2 to 9 move with their labels.

Adapted for Cascade from greensock/gsap-skills, skills/gsap-timeline (MIT, (c) 2026 GreenSock, commit aed9cfd3277740755f6bfc1155c7aa645403b760); licence text in motion/_NOTICES.md.

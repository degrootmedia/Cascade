---
kind: advisory
namespace: motion
triggers: plan the motion of a video, choose easing, timing and easing, motion personality, brand motion, make it feel premium, make it feel playful, stagger timing, the motion feels robotic, the animation feels cheap
---
Use to plan how a video moves: durations, eases, stagger, a motion personality and choreography as numbers, and to fix motion that feels robotic, slow, flat or busy.

# Motion design for video

This skill decides how things move. The mograph skill (SKILL.md, `references/animation-tools.md`) says how to write it; its rules win where they differ. Tracks use milliseconds and track eases (`outCubic`). The `gsap` block uses seconds and GSAP eases (`power2.out`). The tables give both.

## 1. When to use it

Ask in order, for the video and each shot:

1. Does the moment carry information (a label, a number, a step)? Use the durations (section 6) and the reading time (section 8).
2. Must the video feel like a brand or a mood? Pick a personality (section 4).
3. Does it tell a story or steer the eye? Use the four acts (section 3) and choreography (section 8).
4. Are three or more things on screen? Use the 1/3 rules and stagger (section 8).

## 2. Eight steps before the first track

1. **Feeling:** what should the viewer feel? Calm, joy, urgency, elegance (section 9).
2. **Personality:** one for the whole video (section 4).
3. **Property:** the one that carries the meaning (section 5).
4. **Duration:** by moment, distance and weight (section 6).
5. **Ease:** by direction (section 7).
6. **Hero:** the one thing each moment is about (section 8).
7. **Layers:** secondary and ambient motion (section 3).
8. **Checks:** the 1/3 rules, reading time, a still final hold (sections 8 and 10).

Write the result as numbers in the storyboard's `style` (the storyboard step: `read_skill` with `name: "mograph"`, `file: "references/storyboard.md"`):

> Corporate. Background #0d1117, text #f0f6fc, accent #2f81f7. Titles 72 px weight 700, body 32 px. Entrances 420 ms, bezier 0.2,0,0,1. Exits 300 ms inCubic. Stagger 100 ms. Emphasis: a 3% settle curve, one per shot; one outBack, for the result only.

Never adjectives alone ("smooth", "modern").

## 3. Three pillars, three layers, four acts

| Pillar | Question | Decides |
|---|---|---|
| Feeling | What should the viewer feel? | Ease, duration, size of the move |
| Story | What is the small story of this shot? | Set-up, action, resolution |
| Craft | Does it look physical? | Arcs, follow-through, weight |

**Three layers.** A shot with one layer looks flat.

| Layer | What | Size | Timing |
|---|---|---|---|
| Primary | The read of the shot: the title, the number, the product | 100% | first, or biggest |
| Secondary | Labels, icons, an underline; staggered | 30-50% | 50-100 ms later, another ease |
| Ambient | Slow, low-contrast atmosphere: a `particles` preset, a slow push on a backdrop, grain (`post`, 3D only) | 10-20% | continuous, never asks for attention |

Ambient is never a decorative gradient. In the final hold only particles and a looping Lottie move: a push on a backdrop ends before it.

```json
[
  { "target": "photo", "to": { "scale": 1.06 }, "duration": 6, "ease": "sine.inOut", "position": 0 },
  { "target": "orb", "to": { "y": 288 }, "duration": 2, "ease": "sine.inOut", "repeat": 3, "yoyo": true, "position": 0 }
]
```

`x` and `y` are stage positions, not offsets (here the orb sits at y 300). The push stops on screen, so it eases in and out; `none` only for motion still going at the cut. With `yoyo`, an odd `repeat` ends where it began. Float: `y` ±5-15 px per 3-5 s. Breathe: `scale` 0.98-1.02 per 2-4 s. Give floating things different periods (3.5, 4, 5.5 s).

**Four acts.** The whole video, and each beat in it, has the same shape:

| Act | Share | 5 s | 15 s | 30 s | What happens |
|---|---|---|---|---|---|
| Set-up | 10-20% | 0.5-1 s | 1.5-3 s | 3-6 s | Visible in 300 ms, the hook read by 1 s, then context |
| Action | 30-50% | 1.5-2.5 s | 4.5-7.5 s | 9-15 s | The main motion: the point of the video |
| Reaction | 10-20% | 0.5-1 s | 1.5-3 s | 3-6 s | Things answer it: proof, details |
| Resolution | 20-30% | 1-1.5 s | 3-4.5 s | 6-9 s | Things settle; the end card; the still hold (0.8-1.2 s) |

The acts are shares of the story, not shots: every shot still lasts its reveal, reading time and exit (section 8). Under about 10 s, merge acts into one or two shots; in longer videos an act may take one shot or more. Beats overlap (fluid), follow each other (clear) or run together (parallel). A longer piece is a build-up (low, rising, peak, settle), a cycle (out, peak, back) or an impact (a sudden action, a ripple, a slow settle).

**Craft.** Classic animation principles, in video numbers:

| Principle | In a video |
|---|---|
| Anticipation | 10-20% of the move the other way first, 100-200 ms (a card dips 8 px, then rises). Playful, Energetic; not on small moves. |
| Squash and stretch | On impact `scaleX` 1.2, `scaleY` 0.8 for 2-4 frames (67-133 ms), back in 4-8. Playful, Energetic. |
| Follow-through | Parts attached to the hero (its label, its icon) stop 50-150 ms after it, with a softer ease. |
| Arcs | 10-20 px sideways at the middle of a move (5 px Corporate, 20 px Playful): `x` and `y` tracks with the same times and different eases (`inOutSine`, `outCubic`), or `motionPath`. |
| Settle | 100-200 ms of stillness after a move, before the next. |

## 4. Personality

Pick ONE for the video. About 90% of the motion follows it; one moment may borrow (a Corporate video can give its result one Playful pop).

| | Corporate | Premium | Playful | Energetic |
|---|---|---|---|---|
| Brief says | clean, professional, business | elegant, minimal, luxury | fun, friendly, cute | bold, dynamic, exciting |
| Quick: exits, emphasis | 300 ms | 400 ms | 250 ms | 200 ms |
| Standard: entrances | 420 ms | 600 ms | 350 ms | 300 ms |
| Slow: moves on screen | 650 ms | 1000 ms | 600 ms | 500 ms |
| Signature ease | bezier 0.2,0,0,1 | in: bezier 0,0,0.2,1; moves: 0.4,0,0.2,1 | `outQuart` / `power3.out` | `outExpo` / `expo.out` |
| Overshoot, emphasis only | 0-3% | none | 10-15% | 15-20% |
| Paths | straight, small arcs | smooth curves, slow parallax | arcs | diagonals, from the frame edge |
| Entrance pattern | 20-30 px from the left of its own place + fade | fade + `scale` 0.98 → 1 + 15-25 px rise | 30-50 px up from below | 40-80 px snap from an edge |
| Squash and stretch | no | never | on impacts | on impacts |

If the brief names none: Corporate for software and data, Playful for illustration. Quick is about 70% of Standard: the exit length.

**Brand motion identity.** Fix three constants: a signature ease for about 80% of the motion, a palette of three durations (one column above), and one entrance pattern. In the gsap block they go in `eases` and `defaults` (the example in section 8). In tracks, put the same bezier on each entrance keyframe:

```json
{ "target": "headline", "property": "x", "keyframes": [ { "t": 100, "value": 116 }, { "t": 520, "value": 140, "ease": { "type": "bezier", "x1": 0.2, "y1": 0, "x2": 0, "y2": 1 } } ] }
```

Mistakes: Playful over 25% overshoot, or a bounce on a short move, looks broken. Premium so subtle it is invisible, or so slow it is waiting. Corporate with one motion everywhere is dull. Energetic at maximum everywhere: nothing stands out.

## 5. Which property

| Goal | Main property | Add | Avoid |
|---|---|---|---|
| Entrance | `y` or `x` | `opacity` | `rotate` |
| Exit | `y` or `x` | `opacity` | scaling up |
| Emphasis on something on screen | `scale` 1 → 1.05-1.1 → 1 | `color` or `fill` | moving it |
| A step completes | a check drawing on (`lottie:checkmark`, icon `draw`) | a scale pop, a change to green | a particle burst |
| Progress, a value growing | `scaleX` with `origin` left, a bar's `width`, `draw` | `color` | `opacity` alone |
| Travel | `x`, `y` on an arc, or `motionPath` | `rotate` (`autoRotate`) | a straight line across the frame |
| Depth | `scale`, layers at different speeds | `blur` on the far layer | |
| A change of state | `color`, `fill` | `scale` | |

- One property is direct, two is polished, three or more is busy.
- Direction: up is growth, down settling, right forward, left back, toward the center focus.

## 6. How long

At the Corporate feel; scale by the personality's palette. Frames at 30 fps in brackets.

| Moment | In | Out | Notes |
|---|---|---|---|
| Small label or badge pop | 300-400 ms (9-12) | 200-280 ms | |
| Icon or underline drawing on | 400-700 ms (12-21) | 250-400 ms | `draw` or `drawSVG`; `lottie:underline` takes 1.2 s |
| Panel, photo or card | 400-600 ms (12-18) | 300-400 ms | a 20-40 px move + fade |
| Lower third | 500-700 ms (15-21) | 350-400 ms | stays its reading time |
| Full-frame title card | 0.8-1.5 s in all (24-45) | 300-400 ms | units of 400-600 ms, staggered |
| Title or logo reveal | 1-1.5 s in all (30-45) | none when it ends the video | parts of 300-700 ms; the last may take the one overshoot |
| Shot transition | a cut; crossfade 300-500 ms (9-15); push 500-700 ms (15-21) | | `inOut` eases; exit and next entrance overlap 100-150 ms, folders allowing (below) |
| End card | 500-700 ms (15-21) | none | then the still hold, 0.8-1.2 s |
| Ambient loop | 2-20 s per cycle | | `inOutSine` / `sine.inOut` |

Most transitions are cuts; an entrance starts near where the last exit left. With a storyboard each shot's objects are in its folder, shown only from the folder's `in` to its `out`: an exit finishes on the cut, an entrance starts at it. For a crossfade or an overlap, end the outgoing folder after the cut by the overlap (the render check allows 0.5 s), or leave the overlapping pieces unfiled.

**Distance.** On a 1280 px frame (on 1920 px, multiply the distances by 1.5):

| Distance | 50 px | 100 px | 200 px | 300 px | 400 px | across the frame |
|---|---|---|---|---|---|---|
| Duration × | 0.8 | 1.0 | 1.3 | 1.5 | 1.6 | 1.8-2.0 |

**Weight.**

| Weight | Examples | Duration | Overshoot |
|---|---|---|---|
| Heavy | full-frame panels, photos, title cards | 500-700 ms | none |
| Medium | cards, lower thirds | 400-500 ms | 0-5% |
| Light | labels, badges, icons | 300-400 ms | 5-10%, only as the emphasis |

Material too: rigid ×1.2, no overshoot; paper ×1.0, 3-5%; liquid ×1.5, 5%; smoke ×2.0, none; rubber ×0.8, 15-25% (Playful).

**Exits are shorter.** An exit takes 65-75% of its entrance: 400 ms in, 280 ms out.

## 7. Which ease

| Direction | Track | gsap |
|---|---|---|
| Entrance: fast start, soft landing | `outCubic`, `outQuart`, `outExpo` | `power2.out`, `power3.out`, `expo.out` |
| Exit: soft start, fast leave | `inCubic`, `inQuart` | `power2.in`, `power3.in` |
| A move between two places on screen | `inOutCubic`, `inOutQuart` | `power2.inOut`, `power3.inOut` |
| Loop, breathing, floating | `inOutSine` | `sine.inOut` |
| Constant motion still going at the cut (a steady turn, a pan the cut interrupts) | `linear` | `none` |
| A slow push that stops on screen (any push in the last shot) | `inOutSine`, `outSine` | `sine.inOut`, `power1.out` |
| Emphasis, one per moment | `outBack` (about 10%), a spring | `back.out(1.7)` (10%), `back.out(1.2)` (5%) |

Track names match GSAP names: Quad is `power1`, Cubic `power2`, Quart `power3`, Quint `power4`.

**Named curves.** Each is four Bezier numbers. In a track: `{ "type": "bezier", "x1": 0.2, "y1": 0, "x2": 0, "y2": 1 }`. In the gsap block: name it in `eases` as `{ "custom": "0.2,0,0,1" }` and use the name as the `ease`.

| Curve | x1, y1, x2, y2 | Use |
|---|---|---|
| Standard | 0.2, 0, 0, 1 | Corporate signature; decisive entrances |
| Emphasized | 0.05, 0.7, 0.1, 1 | a hero entrance: quick start, long landing |
| Decelerate | 0, 0, 0.2, 1 | Premium entrances |
| Accelerate | 0.3, 0, 1, 1 | exits |
| Gentle | 0.4, 0, 0.2, 1 | Premium moves, slow drifts |
| Back settle | 0.175, 0.885, 0.32, 1.275 | one emphasis, about 9% overshoot |

**Springs** (tracks only, `mass` 1; lower `damping`, more bounce):

| Feel | `stiffness`, `damping` | Overshoot |
|---|---|---|
| Firm | 400, 30 | about 3% |
| Standard | 140, 14 | about 10% |
| Bouncy, one playful hit | 180, 14 | about 15% |
| Gentle | 120, 22 | none |

The gsap block has no spring: use `back.out(…)` or a settle curve of your own. A wiggle shakes a bell and comes back:

```json
{ "gsap": {
  "eases": { "settle": { "custom": "M0,0 C0.3,0 0.4,1.12 0.6,1.04 0.75,0.98 0.85,1 1,1" }, "shake": { "wiggle": { "wiggles": 5, "type": "easeOut" } } },
  "tweens": [
    { "target": "badge", "from": { "scale": 0.6 }, "duration": 0.5, "ease": "settle", "position": 1 },
    { "target": "badge", "from": { "opacity": 0 }, "duration": 0.25, "ease": "power2.out", "position": "<" },
    { "target": "bell", "to": { "rotate": 10 }, "duration": 0.8, "ease": "shake", "position": 2 }
  ] } }
```

- A wiggle goes in `to` only, not in `defaults` or a `flip`; each wiggle needs 4 frames (5 wiggles: 0.67 s at 30 fps).
- No custom bounce: for a drop that lands, `outBounce` / `bounce.out`, once. `outElastic` / `elastic.out(1, 0.3)`: one playful hit at most.

## 8. Choreography

**Lead with the hero.** The hero of a moment gets the biggest move and the strongest ease. It comes first, or 100-200 ms after the supporting pieces set the stage. The rest is smaller. One action per beat: dim the rest to 40-60% `opacity`, or use a `highlight` in `spotlight` mode.

**One direction.** Everything in a moment enters from the same side or point; mixed directions read as chaos. Point the eye at what comes next: a move, `lottie:arrow`, a cursor.

**Counter-motion and depth.** The backdrop may drift against the hero at 20-30% of its speed. Layers move different amounts in the same time: foreground 1.0×, middle 0.5×, background 0.2×. Things that answer one event start within 50 ms of each other.

**The 1/3 rules.** No move travels more than 1/3 of the frame (430 px on 1280) in one unbroken line: break it with an arc, a turn or a change of speed. A staggered group (list items, cards, the words of a line) counts as one move. With three or more separate moves in a moment, never start them all at once: the third starts as the first settles. Ambient motion does not count.

**Stagger.** In a video, reading time sets the budget, not a fixed total.

| Units | Gap | gsap `stagger` |
|---|---|---|
| Letters of a short title | 30-60 ms | 0.03-0.06 |
| Words of a line | 80-150 ms | 0.08-0.15 |
| Lines of a paragraph | 100-150 ms | 0.10-0.15 |
| Cards, icons, list items | 80-150 ms | 0.08-0.15 |

- A reveal ends at its start + gap × (count − 1) + one unit's duration. Once it has landed, the text needs its reading time (1.5 s plus 0.3 s per word) before it leaves or the shot ends. If that does not fit, shorten the gap or reveal by words, not letters.
- One shared `from` sends every target from the same value, as `x` and `y` are places, not offsets. Share it for `opacity`, `scale` and a `y` they all rest at (a row of cards); a stacked list, each item at its own `y`, gets one tween per item, each from its own rest plus the offset, `"<0.12"` apart.
- Order: reading order for text and lists (`from: "start"`), the center for a hero group, the reverse for exits (`from: "end"`). Never random: every render must look the same.
- One ease family for all units; only the start varies. The last may take the one overshoot.

A 5 s Corporate shot: a 6-word title by words (in by 1.02 s, needs 3.3 s to read), three cards placed at y 400, one pop, the exit at 4.7 s (300 ms, about 70% of 420):

```json
{ "gsap": {
  "eases": { "brand": { "custom": "0.2,0,0,1" } },
  "defaults": { "duration": 0.42, "ease": "brand" },
  "labels": { "cards": 1.1 },
  "tweens": [
    { "target": "title", "split": "words", "from": { "opacity": 0, "y": 30 }, "stagger": 0.1, "position": 0.1 },
    { "target": ["card1", "card2", "card3"], "from": { "opacity": 0, "y": 424 }, "stagger": 0.12, "position": "cards" },
    { "target": "dot", "from": { "scale": 0 }, "duration": 0.5, "ease": "back.out(1.7)", "position": ">" },
    { "target": ["title", "card1", "card2", "card3", "dot"], "to": { "opacity": 0 }, "duration": 0.3, "ease": "power2.in", "position": 4.7 }
  ] } }
```

## 9. Emotion to motion

| Feeling | Path | Track / gsap ease | Duration |
|---|---|---|---|
| Joy | arcs, upward | hero `outBack` / `back.out(1.7)`, the rest `outCubic` / `power2.out` | 350-500 ms |
| Calm | gentle curves | `inOutSine` / `sine.inOut` | 600-1000 ms |
| Confidence | straight, left to right | `outCubic` / `power2.out` | 350-500 ms |
| Urgency | straight, sharp | `outQuart` / `power3.out` | 300-350 ms |
| Surprise | outward from a point | `outExpo` / `expo.out` | 300-450 ms |
| Elegance | long, slow arcs | bezier 0.4, 0, 0.2, 1 | 500-800 ms |
| Weight, sadness | slow, drooping down | `inOutCubic` / `power2.inOut` | 700-1200 ms |
| Tenderness | barely curved | `inOutSine` / `sine.inOut` | 700-1000 ms |
| Curiosity | circles, mixed | `inOutQuad` / `power1.inOut` | 400-600 ms |

Over 700 ms is for moves and drifts; an entrance stays 300-700 ms.

- Paths speak: angular is tense, curved friendly, a spiral whimsical, a diagonal purposeful, outward release, inward focus.
- Color: move TO green for success (do not start green); flash red and settle back for an alert.
- Intensity: small for routine and ambient, medium for most moments, large only for the one peak.

## 10. Quality rules

Never:

1. `linear` for a move that starts or stops on screen. `linear` is only for constant motion past the shot's edges.
2. `opacity` alone for an important change: add 20-40 px of `y` or a `scale` from 0.95.
3. One unbroken move longer than 1/3 of the frame.
4. More than one emphasis (overshoot, spring, wiggle) in a moment.

Always:

1. Three layers: primary in every shot, secondary in most, ambient under the video where it fits.
2. Exits 65-75% of their entrances; directional eases (section 7).
3. One personality from start to end.
4. Readable at full speed: moving things over 40 px, detail over 100 px.
5. A purpose for each motion; still right on the tenth viewing.

What to leave out of a video, and what to do instead, is in `motion:motion-graphics`, section 4. Slow ambient particles, grain and a slow drift are fine.

## 11. Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Robotic | linear eases, straight paths, all in step | directional eases; a 10-20 px arc; starts offset by 50-150 ms |
| Too slow | over the table; `inOut` where `out` works; long anticipation | the table; `out` eases feel faster; less anticipation; a shorter gap |
| Jarring | a big thing under 300 ms; no settle | panels and title cards 500 ms or more; 100-200 ms of settle |
| Flat, cheap | primary only; `opacity` only; one ease everywhere | secondary and ambient layers; a move with the fade; follow-through |
| Busy | too much moving, too far, two heroes | the 1/3 rules; one hero, the rest dimmed; ambient at 10-20% and slower |
| No character | default eases, one duration for all | the personality's signature ease, palette, entrance pattern |
| Inconsistent | one kind of move timed two ways; sides change | one ease and duration per kind of move; one side |
| Text cannot be read | the reveal eats the reading time | the stagger budget (section 8); reveal by words |
| The end feels cut off | motion in the last second | end every move before the 0.8-1.2 s hold |

Adapted for Cascade from LottieFiles motion-design-skill (MIT, commit d77a9fc8cb371cab1ba5420df5bfd232cd14c9bb); licence text in motion/_NOTICES.md.

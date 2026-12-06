# Storyboards

A storyboard is the plan the user approves before anything is built: the shots in order, what each must get across, and when each runs. It is kept with the project, not in the spec, and shown in the Storyboard tab. You propose it with `mograph_propose_storyboard`; only the user's **Approve** button there approves it.

Before you propose, read `motion:motion-graphics` and `motion:motion-design` with `read_skill`: they cover the brief, the style as numbers and the timing. `mograph_propose_storyboard` refuses until both are read.

## Fields

| Field | What it holds |
|---|---|
| `shots` | 1 to 24 shots in order. The first starts at 0, each next one where the one before ends. Each lasts at least 300 ms. |
| `id` | A short lower-case name (a letter, then letters, digits, `-`; up to 24). It becomes the shot's folder in the timeline: keep it while the shot exists. |
| `read` | The one thing the viewer takes from the shot, one line, at most 140 characters. |
| `visual` | What is seen and how it moves, at most 300 characters. |
| `say` | The voice line over the shot, at most 400 characters. |
| `hookMs` | When the hook is readable: 0 to 1000 ms, before the first shot ends. |
| `holdMs` | How long the last frame stays still: 800 to 1200 ms, no longer than the last shot. |
| `style` | The look as numbers, one paragraph of at most 400 characters: hex colors, type sizes in px, durations in ms, ease names. The spec uses the same numbers. |
| `note` | An assumption or a missing fact, at most 300 characters. |

## Planning

- **One read per shot.** Two things to say are two shots.
- **The hook within 1 s:** a claim, a number or a striking picture, readable by `hookMs`.
- **A final hold of 0.8 to 1.2 s:** the last frame stays still to be read. Only a particle layer or a looping lottie may move. Until the hold, something of the last shot keeps moving gently (a slow push or a settle): a still end longer than 1.2 s is refused.
- **Length from reading time, not from the motion.** On-screen text needs at least 1.5 s plus 0.3 s per word once it has landed; a voice line needs its words at about 2.5 words per second. A shot takes the longer of the two, with its text's reveal and exit: a six-word title revealed by words needs about 4.6 s (1 s in, 3.3 s to read, 0.3 s out).
- **The brief's times stand.** Where one cannot pass (a hook after 1 s), change as little as you can and say what in `note`.

After proposing, stop. Reply in a line or two that it waits for the Approve button in the Storyboard tab; a yes in the chat does not approve it.

## Revising

- "Change the storyboard: ...", or any request to change the order, times or words of shots, gets a new revision. Change what was asked and nothing else.
- Keep the id of every shot that stays, even when it moves or changes length: a new id is a removed shot and a new one.
- The user may reorder shots in the tab. Their order stands.
- A change inside one shot (a color, a nudge) needs no new storyboard.

## Building

The app's message "Storyboard approved." starts the build. Build the whole video in one write: `mograph_set_spec` or `mograph_build_explainer` (one scene per shot, `references/explainer.md`); a write per shot would use up the fix passes.

- One folder per shot, named by its id, with the shot's `in`/`out`: `"folders": { "night": { "out": 4600 }, "route": { "in": 4600, "out": 9800 } }`. The first may leave out `in`, the last `out`.
- Each shot's objects carry `"folder": "<id>"`. What runs under every shot (a backdrop, particles) stays unfiled.
- `meta.durationMs` is where the last shot ends.

The render check then compares the video with it: each shot's folder (within 0.5 s of its times), the length, the hook and the final hold.

After "Storyboard change approved.", change only the shots the message lists. Move a moved shot's keyframes, `in`/`out` and folder together; delete a removed one's folder and objects. Leave the others as they are: the render check flags edits to them. Nothing is re-timed for you.

## Avoid

- Two reads in one shot.
- A hook after 1 s.
- Motion in the final hold.
- A shot shorter than its read.
- Ignoring shot times the brief gives.

## Example

```json
{
  "shots": [
    { "id": "night", "startMs": 0, "endMs": 4600, "read": "Line N4 now runs all night", "visual": "Bus headlights sweep a dark street; the title lands.", "say": "Line N4 now runs all night." },
    { "id": "route", "startMs": 4600, "endMs": 9800, "read": "A bus every 15 minutes until 5 am", "visual": "A route draws across a dark map; four stops pop in, 120 ms apart.", "say": "A bus every fifteen minutes, from midnight to five." },
    { "id": "fare", "startMs": 9800, "endMs": 13800, "read": "Same fare as by day", "visual": "The fare, large in the accent color; a clock icon draws on.", "say": "Same fare as by day." },
    { "id": "app", "startMs": 13800, "endMs": 18600, "read": "Plan your ride in the City Bus app", "visual": "Logo and line settle in the center, with a slow push until the hold.", "say": "Plan your ride in the City Bus app." }
  ],
  "hookMs": 600,
  "holdMs": 1000,
  "style": "bg #0b1020, text #f4f1ea, accent #ffb000; title 84 px 800, body 32 px; in 500 ms outCubic, out 350 ms inCubic; stagger 120 ms; margin 64 px",
  "note": "The map is drawn with shapes."
}
```

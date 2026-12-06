# Demo videos from real screenshots

Use this for the `screenshots` and `capture` approaches. The picture of the product is always a real image from the project's assets. You add the camera work, the highlights, the cursor, captions and narration.

## Get the pixels

1. Call `mograph_list_assets`. Each image line gives its path and pixel size, for example `assets/dashboard.png  1920x1080`.
2. If the product is a web page and there is no screenshot of it, call `mograph_capture_url` with the address. Use `width` 1440 and `height` 900 unless the user wants another size. One call per screen you want to show.
3. If the product is an app on the user's computer, ask them to bring it to the front, then call `mograph_capture_screen`.
4. If you cannot get pixels, ask the user for screenshots. Do not draw the interface.
5. Call `mograph_view_asset` on each screenshot you will use. If you can see images, it shows you the screenshot so you can read where the controls are, and tells you how to convert what you see into pixel positions.

## Video, cursor and highlight elements

- **video**: a clip. It is on screen only from `start` (ms, default 0) for `length` ms, so it needs no opacity track to appear or leave. `trim` is how many ms into the file it begins (default 0). `speed` is 0.25 to 4 (default 1). It uses `length` × `speed` ms of the file; after the file's end the last frame holds. `volume` is the clip's own sound, 0 to 1 (default 0: silent).
- **cursor**: `x`, `y` is the tip. Animate `press` 0 → 1 → 0 over about 250 ms for a click (it shows a ring).
- **highlight**: a box over a region. `outline` draws a border (`stroke`, `strokeWidth`); `spotlight` also darkens everything outside by `dim` (0 to 1, default 0.6); `fill` fills with `fill`. By default its line is yellow (`#ffd33d`) and 3 px wide.

## The screen group

Put each screenshot in its own `group` with `"origin": "top left"`. Give the group the screenshot's pixel size. Put the `image` first inside it at `x: 0, y: 0` with no `width` or `height` (its own size). Put highlights and the cursor inside the same group, after the image.

Everything inside the group is then placed in **screenshot pixels**: a button at 1180, 400 in the screenshot is at `x: 1180, y: 400` in the group, whatever the zoom.

Move the camera by animating the group's `x`, `y` and `scale` together, with the same keyframe times and eases.

For a frame W × H, a screenshot w × h and a zoom s:

- **Whole screenshot in view:** `s = min(W / w, H / h)`, `x = (W - w * s) / 2`, `y = (H - h * s) / 2`.
- **Point (cx, cy) of the screenshot at the centre of the frame:** `x = W / 2 - cx * s`, `y = H / 2 - cy * s`.
- **No empty border:** keep `x` between `W - w * s` and 0, and `y` between `H - h * s` and 0. If a value falls outside, use the nearest limit.
- Keep `s` at 2 or below so the screenshot stays sharp. If the frame is larger than the screenshot, do not zoom past 1.5.

## Real recordings

A screen recording in the assets (`assets/recording.mp4  1920x1080  42000 ms, no sound`) is used like a screenshot: put a `video` element in the screen group in place of the `image`, at `x: 0, y: 0` with no `width` or `height`. The zoom, highlight and caption rules are the same.

1. Call `mograph_view_asset` with `timeMs` every few seconds of the recording, to learn what happens when.
2. Choose the parts that show the point. One `video` element per part, with `trim` at the part's first moment and `length` as long as it is shown. The next part's `start` is this part's `start` + `length`.
3. Speed up waiting and typing (`speed` 2 to 4). Keep the moment that matters at `speed` 1.
4. A moment at `f` ms in the file is on screen at `start + (f - trim) / speed` in the video. Place highlights and captions by that time.
5. Do not add a `cursor` element over a recording that already shows one.

## Building blocks

| Want | How |
|---|---|
| Open on the whole screen | Group at the "whole screenshot" values; fade the group's `opacity` 0 → 1 over 400 ms. |
| Zoom to a detail | Tracks on the group's `x`, `y`, `scale` to the "point at centre" values, 700 to 1000 ms, `inOutCubic`. |
| Pan | Same zoom, new `x` and `y`. 600 to 900 ms, `inOutCubic`. |
| Outline a control | `highlight` in the group, `mode: "outline"`, box 6 px larger than the control on each side. `opacity` 0 → 1 in 200 ms. |
| Dim everything else | `highlight` with `mode: "spotlight"`, `dim` 0.55. Fade `opacity` in and out. |
| Click | `cursor` in the group. Move `x`, `y` to the control (500 to 800 ms, `inOutCubic`), then `press` 0 → 1 → 0 over 250 ms. |
| Next screen | A second screen group later in `elements`. Fade its `opacity` 0 → 1 over 300 ms at the cut. |
| Caption | A `text` element outside the groups, so it does not zoom. Put a `shape` rect behind it for contrast. |

Pacing: hold on each detail at least 1.2 s after the camera stops. A click comes after the cursor has rested 150 ms on the control. Captions and narration describe what is on screen at that moment.

## Worked example

Frame 1280 × 720. Screenshot `assets/dashboard.png`, 1920 × 1080. The video opens on the whole dashboard, zooms to the "Export" button at about 1200, 420, clicks it, and ends.

- Whole screenshot: `s = min(1280/1920, 720/1080) = 0.6667`, `x = 0`, `y = 0`.
- Button at the centre with `s = 1.5`: `x = 640 - 1200 * 1.5 = -1160`, `y = 360 - 420 * 1.5 = -270`. Limits: `x` from -1600 to 0, `y` from -900 to 0. Both are inside.

```json
{
  "version": 1,
  "kind": "2d",
  "approach": { "id": "screenshots", "reason": "The user supplied a real screenshot of the dashboard, so the demo animates those pixels." },
  "meta": { "title": "Export in one click", "width": 1280, "height": 720, "fps": 30, "durationMs": 6000, "background": "#0b0d12" },
  "elements": [
    { "id": "screen", "type": "group", "origin": "top left", "props": { "x": 0, "y": 0, "width": 1920, "height": 1080, "scale": 0.6667, "opacity": 0 } },
    { "id": "shot", "type": "image", "parent": "screen", "src": "assets/dashboard.png", "props": { "x": 0, "y": 0 } },
    { "id": "ring", "type": "highlight", "parent": "screen", "mode": "outline", "props": { "x": 1134, "y": 394, "width": 132, "height": 52, "radius": 10, "stroke": "#ffd33d", "strokeWidth": 4, "opacity": 0 } },
    { "id": "pointer", "type": "cursor", "parent": "screen", "style": "arrow", "props": { "x": 900, "y": 700, "opacity": 0 } },
    { "id": "caption-bg", "type": "shape", "shape": "rect", "props": { "x": 390, "y": 620, "width": 500, "height": 64, "radius": 12, "fill": "rgba(0,0,0,0.72)", "opacity": 0 } },
    { "id": "caption", "type": "text", "text": "Export with one click", "fontWeight": 600, "align": "center", "props": { "x": 390, "y": 634, "width": 500, "fontSize": 30, "color": "#ffffff", "opacity": 0 } }
  ],
  "tracks": [
    { "target": "screen", "property": "opacity", "keyframes": [ { "t": 0, "value": 0 }, { "t": 400, "value": 1, "ease": "outCubic" } ] },
    { "target": "screen", "property": "scale", "keyframes": [ { "t": 1200, "value": 0.6667 }, { "t": 2100, "value": 1.5, "ease": "inOutCubic" } ] },
    { "target": "screen", "property": "x", "keyframes": [ { "t": 1200, "value": 0 }, { "t": 2100, "value": -1160, "ease": "inOutCubic" } ] },
    { "target": "screen", "property": "y", "keyframes": [ { "t": 1200, "value": 0 }, { "t": 2100, "value": -270, "ease": "inOutCubic" } ] },
    { "target": "ring", "property": "opacity", "keyframes": [ { "t": 2200, "value": 0 }, { "t": 2400, "value": 1, "ease": "outCubic" }, { "t": 4600, "value": 1 }, { "t": 4900, "value": 0, "ease": "inCubic" } ] },
    { "target": "pointer", "property": "opacity", "keyframes": [ { "t": 2300, "value": 0 }, { "t": 2500, "value": 1 } ] },
    { "target": "pointer", "property": "x", "keyframes": [ { "t": 2500, "value": 900 }, { "t": 3200, "value": 1196, "ease": "inOutCubic" } ] },
    { "target": "pointer", "property": "y", "keyframes": [ { "t": 2500, "value": 700 }, { "t": 3200, "value": 424, "ease": "inOutCubic" } ] },
    { "target": "pointer", "property": "press", "keyframes": [ { "t": 3350, "value": 0 }, { "t": 3450, "value": 1, "ease": "outQuad" }, { "t": 3600, "value": 0, "ease": "inQuad" } ] },
    { "target": "caption-bg", "property": "opacity", "keyframes": [ { "t": 2300, "value": 0 }, { "t": 2600, "value": 1, "ease": "outCubic" } ] },
    { "target": "caption", "property": "opacity", "keyframes": [ { "t": 2300, "value": 0 }, { "t": 2600, "value": 1, "ease": "outCubic" } ] }
  ],
  "narration": [
    { "t": 300, "text": "This is the dashboard." },
    { "t": 2300, "text": "To get your data out, click Export." }
  ]
}
```

## Check before you send

- The `image` has no `width`, `height`, `scale`, `rotate` or `blur` of its own. Only the group moves. The screenshot must stay exactly as it was captured.
- Highlight boxes and cursor targets use positions you read from the screenshot with `mograph_view_asset`, or that the user gave. If you cannot see images and have no positions, ask where the control is instead of guessing, or keep the camera on the whole screenshot.
- Nothing covers the product except highlights, the cursor and captions.

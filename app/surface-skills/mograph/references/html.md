# Interfaces made with html elements

Use this for the `recreate-html` approach: an invented or generic interface, a mock-up, or one the user asked you to recreate. It is never a way to show real software from memory (approach rows 1 to 3). Say in your reply that the interface is an illustration, not the real product.

## The element

- `props.width` and `props.height` are required: the box the markup is laid out in. `x`, `y`, `scale`, `rotate`, `opacity` and `blur` move the whole interface, as a group moves a screenshot in a demo.
- `html` is the markup. `css` is a stylesheet for that markup only. Inline `style="..."` attributes follow the same rules.
- Not allowed in `html` or `css`: `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<link>`, `<meta>`, `<base>`, `<form>`, `<audio>`, `<video>`, event attributes (`onclick=`), `javascript:`, web addresses, `@import`, `@font-face`, `@keyframes`, `animation`, `transition`, `url()` other than inline `data:image`. All motion is tracks or the `gsap` block.
- Images inside the markup use `<img src="assets/name.png">`, with a path a tool returned.
- Fonts are the system's: a plain list such as `system-ui, sans-serif`.
- Mark a node with `data-part="name"` to animate it (a letter, then letters, digits, `_`, `-`).

## Part tracks

**Part tracks** (`html` elements only). Add `"part": "name"` to a track to animate the node marked `data-part="name"`. Properties: `x y scale scaleX scaleY rotate opacity width height color fill`. `x` and `y` are offsets from where the node sits in the layout. `color` is its text color, `fill` its background, `width` and `height` are in pixels.

The `gsap` block can target a part too (`"part": "name"`), draw an SVG `<path>` part on, or flip a layout between two arrangements: read `references/animation-tools.md` first.

## Building an interface

1. Lay it out with ordinary CSS (flex, grid, padding) inside the element's box. Size the box to the interface, for example 960 × 600 for an app window on a 1280 × 720 frame.
2. Mark only what moves: a progress bar, a row that appears, a toast, a button that is pressed, a value that changes color.
3. Set the start state with the first keyframe (a track holds its first value before it): a bar at `width` 0, a toast at `opacity` 0.
4. A part cannot change its words. To show a value change, stack two parts and cross-fade them, or put a `text` element over the interface.
5. Headlines and captions are better as `text` elements outside the interface: they can split and stagger, and the artist can change their words in the editor.
6. A press: `scale` 1 → 0.96 → 1 over about 200 ms on the button's part, with a `cursor` element's `press` at the same time. Cursors and highlights work as in `references/demo-video.md`.

## Example

An upload card that fills its progress bar, then shows "Uploaded". The card is on screen from the first frame and nothing moves after 2.8 s.

```json
{
  "version": 1,
  "kind": "2d",
  "approach": { "id": "recreate-html", "reason": "An invented upload screen for a concept video; there is no real product to show." },
  "meta": { "title": "Upload done", "width": 1280, "height": 720, "fps": 30, "durationMs": 4000, "background": "#0f1115" },
  "elements": [
    { "id": "card", "type": "html",
      "html": "<div class=\"card\"><p class=\"name\">report.pdf</p><div class=\"track\"><div class=\"bar\" data-part=\"bar\"></div></div><p class=\"done\" data-part=\"done\">Uploaded</p></div>",
      "css": ".card{box-sizing:border-box;width:100%;height:100%;padding:40px;border-radius:20px;background:#1b1f27;color:#e6edf3;font:600 30px system-ui,sans-serif}.name{margin:0 0 28px}.track{height:14px;border-radius:7px;background:#2d333b}.bar{width:0;height:14px;border-radius:7px;background:#3fb950}.done{margin:28px 0 0;color:#3fb950}",
      "props": { "x": 320, "y": 220, "width": 640, "height": 280 } }
  ],
  "tracks": [
    { "target": "card", "part": "bar", "property": "width",
      "keyframes": [ { "t": 500, "value": 0 }, { "t": 2300, "value": 560, "ease": "inOutCubic" } ] },
    { "target": "card", "part": "done", "property": "opacity",
      "keyframes": [ { "t": 2400, "value": 0 }, { "t": 2800, "value": 1, "ease": "outCubic" } ] },
    { "target": "card", "part": "done", "property": "y",
      "keyframes": [ { "t": 2400, "value": 16 }, { "t": 2800, "value": 0, "ease": "outCubic" } ] }
  ]
}
```

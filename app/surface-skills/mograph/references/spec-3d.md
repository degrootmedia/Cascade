# 3D scenes

Use this when the approach is `three`: the user asked for 3D objects, depth, or a camera that moves through space. Set `"kind": "3d"` and `"approach": { "id": "three", ... }`.

A 3D scene is the same spec and the same tracks. It adds four element types: `mesh`, `model`, `light`, `camera`. The app renders them with three.js behind the 2D elements, so `text`, `shape` and `icon` elements still work and sit on top (titles, captions, labels).

Never show real software as a 3D drawing. A real screenshot can only be used as a 2D `image` on top of or beside the scene.

## Space

- Units are abstract. Think of 1 unit as about the size of a hand-held object.
- `x` is right, `y` is **up**, `z` is toward the viewer. The origin `0,0,0` is the middle of the scene.
- Rotations are in **degrees**: `rotX`, `rotY`, `rotZ`. `rotY` spins an object like a turntable.
- What the camera sees: with `fov` 50 and the camera 6 units from its target, the view is about 5.6 units tall and 10 units wide (at 16:9). Farther away shows more. Keep objects inside that box or the render check reports them as outside the frame.

## Elements

A spec with any `mesh`, `model` or `light` needs **exactly one** `camera`.

| type | Own fields | Properties (in `props` and animatable) |
|---|---|---|
| `mesh` | `geometry` (required), `size` | `x` `y` `z` `rotX` `rotY` `rotZ` `scale` `scaleX` `scaleY` `scaleZ` `color` `opacity` `metalness` `roughness` `glow` |
| `model` | `src` (required): an asset path such as `"assets/robot.glb"`; `animation`, `speed` | `x` `y` `z` `rotX` `rotY` `rotZ` `scale` `scaleX` `scaleY` `scaleZ` `opacity` |
| `light` | `light` (required): `ambient`, `directional`, `point`, `spot` | `x` `y` `z` `intensity` `color` |
| `camera` | none | `x` `y` `z` `targetX` `targetY` `targetZ` `fov` |

`size` depends on `geometry`. Leave it out for the default.

| geometry | size | default |
|---|---|---|
| `box` | `[width, height, depth]` | `[1, 1, 1]` |
| `sphere` | `[radius]` | `[0.5]` |
| `plane` | `[width, height]` (flat, facing the viewer; `rotX: -90` makes it a floor) | `[1, 1]` |
| `cylinder` | `[radius, height]` | `[0.5, 1]` |
| `cone` | `[radius, height]` | `[0.5, 1]` |
| `torus` | `[ring radius, tube radius]` | `[0.5, 0.18]` |

Details:

- **mesh** `metalness` and `roughness` run from 0 to 1. Low roughness is glossy. `opacity` below 1 makes it see-through. `scale` multiplies `scaleX`, `scaleY`, `scaleZ`. `glow` makes the mesh give off its own `color` as light (0 = none, the default; 2 to 4 for a bare bulb, a screen, a flame). It lights nothing else: put a `point` light at the same place for that.
- **model** shows a 3D file the user added (`mograph_list_assets` lists them with their animations). Whatever the file's own size, its longest side is 2 units at `scale` 1, and its middle is at `x, y, z`. It keeps its own colors and materials. When the file has animations, the first one plays and repeats; `animation` names another, `"none"` holds it still, and `speed` is 0.25 to 4 (default 1). The animation plays as long as the model is shown, so a model in an approved storyboard's final hold needs `"animation": "none"` (move it with tracks that end before the hold). Call `mograph_view_asset` to see which way it faces before you turn it.
- **A model the project does not have yet** comes from Cascade's 3D Assistant (the 3D tab); the project state says who builds there and lists its gallery. A gallery model goes into the assets with `mograph_add_model`. For a new model, or a gallery model textured, rigged or animated, call `model3d_make`: it builds with Forma (exact shapes to size) or Tripo Studio (models from words or a picture, textures, rigging, a walk or wave), and the finished .glb lands in the assets. It cannot ask you anything, so the brief says the object, its look, its real size and how the shot uses it. Set `engine` only when the user named Forma or Tripo. It takes minutes, each step asks the user, and Tripo jobs spend their Tripo Studio credits: make a model only once the storyboard is approved and the video uses it, one at a time. If it could not, say so and build the object from `mesh` elements instead.
- A 3D element can have a `parent` that is a mesh or model. It then moves, turns and scales with the parent, is hidden and trimmed with it, and disappears when the parent is fully see-through (`opacity` 0, or a `transparent` color; above 0 the parent's opacity is its own). Its own `x, y, z` are measured from the parent's middle. Use this for an object made of parts. A 2D element (a text label) cannot have a 3D parent, nor a 3D element a 2D one.
- How shapes lie before you turn them: a `plane` stands upright facing the camera and is seen from both sides; a `torus` is a ring facing the camera (you look through it); a `cylinder` and a `cone` stand upright. A `box`, `sphere`, `cylinder`, `cone` and `torus` are seen from outside only.
- **Interiors** (a tunnel, a room): build the walls, floor and roof from long `box` or `plane` meshes around the camera's path. They run past the edges of the frame; that is right, and the checklist's "inside its view" is for objects, not walls.
- **light**: `ambient` lights everything evenly and ignores position. `directional` shines from its position toward the origin, like the sun. `point` shines in all directions from its position, as strongly far away as near. `spot` is a cone from its position toward the origin. `intensity` 1 shows a surface that faces the light at its full color. A good start is one `ambient` at 0.4 to 0.5 and one `directional` at 1 placed up, right and in front (`x: 4, y: 6, z: 5`).
- With no `light` element the app adds a soft default light. Add your own lights for any look you care about.
- **camera** looks from `x, y, z` at the point `targetX, targetY, targetZ`. Defaults: position `0, 0, 6`, target `0, 0, 0`, `fov` 50. Move the camera by animating its position; keep the target on the subject. A smaller `fov` (30 to 40) looks like a long lens; a larger one (60 to 70) looks wide.

## Motion that reads well

- Turn objects with `rotY` over the whole video on a `linear` ease for a steady spin. Add a slow `rotX` drift so faces catch the light.
- Bring objects in with `scale` from 0 to 1 and `outBack`.
- Move the camera slowly: a few units over several seconds with `inOutSine`. A slow arc (animate camera `x` and `z` together) shows depth better than a fast move.
- Put a `plane` under the objects as a floor, in a color close to the background, so they do not float in nothing.
- Colors are lit: a surface turned away from the light is darker than the `color` you set. Check the screenshots.

## The filmed look: post-processing

Add `"post": {}` at the top level of every 3D spec, unless the user wants a clean, flat picture. It adds bloom (bright things glow), film grain and a vignette. Give the glow something to work on: a mesh with `glow` 2 to 4 in a dark scene. For atmosphere add a `particles` element (`embers`, `snow`, `dust`, `ash`) as the last element. The settings, and when to change them, are in `references/animation-tools.md` (sections 4 and 5).

## A complete example

```json
{
  "version": 1,
  "kind": "3d",
  "approach": { "id": "three", "reason": "The user asked for 3D shapes with a camera move, which needs real depth." },
  "meta": { "title": "Built in 3D", "width": 1280, "height": 720, "fps": 30, "durationMs": 5000, "background": "#0b0d12" },
  "elements": [
    { "id": "cam", "type": "camera", "props": { "x": -2.5, "y": 1.2, "z": 8, "targetX": 0, "targetY": 0, "targetZ": 0, "fov": 45 } },
    { "id": "fill", "type": "light", "light": "ambient", "props": { "intensity": 0.45, "color": "#ffffff" } },
    { "id": "key", "type": "light", "light": "directional", "props": { "x": 4, "y": 6, "z": 5, "intensity": 1, "color": "#ffffff" } },
    { "id": "floor", "type": "mesh", "geometry": "plane", "size": [14, 14], "props": { "y": -1.2, "rotX": -90, "color": "#161b22", "roughness": 0.9 } },
    { "id": "cube", "type": "mesh", "geometry": "box", "size": [1.6, 1.6, 1.6], "props": { "x": -1.4, "color": "#a371f7", "roughness": 0.35, "metalness": 0.1, "scale": 0 } },
    { "id": "ring", "type": "mesh", "geometry": "torus", "size": [0.9, 0.28], "props": { "x": 1.6, "y": 0.1, "color": "#ffd33d", "roughness": 0.25, "metalness": 0.6, "scale": 0 } },
    { "id": "title", "type": "text", "text": "Built in 3D", "fontWeight": 700, "align": "center", "props": { "x": 0, "y": 590, "width": 1280, "fontSize": 56, "color": "#f0f6fc", "opacity": 0 } }
  ],
  "tracks": [
    { "target": "cube", "property": "scale", "keyframes": [ { "t": 200, "value": 0 }, { "t": 1000, "value": 1, "ease": "outBack" } ] },
    { "target": "cube", "property": "rotY", "keyframes": [ { "t": 0, "value": 0 }, { "t": 5000, "value": 300 } ] },
    { "target": "cube", "property": "rotX", "keyframes": [ { "t": 0, "value": 15 }, { "t": 5000, "value": 55 } ] },
    { "target": "ring", "property": "scale", "keyframes": [ { "t": 600, "value": 0 }, { "t": 1400, "value": 1, "ease": "outBack" } ] },
    { "target": "ring", "property": "rotY", "keyframes": [ { "t": 0, "value": 0 }, { "t": 5000, "value": -240 } ] },
    { "target": "ring", "property": "rotX", "keyframes": [ { "t": 0, "value": 60 }, { "t": 5000, "value": 110 } ] },
    { "target": "cam", "property": "x", "keyframes": [ { "t": 0, "value": -2.5 }, { "t": 5000, "value": 2.5, "ease": "inOutSine" } ] },
    { "target": "cam", "property": "z", "keyframes": [ { "t": 0, "value": 8 }, { "t": 5000, "value": 6.5, "ease": "inOutSine" } ] },
    { "target": "title", "property": "opacity", "keyframes": [ { "t": 1800, "value": 0 }, { "t": 2500, "value": 1, "ease": "outCubic" } ] }
  ]
}
```

## Check before you send

- There is exactly one `camera`, and every mesh is in front of it and inside its view while visible.
- There is light: at least an `ambient` plus one `directional`, or you are relying on the default light on purpose.
- Positions are a few units, not pixels. `x: 400` puts a mesh far out of view. Pixels are only for 2D elements.
- Rotations are degrees. A full turn is 360.
- 2D text on top still follows the 2D rules: inside the frame, readable, not overlapping.

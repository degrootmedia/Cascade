---
description: Build 3D props, set pieces and product mock-ups with Forma, a headless solid modeler reached over MCP. Every model ends as a watertight .glb plus a preview picture, usable as a storyboard reference, a start frame, or an asset for Blender and Mograph Suite.
kind: utility
namespace: 3d
triggers: make a 3D model of a prop, model a set piece in 3D, build a .glb, use Forma
---

# 3D props with Forma

Forma (npm package `forma-3d`, GPL-3.0, run by Cascade as a separate MCP process) turns a short script into closed polygon solids, renders a plain studio preview, and exports `.glb`, `.stl`, `.obj`, `.3mf`, `.step` and `.svg`. Written for Cascade from Forma's own documentation and from tests against forma-3d 0.4.5.

**Good for:** hard-surface objects made of simple shapes and cuts: valves, doors, hatches, panels, crates, devices, brackets, furniture and vehicle-part blockouts, product mock-ups.
**Not for:** faces, creatures, cloth or anything organic; textures, dirt, rust and wear; lighting, cameras and final renders. Materials are flat colour with metal, roughness, emission and glass settings. When the user needs more, say so and point to Blender for the next step (the `.glb` imports there in metres).

## The tools

The Forma server has four tools; their names start with the server's name (`forma__eval`, ...):

- **eval** `{code, out?, scene?, view?, size?, strict?}`: runs a script in a session that remembers every named part and number between calls. `strict` is on by default: a result that is not a closed, valid solid is rolled back and reported. `out` lists files to write in the same call; a `.png` in it also comes back as a picture you can look at.
- **inspect** `{lint?, part?, topic?}`: reads the scene without changing it. `lint: true` runs the craftsmanship checks (below); `topic` returns the extra language notes for `deform`, `curves`, `uv`, `remesh` or `scene`.
- **tx** `{action, tag?}`: `checkpoint`, `rollback`, `undo`, `reset` (an empty scene).
- **export** `{path | paths, scene?, view?, size?}`: writes files of the current scene without running code.

The eval tool's description already holds the language reference: do not ask for it again.

## Where files go

- In **3D Suite**: bare file names (`metro-valve.glb`). The app puts them in its working folder and shows them in the gallery.
- In **Chat**: always absolute paths inside the user's workspace folder. A relative path would land in Cascade's own program folder.
- Give a model and its preview the same name: `metro-valve.glb` and `metro-valve.png`. An extra sheet of all four views goes in `metro-valve-views.png`.
- In 3D Suite the app saves each model's script beside it, `metro-valve.forma`: every evaluation that built the scene, in order. Do not export `.forma` yourself.

## One model in a few calls

0. **Start clean.** The scene keeps every part until it is reset: the parts of the last model are still there, and `scene: true` exports them too. Before a new model, call `tx {action: "reset"}`. Skip it only to change the model that is in the scene. In 3D Suite the scene is the suite's own: it starts empty with each new chat, and each message says whether it is empty or what built it. In Chat it outlives the chat. If an eval reply lists parts you did not make (`unchanged(...)`), they are left over: `del("name")` them before exporting.
1. **Scale first.** Start with `units("mm")` and use real sizes (a door is about 2000 tall, a hand valve 300 to 400 across). The `.glb` is always written in metres, so it arrives at the right size in Blender.
2. **Write the whole model in one eval.** One named part per material (`body`, `trim`, `glass`), numbers as named values at the top, helper shapes named with a leading underscore (`_cutter`) so they are never exported. `def` defines a small function; `[expr for i in range(n)]` makes lists of positions.
3. **Export in the same call:** `out: ["name.glb", "name.png"], scene: true, view: "iso", size: 768`. Without `scene: true` only the last part changed is written. `iso` gives one clear three-quarter picture, which suits storyboards; the default `quad` is a four-view sheet.
4. **Check the reply.** Each part line must say `WT=ok NM=0`. Compare `size=[x,y,z]` with the brief. Look at the returned picture: is every part where it belongs, does it read as the object?
5. **Lint once** with `inspect {lint: true}` and fix what matters (see below).
6. **Changes:** the session still holds the parts, so evaluate only the parts that change (assigning a name again replaces that part) and export again. Use a new name (`-v2`) for a variant the user may want to compare.

## Changing a model later

Within one chat the parts are still in the scene: evaluate only what changes and export again under the same name. A model that is no longer in the scene (after a new chat, a restart of the app, or work on another model) is rebuilt from its saved script, in 3D Suite:

1. `model3d_read_script {name: "metro-valve"}` returns the script.
2. `tx {action: "reset"}`, then one eval of the whole script, unchanged. Check the parts and sizes in the reply.
3. Make the change in a further eval and export under the same name (or a new name for a variant).

A model with no `.forma` beside it (made in Chat, or before scripts were saved) cannot be rebuilt this way: say so and offer to model it again.

When `model3d_read_script` warns that the `.glb` was changed outside Cascade (its UVs packed in Blender, say), rebuilding it from the script and exporting over it would undo that work: make the change under a new name, or ask the user first.

## Reference pictures

The user may attach pictures to a message: photos of the real object, sketches, a frame from the film. Match what a solid model can carry: the overall proportions, the main masses, the layout and count of visible details (buttons, bolts, panels). Take the real size from the user or from something of known size in the picture (a hand, a door, a person), and say what you assumed. Surface texture, printed text, logos and wear cannot be modeled: say so instead of imitating them, and never reproduce a brand's logo or name.

## Language notes that prevent failed calls

- Z is up. Every shape is centred on the origin unless placed: `at=(x, y, z)` moves it, `z0=` sets its bottom.
- `cyl(r, h, axis=x|y|z)`; `torus(R, r)` lies flat in the XY plane (`rot(90, 0, 0)` stands it up, facing Y).
- `radial(n, axis=...)` copies a shape around an axis through the origin. Build one piece at its final radius and height first, then copy. Pick the axis of the thing being ringed: bolts around a horizontal flange need `axis=x`.
- `add(shape, at=[...])` and `cut(shape, at=[...])` place one copy per position. Two lists cannot be joined with `+`: chain a second `add(..., at=[...])`.
- A list comprehension takes exactly one `for i in range(n)`: no second `for`, no list after `in` (`for s in [-1, 1]` fails). For a grid or both sides, write one `add(...)` per row or side.
- Small repeated details (rivets, bolt heads, studs): a low cylinder with `segs=8` has 10 faces; a `sphere` has 512. A hundred spheres make a slow, megabyte-sized `.glb`.
- Cutters must reach past the surface they cut through; parts that join should overlap a little rather than meet at a face.
- `shell(t)` needs `t` smaller than half the part's thinnest size.
- `mat(name, color=(r, g, b), metallic=, roughness=, emissive=(r, g, b), emissive_strength=, transmission=, alpha=)`, colours 0 to 1. Very dark colours read as flat black in the preview: a dark plastic near 0.05 is right, but expect little shading in the picture.
- Not in forma-3d 0.4.5, although newer documentation shows them: `features()` and loading local files with `load()` over MCP.

## What the checks catch, and what they miss

- **Strict eval refuses and rolls back** (nothing is written): a cut that leaves nothing, a shell thicker than the part, a zero or negative size, any result that is not closed and manifold. Read the error, change the script, try again.
- **Lint warns about:** parts that pass through each other (`PART_INTERSECTION`), a part a hair away from another (`NEAR_GAP`, usually a handle or button meant to sit in contact: move it in), pieces of one part that do not touch (`FLOATING_SHELL`), paper-thin parts (`THIN_WALL`) and needle-like proportions (`EXTREME_ASPECT`).
- For a prop that is only rendered, parts passing into each other are normal (a stem sunk into its housing, glass sitting in its frame), and so is `FLOATING_SHELL` on a part that is a set of copies on purpose (bolts, rivets, lights). Join parts with `add` only when the user wants to 3D-print the model.
- **Lint does not see** a part floating in the air away from the rest, or two parts that touch only along an edge. Check positions yourself from each part's `bbox`.

## A verified example: metro tunnel gate valve (about 0.45 m)

```
units("mm")
_bolt = cyl(9, 40, axis=x)
pipe = cyl(60, 440, axis=x)
  | add(cyl(100, 24, axis=x), at=[(-206, 0, 0), (206, 0, 0)])
  | add(cyl(85, 170, z0=-85))
  | add(cyl(52, 190, z0=60))
  | add(cyl(70, 22, z0=230))
  | mat("rusted_iron", color=(0.40, 0.25, 0.16), metallic=0.5, roughness=0.9)
bolts = _bolt | move(-206, 0, 78) | radial(6, axis=x)
  | add(_bolt | move(206, 0, 78) | radial(6, axis=x))
  | mat("bolt_steel", color=(0.33, 0.33, 0.34), metallic=0.85, roughness=0.55)
stem = cyl(16, 150, z0=245) | mat("bolt_steel", color=(0.33, 0.33, 0.34), metallic=0.85, roughness=0.55)
_spoke = cyl(11, 176, axis=x) | move(88, 0, 360)
wheel = torus(180, 18, at=(0, 0, 360))
  | add(_spoke | radial(5))
  | add(cyl(36, 46, at=(0, 0, 360)))
  | mat("signal_red", color=(0.55, 0.08, 0.06), metallic=0.3, roughness=0.6)
```

Then `out: ["metro-valve.glb", "metro-valve.png"], scene: true, view: "iso", size: 768`.

## A verified example: a small electronics product (front panel details)

```
units("mm")
fy = -70
body = box(132, 140, 30, z0=0)
  | bevel(vertical, 4, segs=2)
  | cut(box(110, 6, 18), at=(0, fy, 15))
  | mat("black_plastic", color=(0.05, 0.05, 0.055), roughness=0.55)
leds = cyl(1.6, 4.5, axis=y, at=[(-14 + i * 7, fy + 1, 15) for i in range(7)])
  | mat("led_green", color=(0.2, 0.9, 0.3), emissive=(0.2, 1.0, 0.35), emissive_strength=2.0)
button = box(10, 6.5, 7, at=(46, fy + 0.25, 15)) | mat("red_plastic", color=(0.75, 0.1, 0.08), roughness=0.4)
clearance(body, leds)
clearance(body, button)
```

The recess goes 3 deep into the front face (y = -70 to -67). The lights and the button reach a little past its back wall, so they touch the body, and stand out of the face; the two `clearance` lines confirm it (0 means touching or overlapping).

## Using the result in Cascade

- The `.png` preview works as a storyboard reference or a blockout start frame: shape, proportion and layout are right, surface detail is not. For a photoreal frame, use it as the composition reference for an image model, or light and render the `.glb` in Blender.
- **Texturing, in 3D Suite:** Forma's models are untextured, and a texture is the user's call: with Tripo, from the model's panel or when the user asks you. Never texture a model on your own. Tripo paints onto the model's UVs, so a Forma model needs packed UVs first, with the parts that share a material together in one square (each material gets its own texture): `model3d_add_uvs {name}` rebuilds it from its script, unwraps every part, and Cascade packs the parts that share a material together (free; the shape stays exactly as it is). Use that tool rather than writing `unwrap()` into a model yourself: `unwrap()` gives each part the whole square, and the tool checks the result before it replaces the gallery's file.
- The `.glb` goes into a Mograph video as a 3D model asset, or into Blender as it is.

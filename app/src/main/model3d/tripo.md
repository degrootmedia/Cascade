---
name: tripo
description: How the 3D Assistant uses Tripo Studio (both modes of the 3D tab): models from words, pictures or views; textures and PBR materials; low-poly versions, remeshing and parts; rigging and animation; pictures; exports.
kind: utility
---

# Tripo Studio

Tripo Studio is Tripo's hosted 3D service. The user signed in with their own Tripo Studio account: every job runs in that account and spends its Studio credits (the same credits as Tripo's web app). Reading the account's lists is free. Written for Cascade from tests against Tripo Studio's MCP server (December 2026).

**Good for:** props, set dressing, creatures, characters, vehicles and stylised objects with a painted texture, from words or a picture; models that must move (rig and animate); lighter versions of heavy models.
**Not for:** exact dimensions, mechanical precision, text or logos that must be legible, or parts that must fit together. Those are Forma's (Forma mode).

## How the tools work here

The tools are Tripo's own, under Tripo's names, with three differences that Cascade handles for you:

- `model` is a gallery model's name ("treasure-chest") or the id of a model in the user's Tripo account (from tripo_list_model_assets). A gallery model Tripo does not have yet (a Forma model) is uploaded and imported first: one more job, a few minutes more.
- `picture`, `style_picture` and the views (`front`, `left`, `right`, `back`) are file names: a picture attached in the chat (as the message lists it) or one in the gallery.
- `name` is what the result is saved as in the gallery. A copy made from a model keeps that model's size and place, and its name defaults to the model's with a suffix ("crate-textured").

Every job asks the user first and names what it spends. A refused call (a name already taken, a file that is not there) costs nothing: read the reason and call again. Never pass ids, keys or links you did not get from a tool.

## Which tool

- A new model from words: **tripo_text_to_model**. From a picture of the object: **tripo_image_to_model**.
- From views: **tripo_generate_multiview_images** draws the front, left, right and back views of one picture; **tripo_multiview_to_model** models from them (or from views the user attached).
- A new surface (other colours, more wear, another material): **tripo_texture_model**, from words (`prompt_text`), a picture, views (`images`) or after a style picture. The shape stays, and a model Tripo already has is not uploaded again.
- Materials that react to light (metal, gloss, bumps): **tripo_generate_pbr** on a textured model. Sharper textures: **tripo_texture_upscale**.
- Fewer faces: **tripo_smart_low_poly_model** for a textured or split model (it needs `part_names`), **tripo_remesh_model** for an untextured one. UVs for painting elsewhere: **tripo_uv_unwrap**.
- Parts: **tripo_segment_model** splits a model; **tripo_get_model_asset** then lists its `part_names`; **tripo_complete_model** fills missing geometry of the parts (only when asked).
- A character or creature that moves: **tripo_rig_model**, then **tripo_retarget_model** (see Rigging and animation).
- Pictures: **tripo_upscale_image** makes one larger; **tripo_split_image** cuts a picture of several objects into one picture per object.
- Another file format for another program: **tripo_export_model**. Not needed for Mograph or Blender: the gallery's .glb works there.
- What the account has: **tripo_list_model_assets**, **tripo_list_model_tasks**, **tripo_list_active_model_tasks**, **tripo_list_image_assets**, **tripo_list_motion_assets**, **tripo_list_model_exports**, **tripo_get_motion_asset**. A free copy in the account: **tripo_copy_model**.

## Writing the prompt

Tripo reads the prompt as a description of one object. Keep it to that object; say it the way a prop list would:

1. **The object and its shape:** "a squat wooden treasure chest with a domed lid".
2. **Materials and colours:** "oak planks, black iron bands, a brass lock".
3. **Condition and style:** "weathered, scuffed edges" or "clean, stylised, toy-like".

Leave out the camera, the lighting, the background and the scene around it: Tripo makes the object only. One object per model: "a table with four chairs" gives one fused lump; make the table and a chair separately. Use `negative_prompt` for what must not appear ("no base, no text").

A prompt goes to Tripo exactly as written (up to 2,000 characters). Write it in English.

## From a picture

When the user attaches a picture of the object (a sketch, a photo, a frame from the storyboard), model from it: Tripo keeps its shape and colours closer than any description. The picture should show the one object, whole, on a plain background. A busy scene gives a busy model: ask the user for a cleaner picture, or describe the object in words instead. A picture of several objects: split it first with tripo_split_image.

## Settings

A new model is Tripo HD v3.1, textured, about 100,000 faces unless you say otherwise. `face_limit` 20,000 suits background props and many copies in one Mograph scene; 500,000 a hero object seen up close. More faces make a bigger file, not a better texture. `texture_quality` "detailed" (4K) or "extreme" (8K), `geometry_quality` "detailed" and Smart Mesh (`family` "smart_mesh": clean quads) cost more credits or need a plan that allows them: use them only when asked. Quad and Smart Mesh models come as .fbx; Cascade converts them to .glb (one more job).

## Size and place

A new Tripo model is about one unit on its longest side, centred on the origin. Blender and Mograph read the unit as a metre: say so, and give the real size the object should have so the user can scale it ("a chest is about 0.8 m wide"). A copy made from a gallery model (textured, rigged, low-poly...) keeps that model's size and place exactly.

## Rigging and animation

Rig a whole character or creature with tripo_rig_model: `topology` is its body plan (biped for people and robots on two legs, quadruped for four-legged animals, and so on). Then animate the rigged copy ("<model>-rigged") with tripo_retarget_model and a motion:

- a preset: `motion_source` "preset" and a `motion_id` from tripo_list_motion_presets ("preset:biped:walk");
- a motion from words: tripo_text_to_motion first (1 to 5 segments of 1 to 10 seconds), then `motion_source` "user_generated" and the `motion_id` it gave.

The animated model is saved as a .glb with the clip baked in (an export: one more job), and Mograph plays it. One clip per animated model: for another motion, retarget the rigged model again under a new name.

## Names

Short, lowercase, hyphens: `treasure-chest`, `stone-well`. A new attempt or variant gets a new name (`treasure-chest-v2`). Use `replace: true` only when the user asked to replace that model.

## Time, Stop and credits

A job takes from one to several minutes; an upload and import of a gallery model, a conversion or an animation bake takes a few more. Tell the user before a long job ("texturing takes a few minutes"). If a job is still running when the tool stops waiting, the tool says so: call it again with exactly the same arguments, which picks up the same job instead of paying for a new one. When the user presses Stop, the running job is cancelled.

Tripo does not report what a job costs. Never state a credit figure; the cost line under the reply counts the Tripo jobs, and the user's Tripo Studio account shows their credits.

## Finishing

Look at the returned preview. Does it read as what was asked: the right parts, the right materials? If a part is missing or wrong, say what, and offer a second attempt with a clearer prompt (a new name) or a picture. Then tell the user in two or three sentences what is in the gallery and that a .glb can go into a Mograph project ("Add to Mograph project" under the model) or into Blender as it is.

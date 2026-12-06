# Explainer videos

Use this when the approach is `explainer`: an idea, a process or a result told with words, shapes and icons, with no real software on screen.

The fast and reliable way is `mograph_build_explainer`. You write the words and pick a template for each scene. The app does the layout, the timing and the motion, saves the spec and runs the render check. Afterwards the video is an ordinary spec: change anything with `mograph_patch_spec`.

Write a spec by hand with `mograph_set_spec` only when no template fits.

## Planning the scenes

1. One idea per scene. Three to six scenes is typical.
2. Open with a `title` scene. Close with a `statement` or a `title` that says what to do next.
3. Keep words short. Limits are below; a longer text is refused, not shrunk.
4. If the user wants narration, write `say` for each scene: one or two spoken sentences. At a normal pace a scene needs about 1 second per 2.5 words, so set `durationMs` to fit.
5. With an approved storyboard: one scene per shot, `shot` set to its id, in the storyboard's order. The scene then takes the shot's length (leave `durationMs` out) and its timeline folder is named by the id. A scene lasts at least 1.5 s, and the last one at least 2.7 s (its entrance, then the final hold still), so plan explainer shots that long when you propose them; a shorter shot needs a new storyboard, or the video written with `mograph_set_spec`.

## Templates

| template | Shows | Fields | Default length |
|---|---|---|---|
| `title` | A large centered heading, an accent line, an optional line under it. | `heading` (required, 60), `sub` (110) | 3000 ms |
| `steps` | 2 to 4 steps side by side: an icon, a label, a short text. They appear one after another. | `heading` (60), `steps` (required): each `{ "icon", "label" (required, 22), "text" (70) }` | 4500 ms |
| `bullets` | A heading and 1 to 5 lines that appear one by one. | `heading` (required, 60), `bullets` (required, each 90) | 4500 ms |
| `stat` | One big number or short value, with a line that explains it. | `value` (required, 12), `label` (required, 60) | 3500 ms |
| `statement` | One sentence, large and centered. | `text` (required, 130) | 3500 ms |

Numbers in brackets are the most characters allowed. Every scene also accepts `say` (narration, 400) and `durationMs` (1500 to 20000).

`icon` must be one of the built-in icon names listed in the main skill file. A step with no `icon` gets a check mark.

## The tool call

```json
{
  "title": "How sync works",
  "reason": "The user wants a process explained in steps, with no real software on screen.",
  "theme": "dark",
  "accent": "#a371f7",
  "scenes": [
    { "template": "title", "heading": "How sync works", "sub": "Your files, on every device, in three steps", "say": "Here is how sync keeps your files up to date." },
    { "template": "steps", "heading": "Three steps", "steps": [
      { "icon": "link", "label": "Connect", "text": "Sign in on each device" },
      { "icon": "bolt", "label": "Automate", "text": "Changes upload as you work" },
      { "icon": "rocket", "label": "Ship", "text": "Everyone sees the latest version" }
    ], "say": "Connect your devices, let changes upload as you work, and everyone sees the latest version.", "durationMs": 6500 },
    { "template": "stat", "value": "3x", "label": "faster than sending files by hand" },
    { "template": "bullets", "heading": "What you get", "bullets": ["No more version mix-ups", "Works offline, syncs later", "History for every file"] },
    { "template": "statement", "text": "Set it up once. Then forget about it." }
  ]
}
```

`theme` is `dark` or `light`. `accent` is optional. The video is 1280 x 720 at 30 fps; its length is the sum of the scene lengths.

## After it is built

- Each scene is a `group` named `s1`, `s2`, ... Its parts are named after it: `s1-heading`, `s1-rule`, `s1-sub`, `s2-heading`, `s2-step1-icon`, `s2-step1-label`, `s2-step1-text`, `s3-value`, `s3-label`, `s4-heading`, `s4-bullet1`, `s4-bullet1-dot`, `s5-text`.
- To change words, colors, sizes or timing, call `mograph_get_spec` to see the indexes, then `mograph_patch_spec`.
- To add, remove or reorder scenes, call `mograph_build_explainer` again with the new scene list. That replaces the whole video, including any hand edits, so do it before fine-tuning, not after. With a storyboard, such a change is a new storyboard first.
- The render check still runs. If it reports overlapping text, the words are too long for the layout: shorten them.

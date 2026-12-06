# Pictures for a video

Use this when a video needs generated pictures (`mograph_generate_images`): the `pictures` approach, or a backdrop, place or object in any other. Never for software, an interface, a screenshot or a logo (main skill, "Where each picture comes from").

## When

- After the storyboard is approved, before you write the spec. The tool is refused until the user approves it.
- Plan them from the approved shots: each shot's `visual` says what must be seen, and the storyboard's `style` sets the look.
- Ask for them together where you can, and only for pictures you will use: each one costs the user credits.

## The request

- `prompt`: the subject, the framing, the light, and where the empty room for text goes ("dark sky in the top third for the title"). The generator knows nothing about the video.
- `style`: the same words for every picture that belongs together, so the shots match.
- Leave words out of pictures. Text elements are sharp and can be edited.
- `shape` follows the frame: `16:9` for 1280 × 720, `9:16` for vertical, `1:1` for square. `resolution` `2k` for a picture that fills the frame and is zoomed into.
- `transparent` for an object that moves over the scene. Give it the backdrop's `style`.
- `references`: earlier pictures of the same subject, to keep a character or a place the same.

## Motion and text

- Give a picture motion: a slow zoom or pan on a backdrop (`scale` 1 to 1.06 over the shot, `inOutSine`), a transparent object moving over it. End it before the final hold.
- Keep text readable on it: a dark shape between them (a rect at `rgba(0,0,0,0.55)`), or the text in the empty room the prompt asked for.
- A shot's picture goes in the shot's folder. A backdrop that runs under every shot stays unfiled.

# Notices for the motion skills

The motion skills in this folder are written for Cascade's Mograph Assistant. Five of them are adapted from skills published under the MIT licence; each licence text is below exactly as it ships with its source. The sixth is written in Cascade's own words after the ideas of another skill, which states no licence; no file in this folder copies that skill's text.

The skills loader skips names that start with "_", so the agent never sees this file. It ships with the app, inside `surface-skills/`.

## LottieFiles motion-design-skill

- Source: https://github.com/LottieFiles/motion-design-skill at commit d77a9fc8cb371cab1ba5420df5bfd232cd14c9bb: `skills/motion-design/SKILL.md` and its `director/`, `patterns/` and `reference/` files.
- Adapted as `motion-design.md`: re-framed for video and the Mograph spec, shortened, and rewritten in places.
- Licence: MIT.

```text
MIT License

Copyright (c) 2025 LottieFiles

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## GreenSock gsap-skills

- Source: https://github.com/greensock/gsap-skills at commit aed9cfd3277740755f6bfc1155c7aa645403b760: `skills/gsap-core/SKILL.md`, `skills/gsap-timeline/SKILL.md`, `skills/gsap-utils/SKILL.md` and `skills/gsap-plugins/SKILL.md`.
- Adapted as `gsap-core.md`, `gsap-timeline.md`, `gsap-utils.md` and `gsap-plugins.md`: re-framed from JavaScript to the spec's `gsap` block, shortened, and rewritten for video.
- Licence: MIT. It covers the skills' text only. GSAP itself, which the Mograph renderer bundles, is under GreenSock's own licence: see `src/shared/mograph/library/NOTICES.md`.

```text
MIT License

Copyright (c) 2026 GreenSock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## awesomeclaude.ai motion-graphics skill (credit)

- Source: https://awesomeclaude.ai/claude-motion-graphics-skill.md. Not versioned; fetched 2026-12-06 (GMT), ETag "bb7e20c56ad475a9d878aa32db84d646", page last updated 2026-11-30.
- The file states no licence. The site calls it free to use and MIT in places, but links to a CC0 licence, and no licence text ships with the file.
- So nothing was copied: `motion-graphics.md` is written in Cascade's own words after its ideas (the order of work: brief, storyboard, build to numbers, review, report). A word-for-word check of every file in this folder against it finds no run of five words shared with it, apart from the reading-time figure "0.3 s per word".

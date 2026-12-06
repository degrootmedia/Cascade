# Third-party software in the Mograph renderer

The Mograph stage page (the preview and the recorder) bundles the libraries below from npm. Nothing is loaded from a CDN at runtime. Each library's own licence file is in its package under `app/node_modules/`.

The starter Lottie animations and the particle presets in this folder are original work made for Cascade; `manifest.json` lists each one with its source and licence.

## GSAP (GreenSock Animation Platform)

- Package: `gsap` 3.15.x. Used: the core, SplitText, DrawSVGPlugin, MotionPathPlugin, MorphSVGPlugin, Flip, CustomEase, CustomWiggle. Not used: ScrollTrigger, ScrollSmoother (a video does not scroll).
- Notice, as it stands at the top of every GSAP file and is kept in the built app:

  > GSAP 3.15.1
  > https://gsap.com
  >
  > Copyright 2008-2026, GreenSock. All rights reserved.
  > Subject to the terms at https://gsap.com/standard-license
  > author: Jack Doyle, jack@greensock.com

- Licence: GreenSock's standard "no charge" licence, https://gsap.com/standard-license. It is not an open-source licence: read its terms before changing how GSAP is used or shipped.

## lottie-web

- Package: `lottie-web` 5.x, the light build (SVG renderer, no expressions).
- Copyright (c) 2015 Bodymovin. The MIT License.

## tsParticles

- Packages: `@tsparticles/engine`, `@tsparticles/slim`, `@tsparticles/updater-wobble` 3.x.
- Copyright (c) 2020 Matteo Bruni. MIT License.

## three.js

- Package: `three` (the renderer, and its add-ons EffectComposer, RenderPass, UnrealBloomPass, ShaderPass, OutputPass for post-processing).
- Copyright © 2010-2026 three.js authors. The MIT License.

## Anime.js

- Package: `animejs` (the timeline behind the spec's tracks).
- Copyright (c) 2025 Julian Garnier. The MIT License.

## The MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

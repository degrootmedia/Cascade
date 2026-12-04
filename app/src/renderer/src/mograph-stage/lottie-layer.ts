/**
 * A Lottie animation on the stage. It never plays by itself: `show(ms)` goes
 * to the frame that moment of the animation holds and stops there, so the
 * recorder gets the frame the video's time asks for.
 *
 * The player is lottie-web's light build: shapes drawn as SVG, and no
 * expressions, so nothing inside an animation file is ever run as script.
 * It, and the starter animations, are loaded only when a spec uses them.
 */
import { LIBRARY, LOTTIE_PREFIX } from "../../../shared/mograph/library.js";
import { inspectLottie, tintLottie, type LottieInfo } from "../../../shared/mograph/lottie-file.js";

export interface LottieLayer extends LottieInfo {
  /** Show the frame at `ms` of the animation's own time. Past its end it starts again (`loop`) or holds its last frame. */
  show(ms: number, loop: boolean): void;
  dispose(): void;
}

/** The starter animations that ship with the app, by id: each its own file, fetched on first use. */
const STARTERS: Record<string, () => Promise<{ default: unknown }>> = {
  loader: () => import("../../../shared/mograph/library/lottie/loader.json"),
  checkmark: () => import("../../../shared/mograph/library/lottie/checkmark.json"),
  sparkle: () => import("../../../shared/mograph/library/lottie/sparkle.json"),
  arrow: () => import("../../../shared/mograph/library/lottie/arrow.json"),
  underline: () => import("../../../shared/mograph/library/lottie/underline.json"),
};

/** How long an animation may take to say it is ready. Its data is already here, so this is only ever reached by a file the player gave up on. */
const LOAD_TIMEOUT_MS = 8000;

/** Whether every starter in the manifest can be loaded here (a test asks). */
export const missingStarters = (): string[] => LIBRARY.lottie.map((e) => e.id).filter((id) => !STARTERS[id]);

/** The animation a spec names: a starter ("lottie:checkmark") or a file of the project. */
export async function lottieData(src: string, assetUrl: (rel: string) => string): Promise<unknown> {
  if (src.startsWith(LOTTIE_PREFIX)) {
    const starter = STARTERS[src.slice(LOTTIE_PREFIX.length)];
    if (!starter) throw new Error(`there is no built-in animation "${src}"`);
    return (await starter()).default;
  }
  const res = await fetch(assetUrl(src));
  if (!res.ok) throw new Error(`the file could not be read (${res.status})`);
  return res.json();
}

export async function createLottieLayer(holder: HTMLElement, data: unknown, tint?: { r: number; g: number; b: number }): Promise<LottieLayer> {
  const info = inspectLottie(data);
  if (!info.ok) throw new Error(info.error);
  const { default: lottie } = await import("lottie-web/build/player/lottie_light");
  // The player changes the document it is given, and one starter may be on the stage twice: each layer gets its own copy.
  const animationData = tint ? tintLottie(data, tint) : structuredClone(data);
  const anim = lottie.loadAnimation({ container: holder, renderer: "svg", loop: false, autoplay: false, animationData, rendererSettings: { preserveAspectRatio: "xMidYMid meet" } });
  // The player swallows a file it cannot set up (it only fires an event, before anyone can listen), and
  // then never says it is ready. So: ready within a few seconds, with something drawn, or it is said out loud.
  if (!anim.isLoaded) {
    const ready = await Promise.race([new Promise<boolean>((resolve) => anim.addEventListener("DOMLoaded", () => resolve(true))), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LOAD_TIMEOUT_MS))]);
    if (!ready) {
      anim.destroy();
      throw new Error("the player could not set this animation up");
    }
  }
  if (!holder.querySelector("svg g")) {
    anim.destroy();
    throw new Error("the player found nothing in this animation that it can draw");
  }
  anim.setSubframe(true);
  let shown = -1;
  return {
    ...info,
    show(ms, loop) {
      const at = (Math.max(0, ms) / 1000) * info.fps;
      // The last frame is just short of the length: at the length itself a loop is back on its first.
      const frame = loop ? at % info.frames : Math.min(at, info.frames - 0.01);
      if (frame === shown) return;
      shown = frame;
      anim.goToAndStop(frame, true);
    },
    dispose() {
      anim.destroy();
    },
  };
}

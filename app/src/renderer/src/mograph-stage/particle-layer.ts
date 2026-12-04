/**
 * A particle layer on the stage, drawn by tsParticles and driven by the
 * video's time. tsParticles is made to run by the clock; here it never does:
 *
 *   - its own frame loop is never started, and cannot be (see `tame`);
 *   - the simulation advances in fixed steps (PARTICLE_STEP_MS), so an instant
 *     of the video is always the same number of steps from the start;
 *   - every random number comes from a generator seeded per layer, so those
 *     steps always give the same particles.
 *
 * Going forward takes the steps in between; going back starts again from the
 * seed. That is what makes a frame of an export repeat exactly.
 *
 * The slim bundle is used, as it covers everything the presets need except the
 * sway of snow, ash and embers: that is the wobble updater, which otherwise
 * only comes with the full bundle, so it is added on its own.
 */
import type { Container, Engine } from "@tsparticles/engine";
import { seeded } from "../../../shared/mograph/easing.js";
import { LIBRARY } from "../../../shared/mograph/library.js";
import { PARTICLE_STEP_MS, particleSteps, type PresetFile } from "../../../shared/mograph/particles.js";

/** The presets that ship with the app, by name: each its own file, fetched on first use. */
const PRESETS: Record<string, () => Promise<{ default: unknown }>> = {
  dust: () => import("../../../shared/mograph/library/particles/dust.json"),
  embers: () => import("../../../shared/mograph/library/particles/embers.json"),
  snow: () => import("../../../shared/mograph/library/particles/snow.json"),
  ash: () => import("../../../shared/mograph/library/particles/ash.json"),
};

/** The presets of the manifest that cannot be loaded here (a test asks). */
export const missingPresets = (): string[] => LIBRARY.particles.map((e) => e.id).filter((id) => !PRESETS[id]);

export async function particlePreset(name: string): Promise<PresetFile> {
  const preset = PRESETS[name];
  if (!preset) throw new Error(`there is no particle preset "${name}"`);
  return (await preset()).default as PresetFile;
}

export interface ParticleLayer {
  /** Ask for the particles as they are at `ms` of the video. Drawn when `settle()` resolves. */
  seek(ms: number): void;
  settle(): Promise<void>;
  dispose(): void;
}

interface Lib {
  engine: Engine;
  setRandom: (rnd?: () => number) => void;
}

let lib: Promise<Lib> | null = null;
function load(): Promise<Lib> {
  lib ??= (async () => {
    const [{ tsParticles, setRandom }, { loadSlim }, { loadWobbleUpdater }] = await Promise.all([import("@tsparticles/engine"), import("@tsparticles/slim"), import("@tsparticles/updater-wobble")]);
    await loadSlim(tsParticles);
    await loadWobbleUpdater(tsParticles);
    return { engine: tsParticles, setRandom };
  })();
  // A load that failed is tried again by the next layer.
  lib.catch(() => (lib = null));
  return lib;
}

/**
 * tsParticles has one random generator for every layer, and starting a layer
 * takes several turns of the event loop. So everything that draws random
 * numbers runs here, one job at a time, with that layer's generator in place.
 */
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T> | T): Promise<T> {
  const run = line.then(job);
  line = run.catch(() => undefined);
  return run;
}

/**
 * Take away every way the layer could change on its own.
 *
 *   - Its frame loop only ever starts through `play` and `draw`.
 *   - It watches its canvas for a change of size, and half a second later (by
 *     the clock) rescales its particles and adds or removes some with random
 *     numbers of its own. Switching resizing off in the options does not stop
 *     that (tsParticles 3.9 looks whether the option is there, not whether it
 *     is on), so the method it ends in is taken away. A layer keeps the size
 *     it was made with: a new size is a new layer (stage.ts).
 */
function tame(container: Container): void {
  const own = container as unknown as { play: () => void; draw: () => void; canvas: { windowResize: () => Promise<void> } };
  own.play = () => undefined;
  own.draw = () => undefined;
  own.canvas.windowResize = () => Promise.resolve();
}

const STEP = { value: PARTICLE_STEP_MS, factor: (60 * PARTICLE_STEP_MS) / 1000 };
const STILL = { value: 0, factor: 0 };
/** How long the simulation runs before it gives the page a turn. */
const SLICE_MS = 30;
let layers = 0;

export async function createParticleLayer(holder: HTMLElement, options: Record<string, unknown>, seed: number): Promise<ParticleLayer> {
  const { engine, setRandom } = await load();
  const id = `mograph-particles-${++layers}`;
  holder.id = id;
  let random = seeded(seed);
  let steps = 0;
  let wanted = 0;
  let gone = false;
  /** Whether the canvas shows the particles as they are after `steps` steps. */
  let painted = true;

  /** Run a piece of the simulation with this layer's random numbers. */
  const withSeed = async <T>(job: () => Promise<T> | T): Promise<T> => {
    setRandom(random);
    try {
      return await job();
    } finally {
      setRandom();
    }
  };

  const container = await inTurn(() =>
    withSeed(async () => {
      const made = await engine.load({ id, element: holder, options });
      if (!made) throw new Error("the particle layer could not start");
      tame(made);
      // The particles as they are before any time has passed.
      made.particles.draw(STILL);
      return made;
    })
  );

  /** Back to the start: the same seed gives the same particles in the same places. */
  const restart = (): Promise<void> =>
    withSeed(async () => {
      random = seeded(seed);
      setRandom(random);
      await container.refresh();
      tame(container);
      container.particles.draw(STILL);
      steps = 0;
      painted = true;
    });

  /**
   * Step forward to the instant wanted. A long way (a jump far into a long
   * video) is done in slices, so the page stays alive meanwhile; and the
   * instant wanted is read again after each slice, so a newer seek is not
   * kept waiting behind an old one. The clock only decides when to pause:
   * the particles depend on the number of steps alone.
   */
  const advance = (): Promise<void> =>
    withSeed(async () => {
      let since = performance.now();
      while (steps < wanted - 1) {
        container.particles.update(STEP);
        steps++;
        painted = false;
        if ((steps & 63) === 0 && performance.now() - since > SLICE_MS) {
          await new Promise<void>((resolve) => setTimeout(resolve));
          if (gone) return;
          since = performance.now();
        }
      }
      if (steps === wanted - 1) {
        container.particles.draw(STEP); // the last step, and the picture of it
        steps++;
        painted = true;
      }
    });

  let job: Promise<void> = Promise.resolve();
  let queued = false;
  return {
    seek(ms) {
      wanted = particleSteps(ms);
      // One job serves every seek that arrives before it runs: it goes to the latest instant asked for.
      // (Also queued when `steps` already matches: a job that is running may be on its way elsewhere.)
      if (queued) return;
      queued = true;
      job = inTurn(async () => {
        queued = false;
        if (gone) return;
        // Back in time, or at an instant that was stepped past without being drawn: from the start again.
        if (wanted < steps || (wanted === steps && !painted)) await restart();
        await advance();
        // The instant moved back while this was on its way: the job queued behind this one starts over.
      }).catch(() => undefined);
    },
    settle: () => job,
    dispose() {
      gone = true;
      void inTurn(() => container.destroy());
    },
  };
}

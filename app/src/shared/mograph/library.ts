/**
 * What the Mograph renderer ships with: the starter Lottie animations and the
 * particle presets, by name. The files and where each came from are listed in
 * library/manifest.json; the stage page loads the files themselves.
 */
import manifest from "./library/manifest.json";

export interface LibraryEntry {
  id: string;
  /** Path under library/. */
  file: string;
  what: string;
  source: string;
  license: string;
  /** Lottie starters: the animation's own width and height, how long one run is, and whether it is made to repeat. */
  size?: number[];
  ms?: number;
  loops?: boolean;
}

export const LIBRARY: { lottie: LibraryEntry[]; particles: LibraryEntry[] } = manifest;

/** A bundled animation is named in a spec as "lottie:<id>". */
export const LOTTIE_PREFIX = "lottie:";
export const LOTTIE_STARTERS: string[] = LIBRARY.lottie.map((e) => e.id);
export const PARTICLE_PRESETS: string[] = LIBRARY.particles.map((e) => e.id);

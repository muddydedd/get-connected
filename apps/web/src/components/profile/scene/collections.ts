import type { ParticleSpec } from './kit'
import type { SweepSpec } from './GlintSweep'

/**
 * Effect layers of the two exclusive scenes (Phase 09, P09.02-P09.04).
 *
 * Each collection is a short data list: subtle, transient details that live
 * only inside the cover banner. The static cover art (tape.png / sword.png)
 * is always underneath at its exact supplied crop and saturation, so with
 * effects off, reduced motion or no WebGL the banner is the untouched asset.
 *
 * Crimson Samurai (P09.03): restrained embers rising from the lower edge and
 * a single blade glint that runs along the katana plus a faint red edge
 * sheen. Nothing floats outside the banner; no characters are redrawn.
 *
 * Sakura Cassette (P09.02): a wide liquid highlight, a thin ribbon sweep,
 * falling petals, a few rising hearts, twinkling sparkles and soft drifting
 * cloud puffs. All of them stay low-opacity cover details.
 */

/** Crimson Samurai particle layers. */
export const SAMURAI_PARTICLES: readonly ParticleSpec[] = [
  {
    id: 'embers',
    shape: 'soft',
    color: '#ff6a4f',
    count: 22,
    size: 4,
    opacity: 0.5,
    drift: 'rise',
    speed: 0.12,
    sway: 0.03,
    additive: true,
    region: { x0: 0.04, x1: 0.96, y0: 0.06, y1: 0.94 },
  },
  {
    id: 'edge-embers',
    shape: 'spark',
    color: '#ff8f7a',
    count: 7,
    size: 6,
    opacity: 0.36,
    drift: 'rise',
    speed: 0.17,
    sway: 0.045,
    additive: true,
    region: { x0: 0.5, x1: 0.98, y0: 0.18, y1: 0.95 },
  },
]

/** Crimson Samurai highlight sweeps: one blade glint, one faint red edge sheen. */
export const SAMURAI_SWEEPS: readonly SweepSpec[] = [
  {
    id: 'blade-glint',
    color: '#ffe1dc',
    width: 230,
    height: 9,
    angle: 0.6,
    from: [0.06, 0.8],
    to: [0.94, 0.18],
    period: 6.4,
    duration: 1.05,
    opacity: 0.7,
    additive: true,
  },
  {
    id: 'edge-sheen',
    color: '#ff3d4f',
    width: 300,
    height: 16,
    angle: 0.6,
    from: [0.04, 0.88],
    to: [0.96, 0.26],
    period: 9.5,
    duration: 1.7,
    opacity: 0.24,
    additive: true,
  },
]

/** Sakura Cassette particle layers: petals, hearts, sparkles and clouds. */
export const SAKURA_PARTICLES: readonly ParticleSpec[] = [
  {
    id: 'petals',
    shape: 'petal',
    color: '#ffc4d8',
    count: 12,
    size: 9,
    opacity: 0.62,
    drift: 'fall',
    speed: 0.085,
    sway: 0.05,
    additive: false,
    region: { x0: 0.05, x1: 0.95, y0: 0.04, y1: 0.96 },
  },
  {
    id: 'hearts',
    shape: 'heart',
    color: '#ff9fbf',
    count: 5,
    size: 8,
    opacity: 0.42,
    drift: 'rise',
    speed: 0.06,
    sway: 0.035,
    additive: false,
    region: { x0: 0.14, x1: 0.86, y0: 0.1, y1: 0.9 },
  },
  {
    id: 'sparkles',
    shape: 'spark',
    color: '#fff1f6',
    count: 9,
    size: 6,
    opacity: 0.55,
    drift: 'twinkle',
    speed: 0.26,
    sway: 0.02,
    additive: true,
    region: { x0: 0.08, x1: 0.92, y0: 0.08, y1: 0.9 },
  },
  {
    id: 'clouds',
    shape: 'cloud',
    color: '#ffe3ec',
    count: 4,
    size: 64,
    opacity: 0.16,
    drift: 'drift',
    speed: 0.035,
    sway: 0.02,
    additive: false,
    region: { x0: 0.1, x1: 0.9, y0: 0.14, y1: 0.72 },
  },
]

/** Sakura Cassette highlight sweeps: a liquid highlight and a thin ribbon. */
export const SAKURA_SWEEPS: readonly SweepSpec[] = [
  {
    id: 'liquid-highlight',
    color: '#fff0f5',
    width: 190,
    height: 26,
    angle: -0.18,
    from: [0.08, 0.34],
    to: [0.92, 0.3],
    period: 5.6,
    duration: 1.5,
    opacity: 0.34,
    additive: true,
  },
  {
    id: 'ribbon',
    color: '#ffb3cb',
    width: 260,
    height: 7,
    angle: -0.42,
    from: [0.02, 0.86],
    to: [0.98, 0.3],
    period: 7.6,
    duration: 1.9,
    opacity: 0.5,
    additive: true,
  },
]

export const SCENE_LAYERS = {
  crimson: { particles: SAMURAI_PARTICLES, sweeps: SAMURAI_SWEEPS },
  sakura: { particles: SAKURA_PARTICLES, sweeps: SAKURA_SWEEPS },
} as const

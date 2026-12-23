import type { ProfileCollection } from '@getconnected/contracts'

/**
 * Exclusive profile scene registry (Phase 09, P09.02-P09.04).
 *
 * Two original collections exist. Everything visual that differs between
 * them (cover art, badge glyph, tinted surface, scene component) is looked
 * up here so the profile components stay collection-agnostic. This module
 * has no WebGL or React dependency and is safe to import from anywhere.
 */
export interface SceneSpec {
  readonly key: ProfileCollection
  /** Short slug used in class names and data attributes. */
  readonly slug: 'samurai' | 'sakura'
  readonly label: string
  /** Cover art served from /art (the exact kit assets, never modified). */
  readonly cover: string
  /** Short human description of the cover for assistive technology. */
  readonly coverAlt: string
  /** Badge glyph: the small pixel sword or the pixel bow. */
  readonly badge: 'sword' | 'bow'
}

export const PROFILE_SCENES: Readonly<Record<ProfileCollection, SceneSpec>> = {
  CRIMSON_SAMURAI: {
    key: 'CRIMSON_SAMURAI',
    slug: 'samurai',
    label: 'Crimson Samurai',
    cover: '/art/sword.png',
    coverAlt: 'Crimson Samurai cover: a black katana with a red edge',
    badge: 'sword',
  },
  SAKURA_CASSETTE: {
    key: 'SAKURA_CASSETTE',
    slug: 'sakura',
    label: 'Sakura Cassette',
    cover: '/art/tape.png',
    coverAlt: 'Sakura Cassette cover: a pink getconnected cassette tape',
    badge: 'bow',
  },
}

/** Collection used for a profile that carries no collection (basic viewer). */
export const BASIC_SCENE: SceneSpec = PROFILE_SCENES.CRIMSON_SAMURAI

/**
 * Resolves the collection for display. `null` means the server withheld the
 * exclusive collection from a basic viewer (P09.01): the page then shows the
 * plain cover and never a live scene.
 */
export function sceneForCollection(collection: ProfileCollection | null | undefined): SceneSpec {
  if (!collection) return BASIC_SCENE
  return PROFILE_SCENES[collection] ?? BASIC_SCENE
}

export type SceneMode = 'static' | 'live'

export interface SceneModeInput {
  /** Collection the server sent; null for a basic (non-entitled) profile. */
  readonly collection: ProfileCollection | null | undefined
  /** The viewed member's own effects preference. */
  readonly profileEffectsEnabled: boolean
  /** The signed-in viewer's stored "reduce motion" preference. */
  readonly viewerReduceMotion: boolean
  /** `prefers-reduced-motion: reduce` on this device. */
  readonly systemReduceMotion: boolean
  /** WebGL is available in this browser (checked before mounting). */
  readonly webglAvailable: boolean
  /** The WebGL context was lost; the cover stays on the static version. */
  readonly contextLost: boolean
}

/**
 * The motion-safe rule for the live profile scene (P09.04).
 *
 * The live scene mounts only when every condition holds: the profile carries
 * an exclusive collection (entitlement), the member left effects on, neither
 * the viewer's stored preference nor the operating system asks for reduced
 * motion, WebGL is available and no context loss has occurred. In every other
 * case the cover renders the untouched static artwork (the same asset at
 * rest, with its scanline overlay).
 */
export function resolveSceneMode(input: SceneModeInput): SceneMode {
  if (!input.collection) return 'static'
  if (!input.profileEffectsEnabled) return 'static'
  if (input.viewerReduceMotion || input.systemReduceMotion) return 'static'
  if (!input.webglAvailable || input.contextLost) return 'static'
  return 'live'
}

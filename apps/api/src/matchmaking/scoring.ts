import { MATCH_WEIGHT_HOBBIES, MATCH_WEIGHT_INTERESTS } from '@getconnected/contracts'

/**
 * Pure matchmaking scoring (Phase 12, P12.03 / P12.04).
 *
 * No I/O, no clock, no randomness of its own: the caller injects a seeded RNG
 * and a fake clock so every ranking decision is deterministic under test.
 */

export interface MatchProfileInput {
  /** Normalized interest slugs (already de-duplicated). */
  readonly interests: readonly string[]
  /** Normalized hobby slugs (already de-duplicated). */
  readonly hobbies: readonly string[]
  /**
   * Matching pool by age (Phase 22, P22.02). Guests carry no date of birth
   * and sit in the adult pool pending the owner's guest-age decision, so a
   * guest never enters a minor's room.
   */
  readonly ageGroup?: 'minor' | 'adult' | null
}

export type Rng = () => number

/** Normalizes raw interest / hobby values into a sorted, de-duplicated set. */
export function normalizeSlugSet(values: readonly (string | null | undefined)[]): string[] {
  const set = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const slug = value.trim().toLowerCase()
    if (slug.length > 0) set.add(slug)
  }
  return [...set].sort()
}

/** Jaccard index J(A,B) = |A∩B| / |A∪B|. Empty union counts as 0. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let intersection = 0
  for (const value of small) if (large.has(value)) intersection += 1
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * Similarity of two principals (P12.03):
 *
 *   comparable(field) <=> both sides have at least one entry in that field
 *   score = sum(weight * J(field)) / sum(weight) over comparable fields
 *
 * With both fields comparable this is exactly 0.60 * J(interests) + 0.40 *
 * J(hobbies). A field missing on either side is omitted and the remaining
 * weights are renormalized (so interests alone contribute J(interests)).
 * Returns null when no field is comparable: the pair is still eligible and is
 * sampled randomly instead of being excluded.
 */
export function profileSimilarity(a: MatchProfileInput, b: MatchProfileInput): number | null {
  return setSimilarity(
    { interests: new Set(a.interests), hobbies: new Set(a.hobbies) },
    { interests: new Set(b.interests), hobbies: new Set(b.hobbies) },
  )
}

interface SlugSets {
  readonly interests: ReadonlySet<string>
  readonly hobbies: ReadonlySet<string>
}

function setSimilarity(a: SlugSets, b: SlugSets): number | null {
  let weighted = 0
  let weightSum = 0
  if (a.interests.size > 0 && b.interests.size > 0) {
    weighted += MATCH_WEIGHT_INTERESTS * jaccard(a.interests, b.interests)
    weightSum += MATCH_WEIGHT_INTERESTS
  }
  if (a.hobbies.size > 0 && b.hobbies.size > 0) {
    weighted += MATCH_WEIGHT_HOBBIES * jaccard(a.hobbies, b.hobbies)
    weightSum += MATCH_WEIGHT_HOBBIES
  }
  if (weightSum === 0) return null
  // Clamp floating-point dust so equal inputs always compare equal.
  return Math.round((weighted / weightSum) * 1e12) / 1e12
}

/**
 * Similarity of a whole participant set: the mean of the comparable pairwise
 * similarities (Squad = mean over its up-to-six pairs). Null when no pair is
 * comparable. The caller checks blocks separately for every pair.
 */
export function groupSimilarity(profiles: readonly MatchProfileInput[]): number | null {
  const sets: SlugSets[] = profiles.map((profile) => ({
    interests: new Set(profile.interests),
    hobbies: new Set(profile.hobbies),
  }))
  let sum = 0
  let count = 0
  for (let i = 0; i < sets.length; i += 1) {
    for (let j = i + 1; j < sets.length; j += 1) {
      const score = setSimilarity(sets[i]!, sets[j]!)
      if (score === null) continue
      sum += score
      count += 1
    }
  }
  if (count === 0) return null
  return Math.round((sum / count) * 1e12) / 1e12
}

/** Precomputed similarity matrix for repeated lookups inside one cycle. */
export interface SimilarityIndex {
  /** Pairwise similarity, or null when the pair has no comparable field. */
  between(a: string, b: string): number | null
  /** Mean similarity of `candidate` to every member of `selected` (null if none comparable). */
  meanTo(candidate: string, selected: readonly string[]): number | null
}

/**
 * Builds a similarity index over queued principals. `profiles` maps a
 * principal ref to its normalized slug sets, or null when it has no data
 * (guests, members without interests or hobbies).
 */
export function buildSimilarityIndex(
  profiles: ReadonlyMap<string, MatchProfileInput | null>,
): SimilarityIndex {
  const cache = new Map<string, number | null>()
  const setsCache = new Map<string, SlugSets | null>()
  for (const [ref, profile] of profiles) {
    setsCache.set(
      ref,
      profile && (profile.interests.length > 0 || profile.hobbies.length > 0)
        ? { interests: new Set(profile.interests), hobbies: new Set(profile.hobbies) }
        : null,
    )
  }
  function between(a: string, b: string): number | null {
    if (a === b) return null
    const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`
    const cached = cache.get(key)
    if (cached !== undefined) return cached
    const left = setsCache.get(a)
    const right = setsCache.get(b)
    const score = left && right ? setSimilarity(left, right) : null
    cache.set(key, score)
    return score
  }
  function meanTo(candidate: string, selected: readonly string[]): number | null {
    let sum = 0
    let count = 0
    for (const other of selected) {
      const score = between(candidate, other)
      if (score === null) continue
      sum += score
      count += 1
    }
    if (count === 0) return null
    return Math.round((sum / count) * 1e12) / 1e12
  }
  return { between, meanTo }
}

/** Deterministic 32-bit PRNG (mulberry32): returns values in [0, 1). */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0 || 0x9e3779b9
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Uniform integer in [0, max) using the injected RNG. */
export function randomInt(rng: Rng, max: number): number {
  if (max <= 1) return 0
  return Math.min(max - 1, Math.floor(rng() * max))
}

/** Fisher-Yates shuffle returning a new array (input untouched). */
export function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = randomInt(rng, i + 1)
    const tmp = copy[i]!
    copy[i] = copy[j]!
    copy[j] = tmp
  }
  return copy
}

/** Picks a uniformly random element of a non-empty array using the injected RNG. */
export function sampleOne<T>(items: readonly T[], rng: Rng): T | undefined {
  if (items.length === 0) return undefined
  return items[randomInt(rng, items.length)]
}

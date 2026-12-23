import { describe, expect, it } from 'vitest'
import {
  buildSimilarityIndex,
  createSeededRng,
  groupSimilarity,
  jaccard,
  normalizeSlugSet,
  profileSimilarity,
  sampleOne,
  shuffled,
} from './scoring.js'

const profile = (interests: string[], hobbies: string[] = []) => ({ interests, hobbies })

describe('Phase 12 scoring (P12.03)', () => {
  it('computes J(A,B) = |A∩B| / |A∪B| and tolerates empty sets', () => {
    expect(
      jaccard(new Set(['gaming', 'music', 'anime']), new Set(['gaming', 'anime', 'movies'])),
    ).toBe(0.5)
    expect(jaccard(new Set(['gaming']), new Set(['gaming']))).toBe(1)
    expect(jaccard(new Set(['gaming']), new Set(['business']))).toBe(0)
    expect(jaccard(new Set(), new Set(['gaming']))).toBe(0)
    expect(jaccard(new Set(), new Set())).toBe(0)
  })

  it('normalizes sets (trim, case, duplicates, sorted)', () => {
    expect(normalizeSlugSet([' Gaming', 'anime', 'ANIME', '', null, 'music'])).toEqual([
      'anime',
      'gaming',
      'music',
    ])
  })

  it('weights interests 0.60 and hobbies 0.40 when both fields are comparable', () => {
    const anchor = profile(['gaming', 'music', 'anime'], ['football', 'photography'])
    const close = profile(['gaming', 'anime', 'movies'], ['football', 'chess'])
    // J(interests) = 2/4 = 0.5; J(hobbies) = 1/3
    // score = 0.60 * 0.5 + 0.40 * (1/3) = 0.3 + 0.13333... = 0.43333...
    expect(profileSimilarity(anchor, close)).toBeCloseTo(0.6 * 0.5 + 0.4 * (1 / 3), 10)
  })

  it('omits a field missing on either side and renormalizes the remaining weight', () => {
    const anchor = profile(['gaming', 'music', 'anime'], ['football'])
    // Hobbies not comparable (candidate has none): score = J(interests) alone.
    const noHobbies = profile(['gaming', 'anime', 'movies'], [])
    expect(profileSimilarity(anchor, noHobbies)).toBe(0.5)
    // Interests not comparable: score = J(hobbies) alone.
    const noInterests = profile([], ['football', 'chess'])
    expect(profileSimilarity(anchor, noInterests)).toBe(0.5)
    // Neither side has any field: null -> random fallback eligibility.
    expect(profileSimilarity(profile([], []), profile(['gaming'], ['chess']))).toBeNull()
    expect(profileSimilarity(profile([], []), profile([], []))).toBeNull()
  })

  it('ranks Gaming/Anime/Movies above Business/Finance/History for a Gaming/Music/Anime anchor', () => {
    const anchor = profile(['gaming', 'music', 'anime'], ['football', 'photography'])
    const shared = profile(['gaming', 'anime', 'movies'], ['football', 'chess'])
    const unrelated = profile(['business', 'finance', 'history'], ['football', 'photography'])
    const sharedScore = profileSimilarity(anchor, shared)!
    const unrelatedScore = profileSimilarity(anchor, unrelated)!
    expect(sharedScore).toBeGreaterThan(unrelatedScore)
    // Shared: 0.6 * 0.5 + 0.4 * (1/3); unrelated: 0.6 * 0 + 0.4 * 1 = 0.4
    expect(sharedScore).toBeCloseTo(0.7 - 0.4 * (2 / 3), 10)
    expect(unrelatedScore).toBeCloseTo(0.4, 10)
    // With no hobbies on either candidate the same ordering holds on interests alone.
    const sharedBare = profile(['gaming', 'anime', 'movies'])
    const unrelatedBare = profile(['business', 'finance', 'history'])
    expect(profileSimilarity(anchor, sharedBare)!).toBeGreaterThan(
      profileSimilarity(anchor, unrelatedBare)!,
    )
    expect(profileSimilarity(anchor, sharedBare)).toBe(0.5)
    expect(profileSimilarity(anchor, unrelatedBare)).toBe(0)
  })

  it('scores a Squad as the mean of comparable pairs (null when none comparable)', () => {
    const a = profile(['gaming', 'anime'], ['football'])
    const b = profile(['gaming', 'anime'], ['football']) // vs a: 1
    const c = profile(['gaming'], []) // vs a: 0.5, vs b: 0.5 -> but a vs b 1
    // pairs: a-b = 1, a-c = 0.5, b-c = 0.5 -> mean = 2/3
    expect(groupSimilarity([a, b, c])).toBeCloseTo(2 / 3, 10)
    // Adding an uncomparable member changes nothing: the pair is omitted.
    const d = profile([], [])
    expect(groupSimilarity([a, b, c, d])).toBeCloseTo(2 / 3, 10)
    // Nobody comparable -> null (random fallback, still eligible).
    expect(groupSimilarity([d, profile([], [])])).toBeNull()
    expect(groupSimilarity([])).toBeNull()
  })

  it('builds a reusable similarity index with the same numbers', () => {
    const index = buildSimilarityIndex(
      new Map<string, { interests: string[]; hobbies: string[] } | null>([
        ['m:a', profile(['gaming', 'music', 'anime'])],
        ['m:b', profile(['gaming', 'anime', 'movies'])],
        ['g:x', null],
      ]),
    )
    expect(index.between('m:a', 'm:b')).toBe(0.5)
    expect(index.between('m:b', 'm:a')).toBe(0.5)
    expect(index.between('m:a', 'g:x')).toBeNull()
    expect(index.between('m:a', 'm:a')).toBeNull()
    expect(index.meanTo('m:b', ['m:a'])).toBe(0.5)
    expect(index.meanTo('g:x', ['m:a', 'm:b'])).toBeNull()
  })
})

describe('Phase 12 random sampling helpers (P12.04)', () => {
  it('seeded RNG is deterministic and yields values in [0, 1)', () => {
    const first = createSeededRng(42)
    const second = createSeededRng(42)
    const values = Array.from({ length: 20 }, () => first())
    expect(Array.from({ length: 20 }, () => second())).toEqual(values)
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
    expect(values.some((value, i) => i > 0 && value !== values[0])).toBe(true)
  })

  it('shuffles a copy without touching the input and samples fairly across seeds', () => {
    const input = ['a', 'b', 'c', 'd']
    const out = shuffled(input, createSeededRng(7))
    expect(input).toEqual(['a', 'b', 'c', 'd'])
    expect([...out].sort()).toEqual(['a', 'b', 'c', 'd'])
    expect(shuffled(input, createSeededRng(7))).toEqual(out)

    // Fairness: sampling one of two equally ranked candidates over 400 seeds
    // picks each at least 35% of the time (expected 50%, p(miss) < 1e-12).
    let first = 0
    for (let seed = 1; seed <= 400; seed += 1) {
      const rng = createSeededRng(seed)
      if (sampleOne(shuffled(['x', 'y'], rng), rng) === 'x') first += 1
    }
    expect(first).toBeGreaterThan(140)
    expect(first).toBeLessThan(260)
    expect(sampleOne([], createSeededRng(1))).toBeUndefined()
  })
})

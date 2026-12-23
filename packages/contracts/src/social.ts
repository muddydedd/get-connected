/**
 * Social graph key helpers shared by the API, the database repositories and
 * their tests.
 *
 * Friendships, pending friend requests and DIRECT conversations are unique per
 * unordered pair of accounts. The pair key is the two internal user ids sorted
 * ascending and joined with ':' — the same rule enforced by check constraints
 * in the phase_02 migration (`LEAST(...) || ':' || GREATEST(...)`).
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const PAIR_KEY_SEPARATOR = ':'

export function canonicalPairKey(first: string, second: string): string {
  if (!UUID_PATTERN.test(first) || !UUID_PATTERN.test(second)) {
    throw new Error('Pair keys are built from internal UUID user ids')
  }
  if (first === second) throw new Error('A pair requires two different accounts')
  return first < second ? `${first}:${second}` : `${second}:${first}`
}

export function parsePairKey(pairKey: string): [string, string] | null {
  const parts = pairKey.split(PAIR_KEY_SEPARATOR)
  if (parts.length !== 2) return null
  const [first, second] = parts
  if (
    !first ||
    !second ||
    !UUID_PATTERN.test(first) ||
    !UUID_PATTERN.test(second) ||
    first >= second
  )
    return null
  return [first, second]
}

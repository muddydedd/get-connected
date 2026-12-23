import { describe, expect, it } from 'vitest'
import {
  ACCOUNT_TAG_ALPHABET,
  ACCOUNT_TAG_LENGTH,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LENGTH,
  normalizeRecoveryCode,
} from '@getconnected/contracts'
import {
  ARGON2ID_OPTIONS,
  generateAccountTag,
  generateRecoveryCode,
  generateRecoveryCodes,
  hashSecret,
  verifySecret,
  type RandomIndex,
} from './security.js'

// ---------------------------------------------------------------------------
// P06.04 / P06.06 - Argon2id hashing
// ---------------------------------------------------------------------------

describe('Argon2id secret hashing (P06.04, P06.06)', () => {
  it('uses Argon2id with the documented parameters and a random salt', async () => {
    const first = await hashSecret('MuddyPass1')
    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
    expect(ARGON2ID_OPTIONS).toMatchObject({
      algorithm: 2,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      outputLen: 32,
    })
    expect(first).not.toContain('MuddyPass1')
  }, 20_000)

  it('produces different hashes (distinct salts) for the same secret', async () => {
    const [a, b, c] = await Promise.all([
      hashSecret('MuddyPass1'),
      hashSecret('MuddyPass1'),
      hashSecret('biryani'),
    ])
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
    const saltOf = (hash: string) => hash.split('$')[4]
    expect(saltOf(a)).not.toBe(saltOf(b))
    expect(a).not.toContain('biryani')
  }, 20_000)

  it('verifies only the matching secret and never throws on malformed hashes', async () => {
    const hash = await hashSecret('biryani')
    expect(await verifySecret(hash, 'biryani')).toBe(true)
    expect(await verifySecret(hash, 'Biryani')).toBe(false)
    expect(await verifySecret(hash, '')).toBe(false)
    expect(await verifySecret('not-a-hash', 'biryani')).toBe(false)
    expect(await verifySecret('', 'biryani')).toBe(false)
  }, 20_000)
})

// ---------------------------------------------------------------------------
// P06.05 - uniformly random account tags
// ---------------------------------------------------------------------------

describe('account tag generation (P06.05)', () => {
  it('draws four symbols from the 36-symbol uppercase alphabet', () => {
    expect(ACCOUNT_TAG_ALPHABET).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789')
    expect(ACCOUNT_TAG_LENGTH).toBe(4)
    for (let i = 0; i < 200; i += 1) {
      const tag = generateAccountTag()
      expect(tag).toMatch(/^[A-Z0-9]{4}$/)
    }
  })

  it('preserves leading zeros and numeric, alphabetic and mixed tags', () => {
    const fixed =
      (indices: number[]): RandomIndex =>
      (maxExclusive) => {
        const next = indices.shift()
        if (next === undefined || next >= maxExclusive) throw new Error('bad test index')
        return next
      }
    // Alphabet index 26..35 are digits 0..9.
    expect(generateAccountTag(fixed([26, 26, 26, 33]))).toBe('0007')
    expect(generateAccountTag(fixed([35, 35, 33, 26]))).toBe('9970')
    expect(generateAccountTag(fixed([0, 25, 25, 0]))).toBe('AZZA')
    expect(generateAccountTag(fixed([25, 30, 20, 18]))).toBe('Z4US') // 26..35 map to 0..9
    expect(generateAccountTag(fixed([25, 35, 20, 18]))).toBe('Z9US')
    // Leading zero survives as text: the value is not parsed as a number.
    expect(generateAccountTag(fixed([26, 26, 0, 1]))).toBe('00AB')
  })

  it('asks the randomness source for exactly the alphabet size each time', () => {
    const maxima: number[] = []
    const tag = generateAccountTag((maxExclusive) => {
      maxima.push(maxExclusive)
      return 0
    })
    expect(tag).toBe('AAAA')
    expect(maxima).toEqual([36, 36, 36, 36])
  })

  it('rejects out-of-range randomness instead of silently wrapping', () => {
    expect(() => generateAccountTag(() => 36)).toThrow(RangeError)
    expect(() => generateAccountTag(() => -1)).toThrow(RangeError)
    expect(() => generateAccountTag(() => 1.5)).toThrow(RangeError)
    expect(() => generateAccountTag(() => Number.NaN)).toThrow(RangeError)
  })

  it('is spread across the alphabet with no obvious bias (smoke sample)', () => {
    const counts = new Map<string, number>()
    const total = 4000
    for (let i = 0; i < total; i += 1) {
      for (const symbol of generateAccountTag()) {
        counts.set(symbol, (counts.get(symbol) ?? 0) + 1)
      }
    }
    expect(counts.size).toBe(36)
    const expected = (total * 4) / 36
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(expected * 0.6)
      expect(count).toBeLessThan(expected * 1.4)
    }
  })
})

// ---------------------------------------------------------------------------
// P06.06 - high-entropy recovery codes
// ---------------------------------------------------------------------------

describe('recovery code generation (P06.06)', () => {
  it('formats 12 unambiguous symbols as XXXX-XXXX-XXXX', () => {
    expect(RECOVERY_CODE_LENGTH).toBe(12)
    const code = generateRecoveryCode()
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    expect(normalizeRecoveryCode(code)).toHaveLength(12)
    for (const symbol of code.replace(/-/g, '')) {
      expect(RECOVERY_CODE_ALPHABET).toContain(symbol)
    }
    expect(RECOVERY_CODE_ALPHABET).toHaveLength(32)
  })

  it('creates a fresh set of 8 distinct codes from independent draws', () => {
    expect(RECOVERY_CODE_COUNT).toBe(8)
    const codes = generateRecoveryCodes()
    expect(codes).toHaveLength(8)
    expect(new Set(codes).size).toBe(8)
    const roundTrip = codes.map((code) => normalizeRecoveryCode(code))
    expect(new Set(roundTrip).size).toBe(8)
  })

  it('redraws when the randomness source repeats a code', () => {
    const sequence = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const codes = generateRecoveryCodes(2, (maxExclusive) => {
      expect(maxExclusive).toBe(32)
      return sequence.shift() ?? 0
    })
    expect(codes).toEqual(['AAAA-AAAA-AAAA', 'BAAA-AAAA-AAAA'])
  })

  it('refuses to return a short set when the source cannot produce distinct codes', () => {
    expect(() => generateRecoveryCodes(2, () => 0)).toThrow(
      'Could not generate distinct recovery codes',
    )
  })
})

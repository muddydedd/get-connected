import { randomInt } from 'node:crypto'
import { hash, verify, type Algorithm } from '@node-rs/argon2'
import {
  ACCOUNT_TAG_ALPHABET,
  ACCOUNT_TAG_LENGTH,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LENGTH,
  formatRecoveryCode,
} from '@getconnected/contracts'

/**
 * Credential primitives for Phase 06 (P06.04, P06.05, P06.06).
 *
 * - Passwords, recovery answers and recovery codes are hashed with Argon2id.
 *   Every call generates its own random salt, so two hashes of the same secret
 *   are always different.
 * - Account tags are drawn uniformly from 36 symbols with `crypto.randomInt`
 *   (rejection sampling inside Node; no modulo bias). They are built as text,
 *   so leading zeros such as `0007` survive.
 * - Recovery codes carry 60 bits of entropy (12 symbols from a 32-symbol
 *   unambiguous alphabet) and are shown once, grouped as XXXX-XXXX-XXXX.
 */

/** OWASP-recommended Argon2id parameters (19 MiB, 2 passes, 1 lane). */
export const ARGON2ID_OPTIONS = {
  // `Algorithm.Argon2id` (numeric enum value 2). Written as a literal because
  // the package ships an ambient const enum, which isolatedModules rejects.
  algorithm: 2 as Algorithm,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const

/** Hash a secret with Argon2id and a fresh random salt. */
export async function hashSecret(secret: string): Promise<string> {
  return hash(secret, ARGON2ID_OPTIONS)
}

/** Verify a secret against a stored Argon2id hash. Never throws on bad input. */
export async function verifySecret(secretHash: string, secret: string): Promise<boolean> {
  try {
    return await verify(secretHash, secret, ARGON2ID_OPTIONS)
  } catch {
    return false
  }
}

/**
 * Source of uniform indices in [0, maxExclusive). Defaults to
 * `crypto.randomInt`, which is unbiased; tests inject a deterministic source
 * to force collisions and leading-zero tags.
 */
export type RandomIndex = (maxExclusive: number) => number

const cryptoIndex: RandomIndex = (maxExclusive) => randomInt(maxExclusive)

function drawSymbols(alphabet: string, count: number, nextIndex: RandomIndex): string {
  let value = ''
  for (let i = 0; i < count; i += 1) {
    const index = nextIndex(alphabet.length)
    if (!Number.isInteger(index) || index < 0 || index >= alphabet.length) {
      throw new RangeError('Random index is outside the alphabet')
    }
    // String concatenation keeps leading zeros (never parsed as a number).
    value += alphabet.charAt(index)
  }
  return value
}

/** One uniformly random four-character tag (uppercase letters + digits). */
export function generateAccountTag(nextIndex: RandomIndex = cryptoIndex): string {
  return drawSymbols(ACCOUNT_TAG_ALPHABET, ACCOUNT_TAG_LENGTH, nextIndex)
}

/** One high-entropy recovery code formatted as XXXX-XXXX-XXXX. */
export function generateRecoveryCode(nextIndex: RandomIndex = cryptoIndex): string {
  return formatRecoveryCode(drawSymbols(RECOVERY_CODE_ALPHABET, RECOVERY_CODE_LENGTH, nextIndex))
}

/** A fresh set of distinct recovery codes (plain text, shown to the member once). */
export function generateRecoveryCodes(
  count: number = RECOVERY_CODE_COUNT,
  nextIndex: RandomIndex = cryptoIndex,
): string[] {
  const codes: string[] = []
  const seen = new Set<string>()
  let attempts = 0
  while (codes.length < count && attempts < count * 20) {
    attempts += 1
    const code = generateRecoveryCode(nextIndex)
    if (seen.has(code)) continue
    seen.add(code)
    codes.push(code)
  }
  if (codes.length < count) throw new Error('Could not generate distinct recovery codes')
  return codes
}

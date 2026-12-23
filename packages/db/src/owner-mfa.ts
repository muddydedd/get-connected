import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
} from 'node:crypto'
import {
  ADMIN_CODE_LENGTH,
  ADMIN_RECOVERY_CODE_COUNT,
  ADMIN_TOTP_ISSUER,
  ADMIN_TOTP_PERIOD_SECONDS,
  formatRecoveryCode,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_LENGTH,
} from '@getconnected/contracts'

/**
 * Owner MFA primitives (Phase 20, P20.01/P20.02). Shared by the API admin
 * service and the out-of-band owner CLI.
 *
 * - TOTP: RFC 6238, HMAC-SHA1, 30-second steps, 6 digits, base32 secret.
 * - Secret at rest: AES-256-GCM with a key derived from APP_SECRET
 *   (`SHA-256("getconnected:owner-mfa:v1:" + APP_SECRET)`); stored format
 *   `v1.<iv>.<tag>.<ciphertext>` (base64url). Plaintext secrets never leave
 *   the API process or the interactive CLI session, and are never logged.
 * - Recovery codes: 10 single-use 12-symbol codes from an unambiguous
 *   alphabet (XXXX-XXXX-XXXX); only Argon2id hashes are stored.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const ENC_PREFIX = 'v1'
const CODE_PATTERN = new RegExp(`^\\d{${ADMIN_CODE_LENGTH}}$`)

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  return output
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char)
    if (index < 0) throw new Error('Invalid base32 secret')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/** Fresh 160-bit TOTP secret, base32-encoded without padding. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

/** Ten single-use owner recovery codes (unhashed; show once, store hashes only). */
export function generateOwnerRecoveryCodes(count: number = ADMIN_RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>()
  while (codes.size < count) {
    let raw = ''
    for (let index = 0; index < RECOVERY_CODE_LENGTH; index += 1) {
      raw += RECOVERY_CODE_ALPHABET[randomInt(0, RECOVERY_CODE_ALPHABET.length)]
    }
    codes.add(formatRecoveryCode(raw))
  }
  return [...codes]
}

export function totpStepFor(nowMs: number): bigint {
  return BigInt(Math.floor(nowMs / 1000 / ADMIN_TOTP_PERIOD_SECONDS))
}

/** RFC 4226 HOTP value for one counter step. */
export function hotp(secret: string, counter: bigint, digits: number = ADMIN_CODE_LENGTH): string {
  const key = base32Decode(secret)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(counter)
  const digest = createHmac('sha1', key).update(message).digest()
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff)
  return String(binary % 10 ** digits).padStart(digits, '0')
}

/** Current TOTP code (used by tests and the owner CLI enrollment step). */
export function totpCode(secret: string, nowMs: number): string {
  return hotp(secret, totpStepFor(nowMs))
}

/**
 * Checks a 6-digit TOTP code against the current step and one adjacent step
 * on either side (clock skew). Returns the matched step so the caller can
 * atomically reject any replay of that step, or null when no step matches.
 */
export function matchTotpStep(secret: string, code: string, nowMs: number): bigint | null {
  const trimmed = code.trim()
  if (!CODE_PATTERN.test(trimmed)) return null
  const current = totpStepFor(nowMs)
  for (const delta of [0n, -1n, 1n]) {
    const step = current + delta
    if (step < 0n) continue
    if (hotp(secret, step) === trimmed) return step
  }
  return null
}

export function isTotpCodeShape(code: string): boolean {
  return CODE_PATTERN.test(code.trim())
}

export function otpauthUri(secret: string, accountLabel: string): string {
  const label = encodeURIComponent(`${ADMIN_TOTP_ISSUER}:${accountLabel}`)
  const params = new URLSearchParams({
    secret,
    issuer: ADMIN_TOTP_ISSUER,
    algorithm: 'SHA1',
    digits: String(ADMIN_CODE_LENGTH),
    period: String(ADMIN_TOTP_PERIOD_SECONDS),
  })
  return `otpauth://totp/${label}?${params.toString()}`
}

function encryptionKey(appSecret: string): Buffer {
  return createHash('sha256').update(`getconnected:owner-mfa:v1:${appSecret}`, 'utf8').digest()
}

/** AES-256-GCM encrypt a TOTP secret for storage. */
export function encryptTotpSecret(secret: string, appSecret: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(appSecret), iv)
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [
    ENC_PREFIX,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.')
}

/** Decrypts a stored TOTP secret; throws when the envelope or key is wrong. */
export function decryptTotpSecret(ciphertext: string, appSecret: string): string {
  const parts = ciphertext.split('.')
  if (parts.length !== 4 || parts[0] !== ENC_PREFIX) throw new Error('Unsupported secret envelope')
  const iv = Buffer.from(parts[1] ?? '', 'base64url')
  const tag = Buffer.from(parts[2] ?? '', 'base64url')
  const data = Buffer.from(parts[3] ?? '', 'base64url')
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Malformed secret envelope')
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(appSecret), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

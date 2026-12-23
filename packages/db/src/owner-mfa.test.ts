import { describe, expect, it } from 'vitest'
import {
  ADMIN_CODE_LENGTH,
  ADMIN_RECOVERY_CODE_COUNT,
  ADMIN_TOTP_ISSUER,
  ADMIN_TOTP_PERIOD_SECONDS,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_LENGTH,
} from '@getconnected/contracts'
import {
  base32Decode,
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateOwnerRecoveryCodes,
  generateTotpSecret,
  hotp,
  isTotpCodeShape,
  matchTotpStep,
  otpauthUri,
  totpCode,
  totpStepFor,
} from './owner-mfa.js'

// ---------------------------------------------------------------------------
// P20.01 - owner TOTP primitives (RFC 6238, SHA-1, 30-second steps)
// ---------------------------------------------------------------------------

describe('owner TOTP primitives (P20.01)', () => {
  it('base32 round-trips arbitrary bytes and rejects invalid symbols', () => {
    const bytes = Uint8Array.from([0x00, 0x01, 0x7f, 0x80, 0xff, 0x42])
    const encoded = base32Encode(bytes)
    expect(encoded).toMatch(/^[A-Z2-7]+$/)
    expect([...base32Decode(encoded)]).toEqual([...bytes])
    expect([...base32Decode(encoded.toLowerCase().replace(/(.{4})/g, '$1 '))]).toEqual([...bytes])
    expect(() => base32Decode('not-base32!')).toThrow(/Invalid base32 secret/)
  })

  it('matches the RFC 6238 SHA-1 test vectors (6-digit truncation)', () => {
    // RFC 6238 Appendix B uses the ASCII secret "12345678901234567890".
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'))
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
    expect(hotp(secret, totpStepFor(59_000))).toBe('287082')
    expect(hotp(secret, totpStepFor(1_111_111_109_000))).toBe('081804')
    expect(hotp(secret, totpStepFor(1_234_567_890_000))).toBe('005924')
    expect(hotp(secret, totpStepFor(2_000_000_000_000))).toBe('279037')
    expect(hotp(secret, totpStepFor(20_000_000_000_000))).toBe('353130')
  })

  it('issues fresh 160-bit base32 secrets and 6-digit codes', () => {
    const first = generateTotpSecret()
    const second = generateTotpSecret()
    expect(first).not.toBe(second)
    expect(first).toMatch(/^[A-Z2-7]{32}$/)
    expect(base32Decode(first)).toHaveLength(20)
    const now = Date.UTC(2026, 11, 21, 12, 0, 5)
    const code = totpCode(first, now)
    expect(code).toHaveLength(ADMIN_CODE_LENGTH)
    expect(isTotpCodeShape(code)).toBe(true)
    expect(isTotpCodeShape(' 123456 ')).toBe(true)
    expect(isTotpCodeShape('12345')).toBe(false)
    expect(isTotpCodeShape('12345a')).toBe(false)
  })

  it('accepts the current step and one adjacent step on either side only', () => {
    const secret = generateTotpSecret()
    const now = Date.UTC(2026, 11, 21, 12, 0, 5)
    const step = totpStepFor(now)
    const periodMs = ADMIN_TOTP_PERIOD_SECONDS * 1000
    expect(matchTotpStep(secret, hotp(secret, step), now)).toBe(step)
    expect(matchTotpStep(secret, ` ${hotp(secret, step)} `, now)).toBe(step)
    expect(matchTotpStep(secret, hotp(secret, step - 1n), now)).toBe(step - 1n)
    expect(matchTotpStep(secret, hotp(secret, step + 1n), now)).toBe(step + 1n)
    expect(matchTotpStep(secret, hotp(secret, step - 2n), now)).toBeNull()
    expect(matchTotpStep(secret, hotp(secret, step + 2n), now)).toBeNull()
    // The same code stops matching once the clock moves two periods on.
    const code = hotp(secret, step)
    expect(matchTotpStep(secret, code, now + 2 * periodMs)).toBeNull()
    // A code from another secret never matches, and malformed input is null.
    expect(matchTotpStep(generateTotpSecret(), code, now)).toBeNull()
    expect(matchTotpStep(secret, '12 34 56', now)).toBeNull()
    expect(matchTotpStep(secret, 'abcdef', now)).toBeNull()
  })

  it('builds an otpauth URI with the documented issuer, algorithm and period', () => {
    const uri = otpauthUri('JBSWY3DPEHPK3PXP', 'Muddy#4Y22')
    expect(uri.startsWith('otpauth://totp/')).toBe(true)
    const url = new URL(uri)
    expect(url.host).toBe('totp')
    expect(decodeURIComponent(url.pathname.slice(1))).toBe(`${ADMIN_TOTP_ISSUER}:Muddy#4Y22`)
    expect(url.searchParams.get('secret')).toBe('JBSWY3DPEHPK3PXP')
    expect(url.searchParams.get('issuer')).toBe(ADMIN_TOTP_ISSUER)
    expect(url.searchParams.get('algorithm')).toBe('SHA1')
    expect(url.searchParams.get('digits')).toBe(String(ADMIN_CODE_LENGTH))
    expect(url.searchParams.get('period')).toBe(String(ADMIN_TOTP_PERIOD_SECONDS))
  })
})

// ---------------------------------------------------------------------------
// P20.01 - recovery codes (single-use, unambiguous alphabet)
// ---------------------------------------------------------------------------

describe('owner recovery codes (P20.01)', () => {
  it('generates ten unique XXXX-XXXX-XXXX codes from the member alphabet', () => {
    const codes = generateOwnerRecoveryCodes()
    expect(codes).toHaveLength(ADMIN_RECOVERY_CODE_COUNT)
    expect(new Set(codes).size).toBe(ADMIN_RECOVERY_CODE_COUNT)
    const allowed = new Set(RECOVERY_CODE_ALPHABET.split(''))
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
      const symbols = code.replace(/-/g, '')
      expect(symbols).toHaveLength(RECOVERY_CODE_LENGTH)
      for (const symbol of symbols) expect(allowed.has(symbol)).toBe(true)
    }
  })

  it('honours a smaller count and never repeats itself across batches', () => {
    const first = generateOwnerRecoveryCodes(3)
    expect(first).toHaveLength(3)
    expect(new Set(first).size).toBe(3)
    const batch = new Set(generateOwnerRecoveryCodes(40))
    expect(batch.size).toBe(40)
  })
})

// ---------------------------------------------------------------------------
// P20.01/P20.02 - encrypted secret at rest
// ---------------------------------------------------------------------------

describe('encrypted TOTP secret at rest (P20.01, P20.02)', () => {
  const appSecret = 'test-app-secret-for-owner-mfa-unit-tests'

  it('round-trips through AES-256-GCM with a fresh IV per call', () => {
    const secret = generateTotpSecret()
    const first = encryptTotpSecret(secret, appSecret)
    const second = encryptTotpSecret(secret, appSecret)
    expect(first).not.toBe(second)
    expect(first).not.toContain(secret)
    expect(first.startsWith('v1.')).toBe(true)
    expect(first.split('.')).toHaveLength(4)
    expect(decryptTotpSecret(first, appSecret)).toBe(secret)
    expect(decryptTotpSecret(second, appSecret)).toBe(secret)
  })

  it('rejects a wrong key, tampered ciphertext, tampered tag and malformed envelopes', () => {
    const secret = generateTotpSecret()
    const envelope = encryptTotpSecret(secret, appSecret)
    expect(() => decryptTotpSecret(envelope, 'another-app-secret')).toThrow()
    const parts = envelope.split('.')
    const flip = (value: string) => {
      const first = value[0] === 'A' ? 'B' : 'A'
      return first + value.slice(1)
    }
    expect(() =>
      decryptTotpSecret([parts[0], parts[1], parts[2], flip(parts[3] ?? '')].join('.'), appSecret),
    ).toThrow()
    expect(() =>
      decryptTotpSecret([parts[0], parts[1], flip(parts[2] ?? ''), parts[3]].join('.'), appSecret),
    ).toThrow()
    expect(() => decryptTotpSecret('v2.a.b.c', appSecret)).toThrow(/Unsupported secret envelope/)
    expect(() => decryptTotpSecret('v1.only-two', appSecret)).toThrow(/Unsupported secret envelope/)
    expect(() => decryptTotpSecret('v1.AAAA.AAAA.AAAA', appSecret)).toThrow(
      /Malformed secret envelope/,
    )
  })
})

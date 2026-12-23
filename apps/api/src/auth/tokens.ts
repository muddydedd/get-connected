import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { SESSION_TOKEN_BYTES } from '@getconnected/contracts'

/**
 * Opaque token primitives (Phase 07).
 *
 * Session, reset and guest identifiers are 256-bit random values. Only their
 * SHA-256 hashes are stored (PostgreSQL for member sessions, live state keys
 * for reset sessions). Client addresses are never stored raw: throttling and
 * audit buckets use an HMAC with APP_SECRET.
 */

export function generateOpaqueToken(bytes: number = SESSION_TOKEN_BYTES): string {
  return randomBytes(bytes).toString('base64url')
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function hmacRef(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex').slice(0, 40)
}

/** Constant-time comparison of two short text values. */
export function safeEqual(first: string, second: string): boolean {
  const a = Buffer.from(first, 'utf8')
  const b = Buffer.from(second, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** Client address as seen by Express (`trust proxy` loopback only). */
export function clientAddress(req: {
  ip?: string | undefined
  socket: { remoteAddress?: string }
}) {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown'
}

/** Short, printable label of the browser that created a session. */
export function userAgentLabel(userAgent: string | undefined): string | null {
  if (!userAgent) return null
  const cleaned = userAgent.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  return cleaned.length === 0 ? null : cleaned.slice(0, 120)
}

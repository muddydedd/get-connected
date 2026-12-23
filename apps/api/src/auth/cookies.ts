/**
 * Cookie parsing and serialisation for the auth layer (Phase 07).
 *
 * Only the attributes the product needs are supported: HttpOnly, SameSite,
 * Path, Max-Age and Secure. No third-party cookie dependency is required.
 */

export interface CookieAttributes {
  httpOnly?: boolean
  sameSite?: 'Lax' | 'Strict'
  path?: string
  /** Omitted => browser-session cookie (no Max-Age / Expires). */
  maxAgeSeconds?: number
  secure?: boolean
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const name = part.slice(0, index).trim()
    const raw = part.slice(index + 1).trim()
    if (!name || name in result) continue
    try {
      result[name] = decodeURIComponent(raw)
    } catch {
      result[name] = raw
    }
  }
  return result
}

export function serializeCookie(
  name: string,
  value: string,
  attributes: CookieAttributes = {},
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`]
  parts.push(`Path=${attributes.path ?? '/'}`)
  if (attributes.httpOnly !== false) parts.push('HttpOnly')
  parts.push(`SameSite=${attributes.sameSite ?? 'Lax'}`)
  if (typeof attributes.maxAgeSeconds === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(attributes.maxAgeSeconds))}`)
  }
  if (attributes.secure) parts.push('Secure')
  return parts.join('; ')
}

/** Expire a cookie immediately (same Path and attributes as when it was set). */
export function expireCookie(
  name: string,
  attributes: { path?: string; sameSite?: 'Lax' | 'Strict'; secure?: boolean } = {},
): string {
  return serializeCookie(name, '', { ...attributes, maxAgeSeconds: 0 })
}

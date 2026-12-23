import type { NextRequest } from 'next/server'

/**
 * Same-origin API proxy for standalone web deployments (Phase 06, extended in
 * Phase 07 for cookie sessions).
 *
 * The gateway routes `/api/*` straight to the API process, so in the standard
 * topology this handler is never reached. When the Next server is started on
 * its own (`next start` for E2E, captures or local development on :3000) the
 * browser's relative `/api/...` calls land here and are forwarded to
 * `API_INTERNAL_URL` (default http://127.0.0.1:4000). Only allowlisted
 * request headers are forwarded:
 *
 *   - `cookie` carries the HttpOnly session / guest / reset cookies;
 *   - `origin` and `referer` plus `x-gc-client` are the API's trusted-origin
 *     and CSRF proof (the browser sets the first two; the web client sets the
 *     last one on every state-changing auth call);
 *   - `x-forwarded-host` tells the API which browser-facing host the request
 *     came through, so its loopback-only proxy trust rule accepts this
 *     server's own origin;
 *   - `user-agent` is reduced to a short device label on the session row.
 *
 * Every `Set-Cookie` line from the API (login, rotation, logout, guest,
 * reset) is passed through untouched; auth responses are never cacheable.
 * Upstream failures answer with the documented BAD_GATEWAY envelope.
 */
export const dynamic = 'force-dynamic'

function apiOrigin(): string {
  return (process.env['API_INTERNAL_URL'] ?? 'http://127.0.0.1:4000').replace(/\/+$/, '')
}

const FORWARDED_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'accept-language',
  'x-request-id',
  'x-gc-client',
  'cookie',
  'origin',
  'referer',
  'user-agent',
  'x-forwarded-host',
  'x-forwarded-proto',
] as const

const FORWARDED_RESPONSE_HEADERS = ['content-type', 'x-request-id', 'retry-after', 'vary'] as const

async function forward(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params
  const target = new URL(`${apiOrigin()}/api/${path.map(encodeURIComponent).join('/')}`)
  target.search = request.nextUrl.search

  const headers = new Headers()
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  // The browser-facing host of this Next server. The API only trusts it when
  // the TCP peer is loopback, which this server-to-server hop always is.
  if (!headers.has('x-forwarded-host')) {
    const host = request.headers.get('host')
    if (host) headers.set('x-forwarded-host', host)
  }
  if (!headers.has('x-forwarded-proto')) {
    headers.set('x-forwarded-proto', request.nextUrl.protocol.replace(/:$/, ''))
  }

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  const body = hasBody ? await request.arrayBuffer() : undefined
  const requestId = request.headers.get('x-request-id') ?? 'unavailable'

  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: body && body.byteLength > 0 ? body : undefined,
      cache: 'no-store',
      redirect: 'manual',
    })
    const responseHeaders = new Headers({ 'cache-control': 'no-store' })
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name)
      if (name === 'vary' && value) {
        // Keep the auth response uncacheable per cookie whenever it varies on it.
        responseHeaders.set(
          'vary',
          /cookie/i.test(value) && !/\*/i.test(value) ? value : `${value}, Cookie`,
        )
      } else if (value && name !== 'vary') {
        responseHeaders.set(name, value)
      }
    }
    if (!responseHeaders.has('vary')) responseHeaders.set('vary', 'Cookie')
    // Multiple cookies (login clears the guest + reset cookies and sets the
    // session cookie in one response): forward every line verbatim.
    for (const cookie of upstream.headers.getSetCookie()) {
      responseHeaders.append('set-cookie', cookie)
    }
    return new Response(upstream.status === 204 ? null : upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    })
  } catch {
    return Response.json(
      {
        error: {
          code: 'BAD_GATEWAY',
          message: 'API is unavailable',
          requestId,
        },
      },
      { status: 502 },
    )
  }
}

export { forward as GET, forward as POST, forward as DELETE }

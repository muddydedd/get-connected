import { NextResponse, type NextRequest } from 'next/server'
import { ADMIN_COOKIE } from '@getconnected/contracts'

/**
 * Owner console route gate (Phase 20, P20.02).
 *
 * A cheap first gate for every console page except `/admin/login`: without
 * the dedicated HttpOnly `gc_admin` cookie the browser is sent to the owner
 * sign-in page before any console markup is produced. The cookie's mere
 * presence proves nothing on its own - the console gate asks
 * `GET /api/admin/auth/session` for a live, unrevoked owner session and
 * every `/api/admin/*` call (and live subscription) is authorized again by
 * the API on each request.
 */
function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'no-store')
  return response
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl
  if (pathname === '/admin/login') return noStore(NextResponse.next())
  const cookie = request.cookies.get(ADMIN_COOKIE)?.value
  if (!cookie) {
    const url = request.nextUrl.clone()
    url.pathname = '/admin/login'
    url.search = ''
    return noStore(NextResponse.redirect(url))
  }
  return noStore(NextResponse.next())
}

export const config = {
  matcher: ['/admin/:path*'],
}

import {
  notificationReadResponseSchema,
  notificationsListResponseSchema,
  notificationsReadAllResponseSchema,
  notificationsUnreadResponseSchema,
  type NotificationReadResponse,
  type NotificationsListResponse,
  type NotificationsReadAllResponse,
  type NotificationsUnreadResponse,
  type NotificationTab,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'
import { ApiRequestError } from '@/lib/signup-api'

/**
 * Scoped notifications client (Phase 16, P16.03).
 *
 * Same-origin `/api/notifications*` calls. A notification belongs to exactly
 * one recipient: anything else answers 404. Rows never contain message
 * previews - only the actor badge, an action phrase and scoped references.
 */

/** GET /api/notifications?tab=all|unread - newest-first page plus unread count. */
export function fetchNotifications(
  options: { tab?: NotificationTab; limit?: number; cursor?: string; signal?: AbortSignal } = {},
): Promise<NotificationsListResponse> {
  const params = new URLSearchParams()
  params.set('tab', options.tab ?? 'all')
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.cursor) params.set('cursor', options.cursor)
  return request(
    `/api/notifications?${params.toString()}`,
    { method: 'GET', signal: options.signal },
    notificationsListResponseSchema,
  )
}

/** GET /api/notifications/unread - unread count only. */
export function fetchNotificationUnread(
  signal?: AbortSignal,
): Promise<NotificationsUnreadResponse> {
  return request(
    '/api/notifications/unread',
    { method: 'GET', signal },
    notificationsUnreadResponseSchema,
  )
}

/** POST /api/notifications/:ref/read - mark one notification read (idempotent). */
export function markNotificationRead(notificationRef: string): Promise<NotificationReadResponse> {
  return request(
    `/api/notifications/${encodeURIComponent(notificationRef)}/read`,
    { method: 'POST' },
    notificationReadResponseSchema,
  )
}

/** POST /api/notifications/read-all - mark every live unread notification read. */
export function markAllNotificationsRead(): Promise<NotificationsReadAllResponse> {
  return request(
    '/api/notifications/read-all',
    { method: 'POST' },
    notificationsReadAllResponseSchema,
  )
}

/**
 * DELETE /api/notifications/:ref - dismiss one notification. The endpoint
 * answers 204 No Content, so this one call checks the status directly instead
 * of parsing a JSON body.
 */
export async function dismissNotification(notificationRef: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(`/api/notifications/${encodeURIComponent(notificationRef)}`, {
      method: 'DELETE',
      headers: { accept: 'application/json', 'x-gc-client': 'web' },
      credentials: 'same-origin',
      cache: 'no-store',
    })
  } catch {
    throw new ApiRequestError(0, 'NETWORK', 'The service could not be reached.')
  }
  if (response.ok) return
  let body: unknown
  try {
    body = (await response.json()) as unknown
  } catch {
    body = null
  }
  const envelope = (body as { error?: { code?: string; message?: string } } | null)?.error
  throw new ApiRequestError(
    response.status,
    envelope?.code ?? 'HTTP_ERROR',
    envelope?.message ?? `Request failed with status ${response.status}`,
  )
}

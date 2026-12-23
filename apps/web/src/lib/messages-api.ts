import {
  dmConversationResponseSchema,
  dmConversationsResponseSchema,
  dmMessagesResponseSchema,
  dmReadResultSchema,
  type DmConversationResponse,
  type DmConversationsResponse,
  type DmMessagesResponse,
  type DmReadResult,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'

/**
 * Direct message client (Phase 16, P16.01/P16.02).
 *
 * Same-origin `/api/conversations*` calls with the HttpOnly session cookie.
 * Every answer is member-scoped on the server: a non-participant gets the
 * same 404 as a missing conversation. Sending happens over the realtime
 * socket (`emitDmSend`) so the shared moderation gate runs first.
 */

/** GET /api/conversations - the caller's inbox rows and total unread count. */
export function fetchConversations(signal?: AbortSignal): Promise<DmConversationsResponse> {
  return request('/api/conversations', { method: 'GET', signal }, dmConversationsResponseSchema)
}

/**
 * POST /api/conversations - open or reuse the DIRECT conversation with one
 * accepted, unblocked friend. Answers 403 for anybody else.
 */
export function startConversation(memberRef: string): Promise<DmConversationResponse> {
  return request(
    '/api/conversations',
    { method: 'POST', body: { memberRef } },
    dmConversationResponseSchema,
  )
}

/** GET /api/conversations/:ref/messages - newest-first history page (participants only). */
export function fetchConversationMessages(
  conversationRef: string,
  options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
): Promise<DmMessagesResponse> {
  const params = new URLSearchParams()
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.cursor) params.set('cursor', options.cursor)
  const query = params.size > 0 ? `?${params.toString()}` : ''
  return request(
    `/api/conversations/${encodeURIComponent(conversationRef)}/messages${query}`,
    { method: 'GET', signal: options.signal },
    dmMessagesResponseSchema,
  )
}

/** POST /api/conversations/:ref/read - advance the caller's read cursor. */
export function markConversationReadHttp(
  conversationRef: string,
  lastReadMessageRef?: string,
): Promise<DmReadResult> {
  return request(
    `/api/conversations/${encodeURIComponent(conversationRef)}/read`,
    {
      method: 'POST',
      body: lastReadMessageRef ? { lastReadMessageRef } : {},
    },
    dmReadResultSchema,
  )
}

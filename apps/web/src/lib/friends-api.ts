import {
  friendActionResponseSchema,
  friendLookupResponseSchema,
  friendsOverviewSchema,
  sendFriendRequestResponseSchema,
  type FriendActionResponse,
  type FriendLookupResponse,
  type FriendsOverview,
  type SendFriendRequestResponse,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'

/**
 * Friends, requests and blocking client (Phase 10, P10.01).
 *
 * Same-origin `/api/friends*` and `/api/blocks*` calls with the HttpOnly
 * session cookie. Every mutation sends the client header through `request`
 * (CSRF gate) and the caller always comes from the server session. Responses
 * are validated against the shared contracts before use.
 */

/** GET /api/friends - friends, incoming/outgoing requests, own block list and counts. */
export function fetchFriendsOverview(signal?: AbortSignal): Promise<FriendsOverview> {
  return request('/api/friends', { method: 'GET', signal }, friendsOverviewSchema)
}

/** POST /api/friends/lookup - privacy-filtered preview of an exact `Name#TAG` handle. */
export function lookupFriendByHandle(
  handle: string,
  signal?: AbortSignal,
): Promise<FriendLookupResponse> {
  return request(
    '/api/friends/lookup',
    { method: 'POST', body: { handle }, signal },
    friendLookupResponseSchema,
  )
}

/** POST /api/friends/requests - send by full handle (crossed requests become a friendship). */
export function sendFriendRequestByHandle(handle: string): Promise<SendFriendRequestResponse> {
  return request(
    '/api/friends/requests',
    { method: 'POST', body: { handle } },
    sendFriendRequestResponseSchema,
  )
}

/** POST /api/friends/requests/:id/accept - receiver accepts an incoming request. */
export function acceptFriendRequest(requestId: string): Promise<FriendActionResponse> {
  return request(
    `/api/friends/requests/${encodeURIComponent(requestId)}/accept`,
    { method: 'POST' },
    friendActionResponseSchema,
  )
}

/** POST /api/friends/requests/:id/decline - receiver declines an incoming request. */
export function declineFriendRequest(requestId: string): Promise<FriendActionResponse> {
  return request(
    `/api/friends/requests/${encodeURIComponent(requestId)}/decline`,
    { method: 'POST' },
    friendActionResponseSchema,
  )
}

/** DELETE /api/friends/requests/:id - sender cancels an outgoing request. */
export function cancelFriendRequest(requestId: string): Promise<FriendActionResponse> {
  return request(
    `/api/friends/requests/${encodeURIComponent(requestId)}`,
    { method: 'DELETE' },
    friendActionResponseSchema,
  )
}

/** DELETE /api/friends/:ref - remove a friend (opaque public ref). */
export function removeFriendByRef(publicRef: string): Promise<FriendActionResponse> {
  return request(
    `/api/friends/${encodeURIComponent(publicRef)}`,
    { method: 'DELETE' },
    friendActionResponseSchema,
  )
}

/** POST /api/blocks - block a member by public ref (removes friendship, cancels pending). */
export function blockMemberByRef(publicRef: string): Promise<FriendActionResponse> {
  return request(
    '/api/blocks',
    { method: 'POST', body: { ref: publicRef } },
    friendActionResponseSchema,
  )
}

/** DELETE /api/blocks/:ref - unblock a member you blocked (never restores a friendship). */
export function unblockMemberByRef(publicRef: string): Promise<FriendActionResponse> {
  return request(
    `/api/blocks/${encodeURIComponent(publicRef)}`,
    { method: 'DELETE' },
    friendActionResponseSchema,
  )
}

import {
  inviteResponseSchema,
  invitesOverviewSchema,
  type InviteCreateRequest,
  type InviteResponse,
  type InvitesOverview,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'

/**
 * Friend-room invitation client (Phase 16, P16.04/P16.05).
 *
 * Same-origin `/api/invites*` calls. The server checks accepted, unblocked
 * friendship for every invited seat, enforces Duo = 1 friend / Squad = 3
 * friends, and only forms a private room once every seat has accepted.
 */

/** GET /api/invites - open incoming and outgoing invitations for the caller. */
export function fetchInvites(signal?: AbortSignal): Promise<InvitesOverview> {
  return request('/api/invites', { method: 'GET', signal }, invitesOverviewSchema)
}

/** GET /api/invites/:ref - one invitation the caller takes part in. */
export function fetchInvite(inviteRef: string, signal?: AbortSignal): Promise<InviteResponse> {
  return request(
    `/api/invites/${encodeURIComponent(inviteRef)}`,
    { method: 'GET', signal },
    inviteResponseSchema,
  )
}

/** POST /api/invites - invite accepted friends to a Duo or Squad room (or game). */
export function createInvite(payload: InviteCreateRequest): Promise<InviteResponse> {
  return request('/api/invites', { method: 'POST', body: payload }, inviteResponseSchema)
}

/** POST /api/invites/:ref/accept - accept a seat; the last acceptance forms the room. */
export function acceptInvite(inviteRef: string): Promise<InviteResponse> {
  return request(
    `/api/invites/${encodeURIComponent(inviteRef)}/accept`,
    { method: 'POST' },
    inviteResponseSchema,
  )
}

/** POST /api/invites/:ref/decline - decline a seat (closes the whole invitation). */
export function declineInvite(inviteRef: string): Promise<InviteResponse> {
  return request(
    `/api/invites/${encodeURIComponent(inviteRef)}/decline`,
    { method: 'POST' },
    inviteResponseSchema,
  )
}

/** DELETE /api/invites/:ref - inviter cancels a pending invitation. */
export function cancelInvite(inviteRef: string): Promise<InviteResponse> {
  return request(
    `/api/invites/${encodeURIComponent(inviteRef)}`,
    { method: 'DELETE' },
    inviteResponseSchema,
  )
}

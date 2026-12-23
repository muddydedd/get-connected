import {
  moderationAppealResponseSchema,
  moderationStateResponseSchema,
  type ModerationAppealResponse,
  type ModerationState,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'

/**
 * Moderation client (Phase 13, P13.04/P13.05).
 *
 * The same-origin `/api/moderation/state` read and `/api/moderation/appeal`
 * review request. The caller always comes from the server session or the
 * short-lived browser cookie; the appeal body carries only the member's own
 * explanation and goes through the CSRF client header inside `request`.
 */

/** GET /api/moderation/state - the caller's own lifelines and penalty deadline. */
export function fetchModerationState(signal?: AbortSignal): Promise<ModerationState> {
  return request('/api/moderation/state', { method: 'GET', signal }, moderationStateResponseSchema)
}

/** POST /api/moderation/appeal - request an owner review; the penalty stays active. */
export function submitModerationAppeal(message: string): Promise<ModerationAppealResponse> {
  return request(
    '/api/moderation/appeal',
    { method: 'POST', body: { message } },
    moderationAppealResponseSchema,
  )
}

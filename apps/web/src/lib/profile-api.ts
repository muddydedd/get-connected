import {
  accountDeleteResponseSchema,
  changePasswordResponseSchema,
  dashboardResponseSchema,
  deletionRequestResponseSchema,
  profileOptionsSchema,
  profileViewSchema,
  revokeOtherSessionsResponseSchema,
  revokeSessionResponseSchema,
  securityResponseSchema,
  selfProfileResponseSchema,
  selfSettingsResponseSchema,
  updateRecoveryAnswerResponseSchema,
  type AccountDeleteRequestInput,
  type AccountDeleteResponse,
  type AppearancePatch,
  type ChangePasswordRequest,
  type ChangePasswordResponse,
  type DashboardResponse,
  type DeletionRequestCreateInput,
  type DeletionRequestResponse,
  type ProfileOptions,
  type ProfileUpdateRequest,
  type ProfileView,
  type PrivacyPatch,
  type RevokeOtherSessionsResponse,
  type RevokeSessionResponse,
  type SecurityResponse,
  type SelfProfileResponse,
  type SelfSettingsResponse,
  type UpdateDateOfBirthRequest,
  type UpdateRecoveryAnswerRequest,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'

/**
 * Same-origin profile, dashboard and account-settings client (Phase 08).
 *
 * Every call goes to `/api/...` on the current origin with the HttpOnly
 * session cookie attached. Request bodies (passwords, recovery answers, new
 * dates of birth) are only sent on the wire and never logged or stored.
 * Responses are validated against the shared contracts before use.
 */

/** GET /api/dashboard → own profile, up to three real recent chats and stats. */
export function fetchDashboard(signal?: AbortSignal): Promise<DashboardResponse> {
  return request('/api/dashboard', { method: 'GET', signal }, dashboardResponseSchema)
}

/** GET /api/profile → the signed-in member's own full profile and settings. */
export function fetchSelfProfile(signal?: AbortSignal): Promise<SelfProfileResponse> {
  return request('/api/profile', { method: 'GET', signal }, selfProfileResponseSchema)
}

/** GET /api/profiles/:ref → compact profile + authorized "More about" details. */
export function fetchProfileView(ref: string, signal?: AbortSignal): Promise<ProfileView> {
  return request(
    `/api/profiles/${encodeURIComponent(ref)}`,
    { method: 'GET', signal },
    profileViewSchema,
  )
}

/** GET /api/profile/options → interest chips and popular hobby tags. */
export function fetchProfileOptions(signal?: AbortSignal): Promise<ProfileOptions> {
  return request('/api/profile/options', { method: 'GET', signal }, profileOptionsSchema)
}

/** PATCH /api/profile → nickname, gender, bio, university and major (never the tag). */
export function updateProfileRequest(payload: ProfileUpdateRequest): Promise<SelfProfileResponse> {
  return request('/api/profile', { method: 'PATCH', body: payload }, selfProfileResponseSchema)
}

/** PUT /api/profile/avatar → allowlisted avatar id only. */
export function updateAvatarRequest(avatarKey: string): Promise<SelfProfileResponse> {
  return request(
    '/api/profile/avatar',
    { method: 'PUT', body: { avatarKey } },
    selfProfileResponseSchema,
  )
}

/** PUT /api/profile/interests → replaces interests (slugs) and hobby hashtags. */
export function updateInterestsRequest(payload: {
  interests: readonly string[]
  hobbies: readonly string[]
}): Promise<SelfProfileResponse> {
  return request(
    '/api/profile/interests',
    { method: 'PUT', body: { interests: [...payload.interests], hobbies: [...payload.hobbies] } },
    selfProfileResponseSchema,
  )
}

/** PATCH /api/settings/appearance → theme, collection, effects and reduced motion. */
export function updateAppearanceRequest(patch: AppearancePatch): Promise<SelfSettingsResponse> {
  return request(
    '/api/settings/appearance',
    { method: 'PATCH', body: patch },
    selfSettingsResponseSchema,
  )
}

/** PATCH /api/settings/privacy → age, discovery, presence and common interests. */
export function updatePrivacyRequest(patch: PrivacyPatch): Promise<SelfSettingsResponse> {
  return request(
    '/api/settings/privacy',
    { method: 'PATCH', body: patch },
    selfSettingsResponseSchema,
  )
}

/** GET /api/settings/security → password metadata, recovery state and sessions. */
export function fetchSecurityRequest(signal?: AbortSignal): Promise<SecurityResponse> {
  return request('/api/settings/security', { method: 'GET', signal }, securityResponseSchema)
}

/** POST /api/settings/password → reauthenticate, set a new password, revoke other sessions. */
export function changePasswordRequest(
  payload: ChangePasswordRequest,
): Promise<ChangePasswordResponse> {
  return request(
    '/api/settings/password',
    { method: 'POST', body: payload },
    changePasswordResponseSchema,
  )
}

/** POST /api/settings/recovery-answer → reauthenticate and replace the answer hash. */
export function updateRecoveryAnswerRequest(
  payload: UpdateRecoveryAnswerRequest,
): Promise<{ updated: true }> {
  return request(
    '/api/settings/recovery-answer',
    { method: 'POST', body: payload },
    updateRecoveryAnswerResponseSchema,
  )
}

/** POST /api/settings/date-of-birth → reauthenticate and change the date of birth. */
export function updateDateOfBirthRequest(
  payload: UpdateDateOfBirthRequest,
): Promise<SelfProfileResponse> {
  return request(
    '/api/settings/date-of-birth',
    { method: 'POST', body: payload },
    selfProfileResponseSchema,
  )
}

/** POST /api/settings/sessions/revoke-others → sign out every other device. */
export function revokeOtherSessionsRequest(): Promise<RevokeOtherSessionsResponse> {
  return request(
    '/api/settings/sessions/revoke-others',
    { method: 'POST' },
    revokeOtherSessionsResponseSchema,
  )
}

/** DELETE /api/settings/sessions/:id → sign out one other device. */
export function revokeSessionRequest(id: string): Promise<RevokeSessionResponse> {
  return request(
    `/api/settings/sessions/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    revokeSessionResponseSchema,
  )
}

/** GET /api/settings/account/deletion → the pending staged deletion request, if any. */
export function fetchDeletionRequest(signal?: AbortSignal): Promise<DeletionRequestResponse> {
  return request(
    '/api/settings/account/deletion',
    { method: 'GET', signal },
    deletionRequestResponseSchema,
  )
}

/** POST /api/settings/account/deletion → record a withdrawable deletion request (removal: Phase 22). */
export function createDeletionRequestRequest(
  payload: DeletionRequestCreateInput,
): Promise<DeletionRequestResponse> {
  return request(
    '/api/settings/account/deletion',
    { method: 'POST', body: payload },
    deletionRequestResponseSchema,
  )
}

/** DELETE /api/settings/account/deletion → withdraw the pending request. */
export function withdrawDeletionRequest(): Promise<DeletionRequestResponse> {
  return request(
    '/api/settings/account/deletion',
    { method: 'DELETE' },
    deletionRequestResponseSchema,
  )
}
/** POST /api/settings/account/delete - reauth + typed account ID + permanent deletion (Phase 22). */
export function deleteAccountRequest(
  payload: AccountDeleteRequestInput,
): Promise<AccountDeleteResponse> {
  return request(
    '/api/settings/account/delete',
    { method: 'POST', body: payload },
    accountDeleteResponseSchema,
  )
}

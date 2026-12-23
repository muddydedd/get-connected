import {
  feedbackReceiptSchema,
  guestBlockResponseSchema,
  reportReceiptSchema,
  type FeedbackCategory,
  type FeedbackReceipt,
  type GuestBlockResponse,
  type ReportCategory,
  type ReportEvidenceRef,
  type ReportReceipt,
} from '@getconnected/contracts'
import { request } from '@/lib/auth-api'

/**
 * Safety client (Phase 15, P15.01-P15.04).
 *
 * Same-origin calls behind the Report window (screen 26) and the private
 * footer feedback form (screen 27). The reporter/author comes only from the
 * server session or the opaque browser cookie; the bodies carry the form
 * contents, the target chosen in the room and (optionally) the ids of the
 * messages the reporter ticked as evidence.
 */

export interface ReportSubmission {
  readonly submissionId: string
  readonly roomId: string
  readonly target: { readonly kind: 'member' | 'guest'; readonly ref: string }
  readonly category: ReportCategory
  readonly reason: string
  /** Only the messages the reporter ticked, as `{ messageId }` refs (contract schema). */
  readonly evidence: readonly ReportEvidenceRef[]
  /** True when the reporter also wants this person blocked right away. */
  readonly block: boolean
}

/** POST /api/reports - files a private report; a retry with the same submissionId replays the first receipt. */
export function submitReport(payload: ReportSubmission): Promise<ReportReceipt> {
  return request('/api/reports', { method: 'POST', body: payload }, reportReceiptSchema)
}

export interface FeedbackSubmission {
  readonly submissionId: string
  readonly nickname?: string
  readonly rating: number
  readonly category: FeedbackCategory
  readonly body: string
}

/** POST /api/feedback - private footer feedback; never published. */
export function submitFeedback(payload: FeedbackSubmission): Promise<FeedbackReceipt> {
  return request('/api/feedback', { method: 'POST', body: payload }, feedbackReceiptSchema)
}

/** POST /api/safety/guest-block - the guest browser blocks a member (opaque reference). */
export function blockGuestByRef(ref: string): Promise<GuestBlockResponse> {
  return request(
    '/api/safety/guest-block',
    { method: 'POST', body: { ref } },
    guestBlockResponseSchema,
  )
}

/** Client-side submission id for one dialog session (`[A-Za-z0-9._:-]{8,64}`). */
export function newSubmissionId(prefix: 'report' | 'feedback'): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  return `${prefix}-${random}`.slice(0, 64)
}

// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_OPTIONS,
  REPORT_CATEGORIES,
  REPORT_CATEGORY_OPTIONS,
  type FeedbackReceipt,
  type ReportReceipt,
} from '@getconnected/contracts'

/**
 * Phase 15 component checks (UI15, P15.01-P15.04; references 26 and 27).
 *
 * These pin the accessible behaviour of the Report window (required reason,
 * category options, evidence limited to ticked messages, pending / success /
 * retry states, block independent of the report result) and of the private
 * feedback form (all five star values, required text, optional nickname,
 * retry with the same submission id, animated confirmation, never public).
 * The pixel comparisons for 26 and 27 live in the visual suite; the HTTP
 * contract lives in tests/integration/reporting.test.ts.
 */

const router = { push: vi.fn(), back: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch,
    ...rest
  }: { href: string; children?: ReactNode; prefetch?: boolean } & Record<string, unknown>) => {
    void prefetch
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    )
  },
}))
vi.mock('@/components/shell/PublicShell', () => ({
  PublicShell: ({ children }: { children?: ReactNode }) => <main>{children}</main>,
}))

const sessionState = {
  session: { role: 'member' } as { role: 'member' | 'guest' | 'anonymous' },
}
vi.mock('@/stores/session', () => ({
  useSessionStore: (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
}))

const safetyApi = vi.hoisted(() => ({
  submitReport: vi.fn(),
  submitFeedback: vi.fn(),
  blockGuestByRef: vi.fn(),
  newSubmissionId: vi.fn(),
}))
vi.mock('@/lib/safety-api', () => safetyApi)

const friendsApi = vi.hoisted(() => ({ blockMemberByRef: vi.fn() }))
vi.mock('@/lib/friends-api', () => friendsApi)

import { ApiRequestError } from '@/lib/signup-api'
import { FeedbackView } from './FeedbackView'
import { ReportDialog, type ReportDialogProps } from './ReportDialog'

const TARGET = {
  kind: 'member' as const,
  ref: '00000000-0000-4000-8000-000000000011',
  nickname: 'Rafi',
  tag: 'R81X',
  meta: 'BUET  \u00b7  M',
  avatarKey: 'av-03',
}
const EVIDENCE = [
  { messageId: 'msg-rafi-0001', body: 'The soundtrack is so good.' },
  { messageId: 'msg-rafi-0002', body: 'Nobody asked you.' },
]

function reportReceipt(overrides: Partial<ReportReceipt> = {}): ReportReceipt {
  return {
    publicRef: '00000000-0000-4000-8000-0000000000a1',
    status: 'PENDING',
    category: 'HARASSMENT',
    evidenceCount: 0,
    createdAt: '2026-12-21T10:00:00.000Z',
    duplicate: false,
    blocked: false,
    ...overrides,
  }
}

function feedbackReceipt(overrides: Partial<FeedbackReceipt> = {}): FeedbackReceipt {
  return {
    publicRef: '00000000-0000-4000-8000-0000000000b1',
    status: 'NEW',
    rating: 4,
    category: 'MATCHMAKING',
    createdAt: '2026-12-21T10:00:00.000Z',
    duplicate: false,
    ...overrides,
  }
}

function renderReport(props: Partial<ReportDialogProps> = {}) {
  const onClose = vi.fn()
  const onLeaveRoom = vi.fn(async () => true)
  const utils = render(
    <ReportDialog
      open
      target={TARGET}
      roomId="room-abc"
      evidence={EVIDENCE}
      onClose={onClose}
      onLeaveRoom={onLeaveRoom}
      {...props}
    />,
  )
  return { onClose, onLeaveRoom, ...utils }
}

beforeEach(() => {
  sessionState.session = { role: 'member' }
  safetyApi.submitReport.mockReset()
  safetyApi.submitFeedback.mockReset()
  safetyApi.blockGuestByRef.mockReset()
  friendsApi.blockMemberByRef.mockReset()
  safetyApi.newSubmissionId.mockReset()
  safetyApi.newSubmissionId.mockImplementation((prefix: string) => `${prefix}-test-00000000`)
  router.push.mockReset()
  router.back.mockReset()
})

afterEach(() => {
  cleanup()
  delete (window as { __GC_QA__?: unknown }).__GC_QA__
})

describe('ReportDialog (UI15 / P15.01-P15.03; reference 26)', () => {
  it('shows the target identity, every report category and the privacy line', () => {
    renderReport()
    const dialog = screen.getByRole('dialog', { name: 'Report a user' })
    expect(dialog.textContent).toContain('Rafi')
    expect(dialog.textContent).toContain('#R81X')
    expect(dialog.textContent).toContain('BUET  \u00b7  M')
    expect(dialog.textContent).toContain(
      'Your report is private. The other person won\u2019t see who sent it.',
    )
    expect(dialog.textContent).toContain('report')

    const select = screen.getByLabelText('Category') as HTMLSelectElement
    expect(select.value).toBe('HARASSMENT')
    expect(Array.from(select.options).map((option) => option.value)).toEqual([...REPORT_CATEGORIES])
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(
      REPORT_CATEGORY_OPTIONS.map((option) => option.label),
    )
    expect(select.options).toHaveLength(10)
  })

  it('requires a non-blank reason and never calls the API without one', async () => {
    const user = userEvent.setup()
    renderReport()
    await user.click(screen.getByRole('button', { name: 'Submit report' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Tell us what happened so the team can review your report.',
    )
    expect(safetyApi.submitReport).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByLabelText('What happened?'))

    // Whitespace only is still blank.
    await user.type(screen.getByLabelText('What happened?'), '    ')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))
    expect(safetyApi.submitReport).not.toHaveBeenCalled()
  })

  it('starts with no evidence ticked and sends only the messages the reporter selects', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport.mockResolvedValue(reportReceipt({ evidenceCount: 1 }))
    renderReport()

    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes).toHaveLength(3)
    expect(boxes.every((box) => !box.checked)).toBe(true)

    await user.selectOptions(screen.getByLabelText('Category'), 'THREATS')
    await user.type(screen.getByLabelText('What happened?'), '  They threatened me.  ')
    await user.click(boxes[1] as HTMLInputElement)
    // The block box stays unticked: blocking is never implied by reporting.
    expect((boxes[2] as HTMLInputElement).checked).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    await waitFor(() => expect(safetyApi.submitReport).toHaveBeenCalledTimes(1))
    expect(safetyApi.submitReport).toHaveBeenCalledWith({
      submissionId: 'report-test-00000000',
      roomId: 'room-abc',
      target: { kind: 'member', ref: TARGET.ref },
      category: 'THREATS',
      reason: 'They threatened me.',
      evidence: [{ messageId: 'msg-rafi-0002' }],
      block: false,
    })
    expect(friendsApi.blockMemberByRef).not.toHaveBeenCalled()
    const done = await screen.findByRole('status')
    expect(done.textContent).toContain('Report sent')
    expect(done.textContent).toContain('00000000-0000-4000-8000-0000000000a1')
    expect(document.activeElement).toBe(done)
  })

  it('offers Try again after a network failure and reuses the submission id', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport
      .mockRejectedValueOnce(new ApiRequestError(0, 'NETWORK', 'The service could not be reached.'))
      .mockResolvedValueOnce(reportReceipt())
    renderReport()

    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('couldn\u2019t reach the server')
    const retry = screen.getByRole('button', { name: 'Try again' })
    expect(screen.queryByRole('status')).toBeNull()

    await user.click(retry)
    await screen.findByRole('status')
    expect(safetyApi.submitReport).toHaveBeenCalledTimes(2)
    const [first, second] = safetyApi.submitReport.mock.calls
    expect(first?.[0].submissionId).toBe(second?.[0].submissionId)
  })

  it('drops evidence the server reports as expired so the retry can succeed', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport
      .mockRejectedValueOnce(
        new ApiRequestError(
          410,
          'EVIDENCE_EXPIRED',
          'The chat from that room is no longer available. You can still send the report without the message.',
        ),
      )
      .mockResolvedValueOnce(reportReceipt())
    renderReport({ initialEvidenceSelected: true })

    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))
    expect((await screen.findByRole('alert')).textContent).toContain('no longer available')
    expect(
      (screen.getAllByRole('checkbox') as HTMLInputElement[])
        .slice(0, 2)
        .every((box) => !box.checked),
    ).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('status')
    expect(safetyApi.submitReport.mock.calls[1]?.[0].evidence).toEqual([])
  })

  it('blocks a member through the durable block when requested, whatever the report outcome', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport.mockRejectedValue(
      new ApiRequestError(503, 'SERVICE_UNAVAILABLE', 'Reports are briefly unavailable.'),
    )
    friendsApi.blockMemberByRef.mockResolvedValue({ ok: true })
    const { onClose } = renderReport()

    const blockBox = screen.getAllByRole('checkbox')[2] as HTMLInputElement
    await user.click(blockBox)
    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(friendsApi.blockMemberByRef).toHaveBeenCalledWith(TARGET.ref)
    expect(safetyApi.submitReport.mock.calls[0]?.[0].block).toBe(false)
  })

  it('reports a stored report together with the block result', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport.mockResolvedValue(reportReceipt())
    friendsApi.blockMemberByRef.mockResolvedValue({ ok: true })
    renderReport()

    await user.click(screen.getAllByRole('checkbox')[2] as HTMLInputElement)
    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    const done = await screen.findByRole('status')
    expect(done.textContent).toContain('Report sent')
    expect(done.textContent).toContain('Rafi is blocked')
    expect(friendsApi.blockMemberByRef).toHaveBeenCalledTimes(1)
  })

  it('keeps the stored report when the block fails and says so plainly', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport.mockResolvedValue(reportReceipt())
    friendsApi.blockMemberByRef.mockRejectedValue(
      new ApiRequestError(500, 'INTERNAL', 'The service ran into a problem.'),
    )
    renderReport()

    await user.click(screen.getAllByRole('checkbox')[2] as HTMLInputElement)
    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    const done = await screen.findByRole('status')
    expect(done.textContent).toContain('Report sent')
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('couldn\u2019t block Rafi')
  })

  it('blocks a member for a guest browser and leaves the room', async () => {
    const user = userEvent.setup()
    sessionState.session = { role: 'guest' }
    safetyApi.submitReport.mockResolvedValue(reportReceipt())
    safetyApi.blockGuestByRef.mockResolvedValue({ blocked: true, publicRef: TARGET.ref })
    const { onLeaveRoom } = renderReport()

    await user.click(screen.getAllByRole('checkbox')[2] as HTMLInputElement)
    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    const done = await screen.findByRole('status')
    expect(safetyApi.blockGuestByRef).toHaveBeenCalledWith(TARGET.ref)
    expect(friendsApi.blockMemberByRef).not.toHaveBeenCalled()
    expect(onLeaveRoom).toHaveBeenCalledTimes(1)
    expect(done.textContent).toContain('You\u2019ve left the room')
  })

  it('offers only leaving the room for a guest target and does not claim a block', async () => {
    const user = userEvent.setup()
    safetyApi.submitReport.mockResolvedValue(reportReceipt())
    const { onLeaveRoom } = renderReport({
      target: {
        kind: 'guest',
        ref: 'guest-opaque-id',
        nickname: 'NightOwl',
        tag: null,
        meta: 'Guest',
        avatarKey: 'av-01',
      },
      evidence: [],
    })
    expect(screen.queryByText(/Also block/)).toBeNull()
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes).toHaveLength(1)
    expect(screen.getByText('Leave the room when I send this report')).toBeTruthy()

    await user.click(boxes[0] as HTMLInputElement)
    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    const done = await screen.findByRole('status')
    expect(onLeaveRoom).toHaveBeenCalledTimes(1)
    expect(safetyApi.blockGuestByRef).not.toHaveBeenCalled()
    expect(done.textContent).toContain('You\u2019ve left the room')
    expect(done.textContent).not.toContain('is blocked')
  })

  it('disables Cancel while a report is being sent', async () => {
    const user = userEvent.setup()
    const deferred: { resolve?: (value: ReportReceipt) => void } = {}
    safetyApi.submitReport.mockImplementation(
      () =>
        new Promise<ReportReceipt>((done) => {
          deferred.resolve = done
        }),
    )
    const { onClose } = renderReport()
    await user.type(screen.getByLabelText('What happened?'), 'They kept insulting me.')
    await user.click(screen.getByRole('button', { name: 'Submit report' }))

    const sending = await screen.findByRole('button', { name: 'Sending\u2026' })
    expect(sending.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true)
    deferred.resolve?.(reportReceipt())
    await screen.findByRole('status')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps the fixture submission offline', async () => {
    const user = userEvent.setup()
    renderReport({
      fixture: true,
      initialReason: 'They kept insulting me.',
      initialEvidenceSelected: true,
      initialBlock: true,
    })
    await user.click(screen.getByRole('button', { name: 'Submit report' }))
    const done = await screen.findByRole('status')
    expect(done.textContent).toContain('Report sent')
    expect(safetyApi.submitReport).not.toHaveBeenCalled()
    expect(friendsApi.blockMemberByRef).not.toHaveBeenCalled()
  })
})

describe('FeedbackView (UI15 / P15.04; reference 27)', () => {
  it('shows the privacy line, all eight categories and five unrated stars', () => {
    render(<FeedbackView />)
    expect(screen.getByRole('heading', { name: 'Your feedback' })).toBeTruthy()
    expect(screen.getByText('Only the getconnected team will see this.')).toBeTruthy()
    const group = screen.getByRole('radiogroup')
    const stars = within(group).getAllByRole('radio')
    expect(stars).toHaveLength(5)
    expect(stars.map((star) => star.getAttribute('aria-label'))).toEqual([
      '1 star',
      '2 stars',
      '3 stars',
      '4 stars',
      '5 stars',
    ])
    expect(stars.every((star) => star.getAttribute('aria-checked') === 'false')).toBe(true)
    const select = screen.getByLabelText('Category') as HTMLSelectElement
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      ...FEEDBACK_CATEGORIES,
    ])
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(
      FEEDBACK_CATEGORY_OPTIONS.map((option) => option.label),
    )
    expect(select.options).toHaveLength(8)
    expect((screen.getByLabelText('Nickname (optional)') as HTMLInputElement).value).toBe('')
    // Nothing is published anywhere on the page: only the form is shown.
    expect(screen.queryByText(/testimonial/i)).toBeNull()
  })

  it('requires a star rating and a non-blank note before sending', async () => {
    const user = userEvent.setup()
    render(<FeedbackView />)
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))
    expect((await screen.findByRole('alert')).textContent).toContain('rating from 1 to 5 stars')
    expect(safetyApi.submitFeedback).not.toHaveBeenCalled()

    await user.click(screen.getByRole('radio', { name: '4 stars' }))
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Write a short note')
    expect(safetyApi.submitFeedback).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Feedback'), '   ')
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))
    expect(safetyApi.submitFeedback).not.toHaveBeenCalled()
  })

  it('moves the rating with the arrow keys across all five boundaries', async () => {
    const user = userEvent.setup()
    render(<FeedbackView />)
    const one = screen.getByRole('radio', { name: '1 star' })
    one.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: '2 stars' }).getAttribute('aria-checked')).toBe('true')
    await user.keyboard('{End}')
    expect(screen.getByRole('radio', { name: '5 stars' }).getAttribute('aria-checked')).toBe('true')
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: '1 star' }).getAttribute('aria-checked')).toBe('true')
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('radio', { name: '5 stars' }).getAttribute('aria-checked')).toBe('true')
    await user.keyboard('{Home}')
    expect(screen.getByRole('radio', { name: '1 star' }).getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: '1 star' }))
  })

  it.each([1, 5])(
    'sends a private note with the %i-star boundary and optional nickname',
    async (rating) => {
      const user = userEvent.setup()
      safetyApi.submitFeedback.mockResolvedValue(feedbackReceipt({ rating }))
      render(<FeedbackView />)
      await user.click(
        screen.getByRole('radio', { name: `${rating} star${rating === 1 ? '' : 's'}` }),
      )
      await user.selectOptions(screen.getByLabelText('Category'), 'SAFETY_MODERATION')
      await user.type(screen.getByLabelText('Feedback'), '  Keep the reporting flow.  ')
      await user.click(screen.getByRole('button', { name: 'Send feedback' }))

      await waitFor(() => expect(safetyApi.submitFeedback).toHaveBeenCalledTimes(1))
      const payload = safetyApi.submitFeedback.mock.calls[0]?.[0]
      expect(payload).toEqual({
        submissionId: 'feedback-test-00000000',
        rating,
        category: 'SAFETY_MODERATION',
        body: 'Keep the reporting flow.',
      })
      expect('nickname' in payload).toBe(false)
      const done = await screen.findByRole('status')
      expect(done.textContent).toContain('Feedback sent')
      expect(done.textContent).toContain('never published')
      expect(document.activeElement).toBe(done)
    },
  )

  it('includes the optional nickname only when one was typed', async () => {
    const user = userEvent.setup()
    safetyApi.submitFeedback.mockResolvedValue(feedbackReceipt())
    render(<FeedbackView />)
    await user.click(screen.getByRole('radio', { name: '4 stars' }))
    await user.type(screen.getByLabelText('Nickname (optional)'), '  Muddy ')
    await user.selectOptions(screen.getByLabelText('Category'), 'MATCHMAKING')
    await user.type(screen.getByLabelText('Feedback'), 'More suggested hobbies, please.')
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))

    await waitFor(() => expect(safetyApi.submitFeedback).toHaveBeenCalledTimes(1))
    expect(safetyApi.submitFeedback.mock.calls[0]?.[0]).toMatchObject({
      nickname: 'Muddy',
      rating: 4,
      category: 'MATCHMAKING',
    })
  })

  it('retries a failed send with the same submission id and shows the confirmation after', async () => {
    const user = userEvent.setup()
    safetyApi.submitFeedback
      .mockRejectedValueOnce(new ApiRequestError(0, 'NETWORK', 'The service could not be reached.'))
      .mockResolvedValueOnce(feedbackReceipt())
    render(<FeedbackView />)
    await user.click(screen.getByRole('radio', { name: '3 stars' }))
    await user.type(screen.getByLabelText('Feedback'), 'The room list could be quicker.')
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))

    expect((await screen.findByRole('alert')).textContent).toContain(
      'couldn\u2019t reach the server',
    )
    expect(screen.queryByRole('status')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('status')
    expect(safetyApi.submitFeedback).toHaveBeenCalledTimes(2)
    expect(safetyApi.submitFeedback.mock.calls[0]?.[0].submissionId).toBe(
      safetyApi.submitFeedback.mock.calls[1]?.[0].submissionId,
    )
  })

  it('shows the server explanation for a duplicate note and keeps the typed text', async () => {
    const user = userEvent.setup()
    safetyApi.submitFeedback.mockRejectedValue(
      new ApiRequestError(
        409,
        'DUPLICATE_SUBMISSION',
        'We already received this feedback. Thank you!',
      ),
    )
    render(<FeedbackView />)
    await user.click(screen.getByRole('radio', { name: '5 stars' }))
    await user.type(screen.getByLabelText('Feedback'), 'Same note again.')
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'We already received this feedback. Thank you!',
    )
    expect((screen.getByLabelText('Feedback') as HTMLTextAreaElement).value).toBe(
      'Same note again.',
    )
  })

  it('goes back on Cancel, or home when the form was opened directly', async () => {
    const user = userEvent.setup()
    render(<FeedbackView />)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(router.push).toHaveBeenCalledWith('/')
    expect(router.back).not.toHaveBeenCalled()
  })

  it('pre-fills the reference values from the isolated QA fixture without calling the API', async () => {
    ;(window as { __GC_QA__?: unknown }).__GC_QA__ = {
      auth: { role: 'anonymous' },
      feedback: {
        nickname: 'Muddy',
        rating: 4,
        category: 'MATCHMAKING',
        body: 'I\u2019d love to see more suggested hobbies.',
      },
    }
    const user = userEvent.setup()
    render(<FeedbackView />)
    await waitFor(() =>
      expect((screen.getByLabelText('Nickname (optional)') as HTMLInputElement).value).toBe(
        'Muddy',
      ),
    )
    expect(screen.getByRole('radio', { name: '4 stars' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: '5 stars' }).getAttribute('aria-checked')).toBe(
      'false',
    )
    expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('MATCHMAKING')
    expect((screen.getByLabelText('Feedback') as HTMLTextAreaElement).value).toBe(
      'I\u2019d love to see more suggested hobbies.',
    )
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))
    await screen.findByRole('status')
    expect(safetyApi.submitFeedback).not.toHaveBeenCalled()
  })
})

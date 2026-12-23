// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MODERATION_CATEGORIES,
  MODERATION_RULE_LABELS,
  MODERATION_RULES_VERSION,
  type ModerationAppealResponse,
  type ModerationState,
} from '@getconnected/contracts'

/**
 * Phase 13 component checks (UI13, P13.03-P13.05; references 25 and 48).
 *
 * These pin the accessible behaviour of the private warning modal (all four
 * strikes plus the final warning), the penalty countdown with its appeal
 * form, the "Room rules" lifelines, and the `/room/:id` gate that redirects a
 * penalized caller to `/penalty`. The pixel-exact comparisons for 25 and 48
 * live in the visual suite; the real HTTP/socket contract lives in
 * tests/integration/moderation.test.ts.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/room/room-abc',
}))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch,
    ...rest
  }: {
    href: string
    children?: ReactNode
    prefetch?: boolean
  } & Record<string, unknown>) => {
    void prefetch
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    )
  },
}))
vi.mock('@/components/shell/MemberShell', () => ({
  MemberShell: ({ children }: { children?: ReactNode }) => (
    <main data-shell="member">{children}</main>
  ),
}))
vi.mock('@/components/shell/Header', () => ({
  Header: ({ children }: { children?: ReactNode }) => <header>{children}</header>,
}))

const fixtureFetch = vi.hoisted(() => ({
  fetchModerationState: vi.fn(),
  submitModerationAppeal: vi.fn(),
  emitModerationSync: vi.fn(),
}))
vi.mock('@/lib/moderation-api', () => ({
  fetchModerationState: (...args: unknown[]) => fixtureFetch.fetchModerationState(...args),
  submitModerationAppeal: (...args: unknown[]) => fixtureFetch.submitModerationAppeal(...args),
}))
vi.mock('@/stores/connection', () => {
  // RoomView now pulls in the Phase 14 room chat store and matchmaking store,
  // which subscribe to connection events at module load; the mock keeps the
  // disconnected state and accepts those registrations without a socket.
  const subscribe = () => () => undefined
  const state = {
    status: 'disconnected',
    typing: {} as Record<string, { typers: string[]; expiresAt: number }>,
  }
  return {
    emitModerationSync: () => fixtureFetch.emitModerationSync(),
    useConnectionStore: Object.assign(
      (selector: (value: { status: string }) => unknown) => selector(state),
      { subscribe: () => subscribe(), getState: () => state },
    ),
    onMatchFound: () => subscribe(),
    onGameUpdate: () => subscribe(),
    onRoomMessageCreated: () => subscribe(),
    onRoomEndedNotice: () => subscribe(),
    isRealtimeConnected: () => false,
    emitRoomSnapshot: vi.fn(async () => ({
      ok: true as const,
      snapshot: {
        state: 'idle' as const,
        queue: null,
        reservation: null,
        room: null,
        self: null,
        serverTime: Date.now(),
      },
    })),
    emitRoomSend: vi.fn(),
    emitRoomResume: vi.fn(),
    emitRoomLeave: vi.fn(),
    emitTyping: vi.fn(),
  }
})

const sessionState = {
  status: 'ready',
  session: { role: 'guest' },
  hydrate: vi.fn(async () => undefined),
}
vi.mock('@/stores/session', () => ({
  useSessionStore: (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
  selectRole: (state: typeof sessionState) => state.session.role,
}))

import { useModerationStore } from '@/stores/moderation'
import { PenaltyView } from './PenaltyView'
import { RoomRulesLifelines } from './RoomRulesLifelines'
import { WarningOverlay } from './WarningOverlay'
import { RoomView } from '@/components/room/RoomView'

const NOW = 1_767_000_000_000
const PENALTY_REF = '00000000-0000-4000-8000-0000000000f1'
const APPEAL_REF = '00000000-0000-4000-8000-0000000000a1'

/** Text of the element referenced by `aria-labelledby`, or the element's text. */
function labelledByText(element: Element): string {
  const id = element.getAttribute('aria-labelledby')
  if (id) return document.getElementById(id)?.textContent ?? ''
  return element.textContent ?? ''
}

/** Text of the element referenced by `aria-describedby`. */
function describedByText(element: Element): string {
  const id = element.getAttribute('aria-describedby')
  return id ? (document.getElementById(id)?.textContent ?? '') : ''
}

function fillStates(container: HTMLElement): Array<string | null> {
  return [...container.querySelectorAll('.mod-lives__glyph')].map((glyph) =>
    glyph.getAttribute('data-state'),
  )
}

function fillColours(container: HTMLElement): Array<string | null> {
  return [...container.querySelectorAll('.mod-lives__glyph')].map((glyph) =>
    glyph.getAttribute('fill'),
  )
}

function clearState(lifelinesRemaining = 4): ModerationState {
  return {
    status: lifelinesRemaining === 4 ? 'clear' : 'warned',
    lifelinesRemaining,
    finalWarning: lifelinesRemaining === 0,
    penalty: null,
    serverTime: new Date(NOW).toISOString(),
    ruleVersion: MODERATION_RULES_VERSION,
  }
}

function penalizedState(remainingSeconds = 582): ModerationState {
  return {
    status: 'penalized',
    lifelinesRemaining: 0,
    finalWarning: true,
    penalty: {
      expiresAt: new Date(NOW + remainingSeconds * 1000).toISOString(),
      remainingSeconds,
      penaltySeconds: 600,
      ruleCode: 'abusive_language',
      ruleLabel: 'Abusive language',
      penaltyRef: PENALTY_REF,
    },
    serverTime: new Date(NOW).toISOString(),
    ruleVersion: MODERATION_RULES_VERSION,
  }
}

beforeEach(() => {
  fixtureFetch.fetchModerationState.mockReset()
  fixtureFetch.submitModerationAppeal.mockReset()
  fixtureFetch.emitModerationSync.mockReset()
  fixtureFetch.emitModerationSync.mockResolvedValue({ ok: true, state: clearState(4) })
  sessionState.status = 'ready'
  sessionState.session.role = 'guest'
  sessionState.hydrate.mockClear()
  router.push.mockReset()
  router.replace.mockReset()
  router.refresh.mockReset()
  useModerationStore.getState().reset()
  delete window.__GC_QA__
})

afterEach(() => {
  cleanup()
  delete window.__GC_QA__
})

// ---------------------------------------------------------------------------
// Warning overlay (reference 48 + strikes 1-3)
// ---------------------------------------------------------------------------

describe('WarningOverlay (UI13; reference 48)', () => {
  it('shows the rule, the textual lifeline count and whole/broken hearts for strikes 1-3', () => {
    const onDismiss = vi.fn()
    const { container, rerender } = render(
      <WarningOverlay
        variant="fixture"
        warning={{ ruleLabel: 'Abusive language', lifelinesRemaining: 3, finalWarning: false }}
        onDismiss={onDismiss}
      />,
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading.textContent).toBe('Message blocked')
    expect(labelledByText(dialog)).toBe('Message blocked')
    expect(describedByText(dialog)).toBe(
      'Your message was blocked for abusive language. The next violation will use another lifeline.',
    )
    expect(fillStates(container)).toEqual(['lost', 'kept', 'kept', 'kept'])
    expect(fillColours(container)).toEqual([
      '#df828b',
      'var(--accent)',
      'var(--accent)',
      'var(--accent)',
    ])
    expect(container.querySelector('.mod-lives-text')?.textContent).toBe('3 lifelines remaining')

    // Second strike: two gone, two kept.
    rerender(
      <WarningOverlay
        variant="fixture"
        warning={{ ruleLabel: 'Threats', lifelinesRemaining: 2, finalWarning: false }}
        onDismiss={onDismiss}
      />,
    )
    expect(fillStates(container)).toEqual(['lost', 'lost', 'kept', 'kept'])
    expect(describedByText(screen.getByRole('alertdialog'))).toBe(
      'Your message was blocked for threats. The next violation will use another lifeline.',
    )

    // Third strike: one lifeline left; the copy announces the final warning.
    rerender(
      <WarningOverlay
        variant="fixture"
        warning={{ ruleLabel: 'Threats', lifelinesRemaining: 1, finalWarning: false }}
        onDismiss={onDismiss}
      />,
    )
    expect(container.querySelector('.mod-lives-text')?.textContent).toBe('1 lifeline remaining')
    expect(describedByText(screen.getByRole('alertdialog'))).toBe(
      'Your message was blocked for threats. The next violation will be your final warning.',
    )
    expect(fillColours(container)).toEqual(['#df828b', '#df828b', '#df828b', 'var(--accent)'])
    // The "I understand" action is described by the remaining-lives text.
    expect(describedByText(screen.getByRole('button', { name: 'I understand' }))).toBe(
      '1 lifeline remaining',
    )
  })

  it('uses the Final warning composition for the fourth violation (zero lives)', () => {
    const { container } = render(
      <WarningOverlay
        variant="fixture"
        warning={{ ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true }}
        onDismiss={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('alertdialog')
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Final warning')
    expect(labelledByText(dialog)).toBe('Final warning')
    expect(describedByText(dialog)).toBe(
      'Your message was blocked for abusive language. The next violation will disconnect you for 10 minutes.',
    )
    expect(fillStates(container)).toEqual(['lost', 'lost', 'lost', 'lost'])
    expect(fillColours(container)).toEqual(['#df828b', '#df828b', '#df828b', '#df828b'])
    expect(container.querySelector('.mod-lives-text')?.textContent).toBe('0 lifelines remaining')
    expect(screen.getByRole('link', { name: 'Read the guidelines' }).getAttribute('href')).toBe(
      '/guidelines',
    )
    expect(describedByText(screen.getByRole('button', { name: 'I understand' }))).toBe(
      '0 lifelines remaining',
    )
  })

  it('dismisses locally from the button, the close glyph and Escape without touching server sanctions', () => {
    const onDismiss = vi.fn()
    render(
      <WarningOverlay
        variant="live"
        warning={{ ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true }}
        onDismiss={onDismiss}
      />,
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.className).toContain('mod-overlay--live')

    fireEvent.click(screen.getByRole('button', { name: 'I understand' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide warning' }))
    fireEvent.keyDown(dialog, { key: 'Escape' })
    // Other keys are ignored.
    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect(onDismiss).toHaveBeenCalledTimes(3)
    // Dismissing never clears the store's moderation state.
    expect(useModerationStore.getState().state).toBeNull()
  })

  it('moves focus into the dialog for real callers, but leaves the capture variant at rest', () => {
    const first = render(
      <WarningOverlay
        variant="live"
        warning={{ ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true }}
        onDismiss={vi.fn()}
      />,
    )
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'I understand' }))
    first.unmount()

    const second = render(
      <WarningOverlay
        variant="fixture"
        warning={{ ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true }}
        onDismiss={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.className).not.toContain('mod-overlay--live')
    expect(dialog.contains(document.activeElement)).toBe(false)
    second.unmount()
  })
})

// ---------------------------------------------------------------------------
// Room rules lifelines
// ---------------------------------------------------------------------------

describe('RoomRulesLifelines (UI13)', () => {
  it('lists the six rules and shows the server-reported lifelines as hearts plus text', async () => {
    let resolveState: (state: ModerationState) => void = () => undefined
    fixtureFetch.fetchModerationState.mockReturnValue(
      new Promise<ModerationState>((resolve) => {
        resolveState = resolve
      }),
    )
    const { container } = render(<RoomRulesLifelines />)
    expect(screen.getByText('Checking your lifelines…')).toBeTruthy()

    resolveState(clearState(3))
    expect(await screen.findByText('3 of 4 lifelines remaining')).toBeTruthy()
    const hearts = [...container.querySelectorAll('.room-rules-lifelines__hearts svg')]
    expect(hearts.map((heart) => heart.getAttribute('fill'))).toEqual([
      'var(--accent)',
      'var(--accent)',
      'var(--accent)',
      'var(--line)',
    ])

    const region = screen.getByRole('region', { name: 'Room rules' })
    const items = within(region).getAllByRole('listitem')
    expect(items).toHaveLength(MODERATION_CATEGORIES.length)
    for (const category of MODERATION_CATEGORIES) {
      expect(within(region).getByText(MODERATION_RULE_LABELS[category])).toBeTruthy()
    }
    expect(region.textContent).toContain('The fifth violation pauses chat for 10 minutes.')
  })

  it('fails visibly instead of inventing a count when the state cannot be read', async () => {
    fixtureFetch.fetchModerationState.mockRejectedValue(new Error('offline'))
    render(<RoomRulesLifelines />)
    expect(
      await screen.findByText(
        'Lifelines are unavailable right now. Chat stays paused until the service answers.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/lifelines remaining$/)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Penalty countdown (reference 25)
// ---------------------------------------------------------------------------

describe('PenaltyView (UI13 / P13.04; reference 25)', () => {
  it('renders the frozen reference state from the isolated fixture without any network call', async () => {
    window.__GC_QA__ = {
      penalty: { remainingSeconds: 582, penaltySeconds: 600, lifelinesRemaining: 0 },
    }
    const user = userEvent.setup()
    const { container } = render(<PenaltyView />)

    const frame = container.querySelector<HTMLElement>('.penalty-frame')
    expect(frame?.getAttribute('data-penalty-state')).toBe('penalized')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('09:42')
    const timer = screen.getByRole('timer')
    expect(timer.getAttribute('aria-label')).toBe('09:42 minutes remaining')
    expect(timer.textContent).toBe('09:42')
    const ring = container.querySelector<HTMLElement>('.penalty-ring')
    expect(ring?.style.getPropertyValue('--pen-pct')).toBe('97%')
    expect(screen.getByText('Blocked for abusive language.')).toBeTruthy()
    expect(screen.getByText('Minutes remaining')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Review room rules' }).getAttribute('href')).toBe(
      '/guidelines',
    )
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Chat paused')

    // The fixture never reads the moderation HTTP route or opens a socket.
    expect(fixtureFetch.fetchModerationState).not.toHaveBeenCalled()
    expect(fixtureFetch.emitModerationSync).not.toHaveBeenCalled()

    // Appeal: opens inline, validates length locally, then submits the trimmed text.
    await user.click(screen.getByRole('button', { name: 'Request a review' }))
    const textarea = screen.getByLabelText('Tell the owner what happened')
    await user.type(textarea, 'too short')
    await user.click(screen.getByRole('button', { name: 'Send review request' }))
    expect(screen.getByRole('alert').textContent).toBe(
      'Tell the owner what happened in at least 10 characters.',
    )
    expect(fixtureFetch.submitModerationAppeal).not.toHaveBeenCalled()

    const response: ModerationAppealResponse = {
      appeal: { publicRef: APPEAL_REF, status: 'OPEN', createdAt: new Date(NOW).toISOString() },
    }
    fixtureFetch.submitModerationAppeal.mockResolvedValueOnce(response)
    await user.clear(textarea)
    await user.type(textarea, '  We were joking, please review this pause.  ')
    await user.click(screen.getByRole('button', { name: 'Send review request' }))
    expect(await screen.findByText(`Review requested. Reference ${APPEAL_REF}.`)).toBeTruthy()
    expect(fixtureFetch.submitModerationAppeal).toHaveBeenCalledTimes(1)
    expect(fixtureFetch.submitModerationAppeal).toHaveBeenCalledWith(
      'We were joking, please review this pause.',
    )
    expect(screen.queryByLabelText('Tell the owner what happened')).toBeNull()
    // The pause copy and countdown remain: an appeal never lifts the sanction.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('09:42')

    // A rejected request keeps the form open with the server's message.
    fixtureFetch.submitModerationAppeal.mockRejectedValueOnce(
      new Error('Too many review requests. Try again later.'),
    )
    await user.click(screen.getByRole('button', { name: 'Request a review' }))
    await user.type(
      screen.getByLabelText('Tell the owner what happened'),
      'Please look at this again, thank you.',
    )
    await user.click(screen.getByRole('button', { name: 'Send review request' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many review requests. Try again later.',
    )
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Tell the owner what happened')).toBeNull()
  })

  it('counts down only from the server deadline and waits for the server before granting chat', async () => {
    useModerationStore.getState().applyState(penalizedState(582))
    fixtureFetch.fetchModerationState.mockResolvedValue(penalizedState(582))
    render(<PenaltyView />)

    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    // A fresh server payload re-anchors the deadline at "now"; the local
    // ticker then shows 09:42 for the remaining 582 seconds.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('09:42'))
    expect(fixtureFetch.fetchModerationState).toHaveBeenCalled()
    expect(fixtureFetch.emitModerationSync).toHaveBeenCalled()
    expect(sessionState.hydrate).toHaveBeenCalled()
  })

  it('shows the available copy from server state and never invents lifelines', async () => {
    useModerationStore.getState().applyState(clearState(3))
    fixtureFetch.fetchModerationState.mockResolvedValue(clearState(3))
    const first = render(<PenaltyView />)
    expect(await screen.findByText('You can chat again.')).toBeTruthy()
    expect(screen.getByText('3 lifelines remaining')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Find a room' }).getAttribute('href')).toBe('/rooms')
    first.unmount()

    useModerationStore.getState().applyState(clearState(4))
    fixtureFetch.fetchModerationState.mockResolvedValue(clearState(4))
    render(<PenaltyView />)
    expect(await screen.findByText('No pause running.')).toBeTruthy()
    expect(screen.getByText('4 lifelines remaining')).toBeTruthy()
  })

  it('shows a loading state, then a fail-closed "Chat stays paused." state when moderation cannot be reached', async () => {
    fixtureFetch.fetchModerationState.mockReturnValue(new Promise<ModerationState>(() => undefined))
    render(<PenaltyView />)
    expect(screen.getByRole('status').textContent).toBe('Checking your restriction…')

    cleanup()
    useModerationStore.getState().markUnavailable()
    fixtureFetch.fetchModerationState.mockRejectedValue(new Error('offline'))
    render(<PenaltyView />)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Chat stays paused.')
    expect(screen.queryByRole('link', { name: 'Find a room' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Safety centre' }).getAttribute('href')).toBe('/safety')

    const callsBefore = fixtureFetch.fetchModerationState.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(fixtureFetch.fetchModerationState.mock.calls.length).toBeGreaterThan(callsBefore),
    )
    // Still paused: the retry failed, so nothing was granted.
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Chat stays paused.')
  })
})

// ---------------------------------------------------------------------------
// /room/:id gate (P13.04)
// ---------------------------------------------------------------------------

describe('/room/:id moderation gate (P13.04)', () => {
  it('renders the fixture warning over the reference room and hides only that layer on dismiss', async () => {
    window.__GC_QA__ = {
      auth: { role: 'guest' },
      room: {
        warning: { ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true },
      },
    }
    const user = userEvent.setup()
    const { container } = render(<RoomView roomId="room-abc" />)

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe('Final warning')
    expect(dialog.className).not.toContain('mod-overlay--live')
    expect(container.querySelector('[data-fixture="true"]')).not.toBeNull()
    expect(container.querySelector('[data-fixture-chat="true"]')).not.toBeNull()

    await user.click(within(dialog).getByRole('button', { name: 'I understand' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // Only the warning layer was hidden locally: the room behind stays intact.
    expect(container.querySelector('[data-fixture-chat="true"]')).not.toBeNull()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('renders the plain fixture room when no warning is installed', async () => {
    window.__GC_QA__ = { room: {}, auth: { role: 'guest' } }
    const { container } = render(<RoomView roomId="room-abc" />)
    await waitFor(() => expect(container.querySelector('[data-fixture="true"]')).not.toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText('Squad')).toBeTruthy()
  })

  it('sends a penalized caller on /room/:id to /penalty and offers no chat surface', async () => {
    useModerationStore.getState().applyState(penalizedState(300))
    fixtureFetch.fetchModerationState.mockResolvedValue(penalizedState(300))
    render(<RoomView roomId="room-abc" />)

    expect(await screen.findByText('Taking you to your countdown…')).toBeTruthy()
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/penalty'))
    expect(screen.queryByText('Rooms open later')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fixtureFetch.emitModerationSync).toHaveBeenCalled()
  })

  it('keeps a warned caller in the room with the rules, current lifelines and a live private warning', async () => {
    useModerationStore.getState().applyState(clearState(2))
    useModerationStore.getState().applyWarning({
      messageId: 'msg-2026-0009',
      ruleCode: 'threats',
      ruleLabel: 'Threats',
      category: 'threats',
      lifelinesRemaining: 2,
      finalWarning: false,
      penaltySeconds: 600,
      at: new Date(NOW).toISOString(),
    })
    fixtureFetch.fetchModerationState.mockResolvedValue(clearState(2))
    const user = userEvent.setup()
    const { container } = render(<RoomView roomId="room-abc" />)

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.className).toContain('mod-overlay--live')
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe('Message blocked')
    expect(within(dialog).getByText('2 lifelines remaining')).toBeTruthy()
    // The live variant focuses the acknowledge action.
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'I understand' }),
    )

    await user.click(within(dialog).getByRole('button', { name: 'I understand' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // Dismissing hides the modal only: the store still carries the server state.
    expect(useModerationStore.getState().state?.lifelinesRemaining).toBe(2)
    expect(router.replace).not.toHaveBeenCalled()

    expect(container.querySelector('[data-room-id="room-abc"]')).not.toBeNull()
    expect(await screen.findByText('2 of 4 lifelines remaining')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Room rules' })).toBeTruthy()
    // Phase 14 replaced the Phase 13 staged placeholder with the live room:
    // with no live server room for this caller it says so honestly rather
    // than describing a room that does not exist.
    expect(await screen.findByText('This room is closed')).toBeTruthy()
    expect(
      container.querySelector('[data-room-live="true"][data-room-state="closed"]'),
    ).not.toBeNull()
  })
})

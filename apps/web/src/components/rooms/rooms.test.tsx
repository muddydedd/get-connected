// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Phase 23 regression (D23-03): room chooser versus the realtime handshake.
 *
 * The chooser renders as soon as the session is ready, while the tab's socket
 * may still be connecting or reconnecting. Clicking Duo/Squad in that window
 * must not surface a bogus "matching service unavailable" refusal: the click
 * waits for the channel and then emits `queue:join` once. A refusal from the
 * server (PENALTY_ACTIVE) still redirects to /penalty, and an unmount cancels
 * the wait so the visitor is never queued after leaving the screen.
 */

const mocks = vi.hoisted(() => ({
  emitQueueJoin: vi.fn(),
  emitRoomSnapshot: vi.fn(),
  emitQueueCancel: vi.fn(),
}))

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))

const sessionState = vi.hoisted(() => ({
  status: 'ready' as const,
  session: {
    role: 'member' as const,
    user: {
      publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
      nickname: 'Muddy',
      tag: '4Y22',
      handle: 'Muddy#4Y22',
      avatarKey: 'av-04',
      role: 'member' as const,
    },
  },
  hydrate: vi.fn(async () => undefined),
}))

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
vi.mock('@/components/shell/MemberShell', () => ({
  MemberShell: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/stores/session', () => {
  const useSessionStore = Object.assign(
    (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
    { getState: () => sessionState },
  )
  return { useSessionStore }
})
vi.mock('@/stores/connection', async () => {
  const { create } = await import('zustand')
  const useConnectionStore = create<{ status: string }>(() => ({ status: 'connecting' }))
  return {
    useConnectionStore,
    emitQueueJoin: (roomType: string) => mocks.emitQueueJoin(roomType),
    emitRoomSnapshot: () => mocks.emitRoomSnapshot(),
    emitQueueCancel: () => mocks.emitQueueCancel(),
    onMatchFound: () => () => undefined,
  }
})

import { useConnectionStore } from '@/stores/connection'
import { useMatchmakingStore } from '@/stores/matchmaking'
import { RoomsView } from './RoomsView'

const AT = 1_767_000_000_000

function queuedSnapshot() {
  return {
    state: 'queued',
    queue: { roomType: 'duo', joinedAt: AT, expiresAt: AT + 600_000 },
    reservation: null,
    room: null,
    self: null,
    serverTime: AT,
  }
}

function duoRow(): HTMLElement {
  return screen.getByRole('button', { name: /Duo/ })
}

beforeEach(() => {
  router.push.mockReset()
  router.replace.mockReset()
  router.refresh.mockReset()
  mocks.emitQueueJoin.mockReset()
  mocks.emitRoomSnapshot.mockReset()
  // The mount-time state recovery never resolves unless a test says so; the
  // click path under test must not depend on it.
  mocks.emitRoomSnapshot.mockImplementation(() => new Promise(() => undefined))
  mocks.emitQueueCancel.mockReset()
  useMatchmakingStore.getState().reset()
  useConnectionStore.setState({ status: 'connecting' })
  delete window.__GC_QA__
})

afterEach(() => {
  cleanup()
})

describe('room chooser connection wait (D23-03 regression)', () => {
  it('waits while the socket is connecting, then joins once and opens matchmaking', async () => {
    mocks.emitQueueJoin.mockResolvedValueOnce({ ok: true, snapshot: queuedSnapshot() })
    const user = userEvent.setup()
    render(<RoomsView />)

    await user.click(duoRow())

    // The click is remembered while the channel is not ready: no refusal, no
    // request, and the chooser shows the row as busy.
    expect(mocks.emitQueueJoin).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(duoRow().getAttribute('aria-busy')).toBe('true')
    expect((screen.getByRole('button', { name: /Squad/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(router.push).not.toHaveBeenCalled()

    useConnectionStore.setState({ status: 'connected' })

    await waitFor(() => expect(mocks.emitQueueJoin).toHaveBeenCalledTimes(1))
    expect(mocks.emitQueueJoin).toHaveBeenCalledWith('duo')
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/matchmaking'))
    expect(router.replace).not.toHaveBeenCalled()
    expect(useMatchmakingStore.getState().error).toBeNull()
  })

  it('still sends the server refusal to /penalty (a penalized member reaches the countdown)', async () => {
    useConnectionStore.setState({ status: 'connected' })
    mocks.emitQueueJoin.mockResolvedValueOnce({ ok: false, code: 'PENALTY_ACTIVE' })
    const user = userEvent.setup()
    render(<RoomsView />)

    await user.click(duoRow())

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/penalty'))
    expect(router.push).not.toHaveBeenCalled()
    expect(useMatchmakingStore.getState().error).toBe('PENALTY_ACTIVE')
  })

  it('drops the pending click without a request when the channel becomes unavailable', async () => {
    const user = userEvent.setup()
    render(<RoomsView />)

    await user.click(duoRow())
    useConnectionStore.setState({ status: 'unavailable' })

    await waitFor(() => expect((duoRow() as HTMLButtonElement).disabled).toBe(false))
    expect(mocks.emitQueueJoin).not.toHaveBeenCalled()
    expect(router.push).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('cancels the pending click when the screen unmounts before the channel is ready', async () => {
    const user = userEvent.setup()
    const view = render(<RoomsView />)

    await user.click(duoRow())
    view.unmount()
    useConnectionStore.setState({ status: 'connected' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(mocks.emitQueueJoin).not.toHaveBeenCalled()
    expect(router.push).not.toHaveBeenCalled()
  })
})

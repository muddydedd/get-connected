// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeSocket } from '@/stores/connection.fake'

const fake = vi.hoisted(() => ({
  instances: [] as FakeSocket[],
}))

vi.mock('@/lib/socket-api', async () => {
  const { FakeSocket } = await import('@/stores/connection.fake')
  return {
    createAppSocket: () => {
      const socket = new FakeSocket()
      fake.instances.push(socket)
      return socket
    },
  }
})

const navigation = { pathname: '/' }
const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => router,
}))

vi.mock('@/lib/auth-api', () => ({
  fetchSession: vi.fn(async () => ({ role: 'anonymous' })),
  logoutRequest: vi.fn(async () => undefined),
  endGuestRequest: vi.fn(async () => undefined),
}))

import { usePresenceStore } from '@/stores/presence'
import { useSessionStore } from '@/stores/session'
import { useConnectionStore } from '@/stores/connection'
import { TypingIndicator, typingLabel } from '@/components/room/TypingIndicator'
import { ConnectionRoute } from './ConnectionRoute'
import { RealtimeBoundary } from './RealtimeBoundary'

function latest() {
  const socket = fake.instances.at(-1)
  if (!socket) throw new Error('no socket created')
  return socket
}

beforeEach(() => {
  vi.useRealTimers()
  navigation.pathname = '/'
  router.replace.mockReset()
  useConnectionStore.getState().stop()
  fake.instances.length = 0
  useSessionStore.setState({ session: { role: 'anonymous' }, status: 'ready' })
  usePresenceStore.setState({ online: null })
})

afterEach(() => {
  cleanup()
  useConnectionStore.getState().stop()
  fake.instances.length = 0
})

describe('RealtimeBoundary (UI11, reference 50)', () => {
  it('starts the provider once, keeps the page during short drops and preserves draft text across an outage', async () => {
    const user = userEvent.setup()
    render(
      <RealtimeBoundary>
        <input aria-label="Draft message" defaultValue="" />
      </RealtimeBoundary>,
    )
    expect(fake.instances).toHaveLength(1)
    const socket = latest()
    act(() => socket.connectOk())

    const draft = screen.getByLabelText('Draft message')
    await user.type(draft, 'hello there')
    expect((draft as HTMLInputElement).value).toBe('hello there')

    // Short drop: page stays, stale-state pill announces reconnecting.
    act(() => socket.drop('transport close'))
    expect(screen.queryByRole('heading', { name: 'Connection interrupted' })).toBeNull()
    expect(screen.getByText('Reconnecting…')).toBeTruthy()

    // Sustained failure (three consecutive failed attempts): screen 50 replaces
    // the page, but the draft stays in memory.
    act(() => {
      socket.connectFail()
      socket.connectFail()
    })
    expect(screen.queryByRole('heading', { name: 'Connection interrupted' })).toBeNull()
    act(() => socket.connectFail())
    expect(screen.getByRole('heading', { name: 'Connection interrupted' })).toBeTruthy()
    expect(screen.queryByText('Reconnecting…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy()
    expect(document.querySelector('.realtime-children')?.getAttribute('data-realtime-hidden')).toBe(
      'true',
    )
    expect((screen.getByLabelText('Draft message') as HTMLInputElement).value).toBe('hello there')

    // Reconnect opens a fresh socket; success restores the page with the draft intact.
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(fake.instances).toHaveLength(2)
    expect(useConnectionStore.getState().attempting).toBe(true)
    act(() => latest().connectOk())
    expect(screen.queryByRole('heading', { name: 'Connection interrupted' })).toBeNull()
    expect((screen.getByLabelText('Draft message') as HTMLInputElement).value).toBe('hello there')
  })

  it('does not start the provider on the direct /connection and /offline status routes', () => {
    navigation.pathname = '/connection'
    const first = render(<RealtimeBoundary>content</RealtimeBoundary>)
    expect(fake.instances).toHaveLength(0)
    first.unmount()
    navigation.pathname = '/offline'
    render(<RealtimeBoundary>content</RealtimeBoundary>)
    expect(fake.instances).toHaveLength(0)
  })
})

describe('ConnectionRoute (screen 50 route)', () => {
  it('renders the reference copy and drives the provider from Reconnect', async () => {
    const user = userEvent.setup()
    navigation.pathname = '/connection'
    render(<ConnectionRoute />)
    expect(screen.getByRole('heading', { name: 'Connection interrupted' })).toBeTruthy()
    expect(screen.getByText(/We couldn’t reach the room\. Retry to reconnect/)).toBeTruthy()
    expect(fake.instances).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(fake.instances).toHaveLength(1)
    expect(useConnectionStore.getState().attempting).toBe(true)

    // A failed attempt stops the spinner and keeps the screen.
    act(() => latest().connectFail())
    expect(useConnectionStore.getState().attempting).toBe(false)
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy()

    // A successful attempt returns the visitor to the app.
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    act(() => latest().connectOk())
    expect(router.replace).toHaveBeenCalledWith('/')
  })
})

describe('TypingIndicator (UI11)', () => {
  it('formats one, two and several typers and renders nothing without a live notice', () => {
    expect(typingLabel([])).toBe('')
    expect(typingLabel(['Rafi'])).toBe('Rafi is typing…')
    expect(typingLabel(['Rafi', 'Tisha'])).toBe('Rafi and Tisha are typing…')
    expect(typingLabel(['A', 'B', 'C'])).toBe('Several people are typing…')

    const { unmount } = render(<TypingIndicator conversationRef="conv-1" />)
    expect(screen.queryByRole('status')).toBeNull()
    unmount()

    act(() => {
      useConnectionStore.setState({
        typing: { 'conv-1': { typers: ['Rafi'], expiresAt: Date.now() + 5000 } },
      })
    })
    render(<TypingIndicator conversationRef="conv-1" />)
    expect(screen.getByRole('status').textContent).toBe('Rafi is typing…')

    // A different conversation never shows another conversation's typers.
    cleanup()
    render(<TypingIndicator conversationRef="conv-2" />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})

// @vitest-environment jsdom
import { cleanup, render, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemberBadge, RoomInviteView } from '@getconnected/contracts'
import { useToastStore } from '@/stores/toast'
import { InviteBuilderDialog } from './InviteBuilderDialog'
import { InviteDialog } from './InviteDialog'

/**
 * Phase 16 unit checks for the friend-room invitation dialogs (P16.04/P16.05).
 *
 * InviteBuilderDialog: the exact number of seats for Duo (1) and Squad (3),
 * the shared request shape (including game intent for Phase 17) and the
 * refused submit. InviteDialog: the inviter/invitee decision views, accepting
 * into a formed private room, declining, cancelling and expired wording.
 * HTTP is stubbed with the same request/response contracts the API serves.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/friends',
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

const SELF_REF = '00000000-0000-4000-8000-000000000014'
const CONV_REF = '00000000-0000-4000-8000-000000000181'
const INVITE_ID = '00000000-0000-4000-8000-0000000001c2'

const NADIA: MemberBadge = {
  publicRef: '00000000-0000-4000-8000-000000000161',
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02',
}
const RAFI: MemberBadge = {
  publicRef: '00000000-0000-4000-8000-000000000162',
  nickname: 'Rafi',
  tag: 'R81X',
  avatarKey: 'av-03',
}
const FARAH: MemberBadge = {
  publicRef: '00000000-0000-4000-8000-000000000163',
  nickname: 'Farah',
  tag: 'F44K',
  avatarKey: 'av-05',
}
const TAHMID: MemberBadge = {
  publicRef: '00000000-0000-4000-8000-000000000164',
  nickname: 'Tahmid',
  tag: 'T77Q',
  avatarKey: 'av-06',
}
const SELF: MemberBadge = {
  publicRef: SELF_REF,
  nickname: 'Muddy',
  tag: '4Y22',
  avatarKey: 'av-01',
}

function inviteView(overrides: Partial<RoomInviteView> = {}): RoomInviteView {
  const expiresAt = new Date(Date.now() + 45_000).toISOString()
  return {
    ref: INVITE_ID,
    roomType: 'duo',
    intent: 'ROOM',
    gameType: null,
    status: 'PENDING',
    inviter: RAFI,
    seats: [{ member: SELF, status: 'PENDING', respondedAt: null, mine: true }],
    myRole: 'invitee',
    mySeatStatus: 'PENDING',
    waitingCount: 1,
    canRespond: true,
    canCancel: false,
    expiresAt,
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    roomId: null,
    conversationRef: CONV_REF,
    ...overrides,
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type Call = { url: string; method: string; body: unknown }

function stubFetch(reply: (call: Call) => Response | undefined) {
  const calls: Call[] = []
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    return (
      reply(call) ??
      json(500, { error: { code: 'INTERNAL', message: `unexpected ${call.method} ${call.url}` } })
    )
  })
  vi.stubGlobal('fetch', mock)
  return calls
}

function openDialog(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog.dialog'))
  return dialogs.find((dialog) => dialog.open || dialog.hasAttribute('open')) ?? null
}

function reset() {
  cleanup()
  useToastStore.setState({ toasts: [] })
  router.push.mockReset()
  router.replace.mockReset()
  vi.unstubAllGlobals()
}

beforeEach(reset)
afterEach(reset)

describe('InviteBuilderDialog', () => {
  it('Duo: presets the friend the dialog opened from, allows only one seat and posts the shared ROOM request', async () => {
    const user = userEvent.setup()
    const created = inviteView({
      inviter: SELF,
      myRole: 'inviter',
      seats: [{ member: NADIA, status: 'PENDING', respondedAt: null, mine: false }],
    })
    const calls = stubFetch((call) => {
      if (call.method === 'POST' && call.url === '/api/invites')
        return json(201, { invite: created })
      return undefined
    })
    const onCreated = vi.fn()
    const onClose = vi.fn()
    render(
      <InviteBuilderDialog
        candidates={[NADIA, RAFI, FARAH]}
        presetRefs={[NADIA.publicRef]}
        conversationRef={CONV_REF}
        onClose={onClose}
        onCreated={onCreated}
      />,
    )
    const dialog = openDialog()!
    expect(within(dialog).getByRole('heading', { name: 'Invite to a Duo room' })).toBeTruthy()
    expect(dialog.textContent).toContain('1 of 1 friend picked')
    const friends = within(dialog).getByRole('group', { name: 'Accepted friends' })
    const picks = within(friends).getAllByRole('button')
    expect(picks).toHaveLength(3)
    expect(picks[0]?.getAttribute('aria-pressed')).toBe('true')
    // The single seat is taken: other friends are disabled, never a second seat.
    expect((picks[1] as HTMLButtonElement).disabled).toBe(true)
    expect((picks[2] as HTMLButtonElement).disabled).toBe(true)

    await user.click(within(dialog).getByRole('button', { name: /Send invitation/ }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
    const post = calls.find((call) => call.method === 'POST' && call.url === '/api/invites')
    expect(post?.body).toEqual({
      inviteeRefs: [NADIA.publicRef],
      roomType: 'duo',
      intent: 'ROOM',
      conversationRef: CONV_REF,
    })
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Invited Nadia.',
    )
  })

  it('Ludo: a Squad game invitation needs exactly three friends and carries intent GAME with gameType LUDO', async () => {
    const user = userEvent.setup()
    const created = inviteView({
      inviter: SELF,
      myRole: 'inviter',
      roomType: 'squad',
      intent: 'GAME',
      gameType: 'LUDO',
      seats: [NADIA, RAFI, FARAH].map((member) => ({
        member,
        status: 'PENDING' as const,
        respondedAt: null,
        mine: false,
      })),
    })
    const calls = stubFetch((call) => {
      if (call.method === 'POST' && call.url === '/api/invites')
        return json(201, { invite: created })
      return undefined
    })
    const onCreated = vi.fn()
    render(
      <InviteBuilderDialog
        candidates={[NADIA, RAFI, FARAH, TAHMID]}
        initialKind="duo"
        onClose={() => undefined}
        onCreated={onCreated}
      />,
    )
    const dialog = openDialog()!
    await user.click(within(dialog).getByRole('button', { name: 'Play Ludo' }))
    expect(within(dialog).getByRole('heading', { name: 'Invite to play Ludo' })).toBeTruthy()
    expect(
      within(dialog).getByRole('button', { name: 'Play Ludo' }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(dialog.textContent).toContain('0 of 3 friends picked')
    expect(dialog.textContent).toContain('no seat is ever filled by a stranger')
    const send = within(dialog).getByRole('button', {
      name: /Send invitation/,
    }) as HTMLButtonElement
    expect(send.disabled).toBe(true)

    const friends = within(dialog).getByRole('group', { name: 'Accepted friends' })
    const pick = (name: string) =>
      user.click(within(friends).getByRole('button', { name: new RegExp(name) }))
    await pick('Nadia')
    await pick('Rafi')
    expect(dialog.textContent).toContain('2 of 3 friends picked')
    expect(send.disabled).toBe(true)
    await pick('Farah')
    expect(dialog.textContent).toContain('3 of 3 friends picked')
    expect(send.disabled).toBe(false)
    // Fourth friend is locked out: no more than three seats in a Squad.
    expect(
      (within(friends).getByRole('button', { name: /Tahmid/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // Deselecting frees a seat again.
    await pick('Rafi')
    expect(send.disabled).toBe(true)
    await pick('Rafi')
    expect(send.disabled).toBe(false)

    await user.click(send)
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    const post = calls.find((call) => call.method === 'POST' && call.url === '/api/invites')
    expect(post?.body).toEqual({
      // Rafi was deselected and re-picked last, so his seat comes last.
      inviteeRefs: [NADIA.publicRef, FARAH.publicRef, RAFI.publicRef],
      roomType: 'squad',
      intent: 'GAME',
      gameType: 'LUDO',
    })
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toEqual([
      'Invited Nadia, Rafi, Farah. The room forms when everyone accepts.',
    ])
  })

  it('does not offer a Squad kind when the member has fewer than three accepted friends, and shows the server refusal', async () => {
    const user = userEvent.setup()
    const calls = stubFetch((call) => {
      if (call.method === 'POST' && call.url === '/api/invites') {
        return json(409, {
          error: { code: 'INVITE_CONFLICT', message: 'You already have an open invitation.' },
        })
      }
      return undefined
    })
    render(
      <InviteBuilderDialog
        candidates={[NADIA]}
        presetRefs={[NADIA.publicRef]}
        onClose={() => undefined}
      />,
    )
    const dialog = openDialog()!
    expect(
      (within(dialog).getByRole('button', { name: 'Squad room' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (within(dialog).getByRole('button', { name: 'Play Ludo' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (within(dialog).getByRole('button', { name: 'Play Chess' }) as HTMLButtonElement).disabled,
    ).toBe(false)

    await user.click(within(dialog).getByRole('button', { name: /Send invitation/ }))
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toContain(
        'You already have an open invitation.',
      ),
    )
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
    // The dialog stays open with the error so the member can pick another option.
    expect(openDialog()).not.toBeNull()
  })

  it('lockKind (opened from a chat header) hides the kind chooser and keeps the given pair kind', () => {
    stubFetch(() => undefined)
    render(
      <InviteBuilderDialog
        candidates={[NADIA]}
        presetRefs={[NADIA.publicRef]}
        initialKind="chess"
        lockKind
        onClose={() => undefined}
      />,
    )
    const dialog = openDialog()!
    expect(within(dialog).getByRole('heading', { name: 'Invite to play Chess' })).toBeTruthy()
    expect(within(dialog).queryByRole('group', { name: 'Invitation type' })).toBeNull()
    expect(dialog.textContent).toContain('1 of 1 friend picked')
  })
})

describe('InviteDialog', () => {
  it('invitee accepts the last seat: the room forms and Open room navigates to it', async () => {
    const user = userEvent.setup()
    const pending = inviteView({
      roomType: 'duo',
      inviter: RAFI,
      seats: [{ member: SELF, status: 'PENDING', respondedAt: null, mine: true }],
    })
    const completed = inviteView({
      status: 'COMPLETED',
      myRole: 'invitee',
      mySeatStatus: 'ACCEPTED',
      canRespond: false,
      waitingCount: 0,
      roomId: 'room-private-1',
      seats: [
        { member: SELF, status: 'ACCEPTED', respondedAt: new Date().toISOString(), mine: true },
      ],
    })
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`)
        return json(200, { invite: pending })
      if (call.method === 'POST' && call.url === `/api/invites/${INVITE_ID}/accept`)
        return json(200, { invite: completed })
      return undefined
    })
    const onChanged = vi.fn()
    const onClose = vi.fn()
    render(
      <InviteDialog
        inviteRef={INVITE_ID}
        initial={pending}
        onClose={onClose}
        onChanged={onChanged}
      />,
    )
    const dialog = openDialog()!
    expect(within(dialog).getByRole('heading', { name: 'Duo room invitation' })).toBeTruthy()
    expect(dialog.textContent).toContain('Rafi invited you to a Duo room.')
    expect(dialog.textContent).toMatch(/1 of 2 in \u00b7 Expires in \d+s/)
    const rows = within(within(dialog).getByRole('list', { name: 'Invited friends' })).getAllByRole(
      'listitem',
    )
    expect(rows[0]?.textContent).toContain('Rafi#R81X')
    expect(rows[0]?.textContent).toContain('Host')
    expect(within(dialog).queryByRole('button', { name: 'Cancel invitation' })).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /Open room/ })).toBeTruthy(),
    )
    expect(
      calls.some(
        (call) => call.method === 'POST' && call.url === `/api/invites/${INVITE_ID}/accept`,
      ),
    ).toBe(true)
    expect(onChanged).toHaveBeenCalledWith(completed)
    expect(dialog.textContent).toContain('Everyone accepted. Your room is ready.')
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Everyone accepted. Your room is ready.',
    )
    expect(within(dialog).queryByRole('button', { name: 'Accept' })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: /Open room/ }))
    expect(router.push).toHaveBeenCalledWith('/room/room-private-1')
    expect(onClose).toHaveBeenCalled()
  })

  it('invitee declines: the invitation closes, no room forms, and the chat is one click away', async () => {
    const user = userEvent.setup()
    const pending = inviteView({ inviter: RAFI, roomType: 'duo' })
    const declined = inviteView({
      status: 'DECLINED',
      canRespond: false,
      waitingCount: 0,
      seats: [
        { member: SELF, status: 'DECLINED', respondedAt: new Date().toISOString(), mine: true },
      ],
    })
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`)
        return json(200, { invite: pending })
      if (call.method === 'POST' && call.url === `/api/invites/${INVITE_ID}/decline`)
        return json(200, { invite: declined })
      return undefined
    })
    render(<InviteDialog inviteRef={INVITE_ID} initial={pending} onClose={() => undefined} />)
    const dialog = openDialog()!
    await user.click(within(dialog).getByRole('button', { name: 'Decline' }))
    await waitFor(() => expect(dialog.textContent).toContain('declined, so no room was formed.'))
    expect(dialog.textContent).toContain('Muddy declined, so no room was formed.')
    expect(
      calls.some(
        (call) => call.method === 'POST' && call.url === `/api/invites/${INVITE_ID}/decline`,
      ),
    ).toBe(true)
    expect(within(dialog).queryByRole('button', { name: 'Accept' })).toBeNull()
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Declined the invitation.',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Back to chat' }))
    expect(router.push).toHaveBeenCalledWith(`/messages/${CONV_REF}`)
  })

  it('inviter sees waiting seats and can cancel the whole invitation', async () => {
    const user = userEvent.setup()
    const pending = inviteView({
      inviter: SELF,
      myRole: 'inviter',
      roomType: 'squad',
      seats: [NADIA, RAFI, FARAH].map((member, index) => ({
        member,
        status: index === 0 ? ('ACCEPTED' as const) : ('PENDING' as const),
        respondedAt: index === 0 ? new Date().toISOString() : null,
        mine: false,
      })),
      mySeatStatus: 'ACCEPTED',
      waitingCount: 2,
      canRespond: false,
      canCancel: true,
    })
    const cancelled = {
      ...pending,
      status: 'CANCELLED' as const,
      canCancel: false,
      waitingCount: 0,
      resolvedAt: new Date().toISOString(),
    }
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`)
        return json(200, { invite: pending })
      if (call.method === 'DELETE' && call.url === `/api/invites/${INVITE_ID}`)
        return json(200, { invite: cancelled })
      return undefined
    })
    render(<InviteDialog inviteRef={INVITE_ID} initial={pending} onClose={() => undefined} />)
    const dialog = openDialog()!
    expect(within(dialog).getByRole('heading', { name: 'Squad room invitation' })).toBeTruthy()
    expect(dialog.textContent).toContain('Waiting for 2 friends to answer.')
    expect(dialog.textContent).toMatch(/2 of 4 in \u00b7 Expires in \d+s/)
    // The inviter answers for nobody: no Accept/Decline, only cancel.
    expect(within(dialog).queryByRole('button', { name: 'Accept' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Decline' })).toBeNull()
    const rows = within(within(dialog).getByRole('list', { name: 'Invited friends' })).getAllByRole(
      'listitem',
    )
    expect(rows.map((item) => item.textContent)).toEqual([
      'Muddy#4Y22YouHost',
      'Nadia#Y82AFriendAccepted',
      'Rafi#R81XWaiting for an answerWaiting',
      'Farah#F44KWaiting for an answerWaiting',
    ])

    await user.click(within(dialog).getByRole('button', { name: 'Cancel invitation' }))
    await waitFor(() => expect(dialog.textContent).toContain('You cancelled this invitation.'))
    expect(
      calls.some((call) => call.method === 'DELETE' && call.url === `/api/invites/${INVITE_ID}`),
    ).toBe(true)
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Invitation cancelled.',
    )
  })

  it('an expired invitation keeps the conversation: no accept/cancel buttons, Back to chat offered', async () => {
    const user = userEvent.setup()
    const expired = inviteView({
      status: 'EXPIRED',
      canRespond: false,
      waitingCount: 0,
      expiresAt: new Date(Date.now() - 5_000).toISOString(),
      resolvedAt: new Date().toISOString(),
      seats: [{ member: SELF, status: 'PENDING', respondedAt: null, mine: true }],
    })
    stubFetch((call) => {
      if (call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`)
        return json(200, { invite: expired })
      return undefined
    })
    render(<InviteDialog inviteRef={INVITE_ID} initial={expired} onClose={() => undefined} />)
    const dialog = openDialog()!
    expect(dialog.textContent).toContain('This invitation expired before everyone accepted.')
    expect(dialog.textContent).toContain('Your conversation is still here.')
    expect(within(dialog).queryByRole('button', { name: 'Accept' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Decline' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Cancel invitation' })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Back to chat' }))
    expect(router.push).toHaveBeenCalledWith(`/messages/${CONV_REF}`)
  })

  it('shows the neutral unavailable copy when the invitation cannot be opened', async () => {
    stubFetch((call) => {
      if (call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`) {
        return json(404, { error: { code: 'NOT_FOUND', message: 'Invitation not found.' } })
      }
      return undefined
    })
    render(<InviteDialog inviteRef={INVITE_ID} onClose={() => undefined} />)
    const dialog = openDialog()!
    await waitFor(() =>
      expect(within(dialog).getByRole('heading', { name: 'Invitation unavailable' })).toBeTruthy(),
    )
    expect(within(dialog).getByRole('alert').textContent).not.toMatch(/block/i)
  })
})

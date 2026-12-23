// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DmConversationSummary, DmMessage, SelfProfile } from '@getconnected/contracts'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useToastStore } from '@/stores/toast'
import { MessagesView } from './MessagesView'

/**
 * Phase 16 unit checks for the private messages view (reference 18; UI16,
 * P16.01/P16.02/P16.04).
 *
 * Rendered from the isolated visual-QA fixture so no request and no socket is
 * opened: the assertions cover the inbox rows, the bubbles and day divider,
 * the typing line, the composer's placeholder state, the header menu and the
 * read-only state after a friend is removed or blocks. The real HTTP/DB
 * behaviour lives in tests/integration/messaging.test.ts and the two-browser
 * flow in tests/e2e/phase16-messages.spec.ts.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/messages',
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

// jsdom has no ResizeObserver; the view only uses it to decide whether the
// stream overflows (a layout concern outside these assertions).
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver)

const SELF_REF = '00000000-0000-4000-8000-000000000014'
const NADIA = {
  publicRef: '00000000-0000-4000-8000-000000000161',
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02' as const,
  universityShortName: 'BRACU',
  gender: 'FEMALE' as const,
  online: true,
}
const RAFI = {
  publicRef: '00000000-0000-4000-8000-000000000162',
  nickname: 'Rafi',
  tag: 'R81X',
  avatarKey: 'av-03' as const,
  universityShortName: 'BUET',
  gender: 'MALE' as const,
  online: false,
}
const FARAH = {
  publicRef: '00000000-0000-4000-8000-000000000163',
  nickname: 'Farah',
  tag: 'F44K',
  avatarKey: 'av-05' as const,
  universityShortName: null,
  gender: 'FEMALE' as const,
  online: false,
}
const TAHMID = {
  publicRef: '00000000-0000-4000-8000-000000000164',
  nickname: 'Tahmid',
  tag: 'T77Q',
  avatarKey: 'av-06' as const,
  universityShortName: 'NSU',
  gender: 'MALE' as const,
  online: false,
}
const ZARA = {
  publicRef: '00000000-0000-4000-8000-000000000165',
  nickname: 'Zara',
  tag: 'Z19M',
  avatarKey: 'av-07' as const,
  universityShortName: 'IUB',
  gender: 'FEMALE' as const,
  online: false,
}

const SELF: SelfProfile = {
  publicRef: SELF_REF,
  nickname: 'Muddy',
  tag: '4Y22',
  avatarKey: 'av-01',
  bio: null,
  gender: 'MALE',
  universityShortName: 'NSU',
  departmentName: 'CSE',
  interests: ['Gaming'],
  profileCollection: 'CRIMSON_SAMURAI',
  effectsEnabled: false,
  presence: 'ONLINE',
  dateOfBirth: '2003-08-14',
  status: 'ACTIVE',
  universityId: '00000000-0000-4000-8000-0000000000a1',
  departmentId: '00000000-0000-4000-8000-0000000000b1',
  academic: {
    university: {
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
    },
    department: {
      slug: 'cse',
      name: 'Computer Science and Engineering',
      shortName: 'CSE',
      isCustom: false,
    },
  },
  hobbies: [],
  joinedAt: '2024-08-12T10:00:00.000Z',
  settings: {
    theme: 'CRIMSON_NIGHT',
    profileCollection: 'CRIMSON_SAMURAI',
    effectsEnabled: false,
    reduceMotion: false,
    ageVisibility: 'HIDDEN',
    discoverable: true,
    showPresence: true,
    shareCommonInterests: true,
  },
  deletionRequestedAt: null,
}

const NADIA_REF = '00000000-0000-4000-8000-000000000181'
const RAFI_REF = '00000000-0000-4000-8000-000000000182'
const FARAH_REF = '00000000-0000-4000-8000-000000000183'
const TAHMID_REF = '00000000-0000-4000-8000-000000000184'
const ZARA_REF = '00000000-0000-4000-8000-000000000185'

function conversation(
  ref: string,
  other: DmConversationSummary['other'],
  updatedAt: string,
  lastBody: string,
  extra: Partial<DmConversationSummary> = {},
): DmConversationSummary {
  return {
    ref,
    other,
    lastMessage: { body: lastBody, sentAt: updatedAt, mine: false, kind: 'TEXT' },
    unreadCount: 0,
    canSend: true,
    updatedAt,
    ...extra,
  }
}

function baseConversations(): DmConversationSummary[] {
  return [
    conversation(NADIA_REF, NADIA, '2026-12-21T20:41:00.000Z', 'See you there!', {
      unreadCount: 2,
    }),
    conversation(RAFI_REF, RAFI, '2026-12-20T18:40:00.000Z', 'Lab report is due Friday.'),
    conversation(FARAH_REF, FARAH, '2026-12-20T18:39:00.000Z', 'Saved you a seat.'),
    conversation(TAHMID_REF, TAHMID, '2026-12-20T18:38:00.000Z', 'Send the notes when you can.'),
    conversation(ZARA_REF, ZARA, '2026-12-20T18:37:00.000Z', 'That movie was so good.'),
  ]
}

function baseMessages(): DmMessage[] {
  const lines: ReadonlyArray<readonly [boolean, string]> = [
    [false, 'Hey! Are you going to the coding meetup?'],
    [true, 'Yeah, just wrapping up a lab.'],
    [false, 'A few of us are meeting at the caf\u00e9 first.'],
    [true, 'Sounds good. Around 4?'],
    [false, 'See you there!'],
  ]
  return lines.map(([mine, body], index) => ({
    ref: `00000000-0000-4000-8000-00000000019${index + 1}`,
    conversationRef: NADIA_REF,
    kind: 'TEXT' as const,
    body,
    senderRef: mine ? SELF_REF : NADIA.publicRef,
    clientMessageId: null,
    mine,
    sentAt: new Date(Date.now() - (4 - index) * 15_000).toISOString(),
  }))
}

function installFixture(
  options: {
    conversations?: DmConversationSummary[]
    /** `null` leaves the fixture without an open conversation. */
    activeRef?: string | null
    activeMessages?: DmMessage[]
    typingNickname?: string
  } = {},
) {
  window.__GC_QA__ = {
    auth: { role: 'member' },
    member: {
      avatarKey: SELF.avatarKey,
      profile: SELF,
      messages: {
        conversations: options.conversations ?? baseConversations(),
        ...(options.activeRef === null ? {} : { activeRef: options.activeRef ?? NADIA_REF }),
        activeMessages: options.activeMessages ?? baseMessages(),
        ...(options.typingNickname ? { typingNickname: options.typingNickname } : {}),
      },
    },
  }
}

async function renderReady(conversationRef: string = NADIA_REF) {
  render(<MessagesView conversationRef={conversationRef} />)
  await screen.findByRole('heading', { level: 3, name: 'Messages' })
  expect(document.querySelector('.messages-view[data-ready="true"]')).not.toBeNull()
}

function reset() {
  cleanup()
  delete window.__GC_QA__
  useToastStore.setState({ toasts: [] })
  useProfileStore.setState({ self: null, status: 'idle', error: null })
  useSessionStore.setState({ session: { role: 'anonymous' }, status: 'idle' })
  router.push.mockReset()
  router.replace.mockReset()
}

beforeEach(reset)
afterEach(reset)

describe('MessagesView (fixture mode)', () => {
  it('renders the slim inbox, the conversation bubbles and the typing line without touching the network', async () => {
    const fetchMock = vi.fn(() => {
      throw new Error('fixture mode must not call fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    installFixture({ typingNickname: 'Nadia' })
    await renderReady()

    const side = screen.getByRole('complementary', { name: 'Messages' })
    const rows = Array.from(side.querySelectorAll<HTMLAnchorElement>('a.messages-side__row'))
    expect(rows.map((row) => row.textContent)).toEqual([
      'Nadia2',
      'Rafi',
      'Farah',
      'Tahmid',
      'Zara',
    ])
    expect(rows[0]?.getAttribute('href')).toBe(`/messages/${NADIA_REF}`)
    expect(rows[0]?.getAttribute('aria-current')).toBe('page')
    expect(rows[1]?.getAttribute('aria-current')).toBeNull()
    // Unread marker comes from the server-reported unreadCount only.
    expect(within(rows[0]!).getByLabelText('2 unread').textContent).toBe('2')
    expect(rows[1]?.querySelector('.messages-side__badge')).toBeNull()

    // Header: name + tag, meta line and the two icon actions.
    const thread = screen.getByRole('region', { name: 'Conversation with Nadia' })
    expect(thread.querySelector('.messages-head b')?.textContent).toBe('Nadia#Y82A')
    expect(thread.querySelector('.messages-head__meta')?.textContent).toBe('BRACU  \u00b7  F')
    expect(within(thread).getByRole('button', { name: 'Report Nadia' })).toBeTruthy()
    expect(within(thread).getByRole('button', { name: 'More options for Nadia' })).toBeTruthy()

    // Bubbles: oldest first, incoming and outgoing, grouped under one day divider.
    const log = within(thread).getByRole('log', { name: 'Conversation with Nadia' })
    const bubbles = Array.from(log.querySelectorAll<HTMLElement>('.messages-bubble'))
    expect(bubbles.map((bubble) => bubble.textContent)).toEqual([
      'Hey! Are you going to the coding meetup?',
      'Yeah, just wrapping up a lab.',
      'A few of us are meeting at the caf\u00e9 first.',
      'Sounds good. Around 4?',
      'See you there!',
    ])
    const sides = Array.from(log.querySelectorAll<HTMLElement>('.messages-row')).map((row) =>
      row.getAttribute('data-side'),
    )
    expect(sides).toEqual(['in', 'out', 'in', 'out', 'in'])
    // One divider starting with "Today" (the fixture messages are recent).
    const dividers = log.querySelectorAll('.u-center small')
    expect(dividers).toHaveLength(1)
    expect(dividers[0]?.textContent).toMatch(/^Today, /)

    // Typing indicator, with the ellipsis character from the reference.
    const typing = thread.querySelector('.messages-typing')
    expect(typing?.textContent).toBe('Nadia is typing\u2026')
    expect(typing?.getAttribute('data-typing')).toBe('true')

    // Composer: labelled input, faux placeholder while empty, send enabled state.
    const input = within(thread).getByLabelText('Message Nadia') as HTMLInputElement
    expect(input.value).toBe('')
    expect(thread.querySelector('.messages-composer__placeholder')?.textContent).toBe(
      'Message\u2026',
    )
    const send = within(thread).getByRole('button', { name: 'Send message' })
    expect(send.getAttribute('data-ready')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('typing in the composer hides the faux placeholder and marks send as ready; submitting keeps the draft in fixture mode', async () => {
    const user = userEvent.setup()
    installFixture()
    await renderReady()
    const thread = screen.getByRole('region', { name: 'Conversation with Nadia' })
    const input = within(thread).getByLabelText('Message Nadia') as HTMLInputElement
    await user.type(input, 'On my way!')
    expect(input.value).toBe('On my way!')
    expect(thread.querySelector('.messages-composer__placeholder')).toBeNull()
    expect(
      within(thread).getByRole('button', { name: 'Send message' }).getAttribute('data-ready'),
    ).toBe('true')
    // Fixture mode never emits a real send: submitting leaves the draft alone.
    await user.click(within(thread).getByRole('button', { name: 'Send message' }))
    expect(input.value).toBe('On my way!')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the header menu offers duo/Chess invitations, Remove friend and Block; choosing Invite opens the builder', async () => {
    const user = userEvent.setup()
    installFixture()
    await renderReady()
    const trigger = screen.getByRole('button', { name: 'More options for Nadia' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = screen.getByRole('menu', { name: 'Options for Nadia' })
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Invite to Duo room',
      'Invite to play Chess',
      'Remove friend',
      'Block',
    ])
    await user.click(within(menu).getByRole('menuitem', { name: 'Invite to Duo room' }))
    expect(screen.queryByRole('menu', { name: 'Options for Nadia' })).toBeNull()
    const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog.dialog')).find(
      (element) => element.open || element.hasAttribute('open'),
    )
    expect(dialog).toBeTruthy()
    expect(within(dialog!).getByRole('heading', { name: 'Invite to a Duo room' })).toBeTruthy()
    // Nadia is the only accepted friend handed to the builder (the open chat partner).
    const friends = within(dialog!).getByRole('group', { name: 'Accepted friends' })
    const picks = within(friends).getAllByRole('button')
    expect(picks).toHaveLength(1)
    expect(picks[0]?.textContent).toContain('Nadia')
    expect(picks[0]?.getAttribute('aria-pressed')).toBe('true')
  })

  it('a long inbox collapses to five rows behind All conversations and the search filters it', async () => {
    const user = userEvent.setup()
    const extra = [
      conversation(
        '00000000-0000-4000-8000-000000000186',
        {
          ...FARAH,
          publicRef: '00000000-0000-4000-8000-000000000168',
          nickname: 'Faresha',
          tag: 'F01A',
        },
        '2026-12-19T10:00:00.000Z',
        'Hello there.',
      ),
      conversation(
        '00000000-0000-4000-8000-000000000187',
        {
          ...RAFI,
          publicRef: '00000000-0000-4000-8000-000000000169',
          nickname: 'Iman',
          tag: 'I02B',
        },
        '2026-12-18T10:00:00.000Z',
        'See you soon.',
      ),
    ]
    installFixture({ conversations: [...baseConversations(), ...extra] })
    await renderReady()
    const side = screen.getByRole('complementary', { name: 'Messages' })
    expect(side.querySelectorAll('a.messages-side__row')).toHaveLength(5)
    const more = within(side).getByRole('button', { name: 'All conversations (7)' })
    await user.click(more)
    expect(side.querySelectorAll('a.messages-side__row')).toHaveLength(7)
    const search = within(side).getByLabelText('Search conversations')
    await user.type(search, 'zara')
    const filtered = Array.from(side.querySelectorAll<HTMLAnchorElement>('a.messages-side__row'))
    expect(filtered.map((row) => row.textContent)).toEqual(['Zara'])
    await user.clear(search)
    await user.type(search, 'nobody-here')
    expect(side.querySelectorAll('a.messages-side__row')).toHaveLength(0)
    expect(within(side).getByText('No conversations match that search.')).toBeTruthy()
    await user.click(within(side).getByRole('button', { name: 'Show fewer' }))
    expect(side.querySelectorAll('a.messages-side__row')).toHaveLength(5)
  })

  it('after a friend is removed or blocks, history stays readable and the composer is replaced by the neutral notice', async () => {
    const user = userEvent.setup()
    const conversations = baseConversations().map((row, index) =>
      index === 0 ? { ...row, canSend: false, unreadCount: 0 } : row,
    )
    installFixture({ conversations })
    await renderReady()
    const thread = screen.getByRole('region', { name: 'Conversation with Nadia' })
    // History is still there.
    expect(
      within(thread).getByRole('log', { name: 'Conversation with Nadia' }).textContent,
    ).toContain('See you there!')
    // Composer replaced by a note; no input and no send button.
    const note = within(thread).getByRole('note')
    expect(note.textContent).toBe('You can no longer message this member.')
    expect(within(thread).queryByLabelText('Message Nadia')).toBeNull()
    expect(within(thread).queryByRole('button', { name: 'Send message' })).toBeNull()

    // Menu: invitations and Remove are unavailable, Block stays possible.
    await user.click(screen.getByRole('button', { name: 'More options for Nadia' }))
    const menu = screen.getByRole('menu', { name: 'Options for Nadia' })
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Invite to Duo room',
      'Invite to play Chess',
      'Block',
    ])
    expect(items.slice(0, 2).every((item) => (item as HTMLButtonElement).disabled)).toBe(true)
    expect((items[2] as HTMLButtonElement).disabled).toBe(false)
  })

  it('never reveals whether the other member blocked you: the notice is identical for both cases', async () => {
    installFixture({
      conversations: baseConversations().map((row, index) =>
        index === 0 ? { ...row, canSend: false, unreadCount: 0 } : row,
      ),
    })
    await renderReady()
    const thread = screen.getByRole('region', { name: 'Conversation with Nadia' })
    expect(thread.textContent).not.toMatch(/block(ed)? you/i)
    expect(thread.textContent).toContain('You can no longer message this member.')
  })

  it('shows the empty-inbox guidance when the member has no conversations yet', async () => {
    installFixture({ conversations: [], activeRef: null, activeMessages: [] })
    render(<MessagesView />)
    await screen.findByRole('heading', { level: 3, name: 'Messages' })
    expect(screen.getByText(/No conversations yet\./)).toBeTruthy()
    expect(screen.getByRole('heading', { level: 4, name: 'Choose a conversation' })).toBeTruthy()
  })
})

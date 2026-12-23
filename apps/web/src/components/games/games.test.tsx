// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GAME_BLURBS,
  type GameSeatView,
  type GameView,
  type GamesOverview,
} from '@getconnected/contracts'

/**
 * Phase 17 component checks (UI17, P17.03-P17.05; reference 51).
 *
 * These pin the accessible behaviour of the game invitation overlay (fixture
 * vs live focus and Escape), the in-room games drawer picker (allowed vs
 * Duo-only rows, ready vs not-open-yet, refusal copy), the invitation lobby
 * (invitee Accept / Decline vs inviter Cancel invitation), the finished result
 * (headline, standings, settlement, unanimous rematch), the inline stage
 * (text board with real legal intentions, Resign confirmation, Return to chat)
 * and the public `/games` catalogue. The real socket lifecycle is covered by
 * tests/e2e/phase17-games.spec.ts and the pixel comparison for screen 51 by
 * the visual suite.
 */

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

const api = vi.hoisted(() => ({ fetchGamesOverview: vi.fn() }))
vi.mock('@/lib/games-api', () => ({ fetchGamesOverview: api.fetchGamesOverview }))

const game = vi.hoisted(() => ({
  state: {
    view: null as GameView | null,
    syncing: false,
    error: null as string | null,
    pending: null as string | null,
    actionPending: false,
    feedback: null as string | null,
    sync: vi.fn(),
    command: vi.fn(),
    action: vi.fn(),
    clearFeedback: vi.fn(),
  },
}))
vi.mock('@/stores/game', () => ({
  useGameStore: <T,>(selector: (state: typeof game.state) => T): T => selector(game.state),
}))

const conn = vi.hoisted(() => ({ status: 'connected' as string }))
vi.mock('@/stores/connection', () => ({
  useConnectionStore: <T,>(selector: (state: { status: string }) => T): T =>
    selector({ status: conn.status }),
}))

const session = vi.hoisted(() => ({
  state: {
    hydrate: vi.fn(),
    status: 'ready' as string,
    session: { role: 'anonymous' as string },
  },
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: <T,>(selector: (state: typeof session.state) => T): T => selector(session.state),
}))

const profile = vi.hoisted(() => ({
  state: { self: null as { avatarKey: string } | null, load: vi.fn() },
}))
vi.mock('@/stores/profile', () => ({
  useProfileStore: <T,>(selector: (state: typeof profile.state) => T): T => selector(profile.state),
}))

vi.mock('@/components/shell/MemberShell', () => ({
  MemberShell: ({
    children,
    active,
    avatarKey,
  }: {
    children?: ReactNode
    active?: string
    avatarKey?: string | null
  }) => (
    <main data-shell="member" data-active={active} data-avatar={avatarKey ?? ''}>
      {children}
    </main>
  ),
}))
vi.mock('@/components/shell/PublicShell', () => ({
  PublicShell: ({ children, footer }: { children?: ReactNode; footer?: boolean }) => (
    <main data-shell="public" data-footer={footer ? 'true' : 'false'}>
      {children}
    </main>
  ),
}))

import { GameInviteOverlay } from './GameInviteOverlay'
import { GameStage, RoomGamesPanel } from './GamePanels'
import { GamesView } from './GamesView'

function textOf(element: Element | null | undefined): string {
  return element?.textContent ?? ''
}

function attrOf(element: Element | null | undefined, name: string): string | null {
  return element?.getAttribute(name) ?? null
}

function isDisabled(element: Element | null | undefined): boolean {
  return (element as HTMLButtonElement | null)?.disabled === true
}

// ------------------------------------------------------------------ fixtures

function member(nickname: string, publicRef: string): GameSeatView['member'] {
  return { kind: 'member', publicRef, nickname, avatarKey: 'av-02' }
}

function guest(nickname: string, guestId: string): GameSeatView['member'] {
  return { kind: 'guest', guestId, nickname }
}

const SEATS: GameSeatView[] = [
  { seat: 0, member: member('Nadia', 'ref-nadia') },
  { seat: 1, member: member('Rafi', 'ref-rafi') },
]

const GUEST_SEATS: GameSeatView[] = [
  { seat: 0, member: member('Nadia', 'ref-nadia') },
  { seat: 1, member: guest('Rafi', 'guest-rafi') },
]

const SQUAD_SEATS: GameSeatView[] = [
  { seat: 0, member: member('Nadia', 'ref-nadia') },
  { seat: 1, member: member('Rafi', 'ref-rafi') },
  { seat: 2, member: member('Tisha', 'ref-tisha') },
  { seat: 3, member: member('Arif', 'ref-arif') },
]

const INVITE = {
  by: member('Nadia', 'ref-nadia'),
  kind: 'START' as const,
  gameType: 'CHESS' as const,
  accepted: ['ref-nadia'],
  createdAt: 5000,
  expiresAt: 65000,
}

const OUTCOME = {
  status: 'FINISHED' as const,
  reason: 'reached target',
  endedAt: '2026-12-21T10:00:00.000Z',
  winners: [0],
  standings: [
    { seat: 0, outcome: 'WIN' as const, rank: 1 },
    { seat: 1, outcome: 'LOSS' as const, rank: 2 },
  ],
  settled: true,
}

function view(over: Partial<GameView> = {}): GameView {
  return {
    roomId: 'room-1',
    roomType: 'duo',
    phase: 'idle',
    gameType: null,
    seats: [],
    gameId: null,
    version: 0,
    invite: null,
    snapshot: null,
    outcome: null,
    declinedBy: null,
    abortReason: null,
    selfSeat: null,
    legalActions: [],
    serverTime: 1000,
    ...over,
  }
}

function idle(over: Partial<GameView> = {}): GameView {
  return view(over)
}

function inviting(over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'inviting',
    gameType: 'CHESS',
    seats: SEATS,
    invite: INVITE,
    selfSeat: 1,
    ...over,
  })
}

function active(over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'active',
    gameType: 'CHESS',
    seats: SEATS,
    gameId: 'game-0001',
    version: 3,
    selfSeat: 0,
    snapshot: {
      variant: 'test-race',
      seats: 2,
      target: 9,
      progress: [6, 3],
      turnSeat: 0,
      winnerSeat: null,
      moves: 4,
    },
    legalActions: [
      { type: 'MOVE', amount: 1 },
      { type: 'MOVE', amount: 2 },
      { type: 'MOVE', amount: 3 },
    ],
    ...over,
  })
}

function finished(over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'finished',
    gameType: 'CHESS',
    seats: SEATS,
    gameId: 'game-0001',
    version: 9,
    selfSeat: 0,
    outcome: OUTCOME,
    snapshot: {
      variant: 'test-race',
      seats: 2,
      target: 9,
      progress: [9, 6],
      turnSeat: null,
      winnerSeat: 0,
      moves: 5,
    },
    ...over,
  })
}

const READY_OVERVIEW: GamesOverview = {
  games: [
    {
      gameType: 'LUDO',
      label: 'Ludo',
      roomTypes: ['duo', 'squad'],
      players: { min: 2, max: 4 },
      blurb: GAME_BLURBS.LUDO,
      ready: true,
    },
    {
      gameType: 'CHESS',
      label: 'Chess',
      roomTypes: ['duo'],
      players: { min: 2, max: 2 },
      blurb: GAME_BLURBS.CHESS,
      ready: true,
    },
  ],
  serverTime: 1000,
}

function resetState(): void {
  cleanup()
  game.state.view = null
  game.state.syncing = false
  game.state.error = null
  game.state.pending = null
  game.state.actionPending = false
  game.state.feedback = null
  game.state.sync.mockReset().mockResolvedValue(null)
  game.state.command.mockReset().mockResolvedValue({ ok: true, code: null })
  game.state.action.mockReset().mockResolvedValue({ ok: true, code: null })
  game.state.clearFeedback.mockReset()
  conn.status = 'connected'
  api.fetchGamesOverview.mockReset().mockResolvedValue(READY_OVERVIEW)
  session.state.hydrate.mockReset().mockResolvedValue(undefined)
  session.state.status = 'ready'
  session.state.session = { role: 'anonymous' }
  profile.state.self = null
  profile.state.load.mockReset().mockResolvedValue(undefined)
}

beforeEach(resetState)
afterEach(cleanup)

// --------------------------------------------------------- invitation overlay

describe('GameInviteOverlay (UI17 / reference 51)', () => {
  it('renders the "Ready for a game?" invitation and sends accept / decline intentions', async () => {
    const user = userEvent.setup()
    const onAccept = vi.fn()
    const onDecline = vi.fn()
    const onDismiss = vi.fn()
    render(
      <GameInviteOverlay
        inviterName="Nadia"
        gameType="CHESS"
        onAccept={onAccept}
        onDecline={onDecline}
        onDismiss={onDismiss}
      />,
    )
    const overlay = screen.getByRole('alertdialog', { name: 'Ready for a game?' })
    expect(overlay.getAttribute('data-game-invite')).toBe('live')
    expect(
      document.getElementById(overlay.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Nadia invited you to play Chess.')
    expect(within(overlay).getByText('game invite')).toBeTruthy()

    const accept = within(overlay).getByRole('button', { name: 'Accept invitation' })
    // The live overlay moves focus to the primary action.
    expect(document.activeElement).toBe(accept)
    await user.click(accept)
    expect(onAccept).toHaveBeenCalledTimes(1)

    await user.click(within(overlay).getByRole('button', { name: 'Decline' }))
    expect(onDecline).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('dismisses locally on Escape and on the close glyph without answering', () => {
    const onAccept = vi.fn()
    const onDecline = vi.fn()
    const onDismiss = vi.fn()
    render(
      <GameInviteOverlay
        inviterName="Nadia"
        gameType="LUDO"
        onAccept={onAccept}
        onDecline={onDecline}
        onDismiss={onDismiss}
      />,
    )
    const overlay = screen.getByRole('alertdialog')
    expect(screen.getByText('Nadia invited you to play Ludo.')).toBeTruthy()
    fireEvent.keyDown(overlay, { key: 'Escape' })
    expect(onDismiss).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss invitation' }))
    expect(onDismiss).toHaveBeenCalledTimes(2)
    expect(onAccept).not.toHaveBeenCalled()
    expect(onDecline).not.toHaveBeenCalled()
  })

  it('the capture variant rests unfocused and shows busy states while an answer is in flight', () => {
    const { rerender } = render(
      <GameInviteOverlay
        variant="fixture"
        inviterName="Nadia"
        gameType="CHESS"
        onAccept={vi.fn()}
        onDecline={vi.fn()}
        onDismiss={vi.fn()}
      />,
    )
    const overlay = screen.getByRole('alertdialog')
    expect(overlay.getAttribute('data-game-invite')).toBe('fixture')
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Accept invitation' }),
    )

    rerender(
      <GameInviteOverlay
        inviterName="Nadia"
        gameType="CHESS"
        onAccept={vi.fn()}
        onDecline={vi.fn()}
        onDismiss={vi.fn()}
        busy="accept"
      />,
    )
    expect(isDisabled(screen.getByRole('button', { name: 'Accepting\u2026' }))).toBe(true)
    expect(isDisabled(screen.getByRole('button', { name: 'Decline' }))).toBe(true)

    rerender(
      <GameInviteOverlay
        inviterName="Nadia"
        gameType="CHESS"
        onAccept={vi.fn()}
        onDecline={vi.fn()}
        onDismiss={vi.fn()}
        busy="decline"
        message="The invitation already closed."
      />,
    )
    expect(isDisabled(screen.getByRole('button', { name: 'Declining\u2026' }))).toBe(true)
    expect(textOf(screen.getByRole('status'))).toContain('The invitation already closed.')
  })
})

// ------------------------------------------------------------ room game panel

describe('RoomGamesPanel: picker', () => {
  it('Duo: both games are offered when ready and Invite sends the game type', async () => {
    const user = userEvent.setup()
    game.state.view = idle()
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const panel = screen.getByText('Pick a game for this Duo room.', { exact: false })
    expect(panel).toBeTruthy()
    const chessInvite = await screen.findByRole('button', { name: 'Invite the room to Chess' })
    const ludoInvite = screen.getByRole('button', { name: 'Invite the room to Ludo' })
    expect(isDisabled(chessInvite)).toBe(false)
    expect(isDisabled(ludoInvite)).toBe(false)

    const rows = document.querySelectorAll('.room-games__row')
    expect(rows).toHaveLength(2)
    expect(
      attrOf(document.querySelector('.room-games__row[data-game="chess"]'), 'data-allowed'),
    ).toBe('true')
    expect(
      attrOf(document.querySelector('.room-games__row[data-game="chess"]'), 'data-ready'),
    ).toBe('true')
    expect(textOf(document.querySelector('.room-games__row[data-game="chess"]'))).toContain(
      'Duo game \u00b7 2 players',
    )
    await user.click(chessInvite)
    // A Chess invitation carries the picker's time control; Blitz 5+0 is the
    // default selection (Phase 19, P19.03).
    expect(game.state.command).toHaveBeenCalledWith({
      roomId: 'room-1',
      command: 'INVITE',
      gameType: 'CHESS',
      timeControl: { initialSeconds: 300, incrementSeconds: 0 },
    })
  })

  it('shows a not-ready adapter as "Not open yet" with no Invite button', async () => {
    api.fetchGamesOverview.mockResolvedValue({
      games: [
        { ...READY_OVERVIEW.games[0]!, ready: true },
        { ...READY_OVERVIEW.games[1]!, ready: false },
      ],
      serverTime: 1000,
    })
    game.state.view = idle()
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    await screen.findByRole('button', { name: 'Invite the room to Ludo' })
    const chessRow = document.querySelector('.room-games__row[data-game="chess"]') as HTMLElement
    expect(chessRow.getAttribute('data-ready')).toBe('false')
    expect(within(chessRow).getByText('Not open yet')).toBeTruthy()
    expect(within(chessRow).queryByRole('button')).toBeNull()
  })

  it('Squad: Chess is shown as Duo only without a button while Ludo invites all four seats', async () => {
    game.state.view = idle({ roomType: 'squad', seats: SQUAD_SEATS, selfSeat: 0 })
    render(<RoomGamesPanel roomId="room-1" roomType="squad" onReturnToChat={vi.fn()} />)
    await screen.findByRole('button', { name: 'Invite the room to Ludo' })
    const chessRow = document.querySelector('.room-games__row[data-game="chess"]') as HTMLElement
    const ludoRow = document.querySelector('.room-games__row[data-game="ludo"]') as HTMLElement
    expect(chessRow.getAttribute('data-allowed')).toBe('false')
    expect(within(chessRow).getByText('Duo only')).toBeTruthy()
    expect(within(chessRow).getByText('Duo room only')).toBeTruthy()
    expect(within(chessRow).queryByRole('button')).toBeNull()
    expect(ludoRow.getAttribute('data-allowed')).toBe('true')
    expect(ludoRow.textContent).toContain('Squad game \u00b7 4 players')
    expect(isDisabled(screen.getByRole('button', { name: 'Invite the room to Ludo' }))).toBe(false)
    expect(screen.getByText(/Chess is a two-player game/)).toBeTruthy()
  })

  it('announces the last decline, shows refusal feedback and can retry a failed catalogue', async () => {
    const user = userEvent.setup()
    api.fetchGamesOverview.mockRejectedValueOnce(new Error('offline'))
    game.state.view = idle({ declinedBy: member('Rafi', 'ref-rafi') })
    game.state.feedback = 'The invitation is no longer available.'
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    expect(
      await screen.findByText('We couldn\u2019t check which games are ready right now.'),
    ).toBeTruthy()
    expect(textOf(screen.getByRole('status'))).toContain(
      'Rafi declined the last invitation. You can invite again.',
    )
    expect(
      screen
        .getAllByRole('alert')
        .some((node) => node.textContent?.includes('no longer available')),
    ).toBe(true)

    api.fetchGamesOverview.mockResolvedValue(READY_OVERVIEW)
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(
      isDisabled(await screen.findByRole('button', { name: 'Invite the room to Chess' })),
    ).toBe(false)
    expect(api.fetchGamesOverview).toHaveBeenCalledTimes(2)
  })
})

describe('RoomGamesPanel: invitation lobby', () => {
  it('an invitee sees who accepted, the countdown and Accept / Decline intentions', async () => {
    const user = userEvent.setup()
    game.state.view = inviting({ declinedBy: null })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const lobby = document.querySelector('[data-game-lobby="START"]') as HTMLElement
    expect(lobby).not.toBeNull()
    expect(within(lobby).getByText('Nadia invited you to play Chess.')).toBeTruthy()
    expect(
      within(lobby).getByText('Waiting for Rafi to accept. Starting needs every player to agree.'),
    ).toBeTruthy()
    expect(within(lobby).getByText(/Invitation expires in \d+s/)).toBeTruthy()
    const rows = lobby.querySelectorAll('.game-seats__row')
    expect(rows).toHaveLength(2)
    expect(attrOf(rows[0], 'data-state')).toBe('accepted')
    expect(textOf(rows[0])).toContain('Nadia')
    expect(attrOf(rows[1], 'data-state')).toBe('waiting')
    expect(textOf(rows[1])).toContain('Rafi (you)')

    await user.click(within(lobby).getByRole('button', { name: 'Accept' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: 'room-1', command: 'ACCEPT' })
    await user.click(within(lobby).getByRole('button', { name: 'Decline' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: 'room-1', command: 'DECLINE' })
  })

  it('the inviter cannot accept their own invitation and can cancel it', async () => {
    const user = userEvent.setup()
    game.state.view = inviting({ selfSeat: 0 })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const lobby = document.querySelector('[data-game-lobby="START"]') as HTMLElement
    expect(within(lobby).queryByRole('button', { name: 'Accept' })).toBeNull()
    expect(within(lobby).queryByRole('button', { name: 'Decline' })).toBeNull()
    await user.click(within(lobby).getByRole('button', { name: 'Cancel invitation' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: 'room-1', command: 'CANCEL' })
  })

  it('a Squad invitation names the whole room and waits for everyone who has not accepted', () => {
    game.state.view = inviting({
      roomType: 'squad',
      seats: SQUAD_SEATS,
      invite: { ...INVITE, accepted: ['ref-nadia', 'ref-tisha'] },
      selfSeat: 1,
    })
    render(<RoomGamesPanel roomId="room-1" roomType="squad" onReturnToChat={vi.fn()} />)
    const lobby = document.querySelector('[data-game-lobby="START"]') as HTMLElement
    expect(within(lobby).getByText('Nadia invited the room to play Chess.')).toBeTruthy()
    expect(
      within(lobby).getByText(
        'Waiting for Rafi, Arif to accept. Starting needs every player to agree.',
      ),
    ).toBeTruthy()
    expect(lobby.querySelectorAll('.game-seats__row[data-state="accepted"]')).toHaveLength(2)
    expect(lobby.querySelectorAll('.game-seats__row[data-state="waiting"]')).toHaveLength(2)
  })

  it('shows the reconnecting note while the socket is not connected', () => {
    conn.status = 'reconnecting'
    game.state.view = finished()
    const { rerender } = render(
      <RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />,
    )
    expect(textOf(document.querySelector('.game-conn'))).toContain(
      'Reconnecting\u2026 Your game and moves are saved and will resume.',
    )
    conn.status = 'unavailable'
    rerender(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    expect(textOf(document.querySelector('.game-conn'))).toContain(
      'Realtime is unavailable right now. Your game is saved; retrying\u2026',
    )
    conn.status = 'connected'
    rerender(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    expect(document.querySelector('.game-conn')).toBeNull()
  })
})

describe('RoomGamesPanel: finished, rematch and aborted', () => {
  it('shows the result, standings, single settlement and a Rematch intention', async () => {
    const user = userEvent.setup()
    game.state.view = finished({ selfSeat: 0 })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const result = document.querySelector('.game-result') as HTMLElement
    expect(result.getAttribute('data-game-result')).toBe('FINISHED')
    expect(result.getAttribute('data-self-won')).toBe('true')
    expect(within(result).getByRole('heading', { name: 'You won!' })).toBeTruthy()
    expect(within(result).getByText('reached target')).toBeTruthy()
    expect(within(result).getByText('Result saved to your record once.')).toBeTruthy()
    expect(within(result).getByText('A rematch starts only when you both agree.')).toBeTruthy()
    const standings = within(result).getAllByRole('listitem')
    expect(standings).toHaveLength(2)
    expect(attrOf(standings[0], 'data-outcome')).toBe('WIN')
    expect(textOf(standings[0])).toContain('Nadia (you)')
    expect(attrOf(standings[1], 'data-outcome')).toBe('LOSS')
    expect(textOf(standings[1])).toContain('Rafi')

    await user.click(within(result).getByRole('button', { name: 'Rematch' }))
    // This fixture is a clockless game, so the rematch carries `timeControl: null`
    // (Phase 19: only Chess negotiates a clock, and a clockless game stays untimed).
    expect(game.state.command).toHaveBeenLastCalledWith({
      roomId: 'room-1',
      command: 'REMATCH',
      timeControl: null,
    })
    // The drawer panel also lets the player pick another game after a result.
    await user.click(within(result).getByRole('button', { name: 'Choose another game' }))
    expect(await screen.findByRole('button', { name: 'Invite the room to Chess' })).toBeTruthy()
    expect(
      document.querySelector('[data-game-phase="finished"] [data-game-picker="true"]'),
    ).not.toBeNull()
    expect(document.querySelector('.game-result')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Back to the result' }))
    expect(document.querySelector('.game-result')).not.toBeNull()
  })

  it('the loser sees the winner by nickname and never "(you)" on the winner row', () => {
    game.state.view = finished({ selfSeat: 1 })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const result = document.querySelector('.game-result') as HTMLElement
    expect(result.getAttribute('data-self-won')).toBe('false')
    expect(within(result).getByRole('heading', { name: 'Nadia won.' })).toBeTruthy()
    const winnerRow = result.querySelector(
      '.game-result__standing[data-outcome="WIN"]',
    ) as HTMLElement
    expect(winnerRow.textContent).toContain('Nadia')
    expect(winnerRow.textContent).not.toContain('(you)')
    expect(textOf(result.querySelector('.game-result__standing[data-outcome="LOSS"]'))).toContain(
      'Rafi (you)',
    )
  })

  it('a guest seat is told its result is not saved to a profile', () => {
    game.state.view = finished({ seats: GUEST_SEATS, selfSeat: 1 })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    expect(
      screen.getByText('Result recorded for this room. Guest games are not saved to a profile.'),
    ).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Nadia won.' })).toBeTruthy()
  })

  it('a rematch vote restarts nothing until everyone agrees: Accept rematch / Cancel rematch', async () => {
    const user = userEvent.setup()
    game.state.view = finished({
      phase: 'inviting',
      invite: {
        by: member('Rafi', 'ref-rafi'),
        kind: 'REMATCH',
        gameType: 'CHESS',
        accepted: ['ref-rafi'],
        createdAt: 9000,
        expiresAt: 69000,
      },
      selfSeat: 0,
    })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const result = document.querySelector('.game-result') as HTMLElement
    const rematch = document.querySelector('[data-game-lobby="REMATCH"]') as HTMLElement
    expect(rematch).not.toBeNull()
    expect(within(rematch).getByText('Rafi wants a rematch of Chess.')).toBeTruthy()
    // The finished result stays on screen while the vote is open; no plain Rematch button.
    expect(within(result).getByRole('heading', { name: 'You won!' })).toBeTruthy()
    expect(within(result).queryByRole('button', { name: 'Rematch' })).toBeNull()
    await user.click(within(rematch).getByRole('button', { name: 'Accept rematch' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: 'room-1', command: 'ACCEPT' })

    await user.click(within(rematch).getByRole('button', { name: 'Decline' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: 'room-1', command: 'DECLINE' })
  })

  it('the rematch asker only has Cancel rematch, and a decline is announced', async () => {
    const user = userEvent.setup()
    game.state.view = finished({
      phase: 'inviting',
      invite: {
        by: member('Rafi', 'ref-rafi'),
        kind: 'REMATCH',
        gameType: 'CHESS',
        accepted: ['ref-rafi'],
        createdAt: 9000,
        expiresAt: 69000,
      },
      selfSeat: 1,
    })
    const { rerender } = render(
      <RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />,
    )
    const rematch = document.querySelector('[data-game-lobby="REMATCH"]') as HTMLElement
    expect(within(rematch).queryByRole('button', { name: 'Accept rematch' })).toBeNull()
    await user.click(within(rematch).getByRole('button', { name: 'Cancel rematch' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: 'room-1', command: 'CANCEL' })

    game.state.view = finished({ selfSeat: 1, declinedBy: member('Nadia', 'ref-nadia') })
    rerender(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    expect(screen.getByText('Nadia declined the rematch.')).toBeTruthy()
    expect(isDisabled(screen.getByRole('button', { name: 'Rematch' }))).toBe(false)
  })

  it('a draw lists both seats as winners without calling either one a loser', () => {
    game.state.view = finished({
      selfSeat: 0,
      outcome: {
        ...OUTCOME,
        winners: [],
        standings: [
          { seat: 0, outcome: 'DRAW', rank: 1 },
          { seat: 1, outcome: 'DRAW', rank: 1 },
        ],
      },
    })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    const result = document.querySelector('.game-result') as HTMLElement
    expect(within(result).getByRole('heading', { name: 'It\u2019s a draw.' })).toBeTruthy()
    expect(result.querySelectorAll('.game-result__standing[data-outcome="DRAW"]')).toHaveLength(2)
  })

  it('an aborted game explains why it stopped and says nothing was saved', () => {
    game.state.view = view({
      phase: 'aborted',
      gameType: 'LUDO',
      seats: SEATS,
      abortReason: 'left',
      selfSeat: 0,
    })
    render(<RoomGamesPanel roomId="room-1" roomType="duo" onReturnToChat={vi.fn()} />)
    expect(screen.getByText('The game stopped because someone left the room.')).toBeTruthy()
    expect(screen.getByText(/Nothing was saved and no statistics changed/)).toBeTruthy()
    expect(document.querySelector('.game-result')).toBeNull()
  })
})

// --------------------------------------------------------------- inline stage

describe('GameStage: active board, legal intentions, resign and return to chat', () => {
  it('shows the turn, the text board from the real snapshot and the real legal moves', async () => {
    const user = userEvent.setup()
    const onIntent = game.state.action
    game.state.view = active()
    const handlers = { onReturnToChat: vi.fn(), onOpenChat: vi.fn(), onOpenPicker: vi.fn() }
    render(
      <GameStage
        view={active()}
        onReturnToChat={handlers.onReturnToChat}
        onOpenChat={handlers.onOpenChat}
        onOpenPicker={handlers.onOpenPicker}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(stage.getAttribute('data-game-stage')).toBe('active')
    expect(stage.getAttribute('data-game-type')).toBe('CHESS')
    expect(stage.getAttribute('aria-label')).toBe('Chess game')
    expect(within(stage).getByRole('heading', { name: 'Chess' })).toBeTruthy()
    expect(within(stage).getByText('In progress')).toBeTruthy()
    expect(within(stage).getByText('Your turn.')).toBeTruthy()

    // No engine is registered in Phase 17, so the accessible text board shows.
    const board = stage.querySelector('.game-board') as HTMLElement
    expect(board.getAttribute('data-engine')).toBe('text')
    expect(
      attrOf(
        within(stage).getByRole('progressbar', { name: 'Nadia (you) progress' }),
        'aria-valuenow',
      ),
    ).toBe('6')
    expect(
      attrOf(within(stage).getByRole('progressbar', { name: 'Rafi progress' }), 'aria-valuenow'),
    ).toBe('3')
    expect(within(stage).getByText('4 moves played')).toBeTruthy()

    const moves = within(stage).getByRole('group', { name: 'Your moves' })
    expect(
      within(moves)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Move (Amount 1)', 'Move (Amount 2)', 'Move (Amount 3)'])
    await user.click(within(moves).getByRole('button', { name: 'Move (Amount 2)' }))
    expect(onIntent).toHaveBeenCalledTimes(1)
    expect(onIntent).toHaveBeenCalledWith({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 3,
      action: { type: 'MOVE', amount: 2 },
    })

    // Seat list marks the viewer and shows both seats.
    expect(stage.querySelectorAll('.game-seats__row')).toHaveLength(2)
    expect(textOf(stage.querySelector('.game-seats__row[data-seat="0"]'))).toContain('Nadia (you)')

    // The stage hides Chat on wide screens via CSS but keeps the control; Return to chat works.
    await user.click(within(stage).getByRole('button', { name: 'Return to chat' }))
    expect(handlers.onReturnToChat).toHaveBeenCalledTimes(1)
    await user.click(within(stage).getByRole('button', { name: 'Chat' }))
    expect(handlers.onOpenChat).toHaveBeenCalledTimes(1)
    // "Game menu" only exists once a game is finished.
    expect(within(stage).queryByRole('button', { name: 'Game menu' })).toBeNull()
  })

  it('the waiting player gets no move buttons and sees "Waiting for <name>…"', () => {
    const waiting = active({
      selfSeat: 1,
      legalActions: [],
      snapshot: {
        variant: 'test-race',
        seats: 2,
        target: 9,
        progress: [6, 3],
        turnSeat: 0,
        winnerSeat: null,
        moves: 4,
      },
    })
    render(
      <GameStage
        view={waiting}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(within(stage).getByText('Waiting for Nadia\u2026')).toBeTruthy()
    expect(within(stage).queryByRole('group', { name: 'Your moves' })).toBeNull()
    expect(isDisabled(within(stage).getByRole('button', { name: 'Resign' }))).toBe(false)
  })

  it('Resign asks for confirmation; Keep playing cancels and Resign concedes', async () => {
    const user = userEvent.setup()
    game.state.view = active()
    render(
      <GameStage
        view={active()}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Resign' }))
    const dialog = await screen.findByRole('dialog', { name: 'Resign this game?' })
    expect(dialog.textContent).toContain('Resigning concedes the game for your seat right away.')
    await user.click(within(dialog).getByRole('button', { name: 'Keep playing' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Resign this game?' })).toBeNull(),
    )
    expect(game.state.command).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Resign' }))
    const confirmDialog = await screen.findByRole('dialog', { name: 'Resign this game?' })
    await user.click(within(confirmDialog).getByRole('button', { name: 'Resign' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: 'room-1', command: 'RESIGN' })
  })

  it('a spectator holds no seat and therefore has no Resign control', () => {
    const spectating = active({ selfSeat: null, legalActions: [], snapshot: null })
    game.state.view = spectating
    render(
      <GameStage
        view={spectating}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Resign' })).toBeNull()
    expect(screen.getByText('Spectating.')).toBeTruthy()
  })

  it('a finished game shows the result, Rematch, Game menu → picker, and omits the board', async () => {
    const user = userEvent.setup()
    const onOpenPicker = vi.fn()
    game.state.view = finished()
    render(
      <GameStage
        view={finished()}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={onOpenPicker}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(stage.getAttribute('data-game-stage')).toBe('finished')
    expect(stage.querySelector('.game-board')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resign' })).toBeNull()
    const result = document.querySelector('.game-result') as HTMLElement
    expect(result.getAttribute('data-self-won')).toBe('true')
    await user.click(within(result).getByRole('button', { name: 'Rematch' }))
    expect(game.state.command).toHaveBeenLastCalledWith({
      roomId: 'room-1',
      command: 'REMATCH',
      timeControl: null,
    })
    await user.click(screen.getByRole('button', { name: 'Game menu' }))
    expect(onOpenPicker).toHaveBeenCalledTimes(1)
  })

  it('"Choose another game" swaps the result for the picker and "Back to the result" returns', async () => {
    const user = userEvent.setup()
    game.state.view = finished()
    render(
      <GameStage
        view={finished()}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Choose another game' }))
    await screen.findByRole('button', { name: 'Invite the room to Chess' })
    expect(document.querySelector('.game-stage__picker [data-game-picker="true"]')).not.toBeNull()
    expect(document.querySelector('.game-result')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Game menu' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Back to the result' }))
    expect(document.querySelector('.game-result')).not.toBeNull()
  })

  it('a rematch invitation in the stage keeps the result visible with Accept rematch', () => {
    game.state.view = finished({
      phase: 'inviting',
      invite: {
        by: member('Rafi', 'ref-rafi'),
        kind: 'REMATCH',
        gameType: 'CHESS',
        accepted: ['ref-rafi'],
        createdAt: 9000,
        expiresAt: 69000,
      },
      selfSeat: 0,
    })
    render(
      <GameStage
        view={game.state.view}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(stage.getAttribute('data-game-stage')).toBe('inviting')
    expect(screen.getByText('Rafi wants a rematch of Chess.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept rematch' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Game menu' })).toBeTruthy()
  })
})

// -------------------------------------------------------- real Ludo stage

function ludoSnapshot(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    variant: 'ludo',
    seats: 4,
    colours: ['red', 'green', 'blue', 'yellow'],
    tokens: [
      [-1, -1, 2, -1],
      [-1, -1, 3, -1],
      [-1, -1, 2, -1],
      [-1, -1, 1, -1],
    ],
    turnSeat: 0,
    phase: 'awaiting_roll',
    die: null,
    sixStreak: 0,
    ranked: [],
    moveCount: 3,
    rollCount: 3,
    lastAction: null,
    ...over,
  }
}

function squadLudo(over: Partial<GameView> = {}): GameView {
  return view({
    roomType: 'squad',
    phase: 'active',
    gameType: 'LUDO',
    seats: SQUAD_SEATS,
    gameId: 'game-0001',
    version: 3,
    selfSeat: 0,
    snapshot: ludoSnapshot(),
    legalActions: [{ type: 'ROLL' }],
    ...over,
  })
}

describe('GameStage: real Ludo (Phase 18)', () => {
  it('shows the approved DOM board in the room stage, with Roll dice for the holder and Open Ludo board', async () => {
    const user = userEvent.setup()
    const onIntent = game.state.action
    render(
      <GameStage
        view={squadLudo()}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(stage.getAttribute('data-game-stage')).toBe('active')
    expect(stage.getAttribute('data-game-type')).toBe('LUDO')
    expect(stage.getAttribute('aria-label')).toBe('Ludo game')
    expect(within(stage).getByRole('heading', { name: 'Ludo' })).toBeTruthy()
    expect(within(stage).getByText('Your turn.')).toBeTruthy()

    // The real board is the DOM surface here; the Babylon layer only mounts on /room/:id/ludo.
    const board = stage.querySelector('.game-board') as HTMLElement
    expect(board.getAttribute('data-game-board')).toBe('LUDO')
    expect(board.getAttribute('data-engine')).toBe('dom')
    const host = board.querySelector('.game-board__ludo') as HTMLElement
    expect(host.getAttribute('data-ludo-room-board')).toBe('true')
    const grid = host.querySelector('.ludo-board[data-ludo-board="true"]') as HTMLElement
    expect(grid.getAttribute('data-seats')).toBe('4')
    expect(grid.querySelectorAll('.ludo-cell[data-cell]')).toHaveLength(225)
    expect(grid.querySelectorAll('[data-base]')).toHaveLength(4)
    expect(grid.querySelectorAll('[data-star="true"]')).toHaveLength(4)
    // The fixture tokens are on the shared track in seat colours.
    expect(
      grid.querySelector('[data-cell="7:4"] .ludo-token[data-seat="0"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      grid.querySelector('[data-cell="5:9"] .ludo-token[data-seat="1"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      grid.querySelector('[data-cell="9:12"] .ludo-token[data-seat="2"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      grid.querySelector('[data-cell="13:7"] .ludo-token[data-seat="3"][data-token="2"]'),
    ).not.toBeNull()
    // No token buttons while the seat still has to roll.
    expect(grid.querySelectorAll('button.ludo-token')).toHaveLength(0)

    // Roll dice is the single legal action in awaiting_roll.
    const moves = within(stage).getByRole('group', { name: 'Your moves' })
    const moveButtons = within(moves).getAllByRole('button')
    expect(moveButtons.map((button) => button.textContent)).toEqual(['Roll dice'])
    await user.click(moveButtons[0] as HTMLElement)
    expect(onIntent).toHaveBeenCalledTimes(1)
    expect(onIntent).toHaveBeenCalledWith({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 3,
      action: { type: 'ROLL' },
    })

    // The link to the full Ludo screen is beside the board controls.
    const open = stage.querySelector('a[data-ludo-open-board="true"]') as HTMLAnchorElement
    expect(open.getAttribute('href')).toBe('/room/room-1/ludo')
    expect(open.textContent).toBe('Open Ludo board')
  })

  it('after a six: lists Move (Token N) buttons from legalActions and sends the same MOVE intentions', async () => {
    const user = userEvent.setup()
    const onIntent = game.state.action
    const view = squadLudo({
      snapshot: ludoSnapshot({
        phase: 'awaiting_move',
        die: 6,
        lastAction: { type: 'ROLL', seat: 0, die: 6, forfeited: false, endedTurn: false },
      }),
      legalActions: [
        { type: 'MOVE', token: 0 },
        { type: 'MOVE', token: 1 },
        { type: 'MOVE', token: 2 },
        { type: 'MOVE', token: 3 },
      ],
    })
    render(
      <GameStage
        view={view}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    const moves = within(stage).getByRole('group', { name: 'Your moves' })
    const buttons = within(moves).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Move (Token 1)',
      'Move (Token 2)',
      'Move (Token 3)',
      'Move (Token 4)',
    ])
    expect(within(stage).queryByRole('button', { name: 'Roll dice' })).toBeNull()

    // On the board itself the same four tokens are keyboard buttons: the red
    // token already out on the track first, then the three still in the base.
    const board = stage.querySelector('.game-board[data-game-board="LUDO"]') as HTMLElement
    const tokenButtons = Array.from(
      board.querySelectorAll<HTMLButtonElement>('button.ludo-token--legal'),
    )
    expect(tokenButtons.map((button) => button.getAttribute('data-token'))).toEqual([
      '2',
      '0',
      '1',
      '3',
    ])
    expect(
      tokenButtons.map(
        (button) => button.closest('[data-slot]')?.getAttribute('data-slot') ?? 'track',
      ),
    ).toEqual(['track', 'red:0', 'red:1', 'red:3'])

    await user.click(within(moves).getByRole('button', { name: 'Move (Token 2)' }))
    expect(onIntent).toHaveBeenCalledTimes(1)
    expect(onIntent).toHaveBeenCalledWith({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 3,
      action: { type: 'MOVE', token: 1 },
    })

    // Clicking the red token on the track sends MOVE for that same token.
    await user.click(tokenButtons[0] as HTMLElement)
    expect(onIntent).toHaveBeenCalledTimes(2)
    expect(onIntent).toHaveBeenLastCalledWith({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 3,
      action: { type: 'MOVE', token: 2 },
    })
  })

  it('a waiting Duo seat gets a two-seat board with no controls and sees who is playing', () => {
    const view = squadLudo({
      roomType: 'duo',
      seats: SEATS,
      selfSeat: 1,
      snapshot: ludoSnapshot({
        seats: 2,
        colours: ['red', 'blue'],
        tokens: [
          [-1, -1, 2, -1],
          [-1, 3, -1, -1],
        ],
      }),
      legalActions: [],
    })
    render(
      <GameStage
        view={view}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(stage.querySelector('.game-panel__turn')?.textContent).toBe('Waiting for Nadia\u2026')
    expect(within(stage).queryByRole('group', { name: 'Your moves' })).toBeNull()
    expect(within(stage).queryByRole('button', { name: 'Roll dice' })).toBeNull()
    const grid = stage.querySelector('.ludo-board[data-ludo-board="true"]') as HTMLElement
    expect(grid.getAttribute('data-seats')).toBe('2')
    expect(grid.querySelectorAll('button')).toHaveLength(0)
    expect(
      Array.from(grid.querySelectorAll('[data-base]')).map((base) =>
        base.getAttribute('data-active'),
      ),
    ).toEqual(['true', 'false', 'true', 'false'])
    // Only the two Duo seats are listed.
    expect(stage.querySelectorAll('.game-seats__row')).toHaveLength(2)
    expect(stage.querySelector('a[data-ludo-open-board="true"]')?.getAttribute('href')).toBe(
      '/room/room-1/ludo',
    )
  })

  it('a finished Ludo game keeps the Open Ludo board link beside the result', () => {
    const finishedLudo = squadLudo({
      phase: 'finished',
      snapshot: ludoSnapshot({
        phase: 'finished',
        turnSeat: null,
        tokens: [
          [56, 56, 56, 56],
          [56, 56, 56, 20],
          [56, 4, -1, -1],
          [-1, -1, -1, -1],
        ],
        ranked: [0, 1, 2],
      }),
      outcome: {
        status: 'FINISHED',
        reason: 'all ranked',
        endedAt: '2026-12-21T10:05:00.000Z',
        winners: [0],
        standings: [
          { seat: 0, outcome: 'WIN', rank: 1 },
          { seat: 1, outcome: 'LOSS', rank: 2 },
          { seat: 2, outcome: 'LOSS', rank: 3 },
          { seat: 3, outcome: 'LOSS', rank: 4 },
        ],
        settled: true,
      },
      legalActions: [],
    })
    game.state.view = finishedLudo
    render(
      <GameStage
        view={finishedLudo}
        onReturnToChat={vi.fn()}
        onOpenChat={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    )
    const stage = document.querySelector('section.game-stage') as HTMLElement
    expect(stage.getAttribute('data-game-stage')).toBe('finished')
    expect(stage.querySelector('.game-board')).toBeNull()
    const open = stage.querySelector('a[data-ludo-open-board="true"]') as HTMLAnchorElement
    expect(open.getAttribute('href')).toBe('/room/room-1/ludo')
    expect(open.textContent).toBe('Open Ludo board')
    expect(screen.getByRole('button', { name: 'Rematch' })).toBeTruthy()
  })
})

// ------------------------------------------------------------ public /games

describe('GamesView (/games)', () => {
  it('anonymous visitors see the real catalogue and calls to action to guest or sign up', async () => {
    render(<GamesView />)
    const view = document.querySelector('.games-view[data-games-view="true"]') as HTMLElement
    expect(view.getAttribute('data-session-role')).toBe('anonymous')
    expect(attrOf(screen.getByRole('main'), 'data-shell')).toBe('public')
    expect(await screen.findByRole('heading', { name: 'Ludo' })).toBeTruthy()
    const cards = document.querySelectorAll('.games-card')
    expect(cards).toHaveLength(2)
    const ludo = document.querySelector('.games-card[data-game="ludo"]') as HTMLElement
    const chess = document.querySelector('.games-card[data-game="chess"]') as HTMLElement
    expect(ludo.getAttribute('data-ready')).toBe('true')
    expect(within(ludo).getByText('2-4 players \u00b7 Starts in Duo or Squad rooms')).toBeTruthy()
    expect(within(ludo).getByText('Ready')).toBeTruthy()
    expect(within(ludo).getByText(/Open a room and pick Ludo from the gamepad/)).toBeTruthy()
    expect(within(chess).getByText('2 players \u00b7 Starts in Duo rooms only')).toBeTruthy()
    expect(within(chess).getByText(/Open a room and pick Chess from the gamepad/)).toBeTruthy()
    expect(attrOf(screen.getByRole('link', { name: 'Play as a guest' }), 'href')).toBe('/guest')
    expect(attrOf(screen.getByRole('link', { name: 'Create an account' }), 'href')).toBe('/signup')
    // Nothing on this page starts a game: no Invite / Play / Start buttons.
    expect(within(view).queryByRole('button')).toBeNull()
    expect(screen.getByRole('heading', { name: 'How a game starts' })).toBeTruthy()
    expect(document.querySelectorAll('.games-view__steps li')).toHaveLength(3)
    expect(session.state.hydrate).toHaveBeenCalled()
    expect(profile.state.load).not.toHaveBeenCalled()
  })

  it('members see the member shell and calls to action to rooms and Messages', async () => {
    session.state.session = { role: 'member' }
    profile.state.self = { avatarKey: 'av-05' }
    render(<GamesView />)
    expect(await screen.findByRole('heading', { name: 'Ludo' })).toBeTruthy()
    const shell = screen.getByRole('main')
    expect(shell.getAttribute('data-shell')).toBe('member')
    expect(shell.getAttribute('data-active')).toBe('games')
    expect(shell.getAttribute('data-avatar')).toBe('av-05')
    expect(attrOf(screen.getByRole('link', { name: 'Find a room' }), 'href')).toBe('/rooms')
    expect(attrOf(screen.getByRole('link', { name: 'Invite a friend' }), 'href')).toBe('/messages')
    expect(screen.queryByRole('link', { name: 'Play as a guest' })).toBeNull()
    await waitFor(() => expect(profile.state.load).toHaveBeenCalled())
  })

  it('a game whose adapter is not ready is shown honestly as "Not open yet"', async () => {
    api.fetchGamesOverview.mockResolvedValue({
      games: [
        { ...READY_OVERVIEW.games[0]!, ready: false },
        { ...READY_OVERVIEW.games[1]!, ready: false },
      ],
      serverTime: 1000,
    })
    render(<GamesView />)
    const ludo = (await screen.findByRole('heading', { name: 'Ludo' })).closest(
      '.games-card',
    ) as HTMLElement
    expect(ludo.getAttribute('data-ready')).toBe('false')
    expect(within(ludo).getByText('Not open yet')).toBeTruthy()
    expect(
      within(ludo).getByText(
        /Ludo is not playable yet\. It opens here as soon as its board is ready/,
      ),
    ).toBeTruthy()
    expect(within(ludo).queryByText('Ready')).toBeNull()
  })

  it('a failed catalogue shows a plain error and Retry fetches it again', async () => {
    const user = userEvent.setup()
    api.fetchGamesOverview
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(READY_OVERVIEW)
    render(<GamesView />)
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The games list is unavailable right now.',
    )
    expect(screen.queryByRole('heading', { name: 'Ludo' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Ludo' })).toBeTruthy()
    expect(api.fetchGamesOverview).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

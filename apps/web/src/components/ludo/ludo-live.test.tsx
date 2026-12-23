// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  GameSeatView,
  GameView,
  MatchmakingSnapshot,
  RoomEndedEvent,
  RoomMember,
  RoomSnapshot,
} from '@getconnected/contracts'
import type { RoomChatMessage } from '@/stores/room-chat'
import type { LudoSnapshot } from '@/lib/ludo'

/**
 * Phase 18 live Ludo screen (`/room/:id/ludo`; UI18, P18.04/P18.05).
 *
 * Every value comes from the authoritative GameView and the room chat store:
 * these tests pin that the screen
 *  - draws the approved board from the snapshot and offers Roll dice / token
 *    moves only when the server's legalActions hold them for the viewer's seat;
 *  - tells every seat whose turn it is in words as well as colour;
 *  - shows the finished result (headline, ranking, settlement) and can dismiss
 *    and restore it, then starts the unanimous rematch lobby;
 *  - renders the START invitation overlay and the consent lobby;
 *  - shows honest state frames (anonymous, ended, not in room, no game, other
 *    game, error, aborted) with routes back to the room;
 *  - sends real room chat and toggles sound;
 *  - mounts the lazy Babylon.js layer over the board and falls back to the
 *    same DOM board when the engine is unavailable.
 *
 * The real sockets, dice, other clients and the rendered engine are covered by
 * tests/e2e/phase18-ludo.spec.ts and tests/integration/ludo.test.ts.
 */

// ------------------------------------------------------------------- mocks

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

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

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
vi.mock('@/stores/game', () => {
  const hook = <T,>(selector: (state: typeof game.state) => T): T => selector(game.state)
  return {
    useGameStore: Object.assign(hook, { getState: () => game.state }),
    gameErrorText: (code: string) => `Game error: ${code}`,
  }
})

const conn = vi.hoisted(() => ({ status: 'connected' }))
vi.mock('@/stores/connection', () => ({
  useConnectionStore: <T,>(selector: (state: { status: string }) => T): T =>
    selector({ status: conn.status }),
}))

const session = vi.hoisted(() => ({
  state: {
    hydrate: vi.fn(),
    status: 'ready' as string,
    session: { role: 'guest' as string },
  },
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: <T,>(selector: (state: typeof session.state) => T): T => selector(session.state),
}))

const mm = vi.hoisted(() => ({
  state: {
    snapshot: null as MatchmakingSnapshot | null,
    pending: null as string | null,
    sync: vi.fn(),
  },
}))
vi.mock('@/stores/matchmaking', () => ({
  useMatchmakingStore: <T,>(selector: (state: typeof mm.state) => T): T => selector(mm.state),
}))

const chat = vi.hoisted(() => ({
  state: {
    roomId: null as string | null,
    room: null as RoomSnapshot | null,
    self: null as RoomMember | null,
    messages: [] as RoomChatMessage[],
    lastSeq: 0,
    syncing: false,
    error: null as string | null,
    ended: null as RoomEndedEvent | null,
    sync: vi.fn(),
    send: vi.fn(),
    setSoundOn: vi.fn(),
    markRead: vi.fn(),
  },
}))
vi.mock('@/stores/room-chat', () => ({
  useRoomChatStore: <T,>(selector: (state: typeof chat.state) => T): T => selector(chat.state),
}))

const sound = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const state = { on: true }
  return {
    state,
    listeners,
    set(on: boolean) {
      state.on = on
      for (const listener of Array.from(listeners)) listener()
    },
    unlock: vi.fn(),
  }
})
vi.mock('@/lib/room-sound', async () => {
  const React = await import('react')
  return {
    useSoundPrefs: () => {
      const global = React.useSyncExternalStore(
        (listener: () => void) => {
          sound.listeners.add(listener)
          return () => {
            sound.listeners.delete(listener)
          }
        },
        () => sound.state.on,
        () => true,
      )
      return { global }
    },
    installSoundUnlock: () => () => undefined,
    setGlobalSound: (on: boolean) => sound.set(on),
    unlockAudio: () => sound.unlock(),
  }
})

const engine = vi.hoisted(() => ({ load: vi.fn(), dispose: vi.fn(), register: vi.fn() }))
vi.mock('@/lib/game-engines', () => ({
  loadGameEngine: engine.load,
  disposeGameEngine: engine.dispose,
}))
vi.mock('@/lib/ludo-engine', () => ({ registerLudoEngine: engine.register }))

import { LudoLive } from './LudoLive'

// ---------------------------------------------------------------- fixtures

const ROOM_ID = 'room-1'
const NOW = Date.now()

const SELF: RoomMember = {
  kind: 'member',
  publicRef: 'ref-me',
  nickname: 'Nadia',
  avatarKey: 'av-02',
}
const RAFI: RoomMember = {
  kind: 'member',
  publicRef: 'ref-rafi',
  nickname: 'Rafi',
  avatarKey: 'av-03',
}
const TISHA: RoomMember = {
  kind: 'member',
  publicRef: 'ref-tisha',
  nickname: 'Tisha',
  avatarKey: 'av-04',
}
const ARIF: RoomMember = { kind: 'guest', guestId: 'guest-arif', nickname: 'Arif' }

const SQUAD_SEATS: GameSeatView[] = [
  { seat: 0, member: SELF },
  { seat: 1, member: RAFI },
  { seat: 2, member: TISHA },
  { seat: 3, member: ARIF },
]
const DUO_SEATS: GameSeatView[] = [
  { seat: 0, member: SELF },
  { seat: 1, member: RAFI },
]

function roomSnapshot(roomType: 'duo' | 'squad' = 'squad'): RoomSnapshot {
  return {
    roomId: ROOM_ID,
    roomType,
    createdAt: '2026-12-21T10:00:00.000Z',
    members: roomType === 'duo' ? [SELF, RAFI] : [SELF, RAFI, TISHA, ARIF],
  }
}

function inRoom(roomType: 'duo' | 'squad' = 'squad'): MatchmakingSnapshot {
  return {
    state: 'in_room',
    queue: null,
    reservation: null,
    room: roomSnapshot(roomType),
    self: SELF,
    serverTime: NOW,
  }
}

function idleMatch(): MatchmakingSnapshot {
  return { state: 'idle', queue: null, reservation: null, room: null, self: null, serverTime: NOW }
}

const BASE_TOKENS = [
  [-1, -1, -1, -1],
  [-1, -1, -1, -1],
  [-1, -1, -1, -1],
  [-1, -1, -1, -1],
]

function ludo(over: Partial<LudoSnapshot> = {}): LudoSnapshot {
  return {
    variant: 'ludo',
    seats: 4,
    colours: ['red', 'green', 'blue', 'yellow'],
    tokens: BASE_TOKENS,
    turnSeat: 0,
    phase: 'awaiting_roll',
    die: null,
    sixStreak: 0,
    ranked: [],
    moveCount: 0,
    rollCount: 0,
    lastAction: null,
    ...over,
  }
}

function tokenRows(...rows: number[][]): LudoSnapshot['tokens'] {
  return rows as unknown as LudoSnapshot['tokens']
}

function raw(snapshot: LudoSnapshot): Record<string, unknown> {
  return { ...snapshot } as unknown as Record<string, unknown>
}

function view(over: Partial<GameView> = {}): GameView {
  return {
    roomId: ROOM_ID,
    roomType: 'squad',
    phase: 'active',
    gameType: 'LUDO',
    seats: SQUAD_SEATS,
    gameId: 'game-0001',
    version: 5,
    invite: null,
    snapshot: null,
    outcome: null,
    declinedBy: null,
    abortReason: null,
    selfSeat: 0,
    legalActions: [],
    serverTime: NOW,
    ...over,
  }
}

const FINAL_TOKENS = tokenRows(
  [56, 56, 56, 56],
  [56, 56, 56, 20],
  [56, 4, -1, -1],
  [-1, -1, -1, -1],
)

function finalSnapshot(over: Partial<LudoSnapshot> = {}): LudoSnapshot {
  return ludo({
    tokens: FINAL_TOKENS,
    phase: 'finished',
    turnSeat: null,
    ranked: [0, 1, 2],
    ...over,
  })
}

const OUTCOME = {
  status: 'FINISHED' as const,
  reason: 'all_ranked',
  endedAt: '2026-12-21T10:05:00.000Z',
  winners: [0],
  standings: [
    { seat: 0, outcome: 'WIN' as const, rank: 1 },
    { seat: 1, outcome: 'LOSS' as const, rank: 2 },
    { seat: 2, outcome: 'LOSS' as const, rank: 3 },
    { seat: 3, outcome: 'LOSS' as const, rank: 4 },
  ],
  settled: true,
}

function finishedView(over: Partial<GameView> = {}): GameView {
  return view({ phase: 'finished', snapshot: raw(finalSnapshot()), outcome: OUTCOME, ...over })
}

function message(over: Partial<RoomChatMessage> & { clientKey: string }): RoomChatMessage {
  return {
    messageId: over.clientKey,
    seq: 1,
    sender: RAFI,
    body: 'Hello',
    sentAt: '2026-12-21T10:01:00.000Z',
    status: 'sent',
    mine: false,
    ...over,
  }
}

function renderLive() {
  const result = render(<LudoLive roomId={ROOM_ID} />)
  const root = () => result.container.querySelector<HTMLElement>('[data-ludo-live="true"]')
  const turn = () => result.container.querySelector<HTMLElement>('[data-ludo-turn]')
  const srText = (element: Element | null | undefined): string =>
    Array.from(element?.querySelectorAll('.sr-only') ?? [])
      .map((node) => node.textContent ?? '')
      .at(-1) ?? ''
  return { ...result, root, turn, srText }
}

beforeEach(() => {
  router.replace.mockReset()
  router.push.mockReset()

  game.state.view = null
  game.state.syncing = false
  game.state.error = null
  game.state.pending = null
  game.state.actionPending = false
  game.state.feedback = null
  game.state.sync.mockReset().mockResolvedValue(null)
  game.state.command.mockReset().mockResolvedValue(true)
  game.state.action.mockReset().mockResolvedValue(true)
  game.state.clearFeedback.mockReset()

  conn.status = 'connected'

  session.state.hydrate.mockReset().mockResolvedValue(undefined)
  session.state.status = 'ready'
  session.state.session = { role: 'guest' }

  mm.state.snapshot = inRoom('squad')
  mm.state.pending = null
  mm.state.sync.mockReset().mockResolvedValue(undefined)

  chat.state.roomId = ROOM_ID
  chat.state.room = roomSnapshot('squad')
  chat.state.self = SELF
  chat.state.messages = []
  chat.state.ended = null
  chat.state.syncing = false
  chat.state.error = null
  chat.state.sync.mockReset().mockResolvedValue(null)
  chat.state.send.mockReset().mockResolvedValue(true)
  chat.state.setSoundOn.mockReset()
  chat.state.markRead.mockReset()

  sound.state.on = true
  sound.listeners.clear()
  sound.unlock.mockReset()

  engine.load.mockReset().mockResolvedValue(null)
  engine.dispose.mockReset()
  engine.register.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// ----------------------------------------------------------- active screen

describe('LudoLive — active game', () => {
  it('shows the board for the seat holding the roll: seat labels, turn strip, Roll dice and real chat', async () => {
    game.state.view = view({
      snapshot: raw(
        ludo({
          tokens: tokenRows([-1, -1, 2, -1], [-1, -1, 3, -1], [-1, -1, 2, -1], [-1, -1, 1, -1]),
        }),
      ),
      legalActions: [{ type: 'ROLL' }],
    })
    const { container, root, turn, srText } = renderLive()

    expect(root()?.getAttribute('data-ludo-state')).toBe('active')
    expect(root()?.getAttribute('data-ludo-phase')).toBe('active')
    expect(root()?.getAttribute('data-ludo-game-id')).toBe('game-0001')
    expect(root()?.getAttribute('data-room-id')).toBe(ROOM_ID)
    // No engine module resolved in this test: the resting DOM board stays.
    expect(root()?.getAttribute('data-ludo-engine')).toBe('off')

    // Seat labels: names beside muted colour swatches, in seat order, with the turn flag.
    const seats = Array.from(container.querySelectorAll<HTMLElement>('.ludo-seat[data-seat]'))
    expect(seats.map((seat) => seat.textContent)).toEqual(['You', 'Rafi', 'Tisha', 'Arif'])
    expect(seats.map((seat) => seat.getAttribute('data-turn'))).toEqual(['true', null, null, null])

    // Turn strip: visible words plus the screen-reader sentence.
    expect(turn()?.getAttribute('role')).toBe('status')
    expect(turn()?.getAttribute('aria-live')).toBe('polite')
    expect(turn()?.getAttribute('data-self')).toBe('true')
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe('Your turn')
    expect(srText(turn())).toBe('Your turn. Roll the dice.')
    expect(container.querySelector('[data-ludo-die]')).toBeNull()

    // The snapshot is drawn on the approved 15x15 board, with no room-stage wrapper.
    const board = container.querySelector('.ludo-board[data-ludo-board="true"]')
    expect(board?.getAttribute('data-seats')).toBe('4')
    expect(board?.querySelectorAll('.ludo-cell[data-cell]')).toHaveLength(225)
    expect(board?.querySelectorAll('[data-base]')).toHaveLength(4)
    expect(board?.querySelectorAll('[data-star="true"]')).toHaveLength(4)
    expect(board?.querySelector('[data-ludo-centre="true"]')).not.toBeNull()
    expect(
      board?.querySelector('[data-cell="7:4"] .ludo-token[data-seat="0"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      board?.querySelector('[data-cell="5:9"] .ludo-token[data-seat="1"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      board?.querySelector('[data-cell="9:12"] .ludo-token[data-seat="2"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      board?.querySelector('[data-cell="13:7"] .ludo-token[data-seat="3"][data-token="2"]'),
    ).not.toBeNull()
    expect(container.querySelector('[data-ludo-room-board]')).toBeNull()

    // The engine host sits inside the board, last child (the lazy overlay slot).
    const host = board?.lastElementChild
    expect(host?.className).toBe('ludo-engine-host')

    // Conversation column: title, room line, hint, chat and composer.
    expect(container.querySelector('[data-ludo-side] h2')?.textContent).toBe('Ludo')
    expect(container.querySelector('.ludo-side__titles small')?.textContent).toBe(
      'Squad  /  4 players',
    )
    expect(container.querySelector('.ludo-side__hint')?.textContent).toBe(
      'Roll a six to bring a new token into play.',
    )
    const log = container.querySelector('[role="log"][aria-label="Game chat"]')
    expect(log?.textContent).toBe('Say hello while you play.')
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Message"]')
    expect(input?.getAttribute('placeholder')).toBe('Message\u2026')
    expect(input?.disabled).toBe(false)
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')?.disabled,
    ).toBe(true)

    // Back to chat returns to the room.
    const back = container.querySelector<HTMLAnchorElement>('.ludo-nav a[href="/room/room-1"]')
    expect(back?.textContent).toContain('Back to chat')

    // Roll dice is the only game action for the seat holding the roll.
    const roll = container.querySelector<HTMLButtonElement>('[data-ludo-roll]')
    expect(roll?.textContent).toContain('Roll dice')
    expect(roll?.disabled).toBe(false)
    expect(container.querySelectorAll('[data-ludo-move]')).toHaveLength(0)
    expect(container.querySelectorAll('button.ludo-token')).toHaveLength(0)

    fireEvent.click(roll as HTMLButtonElement)
    expect(game.state.clearFeedback).toHaveBeenCalledTimes(1)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 5,
      action: { type: 'ROLL' },
    })
    expect(game.state.action).toHaveBeenCalledTimes(1)

    // The page asks the server for the room's chat and game on mount.
    await waitFor(() => {
      expect(mm.state.sync).toHaveBeenCalled()
      expect(chat.state.sync).toHaveBeenCalledWith(ROOM_ID)
      expect(game.state.sync).toHaveBeenCalledWith(ROOM_ID)
    })
    expect(session.state.hydrate).toHaveBeenCalled()
  })

  it('shows a Duo board with two active seats and tells the waiting seat who is rolling', () => {
    mm.state.snapshot = inRoom('duo')
    chat.state.room = roomSnapshot('duo')
    game.state.view = view({
      roomType: 'duo',
      seats: DUO_SEATS,
      selfSeat: 1,
      snapshot: raw(
        ludo({
          seats: 2,
          colours: ['red', 'blue'],
          tokens: tokenRows([-1, -1, 2, -1], [-1, 3, -1, -1]),
        }),
      ),
    })
    const { container, turn, srText } = renderLive()

    // Two seat labels: the rival first (on turn), then the viewer.
    const seats = Array.from(container.querySelectorAll<HTMLElement>('.ludo-seat[data-seat]'))
    expect(
      seats.map((seat) => [
        seat.getAttribute('data-seat'),
        seat.textContent,
        seat.getAttribute('data-turn'),
      ]),
    ).toEqual([
      ['0', 'Nadia', 'true'],
      ['1', 'You', null],
    ])
    // The same approved board art, with green and yellow bases idle.
    const board = container.querySelector('.ludo-board[data-ludo-board="true"]')
    expect(board?.getAttribute('data-seats')).toBe('2')
    expect(board?.getAttribute('aria-label')).toBe('Ludo board, 2 seats')
    expect(
      Array.from(container.querySelectorAll<HTMLElement>('[data-base]')).map((base) => [
        base.getAttribute('data-base'),
        base.getAttribute('data-active'),
      ]),
    ).toEqual([
      ['red', 'true'],
      ['green', 'false'],
      ['blue', 'true'],
      ['yellow', 'false'],
    ])
    // Red token 2 on (7,4), blue token 1 on its third track step (9,11).
    expect(
      board?.querySelector('[data-cell="7:4"] .ludo-token[data-seat="0"][data-token="2"]'),
    ).not.toBeNull()
    expect(
      board?.querySelector('[data-cell="9:11"] .ludo-token[data-seat="1"][data-token="1"]'),
    ).not.toBeNull()

    expect(container.querySelector('.ludo-side__titles small')?.textContent).toBe(
      'Duo  /  2 players',
    )
    // Waiting seat: words, no self flag, no Roll dice, no token buttons.
    expect(turn()?.getAttribute('data-self')).toBeNull()
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      'Waiting for Nadia\u2026',
    )
    expect(srText(turn())).toBe('Waiting for Nadia to roll\u2026')
    expect(container.querySelector('[data-ludo-roll]')).toBeNull()
    expect(container.querySelectorAll('button.ludo-token')).toHaveLength(0)
  })

  it('after a six: shows the die, lists the legal tokens and sends MOVE intentions from buttons and the board', () => {
    game.state.view = view({
      snapshot: raw(
        ludo({
          phase: 'awaiting_move',
          die: 6,
          rollCount: 1,
          lastAction: { type: 'ROLL', seat: 0, die: 6, forfeited: false, endedTurn: false },
        }),
      ),
      legalActions: [
        { type: 'MOVE', token: 0 },
        { type: 'MOVE', token: 1 },
        { type: 'MOVE', token: 2 },
        { type: 'MOVE', token: 3 },
      ],
    })
    const { container, turn, srText } = renderLive()

    expect(turn()?.getAttribute('data-self')).toBe('true')
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe('Your turn')
    expect(srText(turn())).toBe('You rolled 6. Choose a token to move.')
    const die = container.querySelector<HTMLElement>('[data-ludo-die]')
    expect(die?.getAttribute('data-ludo-die')).toBe('6')
    expect(die?.textContent?.trim()).toBe('Die: 6')

    // No Roll dice while a rolled six is waiting for its move.
    expect(container.querySelector('[data-ludo-roll]')).toBeNull()

    // Keyboard / screen-reader move list straight from legalActions.
    const moveList = container.querySelector('[role="group"][aria-label="Your token moves"]')
    const moveButtons = Array.from(
      moveList?.querySelectorAll<HTMLButtonElement>('[data-ludo-move]') ?? [],
    )
    expect(moveButtons.map((button) => button.textContent)).toEqual([
      'Token 1',
      'Token 2',
      'Token 3',
      'Token 4',
    ])
    expect(moveButtons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Token 1: bring a token into play on the Red start',
      'Token 2: bring a token into play on the Red start',
      'Token 3: bring a token into play on the Red start',
      'Token 4: bring a token into play on the Red start',
    ])
    expect(container.querySelector('.ludo-side__hint')?.textContent).toBe(
      'Six rolled: bring a token into play or move a token six steps.',
    )

    // The same four tokens are buttons in the red base; the target cell is marked.
    const boardButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button.ludo-token--legal'),
    )
    expect(boardButtons).toHaveLength(4)
    expect(boardButtons.every((button) => button.closest('[data-slot]') !== null)).toBe(true)
    expect(
      boardButtons.every((button) => button.getAttribute('aria-label')?.startsWith('Token ')),
    ).toBe(true)
    expect(container.querySelectorAll('.ludo-cell--target')).toHaveLength(1)
    expect(container.querySelector('.ludo-cell--target')?.getAttribute('data-cell')).toBe('7:2')

    // Clicking the move-list button sends MOVE for that token.
    fireEvent.click(moveButtons[1] as HTMLButtonElement)
    expect(game.state.action).toHaveBeenLastCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 5,
      action: { type: 'MOVE', token: 1 },
    })
    expect(game.state.action).toHaveBeenCalledTimes(1)

    // Clicking the token on the board sends the same intention.
    const boardToken = container.querySelector<HTMLButtonElement>(
      '[data-slot="red:2"] button.ludo-token--legal[data-token="2"]',
    )
    fireEvent.click(boardToken as HTMLButtonElement)
    expect(game.state.action).toHaveBeenLastCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 5,
      action: { type: 'MOVE', token: 2 },
    })
    expect(game.state.action).toHaveBeenCalledTimes(2)
    expect(game.state.clearFeedback).toHaveBeenCalledTimes(2)
  })

  it('after moving a six: keeps the turn and offers Roll dice again with an extra roll', () => {
    game.state.view = view({
      version: 7,
      snapshot: raw(
        ludo({
          tokens: tokenRows([0, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]),
          phase: 'awaiting_roll',
          die: null,
          rollCount: 1,
          moveCount: 1,
          sixStreak: 1,
          lastAction: {
            type: 'MOVE',
            seat: 0,
            token: 0,
            from: -1,
            to: 0,
            captured: false,
            extraRoll: true,
          },
        }),
      ),
      legalActions: [{ type: 'ROLL' }],
    })
    const { container, turn } = renderLive()
    // The extra roll is the seat's again: Roll dice is back, no move buttons.
    expect(turn()?.getAttribute('data-self')).toBe('true')
    expect(container.querySelectorAll('[data-ludo-move]')).toHaveLength(0)
    const roll = container.querySelector<HTMLButtonElement>('[data-ludo-roll]')
    expect(roll?.disabled).toBe(false)
    // The moved token is drawn on red's start cell (7,2).
    expect(
      container.querySelector('[data-cell="7:2"] .ludo-token[data-seat="0"][data-token="0"]'),
    ).not.toBeNull()
    fireEvent.click(roll as HTMLButtonElement)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 7,
      action: { type: 'ROLL' },
    })
  })

  it('tells every other seat who rolled what while that seat chooses a token', () => {
    game.state.view = view({
      selfSeat: 2,
      snapshot: raw(
        ludo({
          phase: 'awaiting_move',
          die: 4,
          rollCount: 2,
          lastAction: { type: 'ROLL', seat: 0, die: 4, forfeited: false, endedTurn: false },
          tokens: tokenRows([-1, 2, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]),
        }),
      ),
    })
    const { container, turn, srText } = renderLive()
    expect(turn()?.getAttribute('data-self')).toBeNull()
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      'Waiting for Nadia\u2026',
    )
    expect(srText(turn())).toBe('Nadia rolled 4 and is choosing a token.')
    expect(container.querySelector('[data-ludo-die="4"]')).not.toBeNull()
    expect(container.querySelector('[data-ludo-roll]')).toBeNull()
    expect(container.querySelector('[data-ludo-move]')).toBeNull()
    // No token buttons for a seat that is not on turn.
    expect(container.querySelectorAll('button.ludo-token')).toHaveLength(0)
    // Seat labels: only the viewer's seat is called "You".
    const seats = Array.from(container.querySelectorAll<HTMLElement>('.ludo-seat[data-seat]'))
    expect(seats.map((seat) => seat.textContent)).toEqual(['Nadia', 'Rafi', 'You', 'Arif'])
  })

  it('explains a forfeited third six and passes the turn without offering a move', () => {
    game.state.view = view({
      selfSeat: 1,
      snapshot: raw(
        ludo({
          turnSeat: 2,
          phase: 'awaiting_roll',
          sixStreak: 0,
          rollCount: 3,
          lastAction: { type: 'ROLL', seat: 0, die: 6, forfeited: true, endedTurn: true },
        }),
      ),
    })
    const { container, turn, srText } = renderLive()
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      'Waiting for Tisha\u2026',
    )
    expect(srText(turn())).toBe('Nadia rolled a third six; the turn passes.')
    // The forfeited roll still shows the die that was rolled.
    expect(container.querySelector('[data-ludo-die="6"]')).not.toBeNull()
    expect(container.querySelector('[data-ludo-roll]')).toBeNull()
    expect(container.querySelector('[data-ludo-move]')).toBeNull()
    // Seats: seat 2 holds the turn now.
    expect(
      Array.from(container.querySelectorAll<HTMLElement>('.ludo-seat[data-turn="true"]')).map(
        (seat) => seat.getAttribute('data-seat'),
      ),
    ).toEqual(['2'])
  })

  it('shows the roll button busy and token buttons disabled while an intention is in flight, and surfaces a refusal', () => {
    game.state.view = view({
      snapshot: raw(
        ludo({
          phase: 'awaiting_move',
          die: 3,
          rollCount: 4,
          lastAction: { type: 'ROLL', seat: 0, die: 3, forfeited: false, endedTurn: false },
        }),
      ),
      legalActions: [{ type: 'MOVE', token: 1 }],
    })
    game.state.actionPending = true
    game.state.feedback = 'That token cannot move.'
    const { container } = renderLive()
    expect(container.querySelector<HTMLButtonElement>('[data-ludo-move="1"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button.ludo-token--legal')?.disabled).toBe(
      true,
    )
    const note = container.querySelector('[role="alert"].ludo-inline-note')
    expect(note?.textContent).toBe('That token cannot move.')
    // A click while busy sends nothing.
    fireEvent.click(container.querySelector('[data-ludo-move="1"]') as HTMLButtonElement)
    expect(game.state.action).not.toHaveBeenCalled()
  })

  it('shows a reconnecting note while the realtime socket is down, and keeps the board from the snapshot', () => {
    conn.status = 'reconnecting'
    game.state.view = view({ snapshot: raw(ludo()), legalActions: [{ type: 'ROLL' }] })
    const { container, root } = renderLive()
    expect(root()?.getAttribute('data-ludo-live')).toBe('true')
    const note = container.querySelector('.ludo-inline-note[role="status"]')
    expect(note?.textContent).toContain('Reconnecting')
    expect(note?.textContent).toContain('pending roll are saved')
    // Still the viewer's turn with the same pending roll: nothing was lost.
    expect(container.querySelector('[data-ludo-roll]')).not.toBeNull()
  })
})

// -------------------------------------------------------------- result view

describe('LudoLive — finished result', () => {
  it('shows the winner headline, ranking by rank, settlement and the unanimous rematch controls', () => {
    game.state.view = finishedView()
    const { container, root, turn, srText } = renderLive()

    expect(root()?.getAttribute('data-ludo-state')).toBe('finished')
    expect(root()?.getAttribute('data-ludo-phase')).toBe('finished')
    const result = container.querySelector<HTMLElement>('[data-ludo-result="FINISHED"]')
    expect(result?.getAttribute('data-self-won')).toBe('true')
    expect(result?.querySelector('.ludo-result__headline')?.textContent).toBe('You won!')
    expect(result?.querySelector('.ludo-result__reason')?.textContent).toBe('all ranked')
    const rows = Array.from(result?.querySelectorAll<HTMLElement>('.ludo-standings__row') ?? [])
    expect(rows.map((row) => row.getAttribute('data-outcome'))).toEqual([
      'WIN',
      'LOSS',
      'LOSS',
      'LOSS',
    ])
    expect(rows.map((row) => row.querySelector('.ludo-standings__rank')?.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ])
    expect(rows.map((row) => row.querySelector('.ludo-standings__name')?.textContent)).toEqual([
      'Nadia (you)',
      'Rafi',
      'Tisha',
      'Arif',
    ])
    expect(rows.map((row) => row.querySelector('small')?.textContent)).toEqual([
      'Win',
      'Loss',
      'Loss',
      'Loss',
    ])
    const list = result?.querySelector('ol.ludo-standings')
    expect(list?.getAttribute('aria-label')).toBe('Final ranking')
    expect(result?.textContent).toContain('Result saved to your record once.')
    expect(result?.textContent).toContain('A rematch starts only when all four players agree.')

    // The final board is drawn read-only with every finished token ticked in its base.
    const board = container.querySelector('.ludo-board[data-ludo-board="true"]')
    expect(board?.querySelectorAll('button')).toHaveLength(0)
    expect(board?.querySelectorAll('.ludo-token[data-home="true"]')).toHaveLength(8)
    expect(container.querySelectorAll('[data-ludo-roll]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-ludo-move]')).toHaveLength(0)

    // Turn strip reads Game over; no roll button while the result is open.
    expect(turn()?.getAttribute('data-self')).toBeNull()
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe('Game over')
    expect(srText(turn())).toBe('Game over')

    // The conversation column stays beside the result.
    expect(container.querySelector('[role="log"][aria-label="Game chat"]')).not.toBeNull()

    // Rematch asks the room for unanimous consent through the shared command.
    const rematch = within(result as HTMLElement).getByRole('button', { name: 'Rematch' })
    expect(rematch.className).toContain('btn main')
    fireEvent.click(rematch)
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'REMATCH' })

    fireEvent.click(
      within(result as HTMLElement).getByRole('button', { name: 'Choose another game' }),
    )
    expect(router.push).toHaveBeenCalledWith('/room/room-1')
  })

  it('dismisses the result to a quiet Game over strip with the winner, and shows it again on request', () => {
    game.state.view = finishedView()
    const { container, turn, srText } = renderLive()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss result' }))

    expect(container.querySelector('[data-ludo-result]')).toBeNull()
    expect(container.querySelector('[data-ludo-result-dismissed="true"]')?.textContent).toBe(
      'Result dismissed.',
    )
    expect(turn()?.getAttribute('data-self')).toBeNull()
    expect(turn()?.querySelector('span[aria-hidden="true"]')?.textContent).toBe('Nadia (you) won.')
    expect(srText(turn())).toBe('Nadia (you) won.')
    // The board and the chat stay; the result returns from the foot.
    expect(container.querySelector('.ludo-board[data-ludo-board="true"]')).not.toBeNull()
    expect(container.querySelector('[role="log"][aria-label="Game chat"]')).not.toBeNull()
    const show = container.querySelector<HTMLButtonElement>('[data-ludo-show-result]')
    expect(show?.textContent).toBe('Show result')
    expect(container.querySelector('.ludo-side__hint')?.textContent).toBe(
      'Roll a six to bring a new token into play.',
    )

    fireEvent.click(show as HTMLButtonElement)
    expect(container.querySelector('[data-ludo-result="FINISHED"]')).not.toBeNull()
    expect(container.querySelector('[data-ludo-show-result]')).toBeNull()
    expect(container.querySelector('[data-ludo-result-dismissed]')).toBeNull()
  })

  it('reads the loss from another seat and keeps a Duo rematch to the two players', () => {
    mm.state.snapshot = inRoom('duo')
    chat.state.room = roomSnapshot('duo')
    game.state.view = view({
      roomType: 'duo',
      seats: DUO_SEATS,
      selfSeat: 1,
      phase: 'finished',
      snapshot: raw(
        ludo({
          seats: 2,
          colours: ['red', 'blue'],
          tokens: tokenRows([56, 56, 56, 56], [56, 12, -1, -1]),
          phase: 'finished',
          turnSeat: null,
          ranked: [0],
        }),
      ),
      outcome: {
        ...OUTCOME,
        standings: [
          { seat: 0, outcome: 'WIN', rank: 1 },
          { seat: 1, outcome: 'LOSS', rank: 2 },
        ],
      },
    })
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-ludo-result="FINISHED"]')
    expect(result?.getAttribute('data-self-won')).toBe('false')
    expect(result?.querySelector('.ludo-result__headline')?.textContent).toBe('Nadia won.')
    expect(
      Array.from(result?.querySelectorAll('.ludo-standings__row') ?? []).map((row) => [
        row.querySelector('.ludo-standings__name')?.textContent,
        row.querySelector('small')?.textContent,
      ]),
    ).toEqual([
      ['Nadia', 'Win'],
      ['Rafi (you)', 'Loss'],
    ])
    expect(result?.textContent).toContain('A rematch starts only when you both agree.')
    // The Duo board has only the two active colours.
    expect(container.querySelectorAll('.ludo-seat')).toHaveLength(2)
    expect(container.querySelector('.ludo-side__titles small')?.textContent).toBe(
      'Duo  /  2 players',
    )
  })

  it('tells a guest that nothing is saved to a profile, and notes who declined the rematch', () => {
    game.state.view = finishedView({
      selfSeat: 3,
      declinedBy: TISHA,
      outcome: {
        ...OUTCOME,
        winners: [1],
        standings: OUTCOME.standings.map((entry) =>
          entry.seat === 1
            ? { ...entry, outcome: 'WIN' as const }
            : entry.seat === 0
              ? { ...entry, outcome: 'LOSS' as const }
              : entry,
        ),
      },
    })
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-ludo-result="FINISHED"]')
    // Outcome standings must list exactly one winner; fix seat 0's stale WIN above.
    expect(result?.querySelector('.ludo-result__headline')?.textContent).toBe('Rafi won.')
    expect(result?.textContent).toContain(
      'Result recorded for this room. Guest games are not saved to a profile.',
    )
    expect(result?.textContent).toContain('Tisha declined the rematch.')
    // A guest's seat label uses their nickname and stays "You" for the viewer.
    expect(
      result?.querySelector('.ludo-standings__row:last-child .ludo-standings__name')?.textContent,
    ).toBe('Arif (you)')
  })

  it('shows the rematch lobby in place of the Rematch button, with Accept rematch / Cancel rematch', () => {
    const invite = {
      by: SELF,
      kind: 'REMATCH' as const,
      gameType: 'LUDO' as const,
      accepted: ['ref-me'],
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    }
    game.state.view = finishedView({ phase: 'inviting', invite })
    const { container } = renderLive()
    const result = container.querySelector<HTMLElement>('[data-ludo-result="FINISHED"]')
    expect(result).not.toBeNull()
    // The final board is still drawn behind the rematch vote.
    expect(container.querySelector('.ludo-board[data-ludo-board="true"]')).not.toBeNull()
    expect(container.querySelector('[data-ludo-roll]')).toBeNull()
    const lobby = result?.querySelector<HTMLElement>('[data-game-lobby="REMATCH"]')
    expect(lobby).not.toBeNull()
    expect(lobby?.querySelector('.game-lobby__title')?.textContent).toBe(
      'Nadia wants a rematch of Ludo.',
    )
    // The inviter (the viewer) waits for the others: only Cancel rematch is offered.
    expect(
      within(lobby as HTMLElement).queryByRole('button', { name: 'Accept rematch' }),
    ).toBeNull()
    expect(lobby?.querySelector('.game-lobby__wait')?.textContent).toBe(
      'Waiting for Rafi, Tisha, Arif to accept. Starting needs every player to agree.',
    )
    const cancel = within(lobby as HTMLElement).getByRole('button', { name: 'Cancel rematch' })
    fireEvent.click(cancel)
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'CANCEL' })
    // Each seat accepted state is listed.
    const rows = Array.from(lobby?.querySelectorAll<HTMLElement>('.game-seats__row') ?? [])
    expect(
      rows.map((row) => [row.getAttribute('data-state'), row.querySelector('small')?.textContent]),
    ).toEqual([
      ['accepted', 'Accepted'],
      ['waiting', 'Waiting'],
      ['waiting', 'Waiting'],
      ['waiting', 'Waiting'],
    ])
    expect(rows[0]?.querySelector('.game-seats__name')?.textContent).toBe('Nadia (you)')
  })

  it('lets an invited player accept or decline the rematch from the lobby', () => {
    const invite = {
      by: RAFI,
      kind: 'REMATCH' as const,
      gameType: 'LUDO' as const,
      accepted: ['ref-rafi'],
      createdAt: NOW,
      expiresAt: NOW + 60_000,
    }
    game.state.view = finishedView({
      phase: 'inviting',
      invite,
      selfSeat: 0,
      seats: DUO_SEATS,
      roomType: 'duo',
    })
    mm.state.snapshot = inRoom('duo')
    chat.state.room = roomSnapshot('duo')
    const { container } = renderLive()
    const lobby = container.querySelector<HTMLElement>('[data-game-lobby="REMATCH"]')
    expect(lobby?.querySelector('.game-lobby__title')?.textContent).toBe(
      'Rafi wants a rematch of Ludo.',
    )
    expect(lobby?.querySelector('.game-lobby__wait')?.textContent).toContain(
      'Waiting for Nadia to accept.',
    )
    fireEvent.click(within(lobby as HTMLElement).getByRole('button', { name: 'Accept rematch' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: ROOM_ID, command: 'ACCEPT' })
    fireEvent.click(within(lobby as HTMLElement).getByRole('button', { name: 'Decline' }))
    expect(game.state.command).toHaveBeenLastCalledWith({ roomId: ROOM_ID, command: 'DECLINE' })
  })
})

// ------------------------------------------------------------- invitation

describe('LudoLive — invitations and simple states', () => {
  it('shows the START consent lobby and the invitation overlay to an invited seat', () => {
    const invite = {
      by: RAFI,
      kind: 'START' as const,
      gameType: 'LUDO' as const,
      accepted: ['ref-rafi'],
      createdAt: 5000,
      expiresAt: NOW + 60_000,
    }
    game.state.view = view({ phase: 'inviting', snapshot: null, invite, selfSeat: 0 })
    const { container } = renderLive()

    const lobby = container.querySelector<HTMLElement>('[data-game-lobby="START"]')
    expect(lobby).not.toBeNull()
    expect(lobby?.querySelector('.game-lobby__title')?.textContent).toBe(
      'Rafi invited the room to play Ludo.',
    )
    expect(lobby?.querySelector('.game-lobby__wait')?.textContent).toBe(
      'Waiting for Nadia, Tisha, Arif to accept. Starting needs every player to agree.',
    )
    expect(lobby?.querySelector('.game-lobby__timer')?.textContent).toMatch(
      /^Invitation expires in \d+s$/,
    )
    // Seats and their consent state.
    expect(
      Array.from(lobby?.querySelectorAll<HTMLElement>('.game-seats__row') ?? []).map((row) => [
        row.getAttribute('data-state'),
        row.querySelector('.game-seats__name')?.textContent,
      ]),
    ).toEqual([
      ['waiting', 'Nadia (you)'],
      ['accepted', 'Rafi'],
      ['waiting', 'Tisha'],
      ['waiting', 'Arif'],
    ])
    // The lobby keeps a way back to the room chat.
    expect(container.querySelector('a[href="/room/room-1"]')?.textContent).toContain('Back to chat')

    // The invitation overlay (shared Phase 17 dialog) is open for the invitee.
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('data-game-invite')).toBe('live')
    expect(within(dialog).getByRole('heading', { name: 'Ready for a game?' })).toBeTruthy()
    expect(dialog.textContent).toContain('Rafi invited you to play Ludo.')
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Accept invitation' }),
    )

    // Accept / decline go through the shared game command.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept invitation' }))
    expect(game.state.clearFeedback).toHaveBeenCalledTimes(1)
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'ACCEPT' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decline' }))
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'DECLINE' })

    // Dismissing the overlay leaves the lobby (the invitation is still open).
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss invitation' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(container.querySelector('[data-game-lobby="START"]')).not.toBeNull()
    expect(container.querySelector('[data-ludo-live]')).toBeNull()
  })

  it('shows the inviter the lobby only (no overlay) and a lobby error when a command is refused', () => {
    const invite = {
      by: SELF,
      kind: 'START' as const,
      gameType: 'LUDO' as const,
      accepted: ['ref-me'],
      createdAt: 5000,
      expiresAt: NOW + 60_000,
    }
    game.state.view = view({ phase: 'inviting', snapshot: null, invite, selfSeat: 0 })
    game.state.feedback = 'The invitation has closed.'
    const { container } = renderLive()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const lobby = container.querySelector<HTMLElement>('[data-game-lobby="START"]')
    expect(lobby?.querySelector('.game-lobby__title')?.textContent).toBe(
      'Nadia invited the room to play Ludo.',
    )
    expect(lobby?.querySelector('[role="alert"]')?.textContent).toBe('The invitation has closed.')
    const cancel = within(lobby as HTMLElement).getByRole('button', { name: 'Cancel invitation' })
    fireEvent.click(cancel)
    expect(game.state.command).toHaveBeenCalledWith({ roomId: ROOM_ID, command: 'CANCEL' })
  })

  it('shows honest state frames: no game, another game, aborted, loading and error', () => {
    // Idle: no game in this room yet.
    game.state.view = view({ phase: 'idle', snapshot: null })
    const idle = renderLive()
    expect(idle.container.querySelector('[data-ludo-state="no-game"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'No Ludo game is running here yet' })).toBeTruthy()
    expect(
      idle.container.querySelector('.ludo-frame__actions a[href="/room/room-1"]')?.textContent,
    ).toBe('Back to room')
    expect(idle.container.querySelector('a[href="/games"]')?.textContent).toBe('About games')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    cleanup()

    // Another game is running in this room.
    game.state.view = view({
      gameType: 'CHESS',
      snapshot: {
        variant: 'test-race',
        seats: 2,
        target: 9,
        progress: [0, 0],
        turnSeat: 0,
        winnerSeat: null,
        moves: 0,
      },
    })
    const other = renderLive()
    expect(other.container.querySelector('[data-ludo-state="no-game"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'This room is playing another game' })).toBeTruthy()
    expect(
      other.container.querySelector('.ludo-frame__actions a[href="/room/room-1"]')?.textContent,
    ).toBe('Open the room\u2019s game')
    cleanup()

    // An aborted Ludo game leads back to the room.
    game.state.view = view({ phase: 'aborted', snapshot: null, abortReason: 'left' })
    const aborted = renderLive()
    expect(aborted.container.querySelector('[data-ludo-state="aborted"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'This Ludo game ended early' })).toBeTruthy()
    expect(
      aborted.container.querySelector('.ludo-frame__actions a[href="/room/room-1"]')?.textContent,
    ).toBe('Back to room')
    cleanup()

    // Nothing synced yet: loading frame with a status message.
    game.state.view = null
    const loading = renderLive()
    expect(loading.container.querySelector('[data-ludo-state="loading"]')).not.toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Checking for a Ludo game\u2026')
    cleanup()

    // The game sync failed: error frame with Retry and Back to chat.
    game.state.error = 'UNAVAILABLE'
    const error = renderLive()
    expect(error.container.querySelector('[data-ludo-state="error"]')).not.toBeNull()
    expect(
      screen.getByRole('heading', { name: 'Can\u2019t reach the game right now' }),
    ).toBeTruthy()
    expect(error.container.textContent).toContain('Game error: UNAVAILABLE')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(game.state.sync).toHaveBeenCalledWith(ROOM_ID)
    expect(
      error.container.querySelector('.ludo-frame__actions a[href="/room/room-1"]')?.textContent,
    ).toBe('Back to chat')
  })

  it('shows the anonymous, ended, not-in-room frames and follows a live room elsewhere', () => {
    // Anonymous visitor: invited to continue as a guest, log in or sign up.
    session.state.session = { role: 'anonymous' }
    const anon = renderLive()
    expect(anon.container.querySelector('[data-ludo-state="anonymous"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'The Ludo board needs a nickname' })).toBeTruthy()
    expect(anon.container.querySelector('a[href="/guest"]')).not.toBeNull()
    expect(anon.container.querySelector('a[href="/login"]')).not.toBeNull()
    expect(anon.container.querySelector('a[href="/signup"]')).not.toBeNull()
    cleanup()

    // Signed in but not in this room.
    session.state.session = { role: 'guest' }
    mm.state.snapshot = idleMatch()
    chat.state.roomId = null
    chat.state.room = null
    chat.state.self = null
    const outside = renderLive()
    expect(outside.container.querySelector('[data-ludo-state="not-in-room"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'You\u2019re not in this room' })).toBeTruthy()
    expect(outside.container.querySelector('a[href="/rooms"]')?.textContent).toBe('Find a room')
    expect(
      outside.container.querySelector('.ludo-frame__actions a[href="/room/room-1"]')?.textContent,
    ).toBe('Open the room')
    cleanup()

    // The caller is live in another room: follow it with the board route.
    mm.state.snapshot = { ...inRoom('squad'), room: { ...roomSnapshot('squad'), roomId: 'room-2' } }
    chat.state.roomId = null
    chat.state.room = null
    const elsewhere = renderLive()
    expect(router.replace).toHaveBeenCalledWith('/room/room-2/ludo')
    expect(elsewhere.container.querySelector('[data-ludo-state="loading"]')).not.toBeNull()
    cleanup()

    // The room ended: nothing more happens here.
    router.replace.mockReset()
    mm.state.snapshot = idleMatch()
    chat.state.roomId = ROOM_ID
    chat.state.room = roomSnapshot('squad')
    chat.state.ended = { roomId: ROOM_ID, reason: 'left', at: '2026-12-21T10:06:00.000Z', by: RAFI }
    const ended = renderLive()
    expect(ended.container.querySelector('[data-ludo-state="ended"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'This room has ended' })).toBeTruthy()
    expect(ended.container.querySelector('a[href="/rooms"]')?.textContent).toBe('Find another room')
    expect(ended.container.querySelector('.ludo-frame__actions a[href="/"]')?.textContent).toBe(
      'Exit to home',
    )
    expect(ended.container.querySelector('[data-ludo-live]')).toBeNull()
  })
})

// ---------------------------------------------------------------- room chat

describe('LudoLive — chat and sound', () => {
  it('shows real room messages beside the board, sends a draft and clears it', async () => {
    game.state.view = view({ snapshot: raw(ludo()), legalActions: [{ type: 'ROLL' }] })
    chat.state.messages = [
      message({ clientKey: 'm1', seq: 4, sender: RAFI, body: 'Who goes first?', mine: false }),
      message({ clientKey: 'm2', seq: 5, sender: SELF, body: 'Looks like me!', mine: true }),
      message({
        clientKey: 'm3',
        seq: null,
        sender: SELF,
        body: 'Oops',
        mine: true,
        status: 'failed',
      }),
    ]
    const { container } = renderLive()
    const log = container.querySelector<HTMLElement>('[role="log"][aria-label="Game chat"]')
    const rows = Array.from(log?.querySelectorAll<HTMLElement>('.ludo-msg') ?? [])
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.getAttribute('data-side'))).toEqual(['in', 'out', 'out'])
    expect(rows.map((row) => row.getAttribute('data-message-id'))).toEqual(['m1', 'm2', 'm3'])
    expect(rows.map((row) => row.querySelector('small')?.textContent)).toEqual([
      'Rafi',
      'You',
      'You',
    ])
    expect(rows.map((row) => row.querySelector('span.ludo-msg__body')?.textContent)).toEqual([
      'Who goes first?',
      'Looks like me!',
      'Oops \u00b7 Not sent',
    ])
    // Every message carries its sender's avatar.
    expect(rows.map((row) => row.querySelector('.av')?.getAttribute('data-avatar'))).toEqual([
      'av-03',
      'av-02',
      'av-02',
    ])
    expect(rows[2]?.getAttribute('data-failed')).toBe('true')

    const input = container.querySelector<HTMLInputElement>('input[aria-label="Message"]')
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')
    expect(send?.disabled).toBe(true)
    // Whitespace alone does not enable sending.
    fireEvent.change(input as HTMLInputElement, { target: { value: '   ' } })
    expect(send?.disabled).toBe(true)
    fireEvent.change(input as HTMLInputElement, { target: { value: '  Good luck!  ' } })
    expect(send?.disabled).toBe(false)
    fireEvent.submit(input?.closest('form') as HTMLFormElement)
    await waitFor(() => expect(chat.state.send).toHaveBeenCalledWith('Good luck!'))
    expect(chat.state.send).toHaveBeenCalledTimes(1)
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''))
    // Delivered messages are marked read while the conversation is on screen.
    await waitFor(() => expect(chat.state.markRead).toHaveBeenCalled())
  })

  it('disables the composer when the player holds no seat or the room has ended', () => {
    game.state.view = finishedView()
    chat.state.self = null
    const { container } = renderLive()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Message"]')
    expect(input?.disabled).toBe(true)
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')?.disabled,
    ).toBe(true)
  })

  it('toggles room sound from the nav button and with the M key (ignored while typing)', () => {
    game.state.view = view({ snapshot: raw(ludo()), legalActions: [{ type: 'ROLL' }] })
    const { container } = renderLive()
    const button = () => container.querySelector<HTMLButtonElement>('.ludo-soundbtn')
    expect(button()?.getAttribute('aria-pressed')).toBe('true')
    expect(button()?.getAttribute('aria-label')).toBe('Sound is on. Mute room sounds.')

    // Clicking mutes the room: chat store preference and global preference agree.
    fireEvent.click(button() as HTMLButtonElement)
    expect(chat.state.setSoundOn).toHaveBeenLastCalledWith(false)
    expect(sound.state.on).toBe(false)
    expect(sound.unlock).not.toHaveBeenCalled()
    expect(button()?.getAttribute('aria-pressed')).toBe('false')
    expect(button()?.getAttribute('aria-label')).toBe('Sound is muted. Turn room sounds on.')

    // `M` unmutes and unlocks audio.
    fireEvent.keyDown(window, { key: 'm' })
    expect(chat.state.setSoundOn).toHaveBeenLastCalledWith(true)
    expect(sound.state.on).toBe(true)
    expect(sound.unlock).toHaveBeenCalledTimes(1)
    expect(button()?.getAttribute('aria-pressed')).toBe('true')

    // `M` typed into the chat composer is just a letter.
    chat.state.setSoundOn.mockClear()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Message"]')
    fireEvent.keyDown(input as HTMLInputElement, { key: 'm' })
    expect(chat.state.setSoundOn).not.toHaveBeenCalled()
    expect(sound.state.on).toBe(true)

    // A modified key combination is left to the browser.
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true })
    expect(chat.state.setSoundOn).not.toHaveBeenCalled()
  })
})

// ----------------------------------------------------------- lazy engine

describe('LudoLive — lazy Babylon.js layer and DOM fallback', () => {
  it('mounts the engine over the active board, pushes snapshots, and disposes it on unmount', async () => {
    const handle = { dispose: vi.fn() }
    const update = vi.fn()
    const mount = vi.fn(async () => handle)
    engine.load.mockResolvedValue({ mount, update })

    game.state.view = view({ snapshot: raw(ludo()), legalActions: [{ type: 'ROLL' }] })
    const { container, root, unmount } = renderLive()
    await waitFor(() => expect(root()?.getAttribute('data-ludo-engine')).toBe('on'))

    expect(engine.register).toHaveBeenCalled()
    expect(engine.load).toHaveBeenCalledWith('LUDO')
    expect(mount).toHaveBeenCalledTimes(1)
    const [host, options] = mount.mock.calls[0] as unknown as [HTMLElement, Record<string, unknown>]
    expect(host.className).toBe('ludo-engine-host')
    expect(host.closest('[data-ludo-board="true"]')).not.toBeNull()
    expect(options).toMatchObject({
      gameType: 'LUDO',
      gameId: 'game-0001',
      seat: 0,
      reducedMotion: false,
    })
    expect(typeof options.onIntent).toBe('function')
    expect(typeof options.onUnavailable).toBe('function')
    // The latest snapshot is pushed into the running scene once it is on.
    expect(update).toHaveBeenCalledWith(raw(ludo()))
    // The DOM board stays underneath (same token nodes for the engine to hide while animating).
    expect(container.querySelectorAll('.ludo-token').length).toBeGreaterThan(0)

    // Unmounting the screen disposes the handle through the shared dispose path.
    unmount()
    expect(engine.dispose).toHaveBeenCalledTimes(1)
    expect(engine.dispose).toHaveBeenCalledWith(handle)
  })

  it('falls back to the same DOM board when the engine reports it is unavailable (no WebGL / context lost)', async () => {
    const handle = { dispose: vi.fn() }
    const mount = vi.fn(async (_host: HTMLElement, options: { onUnavailable: () => void }) => {
      options.onUnavailable()
      return handle
    })
    engine.load.mockResolvedValue({ mount, update: vi.fn() })

    game.state.view = view({ snapshot: raw(ludo()), legalActions: [{ type: 'ROLL' }] })
    const { container, root } = renderLive()
    await waitFor(() => expect(root()?.getAttribute('data-ludo-engine')).toBe('unavailable'))
    // The half-open handle is disposed at once and never kept.
    await waitFor(() => expect(engine.dispose).toHaveBeenCalledWith(handle))
    // The board from the same snapshot is still there and still playable.
    expect(root()?.getAttribute('data-ludo-state')).toBe('active')
    expect(container.querySelectorAll('.ludo-board .ludo-cell[data-cell]')).toHaveLength(225)
    fireEvent.click(container.querySelector('[data-ludo-roll]') as HTMLButtonElement)
    expect(game.state.action).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      gameId: 'game-0001',
      version: 5,
      action: { type: 'ROLL' },
    })
  })

  it('falls back when the engine chunk cannot mount, and never mounts it when no engine resolves', async () => {
    engine.load.mockResolvedValue({
      mount: vi.fn(async () => {
        throw new Error('WebGL init failed')
      }),
    })
    game.state.view = view({ snapshot: raw(ludo()), legalActions: [{ type: 'ROLL' }] })
    const first = renderLive()
    await waitFor(() => expect(first.root()?.getAttribute('data-ludo-engine')).toBe('unavailable'))
    expect(first.container.querySelector('[data-ludo-roll]')).not.toBeNull()
    cleanup()

    // Offline / unregistered: load resolves null and the DOM board is the whole experience.
    engine.load.mockReset().mockResolvedValue(null)
    engine.dispose.mockReset()
    const second = renderLive()
    await waitFor(() => expect(engine.load).toHaveBeenCalledWith('LUDO'))
    expect(second.root()?.getAttribute('data-ludo-engine')).toBe('off')
    expect(second.container.querySelector('[data-ludo-roll]')).not.toBeNull()
    expect(engine.dispose).not.toHaveBeenCalled()
  })

  it('does not mount the engine for a finished game, a waiting seat or an invite lobby', async () => {
    engine.load.mockResolvedValue({ mount: vi.fn(async () => ({ dispose: vi.fn() })) })
    // Finished: the result is on screen, the engine stays off.
    game.state.view = finishedView()
    const finished = renderLive()
    expect(finished.root()?.getAttribute('data-ludo-engine')).toBe('off')
    expect(engine.load).not.toHaveBeenCalled()
    cleanup()

    // Waiting seat: an active board still offers the motion layer to the room.
    game.state.view = view({ selfSeat: 1, snapshot: raw(ludo()) })
    const waiting = renderLive()
    await waitFor(() => expect(waiting.root()?.getAttribute('data-ludo-engine')).toBe('on'))
    expect(engine.load).toHaveBeenCalledTimes(1)
    cleanup()

    // Invite lobby: nothing mounts.
    engine.load.mockReset().mockResolvedValue({ mount: vi.fn(async () => ({ dispose: vi.fn() })) })
    engine.register.mockReset()
    game.state.view = view({
      phase: 'inviting',
      snapshot: null,
      invite: {
        by: RAFI,
        kind: 'START',
        gameType: 'LUDO',
        accepted: ['ref-rafi'],
        createdAt: 5000,
        expiresAt: NOW + 60_000,
      },
    })
    renderLive()
    expect(engine.load).not.toHaveBeenCalled()
    expect(engine.register).not.toHaveBeenCalled()
  })
})

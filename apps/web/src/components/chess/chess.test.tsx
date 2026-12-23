// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHESS_START_FEN, type ChessSnapshot } from '@getconnected/contracts'
import type { ChessLegalMoves } from '@/lib/chess'

/**
 * Phase 19 Chess board + reference fixture (UI19, screen 12).
 *
 * Pins the approved flat art and the honest interaction layer:
 *  - 64 cells decoded from the authoritative FEN with the reference colours,
 *    last-move squares, solid black glyphs, row ink for empty cells and
 *    Space Grotesk rank/file coordinates;
 *  - tap / click, drag and drop, keyboard roving focus, Escape cancel and the
 *    four-choice promotion picker, all sending only `{from, to, promotion?}`
 *    for moves the server listed in `legalActions`;
 *  - rotation for Black and the check / selected / target cues;
 *  - the isolated screen-12 fixture renders the reference resting state with
 *    no roles, handlers or live cues.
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

const session = vi.hoisted(() => ({
  state: { hydrate: vi.fn(), status: 'ready', session: { role: 'guest' } },
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: <T,>(selector: (state: typeof session.state) => T): T => selector(session.state),
}))

import { ChessBoard } from './ChessBoard'
import { ChessFixture, CHESS_FIXTURE_SNAPSHOT } from './ChessFixture'
import { ChessPlayerStrip, ChessTimeControlPicker } from './ChessParts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete window.__GC_QA__
})

function snapshot(over: Partial<ChessSnapshot> = {}): ChessSnapshot {
  return { ...CHESS_FIXTURE_SNAPSHOT, ...over }
}

function legal(pairs: Array<[string, string, Array<'q' | 'r' | 'b' | 'n'>?]>): ChessLegalMoves {
  const from = new Set<string>()
  const targets = new Map<string, Array<'q' | 'r' | 'b' | 'n'>>()
  for (const [source, dest, promotions] of pairs) {
    from.add(source)
    targets.set(`${source}${dest}`, promotions ? [...promotions] : [])
  }
  return { from, targets }
}

function cell(square: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[data-square="${square}"]`)
  if (!node) throw new Error(`missing square ${square}`)
  return node
}

describe('ChessBoard art', () => {
  it('draws 64 cells from the FEN: a8 first, h1 last, piece colours and square colours', () => {
    render(<ChessBoard snapshot={snapshot()} />)
    const cells = document.querySelectorAll<HTMLElement>('.chess-cell')
    expect(cells).toHaveLength(64)
    expect(cells[0]?.dataset.square).toBe('a8')
    expect(cells[63]?.dataset.square).toBe('h1')

    const a8 = cell('a8')
    expect(a8.classList.contains('chess-cell--light')).toBe(true)
    expect(a8.dataset.piece).toBe('br')
    expect(a8.dataset.pieceColour).toBe('b')
    expect(a8.classList.contains('chess-cell--ink-b')).toBe(true)
    expect(a8.textContent).toContain('\u265C')

    const e1 = cell('e1')
    // a8 is light, so the a-file alternates down to a dark a1 and a dark e1.
    expect(e1.classList.contains('chess-cell--dark')).toBe(true)
    expect(cell('d1').classList.contains('chess-cell--light')).toBe(true)
    expect(e1.dataset.piece).toBe('wk')
    expect(e1.classList.contains('chess-cell--ink-w')).toBe(true)
    expect(e1.textContent).toContain('\u265A')

    const h8 = cell('h8')
    expect(h8.classList.contains('chess-cell--dark')).toBe(true)
    expect(h8.dataset.piece).toBe('br')
    expect(h8.classList.contains('chess-cell--ink-b')).toBe(true)
    expect(h8.textContent).toContain('\u265C')

    const c6 = cell('c6')
    expect(c6.dataset.piece).toBe('bn')
    expect(c6.textContent).toContain('\u265E')
  })

  it('keeps empty cells in their row ink and marks the last move on g8 and f6', () => {
    render(<ChessBoard snapshot={snapshot()} />)
    // Rank 5 empty a5 keeps the dark ink; rank 4 empty a4 keeps the light ink.
    expect(cell('a5').dataset.piece).toBeUndefined()
    expect(cell('a5').classList.contains('chess-cell--ink-b')).toBe(true)
    expect(cell('a4').classList.contains('chess-cell--ink-w')).toBe(true)
    expect(cell('g8').dataset.last).toBe('true')
    expect(cell('f6').dataset.last).toBe('true')
    expect(cell('g8').classList.contains('chess-cell--last')).toBe(true)
    // g8 is a light square and f6 a dark one on the 8x8 grid.
    expect(cell('g8').classList.contains('chess-cell--light')).toBe(true)
    expect(cell('f6').classList.contains('chess-cell--dark')).toBe(true)
    expect(document.querySelectorAll('.chess-cell--last')).toHaveLength(2)
  })

  it('draws rank coordinates on the first column and file letters on the last row', () => {
    render(<ChessBoard snapshot={snapshot()} />)
    const rankLabels = Array.from(document.querySelectorAll<HTMLElement>('.chess-coord--rank')).map(
      (node) => node.textContent,
    )
    expect(rankLabels).toEqual(['8', '7', '6', '5', '4', '3', '2', '1'])
    expect(within(cell('a8')).getByText('8').className).toContain('chess-coord--rank')
    const fileLabels = Array.from(document.querySelectorAll<HTMLElement>('.chess-coord--file')).map(
      (node) => node.textContent,
    )
    expect(fileLabels).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    expect(within(cell('h1')).getByText('h').className).toContain('chess-coord--file')
    expect(document.querySelectorAll('.chess-coord')).toHaveLength(16)
  })

  it('rotates for Black: h1 comes first and coordinates follow the orientation', () => {
    render(<ChessBoard snapshot={snapshot()} orientation="b" />)
    const cells = document.querySelectorAll<HTMLElement>('.chess-cell')
    expect(cells[0]?.dataset.square).toBe('h1')
    expect(cells[63]?.dataset.square).toBe('a8')
    expect(document.querySelectorAll<HTMLElement>('.chess-coord--rank')[0]?.textContent).toBe('1')
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('.chess-coord--file')).map(
        (node) => node.textContent,
      ),
    ).toEqual(['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'])
  })

  it('renders the fixture with no roles, handlers or live cues', () => {
    render(<ChessBoard snapshot={snapshot()} fixture />)
    expect(document.querySelectorAll('[role="button"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-interactive]')).toHaveLength(0)
    expect(document.querySelector('.chess-board')?.getAttribute('role')).toBeNull()
    fireEvent.click(cell('f3'))
    expect(cell('f3').dataset.selected).toBeUndefined()
    expect(document.querySelectorAll('.chess-cell--target')).toHaveLength(0)
  })

  it('tints the checked king without touching the resting art', () => {
    render(
      <ChessBoard
        snapshot={snapshot({
          fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
          turn: 'w',
          turnSeat: 0,
          check: true,
        })}
      />,
    )
    expect(cell('e1').classList.contains('chess-cell--check')).toBe(true)
    expect(cell('e1').dataset.check).toBe('true')
    expect(document.querySelectorAll('.chess-cell--check')).toHaveLength(1)
  })

  it('still tints the mated king when the finished snapshot has no side to move', () => {
    // A finished checkmate snapshot clears `check` and `turn`; the mated king
    // is found from the final move entry instead (after 4. Qxf7# here).
    render(
      <ChessBoard
        snapshot={snapshot({
          fen: 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4',
          turn: null,
          turnSeat: null,
          check: false,
          phase: 'finished',
          finished: { reason: 'checkmate', winnerSeat: 0 },
          moves: [
            {
              ply: 7,
              san: 'Qxf7#',
              from: 'h5',
              to: 'f7',
              colour: 'w',
              piece: 'q',
              captured: 'p',
              promotion: null,
              check: true,
              checkmate: true,
            },
          ],
        })}
      />,
    )
    expect(cell('e8').classList.contains('chess-cell--check')).toBe(true)
    expect(cell('e8').dataset.check).toBe('true')
    expect(document.querySelectorAll('.chess-cell--check')).toHaveLength(1)
    // The mating queen is not tinted as the checked king.
    expect(cell('f7').dataset.check).toBeUndefined()
  })
})

describe('ChessBoard play', () => {
  it('selects a piece, shows its legal targets and sends the move on a second click', () => {
    const onMove = vi.fn()
    render(
      <ChessBoard
        snapshot={snapshot()}
        legal={legal([
          ['f3', 'g5'],
          ['f3', 'e5'],
        ])}
        interactive
        onMove={onMove}
      />,
    )
    expect(cell('f3').dataset.movable).toBe('true')
    expect(cell('g1').dataset.movable).toBeUndefined()

    fireEvent.click(cell('f3'))
    expect(cell('f3').dataset.selected).toBe('true')
    expect(cell('f3').getAttribute('aria-pressed')).toBe('true')
    expect(cell('g5').dataset.target).toBe('move')
    expect(cell('e5').dataset.target).toBe('capture')
    expect(cell('g5').classList.contains('chess-cell--capture')).toBe(false)
    expect(cell('e5').classList.contains('chess-cell--capture')).toBe(true)

    fireEvent.click(cell('g5'))
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledWith('f3', 'g5', undefined)
    // The local selection drops immediately; the next position comes from the server.
    expect(cell('f3').dataset.selected).toBeUndefined()
  })

  it('lets a player pick another own piece while one is selected, and drop it on empty space', () => {
    const onMove = vi.fn()
    render(
      <ChessBoard
        snapshot={snapshot()}
        legal={legal([
          ['f3', 'g5'],
          ['c4', 'b5'],
        ])}
        interactive
        onMove={onMove}
      />,
    )
    fireEvent.click(cell('f3'))
    fireEvent.click(cell('c4'))
    expect(cell('c4').dataset.selected).toBe('true')
    expect(cell('f3').dataset.selected).toBeUndefined()
    // A square that is not a legal target simply clears the selection.
    fireEvent.click(cell('h5'))
    expect(cell('c4').dataset.selected).toBeUndefined()
    expect(onMove).not.toHaveBeenCalled()
  })

  it('ignores clicks for squares the server did not offer, and ignores play while busy', () => {
    const onMove = vi.fn()
    const { rerender } = render(
      <ChessBoard
        snapshot={snapshot()}
        legal={legal([['f3', 'g5']])}
        interactive
        onMove={onMove}
      />,
    )
    fireEvent.click(cell('g1'))
    expect(cell('g1').dataset.selected).toBeUndefined()
    rerender(
      <ChessBoard
        snapshot={snapshot()}
        legal={legal([['f3', 'g5']])}
        interactive
        busy
        onMove={onMove}
      />,
    )
    expect(cell('f3').dataset.movable).toBeUndefined()
    fireEvent.click(cell('f3'))
    fireEvent.click(cell('g5'))
    expect(onMove).not.toHaveBeenCalled()
  })

  it('offers exactly the four promotions the server listed and sends the chosen one', () => {
    const onMove = vi.fn()
    const promoSnapshot: ChessSnapshot = {
      ...snapshot(),
      fen: '8/P6k/8/8/8/8/8/7K w - - 0 1',
      moves: [],
      lastMove: null,
      captured: { w: [], b: [] },
      turn: 'w',
      turnSeat: 0,
    }
    render(
      <ChessBoard
        snapshot={promoSnapshot}
        legal={legal([['a7', 'a8', ['q', 'r', 'b', 'n']]])}
        interactive
        onMove={onMove}
      />,
    )
    fireEvent.click(cell('a7'))
    expect(cell('a8').dataset.target).toBe('move')
    fireEvent.click(cell('a8'))
    const dialog = screen.getByRole('dialog', { name: 'Choose a promotion piece' })
    const buttons = within(dialog).getAllByRole('button')
    // Queen, rook, bishop, knight + Cancel.
    expect(buttons.map((button) => button.textContent)).toEqual([
      '\u265BQueen',
      '\u265CRook',
      '\u265DBishop',
      '\u265EKnight',
      'Cancel',
    ])
    expect(buttons[0]?.getAttribute('aria-label')).toBe('Queen (promote to queen)')
    fireEvent.click(buttons[3] as HTMLElement)
    expect(onMove).toHaveBeenCalledWith('a7', 'a8', 'n')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('cancels a promotion without sending anything', () => {
    const onMove = vi.fn()
    render(
      <ChessBoard
        snapshot={{
          ...snapshot(),
          fen: '8/P6k/8/8/8/8/8/7K w - - 0 1',
          turn: 'w',
          turnSeat: 0,
        }}
        legal={legal([['a7', 'a8', ['q', 'r', 'b', 'n']]])}
        interactive
        onMove={onMove}
      />,
    )
    fireEvent.click(cell('a7'))
    fireEvent.click(cell('a8'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(cell('a7').dataset.selected).toBeUndefined()
    expect(onMove).not.toHaveBeenCalled()
  })

  it('supports drag and drop from an own piece to a legal destination', () => {
    const onMove = vi.fn()
    render(
      <ChessBoard
        snapshot={snapshot()}
        legal={legal([
          ['f3', 'g5'],
          ['f3', 'e5'],
        ])}
        interactive
        onMove={onMove}
      />,
    )
    expect(cell('f3').getAttribute('draggable')).toBe('true')
    expect(cell('g1').getAttribute('draggable')).toBeNull()
    fireEvent.dragStart(cell('f3'))
    expect(cell('f3').dataset.selected).toBe('true')
    fireEvent.dragOver(cell('e5'))
    fireEvent.drop(cell('e5'))
    expect(onMove).toHaveBeenCalledWith('f3', 'e5', undefined)
    // Dropping on an illegal square sends nothing.
    fireEvent.dragStart(cell('f3'))
    fireEvent.drop(cell('h1'))
    expect(onMove).toHaveBeenCalledTimes(1)
  })

  it('plays from the keyboard: Enter picks up, arrows roam, Enter places, Escape cancels', () => {
    const onMove = vi.fn()
    render(
      <ChessBoard
        snapshot={{
          ...snapshot(),
          fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          moves: [],
          lastMove: null,
          turn: 'w',
          turnSeat: 0,
        }}
        legal={legal([
          ['e2', 'e3'],
          ['e2', 'e4'],
        ])}
        interactive
        onMove={onMove}
      />,
    )
    const e2 = cell('e2')
    e2.focus()
    // e2 is the initial roving tab stop for White.
    expect(e2.getAttribute('tabindex')).toBe('0')
    expect(cell('e4').getAttribute('tabindex')).toBe('-1')
    fireEvent.keyDown(e2, { key: 'Enter' })
    expect(e2.dataset.selected).toBe('true')
    expect(cell('e4').dataset.target).toBe('move')

    fireEvent.keyDown(e2, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(cell('e3'))
    fireEvent.keyDown(cell('e3'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(cell('e4'))
    fireEvent.keyDown(cell('e4'), { key: ' ' })
    expect(onMove).toHaveBeenCalledWith('e2', 'e4', undefined)
    expect(onMove).toHaveBeenCalledTimes(1)
  })

  it('moves focus with arrows in rotated orientation and Esc clears a selection', () => {
    const onMove = vi.fn()
    render(
      <ChessBoard
        snapshot={{
          ...snapshot(),
          fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          moves: [],
          lastMove: null,
          turn: 'b',
          turnSeat: 1,
        }}
        legal={legal([
          ['e7', 'e6'],
          ['e7', 'e5'],
        ])}
        interactive
        orientation="b"
        onMove={onMove}
      />,
    )
    const e7 = cell('e7')
    e7.focus()
    // With Black at the bottom, e7 starts the roving tab stop.
    expect(e7.getAttribute('tabindex')).toBe('0')
    fireEvent.keyDown(e7, { key: 'Enter' })
    expect(e7.dataset.selected).toBe('true')
    fireEvent.keyDown(e7, { key: 'Escape' })
    expect(e7.dataset.selected).toBeUndefined()
    // Up the screen now means toward rank 6.
    fireEvent.keyDown(e7, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(cell('e6'))
    fireEvent.keyDown(cell('e6'), { key: 'Enter' })
    fireEvent.keyDown(cell('e6'), { key: 'Enter' })
    // No move on Enter without a selection: the first Enter only selects nothing.
    expect(onMove).not.toHaveBeenCalled()
  })

  it('drops a stale selection when the position changes', () => {
    const onMove = vi.fn()
    const base = {
      ...snapshot(),
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      moves: [],
      lastMove: null,
    }
    const { rerender } = render(
      <ChessBoard
        snapshot={{ ...base, turn: 'w', turnSeat: 0 }}
        legal={legal([['e2', 'e4']])}
        interactive
        onMove={onMove}
      />,
    )
    fireEvent.click(cell('e2'))
    expect(cell('e2').dataset.selected).toBe('true')
    rerender(
      <ChessBoard
        snapshot={{
          ...base,
          fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
          turn: 'b',
          turnSeat: 1,
          moves: [
            {
              ply: 1,
              san: 'e4',
              from: 'e2',
              to: 'e4',
              colour: 'w',
              piece: 'p',
              captured: null,
              promotion: null,
              check: false,
              checkmate: false,
            },
          ],
          lastMove: { from: 'e2', to: 'e4' },
        }}
        legal={legal([['e7', 'e5']])}
        interactive
        onMove={onMove}
      />,
    )
    expect(document.querySelectorAll('[data-selected]')).toHaveLength(0)
    expect(document.querySelectorAll('.chess-cell--target')).toHaveLength(0)
    expect(cell('e4').dataset.last).toBe('true')
    expect(cell('e2').dataset.last).toBe('true')
  })
})

describe('Chess player strip and time control picker', () => {
  it('shows the name, tag, colour, clock tag and captured pieces', () => {
    const { rerender } = render(
      <ChessPlayerStrip
        colour="b"
        name="Nadia"
        tag="#Y82A"
        avatarKey="av-02"
        live
        clock="04:42"
        active={false}
      />,
    )
    const strip = document.querySelector<HTMLElement>('[data-chess-strip="b"]') as HTMLElement
    expect(within(strip).getByText('Nadia').textContent).toContain('#Y82A')
    expect(within(strip).getByText('Black')).toBeTruthy()
    expect(within(strip).getByText('04:42')).toBeTruthy()
    expect(strip.dataset.active).toBe('false')
    expect(strip.querySelector('.tag')?.classList.contains('sel')).toBe(false)
    expect(strip.querySelector('.chess-captured')).toBeNull()

    rerender(
      <ChessPlayerStrip
        colour="w"
        name="Muddy"
        tag="#4Y22"
        avatarKey="av-01"
        clock="00:09.4"
        active
        lowTime
        captured={['p', 'n']}
        clockLabel="White clock"
      />,
    )
    const white = document.querySelector<HTMLElement>('[data-chess-strip="w"]') as HTMLElement
    expect(white.dataset.active).toBe('true')
    const tag = white.querySelector('.tag') as HTMLElement
    expect(tag.classList.contains('sel')).toBe(true)
    expect(tag.classList.contains('chess-clock--low')).toBe(true)
    expect(tag.dataset.low).toBe('true')
    expect(tag.getAttribute('aria-label')).toBe('White clock: 00:09.4')
    expect(white.querySelector('.chess-captured')?.textContent).toBe('\u265F\u265E')
    expect(white.querySelector('.chess-captured')?.getAttribute('aria-label')).toBe(
      'Pieces Muddy captured: Pawn, Knight',
    )
  })

  it('offers the five presets as radios and reports a new choice', () => {
    const onChange = vi.fn()
    render(
      <ChessTimeControlPicker value="blitz" onChange={onChange} legend="Rematch time control" />,
    )
    const group = screen.getByRole('group', { name: 'Rematch time control' })
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[]
    expect(radios.map((radio) => radio.value)).toEqual([
      'untimed',
      'bullet',
      'blitz3',
      'blitz',
      'rapid',
    ])
    expect(radios.map((radio) => radio.checked)).toEqual([false, false, false, true, false])
    expect(within(group).getByText('Blitz \u00b7 5 min')).toBeTruthy()
    fireEvent.click(radios[2] as HTMLElement)
    expect(onChange).toHaveBeenCalledWith('blitz3')
  })
})

describe('ChessFixture (screen 12)', () => {
  it('draws the reference resting state after 3...Nf6 with the frozen visual clocks', async () => {
    const { container } = render(<ChessFixture roomId="duo" />)
    const root = container.querySelector<HTMLElement>('.room-fixture.chess-fixture') as HTMLElement
    expect(root.dataset.fixtureKind).toBe('chess')
    expect(root.dataset.roomId).toBe('duo')
    await waitFor(() => expect(root.dataset.ready).toBe('true'))

    // Nav: sound glyph (inert in the fixture) + Back to chat link.
    const back = screen.getByRole('link', { name: 'Back to chat' })
    expect(back.getAttribute('href')).toBe('/room/duo')
    expect(document.querySelector('button.chess-soundbtn')).toBeNull()

    // Strips: Black above the board (Nadia #Y82A 04:42), White below (Muddy #4Y22 04:38).
    const black = document.querySelector<HTMLElement>('[data-chess-strip="b"]') as HTMLElement
    const white = document.querySelector<HTMLElement>('[data-chess-strip="w"]') as HTMLElement
    expect(black.textContent).toContain('Nadia#Y82A')
    expect(black.textContent).toContain('Black')
    expect(black.textContent).toContain('04:42')
    expect(white.textContent).toContain('Muddy#4Y22')
    expect(white.textContent).toContain('White')
    expect(white.textContent).toContain('04:38')
    expect(white.querySelector('.tag')?.classList.contains('sel')).toBe(true)

    // Board: the screen-12 position, last move g8 -> f6, White to play.
    const board = document.querySelector<HTMLElement>('.chess-board') as HTMLElement
    expect(board.querySelectorAll('.chess-cell')).toHaveLength(64)
    expect(cell('c4').dataset.piece).toBe('wb')
    expect(cell('f6').dataset.piece).toBe('bn')
    expect(cell('e1').dataset.piece).toBe('wk')
    expect(cell('g8').dataset.last).toBe('true')
    expect(cell('f6').dataset.last).toBe('true')

    // Side column: title, time control, status, move pairs, actions, chat.
    expect(screen.getByRole('heading', { level: 2, name: 'Chess' })).toBeTruthy()
    // Exact spacing matters to the reference: "Blitz  /  5 min" (double spaces).
    expect(document.querySelector('.chess-side__titles small')?.textContent).toBe('Blitz  /  5 min')
    expect(screen.getByText('Your turn')).toBeTruthy()
    const history = document.querySelector<HTMLElement>('[data-chess-history]') as HTMLElement
    expect(Array.from(history.querySelectorAll('small')).map((node) => node.textContent)).toEqual([
      '1.  e4  e5',
      '2. Nf3 Nc6',
      '3. Bc4 Nf6',
    ])
    expect(screen.getByText('Offer draw')).toBeTruthy()
    expect(screen.getByText('Resign')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 3, name: 'Chat' })).toBeTruthy()
    const log = screen.getByRole('log', { name: 'Fixture game chat' })
    expect(log.textContent).toContain('Nadia')
    expect(log.textContent).toContain('Good luck!')
    expect(log.textContent).toContain('You')
    expect(log.textContent).toContain('You too!')
    // Fixture composer is inert art with the Message… placeholder.
    const composer = document.querySelector<HTMLElement>('.chess-composer') as HTMLElement
    expect(composer.getAttribute('aria-hidden')).toBe('true')
    expect(composer.textContent).toContain('Message\u2026')
  })

  it('never mounts the live engine on the fixture route', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    render(<ChessFixture roomId="duo" />)
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>('.chess-fixture')?.dataset.ready).toBe('true'),
    )
    expect(document.querySelector('.chess-engine-canvas')).toBeNull()
    expect(document.querySelector('[data-chess-state]')).toBeNull()
    fetchSpy.mockRestore()
  })
})

describe('fixture start position', () => {
  it('is the reference FEN and keeps the full six-move history', () => {
    expect(CHESS_FIXTURE_SNAPSHOT.fen).toBe(
      'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    )
    expect(CHESS_FIXTURE_SNAPSHOT.moves.map((entry) => entry.san)).toEqual([
      'e4',
      'e5',
      'Nf3',
      'Nc6',
      'Bc4',
      'Nf6',
    ])
    expect(CHESS_START_FEN.startsWith('rnbqkbnr/pppppppp')).toBe(true)
  })
})

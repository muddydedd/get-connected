// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LudoColour } from '@getconnected/contracts'
import { LudoBoard, LUDO_BOARD_CELLS } from './LudoBoard'
import { LudoSeatLabels } from './LudoParts'
import { LUDO_FIXTURE_SNAPSHOT } from './LudoFixture'
import { LUDO_SEAT_HEX, type LudoSnapshot } from '@/lib/ludo'

/**
 * Phase 18 board art and accessible controls (UI18, P18.04; reference 11).
 *
 * The resting board is the approved 570px 15x15 art: 225 cells, four corner
 * bases with 2x2 slots, coloured starts and home lanes, four safe stars and
 * the conic centre diamond. Tokens are placed strictly from the snapshot via
 * the shared geometry, and only the viewer's legal tokens (from the server's
 * legalActions) become buttons. Pixel equality of the resting board is pinned
 * by the visual suite; tests/e2e/phase18-ludo.spec.ts exercises it live.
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

afterEach(() => {
  cleanup()
})

const SQUAD: LudoColour[] = ['red', 'green', 'blue', 'yellow']

function snap(over: Partial<LudoSnapshot> = {}): LudoSnapshot {
  return {
    variant: 'ludo',
    seats: 4,
    colours: SQUAD,
    tokens: [
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
    ],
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

function tokens(
  red: number[],
  green: number[] = [-1, -1, -1, -1],
  blue: number[] = [-1, -1, -1, -1],
  yellow: number[] = [-1, -1, -1, -1],
): LudoSnapshot['tokens'] {
  return [red, green, blue, yellow] as LudoSnapshot['tokens']
}

// ------------------------------------------------------------------ board art

describe('LudoBoard resting art (screen 11)', () => {
  it('draws the 15x15 grid: 225 cells, four bases, four stars, 28 colour cells and the centre', () => {
    const { container } = render(<LudoBoard snapshot={LUDO_FIXTURE_SNAPSHOT} fixture />)
    const board = container.querySelector<HTMLElement>('.ludo-board[data-ludo-board="true"]')
    expect(board?.getAttribute('data-seats')).toBe('4')
    expect(board?.getAttribute('data-phase')).toBe('awaiting_roll')
    expect(board?.getAttribute('role')).toBe('group')
    expect(board?.getAttribute('aria-label')).toBe('Ludo board, 4 seats')
    expect(board?.getAttribute('data-fixture')).toBe('true')

    // 225 grid cells; the centre takes the place of nine of them visually
    // (it is one extra element on top of the 15x15 cells, like the reference).
    const cells = Array.from(container.querySelectorAll<HTMLElement>('.ludo-cell[data-cell]'))
    expect(cells).toHaveLength(225)
    expect(LUDO_BOARD_CELLS).toHaveLength(225)
    const keys = new Set(cells.map((cell) => cell.getAttribute('data-cell')))
    expect(keys.size).toBe(225)
    expect(keys.has('1:1')).toBe(true)
    expect(keys.has('15:15')).toBe(true)

    // Four corner bases on the 6x6 corners, each with a 2x2 slot panel.
    expect(container.querySelectorAll('[data-base]')).toHaveLength(4)
    expect(
      Array.from(container.querySelectorAll<HTMLElement>('[data-base]')).map(
        (base) => `${base.getAttribute('data-base')}@${base.getAttribute('data-base-origin')}`,
      ),
    ).toEqual(['red@1:1', 'green@1:10', 'blue@10:10', 'yellow@10:1'])
    expect(container.querySelectorAll('.ludo-slot[data-slot]')).toHaveLength(16)

    // Four safe stars at track offsets 8, 21, 34 and 47.
    expect(
      Array.from(container.querySelectorAll<HTMLElement>('.ludo-cell[data-star="true"]')).map(
        (cell) => cell.getAttribute('data-cell'),
      ),
    ).toEqual(['3:7', '7:13', '9:3', '13:9'])
    for (const star of container.querySelectorAll('.ludo-cell[data-star="true"]')) {
      expect(star.querySelectorAll('svg[fill="#576178"]')).toHaveLength(1)
    }
    expect(container.querySelectorAll('[data-star="true"]')).toHaveLength(4)

    // Coloured starts and home lanes: 7 cells per colour (start + 5 lane + hidden extension).
    for (const colour of SQUAD) {
      expect(container.querySelectorAll(`[data-cell-colour="${colour}"]`)).toHaveLength(7)
    }
    expect(container.querySelectorAll('[data-cell-colour]')).toHaveLength(28)
    // The four start cells.
    expect(
      ['red', 'green', 'blue', 'yellow'].map((colour) =>
        container.querySelector(`[data-cell-colour="${colour}"]`)?.getAttribute('data-cell'),
      ),
    ).not.toContain(null)
    for (const cell of ['7:2', '2:9', '9:14', '14:7']) {
      expect(
        container.querySelector(`[data-cell="${cell}"]`)?.getAttribute('data-cell-colour'),
      ).not.toBeNull()
    }

    // Conic centre diamond with the white star.
    const centre = container.querySelector<HTMLElement>('[data-ludo-centre="true"]')
    expect(centre).not.toBeNull()
    expect(centre?.style.gridArea).toBe('7 / 7 / span 3 / span 3')
    expect(centre?.style.background).toContain('conic-gradient')
    expect(centre?.querySelector('svg[fill="white"]')).not.toBeNull()

    // 570px board by default; light cell colour and hairline border per cell.
    const frame = container.querySelector<HTMLElement>('[data-ludo-frame="true"]')
    expect(frame?.style.width).toBe('570px')
    expect(frame?.style.height).toBe('570px')
    expect(board?.style.gridTemplateColumns).toBe('repeat(15, minmax(0px, 1fr))')
    const plain = container.querySelector<HTMLElement>('[data-cell="4:4"]')
    expect(plain?.style.background).toBe('rgb(250, 247, 246)')
    expect(plain?.style.border).toBe('0.5px solid rgba(61, 57, 70, 0.208)')
    expect(plain?.getAttribute('data-cell-colour')).toBeNull()
  })

  it('marks only the two Duo colours as active bases and keeps all four bases drawn', () => {
    const duo = snap({
      seats: 2,
      colours: ['red', 'blue'],
      tokens: tokens([-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, 0, -1], [-1, 0, -1, -1]),
    })
    const { container } = render(<LudoBoard snapshot={duo} />)
    const board = container.querySelector('.ludo-board')
    expect(board?.getAttribute('data-seats')).toBe('2')
    expect(board?.getAttribute('aria-label')).toBe('Ludo board, 2 seats')
    expect(
      Array.from(container.querySelectorAll<HTMLElement>('[data-base]')).map((base) => [
        base.getAttribute('data-base'),
        base.getAttribute('data-active'),
        base.className.includes('ludo-base--idle'),
      ]),
    ).toEqual([
      ['red', 'true', false],
      ['green', 'false', true],
      ['blue', 'true', false],
      ['yellow', 'false', true],
    ])
    // Idle colours still show their slots, with no tokens in them.
    expect(container.querySelectorAll('[data-slot="green:0"] .ludo-token')).toHaveLength(0)
    expect(container.querySelectorAll('[data-slot="red:0"] .ludo-token')).toHaveLength(1)
  })

  it('reuses the same art scaled down for the in-room stage (unit 30 -> 450px)', () => {
    const { container } = render(<LudoBoard snapshot={snap()} unit={30} />)
    const frame = container.querySelector<HTMLElement>('[data-ludo-frame="true"]')
    expect(frame?.getAttribute('data-unit')).toBe('30')
    expect(frame?.style.width).toBe('450px')
    const board = container.querySelector<HTMLElement>('[data-ludo-board="true"]')
    expect(board?.style.gridTemplateRows).toBe('repeat(15, 30px)')
    const star = container.querySelector<SVGElement>('[data-cell="3:7"] svg')
    expect(star?.style.width).toBe('16.579px')
    // 15 rows * 30px = 450px; 15 columns of one fraction each.
    expect(board?.style.width).toBe('450px')
  })
})

// ---------------------------------------------------------------- tokens

const SCREEN_11_TOKENS = tokens([-1, -1, 2, -1], [-1, -1, 3, -1], [-1, -1, 2, -1], [-1, -1, 1, -1])

describe('LudoBoard token placement', () => {
  it('places the screen 11 resting tokens on the shared track and keeps the rest in their base slots', () => {
    const { container } = render(<LudoBoard snapshot={snap({ tokens: SCREEN_11_TOKENS })} />)
    // Track tokens: red 2 (7,4), green 3 (5,9), blue 2 (9,12), yellow 1 (13,7).
    const expected: Array<[string, string, string]> = [
      ['7:4', '0', '2'],
      ['5:9', '1', '2'],
      ['9:12', '2', '2'],
      ['13:7', '3', '2'],
    ]
    for (const [cellKey, seat, token] of expected) {
      const cell = container.querySelector(`[data-cell="${cellKey}"]`)
      const discs = cell?.querySelectorAll(
        `.ludo-token--track[data-seat="${seat}"][data-token="${token}"]`,
      )
      expect(discs).toHaveLength(1)
    }
    // Each track token carries its seat, token, colour and relative progress.
    const red = container.querySelector<HTMLElement>(
      '[data-cell="7:4"] .ludo-token[data-seat="0"][data-token="2"]',
    )
    expect(red?.getAttribute('data-colour')).toBe('red')
    expect(red?.getAttribute('data-progress')).toBe('2')
    expect(red?.getAttribute('data-cell')).toBe('7:4')
    expect(red?.getAttribute('aria-hidden')).toBe('true')
    expect(red?.tagName).toBe('DIV')
    expect(red?.style.background).toContain('radial-gradient')
    expect(red?.style.width).toBe('26px')
    expect(red?.style.height).toBe('26px')
    expect(red?.style.borderRadius).toBe('50%')

    // Base: occupied slots 0, 1 and 3 of every colour; slot 2 is empty.
    for (const colour of SQUAD) {
      for (const token of [0, 1, 3]) {
        const discs = container.querySelectorAll(`[data-slot="${colour}:${token}"] .ludo-token`)
        expect(discs).toHaveLength(1)
        expect(discs[0]?.getAttribute('data-progress')).toBe('-1')
      }
      expect(container.querySelectorAll(`[data-slot="${colour}:2"] .ludo-token`)).toHaveLength(0)
    }
    // 4 on the track + 12 in bases = 16 tokens.
    expect(container.querySelectorAll('.ludo-token')).toHaveLength(16)
    // No token inside the nine centre cells' visual area, and no token buttons at rest.
    expect(container.querySelectorAll('button')).toHaveLength(0)
  })

  it('puts tokens in the home lanes and on the centre cell, and finished tokens back in their base slot with a tick', () => {
    const placed = snap({
      tokens: tokens([51, 55, 56, 50], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]),
      phase: 'finished',
      turnSeat: null,
    })
    const { container } = render(<LudoBoard snapshot={placed} readOnly />)
    // Red progress 51 -> home lane (8,2); 55 -> (8,6); 50 -> the last track cell before the lane (8,1).
    expect(
      container.querySelector('[data-cell="8:2"] .ludo-token[data-seat="0"][data-token="0"]'),
    ).not.toBeNull()
    expect(
      container.querySelector('[data-cell="8:6"] .ludo-token[data-seat="0"][data-token="1"]'),
    ).not.toBeNull()
    expect(
      container.querySelector('[data-cell="8:1"] .ludo-token[data-seat="0"][data-token="3"]'),
    ).not.toBeNull()
    // Finished token 56 sits in its base slot with the home tick, not on the centre.
    const home = container.querySelector<HTMLElement>(
      '[data-slot="red:2"] .ludo-token[data-home="true"]',
    )
    expect(home).not.toBeNull()
    expect(home?.getAttribute('data-progress')).toBe('56')
    expect(home?.querySelector('.ludo-token__home')).not.toBeNull()
    expect(container.querySelector('[data-ludo-centre="true"] .ludo-token')).toBeNull()
    // The other colours sit on their starts (0 tokens on the board from each).
    expect(container.querySelector('[data-cell="2:9"] .ludo-token[data-seat="1"]')).not.toBeNull()
    expect(container.querySelector('[data-cell="9:14"] .ludo-token[data-seat="2"]')).not.toBeNull()
    expect(container.querySelector('[data-cell="14:7"] .ludo-token[data-seat="3"]')).not.toBeNull()
  })

  it('stacks tokens sharing a cell with the reference spread transform and shifts a token onto a star centre', () => {
    const stacked = snap({ tokens: tokens([2, 2, -1, -1]) })
    const { container } = render(<LudoBoard snapshot={stacked} />)
    const discs = Array.from(
      container.querySelectorAll<HTMLElement>('[data-cell="7:4"] .ludo-token[data-seat="0"]'),
    )
    expect(discs).toHaveLength(2)
    expect(discs[0]?.style.transform).toBe('translate(-3.5px, -3.5px)')
    expect(discs[1]?.style.transform).toBe('translate(3.5px, 3.5px)')

    // A single token on the safe star (3,7) (red progress 8) is shifted left so
    // it sits centred over the star, exactly like the reference markup.
    const onStar = render(<LudoBoard snapshot={snap({ tokens: tokens([8, -1, -1, -1]) })} />)
    const starToken = onStar.container.querySelector<HTMLElement>(
      '[data-cell="3:7"] .ludo-token[data-seat="0"][data-token="0"]',
    )
    expect(starToken?.style.marginLeft).toBe('-33px')
    expect(starToken?.style.transform).toBe('')
  })
})

// -------------------------------------------------------------- legal tokens

describe('LudoBoard legal token controls', () => {
  it('turns a legal base token into a button (six to enter) and marks its target cell', () => {
    const onMove = vi.fn()
    const ready = snap({ tokens: tokens([-1, -1, -1, -1]), phase: 'awaiting_move', die: 6 })
    const { container } = render(
      <LudoBoard snapshot={ready} legalTokens={[0, 1, 2, 3]} selfSeat={0} onMove={onMove} />,
    )
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ludo-slot button.ludo-token--legal'),
    )
    expect(buttons).toHaveLength(4)
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Token 1: bring a token into play on the Red start',
      'Token 2: bring a token into play on the Red start',
      'Token 3: bring a token into play on the Red start',
      'Token 4: bring a token into play on the Red start',
    ])
    expect(buttons.map((button) => button.textContent)).toEqual(['', '', '', ''])
    expect(buttons[0]?.type).toBe('button')
    expect(buttons[0]?.disabled).toBe(false)
    // Only the viewer's own (red) tokens are offered; the target is red's start cell (7,2).
    expect(container.querySelector('[data-cell="7:2"]')?.className).toContain('ludo-cell--target')
    expect(container.querySelectorAll('.ludo-cell--target')).toHaveLength(1)

    fireEvent.click(buttons[1] as HTMLButtonElement)
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledWith(1)
  })

  it('turns legal track tokens into buttons with descriptive labels and marks each destination', () => {
    const onMove = vi.fn()
    const ready = snap({
      tokens: tokens([-1, -1, 2, 45]),
      phase: 'awaiting_move',
      die: 6,
    })
    const { container } = render(
      <LudoBoard snapshot={ready} legalTokens={[2, 3]} selfSeat={0} onMove={onMove} />,
    )
    const track2 = container.querySelector<HTMLButtonElement>(
      '[data-cell="7:4"] button.ludo-token--track[data-seat="0"][data-token="2"]',
    )
    expect(track2).not.toBeNull()
    expect(track2?.getAttribute('aria-label')).toBe(
      'Token 3: move 6 from step 2 to 8 of 50 track steps',
    )
    expect(track2?.getAttribute('data-progress')).toBe('2')

    const track3 = container.querySelector<HTMLButtonElement>(
      '[data-cell="9:5"] button.ludo-token--track[data-seat="0"][data-token="3"]',
    )
    expect(track3?.getAttribute('aria-label')).toBe(
      'Token 4: move 6 from step 45 to home lane, 1 of 5',
    )
    // Destinations: progress 8 -> safe star (3,7); progress 51 -> red home lane (8,2).
    const targets = Array.from(container.querySelectorAll<HTMLElement>('.ludo-cell--target')).map(
      (cell) => cell.getAttribute('data-cell'),
    )
    expect(targets.sort()).toEqual(['3:7', '8:2'])

    fireEvent.click(track2 as HTMLButtonElement)
    expect(onMove).toHaveBeenCalledWith(2)
    fireEvent.click(track3 as HTMLButtonElement)
    expect(onMove).toHaveBeenCalledWith(3)

    // Only the viewer's legal tokens are buttons; rival/resting tokens stay art.
    expect(container.querySelectorAll('button.ludo-token')).toHaveLength(2)
    expect(container.querySelectorAll('button[data-seat="1"]')).toHaveLength(0)
    expect(container.querySelectorAll('.ludo-token--track[data-seat="1"]')).toHaveLength(0)
    // Green's four tokens stay resting art in their base slots.
    expect(container.querySelectorAll('.ludo-slot .ludo-token[data-seat="1"]')).toHaveLength(4)
  })

  it('offers nothing while a move is in flight (busy) or on a read-only board', () => {
    const ready = snap({ tokens: tokens([-1, -1, 2, -1]), phase: 'awaiting_move', die: 3 })
    const busy = render(
      <LudoBoard snapshot={ready} legalTokens={[2]} selfSeat={0} onMove={vi.fn()} busy />,
    )
    const busyButton = busy.container.querySelector<HTMLButtonElement>('button.ludo-token--legal')
    expect(busyButton?.disabled).toBe(true)
    expect(busy.container.querySelectorAll('.ludo-cell--target')).toHaveLength(1)
    cleanup()

    const inert = render(
      <LudoBoard snapshot={ready} legalTokens={[2]} selfSeat={0} onMove={vi.fn()} readOnly />,
    )
    expect(inert.container.querySelectorAll('button')).toHaveLength(0)
    // A read-only board does not advertise move targets either.
    expect(inert.container.querySelectorAll('.ludo-cell--target')).toHaveLength(0)
    // The legal token is still drawn as resting art on its cell.
    expect(
      inert.container.querySelector(
        '[data-cell="7:4"] .ludo-token--track[data-seat="0"][data-token="2"]',
      ),
    ).not.toBeNull()
    cleanup()

    // No handler (for example before hydration) also means no token buttons.
    const noHandler = render(<LudoBoard snapshot={ready} legalTokens={[2]} selfSeat={0} />)
    expect(noHandler.container.querySelectorAll('button')).toHaveLength(0)
  })

  it('renders the overlay slot last inside the board (for the lazy Babylon.js layer)', () => {
    const { container } = render(
      <LudoBoard
        snapshot={snap()}
        overlay={<div data-test-overlay="ludo-engine-host" className="ludo-engine-host" />}
      />,
    )
    const board = container.querySelector<HTMLElement>('.ludo-board[data-ludo-board="true"]')
    const last = board?.lastElementChild
    expect(last?.getAttribute('data-test-overlay')).toBe('ludo-engine-host')
    expect(last?.className).toBe('ludo-engine-host')
  })
})

// --------------------------------------------------------------- seat labels

describe('LudoSeatLabels', () => {
  it('names every seat in its muted colour with turn, finish and rank cues that never rely on colour alone', () => {
    const { container } = render(
      <LudoSeatLabels
        seats={[
          { seat: 0, label: 'You', hex: LUDO_SEAT_HEX.red, turn: true },
          { seat: 1, label: 'Nadia', hex: LUDO_SEAT_HEX.green, finished: true, rank: 1 },
          { seat: 2, label: 'Rafi', hex: LUDO_SEAT_HEX.blue },
          { seat: 3, label: 'Tisha', hex: LUDO_SEAT_HEX.yellow },
        ]}
      />,
    )
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.ludo-seat[data-seat]'))
    expect(rows).toHaveLength(4)
    expect(rows.map((row) => row.textContent)).toEqual(['You', 'Nadia#1', 'Rafi', 'Tisha'])
    expect(rows.map((row) => row.getAttribute('data-turn'))).toEqual(['true', null, null, null])
    expect(rows.map((row) => row.getAttribute('data-finished'))).toEqual([null, 'true', null, null])
    expect(
      rows.map((row) => row.querySelector<HTMLElement>('.ludo-seat__swatch')?.style.background),
    ).toEqual([
      'rgb(189, 102, 108)',
      'rgb(92, 170, 151)',
      'rgb(104, 138, 198)',
      'rgb(221, 174, 94)',
    ])
    expect(rows[1]?.querySelector('.ludo-seat__rank')?.getAttribute('aria-label')).toBe('rank 1')
  })
})

'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { ChessColour, ChessPromotion, ChessSnapshot } from '@getconnected/contracts'
import {
  CHESS_FILES,
  CHESS_GLYPHS,
  CHESS_PIECE_NAMES,
  CHESS_PROMOTION_NAMES,
  NO_CHESS_MOVES,
  chessColourName,
  readBoardCells,
  type ChessBoardCell,
  type ChessLegalMoves,
} from '@/lib/chess'
import { cn } from '@/lib/cn'

/**
 * The approved flat Chess board (Phase 19, UI19; reference 12).
 *
 * 64 cells of 72px inside a 576px rounded frame. Every accepted position comes
 * from the authoritative snapshot's FEN; the legal highlights come strictly
 * from the server's `legalActions` (`chessLegalMoves`). The board never
 * decides a rule:
 *
 *  - cells draw the solid black Unicode glyphs (U+265A-U+265F) coloured by
 *    piece: Black pieces `#201b24` with a `#110c14` 1px stroke, White pieces
 *    `#fff8ec` with a `#56424a` stroke; an EMPTY cell keeps the row's ink
 *    (ranks 8-5 dark, ranks 4-1 light) exactly like the reference art;
 *  - light squares `#eed9bd`, dark squares `#855f61`, the last move's two
 *    squares `#bd8277`; rank numbers sit top-left on the first column and file
 *    letters bottom-right on the last row (both follow the orientation);
 *  - live cues (selection ring, target dots, capture ring, check tint) are
 *    drawn only in interactive play and never alter the resting art;
 *  - input: tap / click, drag and drop, arrow-key roving focus with
 *    Enter / Space to pick up and place, Escape to cancel, and a four-choice
 *    promotion picker when the server offered promotion options;
 *  - orientation: `'w'` puts White at the bottom (reference), `'b'` rotates the
 *    board so Black plays from the bottom.
 */

export interface ChessBoardProps {
  readonly snapshot: ChessSnapshot
  /** Legal moves built from `view.legalActions` (empty for spectators/finished games). */
  readonly legal?: ChessLegalMoves
  /** Enables tap / click / drag / keyboard play. */
  readonly interactive?: boolean
  /** Choice for the backend when interactive (so it changes at move time again). */
  readonly moveKey?: string | number
  /** 'w' = White at the bottom (reference), 'b' = rotated for Black. */
  readonly orientation?: ChessColour
  readonly busy?: boolean
  /** The isolated reference fixture: no roles, handlers or live cues. */
  readonly fixture?: boolean
  readonly onMove?: (from: string, to: string, promotion?: ChessPromotion) => void
  readonly onSelect?: (square: string | null) => void
  readonly className?: string
  /** Extra overlay inside the rounded frame wrapper (e.g. the Three.js host). */
  readonly children?: ReactNode
}

interface PromotionChoice {
  readonly from: string
  readonly to: string
  readonly options: readonly ChessPromotion[]
  readonly colour: ChessColour
}

const DEFAULT_LEGAL = NO_CHESS_MOVES

function inkOf(cell: ChessBoardCell): 'b' | 'w' {
  if (cell.piece) return cell.piece.colour === 'b' ? 'b' : 'w'
  return cell.rank >= 5 ? 'b' : 'w'
}

function cellLabel(
  cell: ChessBoardCell,
  selected: boolean,
  target: 'move' | 'capture' | null,
): string {
  const piece = cell.piece
    ? `${chessColourName(cell.piece.colour)} ${CHESS_PIECE_NAMES[cell.piece.type]}`
    : 'empty'
  const parts = [cell.square, piece]
  if (target === 'capture') parts.push('legal capture')
  else if (target === 'move') parts.push('legal move')
  if (selected) parts.push('selected')
  return parts.join(', ')
}

export function ChessBoard({
  snapshot,
  legal = DEFAULT_LEGAL,
  interactive = false,
  moveKey,
  orientation = 'w',
  busy = false,
  fixture = false,
  onMove,
  onSelect,
  className,
  children,
}: ChessBoardProps) {
  const [selected, setSelected] = useState<string | null>(null)
  const [promo, setPromo] = useState<PromotionChoice | null>(null)
  const [focusSquare, setFocusSquare] = useState<string | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)

  const cells = useMemo(() => {
    const list = readBoardCells(snapshot.fen)
    return orientation === 'b' ? [...list].reverse() : list
  }, [snapshot.fen, orientation])

  const canPlay = interactive && !fixture && !busy && snapshot.phase === 'playing'
  const playable = canPlay && snapshot.phase === 'playing'

  // A new position (or a finished/disabled board) always drops any local
  // selection or promotion choice, so nothing stale can be sent.
  const positionKey = `${snapshot.fen}|${snapshot.moves.length}|${moveKey ?? ''}`
  useEffect(() => {
    setSelected(null)
    setPromo(null)
  }, [positionKey])

  useEffect(() => {
    if (!playable) {
      setSelected(null)
      setPromo(null)
    }
  }, [playable])

  const select = useCallback(
    (square: string | null) => {
      setSelected(square)
      onSelect?.(square)
    },
    [onSelect],
  )

  const sendMove = useCallback(
    (from: string, to: string, promotion?: ChessPromotion) => {
      if (!canPlay || !onMove || busy) return
      select(null)
      setPromo(null)
      onMove(from, to, promotion)
    },
    [busy, canPlay, onMove, select],
  )

  function targetsFrom(square: string | null): Map<string, readonly ChessPromotion[]> {
    const out = new Map<string, readonly ChessPromotion[]>()
    if (!square || !playable) return out
    for (const [key, promotions] of legal.targets) {
      if (key.startsWith(square) && key.length === 4) out.set(key.slice(2), promotions)
    }
    return out
  }

  function activate(square: string) {
    if (!playable) return
    const current = targetsFrom(selected)
    if (selected && selected !== square) {
      const promotions = current.get(square)
      if (promotions) {
        const mover = cells.find((cell) => cell.square === selected)?.piece
        if (promotions.length > 0) {
          setPromo({
            from: selected,
            to: square,
            options: promotions,
            colour: mover?.colour ?? snapshot.turn ?? 'w',
          })
          return
        }
        sendMove(selected, square)
        return
      }
    }
    if (legal.from.has(square)) {
      select(selected === square ? null : square)
      return
    }
    select(null)
  }

  function onCellKeyDown(event: KeyboardEvent<HTMLDivElement>, cell: ChessBoardCell) {
    if (!playable) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      activate(cell.square)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      select(null)
      setPromo(null)
      return
    }
    const deltas: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -8,
      ArrowDown: 8,
    }
    const delta = deltas[event.key]
    if (delta === undefined) return
    event.preventDefault()
    const index = cells.findIndex((entry) => entry.square === cell.square)
    if (index < 0) return
    const nextIndex = index + delta
    if (nextIndex < 0 || nextIndex >= cells.length) return
    // Left/right never wraps onto the neighbouring row.
    if (Math.abs(delta) === 1 && Math.floor(nextIndex / 8) !== Math.floor(index / 8)) return
    const next = cells[nextIndex]
    if (!next) return
    setFocusSquare(next.square)
    const node = boardRef.current?.querySelector<HTMLElement>(`[data-square="${next.square}"]`)
    node?.focus()
  }

  function onDragStart(event: DragEvent<HTMLDivElement>, cell: ChessBoardCell) {
    if (!playable || !legal.from.has(cell.square)) {
      event.preventDefault()
      return
    }
    select(cell.square)
    try {
      event.dataTransfer?.setData('text/plain', cell.square)
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
    } catch {
      // Some browsers restrict dataTransfer on synthetic events; selection still works.
    }
  }

  function onDragOver(event: DragEvent<HTMLDivElement>, square: string) {
    if (!playable || !selected) return
    if (!targetsFrom(selected).has(square)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  }

  function onDrop(event: DragEvent<HTMLDivElement>, square: string) {
    if (!playable) return
    event.preventDefault()
    const source = selected ?? event.dataTransfer?.getData('text/plain') ?? null
    if (!source || source === square) return
    const promotions = targetsFrom(source).get(square)
    if (!promotions) return
    if (promotions.length > 0) {
      const mover = cells.find((cell) => cell.square === source)?.piece
      setPromo({
        from: source,
        to: square,
        options: promotions,
        colour: mover?.colour ?? snapshot.turn ?? 'w',
      })
      return
    }
    sendMove(source, square)
  }

  const targets = targetsFrom(selected)
  const defaultFocus = orientation === 'b' ? 'e7' : 'e2'
  const tabbable =
    selected ??
    (focusSquare && cells.some((c) => c.square === focusSquare) ? focusSquare : defaultFocus)
  const last = snapshot.lastMove
  // While a game is live the side in check is the side to move. A finished
  // checkmate has no side to move and its snapshot clears `check`, so the
  // mated king is found from the final move (`checkmate: true`): the loser of
  // that move is the king still standing in check.
  const finalMove =
    snapshot.moves.length > 0 ? snapshot.moves[snapshot.moves.length - 1] : undefined
  const checkedColour: ChessColour | null = snapshot.check
    ? (snapshot.turn ?? null)
    : finalMove?.checkmate
      ? finalMove.colour === 'w'
        ? 'b'
        : 'w'
      : null
  const checkSquare = checkedColour ? findKingSquare(cells, checkedColour) : null

  return (
    <div className={cn('chess-board-wrap', fixture && 'chess-board-wrap--fixture', className)}>
      <div
        ref={boardRef}
        className="chess-board"
        data-chess-board="true"
        data-orientation={orientation}
        data-phase={snapshot.phase}
        data-check={snapshot.check ? 'true' : 'false'}
        role={fixture ? undefined : 'group'}
        aria-label={fixture ? undefined : 'Chess board'}
      >
        {cells.map((cell, index) => {
          const piece = cell.piece
          const ink = inkOf(cell)
          const isLast = last !== null && (last.from === cell.square || last.to === cell.square)
          const isSelected = selected === cell.square && playable
          const target = playable && targets.has(cell.square) ? (piece ? 'capture' : 'move') : null
          const selectable = playable && legal.from.has(cell.square)
          const isCheck = checkSquare === cell.square
          const glyph = piece ? CHESS_GLYPHS[piece.type] : ''
          const leftColumn = index % 8 === 0
          const bottomRow = index >= 56
          const interactiveCell = selectable || target !== null
          const focusable = playable && cell.square === tabbable
          const label = cellLabel(cell, isSelected, target)

          const commonProps = fixture
            ? {}
            : {
                role: 'button' as const,
                tabIndex: focusable ? 0 : -1,
                'aria-label': label,
                'aria-pressed': selectable ? isSelected : undefined,
                onFocus: () => setFocusSquare(cell.square),
                onClick: () => activate(cell.square),
                onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => onCellKeyDown(event, cell),
                onDragStart: (event: DragEvent<HTMLDivElement>) => onDragStart(event, cell),
                onDragOver: (event: DragEvent<HTMLDivElement>) => onDragOver(event, cell.square),
                onDrop: (event: DragEvent<HTMLDivElement>) => onDrop(event, cell.square),
                draggable: playable && selectable ? true : undefined,
              }

          return (
            <div
              key={cell.square}
              className={cn(
                'chess-cell',
                'center',
                cell.light ? 'chess-cell--light' : 'chess-cell--dark',
                ink === 'b' ? 'chess-cell--ink-b' : 'chess-cell--ink-w',
                isLast && 'chess-cell--last',
                isSelected && 'chess-cell--selected',
                target && 'chess-cell--target',
                target === 'capture' && 'chess-cell--capture',
                selectable && 'chess-cell--movable',
                isCheck && 'chess-cell--check',
              )}
              data-square={cell.square}
              data-file={cell.file}
              data-rank={cell.rank}
              data-light={cell.light ? 'true' : 'false'}
              data-piece={piece ? `${piece.colour}${piece.type}` : undefined}
              data-piece-colour={piece?.colour}
              data-last={isLast ? 'true' : undefined}
              data-selected={isSelected ? 'true' : undefined}
              data-target={target ?? undefined}
              data-movable={selectable ? 'true' : undefined}
              data-check={isCheck ? 'true' : undefined}
              data-interactive={interactiveCell ? 'true' : undefined}
              {...commonProps}
            >
              {leftColumn ? (
                <div
                  className="chess-coord chess-coord--rank"
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 4,
                    left: 5,
                    WebkitTextStroke: 0,
                    textShadow: 'none',
                    font: '700 12px var(--font-ui)',
                    color: '#301b2299',
                  }}
                >
                  {cell.rank}
                </div>
              ) : null}
              {glyph}
              {bottomRow ? (
                <div
                  className="chess-coord chess-coord--file"
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    bottom: 3,
                    right: 4,
                    WebkitTextStroke: 0,
                    textShadow: 'none',
                    font: '700 12px var(--font-ui)',
                    color: '#422639',
                  }}
                >
                  {CHESS_FILES[cell.file]}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      {promo && playable ? (
        <div
          className="chess-promo"
          role="dialog"
          aria-modal="true"
          aria-label="Choose a promotion piece"
          data-chess-promo="true"
          data-from={promo.from}
          data-to={promo.to}
        >
          <div className="chess-promo__box">
            <small className="chess-promo__title">
              {'Promote your pawn \u2014 choose a piece'}
            </small>
            <div className="chess-promo__options">
              {promo.options.map((choice, index) => (
                <button
                  key={choice}
                  type="button"
                  className={cn(
                    'chess-promo__btn',
                    promo.colour === 'w' ? 'chess-promo__btn--w' : 'chess-promo__btn--b',
                  )}
                  data-promotion={choice}
                  aria-label={`${CHESS_PROMOTION_NAMES[choice]} (promote to ${CHESS_PROMOTION_NAMES[choice].toLowerCase()})`}
                  autoFocus={index === 0}
                  onClick={() => sendMove(promo.from, promo.to, choice)}
                >
                  <span aria-hidden="true">{CHESS_GLYPHS[choice]}</span>
                  <small>{CHESS_PROMOTION_NAMES[choice]}</small>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn ghost sm chess-promo__cancel"
              onClick={() => {
                setPromo(null)
                select(null)
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {children}
    </div>
  )
}

function findKingSquare(cells: readonly ChessBoardCell[], colour: ChessColour): string | null {
  const king = cells.find((cell) => cell.piece?.type === 'k' && cell.piece.colour === colour)
  return king?.square ?? null
}

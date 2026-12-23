'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChessColour, ChessPromotion, GameActionBody, GameView } from '@getconnected/contracts'
import { LudoBoard } from '@/components/ludo/LudoBoard'
import { ChessBoard } from '@/components/chess/ChessBoard'
import { RotateGlyph } from '@/components/chess/ChessParts'
import { chessLegalMoves, chessMoveAction, readChessSnapshot } from '@/lib/chess'
import { describeGameAction, seatLabel } from '@/lib/game-format'
import {
  disposeGameEngine,
  loadGameEngine,
  type GameEngineHandle,
  type GameEngineModule,
} from '@/lib/game-engines'
import { ludoLegalTokens, ludoMoveAction, readLudoSnapshot } from '@/lib/ludo'

/**
 * The board area of an active game (Phase 17, P17.05).
 *
 * The real engines are lazy: `loadGameEngine(gameType)` resolves the
 * dynamically imported Babylon.js (Ludo, Phase 18) or Three.js (Chess, Phase
 * 19) module only when a board is actually on screen, mounts it into the
 * host element and hands back one dispose handle. Unmounting the board, the
 * game id changing or the engine reporting itself unavailable runs the same
 * shared dispose path exactly once.
 *
 * While no engine is registered (Phase 17) - or when WebGL is missing, the
 * chunk fails to load or reduced data is preferred - the accessible text
 * board renders instead. It shows the real public snapshot and the real
 * legal intentions from the server; nothing about the game is simulated
 * here. Clients only ever send intentions (`onIntent`).
 */

/** Button text for one legal intention; Ludo tokens are numbered 1-4 like the board route. */
function legalActionLabel(view: GameView, action: GameActionBody): string {
  if (view.gameType === 'LUDO' && action.type === 'MOVE' && typeof action.token === 'number') {
    return `Move (Token ${action.token + 1})`
  }
  return describeGameAction(action)
}

export function GameActionPad({
  view,
  onIntent,
  busy,
}: {
  view: GameView
  onIntent: (action: GameActionBody) => void
  busy: boolean
}) {
  if (view.phase !== 'active' || view.legalActions.length === 0) return null
  return (
    <div className="game-actions" role="group" aria-label="Your moves">
      {view.legalActions.map((action) => (
        <button
          key={JSON.stringify(action)}
          type="button"
          className="btn main game-actions__btn"
          disabled={busy}
          onClick={() => onIntent(action)}
        >
          {legalActionLabel(view, action)}
        </button>
      ))}
    </div>
  )
}

interface RaceSnapshot {
  readonly progress: readonly number[]
  readonly target: number
  readonly turnSeat: number | null
  readonly moves: number
}

/** Recognises the deterministic test-race snapshot (Phase 17 only). */
function readRaceSnapshot(snapshot: Record<string, unknown> | null): RaceSnapshot | null {
  if (!snapshot) return null
  const progress = snapshot.progress
  const target = snapshot.target
  if (!Array.isArray(progress) || typeof target !== 'number' || target <= 0) return null
  if (progress.some((value) => typeof value !== 'number')) return null
  return {
    progress: progress as readonly number[],
    target,
    turnSeat: typeof snapshot.turnSeat === 'number' ? snapshot.turnSeat : null,
    moves: typeof snapshot.moves === 'number' ? snapshot.moves : 0,
  }
}

function primitiveSummary(snapshot: Record<string, unknown> | null): Array<[string, string]> {
  if (!snapshot) return []
  const rows: Array<[string, string]> = []
  for (const [key, value] of Object.entries(snapshot)) {
    if (key === 'variant' || key === 'lastCue' || key === 'lastAction' || key === 'lastMove')
      continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      rows.push([key, String(value)])
    }
  }
  return rows.slice(0, 12)
}

/** Accessible text board: the real snapshot as readable lanes or key/value rows. */
export function GameTextBoard({ view }: { view: GameView }) {
  const race = readRaceSnapshot(view.snapshot)
  if (race) {
    return (
      <div className="game-textboard" data-board="text">
        <ol className="game-textboard__lanes" aria-label="Progress">
          {race.progress.map((value, seat) => {
            const name = seatLabel(view, seat)
            const percent = Math.min(100, Math.round((value / race.target) * 100))
            return (
              <li
                key={seat}
                className="game-textboard__lane"
                data-seat={seat}
                data-turn={race.turnSeat === seat ? 'true' : undefined}
              >
                <span className="game-textboard__name">{name}</span>
                <span
                  className="game-textboard__track"
                  role="progressbar"
                  aria-label={`${name} progress`}
                  aria-valuemin={0}
                  aria-valuemax={race.target}
                  aria-valuenow={value}
                >
                  <span className="game-textboard__fill" style={{ width: `${percent}%` }} />
                </span>
                <b className="game-textboard__score">
                  {value}/{race.target}
                </b>
              </li>
            )
          })}
        </ol>
        <small className="game-textboard__meta">
          {race.moves === 1 ? '1 move played' : `${race.moves} moves played`}
        </small>
      </div>
    )
  }
  const rows = primitiveSummary(view.snapshot)
  if (rows.length === 0) {
    return (
      <p className="mut game-textboard__empty" role="status">
        Waiting for the first move.
      </p>
    )
  }
  return (
    <dl className="game-textboard__rows" data-board="text">
      {rows.map(([key, value]) => (
        <div key={key} className="game-textboard__row">
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function GameBoard({
  view,
  onIntent,
  busy,
}: {
  view: GameView
  onIntent: (action: GameActionBody) => void
  busy: boolean
}) {
  const gameType = view.gameType
  const gameId = view.gameId
  const phase = view.phase
  const selfSeat = view.selfSeat
  const snapshot = view.snapshot

  const hostRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<GameEngineHandle | null>(null)
  const moduleRef = useRef<GameEngineModule | null>(null)
  const onIntentRef = useRef(onIntent)
  onIntentRef.current = onIntent
  const selfSeatRef = useRef(selfSeat)
  selfSeatRef.current = selfSeat
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const [engineOn, setEngineOn] = useState(false)

  // Real Ludo (Phase 18): the in-room stage shows the approved DOM board from
  // the authoritative snapshot (interactive tokens, no Babylon chunk); the
  // animated orthographic layer lives on the dedicated board screen
  // (`/room/:id/ludo`), so the room stage never pulls in or duplicates it.
  const ludoSnapshot = gameType === 'LUDO' ? readLudoSnapshot(snapshot) : null
  const ludoBoard = phase === 'active' && ludoSnapshot !== null

  // Real Chess (Phase 19): the approved flat DOM board straight from the
  // authoritative FEN with legal highlights from `legalActions`. The board is
  // the whole in-room play surface; the lightweight Three.js move layer mounts
  // on the dedicated board screen (`/room/:id/chess`), so the room stage never
  // loads either engine chunk for a live game.
  const chessSnapshot = gameType === 'CHESS' ? readChessSnapshot(snapshot) : null
  const chessBoard = phase === 'active' && chessSnapshot !== null
  const chessLegal = useMemo(() => (chessBoard ? chessLegalMoves(view) : null), [chessBoard, view])
  const [flipped, setFlipped] = useState(false)
  useEffect(() => setFlipped(false), [gameId])
  const baseOrientation: ChessColour = selfSeat === 1 ? 'b' : 'w'
  const chessOrientation: ChessColour = flipped
    ? baseOrientation === 'w'
      ? 'b'
      : 'w'
    : baseOrientation
  const onChessMove = useCallback(
    (from: string, to: string, promotion?: ChessPromotion) => {
      onIntent(chessMoveAction(from, to, promotion ?? null))
    },
    [onIntent],
  )

  // Lazy engine mount: one attempt per (game type, game id, phase). The chunk
  // is only requested while a board is visible; there is no import at module
  // load, so the landing page never downloads either engine.
  useEffect(() => {
    if (!gameType || !gameId || phase !== 'active' || ludoBoard || chessBoard) {
      setEngineOn(false)
      return
    }
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    void loadGameEngine(gameType).then(async (engine) => {
      if (cancelled || !engine) return
      try {
        const handle = await engine.mount(host, {
          gameType,
          gameId,
          seat: selfSeatRef.current,
          reducedMotion,
          onIntent: (action) => onIntentRef.current(action),
          onUnavailable: () => {
            if (!cancelled) setEngineOn(false)
          },
        })
        if (cancelled) {
          disposeGameEngine(handle)
          return
        }
        engineRef.current = handle
        moduleRef.current = engine
        setEngineOn(true)
        const latest = snapshotRef.current
        if (latest) engine.update?.(latest)
      } catch {
        if (!cancelled) setEngineOn(false)
      }
    })
    return () => {
      cancelled = true
      disposeGameEngine(engineRef.current)
      engineRef.current = null
      moduleRef.current = null
      setEngineOn(false)
    }
  }, [gameType, gameId, phase, ludoBoard, chessBoard])

  // New snapshots are pushed into the mounted scene without remounting it.
  useEffect(() => {
    if (!engineOn) return
    if (snapshotRef.current) moduleRef.current?.update?.(snapshotRef.current)
  }, [snapshot, engineOn])

  if (chessBoard && chessSnapshot && chessLegal) {
    const drawActions = view.legalActions.filter((action) => action.type !== 'MOVE')
    const canPlay = selfSeat !== null && !busy && chessSnapshot.phase === 'playing'
    return (
      <div className="game-board game-board--chess" data-game-board="CHESS" data-engine="dom">
        <div className="game-board__chess" data-chess-room-board="true">
          <ChessBoard
            snapshot={chessSnapshot}
            legal={chessLegal}
            interactive={canPlay}
            orientation={chessOrientation}
            busy={busy}
            moveKey={view.version}
            onMove={onChessMove}
          />
        </div>
        <div className="game-actions game-actions--chess">
          <button
            type="button"
            className="btn ghost sm game-rotate"
            data-chess-flip="true"
            aria-pressed={flipped}
            onClick={() => setFlipped((value) => !value)}
          >
            <RotateGlyph />
            Rotate board
          </button>
          {drawActions.map((action) => (
            <button
              key={JSON.stringify(action)}
              type="button"
              className="btn ghost sm game-actions__btn"
              data-chess-draw-action={action.type}
              disabled={busy}
              onClick={() => onIntent(action)}
            >
              {describeGameAction(action)}
            </button>
          ))}
          <GameActionPad view={{ ...view, legalActions: [] }} onIntent={onIntent} busy={busy} />
        </div>
      </div>
    )
  }

  if (ludoBoard && ludoSnapshot) {
    return (
      <div className="game-board game-board--ludo" data-game-board="LUDO" data-engine="dom">
        <div className="game-board__ludo" data-ludo-room-board="true">
          <LudoBoard
            snapshot={ludoSnapshot}
            unit={30}
            legalTokens={ludoLegalTokens(view)}
            selfSeat={selfSeat}
            onMove={(token) => onIntent(ludoMoveAction(token))}
            busy={busy}
          />
        </div>
        <GameActionPad view={view} onIntent={onIntent} busy={busy} />
      </div>
    )
  }

  return (
    <div
      className="game-board"
      data-game-board={gameType ?? 'none'}
      data-engine={engineOn ? 'live' : 'text'}
    >
      <div
        ref={hostRef}
        className={engineOn ? 'game-board__engine' : 'game-board__engine game-board__engine--idle'}
        aria-hidden={engineOn ? undefined : true}
      />
      {phase === 'active' && !engineOn ? <GameTextBoard view={view} /> : null}
      <GameActionPad view={view} onIntent={onIntent} busy={busy} />
    </div>
  )
}

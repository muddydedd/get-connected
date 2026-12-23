import {
  GAME_LABELS,
  LUDO_BASE,
  LUDO_COLOURS,
  LUDO_HOME_PROGRESS,
  LUDO_TOKENS_PER_SEAT,
  ludoCellOf,
  type GameActionBody,
  type GameView,
  type LudoColour,
} from '@getconnected/contracts'

/**
 * Client-side reading of the authoritative Ludo snapshot (Phase 18, P18.04).
 *
 * Nothing here decides a rule: the server adapter owns the board state,
 * legality and the die. These helpers only translate the public snapshot into
 * what the approved board draws (cells, tokens, turn cues) and what the
 * keyboard/accessible controls announce. The shared geometry (route, starts,
 * home lanes, safe cells) comes from `@getconnected/contracts` so the server
 * and the board can never disagree about where a cell is.
 */

export type LudoBoardColour = LudoColour
export type LudoSnapshotPhase = 'awaiting_roll' | 'awaiting_move' | 'finished' | 'waiting'

export interface LudoLastMoveEcho {
  readonly type: 'MOVE' | 'ROLL'
  readonly seat: number
  readonly token?: number
  readonly from?: number
  readonly to?: number
  readonly captured?: boolean
  readonly capturedSeats?: readonly number[]
  readonly capturedTokens?: readonly number[]
  readonly die?: number
  readonly forfeited?: boolean
  readonly endedTurn?: boolean
  readonly ranked?: boolean
  readonly extraRoll?: boolean
}

export interface LudoSnapshot {
  readonly variant: 'ludo'
  readonly seats: number
  readonly colours: readonly LudoColour[]
  /** `tokens[seat][token]`: -1 base, 0..50 track, 51..55 lane, 56 home. */
  readonly tokens: readonly (readonly number[])[]
  readonly turnSeat: number | null
  readonly phase: 'awaiting_roll' | 'awaiting_move' | 'finished'
  readonly die: number | null
  readonly sixStreak: number
  readonly ranked: readonly number[]
  readonly moveCount: number
  readonly rollCount: number
  readonly lastAction: LudoLastMoveEcho | null
}

/** Colours of the approved board art (before the board's own saturation). */
export const LUDO_BOARD_HEX: Readonly<Record<LudoColour, string>> = {
  red: '#f73f57',
  green: '#22be8d',
  blue: '#4589ee',
  yellow: '#ffb52e',
}

/**
 * Muted seat-label swatches (reference 11): one per board colour, readable
 * without relying on colour alone because the seat name always sits beside it.
 */
export const LUDO_SEAT_HEX: Readonly<Record<LudoColour, string>> = {
  red: '#bd666c',
  green: '#5caa97',
  blue: '#688ac6',
  yellow: '#ddae5e',
}

const COLOUR_NAMES: Readonly<Record<LudoColour, string>> = {
  red: 'Red',
  green: 'Green',
  blue: 'Blue',
  yellow: 'Yellow',
}

export function ludoColourName(colour: LudoColour): string {
  return COLOUR_NAMES[colour]
}

function isColour(value: unknown): value is LudoColour {
  return typeof value === 'string' && (LUDO_COLOURS as readonly string[]).includes(value)
}

function integerArray(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null
  if (value.some((entry) => typeof entry !== 'number' || !Number.isInteger(entry))) return null
  return value as number[]
}

function readLastAction(value: unknown): LudoLastMoveEcho | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if ((raw.type !== 'ROLL' && raw.type !== 'MOVE') || typeof raw.seat !== 'number') return null
  const action: Record<string, unknown> = { type: raw.type, seat: raw.seat }
  for (const key of ['token', 'from', 'to', 'die'] as const) {
    if (typeof raw[key] === 'number') action[key] = raw[key]
  }
  for (const key of ['captured', 'forfeited', 'endedTurn', 'ranked', 'extraRoll'] as const) {
    if (typeof raw[key] === 'boolean') action[key] = raw[key]
  }
  if (Array.isArray(raw.capturedSeats)) action.capturedSeats = integerArray(raw.capturedSeats) ?? []
  if (Array.isArray(raw.capturedTokens)) {
    action.capturedTokens = integerArray(raw.capturedTokens) ?? []
  }
  return action as unknown as LudoLastMoveEcho
}

/** Reads and validates the Ludo public snapshot; null for any other shape. */
export function readLudoSnapshot(snapshot: Record<string, unknown> | null): LudoSnapshot | null {
  if (!snapshot || snapshot.variant !== 'ludo') return null
  const seats = snapshot.seats
  if (seats !== 2 && seats !== 4) return null
  const coloursRaw = snapshot.colours
  if (!Array.isArray(coloursRaw) || coloursRaw.length !== seats) return null
  if (!coloursRaw.every(isColour)) return null
  const tokensRaw = snapshot.tokens
  if (!Array.isArray(tokensRaw) || tokensRaw.length !== seats) return null
  const tokens: number[][] = []
  for (const row of tokensRaw) {
    const parsed = integerArray(row)
    if (!parsed || parsed.length !== LUDO_TOKENS_PER_SEAT) return null
    if (parsed.some((position) => position < LUDO_BASE || position > LUDO_HOME_PROGRESS))
      return null
    tokens.push(parsed)
  }
  const phaseRaw = snapshot.phase
  if (phaseRaw !== 'awaiting_roll' && phaseRaw !== 'awaiting_move' && phaseRaw !== 'finished') {
    return null
  }
  const die =
    typeof snapshot.die === 'number' && snapshot.die >= 1 && snapshot.die <= 6 ? snapshot.die : null
  const turnSeat =
    typeof snapshot.turnSeat === 'number' && snapshot.turnSeat >= 0 && snapshot.turnSeat < seats
      ? snapshot.turnSeat
      : null
  const ranked = integerArray(snapshot.ranked) ?? []
  return {
    variant: 'ludo',
    seats,
    colours: coloursRaw as LudoColour[],
    tokens,
    turnSeat,
    phase: phaseRaw,
    die: phaseRaw === 'awaiting_move' ? die : null,
    sixStreak: typeof snapshot.sixStreak === 'number' ? snapshot.sixStreak : 0,
    ranked,
    moveCount: typeof snapshot.moveCount === 'number' ? snapshot.moveCount : 0,
    rollCount: typeof snapshot.rollCount === 'number' ? snapshot.rollCount : 0,
    lastAction: readLastAction(snapshot.lastAction),
  }
}

/** A cell the board can light up as a legal destination for one token. */
export interface LudoMoveHint {
  readonly token: number
  readonly label: string
  /** Board cell [row, column] the token will occupy after the move (for cues). */
  readonly toCell: readonly [number, number] | null
}

function positionOf(tokens: readonly number[], token: number): number {
  return tokens[token] ?? LUDO_BASE
}

function isTokenLegal(legal: readonly number[], token: number): boolean {
  return legal.includes(token)
}

/**
 * Legal token moves for the viewer, taken only from the server's
 * `legalActions` (the adapter lists `{ type: 'MOVE', token }` for the seat
 * whose turn it is). Never computed on the client.
 */
export function ludoLegalTokens(view: GameView | null): number[] {
  if (!view || view.phase !== 'active') return []
  const tokens: number[] = []
  for (const action of view.legalActions) {
    if (action.type === 'MOVE' && typeof action.token === 'number') {
      if (
        Number.isInteger(action.token) &&
        action.token >= 0 &&
        action.token < LUDO_TOKENS_PER_SEAT
      ) {
        tokens.push(action.token)
      }
    }
  }
  return tokens.sort((a, b) => a - b)
}

/** True when the server offered the ROLL intention to this viewer right now. */
export function ludoCanRoll(view: GameView | null): boolean {
  if (!view || view.phase !== 'active') return false
  return view.legalActions.some((action) => action.type === 'ROLL')
}

export function ludoRollAction(): GameActionBody {
  return { type: 'ROLL' }
}

export function ludoMoveAction(token: number): GameActionBody {
  return { type: 'MOVE', token }
}

/**
 * Accessible description of what moving `token` would do, derived from the
 * public snapshot (die + positions). Used only for button labels and the live
 * region; the server still validates the move.
 */
export function ludoMoveHint(snapshot: LudoSnapshot, seat: number, token: number): LudoMoveHint {
  const colour = snapshot.colours[seat] ?? 'red'
  const row = snapshot.tokens[seat] ?? []
  const from = positionOf(row, token)
  const die = snapshot.die ?? 0
  const tokenNo = token + 1
  if (from === LUDO_BASE) {
    return {
      token,
      label: `Token ${tokenNo}: bring a token into play on the ${ludoColourName(colour)} start`,
      toCell: ludoCellOf(colour, 0),
    }
  }
  const to = Math.min(LUDO_HOME_PROGRESS, from + die)
  const where =
    to === LUDO_HOME_PROGRESS
      ? 'home'
      : to > 50
        ? `home lane, ${to - 50} of 5`
        : `${to} of 50 track steps`
  return {
    token,
    label: `Token ${tokenNo}: move ${die} from step ${from} to ${where}`,
    toCell: ludoCellOf(colour, to),
  }
}

function seatName(view: Pick<GameView, 'seats' | 'selfSeat'>, seat: number): string {
  if (view.selfSeat === seat) return 'you'
  const found = view.seats.find((entry) => entry.seat === seat)
  return found?.member.nickname ?? `Seat ${seat + 1}`
}

/** Screen-reader / status sentence for the turn holder or the waiting seats. */
export function ludoTurnText(view: GameView, snapshot: LudoSnapshot): string {
  if (snapshot.phase === 'finished' || snapshot.turnSeat === null) return 'Game over'
  const own = view.selfSeat === snapshot.turnSeat
  const name = seatName(view, snapshot.turnSeat)
  if (snapshot.phase === 'awaiting_roll') {
    if (runJustForfeited(snapshot)) {
      // The turn has already moved on, so name the seat that rolled the six.
      const last = snapshot.lastAction
      const rollerSeat = last && last.type === 'ROLL' ? last.seat : snapshot.turnSeat
      const rollerOwn = view.selfSeat === rollerSeat
      const rollerName = seatName(view, rollerSeat)
      return rollerOwn
        ? 'Third six in a row: the roll is forfeited and your turn ends.'
        : `${rollerName} rolled a third six; the turn passes.`
    }
    return own ? 'Your turn. Roll the dice.' : `Waiting for ${name} to roll\u2026`
  }
  const die = snapshot.die ?? 0
  return own
    ? `You rolled ${die}. Choose a token to move.`
    : `${name} rolled ${die} and is choosing a token.`
}

/** True when the latest action was a forfeited third six. */
export function runJustForfeited(snapshot: LudoSnapshot): boolean {
  const last = snapshot.lastAction
  return last !== null && last.type === 'ROLL' && last.forfeited === true
}

/** Short label of the latest action for the live region under the board. */
export function ludoLastActionText(view: GameView, snapshot: LudoSnapshot): string | null {
  const last = snapshot.lastAction
  if (!last) return null
  const name = seatName(view, last.seat)
  if (last.type === 'ROLL') {
    if (last.forfeited) return `${name} rolled a third six and forfeited the roll.`
    if (last.endedTurn) return `${name} rolled ${last.die ?? '?'} with no legal move.`
    if (last.die === 6) return `${name} rolled a 6.`
    return `${name} rolled ${last.die ?? '?'}.`
  }
  const tokenNo = typeof last.token === 'number' ? last.token + 1 : 0
  const captured = last.captured === true
  const to = last.to ?? 0
  const home = to === LUDO_HOME_PROGRESS ? ' and reached home' : ''
  const ranked = last.ranked === true ? `${name} finished all four tokens` : null
  if (ranked) return `${ranked}.`
  const base = `${name} moved token ${tokenNo}${home}${captured ? ' and captured a rival token' : ''}.`
  return last.extraRoll === true ? `${base} Extra roll.` : base
}

/** Tokens sitting on one board cell, in seat then token order. */
export interface LudoCellOccupant {
  readonly seat: number
  readonly token: number
  readonly colour: LudoColour
  readonly position: number
}

/**
 * Occupants of every board cell for rendering and assertions. Finished
 * tokens (progress 56) are not on the track: they sit in their base slot.
 */
export function ludoCellOccupants(snapshot: LudoSnapshot): Map<string, LudoCellOccupant[]> {
  const map = new Map<string, LudoCellOccupant[]>()
  snapshot.tokens.forEach((row, seat) => {
    const colour = snapshot.colours[seat]
    if (!colour) return
    row.forEach((position, token) => {
      if (position < 0 || position >= LUDO_HOME_PROGRESS) return
      const cell = ludoCellOf(colour, position)
      if (!cell) return
      const key = `${cell[0]}:${cell[1]}`
      const list = map.get(key)
      const occupant: LudoCellOccupant = { seat, token, colour, position }
      if (list) list.push(occupant)
      else map.set(key, [occupant])
    })
  })
  return map
}

/** Whether a token is drawn inside a base slot (in base or already home). */
export function ludoIsInBaseSlot(position: number): boolean {
  return position === LUDO_BASE || position >= LUDO_HOME_PROGRESS
}

export function ludoGameTitle(): string {
  return GAME_LABELS.LUDO
}

/** "Squad  /  4 players" / "Duo  /  2 players" (reference 11 spacing). */
export function ludoRoomLine(roomType: 'duo' | 'squad'): string {
  return `${roomType === 'squad' ? 'Squad' : 'Duo'}  /  ${roomType === 'squad' ? '4' : '2'} players`
}

/** The hint sentence under the title (resting copy from reference 11). */
export function ludoHintCopy(snapshot: LudoSnapshot | null, roomType: 'duo' | 'squad'): string {
  if (!snapshot) return 'Roll a six to bring a new token into play.'
  if (snapshot.phase === 'finished') return 'Every token is home. The table is ranked.'
  if (snapshot.phase === 'awaiting_move' && snapshot.die !== null) {
    if (snapshot.die === 6 && snapshot.tokens[snapshot.turnSeat ?? 0]?.includes(LUDO_BASE)) {
      return 'Six rolled: bring a token into play or move a token six steps.'
    }
    return `Rolled ${snapshot.die}. Pick a token to move it ${snapshot.die === 1 ? 'one step' : `${snapshot.die} steps`}.`
  }
  if (snapshot.sixStreak >= 2) return 'One more six in a row would forfeit the roll.'
  // Resting copy from screen 11, the same sentence the Duo and Squad boards use.
  void roomType
  return 'Roll a six to bring a new token into play.'
}

export { isTokenLegal, positionOf }

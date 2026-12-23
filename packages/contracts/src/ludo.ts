/**
 * Shared Ludo board geometry (Phase 18, P18.01).
 *
 * Pure data - no rules and no randomness - so the server adapter and the web
 * board (including the Babylon.js layer) map tokens onto the same 15x15 grid.
 * The written rule set and the full coordinate table live in `docs/LUDO.md`.
 *
 * The board is a 15x15 grid ([row, column], 1-indexed). The shared track has
 * 52 cells walked clockwise; each colour has its own start offset and a
 * private five-cell home lane followed by the single finish cell [8, 8].
 *
 * Token positions (relative progress):
 *   -1      in the home base
 *   0       on the seat's start cell
 *   1..50   on the shared track (absolute offset = (start + position) mod 52)
 *   51..55  in the home lane
 *   56      home (finished)
 */

export const LUDO_VARIANT = 'ludo'
export const LUDO_TRACK_LENGTH = 52
export const LUDO_TOKENS_PER_SEAT = 4
export const LUDO_LAST_TRACK_PROGRESS = 50
export const LUDO_FIRST_HOME_LANE_PROGRESS = 51
export const LUDO_HOME_PROGRESS = 56
export const LUDO_BASE = -1

export const LUDO_COLOURS = ['red', 'green', 'blue', 'yellow'] as const
export type LudoColour = (typeof LUDO_COLOURS)[number]

/** Duo seats play opposite colours: red and blue. */
export const LUDO_DUO_COLOURS: readonly LudoColour[] = ['red', 'blue']

export const LUDO_START_OFFSETS: Readonly<Record<LudoColour, number>> = {
  red: 0,
  green: 13,
  blue: 26,
  yellow: 39,
}

/** The four coloured starts and the four marked stars. */
export const LUDO_SAFE_OFFSETS: readonly number[] = [0, 8, 13, 21, 26, 34, 39, 47]

/** The 52-cell clockwise shared track as [row, column] (1-indexed). */
export const LUDO_ROUTE: readonly (readonly [number, number])[] = [
  [7, 2],
  [7, 3],
  [7, 4],
  [7, 5],
  [7, 6],
  [6, 7],
  [5, 7],
  [4, 7],
  [3, 7],
  [2, 7],
  [1, 7],
  [1, 8],
  [1, 9],
  [2, 9],
  [3, 9],
  [4, 9],
  [5, 9],
  [6, 9],
  [7, 10],
  [7, 11],
  [7, 12],
  [7, 13],
  [7, 14],
  [7, 15],
  [8, 15],
  [9, 15],
  [9, 14],
  [9, 13],
  [9, 12],
  [9, 11],
  [9, 10],
  [10, 9],
  [11, 9],
  [12, 9],
  [13, 9],
  [14, 9],
  [15, 9],
  [15, 8],
  [15, 7],
  [14, 7],
  [13, 7],
  [12, 7],
  [11, 7],
  [10, 7],
  [9, 6],
  [9, 5],
  [9, 4],
  [9, 3],
  [9, 2],
  [9, 1],
  [8, 1],
  [7, 1],
]

/** Home-lane cells [progress 51..55] as [row, column] (1-indexed). */
export const LUDO_HOME_LANES: Readonly<Record<LudoColour, readonly (readonly [number, number])[]>> =
  {
    red: [
      [8, 2],
      [8, 3],
      [8, 4],
      [8, 5],
      [8, 6],
    ],
    green: [
      [2, 8],
      [3, 8],
      [4, 8],
      [5, 8],
      [6, 8],
    ],
    blue: [
      [8, 14],
      [8, 13],
      [8, 12],
      [8, 11],
      [8, 10],
    ],
    yellow: [
      [14, 8],
      [13, 8],
      [12, 8],
      [11, 8],
      [10, 8],
    ],
  }

/** Finish cell shared by every colour. */
export const LUDO_FINISH_CELL: readonly [number, number] = [8, 8]

export function ludoColoursForSeats(seats: number): readonly LudoColour[] {
  if (seats === 2) return LUDO_DUO_COLOURS
  if (seats === 4) return LUDO_COLOURS
  throw new Error(`Ludo seats 2 or 4 players, not ${seats}`)
}

export function ludoStartOffset(colour: LudoColour): number {
  return LUDO_START_OFFSETS[colour]
}

export function isLudoSafeOffset(offset: number): boolean {
  return LUDO_SAFE_OFFSETS.includes(offset)
}

/** Absolute track offset for relative progress 0..50, or null off the track. */
export function ludoTrackOffset(startOffset: number, progress: number): number | null {
  if (!Number.isInteger(progress) || progress < 0 || progress > LUDO_LAST_TRACK_PROGRESS) {
    return null
  }
  return (startOffset + progress) % LUDO_TRACK_LENGTH
}

/** Cell [row, column] for a token position, or null for base. */
export function ludoCellOf(colour: LudoColour, position: number): readonly [number, number] | null {
  if (position < 0 || position > LUDO_HOME_PROGRESS) return null
  if (position <= LUDO_LAST_TRACK_PROGRESS) {
    return LUDO_ROUTE[(LUDO_START_OFFSETS[colour] + position) % LUDO_TRACK_LENGTH] ?? null
  }
  if (position < LUDO_HOME_PROGRESS) {
    return LUDO_HOME_LANES[colour][position - LUDO_FIRST_HOME_LANE_PROGRESS] ?? null
  }
  return LUDO_FINISH_CELL
}

/** Top-left cell [row, column] of each 6x6 corner base. */
export const LUDO_BASE_ORIGINS: Readonly<Record<LudoColour, readonly [number, number]>> = {
  red: [1, 1],
  green: [1, 10],
  blue: [10, 10],
  yellow: [10, 1],
}

/**
 * The four base slots as offsets (in cells) from the base's top-left corner.
 * Each 48px slot sits centred inside its 80px cell of the inner 2x2 grid
 * (22px padding, 24px gap): 22 + 40 = 62px into a 228px base -> 1.63 cells,
 * which is 1.1316 cells from the origin cell centre.
 */
export const LUDO_BASE_SLOT_OFFSETS: readonly (readonly [number, number])[] = [
  [1.1316, 1.1316],
  [1.1316, 3.8684],
  [3.8684, 1.1316],
  [3.8684, 3.8684],
]

/**
 * Centre of a token's base slot in board cell coordinates, where the centre
 * of cell [row, column] is exactly [row, column] (1-indexed, so pixel
 * position = (coordinate - 0.5) * 38).
 */
export function ludoBaseSlotCentre(colour: LudoColour, token: number): readonly [number, number] {
  const origin = LUDO_BASE_ORIGINS[colour]
  const slot = LUDO_BASE_SLOT_OFFSETS[token] ?? LUDO_BASE_SLOT_OFFSETS[0] ?? [1, 1]
  return [origin[0] + slot[0], origin[1] + slot[1]]
}

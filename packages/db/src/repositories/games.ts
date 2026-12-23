import {
  buildPage,
  decodeCursor,
  encodeCursor,
  paginationQuerySchema,
  type Page,
  type PaginationQuery,
} from '@getconnected/contracts'
import type { PrismaClient } from '../generated/prisma/client.js'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Db } from './accounts.js'

/**
 * Game settlement repository (P02.01, P02.02). Only finished games are
 * durable: the live board/turn state is ephemeral and the settled outcome is
 * written exactly once per live game key (unique game_results.game_type +
 * game_key). Guest seats have userId = NULL and contribute only to anonymous
 * aggregate counts.
 */

export type GameType = 'LUDO' | 'CHESS'
export type GameOutcome = 'WIN' | 'LOSS' | 'DRAW'

export interface GameSeatInput {
  userId: string | null
  seat: number
  outcome: GameOutcome
  rank?: number | null
}

export interface SettleGameInput {
  gameType: GameType
  gameKey: string
  conversationRef?: string | null
  startedAt?: Date | null
  endedAt: Date
  players: GameSeatInput[]
}

export async function settleGame(
  prisma: PrismaClient,
  input: SettleGameInput,
): Promise<{ publicRef: string; playerCount: number }> {
  const gameKey = input.gameKey.trim()
  if (gameKey.length < 1 || gameKey.length > 64)
    throw new DbError('CHECK_VIOLATION', 'Game key must be 1-64 characters')

  const allowedPlayers = input.gameType === 'CHESS' ? [2] : [2, 4]
  const playerCount = input.players.length
  if (!allowedPlayers.includes(playerCount))
    throw new DbError(
      'CHECK_VIOLATION',
      `A ${input.gameType} game settles with ${allowedPlayers.join(' or ')} players`,
    )

  const seats = new Set(input.players.map((player) => player.seat))
  if (
    seats.size !== playerCount ||
    input.players.some((player) => player.seat < 0 || player.seat > 3)
  )
    throw new DbError('CHECK_VIOLATION', 'Each player needs a distinct seat between 0 and 3')

  const memberIds = input.players
    .map((player) => player.userId)
    .filter((id): id is string => id !== null)
  if (new Set(memberIds).size !== memberIds.length)
    throw new DbError('CHECK_VIOLATION', 'A member can occupy only one seat')
  if (input.startedAt && input.endedAt.getTime() < input.startedAt.getTime())
    throw new DbError('CHECK_VIOLATION', 'A game cannot end before it starts')

  try {
    return await prisma.$transaction(async (tx) => {
      const result = await tx.gameResult.create({
        data: {
          gameType: input.gameType,
          gameKey,
          playerCount,
          conversationRef: input.conversationRef ?? null,
          startedAt: input.startedAt ?? null,
          endedAt: input.endedAt,
          participants: {
            create: input.players.map((player) => ({
              userId: player.userId,
              seat: player.seat,
              outcome: player.outcome,
              rank: player.rank ?? null,
            })),
          },
        },
        select: { id: true, publicRef: true },
      })

      const memberRows = input.players.filter(
        (player): player is GameSeatInput & { userId: string } => player.userId !== null,
      )
      if (memberRows.length > 0) {
        await tx.matchHistory.createMany({
          data: memberRows.map((player) => ({
            userId: player.userId,
            gameResultId: result.id,
            gameType: input.gameType,
            outcome: player.outcome,
            playerCount,
            playedAt: input.endedAt,
          })),
        })
      }
      return { publicRef: result.publicRef, playerCount }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export interface MatchHistoryView {
  id: string
  gameType: GameType
  outcome: GameOutcome
  playerCount: number
  playedAt: string
  gameResultPublicRef: string
}

/** Newest-first keyset pagination of one member's settled games. */
export async function listMatchHistory(
  prisma: Db,
  userId: string,
  query: Partial<PaginationQuery> = {},
): Promise<Page<MatchHistoryView>> {
  const { limit, cursor } = paginationQuerySchema.parse(query)
  let cursorFilter: Record<string, unknown> = {}
  if (cursor) {
    const decoded = decodeCursor(cursor)
    if (!decoded || decoded.key.length !== 2)
      throw new DbError('CONFLICT', 'Invalid pagination cursor')
    const [playedAtIso, id] = decoded.key as [string, string]
    const playedAt = new Date(playedAtIso)
    if (Number.isNaN(playedAt.getTime())) throw new DbError('CONFLICT', 'Invalid pagination cursor')
    cursorFilter = { OR: [{ playedAt: { lt: playedAt } }, { playedAt, id: { lt: id } }] }
  }

  const rows = await prisma.matchHistory.findMany({
    where: { AND: [{ userId }, cursorFilter] },
    orderBy: [{ playedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: {
      id: true,
      gameType: true,
      outcome: true,
      playerCount: true,
      playedAt: true,
      gameResult: { select: { publicRef: true } },
    },
  })

  const page = buildPage(rows, limit, (row) =>
    encodeCursor([row.playedAt.toISOString(), row.id], 'desc'),
  )
  return {
    items: page.items.map((row) => ({
      id: row.id,
      gameType: row.gameType,
      outcome: row.outcome,
      playerCount: row.playerCount,
      playedAt: row.playedAt.toISOString(),
      gameResultPublicRef: row.gameResult.publicRef,
    })),
    nextCursor: page.nextCursor,
  }
}

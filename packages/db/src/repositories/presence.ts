import type { PrismaClient } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Presence scoping repository (Phase 11: P11.03).
 *
 * Live presence leases answer "who is connected right now". This repository
 * answers the durable half of the question: which member may see which other
 * member's online status at all. A status edge exists from viewer V to friend
 * F only when:
 *  - V and F are accepted friends (row in `friendships`);
 *  - both accounts are ACTIVE;
 *  - neither has blocked the other (blocks in either direction suppress it);
 *  - F shares presence (`settings.showPresence`, default true).
 *
 * The presence service calls this whenever the online set changes and then
 * emits `presence:friends` only to the viewer's own server-owned room, so a
 * raw online list never leaves the server.
 */
export interface PresenceEdge {
  readonly viewerPublicRef: string
  readonly friendPublicRef: string
}

export async function listPresenceEdges(db: Db | PrismaClient): Promise<PresenceEdge[]> {
  const [friendships, blocks] = await Promise.all([
    db.friendship.findMany({
      select: {
        userOneId: true,
        userTwoId: true,
        userOne: {
          select: {
            publicRef: true,
            status: true,
            settings: { select: { showPresence: true } },
          },
        },
        userTwo: {
          select: {
            publicRef: true,
            status: true,
            settings: { select: { showPresence: true } },
          },
        },
      },
    }),
    db.block.findMany({ select: { blockerId: true, blockedId: true } }),
  ])

  const blocked = new Set<string>()
  for (const block of blocks) {
    blocked.add(`${block.blockerId}:${block.blockedId}`)
    blocked.add(`${block.blockedId}:${block.blockerId}`)
  }

  const edges: PresenceEdge[] = []
  for (const friendship of friendships) {
    const one = friendship.userOne
    const two = friendship.userTwo
    if (one.status !== 'ACTIVE' || two.status !== 'ACTIVE') continue
    if (blocked.has(`${friendship.userOneId}:${friendship.userTwoId}`)) continue
    const oneShares = one.settings?.showPresence ?? true
    const twoShares = two.settings?.showPresence ?? true
    // Each direction is independent: sharing decides what others may see.
    if (twoShares) edges.push({ viewerPublicRef: one.publicRef, friendPublicRef: two.publicRef })
    if (oneShares) edges.push({ viewerPublicRef: two.publicRef, friendPublicRef: one.publicRef })
  }
  return edges
}

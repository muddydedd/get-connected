import {
  interactionAllowed,
  interactionDenied,
  type InteractionDecision,
} from '@getconnected/contracts'
import type { Db } from './accounts.js'

/**
 * Reusable interaction policy (P10.03).
 *
 * One rule answers "may these two principals interact right now?" for every
 * later surface: sockets and direct messages (Phase 13/16), room separation
 * (Phase 14 invokes `canInteract` when placing or keeping members in a room),
 * games and invitations (Phase 17) and the friend flows of this phase.
 *
 * A principal is either a signed-in member (internal user id) or a guest
 * browser (opaque `browserRef`). The decision is:
 *   - SELF             the same member on both sides;
 *   - ACCOUNT_INACTIVE a member account is missing or not ACTIVE;
 *   - BLOCKED          a member block exists in either direction;
 *   - GUEST_BLOCKED    a guest browser temporarily blocked one of the members
 *                      (live-state references, P10.04);
 *   - allowed          otherwise.
 *
 * The reason is for server-side decisions only. Client-facing copy is the
 * neutral `INTERACTION_DENIAL_MESSAGES` text and never names the blocker.
 */
export type InteractionParty =
  | { readonly kind: 'member'; readonly userId: string }
  | { readonly kind: 'guest'; readonly browserRef: string }

export interface InteractionOptions {
  /** Temporary block references for a guest browser (live state, P10.04). */
  readonly guestBlocks?: (browserRef: string) => Promise<readonly string[]>
}

export async function canInteract(
  prisma: Db,
  first: InteractionParty,
  second: InteractionParty,
  options: InteractionOptions = {},
): Promise<InteractionDecision> {
  if (first.kind === 'member' && second.kind === 'member') {
    if (first.userId === second.userId) return interactionDenied('SELF')
    const users = await prisma.user.findMany({
      where: { id: { in: [first.userId, second.userId] } },
      select: { id: true, status: true },
    })
    if (users.length !== 2 || users.some((user) => user.status !== 'ACTIVE')) {
      return interactionDenied('ACCOUNT_INACTIVE')
    }
    const block = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: first.userId, blockedId: second.userId },
          { blockerId: second.userId, blockedId: first.userId },
        ],
      },
      select: { id: true },
    })
    if (block) return interactionDenied('BLOCKED')
    return interactionAllowed()
  }

  // At least one side is a guest browser: member rows must exist and be
  // active, and the guest's temporary block references apply to them.
  const memberIds = [first, second]
    .filter((party): party is { kind: 'member'; userId: string } => party.kind === 'member')
    .map((party) => party.userId)
  const guestRefs = [first, second]
    .filter((party): party is { kind: 'guest'; browserRef: string } => party.kind === 'guest')
    .map((party) => party.browserRef)

  if (memberIds.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: memberIds } },
      select: { id: true, publicRef: true, status: true },
    })
    if (users.length !== memberIds.length || users.some((user) => user.status !== 'ACTIVE')) {
      return interactionDenied('ACCOUNT_INACTIVE')
    }
    if (guestRefs.length > 0 && options.guestBlocks) {
      const memberRefs = new Set(users.map((user) => user.publicRef))
      for (const browserRef of guestRefs) {
        const blocked = await options.guestBlocks(browserRef)
        if (blocked.some((ref) => memberRefs.has(ref))) return interactionDenied('GUEST_BLOCKED')
      }
    }
  }
  return interactionAllowed()
}

/**
 * Filter a list of candidate members down to those one principal may
 * interact with (for example discovery results, room suggestions or game
 * invitations). Keeps the caller's order and never returns the principal.
 */
export async function filterInteractable(
  prisma: Db,
  viewer: InteractionParty,
  candidates: ReadonlyArray<{ kind: 'member'; userId: string }>,
  options: InteractionOptions = {},
): Promise<string[]> {
  const allowed: string[] = []
  for (const candidate of candidates) {
    const decision = await canInteract(prisma, viewer, candidate, options)
    if (decision.allowed) allowed.push(candidate.userId)
  }
  return allowed
}

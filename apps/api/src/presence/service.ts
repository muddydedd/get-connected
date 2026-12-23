import {
  LIVE_TTL_SECONDS,
  PRESENCE_KEY_PREFIX,
  SOCKET_LIMITS,
  liveKeys,
  type FriendPresence,
  type PresenceFriendsEvent,
  type PresenceSiteEvent,
  type PresenceSnapshot,
} from '@getconnected/contracts'
import { presenceRepository, type PrismaClient } from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'
import type { RealtimeTelemetry } from '../telemetry.js'

/**
 * Live presence service (Phase 11, P11.03).
 *
 * Source of truth: one lease per live socket connection stored in live state
 * (`gc:presence:<connectionId>`), carrying the opaque principal reference, a
 * server-clock deadline and whether the socket is still connected.
 *
 *  - Member principal ref  = `m:<internal userId>` (never sent to a client)
 *  - Guest principal ref   = `g:<guestId>`
 *  - Anonymous sockets hold no lease and are never counted.
 *
 * Counting: every publish scans the leases, ignores expired ones and counts
 * DISTINCT principal refs, so several tabs (or reconnects inside the grace
 * window) count once.
 *
 * Disconnect / grace: when the last connected lease of a principal closes
 * cleanly it turns into a grace lease (`connected:false`, TTL = grace) that
 * still counts; a reconnect inside the grace window continues the same
 * principal. An abrupt loss simply stops renewing: the lease expires at its
 * heartbeat deadline (within one lease TTL). Revocation deletes leases at once.
 *
 * Publishing: the aggregate count goes to every socket (`io.emit`), the
 * scoped friend statuses go only to the server-owned room of each online
 * member and only for accepted, unblocked friends who share their presence
 * (`presenceRepository.listPresenceEdges`). Raw online lists never leave the
 * server. Zero is a real value; "unavailable" is represented by the absence
 * of a fresh `presence:site` event and handled by the client provider.
 */
export type PresencePrincipal =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'guest'; readonly guestId: string; readonly nickname: string }
  | {
      readonly kind: 'member'
      readonly userId: string
      readonly publicRef: string
      readonly role: 'member' | 'owner'
    }

export interface PresenceLease {
  readonly connectionId: string
  readonly principalRef: string
  readonly kind: 'member' | 'guest'
  readonly publicRef: string | null
  readonly connected: boolean
  readonly connectedAt: number
  readonly lastSeenAt: number
  readonly expiresAt: number
}

export interface PresenceServiceOptions {
  liveState: LiveState
  prisma: PrismaClient
  logger: Logger
  now: () => Date
  /** Heartbeat lease TTL in seconds (PRESENCE_LEASE_SECONDS, default 60). */
  leaseTtlSeconds: number
  /** Reconnect grace after the last socket of a principal closes (default 10; 0 = none). */
  graceSeconds: number
  emitSite: (payload: PresenceSiteEvent) => void
  emitFriends: (publicRef: string, payload: PresenceFriendsEvent) => void
  telemetry?: RealtimeTelemetry
  /** Sweep cadence override (tests); defaults to a fraction of the shorter of lease/grace. */
  sweepIntervalMs?: number
  /**
   * Phase 21: called on connect and on every heartbeat for a signed-in member
   * (never for guests). The metrics tracker dedupes to one activity row per
   * member per Asia/Dhaka hour, so several tabs and frequent heartbeats count
   * once. Must not throw or block presence.
   */
  onMemberActive?: (input: { userId: string; at: Date }) => void
}

export interface PresenceConnectInput {
  connectionId: string
  principal: PresencePrincipal
}

export function presencePrincipalRef(principal: PresencePrincipal): string | null {
  if (principal.kind === 'member') return `m:${principal.userId}`
  if (principal.kind === 'guest') return `g:${principal.guestId}`
  return null
}

function parseLease(raw: string | null): PresenceLease | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<PresenceLease>
    if (
      typeof value.connectionId !== 'string' ||
      typeof value.principalRef !== 'string' ||
      (value.kind !== 'member' && value.kind !== 'guest') ||
      typeof value.connected !== 'boolean' ||
      typeof value.connectedAt !== 'number' ||
      typeof value.lastSeenAt !== 'number' ||
      typeof value.expiresAt !== 'number'
    ) {
      return null
    }
    return {
      connectionId: value.connectionId,
      principalRef: value.principalRef,
      kind: value.kind,
      publicRef: typeof value.publicRef === 'string' ? value.publicRef : null,
      connected: value.connected,
      connectedAt: value.connectedAt,
      lastSeenAt: value.lastSeenAt,
      expiresAt: value.expiresAt,
    }
  } catch {
    return null
  }
}

function presenceKey(connectionId: string): string {
  return liveKeys.presence(connectionId)
}

export function createPresenceService(options: PresenceServiceOptions) {
  const { liveState, prisma, logger, now, emitSite, emitFriends, telemetry } = options
  const leaseTtlSeconds = Math.max(1, Math.floor(options.leaseTtlSeconds))
  const leaseMs = leaseTtlSeconds * 1000
  const graceMs = Math.max(0, Math.round(options.graceSeconds * 1000))
  const sweepMs =
    options.sweepIntervalMs ??
    Math.max(150, Math.min(2000, Math.floor(Math.min(leaseMs, Math.max(graceMs, 400)) / 2)))

  // Serialises every mutation/publish inside this process so scans, writes and
  // broadcasts observe one consistent order.
  let chain: Promise<unknown> = Promise.resolve()
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task, task)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  let timer: NodeJS.Timeout | null = null
  let lastSite: number | null = null
  let lastMemberSignature: string | null = null
  const lastFriendSignature = new Map<string, string>()

  interface LoadedState {
    readonly leases: readonly PresenceLease[]
    readonly online: ReadonlySet<string>
    readonly onlinePublicRefs: ReadonlySet<string>
    readonly onlineMemberRefs: readonly string[]
    readonly at: string
  }

  async function loadState(): Promise<LoadedState> {
    const nowMs = now().getTime()
    const keys = await liveState.scan(PRESENCE_KEY_PREFIX)
    const leases: PresenceLease[] = []
    const stale: Array<{ key: string; raw: string }> = []
    for (const key of keys) {
      const raw = await liveState.get(key)
      if (raw === null) continue
      const lease = parseLease(raw)
      if (!lease || lease.expiresAt <= nowMs) {
        stale.push({ key, raw })
        continue
      }
      leases.push(lease)
    }
    // Compare-and-delete: never delete a lease another process renewed meanwhile.
    for (const entry of stale) {
      if ((await liveState.get(entry.key)) === entry.raw) await liveState.del(entry.key)
    }
    const online = new Set<string>()
    const onlinePublicRefs = new Set<string>()
    for (const lease of leases) {
      online.add(lease.principalRef)
      if (lease.kind === 'member' && lease.publicRef) onlinePublicRefs.add(lease.publicRef)
    }
    const onlineMemberRefs = [...onlinePublicRefs].sort()
    return { leases, online, onlinePublicRefs, onlineMemberRefs, at: new Date(nowMs).toISOString() }
  }

  async function friendStatusesFor(
    viewerPublicRef: string,
    onlinePublicRefs: ReadonlySet<string>,
  ): Promise<FriendPresence[]> {
    const edges = await presenceRepository.listPresenceEdges(prisma)
    const seen = new Set<string>()
    const friends: FriendPresence[] = []
    for (const edge of edges) {
      if (edge.viewerPublicRef !== viewerPublicRef) continue
      if (seen.has(edge.friendPublicRef)) continue
      seen.add(edge.friendPublicRef)
      friends.push({
        publicRef: edge.friendPublicRef,
        online: onlinePublicRefs.has(edge.friendPublicRef),
      })
      if (friends.length >= SOCKET_LIMITS.maxFriends) break
    }
    friends.sort((a, b) => (a.publicRef < b.publicRef ? -1 : a.publicRef > b.publicRef ? 1 : 0))
    return friends
  }

  /** Publish aggregate + scoped presence from the current lease table. Caller holds the queue. */
  async function recomputeNow(force: boolean): Promise<{ online: number }> {
    const state = await loadState()
    const online = state.online.size
    const siteChanged = force || lastSite === null || lastSite !== online
    lastSite = online
    // Rewritten on every change/sweep so the key's TTL tracks a live publisher.
    await liveState.set(
      liveKeys.presenceSite(),
      JSON.stringify({ online, at: state.at }),
      LIVE_TTL_SECONDS.presenceSite,
    )
    if (siteChanged) emitSite({ online, at: state.at })

    const memberSignature = state.onlineMemberRefs.join(',')
    if (force || memberSignature !== lastMemberSignature) {
      lastMemberSignature = memberSignature
      const onlineMembers = new Set(state.onlineMemberRefs)
      if (onlineMembers.size > 0) {
        const edges = await presenceRepository.listPresenceEdges(prisma)
        const friendsByViewer = new Map<string, Set<string>>()
        for (const edge of edges) {
          if (!onlineMembers.has(edge.viewerPublicRef)) continue
          const set = friendsByViewer.get(edge.viewerPublicRef) ?? new Set<string>()
          set.add(edge.friendPublicRef)
          friendsByViewer.set(edge.viewerPublicRef, set)
        }
        for (const viewer of state.onlineMemberRefs) {
          const refs = [...(friendsByViewer.get(viewer) ?? new Set<string>())]
            .sort()
            .slice(0, SOCKET_LIMITS.maxFriends)
          const friends: FriendPresence[] = refs.map((publicRef) => ({
            publicRef,
            online: state.onlinePublicRefs.has(publicRef),
          }))
          const signature = friends
            .map((friend) => `${friend.publicRef}=${friend.online ? '1' : '0'}`)
            .join('|')
          if (!force && lastFriendSignature.get(viewer) === signature) continue
          lastFriendSignature.set(viewer, signature)
          emitFriends(viewer, { friends, at: state.at })
        }
      }
      for (const viewer of [...lastFriendSignature.keys()]) {
        if (!onlineMembers.has(viewer)) lastFriendSignature.delete(viewer)
      }
      if (siteChanged) await telemetry?.record('presence_updates')
    }
    return { online }
  }

  function ttlFor(expiresAt: number, nowMs: number): number {
    return Math.max(1, Math.ceil((expiresAt - nowMs) / 1000))
  }

  function leaseFor(
    connectionId: string,
    principal: PresencePrincipal,
    nowMs: number,
    existing: PresenceLease | null,
  ): PresenceLease | null {
    const principalRef = presencePrincipalRef(principal)
    if (!principalRef || principal.kind === 'anonymous') return null
    const samePrincipal = existing && existing.principalRef === principalRef
    return {
      connectionId,
      principalRef,
      kind: principal.kind,
      publicRef: principal.kind === 'member' ? principal.publicRef : null,
      connected: true,
      connectedAt: samePrincipal ? existing.connectedAt : nowMs,
      lastSeenAt: nowMs,
      expiresAt: nowMs + leaseMs,
    }
  }

  async function writeLease(lease: PresenceLease, nowMs: number): Promise<void> {
    await liveState.set(
      presenceKey(lease.connectionId),
      JSON.stringify(lease),
      ttlFor(lease.expiresAt, nowMs),
    )
  }

  async function readLease(connectionId: string): Promise<PresenceLease | null> {
    return parseLease(await liveState.get(presenceKey(connectionId)))
  }

  /** Registers (or refreshes) a non-anonymous connection lease. */
  async function connect(input: PresenceConnectInput): Promise<void> {
    if (input.principal.kind === 'anonymous') return
    await enqueue(async () => {
      const nowMs = now().getTime()
      const existing = await readLease(input.connectionId)
      const lease = leaseFor(input.connectionId, input.principal, nowMs, existing)
      if (!lease) return
      await writeLease(lease, nowMs)
      if (input.principal.kind === 'member') {
        try {
          options.onMemberActive?.({ userId: input.principal.userId, at: new Date(nowMs) })
        } catch {
          // activity accounting must never break presence
        }
      }
      await recomputeNow(false)
    })
  }

  /** Renews the lease for this socket and returns the aggregate count. */
  async function heartbeat(
    input: PresenceConnectInput,
  ): Promise<{ renewedAt: number; online: number }> {
    return enqueue(async () => {
      const nowMs = now().getTime()
      if (input.principal.kind !== 'anonymous') {
        const existing = await readLease(input.connectionId)
        const lease = leaseFor(input.connectionId, input.principal, nowMs, existing)
        if (lease) await writeLease(lease, nowMs)
        if (input.principal.kind === 'member') {
          try {
            options.onMemberActive?.({ userId: input.principal.userId, at: new Date(nowMs) })
          } catch {
            // activity accounting must never break presence
          }
        }
      }
      const { online } = await recomputeNow(false)
      return { renewedAt: nowMs, online }
    })
  }

  /**
   * Clean disconnect: the last connected socket of a principal leaves a grace
   * lease so a quick reconnect (page change, network blip, socket recycle)
   * does not flicker the count. Additional tabs simply delete their own lease.
   */
  async function disconnect(connectionId: string): Promise<void> {
    await enqueue(async () => {
      const nowMs = now().getTime()
      const existing = await readLease(connectionId)
      if (!existing) return
      if (!existing.connected) return
      const state = await loadState()
      const hasOtherConnected = state.leases.some(
        (lease) =>
          lease.connectionId !== connectionId &&
          lease.principalRef === existing.principalRef &&
          lease.connected &&
          lease.expiresAt > nowMs,
      )
      if (hasOtherConnected || graceMs <= 0) {
        await liveState.del(presenceKey(connectionId))
      } else {
        const graceLease: PresenceLease = {
          ...existing,
          connected: false,
          lastSeenAt: nowMs,
          expiresAt: nowMs + graceMs,
        }
        await writeLease(graceLease, nowMs)
      }
      await recomputeNow(false)
    })
  }

  /** Deletes the lease immediately (revocation, logout, suspension). */
  async function removeConnection(connectionId: string): Promise<void> {
    await enqueue(async () => {
      await liveState.del(presenceKey(connectionId))
      await recomputeNow(false)
    })
  }

  /** Deletes every lease that belongs to `principalRef` (e.g. all tabs of a user). */
  async function evictPrincipal(principalRef: string): Promise<void> {
    await enqueue(async () => {
      const state = await loadState()
      const keys = state.leases
        .filter((lease) => lease.principalRef === principalRef)
        .map((lease) => presenceKey(lease.connectionId))
      if (keys.length) await liveState.del(...keys)
      await recomputeNow(false)
    })
  }

  /** Snapshot recovery for one socket: aggregate + own state + scoped friends. */
  async function sync(input: PresenceConnectInput): Promise<PresenceSnapshot> {
    return enqueue(async () => {
      const state = await loadState()
      const online = state.online.size
      if (input.principal.kind !== 'member') {
        return { online, at: state.at, self: null, friends: [] }
      }
      const principalRef = presencePrincipalRef(input.principal)
      const selfOnline = state.leases.some((lease) => lease.principalRef === principalRef)
      const friends = await friendStatusesFor(input.principal.publicRef, state.onlinePublicRefs)
      return { online, at: state.at, self: { online: selfOnline }, friends }
    })
  }

  /** Aggregate only, computed fresh without broadcasting (new anonymous sockets). */
  async function currentSite(): Promise<PresenceSiteEvent> {
    return enqueue(async () => {
      const state = await loadState()
      return { online: state.online.size, at: state.at }
    })
  }

  async function sweep(): Promise<void> {
    await enqueue(async () => recomputeNow(false))
  }

  function start(): void {
    if (timer) return
    timer = setInterval(() => {
      void sweep().catch((error: unknown) => {
        logger.warn('presence sweep failed', {
          error: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
        })
      })
    }, sweepMs)
    timer.unref()
  }

  async function stop(): Promise<void> {
    if (timer) clearInterval(timer)
    timer = null
    await chain.catch(() => undefined)
  }

  return {
    leaseTtlSeconds,
    graceSeconds: graceMs / 1000,
    sweepIntervalMs: sweepMs,
    start,
    stop,
    connect,
    heartbeat,
    disconnect,
    removeConnection,
    evictPrincipal,
    sync,
    currentSite,
    sweep,
  }
}

export type PresenceService = ReturnType<typeof createPresenceService>

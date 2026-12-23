import { io, type Socket } from 'socket.io-client'
import {
  SOCKET_LIMITS,
  SOCKET_PATH,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@getconnected/contracts'

/**
 * Typed Socket.IO client factory (Phase 11, P11.04).
 *
 * The socket always targets the page's own origin: in the standard topology
 * the gateway proxies `/socket.io` (HTTP polling and WebSocket upgrades) to
 * the API; a standalone `next start` has no upgrade proxy, so the connection
 * simply fails and the client reports the service as unavailable - it never
 * guesses another host or bypasses the same-origin rule.
 *
 * Reconnection is delegated to Socket.IO's Manager with bounded exponential
 * backoff (`SOCKET_LIMITS.reconnectDelayMinMs` .. `reconnectDelayMaxMs`).
 * The store keeps retrying in the background but only flags the service as
 * unavailable after `SOCKET_LIMITS.attemptsBeforeUnavailable` consecutive
 * failures, so a short blip does not replace the page. `autoConnect` is off:
 * the connection store decides when a socket exists (never in visual-QA
 * fixture pages). Every call builds an independent Manager (`forceNew`,
 * `multiplex: false`): a replaced or revoked socket must never leave a
 * cached Manager with its own lingering backoff timer behind, otherwise a
 * manual "Reconnect" could wait out the old manager's delay instead of
 * opening a fresh connection at once.
 */
export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>

export function createAppSocket(): AppSocket {
  return io({
    path: SOCKET_PATH,
    autoConnect: false,
    forceNew: true,
    multiplex: false,
    withCredentials: true,
    reconnection: true,
    reconnectionAttempts: Number.POSITIVE_INFINITY,
    reconnectionDelay: SOCKET_LIMITS.reconnectDelayMinMs,
    reconnectionDelayMax: SOCKET_LIMITS.reconnectDelayMaxMs,
    randomizationFactor: 0.5,
    timeout: SOCKET_LIMITS.connectTimeoutMs,
  })
}

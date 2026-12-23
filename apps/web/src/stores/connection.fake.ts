/**
 * In-memory stand-in for the Socket.IO client used by `connection.test.ts`.
 * It mirrors only the surface the connection store touches: listener
 * registration, connect/disconnect, `connected` and `emit(event, payload, ack)`.
 * Nothing here is shipped: the file is imported by the test's module mock.
 */
type Handler = (...args: unknown[]) => void

export interface EmittedCall {
  readonly event: string
  readonly payload: unknown
  readonly ack?: (response: unknown) => void
}

export class FakeSocket {
  connected = false
  connectCalls = 0
  disconnectCalls = 0
  removedListeners = false
  readonly emitted: EmittedCall[] = []
  private readonly listeners = new Map<string, Set<Handler>>()

  on(event: string, handler: Handler): this {
    const set = this.listeners.get(event) ?? new Set<Handler>()
    set.add(handler)
    this.listeners.set(event, set)
    return this
  }

  off(event: string, handler?: Handler): this {
    if (!handler) this.listeners.delete(event)
    else this.listeners.get(event)?.delete(handler)
    return this
  }

  removeAllListeners(): this {
    this.listeners.clear()
    this.removedListeners = true
    return this
  }

  connect(): this {
    this.connectCalls += 1
    return this
  }

  disconnect(): this {
    this.disconnectCalls += 1
    this.connected = false
    return this
  }

  emit(event: string, payload?: unknown, ack?: (response: unknown) => void): this {
    this.emitted.push({ event, payload, ack })
    return this
  }

  /** Number of listeners registered for one server event (duplicate check). */
  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0
  }

  /** Delivers a server-to-client event to this socket's listeners. */
  server(event: string, ...args: unknown[]): void {
    for (const handler of [...(this.listeners.get(event) ?? [])]) handler(...args)
  }

  /** Simulates a successful handshake. */
  connectOk(): void {
    this.connected = true
    this.server('connect')
  }

  /** Simulates a failed handshake / reconnect attempt. */
  connectFail(message = 'unavailable'): void {
    this.connected = false
    this.server('connect_error', new Error(message))
  }

  /** Simulates a server-initiated disconnect (drop or server shutdown). */
  drop(reason = 'transport close'): void {
    this.connected = false
    this.server('disconnect', reason)
  }

  /** All emits of one event, in order. */
  calls(event: string): EmittedCall[] {
    return this.emitted.filter((call) => call.event === event)
  }

  /** The most recent emit of one event. */
  last(event: string): EmittedCall | undefined {
    return this.calls(event).at(-1)
  }
}

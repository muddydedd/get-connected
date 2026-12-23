import type { DmMessage } from '@getconnected/contracts'

/**
 * Pure thread model for a DIRECT conversation (Phase 16, P16.01).
 *
 * A thread is an oldest-first list of bubbles. Server messages carry their
 * `ref`; an optimistic bubble carries the `clientMessageId` it was sent with.
 * Reconciliation is idempotent: a message that arrives both as the send
 * acknowledgement and as the `dm:message` push (or twice after a reconnect)
 * replaces the same slot and never appears twice.
 */
export interface ThreadItem {
  /** Stable React key (`ref` once delivered, `pending:<clientMessageId>` before). */
  readonly key: string
  /** Server message ref; null while the send is still pending. */
  readonly ref: string | null
  readonly clientMessageId: string | null
  readonly kind: 'TEXT' | 'SYSTEM'
  readonly body: string
  readonly senderRef: string | null
  readonly mine: boolean
  readonly sentAt: string
  readonly pending?: boolean
}

/** One stored message from the server as a thread bubble. */
export function threadItemFromServer(message: DmMessage): ThreadItem {
  return {
    key: message.ref,
    ref: message.ref,
    clientMessageId: message.clientMessageId,
    kind: message.kind,
    body: message.body,
    senderRef: message.senderRef,
    mine: message.mine,
    sentAt: message.sentAt,
  }
}

/** The bubble shown immediately while `dm:send` waits for its acknowledgement. */
export function pendingThreadItem(input: {
  readonly clientMessageId: string
  readonly body: string
  readonly senderRef: string | null
  readonly sentAt: string
}): ThreadItem {
  return {
    key: `pending:${input.clientMessageId}`,
    ref: null,
    clientMessageId: input.clientMessageId,
    kind: 'TEXT',
    body: input.body,
    senderRef: input.senderRef,
    mine: true,
    sentAt: input.sentAt,
    pending: true,
  }
}

/**
 * Folds one server message into the thread. The delivered bubble replaces a
 * pending bubble with the same `clientMessageId` (own messages) or an older
 * copy with the same `ref`; otherwise it is appended at the end.
 */
export function mergeThreadMessage(items: readonly ThreadItem[], message: DmMessage): ThreadItem[] {
  const delivered = threadItemFromServer(message)
  const matches = (item: ThreadItem): boolean =>
    item.ref === message.ref ||
    (message.mine &&
      message.clientMessageId !== null &&
      item.clientMessageId === message.clientMessageId)
  const firstIndex = items.findIndex(matches)
  const rest = items.filter((item) => !matches(item))
  if (firstIndex === -1) return [...rest, delivered]
  const at = Math.min(firstIndex, rest.length)
  return [...rest.slice(0, at), delivered, ...rest.slice(at)]
}

/** Prepends an older history page (`newestFirst` from the API), de-duplicated by ref. */
export function prependOlderMessages(
  items: readonly ThreadItem[],
  newerFirst: readonly DmMessage[],
): ThreadItem[] {
  const known = new Set(items.map((item) => item.ref).filter((ref): ref is string => ref !== null))
  const older = [...newerFirst]
    .reverse()
    .filter((message) => !known.has(message.ref))
    .map(threadItemFromServer)
  return [...older, ...items]
}

/** Removes one pending/failed bubble by its client message id. */
export function dropPendingItem(
  items: readonly ThreadItem[],
  clientMessageId: string,
): ThreadItem[] {
  return items.filter(
    (item) => !(item.pending === true && item.clientMessageId === clientMessageId),
  )
}

/** Local calendar-day key used to group bubbles under one divider. */
export function localDayKey(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

/**
 * Refusal copy under the composer. The rejected text never reaches the other
 * participant, so every message says plainly that it was not sent.
 */
export function dmSendErrorCopy(code: string | undefined): string {
  switch (code) {
    case 'CONVERSATION_UNAVAILABLE':
      return 'Not sent \u2014 you can no longer message this member.'
    case 'MESSAGE_BLOCKED':
      return 'Not sent \u2014 it broke the chat rules. Only you can see this draft.'
    case 'PENALTY_ACTIVE':
      return 'Not sent \u2014 chat is paused for now.'
    case 'SPAM_THROTTLED':
      return 'Not sent \u2014 slow down a little, then retry.'
    case 'MODERATION_UNAVAILABLE':
      return 'Not sent \u2014 chat is paused until the safety check answers.'
    case 'VALIDATION_ERROR':
      return 'Not sent \u2014 this message could not be accepted.'
    default:
      return 'Not sent \u2014 the connection dropped. Retry when you are back.'
  }
}

import { describe, expect, it } from 'vitest'
import type { DmMessage } from '@getconnected/contracts'
import {
  dmSendErrorCopy,
  dropPendingItem,
  localDayKey,
  mergeThreadMessage,
  pendingThreadItem,
  prependOlderMessages,
  threadItemFromServer,
} from './dm-thread'

/**
 * Thread reconciliation for direct messages (Phase 16, P16.01): optimistic
 * bubbles reconcile with the acknowledgement and the `dm:message` push
 * (server-side deduplication mirrored on the client).
 */

const CONV = '00000000-0000-4000-8000-000000000181'
const NADIA = '00000000-0000-4000-8000-000000000161'
const SELF = '00000000-0000-4000-8000-000000000014'

let counter = 0
function serverMessage(overrides: Partial<DmMessage> = {}): DmMessage {
  counter += 1
  return {
    ref: `00000000-0000-4000-8000-00000000019${String(counter).padStart(1, '0')}`,
    conversationRef: CONV,
    kind: 'TEXT',
    body: 'Sounds good. Around 4?',
    senderRef: SELF,
    clientMessageId: null,
    mine: true,
    sentAt: '2026-12-21T20:41:00.000Z',
    ...overrides,
  }
}

describe('dm-thread reconciliation', () => {
  it('maps a stored message to a delivered bubble', () => {
    const message = serverMessage({
      ref: '00000000-0000-4000-8000-000000000191',
      senderRef: NADIA,
      mine: false,
    })
    expect(threadItemFromServer(message)).toEqual({
      key: message.ref,
      ref: message.ref,
      clientMessageId: null,
      kind: 'TEXT',
      body: 'Sounds good. Around 4?',
      senderRef: NADIA,
      mine: false,
      sentAt: '2026-12-21T20:41:00.000Z',
    })
  })

  it('an optimistic bubble is keyed by clientMessageId and marked pending', () => {
    const pending = pendingThreadItem({
      clientMessageId: 'cm-0000000001',
      body: 'See you there!',
      senderRef: SELF,
      sentAt: '2026-12-21T20:41:00.000Z',
    })
    expect(pending).toMatchObject({
      key: 'pending:cm-0000000001',
      ref: null,
      clientMessageId: 'cm-0000000001',
      mine: true,
      pending: true,
      kind: 'TEXT',
    })
  })

  it('the acknowledgement replaces the pending bubble in the same slot', () => {
    const first = serverMessage({
      ref: '00000000-0000-4000-8000-000000000190',
      body: 'Earlier',
      mine: false,
      senderRef: NADIA,
    })
    const pending = pendingThreadItem({
      clientMessageId: 'cm-0000000001',
      body: 'See you there!',
      senderRef: SELF,
      sentAt: '2026-12-21T20:41:00.000Z',
    })
    const delivered = serverMessage({
      ref: '00000000-0000-4000-8000-000000000191',
      body: 'See you there!',
      clientMessageId: 'cm-0000000001',
      mine: true,
    })
    const afterSend = mergeThreadMessage([threadItemFromServer(first), pending], delivered)
    expect(afterSend.map((item) => item.key)).toEqual([first.ref, delivered.ref])
    expect(afterSend[1]).toMatchObject({ ref: delivered.ref, body: 'See you there!', mine: true })
    expect(afterSend[1]?.pending).toBeUndefined()

    // The dm:message push (or a reconnect replay) delivers the same message
    // again: it must replace, never duplicate.
    const afterPush = mergeThreadMessage(afterSend, { ...delivered, mine: false })
    expect(afterPush.map((item) => item.key)).toEqual([first.ref, delivered.ref])
    expect(afterPush).toHaveLength(2)
  })

  it('a duplicate of an already delivered message never duplicates it', () => {
    const message = serverMessage({
      ref: '00000000-0000-4000-8000-000000000191',
      mine: false,
      senderRef: NADIA,
    })
    const once = mergeThreadMessage([], message)
    const twice = mergeThreadMessage(once, message)
    expect(twice).toHaveLength(1)
    expect(twice[0]?.key).toBe(message.ref)
  })

  it('a second device echo of my own message with the same clientMessageId replaces the pending slot', () => {
    const pending = pendingThreadItem({
      clientMessageId: 'cm-0000000002',
      body: 'Hello from the other room.',
      senderRef: SELF,
      sentAt: '2026-12-21T20:42:00.000Z',
    })
    const echo = serverMessage({
      ref: '00000000-0000-4000-8000-000000000192',
      body: 'Hello from the other room.',
      clientMessageId: 'cm-0000000002',
      mine: true,
      sentAt: '2026-12-21T20:42:00.000Z',
    })
    const merged = mergeThreadMessage([pending], echo)
    expect(merged).toHaveLength(1)
    expect(merged[0]?.ref).toBe(echo.ref)
  })

  it('a friend message appends at the end and keeps order', () => {
    const mine = serverMessage({ ref: '00000000-0000-4000-8000-000000000191', mine: true })
    const theirs = serverMessage({
      ref: '00000000-0000-4000-8000-000000000192',
      mine: false,
      senderRef: NADIA,
      body: 'Yeah, just wrapping up a lab.',
    })
    const merged = mergeThreadMessage([threadItemFromServer(mine)], theirs)
    expect(merged.map((item) => item.ref)).toEqual([mine.ref, theirs.ref])
    expect(merged[1]?.mine).toBe(false)
  })
})

describe('older history pages', () => {
  it('prepends older messages oldest-first and skips refs already in the thread', () => {
    const newest = serverMessage({ ref: '00000000-0000-4000-8000-000000000194' })
    const middle = serverMessage({ ref: '00000000-0000-4000-8000-000000000193' })
    const oldest = serverMessage({ ref: '00000000-0000-4000-8000-000000000192' })
    const thread = [threadItemFromServer(newest)]
    // API returns newest-first within the page, and the overlap repeats `newest`.
    const merged = prependOlderMessages(thread, [newest, middle, oldest])
    expect(merged.map((item) => item.ref)).toEqual([oldest.ref, middle.ref, newest.ref])
  })

  it('a page made only of known refs leaves the thread untouched', () => {
    const message = serverMessage({ ref: '00000000-0000-4000-8000-000000000191' })
    const thread = [threadItemFromServer(message)]
    expect(prependOlderMessages(thread, [message])).toEqual(thread)
  })
})

describe('pending drops and helpers', () => {
  it('dropPendingItem removes only the failed/pending bubble with that client id', () => {
    const delivered = threadItemFromServer(
      serverMessage({ ref: '00000000-0000-4000-8000-000000000191' }),
    )
    const pendingKeep = pendingThreadItem({
      clientMessageId: 'cm-keep-0001',
      body: 'first',
      senderRef: SELF,
      sentAt: '2026-12-21T20:41:00.000Z',
    })
    const pendingDrop = pendingThreadItem({
      clientMessageId: 'cm-drop-0001',
      body: 'second',
      senderRef: SELF,
      sentAt: '2026-12-21T20:41:30.000Z',
    })
    const left = dropPendingItem([delivered, pendingKeep, pendingDrop], 'cm-drop-0001')
    expect(left.map((item) => item.key)).toEqual([delivered.key, pendingKeep.key])
  })

  it('localDayKey groups by local calendar day and tolerates garbage', () => {
    const morning = new Date(2026, 11, 21, 0, 5).toISOString()
    const evening = new Date(2026, 11, 21, 23, 55).toISOString()
    const nextDay = new Date(2026, 11, 22, 0, 5).toISOString()
    expect(localDayKey(morning)).toBe(localDayKey(evening))
    expect(localDayKey(nextDay)).not.toBe(localDayKey(evening))
    expect(localDayKey('garbage')).toBe('')
  })

  it('every refusal copy says the text was not sent', () => {
    const codes = [
      undefined,
      'CONVERSATION_UNAVAILABLE',
      'MESSAGE_BLOCKED',
      'PENALTY_ACTIVE',
      'SPAM_THROTTLED',
      'MODERATION_UNAVAILABLE',
      'VALIDATION_ERROR',
    ] as const
    for (const code of codes) {
      expect(dmSendErrorCopy(code)).toMatch(/^Not sent \u2014 /)
    }
    expect(dmSendErrorCopy('CONVERSATION_UNAVAILABLE')).toBe(
      'Not sent \u2014 you can no longer message this member.',
    )
    expect(dmSendErrorCopy('MESSAGE_BLOCKED')).toContain('Only you can see this draft.')
    expect(dmSendErrorCopy('SOMETHING_ELSE')).toBe(dmSendErrorCopy(undefined))
  })
})

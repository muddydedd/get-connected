import { beforeEach, describe, expect, it } from 'vitest'
import type { DmConversationSummary, NotificationView } from '@getconnected/contracts'
import { useInboxStore } from './inbox'

/**
 * Shell inbox counters (Phase 16, P16.01/P16.03): only server-reported
 * numbers are ever shown.
 */

function row(
  ref: string,
  unreadCount: number,
  updatedAt = '2026-12-21T10:00:00.000Z',
): DmConversationSummary {
  return {
    ref,
    other: {
      publicRef: '00000000-0000-4000-8000-000000000161',
      nickname: 'Nadia',
      tag: 'Y82A',
      avatarKey: 'av-02',
      universityShortName: 'BRACU',
      gender: 'FEMALE',
      online: true,
    },
    lastMessage: null,
    unreadCount,
    canSend: true,
    updatedAt,
  }
}

const notification: NotificationView = {
  ref: '00000000-0000-4000-8000-0000000001b4',
  type: 'FRIEND_REQUEST',
  actor: {
    publicRef: '00000000-0000-4000-8000-000000000161',
    nickname: 'Nadia',
    tag: 'Y82A',
    avatarKey: 'av-02',
  },
  actionText: 'sent you a friend request',
  title: 'New friend request',
  body: null,
  createdAt: '2026-12-21T10:00:00.000Z',
  readAt: null,
  expiresAt: null,
  target: 'FRIEND_REQUEST',
  data: {},
}

beforeEach(() => {
  useInboxStore.getState().reset()
})

describe('useInboxStore', () => {
  it('starts at zero with no conversations', () => {
    const state = useInboxStore.getState()
    expect(state.conversations).toEqual({})
    expect(state.messageUnread).toBe(0)
    expect(state.notificationsUnread).toBe(0)
    expect(state.latestNotification).toBeNull()
  })

  it('setConversations indexes rows by ref and sums their unread counts', () => {
    useInboxStore.getState().setConversations([row('conv-a', 2), row('conv-b', 1)])
    const state = useInboxStore.getState()
    expect(Object.keys(state.conversations).sort()).toEqual(['conv-a', 'conv-b'])
    expect(state.messageUnread).toBe(3)
  })

  it('applyConversation replaces one row and recomputes the total from the server value', () => {
    useInboxStore.getState().setConversations([row('conv-a', 2), row('conv-b', 1)])
    // The server says conv-a was read on another device: the total follows.
    useInboxStore.getState().applyConversation(row('conv-a', 0))
    expect(useInboxStore.getState().messageUnread).toBe(1)
    expect(useInboxStore.getState().conversations['conv-a']?.unreadCount).toBe(0)
    // A brand-new conversation arrives live.
    useInboxStore.getState().applyConversation(row('conv-c', 4))
    expect(useInboxStore.getState().messageUnread).toBe(5)
    expect(Object.keys(useInboxStore.getState().conversations)).toHaveLength(3)
  })

  it('setNotificationsUnread stores the authoritative count and clamps nonsense to zero', () => {
    useInboxStore.getState().setNotificationsUnread(4)
    expect(useInboxStore.getState().notificationsUnread).toBe(4)
    useInboxStore.getState().setNotificationsUnread(-3)
    expect(useInboxStore.getState().notificationsUnread).toBe(0)
    useInboxStore.getState().setNotificationsUnread(2.9)
    expect(useInboxStore.getState().notificationsUnread).toBe(2)
  })

  it('noteNotification keeps the newest live notification and reset clears everything', () => {
    useInboxStore.getState().noteNotification(notification)
    expect(useInboxStore.getState().latestNotification?.ref).toBe(notification.ref)
    useInboxStore.getState().setConversations([row('conv-a', 2)])
    useInboxStore.getState().setNotificationsUnread(1)
    useInboxStore.getState().reset()
    const state = useInboxStore.getState()
    expect(state.conversations).toEqual({})
    expect(state.messageUnread).toBe(0)
    expect(state.notificationsUnread).toBe(0)
    expect(state.latestNotification).toBeNull()
  })
})

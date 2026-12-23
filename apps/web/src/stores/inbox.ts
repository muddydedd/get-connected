'use client'

import { create } from 'zustand'
import type { DmConversationSummary, NotificationView } from '@getconnected/contracts'

/**
 * Cross-shell inbox counters (Phase 16, P16.01/P16.03; UI16).
 *
 * The rail and mobile navigation show an unread marker for messages and
 * notifications on every member page. This store holds only what the server
 * reported - per-conversation `unreadCount` values and the authoritative
 * `notification:changed` count - so the marker can never invent a number.
 * Nothing is persisted; a fresh page load primes it from the API and every
 * later change arrives through `dm:conversation`, `notification:new` and
 * `notification:changed` (see MemberInboxBridge).
 */
export interface InboxStore {
  /** Latest personalized inbox rows by conversation ref. */
  readonly conversations: Readonly<Record<string, DmConversationSummary>>
  /** Sum of unread messages across conversations, as last reported by the server. */
  readonly messageUnread: number
  /** Authoritative unread notification count. */
  readonly notificationsUnread: number
  /** Newest live notification, for callers that want to surface it. */
  readonly latestNotification: NotificationView | null
  setConversations: (rows: readonly DmConversationSummary[]) => void
  applyConversation: (row: DmConversationSummary) => void
  setNotificationsUnread: (count: number) => void
  noteNotification: (view: NotificationView) => void
  reset: () => void
}

function sumUnread(rows: Readonly<Record<string, DmConversationSummary>>): number {
  return Object.values(rows).reduce((total, row) => total + row.unreadCount, 0)
}

export const useInboxStore = create<InboxStore>((set) => ({
  conversations: {},
  messageUnread: 0,
  notificationsUnread: 0,
  latestNotification: null,
  setConversations: (rows) =>
    set(() => {
      const next: Record<string, DmConversationSummary> = {}
      for (const row of rows) next[row.ref] = row
      return { conversations: next, messageUnread: sumUnread(next) }
    }),
  applyConversation: (row) =>
    set((state) => {
      const next = { ...state.conversations, [row.ref]: row }
      return { conversations: next, messageUnread: sumUnread(next) }
    }),
  setNotificationsUnread: (count) => set({ notificationsUnread: Math.max(0, Math.floor(count)) }),
  noteNotification: (view) => set({ latestNotification: view }),
  reset: () =>
    set({ conversations: {}, messageUnread: 0, notificationsUnread: 0, latestNotification: null }),
}))

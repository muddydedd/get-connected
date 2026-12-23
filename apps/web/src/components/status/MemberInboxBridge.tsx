'use client'

import { useEffect } from 'react'
import { fetchConversations } from '@/lib/messages-api'
import { fetchNotificationUnread } from '@/lib/notifications-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { installSoundUnlock, playSound } from '@/lib/room-sound'
import { onDmConversation, onNotificationChanged, onNotificationNew } from '@/stores/connection'
import { useInboxStore } from '@/stores/inbox'
import { useSessionStore } from '@/stores/session'

/**
 * Keeps the shell-wide inbox counters true (Phase 16, P16.01/P16.03).
 *
 * Mounted once by the member shell. For a signed-in member it primes the
 * counters from the server (offline catch-up: whatever piled up while this
 * device was away is already counted) and then follows the live events:
 *
 *   - `dm:conversation` replaces one inbox row (the server computes its
 *     unread count from the read cursor);
 *   - `notification:changed` carries the authoritative unread total;
 *   - `notification:new` notes the newest row and re-reads the count.
 *
 * Guests and anonymous visitors never trigger a request: persistent
 * conversations and notifications are member-only. Isolated visual-QA
 * fixtures skip the bridge entirely so captures never touch the network.
 */
export function MemberInboxBridge() {
  const role = useSessionStore((state) => state.session.role)
  const userId = useSessionStore((state) =>
    state.session.role === 'member' ? state.session.user.publicRef : null,
  )

  // Audio unlocks on the first real gesture anywhere in the app (Phase 17
  // P17.04); nothing is created or played before that gesture.
  useEffect(() => installSoundUnlock(), [])

  useEffect(() => {
    if (role !== 'member') {
      useInboxStore.getState().reset()
      return
    }
    const qa = readVisualQaFixture()
    if (qa?.member?.messages || qa?.member?.notifications || qa?.member?.friends) return

    const store = useInboxStore.getState()
    let cancelled = false
    void fetchConversations()
      .then((body) => {
        if (!cancelled) useInboxStore.getState().setConversations(body.conversations)
      })
      .catch(() => {
        // The rail simply shows no marker until the next successful fetch.
      })
    void fetchNotificationUnread()
      .then((body) => {
        if (!cancelled) useInboxStore.getState().setNotificationsUnread(body.unreadCount)
      })
      .catch(() => {})

    const offConversation = onDmConversation((event) => {
      useInboxStore.getState().applyConversation(event.conversation)
    })
    const offChanged = onNotificationChanged((event) => {
      useInboxStore.getState().setNotificationsUnread(event.unreadCount)
    })
    const offNew = onNotificationNew((view) => {
      useInboxStore.getState().noteNotification(view)
      // Keyed by the notification ref: a replayed event never rings twice.
      playSound('notification', { key: `notif:${view.ref}` })
      void fetchNotificationUnread()
        .then((body) => {
          if (!cancelled) useInboxStore.getState().setNotificationsUnread(body.unreadCount)
        })
        .catch(() => {})
    })

    // When a DM conversation screen advances a read cursor it updates its
    // local row; the server also pushes a fresh dm:conversation row, which
    // arrives here through onDmConversation and keeps the marker exact.
    void store

    return () => {
      cancelled = true
      offConversation()
      offChanged()
      offNew()
    }
  }, [role, userId])

  return null
}

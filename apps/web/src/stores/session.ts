'use client'

import { create } from 'zustand'
import type { SessionState } from '@getconnected/contracts'
import { endGuestRequest, fetchSession, logoutRequest } from '@/lib/auth-api'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { useEntryStore } from '@/stores/entry'

/**
 * Server session state for the browser (Phase 07).
 *
 * The store only mirrors what `GET /api/auth/session` reports; it never holds
 * tokens (cookies are HttpOnly and unreadable from script) and nothing is
 * persisted to storage. A visual-QA fixture may stand in for the API response
 * in an isolated capture context: then no request is made at all.
 */

export type SessionStatus = 'idle' | 'loading' | 'ready'

export interface SessionStore {
  session: SessionState
  status: SessionStatus
  /** Applies a session returned by the API (or a successful sign-in) and syncs the entry role. */
  setSession: (session: SessionState) => void
  /** Loads the session once from the server (deduplicated across callers). */
  hydrate: () => Promise<void>
  /** Re-reads the session from the server, bypassing the one-shot guard. */
  refresh: () => Promise<SessionState>
  /** Member sign-out: revokes the server session and clears the cookie. */
  signOut: () => Promise<void>
  /** Guest "End session": drops only the guest identity. */
  endGuest: () => Promise<void>
}

function fixtureSession(): SessionState | null {
  const qa = readVisualQaFixture()
  const fixture = qa?.auth
  if (!fixture?.role) return null
  if (fixture.role === 'guest') {
    return {
      role: 'guest',
      guest: {
        nickname: fixture.guest?.nickname ?? 'NightOwl',
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      },
    }
  }
  if (fixture.role === 'member') {
    // Reference copy only; the visual-QA fixture never exists for real visitors.
    // When a Phase 08 member fixture is installed the session mirrors its
    // profile so the rail avatar and the profile views always agree.
    const profile = qa?.member?.profile
    return {
      role: 'member',
      user: {
        publicRef: profile?.publicRef ?? '00000000-0000-4000-8000-000000000003',
        nickname: profile?.nickname ?? 'Muddy',
        tag: profile?.tag ?? '4Y22',
        handle: profile ? `${profile.nickname}#${profile.tag}` : 'Muddy#4Y22',
        avatarKey: qa?.member?.avatarKey ?? profile?.avatarKey ?? 'av-04',
        role: 'member',
      },
    }
  }
  return { role: 'anonymous' }
}

const ANONYMOUS: SessionState = { role: 'anonymous' }

let inflight: Promise<SessionState> | null = null

export const useSessionStore = create<SessionStore>((set, get) => ({
  session: ANONYMOUS,
  status: 'idle',
  setSession: (session) => {
    set({ session, status: 'ready' })
    // Public calls to action pick their destination from this role slot
    // (`/guest` for anonymous visitors and guests, `/rooms` for members).
    useEntryStore.getState().setRole(session.role)
  },
  hydrate: async () => {
    if (get().status !== 'idle') return
    const fixture = fixtureSession()
    if (fixture) {
      get().setSession(fixture)
      return
    }
    set({ status: 'loading' })
    if (!inflight) inflight = fetchSession()
    try {
      const session = await inflight
      get().setSession(session)
    } catch {
      // Unreachable API: behave as signed out rather than inventing a state.
      get().setSession(ANONYMOUS)
    } finally {
      inflight = null
    }
  },
  refresh: async () => {
    try {
      const session = await fetchSession()
      get().setSession(session)
      return session
    } catch {
      return get().session
    }
  },
  signOut: async () => {
    await logoutRequest()
    get().setSession(ANONYMOUS)
  },
  endGuest: async () => {
    await endGuestRequest()
    get().setSession(ANONYMOUS)
  },
}))

/** Convenience selector: the current session's role. */
export const selectRole = (state: SessionStore) => state.session.role

'use client'

import { useEffect } from 'react'
import { useGateStore } from '@/stores/gate'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { GuestSignupDialog } from './GuestSignupDialog'

/**
 * Session boot (Phase 07; extended in Phase 08): mounted once in the root
 * layout. It asks the server who the visitor is (`GET /api/auth/session`) as
 * soon as the app is interactive and keeps the single guest signup dialog
 * available everywhere. For a signed-in member it then loads the member's own
 * profile and applies the account theme (account sync, P08.04); when the
 * visitor is not a member the profile store is cleared so the device theme
 * takes over again. It renders nothing visible of its own.
 */
export function SessionBoot() {
  const hydrate = useSessionStore((state) => state.hydrate)
  const role = useSessionStore((state) => state.session.role)
  const status = useSessionStore((state) => state.status)
  const gateOpen = useGateStore((state) => state.open)
  const closeGate = useGateStore((state) => state.closeGate)
  const loadProfile = useProfileStore((state) => state.load)
  const clearProfile = useProfileStore((state) => state.clear)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  useEffect(() => {
    if (status !== 'ready') return
    if (role === 'member') void loadProfile()
    else clearProfile()
  }, [role, status, loadProfile, clearProfile])

  // The signup prompt is guest-only: if the visitor signs in or ends the
  // guest session while it is open, close it immediately; and it can never
  // stay open for a non-guest role even if something opened the gate.
  useEffect(() => {
    if (gateOpen && role !== 'guest') closeGate()
  }, [gateOpen, role, closeGate])

  return <GuestSignupDialog />
}

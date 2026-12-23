'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import type { SelfProfile } from '@getconnected/contracts'
import { useAccountGate } from '@/components/auth/use-account-gate'
import { useProfileStore, type ProfileStatus } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'

/**
 * Page-level gate for the member-only Phase 08 views (dashboard, profiles
 * and the six settings sections).
 *
 * - Anonymous visitors are sent to `/login` (they never see member data).
 * - Guests get the signup-benefits dialog through `useAccountGate` and see
 *   only an honest "members only" panel; the API refuses them independently.
 * - Members wait for the session and their own profile; `self` is the only
 *   account projection these pages render (never another member's data).
 */
export type MemberPageStage = 'loading' | 'blocked' | 'ready'

export interface MemberPage {
  readonly stage: MemberPageStage
  readonly self: SelfProfile | null
  readonly profileStatus: ProfileStatus
  readonly profileError: string | null
  readonly reloadProfile: () => void
}

export function useMemberPage(feature: string): MemberPage {
  const router = useRouter()
  const { role, requireAccount } = useAccountGate()
  const sessionStatus = useSessionStore((state) => state.status)
  const hydrate = useSessionStore((state) => state.hydrate)
  const self = useProfileStore((state) => state.self)
  const profileStatus = useProfileStore((state) => state.status)
  const profileError = useProfileStore((state) => state.error)
  const loadProfile = useProfileStore((state) => state.load)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    void hydrate()
  }, [hydrate])

  const ready = mounted && sessionStatus === 'ready'

  useEffect(() => {
    if (!ready) return
    if (role === 'anonymous') router.replace('/login')
    else if (role === 'guest') requireAccount(feature)
  }, [ready, role, router, requireAccount, feature])

  useEffect(() => {
    if (ready && role === 'member') void loadProfile()
  }, [ready, role, loadProfile])

  const reloadProfile = useCallback(() => {
    void loadProfile(true)
  }, [loadProfile])

  const stage: MemberPageStage = !ready ? 'loading' : role === 'member' ? 'ready' : 'blocked'

  return { stage, self, profileStatus, profileError, reloadProfile }
}

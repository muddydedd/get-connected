'use client'

import { useRouter } from 'next/navigation'
import { useCallback } from 'react'
import { useGateStore } from '@/stores/gate'
import { selectRole, useSessionStore } from '@/stores/session'

export interface AccountGate {
  role: 'anonymous' | 'guest' | 'member'
  /**
   * Call from any restricted feature (friends, games, profile effects,
   * saved chats ...). Returns true only for a signed-in member, meaning the
   * feature may proceed. A guest gets the signup-benefits dialog (49); an
   * anonymous visitor is sent to `/login`. Reserved for accounts: guests can
   * never reach the feature through the UI, and the API/socket guards refuse
   * them independently.
   */
  requireAccount: (feature?: string) => boolean
}

export function useAccountGate(): AccountGate {
  const router = useRouter()
  const role = useSessionStore(selectRole)
  const openGate = useGateStore((state) => state.openGate)

  const requireAccount = useCallback(
    (feature?: string) => {
      if (role === 'member') return true
      if (role === 'guest') openGate(feature)
      else router.push('/login')
      return false
    },
    [role, openGate, router],
  )

  return { role, requireAccount }
}

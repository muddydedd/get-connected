import type { ReactNode } from 'react'
import { MemberShell } from './MemberShell'

export interface FriendsShellProps {
  children: ReactNode
}

/**
 * Friends shell variant (Phase 10, UI10; references 16 and 17).
 *
 * Same member header as the dashboard (wordmark, five-glyph rail with the
 * "Friends" glyph accented, 32px account avatar) and a 736px content column
 * with 62px top padding. Below 900px the rail collapses into the header menu
 * exactly like the other member pages.
 */
export function FriendsShell({ children }: FriendsShellProps) {
  return (
    <MemberShell width={736} active="friends" wrapClassName="shell-wrap--friends">
      {children}
    </MemberShell>
  )
}

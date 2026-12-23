import type { ReactNode } from 'react'
import type { RailKey } from '@/lib/navigation'
import { Header } from './Header'
import { RailNav } from './RailNav'

export interface GameShellProps {
  children: ReactNode
  active?: RailKey | null
  avatarKey?: string | null
  /** Replace the rail with the room's own controls (sound, leave room). */
  headerRight?: ReactNode
}

/**
 * Game room shell variant (Phase 04, UI04): the shared header plus the
 * 754px room column used by the squad chat and game screens (reference 10).
 */
export function GameShell({ children, active = null, avatarKey, headerRight }: GameShellProps) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header>{headerRight ?? <RailNav active={active} avatarKey={avatarKey} />}</Header>
      <main id="main" tabIndex={-1}>
        <div className="game-main">{children}</div>
      </main>
    </>
  )
}

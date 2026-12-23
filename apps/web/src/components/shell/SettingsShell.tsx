import Link from 'next/link'
import type { ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { cn } from '@/lib/cn'
import { SETTINGS_TABS, prefetchFor, type SettingsTabKey } from '@/lib/navigation'
import { MemberShell } from './MemberShell'

export interface SettingsShellProps {
  children: ReactNode
  active: SettingsTabKey
  avatarKey?: string | null
}

/**
 * Settings shell variant (Phase 04, UI04; reference 21): the member header,
 * a 920px column with a 206px section list on the left and the section
 * content on the right. On small screens the section list becomes a
 * horizontal scrollable tab row.
 */
export function SettingsShell({ children, active, avatarKey }: SettingsShellProps) {
  return (
    <MemberShell width={920} wrapClassName="shell-wrap--settings" avatarKey={avatarKey}>
      <div className="settings-grid">
        <aside className="settings-side">
          <h3>Settings</h3>
          <nav className="settings-side__nav" aria-label="Settings sections">
            {SETTINGS_TABS.map((tab) => {
              const isActive = tab.key === active
              return (
                <Link
                  key={tab.key}
                  href={tab.href}
                  prefetch={prefetchFor(tab.href)}
                  className={cn('tab', isActive && 'active')}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <PixelIcon name={tab.icon} size={20} />
                  {tab.label}
                </Link>
              )
            })}
          </nav>
        </aside>
        <div className="settings-main">{children}</div>
      </div>
    </MemberShell>
  )
}

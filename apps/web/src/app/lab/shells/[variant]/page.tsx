import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { CSSProperties } from 'react'
import { GameShell } from '@/components/shell/GameShell'
import { AdminShell } from '@/components/shell/AdminShell'
import { MemberShell } from '@/components/shell/MemberShell'
import { ProfileShell } from '@/components/shell/ProfileShell'
import { PublicShell } from '@/components/shell/PublicShell'
import { SettingsShell } from '@/components/shell/SettingsShell'
import { Avatar, Badge, Button, ButtonLink, Tag } from '@/components/ui'

const VARIANTS = ['public', 'member', 'game', 'profile', 'admin', 'settings'] as const
type ShellVariant = (typeof VARIANTS)[number]

function isVariant(value: string): value is ShellVariant {
  return (VARIANTS as readonly string[]).includes(value)
}

function ShellNote({ variant }: { variant: ShellVariant }) {
  return (
    <div className="u-col">
      <p className="ey">Development preview</p>
      <h2>{variant} shell</h2>
      <p>
        A composable shell variant rendered with sample content. Product screens for this shell are
        built by their owner phases; this preview exists only in development so layout, landmarks
        and keyboard order can be reviewed now.
      </p>
      <div className="u-row u-wrap">
        <Button variant="primary">Primary action</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="quiet">Quiet</Button>
      </div>
      <div className="u-row u-wrap">
        <Tag>Tag</Tag>
        <Tag selected>Selected</Tag>
        <Badge>Badge</Badge>
      </div>
      <p>
        <Link className="text-link" href="/lab">
          Back to the component gallery
        </Link>
      </p>
    </div>
  )
}

/** Development-only preview of each shell variant (Phase 04, UI04). */
export default async function LabShellPage({ params }: { params: Promise<{ variant: string }> }) {
  if (process.env.NODE_ENV === 'production') notFound()
  const { variant } = await params
  if (!isVariant(variant)) notFound()

  if (variant === 'public') {
    return (
      <PublicShell footer>
        <div className="shell-wrap" style={{ '--shell-w': '840px' } as CSSProperties}>
          <ShellNote variant="public" />
        </div>
      </PublicShell>
    )
  }

  if (variant === 'member') {
    return (
      <MemberShell active="rooms" avatarKey="av-01">
        <ShellNote variant="member" />
      </MemberShell>
    )
  }

  if (variant === 'game') {
    return (
      <GameShell active="rooms" avatarKey="av-01">
        <ShellNote variant="game" />
      </GameShell>
    )
  }

  if (variant === 'profile') {
    return (
      <ProfileShell active="friends" avatarKey="av-01" mobileTitle="Profile">
        <div className="u-col">
          <div className="u-row">
            <Avatar avatarKey="av-01" size={72} live label="Sample member" />
            <div className="u-col" style={{ gap: 2 }}>
              <h2>Profile shell</h2>
              <small>Sample member · University of Dhaka</small>
            </div>
          </div>
          <ShellNote variant="profile" />
        </div>
      </ProfileShell>
    )
  }

  if (variant === 'admin') {
    return (
      <AdminShell active="overview">
        <h2>Admin shell</h2>
        <p>
          The admin frame pairs the 162px section column with a 1170px content grid. Counts such as
          open reports are supplied by real admin data in the owner phase.
        </p>
        <div className="u-row u-wrap">
          <Button variant="secondary">Admin action</Button>
          <ButtonLink href="/lab" variant="quiet">
            Back to the component gallery
          </ButtonLink>
        </div>
      </AdminShell>
    )
  }

  return (
    <SettingsShell active="appearance" avatarKey="av-01">
      <div className="u-col" style={{ gap: 7 }}>
        <h2>Settings shell</h2>
        <p>
          Settings sections share the member header and a 920px column with a 206px section list.
          The Appearance controls themselves arrive in Phase 08.
        </p>
      </div>
      <ShellNote variant="settings" />
    </SettingsShell>
  )
}

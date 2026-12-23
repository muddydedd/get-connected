import Link from 'next/link'
import { PublicShell } from '@/components/shell/PublicShell'
import { prefetchFor } from '@/lib/navigation'

export interface MemberPageStatusProps {
  readonly kind: 'loading' | 'blocked'
  /** Human name of the page/feature, e.g. "settings". */
  readonly feature: string
}

/**
 * Honest loading / members-only panel shown before a member-only Phase 08
 * page can render real data. Guests never see member data or member forms:
 * they get the signup prompt (opened by the page gate) plus this panel with
 * the two honest ways forward.
 */
export function MemberPageStatus({ kind, feature }: MemberPageStatusProps) {
  return (
    <PublicShell>
      <div
        className="shell-wrap member-status"
        data-ready={kind === 'blocked' ? 'true' : undefined}
      >
        {kind === 'loading' ? (
          <p role="status" className="mut">
            {'Checking your session\u2026'}
          </p>
        ) : (
          <div className="u-col member-status__panel">
            <h2>This page is for members</h2>
            <p>
              {`Sign in to open ${feature}. Guests keep their nickname only for this browser session and cannot use profiles, settings or saved data.`}
            </p>
            <div className="u-row u-wrap">
              <Link className="btn main" href="/login" prefetch={prefetchFor('/login')}>
                Log in
              </Link>
              <Link className="btn ghost" href="/signup" prefetch={prefetchFor('/signup')}>
                Create an account
              </Link>
            </div>
          </div>
        )}
      </div>
    </PublicShell>
  )
}

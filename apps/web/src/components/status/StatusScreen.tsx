import Link from 'next/link'
import type { CSSProperties, ReactNode } from 'react'
import { PixelIcon, type IconName } from '@/components/PixelIcon'
import { prefetchFor } from '@/lib/navigation'

/**
 * Full-page status layout shared by the custom 404 (reference 38), the
 * offline boundary (reference 39) and the connection-error shell
 * (reference 50), Phase 04 UI04.
 *
 * The measurements are the reference's own: an 874px stage centring a column
 * with a 25px gap and 100px bottom padding, a 148px Jersey 10 code or a
 * 102×102 glyph tile, a 61px pixel h1, one muted sentence, the stepped
 * primary action and the mono help line. The shell around it (header and
 * `<main>`) is supplied by the caller so the same body can sit inside the
 * public shell now and inside a room boundary in Phase 11.
 */
export interface StatusScreenProps {
  /** Large pixel code shown above the title; reference 38 uses "404". */
  code?: string
  /** Glyph shown in the 102px tile; references 39 and 50 use wifiOff / plugOff. */
  icon?: IconName
  title: string
  description: ReactNode
  /** The primary next step (normally a large primary Button or ButtonLink). */
  action: ReactNode
  /** Show the "Need help?  Send feedback" line (on by default). */
  help?: boolean
}

const TILE_STYLE: CSSProperties = { width: 102, height: 102 }
const GLYPH_STYLE: CSSProperties = { width: 48.96, height: 48.96 }

export function StatusScreen({
  code,
  icon,
  title,
  description,
  action,
  help = true,
}: StatusScreenProps) {
  return (
    <div className="stage">
      <div className="status">
        {code ? (
          <div className="status__code-row">
            <div className="status__code">{code}</div>
          </div>
        ) : null}
        {icon ? (
          <div className="status__icon-row">
            <div className="tile tile--lg" style={TILE_STYLE}>
              <PixelIcon name={icon} size={48.96} style={GLYPH_STYLE} />
            </div>
          </div>
        ) : null}
        <h1>{title}</h1>
        <p>{description}</p>
        <div className="status__actions">{action}</div>
        {help ? (
          <small className="status__help">
            <Link href="/safety" prefetch={prefetchFor('/safety')}>
              Need help?
            </Link>
            <Link href="/feedback" prefetch={prefetchFor('/feedback')}>
              {' Send feedback'}
            </Link>
          </small>
        ) : null}
      </div>
    </div>
  )
}

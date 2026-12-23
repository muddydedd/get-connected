'use client'

import { PixelIcon } from '@/components/PixelIcon'
import { entryHref, entryStagedKey } from '@/lib/public-links'
import { useEntryStore } from '@/stores/entry'
import { StagedLink } from './StagedLink'

/**
 * Hero call to action "Start talking" with the reference arrow (Phase 05,
 * P05.01/P05.05).
 *
 * The destination follows the visitor's role: guests and anonymous visitors
 * go through nickname entry (`/guest`, Phase 07); signed-in members go
 * straight to rooms (`/rooms`, Phase 12). The session layer writes the real
 * role into the entry store; until either route ships the control keeps its
 * exact look and opens a truthful notice instead of a dead page.
 */
export function HeroCta() {
  const role = useEntryStore((state) => state.role)

  return (
    <StagedLink
      href={entryHref(role)}
      staged={entryStagedKey(role)}
      className="btn main big hero__cta"
    >
      Start talking <PixelIcon name="arrowRight" size={18} />
    </StagedLink>
  )
}

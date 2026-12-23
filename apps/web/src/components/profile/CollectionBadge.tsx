import type { ProfileCollection } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'

/**
 * Small collection badge beside the profile avatar (P09.02/P09.03).
 *
 * Crimson Samurai shows the pixel sword in the accent colour; Sakura Cassette
 * shows the little pixel bow from the reference markup. The badge is
 * decorative: the collection is announced by the cover's accessible
 * description elsewhere.
 */
export function CollectionBadge({ collection }: { collection: ProfileCollection | null }) {
  if (collection === 'SAKURA_CASSETTE') {
    return (
      <svg
        width="23"
        height="19"
        viewBox="0 0 23 19"
        aria-hidden="true"
        focusable="false"
        data-badge="bow"
      >
        <path
          fill="#c27994"
          d="M2 2h5v2h2v2h5V4h2V2h5v2h2v10h-2v2h-5v-2h-2v-2H9v2H7v2H2v-2H0V4h2z"
        />
        <path fill="#fce2eb" d="M2 5h4v1h2v6H6v2H2zm13 1h2V5h4v9h-4v-2h-2zm-5 2h3v2h-3z" />
      </svg>
    )
  }
  return <PixelIcon name="sword" size={20} />
}

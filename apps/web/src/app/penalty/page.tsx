import type { Metadata } from 'next'
import { PenaltyView } from '@/components/moderation/PenaltyView'

export const metadata: Metadata = {
  title: 'Chat paused',
  description: 'Your chat pause countdown, room rules and review request.',
}

/**
 * Penalty countdown (Phase 13, UI13; reference 25). Restricted callers land
 * here after the fifth confirmed violation; the deadline comes from the
 * server and nothing on the page can shorten it.
 */
export default function PenaltyPage() {
  return <PenaltyView />
}

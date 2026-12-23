import type { Metadata } from 'next'
import { MatchmakingView } from '@/components/rooms/MatchmakingView'

export const metadata: Metadata = {
  title: 'Finding a match',
  description: 'Your live room search: room type, elapsed time and Cancel.',
}

/**
 * Matchmaking search (Phase 12, UI12; reference 08). Thin route wrapper: the
 * client view reads the caller's real queue/room state over the socket and
 * offers Cancel at any time.
 */
export default function MatchmakingPage() {
  return <MatchmakingView />
}

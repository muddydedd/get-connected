import type { Metadata } from 'next'
import { GamesView } from '@/components/games/GamesView'

export const metadata: Metadata = {
  title: 'Games',
  description:
    'Ludo and Chess inside getconnected rooms: invite the people you are matched with or a friend, everyone agrees, then play while the chat stays open.',
}

/**
 * Games route (Phase 17, P17.03): `/games`.
 *
 * Reached from the member rail's Games item, the account menu and the public
 * footer. The catalogue comes from `GET /api/games`; starting a game always
 * happens inside a room. See components/games/GamesView.tsx.
 */
export default function GamesPage() {
  return <GamesView />
}

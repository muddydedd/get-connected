import type { Metadata } from 'next'
import { RoomsView } from '@/components/rooms/RoomsView'

export const metadata: Metadata = {
  title: 'Choose a room',
  description: 'Choose a Duo or Squad room and get matched with students who share your interests.',
}

/**
 * Room selection (Phase 12, UI12; reference 07). `/rooms` is the entry point
 * for signed-in members and guests with a live nickname session: two
 * selectable rows (Duo, Squad) join the server's matchmaking queue.
 */
export default function RoomsPage() {
  return <RoomsView />
}

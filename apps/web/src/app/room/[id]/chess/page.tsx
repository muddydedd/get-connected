import type { Metadata } from 'next'
import { ChessRoom } from '@/components/chess/ChessRoom'

export const metadata: Metadata = {
  title: 'Chess',
  description: 'Play a synchronized game of Chess with your room on getconnected.',
}

/**
 * Chess route (Phase 19, UI19; reference 12): `/room/:id/chess`.
 * See components/chess/ChessRoom.tsx for the live screen and the isolated fixture.
 */
export default async function ChessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ChessRoom roomId={id} />
}

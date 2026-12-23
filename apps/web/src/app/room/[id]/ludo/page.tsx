import type { Metadata } from 'next'
import { LudoRoom } from '@/components/ludo/LudoRoom'

export const metadata: Metadata = {
  title: 'Ludo',
  description: 'Play Ludo with your room on getconnected.',
}

/**
 * Ludo route (Phase 18, UI18; reference 11): `/room/:id/ludo`.
 * See components/ludo/LudoRoom.tsx for the live screen and the isolated fixture.
 */
export default async function LudoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <LudoRoom roomId={id} />
}

import type { Metadata } from 'next'
import { RoomView } from '@/components/room/RoomView'

export const metadata: Metadata = {
  title: 'Room',
  description: 'Talk, play and stay in the room you matched into.',
}

/**
 * Room route (reference 49). Joined members and guests see the live room
 * (Phase 14); the isolated visual-QA fixture renders only in capture builds
 * and on loopback origins (Phase 22, P22.03).
 */
export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <RoomView roomId={id} />
}

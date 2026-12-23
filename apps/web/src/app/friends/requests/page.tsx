import type { Metadata } from 'next'
import { FriendsView } from '@/components/friends/FriendsView'

export const metadata: Metadata = {
  title: 'Friend requests',
  description: 'Incoming and sent friend requests on getconnected.',
}

/** Friend requests list (Phase 10, UI10; reference 17). */
export default function FriendRequestsPage() {
  return <FriendsView tab="requests" />
}

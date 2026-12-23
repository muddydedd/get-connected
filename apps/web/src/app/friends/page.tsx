import type { Metadata } from 'next'
import { FriendsView } from '@/components/friends/FriendsView'

export const metadata: Metadata = {
  title: 'Friends',
  description: 'Your friends, friend requests and blocked accounts on getconnected.',
}

/**
 * Friends list (Phase 10, UI10; reference 16). `/friends?tab=blocked` opens
 * the private blocked list in the same 736px view (linked from Privacy
 * settings "Manage blocked users").
 */
export default async function FriendsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const tab = params['tab'] === 'blocked' ? 'blocked' : 'friends'
  return <FriendsView tab={tab} />
}

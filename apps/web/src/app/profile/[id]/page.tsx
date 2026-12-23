import type { Metadata } from 'next'
import { ProfileView } from '@/components/profile/ProfileView'

export const metadata: Metadata = {
  title: 'Profile',
  description: 'A getconnected member profile: compact card and the details they choose to share.',
}

/** Another member (or your own) profile by public reference or full account ID (P08.01/P08.02). */
export default async function ProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ProfileView refSegment={id} />
}

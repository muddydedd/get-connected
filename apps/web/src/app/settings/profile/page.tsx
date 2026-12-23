import type { Metadata } from 'next'
import { ProfileSettingsView } from '@/components/settings/ProfileSettingsView'

export const metadata: Metadata = {
  title: 'Edit profile',
  description: 'Change your avatar, display name, academic details and bio.',
}

/** Profile settings and avatar gallery (P08.03; references 15 and 54). */
export default function ProfileSettingsPage() {
  return <ProfileSettingsView />
}

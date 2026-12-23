import type { Metadata } from 'next'
import { PrivacySettingsView } from '@/components/settings/PrivacySettingsView'

export const metadata: Metadata = {
  title: 'Privacy',
  description:
    'Control who can see your age, discover your profile, see your online status and shared interests.',
}

/** Privacy settings (P08.04; reference 23). */
export default function PrivacySettingsPage() {
  return <PrivacySettingsView />
}

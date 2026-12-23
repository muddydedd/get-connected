import type { Metadata } from 'next'
import { AppearanceSettingsView } from '@/components/settings/AppearanceSettingsView'

export const metadata: Metadata = {
  title: 'Appearance',
  description: 'Site theme, profile effects and reduced-motion preferences.',
}

/** Appearance settings (P08.04; reference 21). */
export default function AppearanceSettingsPage() {
  return <AppearanceSettingsView />
}

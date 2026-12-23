import type { Metadata } from 'next'
import { SecuritySettingsView } from '@/components/settings/SecuritySettingsView'

export const metadata: Metadata = {
  title: 'Security',
  description:
    'Change your password, update your security answer, generate recovery codes and review active sessions.',
}

/** Security settings (P08.04; reference 24). */
export default function SecuritySettingsPage() {
  return <SecuritySettingsView />
}

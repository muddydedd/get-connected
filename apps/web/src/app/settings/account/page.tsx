import type { Metadata } from 'next'
import { AccountSettingsView } from '@/components/settings/AccountSettingsView'

export const metadata: Metadata = {
  title: 'Account',
  description:
    'Copy your account ID, edit your date of birth, log out or permanently delete your account.',
}

/** Account settings (P08.03/P08.04; reference 22). */
export default function AccountSettingsPage() {
  return <AccountSettingsView />
}

import type { Metadata } from 'next'
import { AccountView } from '@/components/auth/AccountView'

export const metadata: Metadata = {
  title: 'Your account',
  description: 'Your current getconnected session, guest status and recovery-code controls.',
}

/** Interim signed-in status view (Phase 07, P07.05). */
export default function AccountPage() {
  return <AccountView />
}

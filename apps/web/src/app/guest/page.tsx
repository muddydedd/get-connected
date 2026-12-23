import type { Metadata } from 'next'
import { GuestForm } from '@/components/auth/GuestForm'

export const metadata: Metadata = {
  title: 'Pick a nickname',
  description: 'Continue to getconnected as a guest with a nickname and no account.',
}

/** Guest nickname route (Phase 07, reference 06). */
export default function GuestPage() {
  return <GuestForm />
}

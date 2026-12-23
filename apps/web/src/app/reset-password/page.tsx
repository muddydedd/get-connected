import type { Metadata } from 'next'
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm'

export const metadata: Metadata = {
  title: 'Reset your password',
  description: 'Choose a new getconnected password with a saved one-time recovery code.',
}

/** Reset-password route (Phase 07, reference 05). */
export default function ResetPasswordPage() {
  return <ResetPasswordForm />
}

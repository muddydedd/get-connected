import type { Metadata } from 'next'
import { ForgotPasswordForm } from '@/components/auth/ForgotPasswordForm'

export const metadata: Metadata = {
  title: 'Find your account',
  description: 'Start a getconnected password reset with the details you used when you signed up.',
}

/** Forgot-password route (Phase 07, reference 04). */
export default function ForgotPasswordPage() {
  return <ForgotPasswordForm />
}

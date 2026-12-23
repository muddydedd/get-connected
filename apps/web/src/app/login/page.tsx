import type { Metadata } from 'next'
import { LoginForm } from '@/components/auth/LoginForm'

export const metadata: Metadata = {
  title: 'Log in',
  description: 'Log in to getconnected with your Account ID to find your friends and join a room.',
}

/** Login route (Phase 07, reference 03). */
export default function LoginPage() {
  return <LoginForm />
}

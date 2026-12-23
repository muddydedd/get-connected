import type { Metadata } from 'next'
import { AdminLoginForm } from '@/components/admin/AdminLoginForm'

export const metadata: Metadata = {
  title: 'Owner sign-in',
  description: 'Restricted sign-in for the getconnected platform owner.',
  robots: { index: false, follow: false },
}

/**
 * Owner sign-in route (Phase 20, screen 31, P20.01 / P20.02). Anonymous by
 * design: this page grants no role and the response only ever sets the
 * dedicated `gc_admin` session cookie after account ID, password and a
 * current authenticator (or unused recovery) code all match the single owner.
 */
export default function AdminLoginPage() {
  return <AdminLoginForm />
}

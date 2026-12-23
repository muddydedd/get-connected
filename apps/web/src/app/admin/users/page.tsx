import type { Metadata } from 'next'
import { AdminUsersView } from '@/components/admin/AdminUsersView'

export const metadata: Metadata = {
  title: 'Users \u00b7 Admin',
  description: 'Owner user directory for getconnected.',
  robots: { index: false, follow: false },
}

/** Owner user directory (Phase 20, screen 33, P20.03 / P20.04). */
export default function AdminUsersPage() {
  return <AdminUsersView />
}

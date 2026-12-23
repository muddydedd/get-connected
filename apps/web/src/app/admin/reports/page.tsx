import type { Metadata } from 'next'
import { AdminReportsView } from '@/components/admin/AdminReportsView'

export const metadata: Metadata = {
  title: 'Reports \u00b7 Admin',
  description: 'Owner report queue for getconnected.',
  robots: { index: false, follow: false },
}

/** Owner report queue (Phase 20, screen 34, P20.05). */
export default function AdminReportsPage() {
  return <AdminReportsView />
}

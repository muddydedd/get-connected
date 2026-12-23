import type { Metadata } from 'next'
import { AdminPenaltiesView } from '@/components/admin/AdminPenaltiesView'

export const metadata: Metadata = {
  title: 'Penalties \u00b7 Admin',
  description: 'Owner penalty and appeal management for getconnected.',
  robots: { index: false, follow: false },
}

/** Owner penalty queue (Phase 20, screen 37, P20.05). */
export default function AdminPenaltiesPage() {
  return <AdminPenaltiesView />
}

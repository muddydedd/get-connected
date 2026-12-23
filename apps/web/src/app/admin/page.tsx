import type { Metadata } from 'next'
import { AdminOverviewView } from '@/components/admin/AdminOverviewView'

export const metadata: Metadata = {
  title: 'Admin overview',
  description: 'Owner console for getconnected.',
  robots: { index: false, follow: false },
}

/** Owner console overview (Phase 20). Dashboard metrics belong to Phase 21. */
export default function AdminPage() {
  return <AdminOverviewView />
}

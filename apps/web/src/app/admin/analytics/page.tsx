import type { Metadata } from 'next'
import { AdminAnalyticsView } from '@/components/admin/AdminAnalyticsView'

export const metadata: Metadata = {
  title: 'Analytics \u00b7 Admin',
  description: 'Owner analytics and rollups for getconnected.',
  robots: { index: false, follow: false },
}

/** Owner analytics (Phase 21, screen 35, P21.04). */
export default function AdminAnalyticsPage() {
  return <AdminAnalyticsView />
}

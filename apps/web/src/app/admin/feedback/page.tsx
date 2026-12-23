import type { Metadata } from 'next'
import { AdminFeedbackView } from '@/components/admin/AdminFeedbackView'

export const metadata: Metadata = {
  title: 'Feedback \u00b7 Admin',
  description: 'Owner feedback inbox for getconnected.',
  robots: { index: false, follow: false },
}

/** Owner feedback inbox (Phase 20, screen 36, P20.05). */
export default function AdminFeedbackPage() {
  return <AdminFeedbackView />
}

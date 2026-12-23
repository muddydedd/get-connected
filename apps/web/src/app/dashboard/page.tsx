import type { Metadata } from 'next'
import { DashboardView } from '@/components/dashboard/DashboardView'

export const metadata: Metadata = {
  title: 'Dashboard',
  description: 'Your getconnected home: profile summary, matchmaking and recent chats.',
}

/** Member dashboard (Phase 08, P08.01; reference 13). */
export default function DashboardPage() {
  return <DashboardView />
}

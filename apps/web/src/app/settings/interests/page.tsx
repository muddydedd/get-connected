import type { Metadata } from 'next'
import { InterestsSettingsView } from '@/components/settings/InterestsSettingsView'

export const metadata: Metadata = {
  title: 'Interests & hobbies',
  description: 'Choose the interests and hobbies getconnected uses to find similar students.',
}

/** Interest and hobby settings (P08.03; reference 20). */
export default function InterestsSettingsPage() {
  return <InterestsSettingsView />
}

import type { Metadata } from 'next'
import { PolicyPage } from '@/components/public/PolicyPage'
import { PRIVACY } from '@/lib/public-content'

export const metadata: Metadata = {
  title: PRIVACY.metaTitle,
  description: 'What others see on getconnected, what is kept and the controls you have.',
}

/**
 * Privacy policy (Phase 05, reference 29). Draft copy pending policy review
 * (see POLICY_REVIEW in lib/public-content.ts).
 */
export default function PrivacyPage() {
  return <PolicyPage title={PRIVACY.title} sections={PRIVACY.sections} currentPath={PRIVACY.path} />
}

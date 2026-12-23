import type { Metadata } from 'next'
import { PolicyPage } from '@/components/public/PolicyPage'
import { GUIDELINES } from '@/lib/public-content'

export const metadata: Metadata = {
  title: GUIDELINES.metaTitle,
  description: 'Five community rules for respectful rooms and fair games on getconnected.',
}

/**
 * Community guidelines (Phase 05, reference 28). Draft copy pending policy
 * review (see POLICY_REVIEW in lib/public-content.ts).
 */
export default function GuidelinesPage() {
  return (
    <PolicyPage
      title={GUIDELINES.title}
      sections={GUIDELINES.sections}
      currentPath={GUIDELINES.path}
    />
  )
}

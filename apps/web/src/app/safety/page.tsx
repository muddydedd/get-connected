import type { Metadata } from 'next'
import { PolicyPage } from '@/components/public/PolicyPage'
import { POLICY_REVIEW, SAFETY } from '@/lib/public-content'

export const metadata: Metadata = {
  title: SAFETY.metaTitle,
  description:
    'Practical steps for staying safe on getconnected: sharing less, reporting and blocking.',
}

/**
 * Safety hub (Phase 05, P05.04): the one policy page with no reference PNG.
 * It uses the same readable single-column layout and shows the legal-documents
 * links inline (Guidelines, Safety, Privacy policy, Terms and conditions).
 * Draft copy pending policy review.
 */
export default function SafetyPage() {
  return (
    <PolicyPage
      title={SAFETY.title}
      sections={SAFETY.sections}
      currentPath={SAFETY.path}
      legal="inline"
    >
      <p className="policy__note">{POLICY_REVIEW.note}</p>
    </PolicyPage>
  )
}

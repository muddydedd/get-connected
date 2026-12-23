import type { Metadata } from 'next'
import { PolicyPage } from '@/components/public/PolicyPage'
import { TERMS } from '@/lib/public-content'

export const metadata: Metadata = {
  title: TERMS.metaTitle,
  description: 'Terms for using getconnected, including accounts, guests, chat and games.',
}

/**
 * Terms and conditions (Phase 05, reference 30). Draft copy pending policy
 * review (see POLICY_REVIEW in lib/public-content.ts).
 */
export default function TermsPage() {
  return <PolicyPage title={TERMS.title} sections={TERMS.sections} currentPath={TERMS.path} />
}

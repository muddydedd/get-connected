import type { Metadata } from 'next'
import { FeedbackView } from '@/components/safety/FeedbackView'

export const metadata: Metadata = {
  title: 'Feedback',
  description:
    'Send private feedback to the getconnected team. Only the team sees it and it is never published.',
}

/**
 * Feedback route (Phase 15, UI15 / P15.04; reference 27).
 *
 * The landing footer's Feedback link leads here. Anyone - anonymous visitor,
 * guest or signed-in member - can send a private note; see
 * components/safety/FeedbackView.tsx for the form, states and privacy copy.
 */
export default function FeedbackPage() {
  return <FeedbackView />
}

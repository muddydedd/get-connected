import type { Metadata } from 'next'
import { SignupFlow } from '@/components/signup/SignupFlow'

export const metadata: Metadata = {
  title: 'Create your account',
  description:
    'Create your getconnected account: nickname, campus, student email verification, interests and recovery in six short steps.',
}

/**
 * The Google client ID is read on the server at request time and handed to the
 * signup flow, so a deployed service can set GOOGLE_CLIENT_ID without
 * rebuilding. Rendering per request keeps that value out of the build output.
 */
export const dynamic = 'force-dynamic'

/**
 * Signup route (Phase 06 + post-handoff student-email verification). The
 * six-step journey is a client component because every field lives in React
 * memory only while the member moves between steps; see
 * components/signup/SignupFlow.tsx.
 */
export default function SignupPage() {
  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || null
  return <SignupFlow googleClientId={googleClientId} />
}

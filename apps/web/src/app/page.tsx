import { LandingHero } from '@/components/public/LandingHero'
import { PublicShell } from '@/components/shell/PublicShell'

/**
 * Landing page (Phase 05, reference 01).
 *
 * One desktop viewport: 92px header + 770px hero + 98px footer = 960px. The
 * full landing content (artwork motif, headline, description, call to action,
 * "No account needed") lives in LandingHero; the footer carries the online
 * count and the How it works / Games / Guidelines / Feedback entry points.
 */
export default function HomePage() {
  return (
    <PublicShell footer>
      <LandingHero />
    </PublicShell>
  )
}

import { PixelIcon } from '@/components/PixelIcon'
import { PublicShell } from '@/components/shell/PublicShell'
import { ButtonLink } from '@/components/ui/Button'
import { StatusScreen } from './StatusScreen'

/**
 * Custom 404 (reference 38, Phase 04 UI04). Rendered by the App Router for
 * every unknown URL (for example /missing or /this-route-does-not-exist).
 */
export function NotFoundScreen() {
  return (
    <PublicShell>
      <StatusScreen
        code="404"
        title="This page wandered off."
        description="The link may be out of date, or the page may have moved."
        action={
          <ButtonLink
            href="/"
            variant="primary"
            size="lg"
            leadingIcon={<PixelIcon name="home" size={18} />}
          >
            Back to home
          </ButtonLink>
        }
      />
    </PublicShell>
  )
}

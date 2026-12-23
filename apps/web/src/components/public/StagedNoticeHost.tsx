'use client'

import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { STAGED_NOTICES } from '@/lib/public-links'
import { useStagedNoticeStore } from '@/stores/staged-notice'

/**
 * Renders the active staged-destination notice (Phase 08). Mounted once in the
 * root layout so the notice survives its trigger's popover or drawer closing;
 * renders nothing at rest, so resting pages are unchanged.
 */
export function StagedNoticeHost() {
  const key = useStagedNoticeStore((state) => state.key)
  const close = useStagedNoticeStore((state) => state.close)
  if (!key) return null
  const notice = STAGED_NOTICES[key]
  return (
    <Dialog
      open
      onClose={close}
      title={notice.title}
      chromeLabel="not open yet"
      chromeIcon="lock"
      footer={
        <Button variant="secondary" onClick={close}>
          Close
        </Button>
      }
    >
      <p>{notice.body}</p>
    </Dialog>
  )
}

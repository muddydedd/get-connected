'use client'

import type { FriendMember } from '@getconnected/contracts'
import { Dialog } from '@/components/ui/Dialog'

export interface BlockMemberDialogProps {
  readonly member: FriendMember
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

/**
 * Confirmation before blocking a friend (Phase 10, UI10).
 *
 * States exactly what blocking does - friendship removed, pending requests
 * cancelled, profiles and matching hidden both ways - and that the blocked
 * member is never told. Cancel keeps everything as it was; Block runs the
 * server-authorized mutation and closes when it succeeds.
 */
export function BlockMemberDialog({ member, busy, onCancel, onConfirm }: BlockMemberDialogProps) {
  const nickname = member.nickname
  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onCancel()
      }}
      title={`Block ${nickname}?`}
      chromeLabel="friends"
      chromeIcon="friends"
      closeLabel="Close dialog"
      footer={
        <div className="u-row u-wrap">
          <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn main"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={onConfirm}
          >
            {busy ? 'Blocking\u2026' : 'Block'}
          </button>
        </div>
      }
    >
      <p>
        {`${nickname} will be removed from your friends and any pending requests between you will be cancelled. You won\u2019t see each other\u2019s profiles or be matched together in rooms and games. ${nickname} will not be told that you blocked them.`}
      </p>
    </Dialog>
  )
}

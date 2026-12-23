'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoomInviteView } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { Avatar } from '@/components/ui/Avatar'
import { Dialog } from '@/components/ui/Dialog'
import {
  formatInviteCountdown,
  inviteKindLabel,
  inviteSeatLabel,
  inviteThing,
} from '@/lib/dm-format'
import { acceptInvite, cancelInvite, declineInvite, fetchInvite } from '@/lib/invites-api'
import { ApiRequestError } from '@/lib/signup-api'
import { onInviteUpdate } from '@/stores/connection'
import { useToast } from '@/stores/toast'

/**
 * Friend-room invitation decision dialog (Phase 16, UI16; P16.04/P16.05).
 *
 * Opened from a ROOM_INVITE / GAME_INVITE notification row, from the invite
 * builder after sending, or from a friend/message menu. It shows the room or
 * game, who invited whom, every invited friend's decision (Accepted /
 * Waiting / Declined), how long the invitation stays open, and the actions
 * the server allows this caller: Accept / Decline for an invited friend,
 * Cancel for the inviter. Updates arrive live over `invite:update`, so a
 * cancellation caused by a block, an expiry or another friend's decision is
 * reflected here immediately. When everybody has accepted the dialog offers
 * to open the formed private room; nothing here ever lets a stranger fill a
 * seat.
 */
export interface InviteDialogProps {
  readonly inviteRef: string
  /** Already-known snapshot (for example the answer of POST /api/invites). */
  readonly initial?: RoomInviteView | null
  readonly onClose: () => void
  readonly onChanged?: (invite: RoomInviteView) => void
}

function errorCopy(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

export function InviteDialog({ inviteRef, initial, onClose, onChanged }: InviteDialogProps) {
  const router = useRouter()
  const { push } = useToast()
  const [invite, setInvite] = useState<RoomInviteView | null>(
    initial && initial.ref === inviteRef ? initial : null,
  )
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    initial && initial.ref === inviteRef ? 'ready' : 'loading',
  )
  const [busy, setBusy] = useState<'accept' | 'decline' | 'cancel' | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  const mountedRef = useRef(true)

  const apply = useCallback((next: RoomInviteView) => {
    if (!mountedRef.current) return
    setInvite(next)
    setStatus('ready')
    onChangedRef.current?.(next)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const result = await fetchInvite(inviteRef)
      apply(result.invite)
    } catch (caught) {
      if (!mountedRef.current) return
      setStatus((current) => (current === 'ready' ? current : 'error'))
      void caught
    }
  }, [inviteRef, apply])

  useEffect(() => {
    mountedRef.current = true
    void refresh()
    const unsubscribe = onInviteUpdate((event) => {
      if (event.ref === inviteRef) apply(event)
    })
    return () => {
      mountedRef.current = false
      unsubscribe()
    }
  }, [inviteRef, refresh, apply])

  // Countdown ticker: one second is plenty for a "Expires in 45s" label.
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])

  // Once the deadline has passed while the row still says PENDING, ask the
  // server once more shortly after so the expired state appears promptly.
  const remainingMs = invite ? Date.parse(invite.expiresAt) - nowMs : 0
  const expiredLocally = invite?.status === 'PENDING' && remainingMs <= 0
  useEffect(() => {
    if (!expiredLocally) return
    const timer = setTimeout(() => {
      void refresh()
    }, 1200)
    return () => clearTimeout(timer)
  }, [expiredLocally, refresh])

  async function act(kind: 'accept' | 'decline' | 'cancel') {
    if (busy) return
    setBusy(kind)
    try {
      const result =
        kind === 'accept'
          ? await acceptInvite(inviteRef)
          : kind === 'decline'
            ? await declineInvite(inviteRef)
            : await cancelInvite(inviteRef)
      apply(result.invite)
      if (kind === 'accept') {
        if (result.invite.status === 'COMPLETED' && result.invite.roomId) {
          push('Everyone accepted. Your room is ready.')
        } else if (result.invite.status === 'PENDING') {
          push('Accepted. Waiting for everyone else.')
        } else if (result.invite.status === 'EXPIRED') {
          push('That invitation had already expired.')
        } else {
          push('That invitation is no longer open.')
        }
      } else if (kind === 'decline') {
        push('Declined the invitation.')
      } else {
        push('Invitation cancelled.')
      }
    } catch (caught) {
      push(errorCopy(caught, 'We couldn\u2019t update this invitation just now.'), {
        tone: 'danger',
      })
      void refresh()
    } finally {
      if (mountedRef.current) setBusy(null)
    }
  }

  if (status === 'loading' && !invite) {
    return (
      <Dialog open onClose={onClose} title="Invitation" chromeLabel="invite" chromeIcon="games">
        <p role="status" className="mut">
          {'Loading invitation\u2026'}
        </p>
      </Dialog>
    )
  }

  if (status === 'error' || !invite) {
    return (
      <Dialog
        open
        onClose={onClose}
        title="Invitation unavailable"
        chromeLabel="invite"
        chromeIcon="games"
        footer={
          <button type="button" className="btn ghost" onClick={onClose}>
            Close
          </button>
        }
      >
        <p role="alert">
          {
            'We couldn\u2019t open this invitation. It may have been cancelled, or it was never meant for this account.'
          }
        </p>
      </Dialog>
    )
  }

  const kindLabel = inviteKindLabel(invite)
  const thing = inviteThing(invite)
  const waiting = invite.status === 'PENDING' && remainingMs > 0
  const others = invite.seats.filter((seat) => !seat.mine)
  const acceptedCount = invite.seats.filter((seat) => seat.status === 'ACCEPTED').length
  const pendingCount = invite.seats.filter((seat) => seat.status === 'PENDING').length
  const declinedSeat = invite.seats.find((seat) => seat.status === 'DECLINED') ?? null

  let statusLine: string
  if (invite.status === 'COMPLETED') statusLine = 'Everyone accepted. Your room is ready.'
  else if (invite.status === 'EXPIRED')
    statusLine = 'This invitation expired before everyone accepted.'
  else if (invite.status === 'CANCELLED')
    statusLine =
      invite.myRole === 'inviter'
        ? 'You cancelled this invitation.'
        : `${invite.inviter.nickname} cancelled this invitation.`
  else if (invite.status === 'DECLINED')
    statusLine = declinedSeat
      ? `${declinedSeat.member.nickname} declined, so no room was formed.`
      : 'Someone declined, so no room was formed.'
  else if (pendingCount === 0) statusLine = 'Everyone accepted. Setting up your room\u2026'
  else if (invite.myRole === 'inviter')
    statusLine = `Waiting for ${pendingCount} ${pendingCount === 1 ? 'friend' : 'friends'} to answer.`
  else if (invite.mySeatStatus === 'ACCEPTED')
    statusLine = `You\u2019re in. Waiting for ${pendingCount} ${pendingCount === 1 ? 'friend' : 'friends'}.`
  else statusLine = `${invite.inviter.nickname} invited you to ${thing}.`

  const canFollowConversation =
    invite.conversationRef !== null &&
    invite.myRole === 'invitee' &&
    (invite.status === 'EXPIRED' || invite.status === 'CANCELLED' || invite.status === 'DECLINED')

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${kindLabel} invitation`}
      description={statusLine}
      chromeLabel="invite"
      chromeIcon="games"
      footer={
        <div className="u-row u-wrap">
          {waiting && invite.canRespond ? (
            <>
              <button
                type="button"
                className="btn ghost"
                disabled={busy !== null}
                aria-busy={busy === 'decline' || undefined}
                onClick={() => void act('decline')}
              >
                {busy === 'decline' ? 'Declining\u2026' : 'Decline'}
              </button>
              <button
                type="button"
                className="btn main"
                disabled={busy !== null}
                aria-busy={busy === 'accept' || undefined}
                onClick={() => void act('accept')}
              >
                {busy === 'accept' ? 'Accepting\u2026' : 'Accept'}
              </button>
            </>
          ) : null}
          {waiting && invite.canCancel ? (
            <button
              type="button"
              className="btn ghost"
              disabled={busy !== null}
              aria-busy={busy === 'cancel' || undefined}
              onClick={() => void act('cancel')}
            >
              {busy === 'cancel' ? 'Cancelling\u2026' : 'Cancel invitation'}
            </button>
          ) : null}
          {invite.status === 'COMPLETED' && invite.roomId ? (
            <button
              type="button"
              className="btn main"
              onClick={() => {
                const roomId = invite.roomId
                onClose()
                if (roomId) router.push(`/room/${encodeURIComponent(roomId)}`)
              }}
            >
              Open room
              <PixelIcon name="arrowRight" size={17} />
            </button>
          ) : null}
          {canFollowConversation && invite.conversationRef ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                const ref = invite.conversationRef
                onClose()
                if (ref) router.push(`/messages/${encodeURIComponent(ref)}`)
              }}
            >
              Back to chat
            </button>
          ) : null}
          <button type="button" className="btn ghost" onClick={onClose}>
            {waiting ? 'Close' : 'Done'}
          </button>
        </div>
      }
    >
      <div className="u-col invite-dialog" style={{ gap: 16 }}>
        <div className="u-col" style={{ gap: 10 }} role="list" aria-label="Invited friends">
          <div className="u-row invite-dialog__row" role="listitem">
            <Avatar
              avatarKey={invite.inviter.avatarKey}
              size={38}
              label={invite.inviter.nickname}
            />
            <div className="u-col" style={{ gap: 1 }}>
              <b>
                {invite.inviter.nickname}
                <span className="mut invite-dialog__tag">{`#${invite.inviter.tag}`}</span>
              </b>
              <small>{invite.myRole === 'inviter' ? 'You' : 'Invited you'}</small>
            </div>
            <div className="u-grow" />
            <small className="invite-dialog__state" data-state="ACCEPTED">
              Host
            </small>
          </div>
          {others.map((seat) => (
            <div key={seat.member.publicRef} className="u-row invite-dialog__row" role="listitem">
              <Avatar avatarKey={seat.member.avatarKey} size={38} label={seat.member.nickname} />
              <div className="u-col" style={{ gap: 1 }}>
                <b>
                  {seat.member.nickname}
                  <span className="mut invite-dialog__tag">{`#${seat.member.tag}`}</span>
                </b>
                <small>{seat.status === 'PENDING' ? 'Waiting for an answer' : 'Friend'}</small>
              </div>
              <div className="u-grow" />
              <small className="invite-dialog__state" data-state={seat.status}>
                {inviteSeatLabel(seat.status)}
              </small>
            </div>
          ))}
        </div>
        {invite.status === 'PENDING' ? (
          <small className="invite-dialog__meta" role="status">
            {waiting
              ? `${acceptedCount + 1} of ${invite.seats.length + 1} in \u00b7 Expires in ${formatInviteCountdown(remainingMs)}`
              : 'Expired \u00b7 nobody new can accept'}
          </small>
        ) : null}
        {invite.status === 'EXPIRED' && invite.myRole === 'invitee' ? (
          <p className="mut">
            Your conversation is still here. Send a fresh invitation whenever you want to try again.
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
